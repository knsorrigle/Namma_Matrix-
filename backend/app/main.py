"""FastAPI app. Run from backend/:  uvicorn app.main:app --reload"""

from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

from .godmode import GodModeError  # noqa: E402
from .llm import make_llm  # noqa: E402
from .recording import list_recordings, read_recording  # noqa: E402
from .sim import Simulation  # noqa: E402
from .world import World  # noqa: E402

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(asctime)s %(name)s %(levelname)s %(message)s")
logging.getLogger("httpx").setLevel(logging.WARNING)

MAX_RUN_TICKS = 50


def build_sim() -> Simulation:
    return Simulation(make_llm(), World.seed(int(os.getenv("NUM_CITIZENS", "20")), int(os.getenv("SEED", "42"))))


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.sim = build_sim()
    yield
    await app.state.sim.llm.aclose()


app = FastAPI(title="Namma Matrix", version="0.2.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"https?://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_methods=["*"],
    allow_headers=["*"],
)


def sim() -> Simulation:
    return app.state.sim


class GodModeIn(BaseModel):
    command: str = Field(min_length=3, max_length=500)


class ApplyIn(BaseModel):
    preview_id: str


class RunIn(BaseModel):
    ticks: int = Field(ge=1, le=MAX_RUN_TICKS)


class SnapshotIn(BaseModel):
    name: str = Field(default="default", max_length=60)


@app.get("/state")
def get_state():
    s = sim()
    return {**s.world.state(), "events": s.world.events, "usage": s.llm.usage.snapshot(),
            "llm": {"provider": s.llm.provider, "agent_model": s.llm.agent_model, "godmode_model": s.llm.godmode_model}}


@app.get("/citizens/{cid}")
def get_citizen(cid: str):
    c = sim().world.citizens.get(cid)
    if c is None:
        raise HTTPException(404, f"no citizen {cid}")
    return c.model_dump()


@app.post("/tick")
async def post_tick():
    return await sim().tick()


@app.post("/run")
async def post_run(body: RunIn):
    results = await sim().run(body.ticks)
    return {"ticks": len(results), "last": results[-1], "total_usage": sim().llm.usage.snapshot()}


@app.get("/feed")
def get_feed(limit: int = 50):
    return {"posts": list(sim().world.feed)[: max(1, min(limit, 200))]}


@app.get("/stats")
def get_stats():
    """One row per day since the city started, for the graphs."""
    return {"rows": sim().world.stats, "events": sim().world.events}


@app.get("/recordings")
def get_recordings():
    return {"recordings": list_recordings()}


@app.get("/recordings/{rid}")
def get_recording(rid: str):
    try:
        return read_recording(rid)
    except (FileNotFoundError, ValueError):
        raise HTTPException(404, f"no recording {rid}")


@app.post("/godmode")
async def post_godmode(body: GodModeIn):
    try:
        return await sim().godmode.preview(sim().world, body.command)
    except GodModeError as exc:
        raise HTTPException(422, str(exc))


@app.post("/godmode/apply")
async def post_godmode_apply(body: ApplyIn):
    s = sim()
    async with s.lock:
        try:
            event = s.godmode.apply(s.world, body.preview_id)
        except KeyError:
            raise HTTPException(404, "unknown or already applied preview_id")
        s.recorder.add({"type": "godmode", **event})
    await s.broadcast({"type": "godmode", **event})
    return event


@app.post("/snapshot/save")
async def snapshot_save(body: SnapshotIn = SnapshotIn()):
    path = await sim().save(body.name)
    return {"saved": path.name, "tick": sim().world.tick_count}


@app.post("/snapshot/load")
async def snapshot_load(body: SnapshotIn = SnapshotIn()):
    try:
        path = await sim().load(body.name)
    except FileNotFoundError:
        raise HTTPException(404, f"no snapshot named {body.name}")
    return {"loaded": path.name, "tick": sim().world.tick_count}


@app.websocket("/ws")
async def ws(socket: WebSocket):
    await socket.accept()
    s = sim()
    await socket.send_json({"type": "state", **s.world.state()})
    s.listeners.append(socket.send_json)
    try:
        while True:  # we only push; reading keeps the connection open and notices disconnects
            await socket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        if socket.send_json in s.listeners:
            s.listeners.remove(socket.send_json)
