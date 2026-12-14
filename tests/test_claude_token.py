"""The HUD's own Claude token (.claude-token): loaded into the server's and delegate.py's environment only, and
inherited by the sessions they start. Fake tokens only."""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "shared"))
import claude_token  # noqa: E402

FAKE = "sk-ant-oat01-FAKE-test-token"


class Load(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp())

    def test_loads_the_file_into_the_given_environment(self):
        (self.root / ".claude-token").write_text("﻿" + FAKE + "\r\n", encoding="utf-8")  # BOM and newline from Notepad
        env: dict = {}
        self.assertTrue(claude_token.load(self.root, env))
        self.assertEqual(env, {"CLAUDE_CODE_OAUTH_TOKEN": FAKE})

    def test_no_file_or_a_bad_one_leaves_the_normal_login(self):
        env: dict = {}
        self.assertFalse(claude_token.load(self.root, env))
        (self.root / ".claude-token").write_text("   \n", encoding="utf-8")
        self.assertFalse(claude_token.load(self.root, env))
        (self.root / ".claude-token").write_text("two words", encoding="utf-8")
        self.assertFalse(claude_token.load(self.root, env))
        self.assertEqual(env, {})

    def test_child_processes_inherit_it(self):
        (self.root / ".claude-token").write_text(FAKE, encoding="utf-8")
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("CLAUDE_CODE_OAUTH_TOKEN", None)
            claude_token.load(self.root)
            out = subprocess.run([sys.executable, "-c", "import os; print(os.environ.get('CLAUDE_CODE_OAUTH_TOKEN'))"],
                                 capture_output=True, text=True).stdout.strip()
        self.assertEqual(out, FAKE)
        self.assertNotEqual(os.environ.get("CLAUDE_CODE_OAUTH_TOKEN"), FAKE)  # restored after the test

    def test_the_token_file_is_ignored_by_git(self):
        r = subprocess.run(["git", "check-ignore", "-q", ".claude-token"], cwd=ROOT)
        self.assertEqual(r.returncode, 0)


if __name__ == "__main__":
    unittest.main()
