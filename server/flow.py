"""Live flow of what the agent systems are doing, read from Claude Code transcripts (read-only).

When TARS delegates (orchestrator/scripts/delegate.py), `claude -p` runs in the system's folder and Claude Code
writes its transcript to ~/.claude/projects/<folder slug>/<session>.jsonl, with subagents under
<session>/subagents/. This module tails those files and turns each tool call into a small event for the HUD
(reads a file, searches, writes, runs a command, launches an agent...). It never calls the model and never writes.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

log = logging.getLogger("tars-hud.flow")

PROJECTS = Path.home() / ".claude" / "projects"
POLL = 1.2          # seconds between looks at the transcript folders
RECENT = 20 * 60    # only files touched in the last 20 minutes are followed
MAX_READ = 512_000  # bytes read from one file per poll
# Sessions someone is working in by hand are not delegated work, so they are not shown. Delegations (claude -p)
# carry an SDK or print entrypoint instead.
INTERACTIVE = {"cli", "claude-desktop", "claude-vscode", "t3-code"}


def slug(path: str) -> str:
    """Claude Code's folder name for a project path: every non-alphanumeric character becomes '-'."""
    return re.sub(r"[^A-Za-z0-9]", "-", path)


def _short(text: Any, n: int = 140) -> str:
    text = " ".join(str(text).split())
    return text if len(text) <= n else text[: n - 1] + "…"


def _name(p: str) -> str:
    parts = str(p).replace("\\", "/").rstrip("/").split("/")
    return "/".join(parts[-2:]) if len(parts) > 1 else parts[0]


def classify(tool: str, data: dict[str, Any]) -> tuple[str, str]:
    """(kind, detail) for one tool call. Kinds: agent, write, read, search, command, web, mcp, other."""
    path = str(data.get("file_path") or data.get("path") or data.get("notebook_path") or "")
    if tool in ("Agent", "Task"):
        return "agent", _short(data.get("description") or data.get("prompt") or "", 90)
    if tool in ("Edit", "Write", "MultiEdit", "NotebookEdit"):
        return "write", _name(path)
    if tool == "Read":
        return "read", _name(path)
    if tool in ("Glob", "Grep", "LS"):
        where = f" in {_name(path)}" if path else ""
        return "search", _short(f"{data.get('pattern') or ''}{where}", 110)
    if tool in ("Bash", "PowerShell"):
        return "command", _short(data.get("command", ""), 110)
    if tool in ("WebFetch", "WebSearch"):
        return "web", _short(data.get("url") or data.get("query") or "", 110)
    if tool.startswith("mcp__"):
        return "mcp", tool.split("__", 2)[-1]
    return "other", tool


class FlowWatcher:
    def __init__(self, systems: list[dict], broadcast: Callable[[dict], Awaitable[None]], has_clients: Callable[[], bool]):
        self.systems = systems
        self.broadcast = broadcast
        self.has_clients = has_clients
        self.started = time.time()
        self.offsets: dict[Path, int] = {}
        self.partial: dict[Path, bytes] = {}
        self.agent_names: dict[Path, str | None] = {}
        self.entrypoints: dict[str, str] = {}  # session id -> entrypoint, from its transcript
        self.recent: list[dict] = []  # last events, for clients that connect mid-run

    async def run(self) -> None:
        while True:
            try:
                if self.has_clients():
                    for ev in await asyncio.to_thread(self.scan):
                        self.recent.append(ev)
                        del self.recent[:-40]
                        await self.broadcast(ev)
            except asyncio.CancelledError:
                raise
            except Exception:
                log.exception("flow scan failed")
            await asyncio.sleep(POLL)

    def scan(self) -> list[dict]:
        now = time.time()
        events: list[dict] = []
        for system in self.systems:
            folder = PROJECTS / slug(system["path"])
            if not folder.is_dir():
                continue
            for f in list(folder.glob("*.jsonl")) + list(folder.glob("*/subagents/*.jsonl")):
                try:
                    st = f.stat()
                except OSError:
                    continue
                if now - st.st_mtime > RECENT:
                    self.offsets.pop(f, None)
                    continue
                if f not in self.offsets:
                    # Files that existed before the HUD started are history: follow them from their end.
                    self.offsets[f] = st.st_size if st.st_mtime < self.started else 0
                if st.st_size < self.offsets[f]:
                    self.offsets[f] = 0
                if st.st_size > self.offsets[f]:
                    events.extend(self._read(system, f, st.st_size))
        return events

    def _agent_name(self, f: Path) -> str | None:
        if f.parent.name != "subagents":
            return None
        if f not in self.agent_names:
            name = None
            try:
                name = json.loads(f.with_suffix(".meta.json").read_text(encoding="utf-8")).get("agentType")
            except Exception:
                pass
            self.agent_names[f] = name or "agent"
        return self.agent_names[f]

    def _read(self, system: dict, f: Path, size: int) -> list[dict]:
        start = self.offsets[f]
        with open(f, "rb") as fh:
            fh.seek(start)
            chunk = fh.read(min(size - start, MAX_READ))
        self.offsets[f] = start + len(chunk)
        lines = (self.partial.pop(f, b"") + chunk).split(b"\n")
        if lines and lines[-1]:
            self.partial[f] = lines[-1]
        session = f.stem if f.parent.name != "subagents" else f.parent.parent.name
        agent = self._agent_name(f)
        base = {"type": "flow", "system": system["id"], "session": session[:8], "agent": agent}
        out = []
        for raw in lines[:-1]:
            try:
                row = json.loads(raw)
            except Exception:
                continue
            if row.get("entrypoint") and not agent:
                self.entrypoints[session] = row["entrypoint"]
            t = row.get("timestamp") or ""
            if row.get("type") == "queue-operation" and row.get("operation") == "enqueue" and not agent:
                out.append({**base, "kind": "task", "detail": _short(row.get("content", ""), 200), "t": t})
                continue
            if row.get("type") != "assistant":
                continue
            msg = row.get("message") or {}
            for block in msg.get("content") or []:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    data = block.get("input") or {}
                    kind, detail = classify(block.get("name", ""), data)
                    ev = {**base, "kind": kind, "tool": block.get("name"), "detail": detail, "t": t}
                    if kind == "agent":
                        ev["agent"] = str(data.get("subagent_type") or "agent")  # light the agent at launch
                    out.append(ev)
            if msg.get("stop_reason") == "end_turn" and not agent:
                out.append({**base, "kind": "done", "detail": "", "t": t})
        if self.entrypoints.get(session) in INTERACTIVE:
            return []  # subagents of an interactive session share its id, so they are hidden too
        return out
