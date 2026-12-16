"""Hand a task to one of the agent systems and record it.

Each system is a Claude Code project under systems/<id>/ with a system.toml. This script runs
`claude -p "<task>"` inside that folder, so the system works with its own CLAUDE.md, subagents, permissions and
safety hook. Every task is recorded in orchestrator/registry/tasks/<id>.json, which the HUD reads (read-only).

    python scripts/delegate.py --list                          # available systems and their agents
    python scripts/delegate.py <system> "<task>"               # run, wait and print the result
    python scripts/delegate.py <system> "<task>" --background  # start and return at once
    python scripts/delegate.py --status [<task id>]            # recent tasks, or one task's result

Systems with projects (CASE): every task names one, and the system keeps the session inside it.

    python scripts/delegate.py case "<task>" --project <slug> [--background]
    python scripts/delegate.py --projects case [--project <slug>]   # read-only status of its projects (JSON)

How a task ends (`outcome` in its record, read by the HUD):

    done / blocked / needs_confirmation   the system's last line: STATUS: DONE | BLOCKED | NEEDS_CONFIRMATION
    unconfirmed                           it finished without that line (a cut-off run never writes it)
    interrupted                           usage limit, max turns, an error during the run, or the timeout
    failed                                claude exited with an error

After DONE, the system's verify_command (system.toml) runs without any model: `verify.ok` says if it passed.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import tomllib
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from pathlib import Path

ORCHESTRATOR = Path(__file__).resolve().parents[1]
ROOT = ORCHESTRATOR.parent
REGISTRY = ORCHESTRATOR / "registry" / "tasks"
sys.path.insert(0, str(ROOT / "shared"))
import procs  # noqa: E402  (shared/procs.py: is a process still alive)
import claude_token  # noqa: E402  (shared/claude_token.py: the HUD's own Claude token, if any)
SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{0,62}$")  # same rule as CASE's schema
TASK_REF = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$")
CASE_TIMEOUT = 3  # seconds for a system's status and workspace commands


def merge(base: dict, extra: dict) -> dict:
    """config.toml with config.local.toml on top (tables merged key by key)."""
    out = dict(base)
    for k, v in extra.items():
        out[k] = merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def load_config() -> dict:
    """config.toml, with config.local.toml (this machine's settings, ignored by git) on top."""
    cfg = tomllib.loads((ROOT / "config.toml").read_text(encoding="utf-8"))
    local = ROOT / "config.local.toml"
    return merge(cfg, tomllib.loads(local.read_text(encoding="utf-8"))) if local.exists() else cfg


def system_files(cfg: dict) -> list[Path]:
    """systems/<id>/system.toml, then the private folders in [systems] extra (config.local.toml). First id wins."""
    sc = cfg.get("systems", {})
    bases = [ROOT / sc.get("path", "systems"), *(ROOT / p for p in sc.get("extra", []))]
    seen: set[str] = set()
    out = []
    for base in bases:
        for f in sorted(base.glob("*/system.toml")):
            if f.parent.name not in seen:
                seen.add(f.parent.name)
                out.append(f)
    return out


def systems(cfg: dict) -> dict[str, dict]:
    """Every system.toml, keyed by folder name."""
    sc = cfg.get("systems", {})
    disabled = {str(x) for x in sc.get("disabled", [])} if isinstance(sc.get("disabled"), list) else set()
    out: dict[str, dict] = {}
    for f in system_files(cfg):
        if f.parent.name in disabled:
            continue
        try:
            meta = tomllib.loads(f.read_text(encoding="utf-8"))
        except (OSError, tomllib.TOMLDecodeError) as exc:
            print(f"warning: skipping {f}: {exc}", file=sys.stderr)
            continue
        local = cfg.get("systems", {}).get(f.parent.name)
        if isinstance(local, dict):
            for k in ("plugin_dir", "model", "max_turns"):
                if local.get(k) is not None:
                    meta[k] = local[k]  # this machine's override
        out[f.parent.name] = {**meta, "id": f.parent.name, "path": str(f.parent),
                              "workdir": workdir(f.parent, meta, local if isinstance(local, dict) else {})}
    return dict(sorted(out.items(), key=lambda kv: (kv[1].get("order", 100), kv[0])))


def workdir(folder: Path, meta: dict, local: dict) -> str | None:
    """Where the system runs: system_dir from config.toml ([systems.<id>]) or system.toml, relative to the system
    folder. Absent: the system folder. Empty: must be set in config.toml (None until it is). Same rule as the HUD."""
    value = local.get("system_dir") if local.get("system_dir") else meta.get("system_dir")
    if value is None:
        return str(folder)
    if not str(value).strip():
        return None
    return str((folder / str(value)).resolve())


def system_command(system: dict, key: str, project: str | None = None) -> list[str] | None:
    """One of the system's commands from system.toml (status_command, workspace_command), with {system_dir} and
    {project} filled in; None while the system is not installed (no system_dir, or a file it names is missing)."""
    cmd, wd = system.get(key), system.get("workdir")
    if not cmd or not wd:
        return None
    out = []
    for arg in map(str, cmd):
        if "{system_dir}" in arg:
            arg = arg.replace("{system_dir}", wd)
            if not Path(arg).exists():
                return None
        out.append(arg.replace("{project}", project or ""))
    if out[0] in ("python", "python3"):
        out[0] = shutil.which(out[0]) or sys.executable
    return out


def run_system_command(system: dict, cmd: list[str]) -> subprocess.CompletedProcess:
    """Run from the system's own folder (CASE's root), with a short timeout."""
    return subprocess.run(cmd, cwd=system["workdir"], capture_output=True, text=True, encoding="utf-8", errors="replace",
                          stdin=subprocess.DEVNULL, timeout=CASE_TIMEOUT)


def show_projects(system: dict, project: str | None) -> None:
    """Live status when the command exits 0 with a schema_version 1 status; otherwise the sample, said loudly."""
    cmd = system_command(system, "status_command")
    reason = f"{system['id']} is not installed on this machine"
    if cmd is not None:
        try:
            r = run_system_command(system, cmd + (["--project", project] if project else []))
            data = json.loads(r.stdout) if r.stdout.strip() else {}
            if r.returncode == 0 and data.get("schema_version") == 1 and isinstance(data.get("projects"), list):
                print(r.stdout)
                return
            if r.returncode == 2 and project and str(data.get("error", "")).startswith("unknown project"):
                sys.exit(f"{system['id']} has no project '{project}'.")
            reason = (data.get("error") or r.stderr.strip().splitlines()[-1:] or [f"exit code {r.returncode}"])
            reason = reason if isinstance(reason, str) else reason[0]
        except subprocess.TimeoutExpired:
            reason = f"the status command took more than {CASE_TIMEOUT} s"
        except (OSError, json.JSONDecodeError) as exc:
            reason = f"the status command failed: {exc}"
    sample = system.get("status_sample")
    if not sample:
        sys.exit(f"No status for {system['id']}: {reason}.")
    print(f"SAMPLE DATA ({reason}): these projects are fictional. Do not delegate to them; tell the user.")
    print((Path(system["path"]) / sample).read_text(encoding="utf-8"))


def project_workspace(system: dict, project: str) -> str:
    """Folder the session for this project must start in (CASE: case.py workspace --project <slug>). Its project
    settings, hook and repositories live there. Local path: kept out of anything the browser gets."""
    cmd = system_command(system, "workspace_command", project)
    if cmd is None:
        sys.exit(f"'{system['id']}' cannot give the project's folder: it is not installed or has no workspace_command.")
    try:
        r = run_system_command(system, cmd)
    except subprocess.TimeoutExpired:
        sys.exit(f"'{system['id']}' took more than {CASE_TIMEOUT} s to give the folder of '{project}'.")
    path = r.stdout.strip().splitlines()[-1:] if r.returncode == 0 else []
    if r.returncode == 2:
        sys.exit(f"{system['id']} has no project '{project}'. List them with: python scripts/delegate.py --projects {system['id']}")
    if not path or not Path(path[0]).is_dir():
        sys.exit(f"'{system['id']}' could not give the folder of '{project}': {r.stderr.strip()[-300:] or 'no folder returned'}")
    return path[0]


def hub_workspace(system: dict) -> str:
    """Folder of the system's hub (CASE: case.py hub): a workspace for work that spans every project, such as the
    daily briefing or closing the day. Local path, kept out of anything the browser gets."""
    cmd = system_command(system, "hub_command")
    if cmd is None:
        sys.exit(f"'{system['id']}' has no hub, or it is not installed (hub_command in system.toml).")
    try:
        r = run_system_command(system, cmd)
    except subprocess.TimeoutExpired:
        sys.exit(f"'{system['id']}' took more than {CASE_TIMEOUT} s to give its hub folder.")
    path = r.stdout.strip().splitlines()[-1:] if r.returncode == 0 else []
    if not path or not Path(path[0]).is_dir():
        sys.exit(f"'{system['id']}' could not give its hub folder: {r.stderr.strip()[-300:] or 'no folder returned'}")
    return path[0]


def new_task(system: dict, text: str, project: str | None = None, hub: bool = False, task_id: str | None = None,
             background: bool = False) -> dict:
    """Check where an order goes and build its record. Exits with a clear message when it cannot run.
    Systems with projects run each order in the project's folder (--project) or in their hub (--hub, orders that
    span every project, no project in the environment). `cwd` is a local path: the HUD reads it to find the
    transcript and never sends it to the browser."""
    sid = system["id"]
    if system["workdir"] is None:
        sys.exit(f"'{sid}' is not installed on this machine: set [systems.{sid}] system_dir in config.local.toml.")
    if hub and project:
        sys.exit("Use --hub or --project, not both: the hub works across every project.")
    if hub and not system.get("hub_command"):
        sys.exit(f"'{sid}' has no hub.")
    if project and not SLUG.match(project):
        sys.exit(f"Invalid project name '{project}'.")
    if system.get("requires_project") and not (project or hub):
        sys.exit(f"'{sid}' needs --project <slug> (or --hub for work across projects). "
                 f"List them with: python scripts/delegate.py --projects {sid}")
    if project and not system.get("project_env"):
        sys.exit(f"'{sid}' has no projects; drop --project.")
    if task_id and not TASK_REF.match(task_id):
        sys.exit(f"Invalid task id '{task_id}'.")
    if hub:
        cwd = hub_workspace(system)
    elif project and system.get("workspace_command"):
        cwd = project_workspace(system, project)
    else:
        cwd = system["workdir"]
    return {"id": uuid.uuid4().hex[:8], "system": sid, "project": None if hub else project, "hub": hub,
            "task_ref": task_id, "session_id": str(uuid.uuid4()), "cwd": cwd, "task": text, "status": "running",
            "background": background, "started": now(), "finished": None, "code": None, "result": ""}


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

# Messages that mean the run was cut short by a limit, not finished. Only looked for at the start of the answer (and
# in stderr when the run failed), so a task *about* rate limits does not look interrupted.
LIMIT_START = re.compile(r"^\W*(claude ai usage limit reached|you've hit your (usage )?limit|you have hit your (usage )?limit|"
                         r"\d+-hour limit reached|weekly limit reached|usage limit reached|credit balance is too low)", re.I)
LIMIT_STDERR = re.compile(r"usage limit reached|hit your (usage )?limit|-hour limit reached|weekly limit reached|"
                          r"credit balance is too low|rate[_ ]limit|overloaded|\b(429|529)\b", re.I)
API_ERROR = re.compile(r"^\W*api error\b", re.I)
SUBTYPE_REASON = {"error_max_turns": "max turns reached", "error_during_execution": "error during the run",
                  "error_max_budget_usd": "budget limit reached"}
STATUS_LINE = re.compile(r"^[\s>*_`#-]*STATUS[*_`\s]*:[*_`\s]*(DONE|BLOCKED|NEEDS[_ ]CONFIRMATION)\b[*_`]*\s*(?:[-\u2014\u2013:\u00b7|]\s*)?(.*)$", re.I)


# Claude Code ignores permissions.additionalDirectories in a folder the user has not trusted yet, so a project
# session (CASE) cannot reach its repositories. It says so on stderr; the hook still runs.
UNTRUSTED = re.compile(r"has not been trusted|ignoring \d+ permissions\.additionalDirectories", re.I)
UNTRUSTED_FIX = 'run "claude" once in the project\'s folder and accept, or "case.py trust" when available'


def untrusted(res: dict, stderr: str, project: str | None) -> dict:
    """If the run warned that its folder is not trusted, say so instead of failing without an explanation. A run
    that ended (even with STATUS: DONE) stays unconfirmed, since it could not reach the repositories; interrupted
    and failed keep their outcome. The reason has no path: only the project's slug."""
    if not UNTRUSTED.search(stderr or ""):
        return res
    reason = f"project workspace not trusted{f' ({project})' if project else ''}: {UNTRUSTED_FIX}"
    if res["outcome"] in ("interrupted", "failed"):
        reason += f" (also: {res['reason']})" if res["reason"] else ""
        return {**res, "reason": reason, "untrusted": True}
    return {**res, "outcome": "unconfirmed", "reason": reason, "untrusted": True}


# The Claude sign-in of this machine is about to end, or has ended. Background runs then fail with nobody there to
# log in again; a long-lived token avoids it.
SIGNIN_EXPIRING = re.compile(r"sign-in can end at any time|claude setup-token", re.I)
SIGNIN_EXPIRED = re.compile(r"oauth token has expired|invalid api key|authentication_error|not logged in|please run /login|"
                            r"\b401\b[^\n]*(unauthori|authenticat)|(session|sign-in|login|credentials?) (has )?expired", re.I)
SIGNIN_FIX = "Claude sign-in expiring or expired: run `claude setup-token` for unattended jobs"


def signin(res: dict, stderr: str) -> dict:
    """Mark runs that warned about the sign-in. Expired (an authentication error): the run failed for that reason.
    Expiring (only the warning): the outcome stands, with the warning next to it."""
    if SIGNIN_EXPIRED.search(stderr or ""):
        outcome = res["outcome"] if res["outcome"] in ("failed", "interrupted") else "failed"
        also = f" (also: {res['reason']})" if res["reason"] and res["outcome"] in ("failed", "interrupted") else ""
        return {**res, "outcome": outcome, "reason": SIGNIN_FIX + also, "signin": "expired"}
    if SIGNIN_EXPIRING.search(stderr or ""):
        return {**res, "signin": "expiring", "warning": SIGNIN_FIX}
    return res


def redact(text: str, *paths: str | None) -> str:
    """Remove local folders from text that ends up in the registry (and so in the browser)."""
    for p in filter(None, paths):
        for form in {p, p.replace("\\", "/"), p.replace("/", "\\")}:
            text = re.sub(re.escape(form), "<project folder>", text, flags=re.I)
    return text


STATUS_PROMPT = ("End your final answer with one last line saying how the task ended: "
                 "STATUS: DONE — <short reason>, STATUS: BLOCKED — <what is missing> or "
                 "STATUS: NEEDS_CONFIRMATION — <what the user must decide>.")


def status_line(text: str) -> tuple[str | None, str]:
    """('DONE' | 'BLOCKED' | 'NEEDS_CONFIRMATION', reason) from the last lines of an answer, or (None, '')."""
    lines = [ln for ln in text.strip().splitlines() if ln.strip()][-8:]
    for ln in reversed(lines):
        if m := STATUS_LINE.match(ln):
            return m.group(1).upper().replace(" ", "_"), m.group(2).strip(" *_`")
    return None, ""


def classify_result(code: int | None, stdout: str, stderr: str, timed_out: bool = False, timeout_min: int = 0) -> dict:
    """How a `claude -p --output-format json` run ended: {outcome, reason, result}. Reads the whole JSON (is_error,
    subtype, result) and stderr, never just the text."""
    data = None
    try:
        data = json.loads(stdout) if stdout.strip() else None
    except json.JSONDecodeError:
        pass
    data = data if isinstance(data, dict) else None
    result = data["result"].strip() if data and isinstance(data.get("result"), str) else stdout.strip()
    first = result.lstrip().splitlines()[0][:160] if result.strip() else ""

    def out(outcome: str, reason: str) -> dict:
        return {"outcome": outcome, "reason": reason, "result": result}

    if timed_out:
        return out("interrupted", f"timed out after {timeout_min} min")
    failed = bool(data and (data.get("is_error") or data.get("subtype") not in (None, "success"))) or code not in (0, None)
    st, why = status_line(result)
    if LIMIT_START.match(result) or ((failed or st is None) and LIMIT_STDERR.search(stderr or "")):
        return out("interrupted", "usage limit")
    if API_ERROR.match(result):
        return out("interrupted", first)
    if data and (data.get("is_error") or data.get("subtype") not in (None, "success")):
        sub = str(data.get("subtype") or "")
        return out("interrupted", SUBTYPE_REASON.get(sub) or (f"error: {first}" if first else f"error ({sub or 'unknown'})"))
    if code not in (0, None):
        tail = (stderr or "").strip().splitlines()[-1:]
        return out("failed", f"exit code {code}" + (f": {tail[0][:160]}" if tail else ""))
    if st is None:
        return out("unconfirmed", "the answer has no STATUS line")
    return out(st.lower(), why)


def plugin_dir(system: dict) -> str | None:
    """The system's Claude Code plugin folder (`plugin_dir` in system.toml or config.local.toml, may use
    {system_dir}; relative to the system folder), when it exists."""
    value = system.get("plugin_dir")
    if not value or ("{system_dir}" in value and not system.get("workdir")):
        return None
    path = Path(system["path"]) / str(value).replace("{system_dir}", system.get("workdir") or "")
    return str(path.resolve()) if path.is_dir() else None


def verify_args(vc: list, system: dict, task: dict) -> list[str]:
    """A list verify_command with its placeholders filled in: {system_dir} (where the system is installed: CASE's
    repository root), {project} (the project's slug) and {task} (the project's task id given with --task-id). When
    there is no task id, "{task}" is dropped together with the flag before it (`--task {task}`)."""
    out: list[str] = []
    for arg in map(str, vc):
        if arg == "{task}" and not task.get("task_ref"):
            if out and out[-1].startswith("--"):
                out.pop()
            continue
        out.append(arg.replace("{system_dir}", system["workdir"]).replace("{project}", task.get("project") or "")
                   .replace("{task}", task.get("task_ref") or ""))
    if out and out[0] in ("python", "python3"):
        out[0] = shutil.which(out[0]) or sys.executable
    return out


REPO_LINE = re.compile(r"^(PASS|FAIL|SKIP)\b")


def verify_result(code: int | None, output: str, error_codes: list[int]) -> str:
    """passed | failed | skipped | error. `error_codes` (verify_error_codes in system.toml) mean the check could not
    run as configured (CASE: 2, unknown project or task), which is not a failed verification. Exit 0 with only
    `SKIP <repo>` lines means nothing was verified (no test command), never "verified"."""
    if code is not None and code in error_codes:
        return "error"
    if code != 0:
        return "failed"
    marks = [m.group(1) for ln in output.splitlines() if (m := REPO_LINE.match(ln.strip()))]
    return "skipped" if marks and all(m == "SKIP" for m in marks) else "passed"


def run_verify(system: dict, task: dict) -> dict | None:
    """The system's verify_command, right after a DONE, with no model: the tests run on the repositories as they are
    now (branch and uncommitted changes). Only that command runs: nothing is read from the project's own files.
    None if the system has no verify_command."""
    vc = system.get("verify_command")
    if not vc:
        return None
    if isinstance(vc, list):
        cmd, shell = verify_args(vc, system, task), False
    else:
        cmd, shell = str(vc), True
    limit = int(system.get("verify_timeout", 300))
    errors = [int(c) for c in system.get("verify_error_codes", [])]
    hidden = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    try:
        r = subprocess.run(cmd, cwd=system["workdir"], shell=shell, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", stdin=subprocess.DEVNULL, timeout=limit, **hidden)
        text = redact(((r.stdout or "") + ("\n" + r.stderr if r.stderr else "")).strip(), task.get("cwd"))
        result = verify_result(r.returncode, text, errors)
        return {"ok": result == "passed", "result": result, "code": r.returncode, "output": text[-1500:]}
    except subprocess.TimeoutExpired:
        return {"ok": False, "result": "failed", "code": None, "output": f"Verification timed out after {limit} s."}
    except OSError as exc:
        return {"ok": False, "result": "error", "code": None, "output": f"Could not run the verification: {exc}"}


def _summarize_tool_input(data: dict) -> str:
    for key in ("command", "file_path", "path", "pattern", "url", "description", "prompt"):
        if data.get(key):
            return f"{key}: {str(data[key])[:300]}"
    try:
        return json.dumps(data, ensure_ascii=False)[:300]
    except Exception:
        return ""


def _hud_url(cfg: dict) -> str:
    sv = cfg.get("server", {})
    return f"http://{sv.get('host', '127.0.0.1')}:{int(sv.get('port', 8770))}"


def _hud_reachable(url: str) -> bool:
    try:
        with urllib.request.urlopen(f"{url}/api/config", timeout=0.5) as r:
            return r.status == 200
    except Exception:
        return False


def _ask_hud_permission(url: str, who: str, tool: str, detail: str, timeout: int) -> tuple[bool, str]:
    payload = json.dumps({"who": who, "tool": tool, "detail": detail}).encode("utf-8")
    req = urllib.request.Request(f"{url}/api/delegate-permission", data=payload,
                                 headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout + 15) as r:
            res = json.loads(r.read().decode("utf-8", "replace"))
            return bool(res.get("allow")), str(res.get("reason") or "")
    except Exception as exc:
        return False, f"HUD permission relay failed: {exc}"


def _run_via_hud_sdk(cfg: dict, system: dict, task: dict, env: dict, model: str, max_turns: int | None,
                     timeout_min: int, hud_url: str) -> tuple[int, str, str, bool]:
    """Run a delegated order through ClaudeSDKClient so unapproved tools (e.g. pytest/make in WSL or read-only aws)
    pop up as live Allow/Deny prompts in TARS HUD instead of silently failing in `claude -p`."""
    from claude_agent_sdk import (  # noqa: PLC0415
        ClaudeAgentOptions,
        ClaudeSDKClient,
        PermissionResultAllow,
        PermissionResultDeny,
        ResultMessage,
    )

    who = system.get("name", system["id"])
    if task.get("project"):
        who = f"{who} · {task['project']}"
    elif task.get("hub"):
        who = f"{who} · hub"
    perm_timeout = int(cfg.get("orchestrator", {}).get("permission_timeout", 300))
    stderr_lines: list[str] = []

    async def can_use_tool(tool: str, data: dict, _ctx):
        detail = _summarize_tool_input(data)
        allow, reason = await asyncio.to_thread(_ask_hud_permission, hud_url, who, tool, detail, perm_timeout)
        if allow:
            return PermissionResultAllow()
        return PermissionResultDeny(message=reason or "The user denied it in TARS HUD.")

    sdk_env = {"MSYS_NO_PATHCONV": "1", "MSYS2_ARG_CONV_EXCL": "*"}
    if system.get("project_env") and task.get("project"):
        sdk_env[system["project_env"]] = task["project"]
    if os.environ.get("CLAUDE_CODE_OAUTH_TOKEN"):
        sdk_env["CLAUDE_CODE_OAUTH_TOKEN"] = os.environ["CLAUDE_CODE_OAUTH_TOKEN"]

    opts_kw: dict = {
        "cwd": task.get("cwd") or system["workdir"],
        "model": str(model),
        "session_id": task["session_id"],
        "permission_mode": "acceptEdits",
        "setting_sources": ["user", "project", "local"],
        "can_use_tool": can_use_tool,
        "disallowed_tools": ["AskUserQuestion"],
        "env": sdk_env,
        "cli_path": cfg.get("claude", {}).get("cli") or None,
        "stderr": lambda line: stderr_lines.append(line),
    }
    if isinstance(max_turns, int) and max_turns > 0:
        opts_kw["max_turns"] = max_turns
    if system.get("status_prompt"):
        opts_kw["system_prompt"] = {"type": "preset", "preset": "claude_code", "append": STATUS_PROMPT}
    if plugin := plugin_dir(system):
        opts_kw["plugins"] = [{"type": "local", "path": plugin}]

    async def _exec() -> tuple[int, str]:
        result_payload: dict | None = None
        client = ClaudeSDKClient(ClaudeAgentOptions(**opts_kw))
        await client.connect()
        try:
            await client.query(task["task"])
            async for msg in client.receive_response():
                if isinstance(msg, ResultMessage):
                    result_payload = {
                        "is_error": bool(msg.is_error),
                        "subtype": msg.subtype or ("error" if msg.is_error else "success"),
                        "result": msg.result or "",
                    }
        finally:
            await client.disconnect()
        if result_payload is None:
            return 1, ""
        return (1 if result_payload["is_error"] else 0), json.dumps(result_payload, ensure_ascii=False)

    timed_out = False
    try:
        code, stdout = asyncio.run(asyncio.wait_for(_exec(), timeout=60 * timeout_min))
    except asyncio.TimeoutError:
        code, stdout, timed_out = -1, "", True
    return code, stdout, "".join(stderr_lines), timed_out


def _venv_python() -> str:
    """Prefer tars_HUD's .venv Python (which has claude_agent_sdk for live HUD permission prompts)."""
    cand = ROOT / ".venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    return str(cand) if cand.is_file() else sys.executable


def _ensure_sdk() -> bool:
    try:
        import claude_agent_sdk  # noqa: F401, PLC0415
        return True
    except ImportError:
        site = ROOT / ".venv" / ("Lib/site-packages" if os.name == "nt" else "")
        if site.is_dir() and str(site) not in sys.path:
            sys.path.insert(0, str(site))
            try:
                import claude_agent_sdk  # noqa: F401, PLC0415
                return True
            except ImportError:
                return False
        return False


def execute(cfg: dict, system: dict, task: dict) -> dict:
    """Run the task in its folder and complete its record: pid while it runs, then outcome, reason and verify."""
    sc = cfg.get("systems", {})
    # acceptEdits: the system may edit files within its own rules and hook; commands its settings.json does not
    # allow are denied, since nobody is there to approve them.
    task.setdefault("session_id", str(uuid.uuid4()))  # records written before session ids existed
    # --session-id lets the HUD match the transcript to this task (and so to its project).
    model = system.get("model") or sc.get("model", "sonnet")
    max_turns = system.get("max_turns") if system.get("max_turns") is not None else sc.get("max_turns")
    cmd = [claude_cli(cfg), "-p", task["task"], "--model", str(model), "--permission-mode", "acceptEdits",
           "--output-format", "json", "--session-id", task["session_id"]]
    if isinstance(max_turns, int) and max_turns > 0:
        cmd += ["--max-turns", str(max_turns)]
    if system.get("status_prompt"):
        # For systems whose own instructions do not ask for it (and that TARS must not edit): ask in the prompt.
        cmd += ["--append-system-prompt", STATUS_PROMPT]
    if plugin := plugin_dir(system):
        cmd += ["--plugin-dir", plugin]  # loads the system's plugin even if the user's install fails or is outdated
    env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}
    if system.get("project_env"):
        env.pop(system["project_env"], None)
        if task.get("project"):
            env[system["project_env"]] = task["project"]
    timeout_min = int(sc.get("timeout_minutes", 30))
    # Both pids (with their start times) let the HUD tell "crashed" from "still running" without waiting for the
    # timeout: runner_pid is this script, pid is claude.
    task.update(runner_pid=os.getpid(), runner_started=procs.start_time(os.getpid()))
    spawn = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
    hud_url = _hud_url(cfg) if isinstance(cfg.get("server"), dict) else ""
    use_sdk = (
        bool(hud_url)
        and isinstance(subprocess.Popen, type)
        and os.environ.get("TARS_HUD_NO_RELAY") != "1"
        and not claude_cli(cfg).lower().endswith(".py")
        and _hud_reachable(hud_url)
    )
    if use_sdk and not _ensure_sdk():
        use_sdk = False
    try:
        if use_sdk:
            task.update(pid=os.getpid(), pid_started=procs.start_time(os.getpid()))
            save(task)
            code, stdout, stderr, timed_out = _run_via_hud_sdk(
                cfg, system, task, env, str(model), max_turns, timeout_min, hud_url
            )
        else:
            proc = subprocess.Popen(cmd, cwd=task.get("cwd") or system["workdir"], stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, env=env, text=True, encoding="utf-8",
                                    errors="replace", **spawn)
            task.update(pid=proc.pid, pid_started=procs.start_time(proc.pid))
            save(task)
            timed_out = False
            try:
                stdout, stderr = proc.communicate(timeout=60 * timeout_min)
            except subprocess.TimeoutExpired:
                procs.kill_tree(proc)
                stdout, stderr = proc.communicate()
                timed_out = True
            code = -1 if timed_out else proc.returncode
        res = signin(untrusted(classify_result(code, stdout or "", stderr or "", timed_out, timeout_min), stderr or "",
                               task.get("project")), stderr or "")
        result = res["result"]
        # stderr explains failures, minus the trust warning (already the reason, and it names local folders).
        err = "\n".join(ln for ln in (stderr or "").strip().splitlines() if not UNTRUSTED.search(ln))
        if res["outcome"] in ("failed", "interrupted") and err.strip():
            result += f"\n\n[stderr]\n{err.strip()[-2000:]}"
        task.update(code=code, outcome=res["outcome"], reason=res["reason"],
                    result=redact(result, task.get("cwd")) or "(no output)")
        if res.get("untrusted"):
            task["untrusted"] = True
        if res.get("signin"):
            task.update(signin=res["signin"], **({"warning": res["warning"]} if res.get("warning") else {}))
    except Exception as exc:  # noqa: BLE001 - every failure must end up in the record
        task.update(code=-1, outcome="failed", reason=f"could not run: {exc}", result=f"Could not run the task: {exc}")
    if task["outcome"] == "done" and system.get("verify_command") and not task.get("hub"):  # no verify in the hub
        task["phase"] = "verifying"
        save(task)
        task["verify"] = run_verify(system, task)
        task.pop("phase", None)
    task.update(status="done" if task["code"] == 0 else "failed", finished=now())
    save(task)
    return task


def summary(t: dict) -> str:
    """One line for TARS: outcome, reason and verification."""
    line = t.get("outcome") or t["status"]
    if t.get("reason"):
        line += f": {t['reason']}"
    if v := t.get("verify"):
        line += {"passed": " · verified", "skipped": " · no verification configured",
                 "error": " · verification not run (configuration error)"}.get(v.get("result") or "", " · VERIFICATION FAILED")
    return line


def start_background(task: dict) -> None:
    """Start a detached copy of this script that runs the task, so it outlives the session that asked."""
    flags = 0
    if os.name == "nt":
        flags = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
    args = [_venv_python(), str(Path(__file__).resolve()), "--run", task["id"]]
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
    ap.add_argument("--project", help="project of the task, for systems with projects (CASE)")
    ap.add_argument("--hub", action="store_true", help="run in the system's hub (CASE: work across every project)")
    ap.add_argument("--task-id", help="id of the project's task this order works on (CASE: BIL-013), if any")
    ap.add_argument("--projects", metavar="SYSTEM", help="read-only status of a system's projects (JSON)")
    ap.add_argument("--list", action="store_true", help="list the available systems")
    ap.add_argument("--status", nargs="?", const="", help="recent tasks, or one task's record")
    ap.add_argument("--run", help=argparse.SUPPRESS)  # internal: run a recorded background task
    a = ap.parse_args()
    claude_token.load(ROOT)  # delegated runs inherit it; run from the HUD, it is already there
    cfg = load_config()
    found = systems(cfg)

    if a.list:
        for sid, s in found.items():
            agents = ", ".join(ag.get("name", ag.get("id", "")) for ag in s.get("agents", []))
            extra = " Needs --project <slug>." if s.get("requires_project") else ""
            if s["workdir"] is None:
                extra += " Not installed: set system_dir in config.local.toml."
            print(f"- {sid}: {s.get('name', sid)}. {s.get('description', '')}" + (f" Agents: {agents}." if agents else "") + extra)
        return
    if a.projects:
        if a.projects not in found:
            sys.exit(f"Unknown system '{a.projects}'. Available: {', '.join(found) or 'none'}")
        if a.project and not SLUG.match(a.project):
            sys.exit(f"Invalid project name '{a.project}'.")
        show_projects(found[a.projects], a.project)
        return
    if a.status is not None:
        if a.status:
            t = load(a.status)
            print(json.dumps(t, ensure_ascii=False, indent=2) if t else f"No task {a.status}.")
        else:
            for t in recent():
                where = f"{t['system']}/{t['project']}" if t.get("project") else f"{t['system']}/hub" if t.get("hub") else t["system"]
                print(f"{t['id']} · {where} · {summary(t) if t['status'] != 'running' else 'running'} · {t['started']} · {t['task'][:80]}")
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
    system = found[a.system]
    task = new_task(system, a.task, project=a.project, hub=a.hub, task_id=a.task_id, background=a.background)
    save(task)
    if a.background:
        start_background(task)
        print(f"Started in the background on '{a.system}' (task {task['id']}). The HUD shows its progress; "
              f"check it later with: python scripts/delegate.py --status {task['id']}")
        return
    if Path(_venv_python()).resolve() != Path(sys.executable).resolve():
        subprocess.run([_venv_python(), str(Path(__file__).resolve()), "--run", task["id"]], cwd=str(ORCHESTRATOR))
        done = load(task["id"]) or task
    else:
        done = execute(cfg, system, task)
    print(done["result"][-6000:])
    if (v := done.get("verify")) and not v.get("ok"):
        print(f"\n[verification output]\n{v.get('output', '')[-1500:]}")
    print(f"\n[task {done['id']} · {summary(done)}]")


if __name__ == "__main__":
    main()
