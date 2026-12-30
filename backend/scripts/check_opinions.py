"""Try the citizens' opinions on one God Mode change with your real model, before a demo.

Run from backend/:  python scripts/check_opinions.py ["your God Mode command"]
Runs one day in a throwaway city: nothing is saved and the running app is not touched.
On Groq it usually takes 2 to 5 requests of the daily limit.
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

from app.agents import run_agents  # noqa: E402
from app.godmode import GodMode, GodModeError  # noqa: E402
from app.llm import make_llm  # noqa: E402
from app.scenario import Focus, not_local  # noqa: E402
from app.world import World  # noqa: E402

COMMAND = "Three MNCs open in Whitefield"


async def main() -> None:
    logging.basicConfig(level=logging.WARNING, format="  (%(message)s)")
    command = sys.argv[1] if len(sys.argv) > 1 else COMMAND
    llm, world = make_llm(), World.seed(int(os.getenv("NUM_CITIZENS") or 20))
    print(f"\nModel: {llm.agent_model} ({llm.provider})\nCommand: {command}")
    if llm.provider == "mock":
        print("No model is set up, so these are the offline stand-in answers, not real opinions.")
    god = GodMode(llm)
    try:
        event = god.apply(world, (await god.preview(world, command))["preview_id"])
    except GodModeError as exc:
        print(f"God Mode could not use that: {exc}")
        return
    print(f"News: {event['summary']}\n")
    world.tick_count += 1
    world.apply_rules()
    changes = world.noticeable_changes()
    # Keep what each person was asked, because answering clears their news.
    focus = {c.id: Focus(world, c, changes.get(c.ward, {})) for c in world.citizens.values()}
    results = await run_agents(llm, world, changes)
    good = 0
    for r in results:
        if r["failed"]:
            print(f"[no answer]   {r['name']}")
            continue
        f = focus[r["id"]]
        flag = "off topic" if not f.on_topic(r["thought"], r["post"]) else \
            "made-up price" if f.invents(r["thought"]) else "not local" if not_local(r["thought"]) else "ok"
        good += flag == "ok"
        c = world.citizens[r["id"]]
        print(f"[{flag}]  {c.name}, {c.job}, {r['ward']} ({r['action']})\n    {r['thought']}")
        for topic, s in r["shifts"].items():
            print(f"    {topic} {s['by']:+.2f}: {s['why']}")
    u = llm.usage
    print(f"\n{good} of {len(results)} passed the word checks (read them yourself for sense and voice).")
    print(f"Used {u.calls} requests and {u.prompt_tokens + u.completion_tokens:,} tokens.")
    if llm.last_error:
        print(llm.last_error)
    await llm.aclose()


if __name__ == "__main__":
    asyncio.run(main())
