"""Citizen minds: who thinks this tick, the prompt, validating the reply, applying the action."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, ValidationError, field_validator

from .llm import LLMClient
from .world import PEOPLE_PER_CITIZEN, Citizen, World, clamp

log = logging.getLogger("namma.agents")

Action = Literal["stay", "move_ward", "change_job", "complain", "celebrate", "post"]

SYSTEM_PROMPT = """You are one resident of Bengaluru in a city simulation. Think and speak as this person, in first person, in plain everyday English (a few local words are fine).

Rules:
- React only to what this person would plausibly notice: their own ward, their job, their money, their family, the news they heard.
- Be respectful. Never stereotype or generalise about any caste, religion, community, language group, gender or region. Do not mention anyone's caste or religion. No slurs, no hate, no calls to violence.
- Keep "thought" to 1-2 sentences and "post" (if any) under 200 characters, like a short social media post.
- "mood_delta" is how much this changes your mood, between -0.3 and 0.3.
- "action" must be one of: stay, move_ward, change_job, complain, celebrate, post. Most days the answer is "stay". Use move_ward only for a serious reason, and then set "target_ward" to one of the ward names given; otherwise target_ward is null.
- "post" is null unless you would actually post something.

Reply with ONLY a JSON object, no other text:
{"thought": str, "mood_delta": float, "action": str, "target_ward": str|null, "post": str|null}"""

FIELD_LABELS = {"rent_index": "rent", "it_jobs": "IT jobs", "other_jobs": "non-IT jobs", "price_index": "prices",
                "traffic": "traffic", "pollution": "pollution", "population": "population"}


class Decision(BaseModel):
    thought: str = Field(min_length=1, max_length=600)
    mood_delta: float = 0.0
    action: Action = "stay"
    target_ward: Optional[str] = None
    post: Optional[str] = Field(default=None, max_length=400)

    @field_validator("mood_delta")
    @classmethod
    def _clip(cls, v: float) -> float:
        return clamp(float(v), -0.3, 0.3)

    @field_validator("action", mode="before")
    @classmethod
    def _norm_action(cls, v: Any) -> Any:
        return str(v).strip().lower().replace(" ", "_") if v is not None else "stay"


def describe_changes(changes: dict[str, float]) -> list[str]:
    return [f"{FIELD_LABELS.get(f, f)} {'up' if pct > 0 else 'down'} {abs(pct):.1f}%" for f, pct in changes.items()]


def build_prompt(world: World, c: Citizen, changes: dict[str, float]) -> str:
    w = world.wards[c.ward]
    lines = [
        f"You are {c.name}, {c.age}, {c.gender}, a {c.job} ({c.income_band} income) living in {c.ward}.",
        f"Home language: {c.language}. Family: {c.family}. What you care about / are like: {', '.join(c.traits)}.",
        f"Your current mood (-1 to 1): {c.mood:.2f}. Your opinions: {json.dumps(c.opinions)}",
        "",
        f"Your ward {c.ward}: {w.description}",
        f"Rent index {w.rent_index:.0f} (city avg 100), price index {w.price_index:.0f}, traffic {w.traffic:.2f}/1, "
        f"pollution {w.pollution:.2f}/1, affordability {w.affordability:.2f} (1 = average).",
        "Other wards: " + "; ".join(f"{o.name} rent {o.rent_index:.0f}, traffic {o.traffic:.2f}"
                                     for o in world.wards.values() if o.name != c.ward),
        "",
        "What changed in your ward since last time: " + (", ".join(describe_changes(changes)) or "nothing measurable"),
    ]
    if c.pending_news:
        lines.append("News you just heard: " + " | ".join(c.pending_news))
    lines += ["", "Your recent memories (oldest first):"] + [f"- {m}" for m in c.memories[-8:]]
    lines += ["", "How do you react? Reply with the JSON object only."]
    return "\n".join(lines)


def who_thinks(world: World, changes: dict[str, dict[str, float]]) -> list[Citizen]:
    """Event-driven: only citizens whose ward changed, or who heard news, call the model."""
    return [c for c in world.citizens.values() if c.ward in changes or c.pending_news]


async def think(llm: LLMClient, world: World, c: Citizen, changes: dict[str, float]) -> Decision:
    prompt = build_prompt(world, c, changes)
    context = {"persona": c.persona(), "changes": changes, "news": c.pending_news, "mood": c.mood,
               "cheapest_ward": world.cheapest_ward() if world.cheapest_ward() != c.ward else None}
    for attempt in range(2):
        try:
            raw = await llm.complete_json("agent", SYSTEM_PROMPT, prompt, context)
            return Decision.model_validate(raw)
        except (ValidationError, ValueError) as exc:
            log.warning("%s gave an invalid reply (attempt %d): %s", c.id, attempt + 1, str(exc)[:200])
        except RuntimeError as exc:
            log.error("%s: LLM failed: %s", c.id, exc)
            break
    return Decision(thought=c.current_thought or "Just getting through the day.", action="stay")


def apply_decision(world: World, c: Citizen, d: Decision, changes: dict[str, float]) -> dict[str, Any]:
    """Write a decision back to the citizen and the world. Returns what happened, for the tick log."""
    note = ""
    action = d.action
    if action == "move_ward":
        by_lower = {name.lower(): name for name in world.wards}
        target = by_lower.get((d.target_ward or "").strip().lower())
        if target and target != c.ward:
            old = c.ward
            world.wards[old].population -= PEOPLE_PER_CITIZEN
            world.wards[target].population += PEOPLE_PER_CITIZEN
            c.ward = target
            c.opinions["my_area"] = f"Moved from {old} to {target}; hoping it works out."
            note = f"I moved from {old} to {target}."
        else:
            action = "stay"
    elif action == "change_job":
        w = world.wards[c.ward]
        if c.sector != "it" and w.it_jobs > 0:  # moving into the growing sector
            w.other_jobs += PEOPLE_PER_CITIZEN
            w.it_jobs -= PEOPLE_PER_CITIZEN
        note = "I started looking for a new job."
    elif action == "complain":
        note = "I complained about how things are going."
    elif action == "celebrate":
        note = "Something to celebrate today."
    c.mood = round(clamp(c.mood + d.mood_delta, -1, 1), 3)
    c.current_thought = d.thought
    c.last_action = action
    heard = f" (news: {'; '.join(c.pending_news)})" if c.pending_news else ""
    c.remember(f"Tick {world.tick_count}: {d.thought}{heard} {note}".strip())
    if changes.get("rent_index") or changes.get("price_index"):
        c.opinions["cost_of_living"] = "Getting harder." if d.mood_delta < 0 else "Holding up."
    if action != "move_ward":
        c.opinions["my_area"] = (f"Happy in {c.ward}." if c.mood > 0.3 else
                                 f"Unhappy in {c.ward}." if c.mood < -0.3 else f"{c.ward} is okay.")
    c.pending_news.clear()
    post = d.post if d.post else (d.thought if action in ("post", "complain", "celebrate") else None)
    if post:
        world.add_post(c, post)
    return {"id": c.id, "name": c.name, "ward": c.ward, "thought": d.thought, "action": action,
            "mood": c.mood, "post": post}


async def run_agents(llm: LLMClient, world: World, changes: dict[str, dict[str, float]]) -> list[dict[str, Any]]:
    """All thinkers call the model concurrently (the client's semaphore limits parallelism)."""
    thinkers = who_thinks(world, changes)
    decisions = await asyncio.gather(*(think(llm, world, c, changes.get(c.ward, {})) for c in thinkers))
    return [apply_decision(world, c, d, changes.get(c.ward, {})) for c, d in zip(thinkers, decisions)]
