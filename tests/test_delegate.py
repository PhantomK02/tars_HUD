"""delegate.py: how a run ended (outcome), the STATUS line, pids, verification and timeouts. A fake `claude`
(tests/fake_claude.py) replays recorded results: no model, no network."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "orchestrator" / "scripts"))
import delegate  # noqa: E402

FIX = HERE / "fixtures"


def fixture(name: str) -> str:
    return (FIX / name).read_text(encoding="utf-8")


class StatusLine(unittest.TestCase):
    def test_variants(self):
        cases = {
            "Done.\nSTATUS: DONE — all good": ("DONE", "all good"),
            "**STATUS: BLOCKED** - no theme file": ("BLOCKED", "no theme file"),
            "STATUS: NEEDS_CONFIRMATION: push?": ("NEEDS_CONFIRMATION", "push?"),
            "`STATUS: done`": ("DONE", ""),
            "status: needs confirmation · which branch": ("NEEDS_CONFIRMATION", "which branch"),
        }
        for text, want in cases.items():
            self.assertEqual(delegate.status_line(text), want, text)

    def test_case_format_with_em_dash_hyphen_or_colon(self):
        # The line `case.py sync` writes in every project's CLAUDE.md uses an em dash before the reason.
        for sep in (" — ", " - ", ": ", " – "):
            for word in ("DONE", "BLOCKED", "NEEDS_CONFIRMATION"):
                text = f"Report.\n\nSTATUS: {word}{sep}the reason"
                self.assertEqual(delegate.status_line(text), (word, "the reason"), text)

    def test_missing_or_too_early(self):
        self.assertEqual(delegate.status_line("All done, tests pass."), (None, ""))
        early = "STATUS: DONE\n" + "\n".join(f"line {i}" for i in range(20))
        self.assertEqual(delegate.status_line(early), (None, ""))  # only the last lines count


class ClassifyResult(unittest.TestCase):
    def outcome(self, name: str, code: int = 0, stderr: str = "") -> tuple[str, str]:
        r = delegate.classify_result(code, fixture(name), stderr)
        return r["outcome"], r["reason"]

    def test_status_lines(self):
        self.assertEqual(self.outcome("result_done.json"), ("done", "dark mode added, tests pass"))
        self.assertEqual(self.outcome("result_blocked.json"), ("blocked", "no theme file in the workspace"))
        self.assertEqual(self.outcome("result_needs_confirmation.json")[0], "needs_confirmation")

    def test_no_status_line_is_unconfirmed(self):
        self.assertEqual(self.outcome("result_no_status.json")[0], "unconfirmed")

    def test_cut_short(self):
        self.assertEqual(self.outcome("result_max_turns.json"), ("interrupted", "max turns reached"))
        self.assertEqual(self.outcome("result_during_execution.json"), ("interrupted", "error during the run"))
        self.assertEqual(self.outcome("result_usage_limit.json"), ("interrupted", "usage limit"))
        self.assertEqual(self.outcome("result_hit_limit.json"), ("interrupted", "usage limit"))
        outcome, reason = self.outcome("result_api_error.json")
        self.assertEqual(outcome, "interrupted")
        self.assertTrue(reason.startswith("API Error: 529"))

    def test_task_about_rate_limits_is_not_interrupted(self):
        self.assertEqual(self.outcome("result_rate_limit_task.json"), ("done", "rate limit in place"))

    def test_limit_in_stderr_counts_only_when_the_run_did_not_finish_well(self):
        retry = "API Error (529 overloaded) · Retrying in 1 seconds…"
        self.assertEqual(self.outcome("result_done.json", stderr=retry)[0], "done")
        self.assertEqual(self.outcome("result_no_status.json", stderr="Claude usage limit reached")[0], "interrupted")

    def test_exit_code_and_timeout(self):
        r = delegate.classify_result(1, "", "Error: boom\n")
        self.assertEqual((r["outcome"], r["reason"]), ("failed", "exit code 1: Error: boom"))
        r = delegate.classify_result(-1, "", "", timed_out=True, timeout_min=30)
        self.assertEqual((r["outcome"], r["reason"]), ("interrupted", "timed out after 30 min"))


class Untrusted(unittest.TestCase):
    """Claude Code ignores additionalDirectories until the project's folder is trusted: say so, never fail silently."""

    STDERR = fixture("stderr_untrusted.txt")

    def test_a_finished_run_stays_unconfirmed_with_the_fix(self):
        res = delegate.untrusted(delegate.classify_result(0, fixture("result_done.json"), self.STDERR), self.STDERR, "billing")
        self.assertEqual(res["outcome"], "unconfirmed")
        self.assertTrue(res["reason"].startswith("project workspace not trusted (billing): run \"claude\" once"))
        self.assertNotIn("someone", res["reason"])  # no local path, only the slug

    def test_a_failed_run_keeps_failing_with_the_reason(self):
        res = delegate.untrusted(delegate.classify_result(1, "", self.STDERR), self.STDERR, "billing")
        self.assertEqual(res["outcome"], "failed")
        self.assertIn("not trusted", res["reason"])

    def test_without_the_warning_nothing_changes(self):
        res = delegate.classify_result(0, fixture("result_done.json"), "")
        self.assertEqual(delegate.untrusted(res, "", "billing"), res)


