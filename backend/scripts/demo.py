"""End-to-end demo: seed the world, run one God Mode command, run 3 ticks, print results.

Run from backend/:  python scripts/demo.py ["your God Mode command"]
Uses whatever LLM_PROVIDER your .env picks (offline mock if there is no GROQ_API_KEY).
"""

from __future__ import annotations

import asyncio
import logging
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from dotenv import load_dotenv  # noqa: E402

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

from app.godmode import GodModeError  # noqa: E402
from app.llm import make_llm  # noqa: E402
from app.sim import Simulation  # noqa: E402
from app.world import World  # noqa: E402

COMMAND = "Three MNCs open in Whitefield but govt taxes them heavily"


def show_wards(sim: Simulation) -> None:
    for w in sim.world.wards.values():
        print(f"  {w.name:<10} mood {w.avg_mood:+.2f}  rent {w.rent_index:6.1f}  IT jobs {w.it_jobs:>8,.0f}  "
              f"pop {w.population:>8,.0f}  traffic {w.traffic:.2f}")


async def main() -> None:
    logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"), format="%(name)s %(levelname)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    command = sys.argv[1] if len(sys.argv) > 1 else COMMAND
    llm = make_llm()
    sim = Simulation(llm, World.seed(int(os.getenv("NUM_CITIZENS", "20"))))
    print(f"\nProvider: {llm.provider}  agent model: {llm.agent_model}  God Mode model: {llm.godmode_model}")
    print(f"Seeded {len(sim.world.wards)} wards and {len(sim.world.citizens)} citizens.\n")
    show_wards(sim)

    print(f"\nGod Mode: {command!r}")
    try:
        preview = await sim.godmode.preview(sim.world, command)
    except GodModeError as exc:
        print(f"  God Mode could not parse that: {exc}")
    else:
        print(f"  Summary: {preview['summary']}")
        for ch in preview["changes"]:
            print(f"  {ch['ward']}.{ch['field']}: {ch['op']} {ch['value']}  ({ch['before']} -> {ch['after']})")
        sim.godmode.apply(sim.world, preview["preview_id"])
        print("  Applied.")

    for _ in range(3):
        r = await sim.tick()
        print(f"\nTick {r['tick']}: {r['thinkers']} citizens thought, {r['usage']['prompt_tokens']} in / "
              f"{r['usage']['completion_tokens']} out tokens, est ${r['usage']['cost_usd']:.5f}, {r['seconds']}s")
        if r["changes"]:
            print("  Changes: " + "; ".join(f"{w}: " + ", ".join(f"{f} {p:+.1f}%" for f, p in ch.items())
                                            for w, ch in r["changes"].items()))

    print("\nWard moods after 3 ticks:")
    show_wards(sim)
    print("\nFive citizen thoughts:")
    for c in sorted(sim.world.citizens.values(), key=lambda c: c.memories[-1], reverse=True)[:5]:
        print(f"  [{c.ward}] {c.name} ({c.job}, mood {c.mood:+.2f}, {c.last_action}): {c.current_thought}")
    feed = list(sim.world.feed)[:3]
    if feed:
        print("\nLatest posts:")
        for p in feed:
            print(f"  @{p['name']} ({p['ward']}): {p['text']}")
    u = llm.usage.snapshot()
    print(f"\nTotal: {u['calls']} LLM calls, {u['failures']} failures, {u['prompt_tokens']} in / "
          f"{u['completion_tokens']} out tokens, est ${u['cost_usd']:.5f}")
    await llm.aclose()


if __name__ == "__main__":
    asyncio.run(main())
