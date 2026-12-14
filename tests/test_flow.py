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


if __name__ == "__main__":
    unittest.main()
