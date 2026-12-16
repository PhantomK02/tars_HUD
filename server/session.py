"""One long-lived conversation with TARS through the Claude Agent SDK.

The SDK client lives inside a single worker task (connect, query and disconnect all happen there, as the SDK
requires). The web layer only puts prompts on a queue and receives events through `broadcast`.
Nothing here calls the model on its own: a turn starts when the user sends a message, or once when background
orders the user asked for end, so TARS reports their result (app.py, [orchestrator] report_finished).
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from pathlib import Path
from typing import Any, Awaitable, Callable

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    PermissionResultAllow,
    PermissionResultDeny,
    ResultMessage,
    SystemMessage,
    TextBlock,
    ToolPermissionContext,
    ToolUseBlock,
)
from claude_agent_sdk.types import StreamEvent

log = logging.getLogger("tars-hud")

HUD_CONTEXT = """\
Channel: the user is talking to you from TARS HUD, a local interface with voice. Your replies are shown on screen
and read aloud: short sentences, no tables or code blocks unless asked, brief lists at most.
The HUD shows the live flow of delegated work (which system and which agent is busy) and the task list, so for
--background tasks just say it is running: when it ends, the HUD sends you its result in a [HUD] message and
you report it to the user then, without being asked.
Tools that are not pre-approved are requested from the user through a permission prompt in the HUD.
When you need the user to make decisions, clarify options, or answer a batch of questions (e.g. pending PM/project
decisions), ALWAYS use the `AskUserQuestion` tool instead of listing questions in plain text: the HUD renders it as
an interactive questionnaire where the user clicks options or types a custom answer. Keep questions and option labels
concise and clear (do not repeat the same questions in plain text before or after calling `AskUserQuestion`).
Lines that start with [HUD] at the top of a user message are added by the HUD, not typed by the user: they say
which project is selected in the systems that have projects. Follow them when you delegate.

