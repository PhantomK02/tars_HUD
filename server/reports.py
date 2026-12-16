"""Results of background orders, handed back to TARS when they end so it reports them without being asked.

Reads the task registry only (files): it never calls the model. When orders TARS started with --background end
(done, failed, or their process died), `due()` returns them once; app.py then gives TARS one turn to tell the user.
Orders that had already ended when the server started are not reported again.
"""

from __future__ import annotations

import json
from pathlib import Path

RESULT_MAX = 12000  # characters of each result put in the prompt; longer ones are read with --status
ENDED = {"crashed"}  # live states (orders.py) that end an order whose record still says "running"


def _state_key(task: dict) -> str:
    st = task.get("state")
    if isinstance(st, dict):
        return str(st.get("key") or "")
    return str(st or "")


def ended(task: dict) -> bool:
    return task.get("status") in ("done", "failed") or _state_key(task) in ENDED


class FinishedReports:
    def __init__(self, registry: Path):
        self.registry = registry
        self.reported: set[str] = set()
        self.started = False

    def due(self, tasks: list[dict]) -> list[dict]:
        """Background orders in `tasks` (registry records, annotated with their live state) that ended since the
        last call. The first call only takes note of what had already ended."""
        out = []
        for t in tasks:
            tid = str(t.get("id", ""))
            if not tid or tid in self.reported or not t.get("background") or not ended(t):
                continue
            self.reported.add(tid)
            if self.started:
                out.append(t)
        self.started = True
        return out

    def full_result(self, tid: str) -> str:
        try:
            return str(json.loads((self.registry / f"{tid}.json").read_text(encoding="utf-8")).get("result") or "")
        except (OSError, json.JSONDecodeError):
            return ""


def outcome(t: dict) -> str:
    """Same wording as delegate.py's summary(): outcome, reason, verification."""
    if _state_key(t) == "crashed" and t.get("status") == "running":
        return "crashed: its process ended without writing a result"
    line = t.get("outcome") or t.get("status") or "ended"
    if t.get("reason"):
        line += f": {t['reason']}"
    if v := t.get("verify"):
        line += {"passed": " · verified", "skipped": " · no verification configured",
                 "error": " · verification not run (configuration error)"}.get(v.get("result") or "",
                                                                              " · VERIFICATION FAILED")
    return line


def where(t: dict) -> str:
    return " · ".join(x for x in (t.get("system", ""), "hub" if t.get("hub") else t.get("project") or "") if x)


def notice(tasks: list[dict]) -> str:
    """What the conversation shows (and keeps in its history) instead of a user message."""
    return "; ".join(f"Order {t['id']} ({where(t)}) ended: {t.get('outcome') or _state_key(t) or t.get('status')}"
                     for t in tasks)


def prompt(tasks: list[dict], result: callable) -> str:
    """The message TARS receives. `result(id)` gives the whole result of an order."""
    parts = ["[HUD] Nobody typed this message: background orders you delegated earlier have ended. Report to the "
             "user now, without waiting to be asked: give the result itself (what was found or done, and what is "
             "left for them), not only that it finished. Short and spoken, as always; if it is long, the essentials "
             "first and offer the details. If it failed or is blocked, say why and what you propose, but do not "
             "start new orders in this turn."]
    for t in tasks:
        text = result(t["id"]).strip() or "(no output)"
        cut = len(text) > RESULT_MAX
        parts.append(
            f"\n## Order {t['id']} · {where(t)}\nOutcome: {outcome(t)}\nWhat you asked: {str(t.get('task', ''))[:600]}\n"
            f"Result{' (start; read the rest with: python scripts/delegate.py --status ' + t['id'] + ')' if cut else ''}:"
            f"\n{text[:RESULT_MAX]}")
    return "\n".join(parts)