class Verify(unittest.TestCase):
    """verify_command results (CASE: case.py verify) and its placeholders."""

    def test_results(self):
        pass_ = "PASS billing (develop): npm test"
        skip = "SKIP billing (develop): no test_command"
        self.assertEqual(delegate.verify_result(0, pass_, [2]), "passed")
        self.assertEqual(delegate.verify_result(0, skip + "\n" + skip.replace("billing", "shop"), [2]), "skipped")
        self.assertEqual(delegate.verify_result(0, skip + "\n" + pass_, [2]), "passed")
        self.assertEqual(delegate.verify_result(0, "12 passed", []), "passed")  # plain test output
        self.assertEqual(delegate.verify_result(1, "FAIL billing (develop): npm test", [2]), "failed")
        self.assertEqual(delegate.verify_result(2, "unknown project: x", [2]), "error")
        self.assertEqual(delegate.verify_result(2, "pytest usage error", []), "failed")

    def test_placeholders(self):
        vc = ["python", "{system_dir}/scripts/case.py", "verify", "--project", "{project}", "--task", "{task}"]
        system = {"workdir": "/opt/case"}
        args = delegate.verify_args(vc, system, {"project": "billing", "task_ref": "BIL-013"})
        self.assertEqual(args[1:], ["/opt/case/scripts/case.py", "verify", "--project", "billing", "--task", "BIL-013"])
        args = delegate.verify_args(vc, system, {"project": "billing"})
        self.assertEqual(args[1:], ["/opt/case/scripts/case.py", "verify", "--project", "billing"])  # no task: no flag


class NewTask(unittest.TestCase):
    """Where an order goes: a project's folder (--project) or the system's hub (--hub), never both."""

    SYSTEM = {"id": "case", "workdir": "/opt/case", "requires_project": True, "project_env": "CASE_PROJECT",
              "workspace_command": ["x"], "hub_command": ["x"]}

    def test_hub_and_project_together_is_an_error(self):
        with self.assertRaises(SystemExit) as e:
            delegate.new_task(self.SYSTEM, "briefing", project="billing", hub=True)
        self.assertIn("not both", str(e.exception))

    def test_a_system_with_projects_needs_one_or_the_hub(self):
        with self.assertRaises(SystemExit):
            delegate.new_task(self.SYSTEM, "briefing")

    def test_hub_record(self):
        with mock.patch.object(delegate, "hub_workspace", lambda s: "/vaults/hub"):
            t = delegate.new_task(self.SYSTEM, "Daily briefing", hub=True)
        self.assertEqual((t["hub"], t["project"], t["cwd"]), (True, None, "/vaults/hub"))

    def test_no_hub_declared(self):
        with self.assertRaises(SystemExit):
            delegate.new_task({**self.SYSTEM, "hub_command": None}, "briefing", hub=True)


class SignIn(unittest.TestCase):
    """An expiring or expired Claude sign-in gets an explicit reason with the fix."""

    def test_expiring_keeps_the_outcome_with_a_warning(self):
        stderr = fixture("stderr_signin_expiring.txt")
        res = delegate.signin(delegate.classify_result(0, fixture("result_done.json"), stderr), stderr)
        self.assertEqual((res["outcome"], res["signin"]), ("done", "expiring"))
        self.assertEqual(res["warning"], "Claude sign-in expiring or expired: run `claude setup-token` for unattended jobs")

    def test_expired_fails_with_the_reason(self):
        stderr = fixture("stderr_signin_expired.txt")
        res = delegate.signin(delegate.classify_result(1, "", stderr), stderr)
        self.assertEqual((res["outcome"], res["signin"]), ("failed", "expired"))
        self.assertTrue(res["reason"].startswith("Claude sign-in expiring or expired: run `claude setup-token`"))

    def test_without_the_warning_nothing_changes(self):
        res = delegate.classify_result(0, fixture("result_done.json"), "")
        self.assertEqual(delegate.signin(res, ""), res)


