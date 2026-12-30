"""One row of numbers per simulated day, for the dashboard's graphs and the report.

Rows are measured from the world as it stands, never estimated or filled in afterwards.
"""

from __future__ import annotations

from collections import Counter
from typing import TYPE_CHECKING, Any

from .opinions import TOPICS

if TYPE_CHECKING:
    from .world import World

WARD_FIELDS = ("population", "rent_index", "price_index", "it_jobs", "other_jobs", "traffic", "pollution", "avg_mood")


def _mean(xs: list[float]) -> float | None:
    return round(sum(xs) / len(xs), 4) if xs else None


def measure(world: "World", results: list[dict[str, Any]] = (), usage: dict[str, Any] | None = None,
            provider: str = "", model: str = "") -> dict[str, Any]:
    people = list(world.citizens.values())
    stances = {t: [(c.ward, c.opinions[t].stance) for c in people if t in c.opinions] for t in TOPICS}
    usage = usage or {}
    return {
        "day": world.tick_count,
        "provider": provider,
        "model": model,
        "wards": {n: {f: getattr(w, f) for f in WARD_FIELDS} for n, w in world.wards.items()},
        "mood": _mean([c.mood for c in people]),
        "mood_by_income": {b: _mean([c.mood for c in people if c.income_band == b]) for b in ("low", "middle", "high")},
        # Average stance per ward, and how many citizens disagree, are unsure, and agree.
        "opinions": {t: {n: _mean([s for w, s in xs if w == n]) for n in world.wards} for t, xs in stances.items()},
        "split": {t: [sum(s <= -0.2 for _, s in xs), sum(-0.2 < s < 0.2 for _, s in xs), sum(s >= 0.2 for _, s in xs)]
                  for t, xs in stances.items()},
        "actions": dict(Counter(r["action"] for r in results if not r["failed"])),
        "thinkers": len(results),
        "unanswered": sum(r["failed"] for r in results),
        "posts": sum(bool(r["post"]) for r in results),
        "minds_changed": sum(bool(r["shifts"]) for r in results),
        "calls": usage.get("calls", 0),
        "tokens": usage.get("prompt_tokens", 0) + usage.get("completion_tokens", 0),
        "cost_usd": usage.get("cost_usd", 0.0),
    }
