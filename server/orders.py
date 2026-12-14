"""State of each order TARS delegated, from files and processes only (no model calls, nothing written).

For a running task: is its process alive (shared/procs.py, pid plus start time), when did its session last do
something, and is a tool still open (a tool_use without its tool_result) or a command running in the background.
For a finished one: the outcome delegate.py recorded (STATUS line, interruption, failure) and the verification.

    working             alive, active in the last N minutes                      teal
    waiting             alive, a tool is open (or a background command started)  teal  "Waiting on `npm test` · 6 min"
    verifying           the run ended DONE and verify_command is running         teal
    quiet               alive, no open tool, nothing for N minutes               amber
    crashed             the record says running but both processes are gone       red
    interrupted         usage limit, max turns, an error during the run, timeout  red
    failed              claude exited with an error                               red
    unconfirmed         finished without a STATUS line                            amber
    blocked             STATUS: BLOCKED                                           amber
    needs_confirmation  STATUS: NEEDS_CONFIRMATION                                amber
    done                STATUS: DONE, no verify_command                           green
    verified            STATUS: DONE and verify_command passed                    green
    verify_failed       STATUS: DONE but verify_command failed                    red
    unverified          STATUS: DONE, verify_command ran but had nothing to check grey  "Done · no verification configured"
    verify_error        STATUS: DONE, verify_command could not run as configured  amber (CASE: unknown project/task)

STATUS: DONE means the *order* finished. It is never turned into the state of a project's task (CASE's tasks only
change state in CASE, and only the user marks them done).

N is `quiet_minutes` in the system's system.toml (5 by default). A background command keeps a task "waiting" for
at most 3 × N minutes, so a real hang does not hide behind it.
"""

from __future__ import annotations

import json
import re
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "shared"))
import procs  # noqa: E402

PROJECTS = Path.home() / ".claude" / "projects"
TAIL = 256_000        # bytes read from the end of a transcript
CRASH_GRACE = 10      # seconds after the last record update before a dead process counts as crashed
DEFAULT_QUIET = 5     # minutes
BACKGROUND_FACTOR = 3

TONE = {"working": "teal", "waiting": "teal", "verifying": "teal", "quiet": "amber", "crashed": "red",
        "interrupted": "red", "failed": "red", "unconfirmed": "amber", "blocked": "amber", "needs_confirmation": "amber",
        "done": "ok", "verified": "ok", "verify_failed": "red", "unverified": "dim", "verify_error": "amber"}


def _slug(path: str) -> str:
    return re.sub(r"[^A-Za-z0-9]", "-", path)


def _ts(value: Any) -> float | None:
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except (TypeError, ValueError):
        return None


def _short(text: Any, n: int = 80) -> str:
    text = " ".join(str(text).split())
    return text if len(text) <= n else text[: n - 1] + "…"


def _tool_detail(name: str, data: dict) -> str:
    for key in ("command", "description", "file_path", "pattern", "url", "query", "skill", "prompt"):
        if data.get(key):
            return _short(data[key])
    return name


def transcript_path(task: dict) -> Path | None:
    if not task.get("cwd") or not task.get("session_id"):
        return None
    return PROJECTS / _slug(task["cwd"]) / f"{task['session_id']}.jsonl"


def activity(lines: list[str], fallback: float | None = None) -> dict:
    """What a session is doing, from the last lines of its transcript:
    {last: epoch of the last row, open_tool: {name, detail, since} | None, background: {detail, since} | None}.
    `fallback` (the file's modification time) is used only when no row has a timestamp."""
    last = None
    open_tools: dict[str, dict] = {}
    background = None
    for raw in lines:
        try:
            row = json.loads(raw)
        except (json.JSONDecodeError, TypeError):
            continue
        if not isinstance(row, dict):
            continue
        t = _ts(row.get("timestamp"))
        if t:
            last = t if last is None else max(last, t)
        content = (row.get("message") or {}).get("content")
        if not isinstance(content, list):
            continue
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_use":
                data = block.get("input") or {}
                name = block.get("name", "")
                open_tools[str(block.get("id"))] = {"name": name, "detail": _tool_detail(name, data), "since": t}
                # A new action ends the wait on an earlier background command.
                background = None
                if name in ("Bash", "PowerShell") and data.get("run_in_background"):
                    background = {"detail": _short(data.get("command", "")), "since": t, "id": str(block.get("id"))}
            elif block.get("type") == "tool_result":
                open_tools.pop(str(block.get("tool_use_id")), None)
    if background and background["id"] in open_tools:
        background = None  # still open: it counts as an open tool
    elif background:
        background.pop("id", None)
    open_tool = max(open_tools.values(), key=lambda x: x["since"] or 0) if open_tools else None
    return {"last": last if last is not None else fallback, "open_tool": open_tool, "background": background}


def read_tail(path: Path) -> list[str]:
    with open(path, "rb") as fh:
        size = fh.seek(0, 2)
        fh.seek(max(0, size - TAIL))
        data = fh.read()
    lines = data.decode("utf-8", "replace").split("\n")
    return lines[1:] if size > TAIL else lines  # the first line of a partial read is cut


def _minutes(seconds: float) -> int:
    return max(1, round(seconds / 60))


