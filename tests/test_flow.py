"""flow.py: skills as agents (Skill tool, /<skill> commands, plugin prefixes) and the project of each session."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "server"))
from flow import FlowWatcher  # noqa: E402


class Skills(unittest.TestCase):
    def test_plugin_prefix_only_for_the_systems_own_plugin(self):
        from flow import skill_name
        self.assertEqual(skill_name("case:developer", {"case"}), "developer")
        self.assertEqual(skill_name("/case:developer", {"case"}), "developer")
        self.assertEqual(skill_name("developer", {"case"}), "developer")
        self.assertEqual(skill_name("other:developer", {"case"}), "other:developer")

    def test_skills_light_their_agent_until_the_next_one_or_the_end_of_the_turn(self):
        tmp = Path(tempfile.mkdtemp())
        (tmp / "reg").mkdir()
        (tmp / "reg" / "t1.json").write_text(json.dumps({"id": "t1", "system": "case", "project": "billing", "session_id": "s-1"}))
        rows = [
            {"type": "user", "message": {"content": "<command-name>/case:developer</command-name><command-args>BIL-1</command-args>"}},
            {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "a", "name": "Read", "input": {"file_path": "x/y.py"}}]}},
            {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "a", "content": "<command-name>/pm</command-name>"}]}},
            {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "b", "name": "Skill", "input": {"skill": "case:git-manager"}}]}},
            {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "c", "name": "Bash", "input": {"command": "git status"}}]}},
            {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "e", "name": "Skill", "input": {"skill": "other:pm"}}]}},
            {"type": "user", "message": {"content": "<command-name>/other:developer</command-name>"}},
            {"type": "user", "message": {"content": "<command-name>/compact</command-name>"}},
            {"type": "assistant", "message": {"content": [{"type": "text", "text": "ok"}], "stop_reason": "end_turn"}},
            {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "d", "name": "Read", "input": {"file_path": "z"}}]}},
        ]
        f = tmp / "s-1.jsonl"
        f.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
        w = FlowWatcher([], None, None, registry=tmp / "reg")
        w.offsets[f] = 0
        system = {"id": "case", "agents": [{"id": i} for i in ("pm", "developer", "git-manager")]}
        got = [(e["kind"], e["agent"], e["project"]) for e in w._read(system, f, f.stat().st_size)]
        self.assertEqual(got, [
            ("skill", "developer", "billing"),
            ("read", "developer", "billing"),
            ("skill", "git-manager", "billing"),
            ("command", "git-manager", "billing"),
            # Another plugin's pm starts (git-manager is no longer active) but it is not CASE's pm: no CASE agent lights.
            ("skill", "other:pm", "billing"),
            ("done", None, "billing"),
            ("read", None, "billing"),
        ])


class TaskFolders(unittest.TestCase):
    def test_project_and_hub_folders_from_the_registry_are_followed(self):
        import time
        tmp = Path(tempfile.mkdtemp())
        reg = tmp / "reg"
        reg.mkdir()
        for i, cwd in enumerate(["/vaults/work/projects/billing", "/vaults/hub"]):
            (reg / f"t{i}.json").write_text(json.dumps({"id": f"t{i}", "system": "case", "cwd": cwd, "hub": i == 1}))
        w = FlowWatcher([], None, None, registry=reg)
        self.assertEqual(set(w._task_dirs(time.time())), {("case", "/vaults/work/projects/billing"), ("case", "/vaults/hub")})


class SubagentsByDescription(unittest.TestCase):
    """CASE launches code-reviewer and refuter with the Agent tool (general-purpose); match_description in system.toml
    names them. Lit while they run, then the skill before them lights again at their tool_result."""

    SYSTEM = {"id": "case", "agents": [{"id": "developer"}, {"id": "pm"},
                                       {"id": "code-reviewer", "match_description": "— code review"},
                                       {"id": "refuter", "match_description": "— refutation round"}]}

    def test_both_formats_and_the_return_to_the_skill(self):
        tmp = Path(tempfile.mkdtemp())
        (tmp / "reg").mkdir()
        session = "s-2"
        agent = lambda i, desc: {"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": i, "name": "Agent", "input": {"subagent_type": "general-purpose", "description": desc}}]}}
        result = lambda i: {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": i, "content": "ok"}]}}
        rows = [
            {"type": "user", "message": {"content": "<command-name>/case:developer</command-name>"}},
            agent("r1", "BIL-013 — code review"),
            result("r1"),
            {"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "x", "name": "Edit", "input": {"file_path": "a.py"}}]}},
            agent("r2", "BIL-013 — refutation round 2"),
            result("r2"),
            agent("r3", "Search the docs"),  # an ordinary subagent: its type, and no return event
            result("r3"),
        ]
        main = tmp / f"{session}.jsonl"
        main.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
        # The reviewer's own transcript, as Claude Code writes it, with its description in meta.json.
        sub = tmp / session / "subagents"
        sub.mkdir(parents=True)
        (sub / "agent-a1.meta.json").write_text(json.dumps({"agentType": "general-purpose", "description": "BIL-013 — code review",
                                                            "toolUseId": "r1"}), encoding="utf-8")
        (sub / "agent-a1.jsonl").write_text(json.dumps({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": "g", "name": "Bash", "input": {"command": "git diff"}}]}}) + "\n", encoding="utf-8")

        w = FlowWatcher([], None, None, registry=tmp / "reg")
        got = []
        for f in (main, sub / "agent-a1.jsonl"):
            w.offsets[f] = 0
            got += [(e["kind"], e["agent"]) for e in w._read(self.SYSTEM, f, f.stat().st_size)]
        self.assertEqual(got, [
            ("skill", "developer"),
            ("agent", "code-reviewer"),
            ("back", "developer"),       # the review returned: developer again
            ("write", "developer"),
            ("agent", "refuter"),
            ("back", "developer"),
            ("agent", "general-purpose"),
            ("command", "code-reviewer"),  # the reviewer's own work, from its transcript
        ])


class LiveStatus(unittest.TestCase):
    """Generic live_status_dir JSON files (schema_version: 1) emit live_status + flow events and expire safely."""

    def test_active_dedup_clear_and_active_live(self):
        import os
        from datetime import datetime, timezone

        tmp = Path(tempfile.mkdtemp())
        live_dir = tmp / "case-live"
        live_dir.mkdir()
        system = {"id": "case", "live_status_dir": str(live_dir), "agents": [{"id": "code-reviewer"}]}
        w = FlowWatcher([system], None, None)

        now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        payload = {
            "schema_version": 1,
            "project": "billing",
            "agent": "code-reviewer",
            "phase": "gemini_code_review",
            "message": "Revisando BIL-014 con Gemini…",
            "task": "BIL-014",
            "model": "gemini-4-neon-high",
            "active": True,
            "pid": os.getpid(),
            "started_at": now_iso,
            "updated_at": now_iso,
        }
        status_file = live_dir / "billing.json"
        status_file.write_text(json.dumps(payload), encoding="utf-8")

        ev1 = w._scan_live(datetime.now(timezone.utc).timestamp())
        self.assertEqual([e["type"] for e in ev1], ["live_status", "flow"])
        self.assertTrue(ev1[0]["active"])
        self.assertEqual(ev1[0]["agent"], "code-reviewer")
        self.assertEqual(ev1[0]["message"], "Revisando BIL-014 con Gemini…")
        self.assertEqual(ev1[1]["kind"], "status")
        self.assertEqual(len(w.active_live()), 1)

        # Unchanged file emits nothing.
        self.assertEqual(w._scan_live(datetime.now(timezone.utc).timestamp()), [])

        # Setting active=False clears state and emits idle + done.
        payload["active"] = False
        payload["phase"] = "idle"
        payload["message"] = ""
        status_file.write_text(json.dumps(payload), encoding="utf-8")
        ev2 = w._scan_live(datetime.now(timezone.utc).timestamp())
        self.assertEqual([e["type"] for e in ev2], ["live_status", "flow"])
        self.assertFalse(ev2[0]["active"])
        self.assertEqual(ev2[1]["kind"], "done")
        self.assertEqual(w.active_live(), [])

    def test_stale_and_dead_pid_ignored_or_cleared(self):
        import os
        from datetime import datetime, timedelta, timezone
        from unittest.mock import patch

        tmp = Path(tempfile.mkdtemp())
        live_dir = tmp / "case-live"
        live_dir.mkdir()
        system = {"id": "case", "live_status_dir": str(live_dir), "agents": [{"id": "developer"}]}
        w = FlowWatcher([system], None, None)

        old_iso = (datetime.now(timezone.utc) - timedelta(seconds=300)).strftime("%Y-%m-%dT%H:%M:%SZ")
        f = live_dir / "billing.json"
        # Hook-emitted status (pid=None) expires after LIVE_TTL (180 s).
        f.write_text(json.dumps({
            "schema_version": 1,
            "project": "billing",
            "agent": "developer",
            "phase": "skill",
            "message": "Trabajando en BIL-014…",
            "active": True,
            "pid": None,
            "updated_at": old_iso,
        }), encoding="utf-8")
        self.assertEqual(w._scan_live(datetime.now(timezone.utc).timestamp()), [])

        # Reviewer status with an alive pid stays active past 180 s (Codex/Gemini allow up to 900 s).
        f.write_text(json.dumps({
            "schema_version": 1,
            "project": "billing",
            "agent": "code-reviewer",
            "phase": "codex_code_review",
            "message": "Revisando BIL-014 con Codex…",
            "active": True,
            "pid": os.getpid(),
            "updated_at": old_iso,
        }), encoding="utf-8")
        with patch("flow.procs.alive", return_value=True):
            evs = w._scan_live(datetime.now(timezone.utc).timestamp())
            self.assertEqual([e["type"] for e in evs], ["live_status", "flow"])
            self.assertEqual(evs[0]["phase"], "codex_code_review")

        # A half-written/corrupt file on disk does not falsely clear an active state.
        f.write_text("{truncated", encoding="utf-8")
        self.assertEqual(w._scan_live(datetime.now(timezone.utc).timestamp()), [])
        self.assertEqual(len(w.active_live()), 1)

        # Dead pid immediately clears the previously active state.
        fresh_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        f.write_text(json.dumps({
            "schema_version": 1,
            "project": "billing",
            "agent": "code-reviewer",
            "phase": "codex_code_review",
            "message": "Revisando BIL-014 con Codex…",
            "active": True,
            "pid": 999999,
            "updated_at": fresh_iso,
        }), encoding="utf-8")
        with patch("flow.procs.alive", return_value=False):
            cleared = w._scan_live(datetime.now(timezone.utc).timestamp())
            self.assertEqual([e["type"] for e in cleared], ["live_status", "flow"])
            self.assertFalse(cleared[0]["active"])
            self.assertEqual(w.active_live(), [])


class ReasoningAndCleanCommands(unittest.TestCase):
    """Agents emit readable reasoning lines and never dump raw local-path shell scripts."""

    def test_bash_prefers_description_and_sanitizes_raw_paths(self):
        from flow import classify

        self.assertEqual(
            classify("PowerShell", {"command": "$p='C:\\Users\\demo\\secret'; ls $p", "description": "Comprobar archivos del proyecto"}),
            ("command", "Comprobar archivos del proyecto"),
        )
        kind, detail = classify("PowerShell", {"command": "$p='C:\\Users\\demo\\secret'; ls $p"})
        self.assertEqual(kind, "command")
        self.assertNotIn("C:\\Users", detail)
        self.assertEqual(detail, "Inspeccionando archivos del proyecto")

        # CASE 0.22.0 ask / codex commands and secret redaction.
        self.assertEqual(classify("Bash", {"command": "python scripts/case.py ask code_review --project billing"}),
                         ("command", "Consultando al revisor externo"))
        self.assertEqual(classify("Bash", {"command": "python scripts/case.py codex --project billing"}),
                         ("command", "Consultando a Codex"))
        _, desc = classify("Bash", {"command": "curl ...", "description": "Usar Bearer abcdef1234567890 en C:/Users/demo/app.py"})
        self.assertNotIn("abcdef1234567890", desc)
        self.assertNotIn("C:/Users", desc)
        self.assertIn("[redacted]", desc)

    def test_mid_turn_text_and_thinking_emit_thought_but_end_turn_does_not(self):
        tmp = Path(tempfile.mkdtemp())
        f = tmp / "s-3.jsonl"
        rows = [
            {"type": "assistant", "message": {"content": [
                {"type": "thinking", "thinking": "Voy a revisar la configuración antes de editar."},
                {"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": "a/b.py"}},
            ]}},
            {"type": "assistant", "message": {"content": [
                {"type": "text", "text": "Ahora compruebo los tests en C:\\Users\\demo\\repo\\tests."},
                {"type": "tool_use", "id": "t2", "name": "Bash", "input": {"command": "pytest", "description": "Ejecutar suite de tests"}},
            ]}},
            {"type": "assistant", "message": {"stop_reason": "end_turn", "content": [
                {"type": "text", "text": "Todo listo, tests en verde."},
            ]}},
        ]
        f.write_text("\n".join(json.dumps(r) for r in rows) + "\n", encoding="utf-8")
        w = FlowWatcher([], None, None)
        w.offsets[f] = 0
        evs = w._read({"id": "case", "agents": []}, f, f.stat().st_size)
        thoughts = [e["detail"] for e in evs if e["kind"] == "thought"]
        self.assertEqual(thoughts, [
            "Voy a revisar la configuración antes de editar.",
            "Ahora compruebo los tests en repo/tests.",
        ])


if __name__ == "__main__":
    unittest.main()
