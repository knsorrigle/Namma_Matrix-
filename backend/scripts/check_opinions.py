"""Try the citizens' opinions over several days of different news with your real model, before a demo.

Run from backend/:  python scripts/check_opinions.py ["day 1 command" "day 2 command" ...]
Use "-" for a day without news. It runs in a throwaway city: nothing is saved and the running app is
not touched. On Groq each day usually takes 2 or 3 requests.
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

from app.agents import problem, Decision  # noqa: E402
from app.godmode import GodModeError  # noqa: E402
from app.llm import make_llm  # noqa: E402
from app.sim import Simulation  # noqa: E402
from app.world import World  # noqa: E402

DAYS = ["Vegetable prices jump in Whitefield", "Whitefield traffic drops because everyone takes the metro",
        "Ten IT companies in Whitefield shut down", "-"]


async def main() -> None:
    logging.basicConfig(level=logging.WARNING, format="  (%(message)s)")
    llm, world = make_llm(), World.seed(int(os.getenv("NUM_CITIZENS") or 20))
    sim = Simulation(llm, world)
    sim.recorder = SimpleNamespace(add=lambda message: None)
    print(f"\nModel: {llm.agent_model} ({llm.provider})")
    if llm.provider == "mock":
        print("No model is set up, so these are the offline stand-in answers, not real opinions.")
    said: dict[str, set[str]] = {}
    total = repeats = weak = 0
    for command in sys.argv[1:] or DAYS:
        news = "no new news"
        if command != "-":
            try:
                news = sim.godmode.apply(world, (await sim.godmode.preview(world, command))["preview_id"])["summary"]
            except GodModeError as exc:
                news = f"God Mode could not use {command!r}: {exc}"
        result = await sim.tick()
        print(f"\nDAY {result['tick']}: {news}")
        for r in result["citizens"]:
            c = world.citizens[r["id"]]
            if r["failed"]:
                print(f"  {c.name}: [no answer]")
                continue
            total += 1
            again = r["thought"] in said.setdefault(c.id, set())
            said[c.id].add(r["thought"])
            repeats += again
            # Compare with the news only: today's line is already in their memory.
            level, why = problem(world, c.model_copy(update={"memories": [], "current_thought": ""}),
                                 Decision(thought=r["thought"]), result["changes"].get(r["ward"], {}))
            weak += level > 0
            print(f"  {c.name}, {c.job}: {r['thought']}{'  <- REPEATED' if again else f'  <- {why}' if level else ''}")
            for topic, s in r["shifts"].items():
                print(f"      {topic} {s['by']:+.2f}: {s['why']}")
        if result["llm_error"]:
            print(f"  {result['llm_error']}")
    u = llm.usage
    print(f"\n{total} answers, {repeats} repeated, {weak} flagged by the word checks (read them yourself for sense).")
    print(f"Used {u.calls} requests and {u.prompt_tokens + u.completion_tokens:,} tokens.")
    await llm.aclose()


if __name__ == "__main__":
    asyncio.run(main())
