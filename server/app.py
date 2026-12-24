"""TARS HUD backend: serves the web UI, the systems and task list (read-only files) and a WebSocket to talk to TARS.

Listens only on 127.0.0.1. Rejects requests whose Host or Origin is not this local server, so other websites open
in the browser cannot drive TARS through the WebSocket.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import sys
import tomllib
import uuid
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

import systems as sysmod
from flow import FlowWatcher
from orders import OrderStates
from projects import Projects
from reports import FinishedReports, notice, prompt
from session import TarsSession

ROOT = Path(__file__).resolve().parents[1]


def merge(base: dict, extra: dict) -> dict:
    """config.toml with config.local.toml on top (tables merged key by key)."""
    out = dict(base)
    for k, v in extra.items():
        out[k] = merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


CFG = tomllib.loads((ROOT / "config.toml").read_text(encoding="utf-8"))
if (ROOT / "config.local.toml").exists():  # this machine's settings (local paths), ignored by git
    CFG = merge(CFG, tomllib.loads((ROOT / "config.local.toml").read_text(encoding="utf-8")))
HOST = CFG["server"]["host"]
PORT = int(CFG["server"]["port"])
if HOST not in ("127.0.0.1", "localhost"):
    raise SystemExit("TARS HUD only listens on 127.0.0.1")

ORCH = (ROOT / CFG["orchestrator"]["path"]).resolve()
SYSTEMS_DIR = (ROOT / CFG["systems"]["path"]).resolve()
REGISTRY = ORCH / "registry" / "tasks"
WEB = ROOT / "frontend" / "dist"  # built with `npm run build` in frontend/ (the start scripts do it)

ALLOWED_ORIGINS = {f"http://127.0.0.1:{PORT}", f"http://localhost:{PORT}"}
if os.environ.get("TARS_HUD_DEV") == "1":
    # `npm run dev` in frontend/ (Vite on 127.0.0.1:5173) proxies to this server.
    ALLOWED_ORIGINS |= {"http://127.0.0.1:5173", "http://localhost:5173"}

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("tars-hud")

# The long-lived Claude token, if .claude-token exists: for this process and the sessions it starts only.
sys.path.insert(0, str(ROOT / "shared"))
import claude_token  # noqa: E402

if claude_token.load(ROOT):
    log.info("Claude token loaded from .claude-token (this server and its sessions only)")

clients: set[WebSocket] = set()
delegate_pending: dict[str, asyncio.Future] = {}


async def broadcast(event: dict) -> None:
    data = json.dumps(event, ensure_ascii=False)
    for ws in list(clients):
        try:
            await ws.send_text(data)
        except Exception:
            clients.discard(ws)


# Private systems live outside the repository: [systems] extra = ["C:/.../my-systems"] in config.local.toml.
EXTRA_DIRS = [(ROOT / p).resolve() for p in CFG.get("systems", {}).get("extra", [])]
SYSTEMS = sysmod.load_systems([SYSTEMS_DIR, *EXTRA_DIRS], CFG.get("systems", {}))
log.info("systems: %s", ", ".join(s["id"] for s in SYSTEMS) or "none")

session = TarsSession(
    {
        "path": str(ORCH),
        "model": CFG["orchestrator"].get("model", "sonnet"),
        "settings": CFG["orchestrator"].get("settings", ["user", "project", "local"]),
        "cli": CFG.get("claude", {}).get("cli", ""),
        "permission_timeout": int(CFG["orchestrator"].get("permission_timeout", 300)),
        "local_instructions": str((ROOT / CFG["orchestrator"]["local_instructions"]).resolve())
        if CFG["orchestrator"].get("local_instructions") else "",
    },
    state_file=ROOT / "data" / "session.json",
    broadcast=broadcast,
    has_clients=lambda: bool(clients),
    systems_text=lambda: sysmod.describe(SYSTEMS),
)

flow = FlowWatcher(SYSTEMS, broadcast=broadcast, has_clients=lambda: bool(clients), registry=REGISTRY)
projects = Projects(SYSTEMS, state_file=ROOT / "data" / "active_project.json")
orders = OrderStates(SYSTEMS, REGISTRY)
reports = FinishedReports(REGISTRY)
REPORT_FINISHED = bool(CFG["orchestrator"].get("report_finished", True))


async def report_finished() -> None:
    """When background orders end, TARS gets one turn to report their result (reads files; the model is only
    called then, once per batch of ended orders). Held while nobody has the HUD open, so the answer is heard."""
    held: list[dict] = []
    while True:
        try:
            tasks = await asyncio.to_thread(lambda: orders.annotate(sysmod.recent_tasks(REGISTRY, 40)))
            held += reports.due(tasks)
            if held and clients:
                await session.submit(notice(held), prompt(held, reports.full_result), kind="report")
                held = []
        except Exception:
            log.exception("finished-order check failed")
        await asyncio.sleep(10)


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    tasks = [asyncio.create_task(session.run(), name="tars-session"),
             asyncio.create_task(flow.run(), name="flow-watcher")]
    if REPORT_FINISHED:
        tasks.append(asyncio.create_task(report_finished(), name="finished-orders"))
    yield
    for task in tasks:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await task


app = FastAPI(title="TARS HUD", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])


@app.get("/")
async def index():
    if not (WEB / "index.html").exists():
        return JSONResponse({"error": "Build the frontend first: npm run build in frontend/ (or use the start script)"}, 503)
    return FileResponse(WEB / "index.html", headers={"Cache-Control": "no-store"})


# Hashed bundles from Vite; check_dir=False so the API still starts before the first build.
app.mount("/assets", StaticFiles(directory=WEB / "assets", check_dir=False), name="assets")


@app.get("/api/health")
async def health():
    return {"ok": True, "tars": session.status()}


@app.get("/api/config")
async def get_config():
    return {"voice_lang": CFG.get("voice", {}).get("lang", "en-US"), "model": session.cfg["model"]}


@app.get("/api/systems")
async def get_systems():
    return JSONResponse(sysmod.public(SYSTEMS), headers={"Cache-Control": "no-store"})


@app.get("/api/tasks")
async def get_tasks():
    """Recent tasks with their live state (process, last activity, open tool, outcome, verification). Read-only."""
    def load() -> list[dict]:
        return [sysmod.public_task(t) for t in orders.annotate(sysmod.recent_tasks(REGISTRY))]

    return JSONResponse(await asyncio.to_thread(load), headers={"Cache-Control": "no-store"})


@app.get("/api/projects")
async def get_projects():
    """Projects of the systems with a status command (read-only; cached a few seconds on the server)."""
    return JSONResponse(await projects.status(), headers={"Cache-Control": "no-store"})


@app.post("/api/delegate-permission")
async def delegate_permission(request: Request):
    """Relay a tool permission prompt from a delegated background order (delegate.py) to the HUD."""
    if request.headers.get("origin"):
        return JSONResponse({"allow": False, "reason": "Cross-origin requests are not allowed."}, status_code=403)
    if not clients:
        return JSONResponse({"allow": False, "reason": "No hay nadie en el HUD para aprobarlo."})
    try:
        body = await request.json()
    except Exception:
        return JSONResponse({"allow": False, "reason": "Invalid JSON"}, status_code=400)
    who = str(body.get("who") or "Sistema delegado")[:80]
    tool = str(body.get("tool") or "Tool")[:80]
    detail = str(body.get("detail") or "")[:600]
    pid = f"del-{uuid.uuid4().hex[:10]}"
    fut: asyncio.Future = asyncio.get_running_loop().create_future()
    delegate_pending[pid] = fut
    await broadcast({"type": "permission", "id": pid, "who": who, "tool": tool, "detail": detail})
    timeout = int(CFG.get("orchestrator", {}).get("permission_timeout", 300))
    try:
        allow = bool(await asyncio.wait_for(fut, timeout=timeout))
    except asyncio.TimeoutError:
        allow = False
    finally:
        delegate_pending.pop(pid, None)
    await broadcast({"type": "permission_done", "id": pid, "allowed": allow})
    return JSONResponse({"allow": allow})


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    if ws.headers.get("origin") not in ALLOWED_ORIGINS:
        await ws.close(code=1008)
        return
    await ws.accept()
    clients.add(ws)
    await ws.send_text(json.dumps({"type": "hello", **session.status(), "history": session.history,
                                   "active_projects": projects.active}, ensure_ascii=False))
    await ws.send_text(json.dumps({"type": "flow_recent", "items": flow.recent}, ensure_ascii=False))
    for item in flow.active_live():
        await ws.send_text(json.dumps(item, ensure_ascii=False))
    try:
        while True:
            try:
                msg = json.loads(await ws.receive_text())
            except json.JSONDecodeError:
                continue
            kind = msg.get("type")
            if kind == "say":
                text = str(msg.get("text", "")).strip()[:8000]
                if not text:
                    continue
                if session.busy:
                    await ws.send_text(json.dumps({"type": "error", "message": "TARS is answering; wait or press Stop."}))
                    continue
                if projects.systems and not projects.cache:
                    await projects.status()  # the context lists the known projects
                await session.submit(text, projects.context())
            elif kind == "set_project":
                sid, slug = str(msg.get("system", "")), str(msg.get("project", "")).strip()
                if session.busy:
                    err = "TARS is answering; change the project when it finishes."
                else:
                    err = projects.set_active(sid, slug)
                if err:
                    await ws.send_text(json.dumps({"type": "error", "message": err}))
                else:
                    await broadcast({"type": "active_project", "system": sid, "project": slug})
            elif kind == "permission":
                pid = str(msg.get("id"))
                allow = bool(msg.get("allow"))
                fut = delegate_pending.get(pid)
                if fut and not fut.done():
                    fut.set_result(allow)
                else:
                    session.answer_permission(pid, allow)
            elif kind == "questionnaire":
                raw = msg.get("answers")
                answers = {str(k): str(v) for k, v in raw.items()} if isinstance(raw, dict) else None
                session.answer_questionnaire(str(msg.get("id")), answers)
            elif kind == "interrupt":
                await session.interrupt()
            elif kind == "reset":
                if not session.busy:
                    await session.reset()
            elif kind == "ping":
                await ws.send_text(json.dumps({"type": "pong"}))
    except WebSocketDisconnect:
        pass
    finally:
        clients.discard(ws)


def main() -> None:
    import uvicorn

    uvicorn.run(app, host=HOST, port=PORT, log_level="info", ws_ping_interval=20)


if __name__ == "__main__":
    main()
