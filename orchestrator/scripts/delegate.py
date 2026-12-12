"""Hand a task to one of the agent systems and record it.

Each system is a Claude Code project under systems/<id>/ with a system.toml. This script runs
`claude -p "<task>"` inside that folder, so the system works with its own CLAUDE.md, subagents, permissions and
safety hook. Every task is recorded in orchestrator/registry/tasks/<id>.json, which the HUD reads (read-only).

    python scripts/delegate.py --list                          # available systems and their agents
    python scripts/delegate.py <system> "<task>"               # run, wait and print the result
    python scripts/delegate.py <system> "<task>" --background  # start and return at once
    python scripts/delegate.py --status [<task id>]            # recent tasks, or one task's result
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tomllib
import uuid
from datetime import datetime
from pathlib import Path

ORCHESTRATOR = Path(__file__).resolve().parents[1]
ROOT = ORCHESTRATOR.parent
REGISTRY = ORCHESTRATOR / "registry" / "tasks"


def load_config() -> dict:
    return tomllib.loads((ROOT / "config.toml").read_text(encoding="utf-8"))


def systems(cfg: dict) -> dict[str, dict]:
    """Every systems/<id>/system.toml, keyed by folder name."""
    base = ROOT / cfg.get("systems", {}).get("path", "systems")
    out: dict[str, dict] = {}
    for f in sorted(base.glob("*/system.toml")):
        try:
            meta = tomllib.loads(f.read_text(encoding="utf-8"))
        except (OSError, tomllib.TOMLDecodeError) as exc:
            print(f"warning: skipping {f}: {exc}", file=sys.stderr)
            continue
        out[f.parent.name] = {**meta, "id": f.parent.name, "path": str(f.parent)}
    return dict(sorted(out.items(), key=lambda kv: (kv[1].get("order", 100), kv[0])))


def claude_cli(cfg: dict) -> str:
    cli = cfg.get("claude", {}).get("cli") or shutil.which("claude")
    if not cli:
        sys.exit("Claude Code CLI not found. Install it or set [claude] cli in config.toml.")
    return cli


# ---------- registry ----------

def now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def save(task: dict) -> None:
    REGISTRY.mkdir(parents=True, exist_ok=True)
    tmp = REGISTRY / f"{task['id']}.json.tmp"
    tmp.write_text(json.dumps(task, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(REGISTRY / f"{task['id']}.json")


def load(task_id: str) -> dict | None:
    try:
        return json.loads((REGISTRY / f"{task_id}.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def recent(n: int = 10) -> list[dict]:
    files = sorted(REGISTRY.glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)[:n]
    return [t for t in (load(f.stem) for f in files) if t]


# ---------- running ----------

def final_answer(stdout: str) -> str:
    """The system's final answer from `claude -p --output-format json`, without the progress notes of earlier turns."""
    try:
        data = json.loads(stdout)
        if isinstance(data, dict) and isinstance(data.get("result"), str):
            return data["result"].strip()
    except json.JSONDecodeError:
        pass
    return stdout.strip()


def execute(cfg: dict, system: dict, task: dict) -> dict:
    """Run the task in the system's folder and complete its record."""
    sc = cfg.get("systems", {})
    # acceptEdits: the system may edit files within its own rules and hook; commands its settings.json does not
    # allow are denied, since nobody is there to approve them.
    cmd = [claude_cli(cfg), "-p", task["task"], "--model", sc.get("model", "sonnet"), "--permission-mode", "acceptEdits",
           "--output-format", "json"]
    env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}
    hidden = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    try:
        r = subprocess.run(cmd, cwd=system["path"], capture_output=True, env=env, stdin=subprocess.DEVNULL,
                           text=True, encoding="utf-8", errors="replace",
                           timeout=60 * int(sc.get("timeout_minutes", 30)), **hidden)
        out = final_answer(r.stdout or "")
        if r.returncode and r.stderr:
            out += f"\n\n[stderr]\n{r.stderr.strip()}"
        task.update(code=r.returncode, result=out or "(no output)")
    except subprocess.TimeoutExpired:
        task.update(code=-1, result="Timed out.")
    except Exception as exc:  # noqa: BLE001 - every failure must end up in the record
        task.update(code=-1, result=f"Could not run the task: {exc}")
    task.update(status="done" if task["code"] == 0 else "failed", finished=now())
    save(task)
    return task


def start_background(task: dict) -> None:
    """Start a detached copy of this script that runs the task, so it outlives the session that asked."""
    flags = 0
    if os.name == "nt":
        flags = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    args = [sys.executable, str(Path(__file__).resolve()), "--run", task["id"]]
    common = dict(cwd=str(ORCHESTRATOR), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if os.name == "nt":
        try:
            subprocess.Popen(args, creationflags=flags | getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", 0), **common)
        except OSError:
            subprocess.Popen(args, creationflags=flags, **common)
    else:
        subprocess.Popen(args, start_new_session=True, **common)


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description="Delegate a task to an agent system.")
    ap.add_argument("system", nargs="?")
    ap.add_argument("task", nargs="?")
    ap.add_argument("--background", action="store_true", help="start and return at once; the HUD shows progress")
    ap.add_argument("--list", action="store_true", help="list the available systems")
    ap.add_argument("--status", nargs="?", const="", help="recent tasks, or one task's record")
    ap.add_argument("--run", help=argparse.SUPPRESS)  # internal: run a recorded background task
    a = ap.parse_args()
    cfg = load_config()
    found = systems(cfg)

    if a.list:
        for sid, s in found.items():
            agents = ", ".join(ag.get("name", ag.get("id", "")) for ag in s.get("agents", []))
            print(f"- {sid}: {s.get('name', sid)}. {s.get('description', '')}" + (f" Agents: {agents}." if agents else ""))
        return
    if a.status is not None:
        if a.status:
            t = load(a.status)
            print(json.dumps(t, ensure_ascii=False, indent=2) if t else f"No task {a.status}.")
        else:
            for t in recent():
                print(f"{t['id']} · {t['system']} · {t['status']} · {t['started']} · {t['task'][:80]}")
        return
    if a.run:
        t = load(a.run)
        if t and t["system"] in found:
            execute(cfg, found[t["system"]], t)
        return

    if not a.system or not a.task:
        ap.error("give a system and a task, or use --list")
    if a.system not in found:
        sys.exit(f"Unknown system '{a.system}'. Available: {', '.join(found) or 'none'}")
    task = {"id": uuid.uuid4().hex[:8], "system": a.system, "task": a.task, "status": "running",
            "background": a.background, "started": now(), "finished": None, "code": None, "result": ""}
    save(task)
    if a.background:
        start_background(task)
        print(f"Started in the background on '{a.system}' (task {task['id']}). The HUD shows its progress; "
              f"check it later with: python scripts/delegate.py --status {task['id']}")
        return
    done = execute(cfg, found[a.system], task)
    print(done["result"][-6000:])
    print(f"\n[task {done['id']} · {done['status']}]")


if __name__ == "__main__":
    main()