def classify(task: dict, now: float, alive: bool | None, act: dict | None, quiet_minutes: float = DEFAULT_QUIET,
             record_age: float = 1e9) -> dict:
    """The state of one task: {key, label, tone, reason, since}. Pure: every input is passed in, for the tests.
    A run that warned its Claude sign-in is about to end keeps its state, in amber, with the warning as the reason."""
    st = _classify(task, now, alive, act, quiet_minutes, record_age)
    if task.get("signin") == "expiring" and st["tone"] in ("teal", "ok"):
        st = {**st, "tone": "amber", "label": f"{st['label']} · sign-in expiring", "reason": task.get("warning") or st["reason"]}
    return st


def _classify(task: dict, now: float, alive: bool | None, act: dict | None, quiet_minutes: float,
              record_age: float) -> dict:

    def state(key: str, label: str, reason: str = "", since: float | None = None) -> dict:
        return {"key": key, "label": label, "tone": TONE[key], "reason": reason, "since": since}

    started = _ts(task.get("started"))
    if task.get("status") == "running":
        if alive is False and record_age > CRASH_GRACE:
            return state("crashed", "Crashed", "The process ended without writing a result.", started)
        if task.get("phase") == "verifying":
            return state("verifying", "Verifying", "Running verify_command, no model involved.", started)
        act = act or {}
        last = act.get("last") or started or now
        idle = max(0.0, now - last)
        if tool := act.get("open_tool"):
            since = tool.get("since") or last
            return state("waiting", f"Waiting on {tool['detail']} · {_minutes(now - since)} min",
                         f"{tool['name']} is still running; not a hang.", since)
        bg = act.get("background")
        if bg and idle < BACKGROUND_FACTOR * quiet_minutes * 60:
            return state("waiting", f"Waiting on background {bg['detail']} · {_minutes(idle)} min",
                         "A command runs in the background.", bg.get("since") or last)
        if idle >= quiet_minutes * 60:
            return state("quiet", f"No activity for {_minutes(idle)} min",
                         "The process is alive but has done nothing; no tool is running.", last)
        return state("working", "Working", "", last)

    finished = _ts(task.get("finished"))
    outcome, reason = task.get("outcome"), task.get("reason") or ""
    if task.get("signin") == "expired":
        return state("failed" if outcome != "interrupted" else "interrupted", "Claude sign-in expired", reason, finished)
    if outcome is None:  # records written before outcomes existed
        return state("done", "Finished", "", finished) if task.get("status") == "done" else state("failed", "Failed", "", finished)
    if outcome == "done":
        v = task.get("verify")
        if v is None:
            return state("done", "Done", reason, finished)
        result = v.get("result") or ("passed" if v.get("ok") else "failed")  # records from before `result`
        out = (v.get("output") or "")[-300:]
        if result == "passed":
            return state("verified", "Verified", reason, finished)
        if result == "skipped":
            return state("unverified", "Done · no verification configured", out, finished)
        if result == "error":
            return state("verify_error", "Done · verification not run", out, finished)
        return state("verify_failed", "Verification failed", out, finished)
    labels = {"interrupted": "Interrupted", "failed": "Failed", "unconfirmed": "Finished without confirming",
              "blocked": "Blocked", "needs_confirmation": "Needs confirmation"}
    if outcome not in labels:
        return state("unconfirmed", "Finished without confirming", reason, finished)
    if task.get("untrusted"):
        # Not a fault of the system: one step for the user (trust the project's folder). Amber, with the fix.
        return {**state(outcome, "Project folder not trusted", reason, finished), "tone": "amber"}
    label = labels[outcome] + (f": {reason}" if outcome in ("interrupted", "blocked", "needs_confirmation") and reason else "")
    return state(outcome, _short(label, 90), reason, finished)


class OrderStates:
    """Adds `state` to the tasks the HUD shows. Transcript reads are cached by file size and time."""

    def __init__(self, systems: list[dict], registry: Path):
        self.quiet = {s["id"]: float(s.get("quiet_minutes") or DEFAULT_QUIET) for s in systems}
        self.registry = registry
        self.cache: dict[Path, tuple[float, int, dict]] = {}

    def _activity(self, task: dict) -> dict | None:
        path = transcript_path(task)
        if not path:
            return None
        try:
            st = path.stat()
        except OSError:
            return None  # the session has not written anything yet
        hit = self.cache.get(path)
        if hit and hit[0] == st.st_mtime and hit[1] == st.st_size:
            return hit[2]
        act = activity(read_tail(path), fallback=st.st_mtime)
        self.cache[path] = (st.st_mtime, st.st_size, act)
        return act

    def annotate(self, tasks: list[dict]) -> list[dict]:
        now = time.time()
        for t in tasks:
            alive = None
            act = None
            age = 1e9
            if t.get("status") == "running":
                checks = [procs.alive(t.get("pid"), t.get("pid_started")), procs.alive(t.get("runner_pid"), t.get("runner_started"))]
                known = [c for c in checks if c is not None]
                alive = any(known) if known else None
                act = self._activity(t)
                try:
                    age = now - (self.registry / f"{t['id']}.json").stat().st_mtime
                except OSError:
                    pass
            t["state"] = classify(t, now, alive, act, self.quiet.get(t.get("system"), DEFAULT_QUIET), age)
        return tasks
