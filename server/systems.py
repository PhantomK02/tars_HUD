"""Agent systems (systems/<id>/system.toml) and the task registry written by orchestrator/scripts/delegate.py.

Read-only: the HUD never writes here.
"""

from __future__ import annotations

import json
import logging
import tempfile
import tomllib
from pathlib import Path

log = logging.getLogger("tars-hud.systems")

# Keys the browser never gets: local paths and commands.
PRIVATE = {"path", "workdir", "status_command", "status_sample", "status_schema", "workspace_command", "project_env",
           "verify_command", "hub_command"}
# Task registry fields that stay on this machine (the folder a project's session ran in).
PRIVATE_TASK = {"cwd"}


def workdir(folder: Path, meta: dict, local: dict) -> str | None:
    """Folder where the system runs: `system_dir` from config.toml ([systems.<id>]) or system.toml, relative to the
    system folder. Absent means the system folder itself; an empty value means it must be set in config.toml (None
    until it is)."""
    value = local.get("system_dir") if local.get("system_dir") else meta.get("system_dir")
    if value is None:
        return str(folder)
    if not str(value).strip():
        return None
    return str((folder / str(value)).resolve())


def system_files(bases: list[Path]) -> list[Path]:
    """system.toml files of every folder, in order; a system id found twice keeps the first one."""
    seen: set[str] = set()
    out = []
    for base in bases:
        for f in sorted(base.glob("*/system.toml")):
            if f.parent.name in seen:
                log.warning("skipping %s: there is already a system called %s", f, f.parent.name)
                continue
            seen.add(f.parent.name)
            out.append(f)
    return out


def load_systems(bases: Path | list[Path], local: dict | None = None) -> list[dict]:
    """Every system.toml under `bases` (the repository's systems/ and the private folders listed in
    [systems] extra). `local` is config.toml's [systems] table: [systems.<id>] holds settings of this machine (such
    as system_dir) that do not belong in the repository."""
    local = local or {}
    disabled = {str(x) for x in local.get("disabled", [])} if isinstance(local.get("disabled"), list) else set()
    out = []
    for f in system_files(bases if isinstance(bases, list) else [bases]):
        if f.parent.name in disabled:
            continue
        try:
            meta = tomllib.loads(f.read_text(encoding="utf-8"))
        except (OSError, tomllib.TOMLDecodeError):
            log.exception("skipping %s", f)
            continue
        sid = f.parent.name
        mine = local.get(sid) if isinstance(local.get(sid), dict) else {}
        sample = meta.get("status_sample")
        command = meta.get("status_command")
        out.append({
            "id": sid,
            "name": meta.get("name", sid),
            "description": meta.get("description", ""),
            "icon": meta.get("icon", "bot"),
            "order": meta.get("order", 100),
            "path": str(f.parent),
            "workdir": workdir(f.parent, meta, mine),
            "status_command": [str(a) for a in command] if isinstance(command, list) and command else None,
            "status_sample": str((f.parent / sample).resolve()) if sample else None,
            "workspace_command": meta.get("workspace_command") or None,
            "hub_command": meta.get("hub_command") or None,
            "status_schema": str((f.parent / meta["status_schema"]).resolve()) if meta.get("status_schema") else None,
            "requires_project": bool(meta.get("requires_project", False)),
            "quiet_minutes": meta.get("quiet_minutes", 5),
            "plugin": meta.get("plugin") or None,
            "status_prompt": bool(meta.get("status_prompt", False)),
            "verify_command": meta.get("verify_command") or None,
            "live_status_dir": str(meta["live_status_dir"]).replace("{temp}", tempfile.gettempdir()) if meta.get("live_status_dir") else None,
            "project_env": meta.get("project_env") or None,
            "agents": [
                {"id": a["id"], "name": a.get("name", a["id"]), "icon": a.get("icon", "bot"),
                 **({"match_description": str(a["match_description"])} if a.get("match_description") else {})}
                for a in meta.get("agents", []) if a.get("id")
            ],
        })
    return sorted(out, key=lambda s: (s["order"], s["id"]))


def has_projects(s: dict) -> bool:
    return bool(s.get("status_command") or s.get("status_sample"))


def public(systems: list[dict]) -> list[dict]:
    """What the browser gets (no local paths or commands)."""
    return [
        {**{k: v for k, v in s.items() if k not in PRIVATE}, "projects": has_projects(s), "configured": s["workdir"] is not None,
         "hub": bool(s.get("hub_command"))}
        for s in systems
    ]


def describe(systems: list[dict]) -> str:
    """One line per system, for TARS's context."""
    lines = []
    for s in systems:
        agents = ", ".join(a["name"] for a in s["agents"])
        line = f"- {s['id']}: {s['name']}. {s['description']}" + (f" Agents: {agents}." if agents else "")
        if s["requires_project"]:
            line += f" Every task needs --project <slug>; list projects with `python scripts/delegate.py --projects {s['id']}`."
            if s.get("hub_command"):
                line += " Work across every project (briefing, closing the day) goes to its hub with --hub instead."
        if s["workdir"] is None:
            line += " Not installed on this machine yet: delegating to it fails until system_dir is set in config.local.toml."
        lines.append(line)
    return "\n".join(lines)


def public_task(t: dict) -> dict:
    return {k: v for k, v in t.items() if k not in PRIVATE_TASK}


def recent_tasks(registry: Path, n: int = 20) -> list[dict]:
    """Newest task records, whole (with private fields: pass them through public_task before they leave)."""
    if not registry.is_dir():
        return []
    files = sorted(registry.glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)[:n]
    out = []
    for f in files:
        try:
            t = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue  # being written right now; next poll gets it
        t["result"] = str(t.get("result", ""))[-1500:]
        out.append(t)
    return out