class Execute(unittest.TestCase):
    """execute() end to end with the fake claude: record, pids, outcome and verification."""

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.args_file = self.tmp / "args.json"
        real_popen = subprocess.Popen

        def fake_popen(cmd, *a, **k):  # replace the claude executable, keep every argument; leave other commands
            if isinstance(cmd, list) and cmd and cmd[0] == "claude":
                cmd = [sys.executable, str(HERE / "fake_claude.py"), *cmd[1:]]
            return real_popen(cmd, *a, **k)

        self.patches = [
            mock.patch.object(delegate, "REGISTRY", self.tmp / "registry"),
            mock.patch.object(delegate, "claude_cli", lambda cfg: "claude"),
            mock.patch.object(delegate.subprocess, "Popen", fake_popen),
            mock.patch.dict(os.environ, {"FAKE_CLAUDE_ARGS": str(self.args_file)}),
        ]
        for p in self.patches:
            p.start()

    def tearDown(self):
        for p in reversed(self.patches):
            p.stop()

    def run_task(self, mode: str, system: dict | None = None, cfg: dict | None = None, **task) -> dict:
        system = {"id": "code", "workdir": str(self.tmp), **(system or {})}
        t = {"id": "t1", "system": "code", "task": "Add a dark mode", "status": "running", "session_id": "0000-test",
             "started": delegate.now(), "finished": None, "code": None, "result": "", **task}
        with mock.patch.dict(os.environ, {"FAKE_CLAUDE": mode}):
            return delegate.execute(cfg or {"systems": {"timeout_minutes": 30}}, system, t)

    def test_done_records_pids_session_and_outcome(self):
        t = self.run_task("result_done.json")
        self.assertEqual((t["status"], t["outcome"], t["code"]), ("done", "done", 0))
        self.assertTrue(t["pid"] and t["runner_pid"] == os.getpid())
        saved = json.loads((self.tmp / "registry" / "t1.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["outcome"], "done")
        argv = json.loads(self.args_file.read_text(encoding="utf-8"))["argv"]
        self.assertIn("--session-id", argv)
        self.assertEqual(argv[argv.index("--session-id") + 1], "0000-test")
        self.assertNotIn("--project", argv)  # the project travels in the environment only

    def test_project_reaches_the_session_only_through_the_environment(self):
        cwd = self.tmp / "workspace"
        cwd.mkdir()
        self.run_task("result_done.json", system={"project_env": "CASE_PROJECT"}, project="billing", cwd=str(cwd))
        seen = json.loads(self.args_file.read_text(encoding="utf-8"))
        self.assertEqual((seen["project"], Path(seen["cwd"])), ("billing", cwd))

    def test_verification_passes_and_fails(self):
        ok = f'"{sys.executable}" -c "print(\'12 passed\')"'
        t = self.run_task("result_done.json", system={"verify_command": ok})
        self.assertEqual((t["verify"]["ok"], t["verify"]["output"]), (True, "12 passed"))
        self.assertNotIn("phase", t)
        bad = f'"{sys.executable}" -c "import sys; print(\'1 failed\'); sys.exit(1)"'
        t = self.run_task("result_done.json", system={"verify_command": bad})
        self.assertEqual((t["verify"]["ok"], t["verify"]["code"]), (False, 1))

    def test_case_style_verification_end_to_end(self):
        sys.path.insert(0, str(HERE.parent / "server"))
        import orders

        # A stand-in for case.py verify: prints one line per repository and exits like CASE does.
        script = self.tmp / "verify.py"
        script.write_text(
            "import sys\n"
            "mode = sys.argv[1]\n"
            "if mode == 'skip':\n"
            "    print('SKIP billing (develop): no test_command')\n"
            "elif mode == 'missing':\n"
            "    print('unknown project: nope')\n"
            "    sys.exit(2)\n"
            "else:\n"
            "    print('FAIL billing (develop): npm test')\n"
            "    sys.exit(1)\n", encoding="utf-8")
        expected = {"skip": ("skipped", "unverified", "dim"), "missing": ("error", "verify_error", "amber"),
                    "fail": ("failed", "verify_failed", "red")}
        for mode, (result, key, tone) in expected.items():
            system = {"verify_command": ["python", str(script), mode], "verify_error_codes": [2]}
            t = self.run_task("result_done.json", system=system)
            self.assertEqual(t["verify"]["result"], result, mode)
            s = orders.classify(t, 0, None, None)
            self.assertEqual((s["key"], s["tone"]), (key, tone), mode)

    def test_hub_runs_without_a_project_and_without_verification(self):
        hub = self.tmp / "hub"
        hub.mkdir()
        system = {"project_env": "CASE_PROJECT", "verify_command": f'"{sys.executable}" -c "pass"'}
        # Even if the caller's environment has a project, the hub session must not inherit it.
        with mock.patch.dict(os.environ, {"CASE_PROJECT": "billing"}):
            t = self.run_task("result_done.json", system=system, hub=True, project=None, cwd=str(hub))
        seen = json.loads(self.args_file.read_text(encoding="utf-8"))
        self.assertIsNone(seen["project"])
        self.assertEqual(Path(seen["cwd"]), hub)
        self.assertTrue(json.loads((self.tmp / "registry" / "t1.json").read_text(encoding="utf-8"))["hub"])
        self.assertEqual(t["outcome"], "done")
        self.assertNotIn("verify", t)

    def test_no_verification_unless_done(self):
        t = self.run_task("result_blocked.json", system={"verify_command": f'"{sys.executable}" -c "pass"'})
        self.assertEqual(t["outcome"], "blocked")
        self.assertNotIn("verify", t)

    def test_untrusted_folder_end_to_end_without_paths(self):
        sys.path.insert(0, str(HERE.parent / "server"))
        import orders
        import systems

        cwd = self.tmp / "vault" / "projects" / "billing"
        cwd.mkdir(parents=True)
        system = {"project_env": "CASE_PROJECT", "verify_command": f'"{sys.executable}" -c "pass"'}
        t = self.run_task("untrusted", system=system, project="billing", cwd=str(cwd))
        self.assertEqual((t["outcome"], t["untrusted"]), ("unconfirmed", True))
        self.assertNotIn("verify", t)  # never "verified" when the repositories were out of reach
        t = self.run_task("untrusted-crash", system=system, project="billing", cwd=str(cwd))
        self.assertEqual(t["outcome"], "failed")
        self.assertIn("not trusted (billing)", t["reason"])
        self.assertIn("cannot read <project folder>", t["result"])
        state = orders.classify(t, 0, None, None)
        self.assertEqual((state["tone"], state["label"]), ("amber", "Project folder not trusted"))
        public = json.dumps({**systems.public_task(t), "state": state})
        for p in (str(cwd), str(cwd).replace("\\", "/"), str(self.tmp)):
            self.assertNotIn(p, public)

    def test_signin_end_to_end(self):
        sys.path.insert(0, str(HERE.parent / "server"))
        import orders

        t = self.run_task("signin-expiring")
        self.assertEqual((t["outcome"], t["signin"]), ("done", "expiring"))
        s = orders.classify(t, 0, None, None)
        self.assertEqual((s["key"], s["tone"], s["label"]), ("done", "amber", "Done · sign-in expiring"))
        self.assertIn("claude setup-token", s["reason"])
        t = self.run_task("signin-expired")
        self.assertEqual((t["outcome"], t["signin"]), ("failed", "expired"))
        s = orders.classify(t, 0, None, None)
        self.assertEqual((s["tone"], s["label"]), ("red", "Claude sign-in expired"))

    def test_plugin_dir_is_passed_only_when_it_exists(self):
        case = self.tmp / "case"
        (case / "plugin").mkdir(parents=True)
        system = {"path": str(self.tmp), "workdir": str(case), "plugin_dir": "{system_dir}/plugin"}
        self.run_task("result_done.json", system=system)
        argv = json.loads(self.args_file.read_text(encoding="utf-8"))["argv"]
        self.assertEqual(Path(argv[argv.index("--plugin-dir") + 1]), (case / "plugin").resolve())
        self.run_task("result_done.json", system={**system, "plugin_dir": "{system_dir}/missing"})
        self.assertNotIn("--plugin-dir", json.loads(self.args_file.read_text(encoding="utf-8"))["argv"])

    def test_cut_short_and_crash(self):
        self.assertEqual(self.run_task("result_usage_limit.json")["outcome"], "interrupted")
        t = self.run_task("crash")
        self.assertEqual((t["status"], t["outcome"]), ("failed", "failed"))
        self.assertIn("something went wrong", t["result"])

    def test_timeout_kills_the_run(self):
        t = self.run_task("sleep", cfg={"systems": {"timeout_minutes": 0}})
        self.assertEqual((t["outcome"], t["reason"]), ("interrupted", "timed out after 0 min"))
        self.assertFalse(delegate.procs.alive(t["pid"], t["pid_started"]))


if __name__ == "__main__":
    unittest.main()
