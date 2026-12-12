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
import tomllib
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

import systems as sysmod
from flow import FlowWatcher
from session import TarsSession

ROOT = Path(__file__).resolve().parents[1]
CFG = tomllib.loads((ROOT / "config.toml").read_text(encoding="utf-8"))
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

clients: set[WebSocket] = set()


async def broadcast(event: dict) -> None:
    data = json.dumps(event, ensure_ascii=False)
    for ws in list(clients):
        try:
            await ws.send_text(data)
        except Exception:
            clients.discard(ws)


SYSTEMS = sysmod.load_systems(SYSTEMS_DIR)
log.info("systems: %s", ", ".join(s["id"] for s in SYSTEMS) or "none")

session = TarsSession(
    {
        "path": str(ORCH),
        "model": CFG["orchestrator"].get("model", "sonnet"),
        "settings": CFG["orchestrator"].get("settings", ["user", "project", "local"]),
        "cli": CFG.get("claude", {}).get("cli", ""),
        "permission_timeout": int(CFG["orchestrator"].get("permission_timeout", 300)),
    },
    state_file=ROOT / "data" / "session.json",
    broadcast=broadcast,
    has_clients=lambda: bool(clients),
    systems_text=lambda: sysmod.describe(SYSTEMS),
)

flow = FlowWatcher(SYSTEMS, broadcast=broadcast, has_clients=lambda: bool(clients))


@contextlib.asynccontextmanager
async def lifespan(_app: FastAPI):
    tasks = [asyncio.create_task(session.run(), name="tars-session"),
             asyncio.create_task(flow.run(), name="flow-watcher")]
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
    items = await asyncio.to_thread(sysmod.recent_tasks, REGISTRY)
    return JSONResponse(items, headers={"Cache-Control": "no-store"})


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    if ws.headers.get("origin") not in ALLOWED_ORIGINS:
        await ws.close(code=1008)
        return
    await ws.accept()
    clients.add(ws)
    await ws.send_text(json.dumps({"type": "hello", **session.status(), "history": session.history}, ensure_ascii=False))
    await ws.send_text(json.dumps({"type": "flow_recent", "items": flow.recent}, ensure_ascii=False))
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
                await session.submit(text)
            elif kind == "permission":
                session.answer_permission(str(msg.get("id")), bool(msg.get("allow")))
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
