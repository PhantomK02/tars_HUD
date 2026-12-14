"""Long-lived Claude Code token for TARS HUD only.

`claude setup-token` gives a token for unattended runs (it uses your Claude subscription). Set as a Windows user
variable it reaches every program, and some (other Claude clients) misbehave with it. Instead, keep it in a file
next to config.toml, `.claude-token` (ignored by git), and the HUD server and delegate.py put it in their own
environment only: the TARS session and every delegated `claude -p` inherit it, nothing else on the machine does.
Without the file, Claude Code uses your normal login.
"""

from __future__ import annotations

import os
from pathlib import Path

VAR = "CLAUDE_CODE_OAUTH_TOKEN"
FILE = ".claude-token"


def load(root: Path, env: dict | None = None) -> bool:
    """Put the token from <root>/.claude-token in `env` (this process's environment by default). True if loaded."""
    env = os.environ if env is None else env
    try:
        token = (root / FILE).read_text(encoding="utf-8-sig").strip()
    except OSError:
        return False
    if not token or any(c.isspace() for c in token):
        return False  # empty, or not a single token: leave the normal login in place
    env[VAR] = token
    return True