Systems available right now (from systems/*/system.toml):
{systems}"""

Broadcast = Callable[[dict], Awaitable[None]]
RESET = object()


def summarize_input(tool: str, data: dict[str, Any]) -> str:
    for key in ("command", "file_path", "path", "pattern", "url", "description", "prompt"):
        if data.get(key):
            return f"{key}: {str(data[key])[:300]}"
    try:
        return json.dumps(data, ensure_ascii=False)[:300]
    except Exception:
        return ""


class TarsSession:
    def __init__(self, cfg: dict, state_file: Path, broadcast: Broadcast, has_clients: Callable[[], bool],
                 systems_text: Callable[[], str]):
        self.cfg = cfg
        self.state_file = state_file
        self.broadcast = broadcast
        self.has_clients = has_clients
        self.systems_text = systems_text
        self.queue: asyncio.Queue = asyncio.Queue()
        self.client: ClaudeSDKClient | None = None
        self.busy = False
        self.pending: dict[str, asyncio.Future] = {}
        self.pending_questions: dict[str, asyncio.Future] = {}
        self.history: list[dict] = []
        state = self._load_state()
        self.session_id: str | None = state.get("session_id")
        self.turns: int = int(state.get("turns") or 0)
        self.total_cost = 0.0

    # ---------- persistence ----------
    def _load_state(self) -> dict:
        try:
            return json.loads(self.state_file.read_text(encoding="utf-8"))
        except Exception:
            return {}

    def _save_state(self) -> None:
        self.state_file.parent.mkdir(parents=True, exist_ok=True)
        self.state_file.write_text(json.dumps({"session_id": self.session_id, "turns": self.turns}), encoding="utf-8")

    # ---------- public API (called from the web layer) ----------
    def status(self) -> dict:
        return {"busy": self.busy, "session_id": self.session_id, "connected": self.client is not None,
                "model": self.cfg["model"], "turns": self.turns, "total_cost": round(self.total_cost, 4)}

    async def submit(self, text: str, context: str = "", kind: str = "user") -> None:
        """`context` goes before the text sent to the model; the conversation shows only `text`.
        kind "report": not typed by the user (a background order ended); shown as a notice, not as their message."""
        await self.queue.put((text, context, kind))

    async def reset(self) -> None:
        await self.queue.put(RESET)

    async def interrupt(self) -> None:
        if self.client and self.busy:
            for fut in self.pending.values():
                if not fut.done():
                    fut.set_result(False)
            for fut in self.pending_questions.values():
                if not fut.done():
                    fut.set_result(None)
            await self.client.interrupt()

    def answer_permission(self, pid: str, allow: bool) -> None:
        fut = self.pending.get(pid)
        if fut and not fut.done():
            fut.set_result(allow)

    def answer_questionnaire(self, qid: str, answers: dict[str, str] | None) -> None:
        fut = self.pending_questions.get(qid)
        if fut and not fut.done():
            fut.set_result(answers)

    # ---------- SDK plumbing ----------
    def _options(self, resume: str | None) -> ClaudeAgentOptions:
        cfg = self.cfg
        return ClaudeAgentOptions(
            cwd=cfg["path"],
            model=cfg["model"],
            setting_sources=cfg["settings"],
            system_prompt={"type": "preset", "preset": "claude_code",
                           "append": HUD_CONTEXT.format(systems=self.systems_text() or "(none found)") + self._local()},
            permission_mode="default",
            can_use_tool=self._can_use_tool,
            disallowed_tools=[],
            include_partial_messages=True,
            resume=resume,
            cli_path=cfg.get("cli") or None,
            # Git Bash on Windows rewrites arguments that start with "/" into Windows paths.
            env={"MSYS_NO_PATHCONV": "1", "MSYS2_ARG_CONV_EXCL": "*"},
            stderr=lambda line: log.debug("cli: %s", line.rstrip()),
        )

    def _local(self) -> str:
        """This machine's own instructions for TARS ([orchestrator] local_instructions in config.local.toml): rules
        and context that do not belong in the public repository. Read at every (re)connection."""
        path = self.cfg.get("local_instructions")
        if not path:
            return ""
        try:
            return "\n\n# Local instructions (this machine)\n\n" + Path(path).read_text(encoding="utf-8")
        except OSError:
            log.warning("local_instructions not found: %s", path)
            return ""

    async def _can_use_tool(self, tool: str, data: dict[str, Any], ctx: ToolPermissionContext):
        if not self.has_clients():
            return PermissionResultDeny(message="Nobody is in the HUD to approve it.")
        if tool == "AskUserQuestion":
            questions = data.get("questions") if isinstance(data.get("questions"), list) else []
            qid = uuid.uuid4().hex[:12]
            fut: asyncio.Future = asyncio.get_running_loop().create_future()
            self.pending_questions[qid] = fut
            await self.broadcast({"type": "questionnaire", "id": qid, "questions": questions})
            try:
                answers = await asyncio.wait_for(fut, timeout=self.cfg["permission_timeout"])
            except asyncio.TimeoutError:
                answers = None
            finally:
                self.pending_questions.pop(qid, None)
            await self.broadcast({"type": "questionnaire_done", "id": qid, "answers": answers})
            if isinstance(answers, dict) and answers:
                return PermissionResultAllow(updated_input={"questions": questions, "answers": answers})
            return PermissionResultDeny(message="The user dismissed the questionnaire in the HUD.")
        pid = uuid.uuid4().hex[:12]
        fut = asyncio.get_running_loop().create_future()
        self.pending[pid] = fut
        await self.broadcast({"type": "permission", "id": pid, "tool": tool, "detail": summarize_input(tool, data)})
        try:
            allow = await asyncio.wait_for(fut, timeout=self.cfg["permission_timeout"])
        except asyncio.TimeoutError:
            allow = False
        finally:
            self.pending.pop(pid, None)
        await self.broadcast({"type": "permission_done", "id": pid, "allowed": allow})
        return PermissionResultAllow() if allow else PermissionResultDeny(message="The user denied it in the HUD.")

    async def _connect(self) -> None:
        resume = self.session_id
        try:
            self.client = ClaudeSDKClient(self._options(resume))
            await self.client.connect()
        except Exception:
            if not resume:
                raise
            log.warning("could not resume session %s, starting a new one", resume)
            self.session_id = None
            self.client = ClaudeSDKClient(self._options(None))
            await self.client.connect()

    async def _disconnect(self) -> None:
        if self.client:
            try:
                await self.client.disconnect()
            except Exception:
                log.exception("disconnect failed")
        self.client = None

    def _remember(self, role: str, text: str) -> None:
        self.history.append({"role": role, "text": text, "t": time.time()})
        del self.history[:-60]

    async def run(self) -> None:
        """Worker: the only place where the SDK client is used."""
        try:
            while True:
                item = await self.queue.get()
                if item is RESET:
                    await self._disconnect()
                    self.session_id = None
                    self.turns = 0
                    self._save_state()
                    self.history.clear()
                    await self.broadcast({"type": "reset", **self.status()})
                    continue
                await self._turn(*item)
        finally:
            await self._disconnect()

    async def _turn(self, prompt: str, context: str = "", kind: str = "user") -> None:
        self.busy = True
        self._remember("hud" if kind == "report" else "user", prompt)
        await self.broadcast({"type": "turn_start", "text": prompt, "kind": kind})
        reply: list[str] = []
        streamed = 0
        resumed = self.client is None and self.session_id is not None
        initialized = False
        try:
            if self.client is None:
                await self._connect()
            await self.client.query(f"{context}\n\n{prompt}" if context else prompt)
            async for msg in self.client.receive_response():
                if isinstance(msg, StreamEvent):
                    ev = msg.event
                    if (msg.parent_tool_use_id is None and ev.get("type") == "content_block_delta"
                            and ev.get("delta", {}).get("type") == "text_delta"):
                        chunk = ev["delta"].get("text", "")
                        streamed += len(chunk)
                        reply.append(chunk)
                        await self.broadcast({"type": "delta", "text": chunk})
                elif isinstance(msg, AssistantMessage):
                    if msg.parent_tool_use_id is not None:
                        continue
                    for block in msg.content:
                        if isinstance(block, TextBlock) and not streamed and block.text:
                            reply.append(block.text)
                            await self.broadcast({"type": "delta", "text": block.text})
                        elif isinstance(block, ToolUseBlock) and block.name != "AskUserQuestion":
                            await self.broadcast({"type": "tool", "name": block.name,
                                                  "detail": summarize_input(block.name, block.input)})
                    streamed = 0
                    if msg.error:
                        await self.broadcast({"type": "error", "message": f"Model error: {msg.error}"})
                elif isinstance(msg, SystemMessage) and msg.subtype == "init":
                    initialized = True
                    if sid := msg.data.get("session_id"):
                        self.session_id = sid
                        self._save_state()
                elif isinstance(msg, ResultMessage):
                    self.session_id = msg.session_id or self.session_id
                    self.turns += 1
                    self._save_state()
                    self.total_cost += msg.total_cost_usd or 0.0
                    self._remember("tars", "".join(reply))
                    await self.broadcast({"type": "turn_end", "is_error": msg.is_error, "subtype": msg.subtype,
                                          "cost": msg.total_cost_usd, "duration_ms": msg.duration_ms,
                                          **self.status() | {"busy": False}})
        except Exception as exc:
            log.exception("turn failed")
            self._remember("tars", "".join(reply))
            await self.broadcast({"type": "error", "message": f"Could not talk to TARS: {exc}"})
            await self._disconnect()
            if resumed and not initialized:
                self.session_id = None  # the saved session could not be resumed: start fresh next time
                self._save_state()
            await self.broadcast({"type": "turn_end", "is_error": True, "subtype": "exception",
                                  **self.status() | {"busy": False}})
        finally:
            self.busy = False
