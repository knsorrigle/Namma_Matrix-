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
from .opinions import spread
from .recording import Recorder
from .stats import measure
from .world import DATA_DIR, World

log = logging.getLogger("namma.sim")
SNAPSHOT_DIR = DATA_DIR / "snapshots"


class Simulation:
    def __init__(self, llm: LLMClient, world: World):
        self.llm = llm
        self.world = world
        self.godmode = GodMode(llm)
        self.recorder = Recorder(llm, world)
        self.lock = asyncio.Lock()
        self.listeners: list[Callable[[dict[str, Any]], Awaitable[None]]] = []

    async def tick(self) -> dict[str, Any]:
        async with self.lock:
            w = self.world
            started, before = time.perf_counter(), self.llm.usage.snapshot()
            w.tick_count += 1
            w.apply_rules()
            changes = w.noticeable_changes()  # God Mode edits + drift since citizens last noticed
            results = await run_agents(self.llm, w, changes, lambda r: self.broadcast(
                {"type": "thought", "tick": w.tick_count, "citizen": r, "opinions": w.citizens[r["id"]].views()}))
            spread(w, results)
            w.update_moods()
            w.mark_seen(changes)
            usage = self.llm.usage.since(before)
            w.stats.append(measure(w, results, usage, self.llm.provider, self.llm.agent_model))
            result = {
                "tick": w.tick_count,
                "seconds": round(time.perf_counter() - started, 2),
                "changes": changes,
                "thinkers": len(results),
                "citizens": results,
                "opinions": {c.id: c.views() for c in w.citizens.values()},
                "unanswered": sum(r["failed"] for r in results),
                "llm_error": self.llm.last_error if any(r["failed"] for r in results) else None,
                "wards": [w.ward_view(x) for x in w.wards.values()],
                "stats": w.stats[-1],
                "usage": usage,
                "total_usage": self.llm.usage.snapshot(),
            }
            log.info("tick %d: %d/%d citizens thought, %d in + %d out tokens, est $%.5f (total $%.5f)",
                     w.tick_count, len(results), len(w.citizens), usage["prompt_tokens"],
                     usage["completion_tokens"], usage["cost_usd"], self.llm.usage.cost_usd)
            self.recorder.add({"type": "tick", **result})
        await self.broadcast({"type": "tick", **result})
        return result

    async def broadcast(self, message: dict[str, Any]) -> None:
        for listener in list(self.listeners):
            try:
                await listener(message)
            except Exception:  # a dead websocket must not break the sim
                if listener in self.listeners:
                    self.listeners.remove(listener)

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
            self.recorder = Recorder(self.llm, self.world)
            return path
