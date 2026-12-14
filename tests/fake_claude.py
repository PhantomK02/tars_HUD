"""Stands in for `claude -p` in the tests: prints a recorded result (tests/fixtures/result_*.json) or misbehaves on
purpose. Chosen with FAKE_CLAUDE (a fixture name, "sleep", "crash", "untrusted", "untrusted-crash", "signin-expiring"
or "signin-expired"); never calls a model or the network."""

import json
import os
import sys
import time
from pathlib import Path

mode = os.environ.get("FAKE_CLAUDE", "result_done.json")
here = os.getcwd()
repo = os.path.join(here, "..", "repos", "billing")
# The arguments delegate.py passes, so the tests can check them.
Path(os.environ["FAKE_CLAUDE_ARGS"]).write_text(json.dumps({"argv": sys.argv[1:], "cwd": here,
                                                            "project": os.environ.get("CASE_PROJECT")}), encoding="utf-8")
if mode == "sleep":
    time.sleep(30)
elif mode.startswith("untrusted"):
    # Claude Code's warning in a folder not trusted yet, naming the folder (a local path) and a repository.
    sys.stderr.write(f"Warning: Ignoring 1 permissions.additionalDirectories entry ({repo}) because this workspace "
                     f"has not been trusted. Run claude in {here} and accept.\n")
    if mode == "untrusted-crash":
        sys.stderr.write(f"Error: cannot read {here}{os.sep}src\n")
        sys.exit(1)
    sys.stdout.write((Path(__file__).parent / "fixtures" / "result_done.json").read_text(encoding="utf-8"))
elif mode == "signin-expiring":  # the run works, with the warning on stderr
    sys.stderr.write((Path(__file__).parent / "fixtures" / "stderr_signin_expiring.txt").read_text(encoding="utf-8"))
    sys.stdout.write((Path(__file__).parent / "fixtures" / "result_done.json").read_text(encoding="utf-8"))
elif mode == "signin-expired":  # the sign-in is gone: the run fails at once
    sys.stderr.write((Path(__file__).parent / "fixtures" / "stderr_signin_expired.txt").read_text(encoding="utf-8"))
    sys.exit(1)
elif mode == "crash":
    sys.stderr.write("Error: something went wrong\n")
    sys.exit(3)
else:
    sys.stdout.write((Path(__file__).parent / "fixtures" / mode).read_text(encoding="utf-8"))
