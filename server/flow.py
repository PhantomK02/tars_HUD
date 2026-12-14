"""Live flow of what the agent systems are doing, read from Claude Code transcripts (read-only).

When TARS delegates (orchestrator/scripts/delegate.py), `claude -p` runs in the system's folder and Claude Code
writes its transcript to ~/.claude/projects/<folder slug>/<session>.jsonl, with subagents under
<session>/subagents/. This module tails those files and turns each tool call into a small event for the HUD
(reads a file, searches, writes, runs a command, launches an agent...). It never calls the model and never writes.

Agents can be subagents (the Agent/Task tool, one transcript each) or skills (the Skill tool, or a `/<skill>` command
at the start of the task). A skill has no end mark: it counts as active until another skill starts or the turn ends,
and the events in between are credited to it. Each session is matched to its project through the task registry
(delegate.py records the session id it launches with).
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


COMMAND = re.compile(r"<command-name>\s*/?([\w:.-]+)\s*</command-name>")


def skill_name(name: Any, plugins: set[str] | frozenset[str] = frozenset()) -> str:
    """'/developer' -> 'developer'. A plugin prefix is removed only when it is the system's own plugin (its id, or
    `plugin` in system.toml): for CASE, 'case:developer' -> 'developer', while 'other:developer' stays as it is and
    so never lights CASE's developer."""
    name = str(name or "").strip().lstrip("/")
    prefix, sep, rest = name.partition(":")
    return rest if sep and prefix in plugins else name


def command_name(row: dict) -> str:
    """Slash command typed as the user's message (`claude -p "/developer ..."`), from text blocks only."""
    content = (row.get("message") or {}).get("content")
    texts = [content] if isinstance(content, str) else [
        b.get("text", "") for b in content or [] if isinstance(b, dict) and b.get("type") == "text"]
    for text in texts:
        if m := COMMAND.search(str(text)):
            return m.group(1)
    return ""


def match_agent(description: Any, system: dict) -> str | None:
    """The system agent whose `match_description` (system.toml) appears in a subagent's description, if any."""
    text = str(description or "").casefold()
    for a in system.get("agents", []):
        pattern = str(a.get("match_description") or "").casefold()
        if pattern and pattern in text:
            return a["id"]
    return None


