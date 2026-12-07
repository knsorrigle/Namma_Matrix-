"""The simulation loop: world rules, then event-driven citizen thinking, then bookkeeping."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from pathlib import Path
from typing import Any, Awaitable, Callable

from .agents import run_agents
from .godmode import GodMode
from .llm import LLMClient
from .world import DATA_DIR, World

log = logging.getLogger("namma.sim")
SNAPSHOT_DIR = DATA_DIR / "snapshots"


class Simulation:
    def __init__(self, llm: LLMClient, world: World):
        self.llm = llm
        self.world = world
        self.godmode = GodMode(llm)
        self.lock = asyncio.Lock()
        self.listeners: list[Callable[[dict[str, Any]], Awaitable[None]]] = []

    async def tick(self) -> dict[str, Any]:
        async with self.lock:
            w = self.world
            started, before = time.perf_counter(), self.llm.usage.snapshot()
            w.tick_count += 1
            w.apply_rules()
            changes = w.noticeable_changes()  # God Mode edits + drift since citizens last noticed
            results = await run_agents(self.llm, w, changes)
            w.update_moods()
            w.mark_seen(changes)
            usage = self.llm.usage.since(before)
            result = {
                "tick": w.tick_count,
                "seconds": round(time.perf_counter() - started, 2),
                "changes": changes,
                "thinkers": len(results),
                "citizens": results,
                "wards": [w.ward_view(x) for x in w.wards.values()],
                "usage": usage,
                "total_usage": self.llm.usage.snapshot(),
            }
            log.info("tick %d: %d/%d citizens thought, %d in + %d out tokens, est $%.5f (total $%.5f)",
                     w.tick_count, len(results), len(w.citizens), usage["prompt_tokens"],
                     usage["completion_tokens"], usage["cost_usd"], self.llm.usage.cost_usd)
        for listener in list(self.listeners):
            try:
                await listener({"type": "tick", **result})
            except Exception:  # a dead websocket must not break the sim
                self.listeners.remove(listener)
        return result

    async def run(self, ticks: int) -> list[dict[str, Any]]:
        return [await self.tick() for _ in range(ticks)]

    # ---------- snapshots ----------

    @staticmethod
    def snapshot_path(name: str) -> Path:
        safe = "".join(ch for ch in name if ch.isalnum() or ch in "-_") or "default"
        return SNAPSHOT_DIR / f"{safe}.json"

    async def save(self, name: str) -> Path:
        async with self.lock:
            path = self.snapshot_path(name)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps(self.world.to_dict(), indent=1))
            return path

    async def load(self, name: str) -> Path:
        async with self.lock:
            path = self.snapshot_path(name)
            self.world = World.from_dict(json.loads(path.read_text()))
            self.godmode.previews.clear()
            return path
