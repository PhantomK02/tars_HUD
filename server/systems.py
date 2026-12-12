"""Agent systems (systems/<id>/system.toml) and the task registry written by orchestrator/scripts/delegate.py.

Read-only: the HUD never writes here.
"""

from __future__ import annotations

import json
import logging
import tomllib
from pathlib import Path

log = logging.getLogger("tars-hud.systems")


def load_systems(base: Path) -> list[dict]:
    out = []
    for f in sorted(base.glob("*/system.toml")):
        try:
            meta = tomllib.loads(f.read_text(encoding="utf-8"))
        except (OSError, tomllib.TOMLDecodeError):
            log.exception("skipping %s", f)
            continue
        out.append({
            "id": f.parent.name,
            "name": meta.get("name", f.parent.name),
            "description": meta.get("description", ""),
            "icon": meta.get("icon", "bot"),
            "order": meta.get("order", 100),
            "path": str(f.parent),
            "agents": [
                {"id": a["id"], "name": a.get("name", a["id"]), "icon": a.get("icon", "bot")}
                for a in meta.get("agents", []) if a.get("id")
            ],
        })
    return sorted(out, key=lambda s: (s["order"], s["id"]))


def public(systems: list[dict]) -> list[dict]:
    """What the browser gets (no local paths)."""
    return [{k: v for k, v in s.items() if k != "path"} for s in systems]


def describe(systems: list[dict]) -> str:
    """One line per system, for TARS's context."""
    lines = []
    for s in systems:
        agents = ", ".join(a["name"] for a in s["agents"])
        lines.append(f"- {s['id']}: {s['name']}. {s['description']}" + (f" Agents: {agents}." if agents else ""))
    return "\n".join(lines)


def recent_tasks(registry: Path, n: int = 20) -> list[dict]:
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