def classify(tool: str, data: dict[str, Any]) -> tuple[str, str]:
    """(kind, detail) for one tool call. Kinds: agent, skill, write, read, search, command, web, mcp, other."""
    path = str(data.get("file_path") or data.get("path") or data.get("notebook_path") or "")
    if tool == "Skill":
        return "skill", str(data.get("skill") or data.get("command") or "").strip().lstrip("/")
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
    def __init__(self, systems: list[dict], broadcast: Callable[[dict], Awaitable[None]], has_clients: Callable[[], bool],
                 registry: Path | None = None):
        self.systems = systems
        self.registry = registry
        self.broadcast = broadcast
        self.has_clients = has_clients
        self.started = time.time()
        self.offsets: dict[Path, int] = {}
        self.partial: dict[Path, bytes] = {}
        self.agent_names: dict[Path, str | None] = {}
        self.agent_calls: dict[tuple[str, str], str] = {}  # (session, tool_use id) -> agent, until its tool_result
        self.entrypoints: dict[str, str] = {}  # session id -> entrypoint, from its transcript
        self.skills: dict[str, str] = {}  # session id -> skill active in it
        self.projects: dict[str, str | None] = {}  # session id -> project, from the task registry
        self.task_dirs: list[tuple[str, str]] = []  # (system id, cwd) of recent tasks run outside their system folder
        self.task_dirs_at = 0.0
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

    def _task_dirs(self, now: float) -> list[tuple[str, str]]:
        """Folders recent tasks ran in (delegate.py records `cwd`). Systems with projects (CASE) run each task in the
        project's own folder, so its transcript lives under that folder's slug, not the system's."""
        if now - self.task_dirs_at >= 10 and self.registry and self.registry.is_dir():
            self.task_dirs_at = now
            found: dict[tuple[str, str], None] = {}
            for rf in self.registry.glob("*.json"):
                try:
                    if now - rf.stat().st_mtime > RECENT + 3600:
                        continue
                    t = json.loads(rf.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    continue
                if t.get("cwd") and t.get("system"):
                    found[(t["system"], t["cwd"])] = None
            self.task_dirs = list(found)
        return self.task_dirs

    def scan(self) -> list[dict]:
        now = time.time()
        events: list[dict] = []
        by_id = {s["id"]: s for s in self.systems}
        places = [(s, s["workdir"]) for s in self.systems if s.get("workdir")]  # None: not installed on this machine
        places += [(by_id[sid], cwd) for sid, cwd in self._task_dirs(now) if sid in by_id]
        seen: set[Path] = set()
        for system, where in places:
            folder = PROJECTS / slug(where)
            if folder in seen or not folder.is_dir():
                continue
            seen.add(folder)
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

    def _agent_name(self, f: Path, system: dict) -> str | None:
        """The agent a subagent transcript belongs to: the system agent whose match_description its description
        contains (CASE's code-reviewer and refuter run as general-purpose subagents), else its agent type."""
        if f.parent.name != "subagents":
            return None
        if f not in self.agent_names:
            name = None
            try:
                meta = json.loads(f.with_suffix(".meta.json").read_text(encoding="utf-8"))
                name = match_agent(meta.get("description"), system) or meta.get("agentType")
            except Exception:
                pass
            self.agent_names[f] = name or "agent"
        return self.agent_names[f]

    def _project(self, session: str) -> str | None:
        """Project the session was delegated for (delegate.py --project), or None."""
        if session not in self.projects:
            found = None
            if self.registry and self.registry.is_dir():
                files = sorted(self.registry.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[:100]
                for rf in files:
                    try:
                        t = json.loads(rf.read_text(encoding="utf-8"))
                    except (OSError, json.JSONDecodeError):
                        continue
                    if t.get("session_id") == session:
                        found = t.get("project") or None
                        break
            self.projects[session] = found
        return self.projects[session]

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
        agent = self._agent_name(f, system)
        base = {"type": "flow", "system": system["id"], "session": session[:8], "agent": agent,
                "project": self._project(session)}
        agent_ids = {a["id"] for a in system.get("agents", [])}
        plugins = {system["id"], *([system["plugin"]] if system.get("plugin") else [])}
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
            if row.get("type") == "user" and not agent:
                # Only commands naming one of the system's agents: built-in ones (/compact...) are not skills.
                name = skill_name(command_name(row), plugins)
                if name and name in agent_ids:
                    self.skills[session] = name
                    out.append({**base, "agent": name, "kind": "skill", "tool": "Skill", "detail": name, "t": t})
                # A subagent recognised by its description has an end: its tool_result. Light the skill before it.
                for block in (row.get("message") or {}).get("content") or []:
                    if isinstance(block, dict) and block.get("type") == "tool_result":
                        done = self.agent_calls.pop((session, str(block.get("tool_use_id"))), None)
                        if done:
                            out.append({**base, "agent": self.skills.get(session), "kind": "back", "detail": done, "t": t})
                continue
            if row.get("type") != "assistant":
                continue
            msg = row.get("message") or {}
            for block in msg.get("content") or []:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    data = block.get("input") or {}
                    kind, detail = classify(block.get("name", ""), data)
                    if kind == "skill":
                        detail = skill_name(detail, plugins)
                    ev = {**base, "agent": agent or self.skills.get(session), "kind": kind, "tool": block.get("name"),
                          "detail": detail, "t": t}
                    if kind == "agent":
                        # Light the agent at launch: one named by its description (match_description), else its type.
                        matched = match_agent(data.get("description"), system)
                        ev["agent"] = matched or str(data.get("subagent_type") or "agent")
                        if matched and not agent:
                            self.agent_calls[(session, str(block.get("id")))] = matched
                    elif kind == "skill" and not agent and detail:
                        self.skills[session] = detail  # active until another skill starts or the turn ends
                        ev["agent"] = detail
                    out.append(ev)
            if msg.get("stop_reason") == "end_turn" and not agent:
                self.skills.pop(session, None)
                out.append({**base, "agent": None, "kind": "done", "detail": "", "t": t})
        if self.entrypoints.get(session) in INTERACTIVE:
            return []  # subagents of an interactive session share its id, so they are hidden too
        return out
