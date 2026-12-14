"""Projects of systems with a status command (CASE): the sample against CASE's schema, the whitelist, when live data
is used (exit 0 and a valid status) and the fallback to the sample. Fake status commands only; no network.

Set CASE_DIR to a CASE checkout to also run the integration test against its real `status` and `workspace`."""

from __future__ import annotations

import copy
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "orchestrator" / "scripts"))
import projects  # noqa: E402

SCHEMA = ROOT / "server" / "schemas" / "case_status.schema.json"
SAMPLE = ROOT / "server" / "sample" / "case_status.json"


def sample() -> dict:
    return json.loads(SAMPLE.read_text(encoding="utf-8"))


class SampleData(unittest.TestCase):
    def test_sample_is_valid_against_cases_schema(self):
        self.assertIsNone(projects.validate(sample(), str(SCHEMA)))

    def test_schema_rejects_what_case_would_never_send(self):
        bad = sample()
        bad["projects"][0]["tasks"][0]["status"] = "pending"
        self.assertIn("pending", projects.validate(bad, str(SCHEMA)))
        bad = sample()
        bad["projects"][0]["repos"][0]["local_path"] = "C:/x"
        self.assertIsNotNone(projects.validate(bad, str(SCHEMA)))


class PublicSystems(unittest.TestCase):
    def test_hub_flag_without_commands_or_paths(self):
        import systems
        listed = systems.public(systems.load_systems(ROOT / "systems"))
        case = next(s for s in listed if s["id"] == "case")
        self.assertTrue(case["hub"])
        self.assertNotIn("hub_command", case)
        self.assertNotIn("{system_dir}", json.dumps(listed))


class Whitelist(unittest.TestCase):
    def test_case_states_are_kept_as_they_are(self):
        data = projects.sanitize(sample())
        statuses = {t["status"] for p in data["projects"] for t in p["tasks"]}
        self.assertEqual(statuses, {"backlog", "in_progress", "blocked", "review", "done", "superseded"})

    def test_unknown_state_is_dropped_never_mapped(self):
        raw = sample()
        raw["projects"][0]["tasks"][0]["status"] = "pending"
        ids = [t["id"] for t in projects.sanitize(raw)["projects"][0]["tasks"]]
        self.assertNotIn(raw["projects"][0]["tasks"][0]["id"], ids)

    def test_nulls_and_paths(self):
        raw = copy.deepcopy(sample())
        raw["projects"][0]["repos"][0]["local_path"] = "C:/secret"
        raw["projects"][0]["repos"][0]["url"] = "https://user@host/x"  # credentials in the URL never pass
        data = projects.sanitize(raw)
        self.assertNotIn("secret", json.dumps(data))
        self.assertIsNone(data["projects"][0]["repos"][0]["url"])
        garden = next(p for p in data["projects"] if p["slug"] == "garden-log")
        self.assertIsNone(next(r for r in garden["repos"] if r["name"] == "garden-log-site")["branch"])
        self.assertEqual(len(data["errors"]), 2)


class Fetch(unittest.TestCase):
    """_fetch with a fake status command: live only on exit 0 with a valid status."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        (self.dir / "status.py").write_text(
            "import json, sys, pathlib\n"
            "mode = pathlib.Path(sys.argv[0]).with_name('mode').read_text()\n"
            f"data = json.loads(pathlib.Path(r'{SAMPLE}').read_text(encoding='utf-8'))\n"
            "if mode == 'unconfigured':\n"
            "    print('case: No CASE configuration found.', file=sys.stderr); sys.exit(2)\n"
            "if mode == 'invalid':\n"
            "    data['projects'][0]['tasks'][0]['status'] = 'pending'\n"
            "print(json.dumps(data))\n", encoding="utf-8")
        self.system = {"id": "case", "workdir": str(self.dir), "status_command": ["python", "{system_dir}/status.py"],
                       "status_sample": str(SAMPLE), "status_schema": str(SCHEMA)}
        self.p = projects.Projects([self.system], self.dir / "active.json")

    def fetch(self, mode: str, prev: dict | None = None) -> dict:
        (self.dir / "mode").write_text(mode)
        return self.p._fetch(self.system, prev)

    def test_unconfigured_case_falls_back_to_the_sample_with_the_reason(self):
        r = self.fetch("unconfigured")
        self.assertEqual(r["source"], "sample")
        self.assertIn("No CASE configuration found", r["error"])

    def test_invalid_status_is_not_used(self):
        r = self.fetch("invalid")
        self.assertEqual(r["source"], "sample")
        self.assertIn("invalid status", r["error"])

    def test_valid_status_is_live_and_a_later_failure_keeps_it_as_stale(self):
        live = self.fetch("valid")
        self.assertEqual((live["source"], live["error"]), ("live", None))
        stale = self.fetch("unconfigured", prev=live)
        self.assertEqual((stale["source"], stale["stale"]), ("live", True))

    def test_not_installed(self):
        r = self.p._fetch({**self.system, "workdir": None}, None)
        self.assertEqual(r["source"], "sample")


@unittest.skipUnless(os.environ.get("CASE_DIR"), "set CASE_DIR to a CASE checkout to run it")
class RealCase(unittest.TestCase):
    """Against CASE's real `status` and `workspace`, in a made-up world (tests/case_world.py) in a temp folder."""

    def test_status_and_workspace(self):
        import case_world
        import delegate

        case_dir = os.environ["CASE_DIR"]
        config = case_world.build(Path(tempfile.mkdtemp()))
        system = {"id": "case", "path": str(ROOT / "systems" / "case"), "workdir": case_dir,
                  "status_command": ["python", "{system_dir}/scripts/case.py", "status", "--json"],
                  "workspace_command": ["python", "{system_dir}/scripts/case.py", "workspace", "--project", "{project}"],
                  "status_sample": str(SAMPLE), "status_schema": str(SCHEMA)}
        with mock.patch.dict(os.environ, {"CASE_CONFIG": str(config)}):
            r = projects.Projects([system], Path(tempfile.mkdtemp()) / "a.json")._fetch(system, None)
            self.assertEqual(r["source"], "live", r["error"])
            self.assertEqual({p["slug"] for p in r["data"]["projects"]}, {"shop", "billing"})
            folder = delegate.project_workspace(system, "billing")
            self.assertTrue(Path(folder).is_dir())
            hub = delegate.hub_workspace({**system, "hub_command": ["python", "{system_dir}/scripts/case.py", "hub"]})
            self.assertTrue(Path(hub).is_dir())
            self.assertNotEqual(Path(hub), Path(folder))
            with self.assertRaises(SystemExit):
                delegate.project_workspace(system, "nope")
            # case.py verify, as systems/case/system.toml declares it. The made-up repos have no test_command.
            verify = {**system, "verify_command": ["python", "{system_dir}/scripts/case.py", "verify", "--project",
                                                   "{project}", "--task", "{task}"], "verify_error_codes": [2]}
            v = delegate.run_verify(verify, {"project": "billing", "task_ref": "BIL-001"})
            self.assertEqual(v["result"], "skipped", v["output"])
            self.assertEqual(delegate.run_verify(verify, {"project": "nope"})["result"], "error")


if __name__ == "__main__":
    unittest.main()
