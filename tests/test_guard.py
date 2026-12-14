"""TARS safety hook (orchestrator/.claude/hooks/guard.mjs): orders to systems with projects need --project or --hub."""

import json
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOOK = ROOT / "orchestrator" / ".claude" / "hooks" / "guard.mjs"


def allowed(command: str) -> bool:
    payload = json.dumps({"tool_name": "Bash", "tool_input": {"command": command}})
    run = subprocess.run(["node", str(HOOK)], input=payload, capture_output=True, text=True, encoding="utf-8",
                         cwd=HOOK.parent.parent.parent, timeout=30)
    return run.returncode == 0


@unittest.skipUnless(shutil.which("node"), "node not installed")
class NeedsProject(unittest.TestCase):
    def test_without_project_is_blocked(self):
        self.assertFalse(allowed('python scripts/delegate.py case "Explain the API" --background'))

    def test_project_after_the_text(self):
        self.assertTrue(allowed('python scripts/delegate.py case "Explain the API" --project demo --background'))

    def test_project_before_the_text(self):
        self.assertTrue(allowed('python scripts/delegate.py case --project demo "Explain the API"'))

    def test_hub(self):
        self.assertTrue(allowed('python scripts/delegate.py case "Daily briefing" --hub'))

    def test_separators_inside_the_text(self):
        for text in ("Option A; option B", "A | B", "A & B", "A && B"):
            with self.subTest(text=text):
                self.assertTrue(allowed(f'python scripts/delegate.py case "{text}" --project demo --background'))
                self.assertTrue(allowed(f"python scripts/delegate.py case '{text}' --project demo"))

    def test_flag_only_inside_the_text_does_not_count(self):
        self.assertFalse(allowed('python scripts/delegate.py case "use --project demo later"'))

    def test_flag_in_the_next_command_does_not_count(self):
        self.assertFalse(allowed('python scripts/delegate.py case "x"; echo --project demo'))
        self.assertFalse(allowed('python scripts/delegate.py case "x" & python scripts/delegate.py --projects case --project demo'))

    def test_other_systems_do_not_need_it(self):
        self.assertTrue(allowed('python scripts/delegate.py personal "What do I have today; anything urgent?"'))


if __name__ == "__main__":
    unittest.main()
