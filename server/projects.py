"""Projects of the systems that declare a `status_command` in their system.toml (CASE is the first one).

The HUD runs that command (read-only, no model calls) from the system's folder and uses its output only when it
exits 0 with a status valid against the system's schema (`status_schema`). Otherwise it shows the system's sample
data, marked as such, with the reason. Only a whitelist of fields reaches the browser, so local paths never do. It
also remembers the project the user picked for each system (data/active_project.json) and turns it into one line of
context for TARS.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import subprocess
import time
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger("tars-hud.projects")

SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")  # CASE's schema
# CASE's task states, as they are: superseded is a closed task shown in grey. Nothing is mapped to anything else.
TASK_STATUS = ("backlog", "in_progress", "blocked", "review", "done", "superseded")
PRIORITY = ("low", "medium", "high")
RULE_LEVEL = ("info", "warn", "block")
PR_STATE = ("open", "merged", "declined", "unknown")
TIMEOUT = 3          # seconds; the contract is under half a second
MAX_OUT = 2_000_000  # bytes of JSON accepted from the command
MIN_AGE = 8          # seconds a result is reused, however many clients ask


def command(system: dict, extra: list[str] | None = None) -> list[str] | None:
    """The status command ready to run, or None while the system is not installed (no system_dir, or a file the
    command names under {system_dir} does not exist yet)."""
    cmd, wd = system.get("status_command"), system.get("workdir")
    if not cmd or not wd:
        return None
    out = []
    for arg in cmd:
        if "{system_dir}" in arg:
            arg = arg.replace("{system_dir}", wd)
            if not Path(arg).exists():
                return None
        out.append(arg)
    if out[0] in ("python", "python3"):
        out[0] = shutil.which(out[0]) or shutil.which("python") or out[0]
    return out + (extra or [])


def validate(data: Any, schema_file: str | None) -> str | None:
    """First schema error, or None when the status is valid (or the system declares no schema)."""
    if not schema_file:
        return None
    try:
        import jsonschema
    except ImportError:
        return "jsonschema is not installed (pip install -r requirements.txt)"
    schema = json.loads(Path(schema_file).read_text(encoding="utf-8"))
    validator = jsonschema.Draft202012Validator(schema, format_checker=jsonschema.FormatChecker())
    errors = sorted(validator.iter_errors(data), key=lambda e: list(map(str, e.path)))
    if not errors:
        return None
    e = errors[0]
    where = "/".join(map(str, e.path)) or "root"
    return f"invalid status at {where}: {e.message[:160]}"


# ---------- whitelist of what reaches the browser ----------

def _s(v: Any, n: int = 200) -> str:
    if isinstance(v, bool) or not isinstance(v, (str, int, float)):
        return ""
    return " ".join(str(v).split())[:n]


def _opt(v: Any, n: int = 200) -> str | None:
    """Optional text: null stays null."""
    return _s(v, n) or None


def _url(v: Any) -> str | None:
    v = _s(v, 500)
    return v if re.match(r"^https?://[^@\s]+$", v) else None


def _list(v: Any, fn: Callable[[Any], dict | None], n: int) -> list[dict]:
    if not isinstance(v, list):
        return []
    return [x for x in (fn(i) for i in v[:n]) if x]


def _pr(v: Any) -> dict | None:
    if not isinstance(v, dict) or not _url(v.get("url")):
        return None
    num = v.get("number")
    state = _s(v.get("state"), 20)
    return {"number": num if isinstance(num, int) and not isinstance(num, bool) else None, "url": _url(v.get("url")),
            "state": state if state in PR_STATE else "unknown"}


def _task(v: Any) -> dict | None:
    # A task in a state outside the contract is dropped (CASE reports it in `errors`), never shown as another state.
    if not isinstance(v, dict) or not _s(v.get("id")) or v.get("status") not in TASK_STATUS:
        return None
    return {
        "id": _s(v.get("id"), 40),
        "title": _s(v.get("title"), 300),
        "status": v["status"],
        "priority": v.get("priority") if v.get("priority") in PRIORITY else "medium",
        "agent": _opt(v.get("agent"), 60),
        "updated": _opt(v.get("updated"), 40),
        "branch": _opt(v.get("branch"), 200),
        "pr": _pr(v.get("pr")),
    }


def _repo(v: Any) -> dict | None:
    if not isinstance(v, dict) or not _s(v.get("name")):
        return None
    return {"name": _s(v.get("name"), 120), "provider": _s(v.get("provider"), 30) or "none",
            "branch": _opt(v.get("branch"), 200), "url": _url(v.get("url"))}


def _rule(v: Any) -> dict | None:
    if not isinstance(v, dict) or not _s(v.get("text")):
        return None
    level = v.get("level")
    return {"text": _s(v.get("text"), 160), "level": level if level in RULE_LEVEL else "warn"}


def _journal(v: Any) -> dict | None:
    if not isinstance(v, dict) or not (_s(v.get("summary")) or _s(v.get("date"))):
        return None
    return {"date": _opt(v.get("date"), 40), "summary": _s(v.get("summary"), 400)}


def _research(v: Any) -> dict | None:
    if not isinstance(v, dict) or not _s(v.get("title")):
        return None
    return {"title": _s(v.get("title"), 200), "date": _opt(v.get("date"), 40)}


def _error(v: Any) -> dict | None:
    if not isinstance(v, dict) or not _s(v.get("message")):
        return None
    return {"vault": _s(v.get("vault"), 64), "message": _s(v.get("message"), 300)}


def _project(v: Any) -> dict | None:
    if not isinstance(v, dict) or not SLUG.match(_s(v.get("slug"), 64)):
        return None
    tasks = _list(v.get("tasks"), _task, 300)
    current = _s(v.get("current_task"), 40)
    return {
        "slug": _s(v.get("slug"), 64),
        "name": _s(v.get("name"), 120) or _s(v.get("slug"), 64),
        "vault": _s(v.get("vault"), 64),
        "prefix": _s(v.get("prefix"), 10),
        "state": _s(v.get("state"), 30),
        "git_provider": _s(v.get("git_provider"), 30),
        "rules": _list(v.get("rules"), _rule, 10),
        "current_task": current if any(t["id"] == current for t in tasks) else None,
        "tasks": tasks,
        "repos": _list(v.get("repos"), _repo, 20),
        "journal": _list(v.get("journal"), _journal, 5),
        "research": _list(v.get("research"), _research, 5),
    }


def sanitize(raw: Any) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("the status is not a JSON object")
    projects = _list(raw.get("projects"), _project, 200)
    vaults = _list(raw.get("vaults"), lambda v: {"id": _s(v.get("id"), 64), "name": _s(v.get("name"), 120) or _s(v.get("id"), 64)}
                   if isinstance(v, dict) and _s(v.get("id")) else None, 20)
    known = {v["id"] for v in vaults}
    for p in projects:  # a project in a vault the list forgot still gets a group
        if p["vault"] not in known:
            known.add(p["vault"])
            vaults.append({"id": p["vault"], "name": p["vault"] or "Projects"})
    version = raw.get("schema_version")
    return {"schema_version": version if isinstance(version, int) else None, "generated_at": _s(raw.get("generated_at"), 40),
            "vaults": vaults, "projects": projects, "errors": _list(raw.get("errors"), _error, 20)}


# ---------- cache, active project and context ----------

class Projects:
    def __init__(self, systems: list[dict], state_file: Path):
        self.systems = {s["id"]: s for s in systems if s.get("status_command") or s.get("status_sample")}
        self.state_file = state_file
        self.cache: dict[str, dict] = {}
        self.lock = asyncio.Lock()
        try:
            saved = json.loads(state_file.read_text(encoding="utf-8"))
            self.active: dict[str, str] = {k: v for k, v in saved.items() if k in self.systems and isinstance(v, str)}
        except Exception:
            self.active = {}

    async def status(self) -> dict:
        async with self.lock:
            now = time.time()
            for sid, s in self.systems.items():
                prev = self.cache.get(sid)
                if not prev or now - prev["at"] >= MIN_AGE:
                    self.cache[sid] = await asyncio.to_thread(self._fetch, s, prev)
        return {"systems": {sid: {k: v for k, v in c.items() if k != "at"} for sid, c in self.cache.items()},
                "active": self.active}

    def _fetch(self, s: dict, prev: dict | None) -> dict:
        """Live data only when the command exits 0 with a valid status. Otherwise the last live data marked stale,
        or the sample with the reason, or an error."""
        now = time.time()
        stamp = datetime.now().isoformat(timespec="seconds")
        cmd = command(s)
        if cmd is None:
            reason = "Not installed: set system_dir in config.local.toml."
        else:
            hidden = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
            try:
                r = subprocess.run(cmd, cwd=s["workdir"], capture_output=True, stdin=subprocess.DEVNULL, timeout=TIMEOUT, **hidden)
                if len(r.stdout) > MAX_OUT:
                    raise RuntimeError("the status is too large")
                if r.returncode:
                    out = r.stdout.decode("utf-8", "replace").strip()
                    err = r.stderr.decode("utf-8", "replace").strip().splitlines()[-1:]
                    try:
                        msg = json.loads(out).get("error") if out else None
                    except (json.JSONDecodeError, AttributeError):
                        msg = None
                    raise RuntimeError(str(msg or (err[0] if err else f"exit code {r.returncode}"))[:300])
                raw = json.loads(r.stdout.decode("utf-8", "replace"))
                problem = validate(raw, s.get("status_schema"))
                if problem:
                    raise RuntimeError(problem)
                return {"source": "live", "data": sanitize(raw), "error": None, "stale": False, "fetched_at": stamp, "at": now}
            except subprocess.TimeoutExpired:
                reason = f"The status command took more than {TIMEOUT} s."
            except Exception as exc:  # noqa: BLE001 - shown in the HUD, never fatal
                reason = f"The status command failed: {exc}"
            log.warning("%s: %s", s["id"], reason)
            if prev and prev.get("source") == "live" and prev.get("data"):
                return {**prev, "stale": True, "error": reason, "at": now}  # keep the last good data, marked as stale
        if s.get("status_sample"):
            try:
                data = sanitize(json.loads(Path(s["status_sample"]).read_text(encoding="utf-8")))
                return {"source": "sample", "data": data, "error": reason, "stale": False, "fetched_at": stamp, "at": now}
            except Exception as exc:  # noqa: BLE001
                reason = f"{reason} Sample data unreadable: {exc}"
        return {"source": "error", "data": None, "error": reason, "stale": False, "fetched_at": stamp, "at": now}

    def known(self, sid: str) -> list[str]:
        data = (self.cache.get(sid) or {}).get("data") or {}
        return [p["slug"] for p in data.get("projects", [])]

    def set_active(self, sid: str, slug: str) -> str | None:
        """Error message, or None once saved."""
        if sid not in self.systems:
            return f"{sid} has no projects."
        if not SLUG.match(slug):
            return "Invalid project name."
        known = self.known(sid)
        if known and slug not in known:
            return f"There is no project {slug} in {sid}."
        self.active[sid] = slug
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.active), encoding="utf-8")
        tmp.replace(self.state_file)
        return None

    def context(self) -> str:
        """Lines added before each message to TARS."""
        lines = []
        for sid in self.systems:
            if (self.cache.get(sid) or {}).get("source") == "sample":
                lines.append(f"[HUD] {sid} is not installed: the HUD shows fictional sample projects. Do not delegate to it.")
                continue
            known = ", ".join(self.known(sid)) or "unknown"
            slug = self.active.get(sid)
            if slug:
                lines.append(f"[HUD] Active {sid} project: {slug} (known {sid} projects: {known}). Delegate {sid} work "
                             f"with --project {slug}; if the request names another project, confirm it with the user first.")
            else:
                lines.append(f"[HUD] No {sid} project selected (known: {known}). Ask the user which project before "
                             f"delegating to {sid}.")
        return "\n".join(lines)
