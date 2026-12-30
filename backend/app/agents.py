"""Citizen minds: who thinks this tick, the prompt, validating the reply, applying the action."""

from __future__ import annotations

import asyncio
import logging
import os
from typing import Any, Awaitable, Callable, Literal, Optional

from pydantic import BaseModel, Field, ValidationError, field_validator

from .llm import LLMClient
from .opinions import TOPICS, apply_shift, prompt_lines, strongest
from .scenario import Focus, too_similar
from .voice import sample, voice_line
from .world import PEOPLE_PER_CITIZEN, Citizen, Ward, World, clamp

log = logging.getLogger("namma.agents")

Action = Literal["stay", "move_ward", "change_job", "complain", "celebrate", "post"]

SYSTEM_PROMPT = """You voice residents of Bengaluru in a city simulation. Take each resident in turn and think as that one person, in first person. They have not talked to each other: never give two of them the same thought, opening or wording.

Stay on what happened:
- Each resident has a "React to" line. Their thought must be about THAT, and name it in their own words, so a stranger reading only the thought could tell what happened. Do not drift to another city problem.
- Say what it does to this one person: their work, money, travel, family or street. One concrete detail beats a general statement.
- UP and DOWN are facts. Never reverse them, and never invent other news, numbers, companies or politicians.
- The same news can please one and annoy another. Their job, income and opinions decide which.

Sound like a real person in Bengaluru:
- Follow their "Voice" line. Write the way people type to a friend: loose, specific, sometimes unfinished. Not like a news report or an essay.
- Indian English is natural: "only" for stress, "no?" or "it seems" at the end, "simply" for no reason. At most one of these in an answer, often none.
- Use a local word only if the Voice line offers one, with that meaning. No made-up spellings, no accent jokes.
- Avoid "As a...", "I hope", "mixed feelings", "double-edged" and tidy endings.
- Never stereotype or generalise about any caste, religion, community, language group, gender or region, and do not mention anyone's caste or religion. No slurs, no hate, no calls to violence.

Fields:
- "thought": 1-2 sentences, under 35 words. "post": null unless they would really post; in a group one or two do. Under 200 characters, not a repeat of the thought.
- "mood_delta": how much this changes their mood, -0.3 to 0.3.
- "action": one of stay, move_ward, change_job, complain, celebrate, post. Most days "stay". Use move_ward only for a serious reason, with "target_ward" set to one of the ward names given; otherwise target_ward is null.
- "opinions": only from the ones listed for that resident, only if this news really moves them, at most 2, often []. "shift" is -0.3 to 0.3: positive means they now agree MORE with the statement, negative LESS. "why": their own reason, about this news, first person, under 15 words.
Opinion statements:
""" + "\n".join(f"- {k}: {v}" for k, v in TOPICS.items()) + """

Reply with ONLY a JSON object, no other text, with one entry per resident and their id copied exactly:
{"residents": [{"id": str, "thought": str, "mood_delta": float, "action": str, "target_ward": str|null, "post": str|null, "opinions": [{"topic": str, "shift": float, "why": str}]}]}"""


class Shift(BaseModel):
    topic: str
    shift: float
    why: str = ""


class Decision(BaseModel):
    thought: str = Field(min_length=1, max_length=600)
    mood_delta: float = 0.0
    action: Action = "stay"
    target_ward: Optional[str] = None
    post: Optional[str] = Field(default=None, max_length=400)
    opinions: list[Shift] = Field(default_factory=list)
    failed: bool = Field(default=False, exclude=True)  # set by us when the model gave no answer

    @field_validator("mood_delta")
    @classmethod
    def _clip(cls, v: float) -> float:
        return clamp(float(v), -0.3, 0.3)

    @field_validator("opinions", mode="before")
    @classmethod
    def _keep_usable(cls, v: Any) -> list[Shift]:
        """A sloppy opinion must not cost the citizen their whole thought: keep what parses."""
        out: dict[str, Shift] = {}
        for item in v if isinstance(v, list) else []:
            try:
                s = Shift.model_validate(item)
            except ValidationError:
                continue
            if s.topic in TOPICS and s.shift == s.shift and s.topic not in out:
                out[s.topic] = s
        return list(out.values())[:2]

    @field_validator("action", mode="before")
    @classmethod
    def _norm_action(cls, v: Any) -> Any:
        return str(v).strip().lower().replace(" ", "_") if v is not None else "stay"


def describe_ward(w: Ward) -> str:
    return (f"- {w.name}: {w.description} Rent index {w.rent_index:.0f} (city avg 100), prices {w.price_index:.0f}, "
            f"traffic {w.traffic:.2f}/1, pollution {w.pollution:.2f}/1.")


def describe_resident(c: Citizen, focus: Focus, day: int) -> str:
    # Only the opinions this news can touch. Showing all five invited answers about the other four.
    topics = focus.topics or [strongest(c.opinions)]
    lines = [f"[{c.id}] {c.name}, {c.age}, {c.gender}, {c.job}, {c.income_band} income, lives in {c.ward}. "
             f"Speaks {c.language}. Family: {c.family}. Is / cares about: {', '.join(c.traits)}. Mood {c.mood:+.2f}.",
             voice_line(c.name, day),
             "Opinions: " + "; ".join(prompt_lines({t: c.opinions[t] for t in topics}))]
    if c.last_thought_tick >= 0 and c.current_thought:
        lines.append(f"Already said, so say something different: {c.current_thought[:160]}")
    lines.append("React to: " + focus.describe(c.ward))
    return "\n".join(lines)


def build_prompt(world: World, group: list[Citizen], changes: dict[str, dict[str, float]], missed: bool = False) -> str:
    home = {c.ward for c in group}
    others = [f"{n} (rent index {w.rent_index:.0f})" for n, w in world.wards.items() if n not in home]
    lines = ["Wards:", *(describe_ward(w) for n, w in world.wards.items() if n in home)]
    if others:
        lines.append(f"Other wards: {', '.join(others)}.")
    lines += ["", "Residents:", *(describe_resident(c, Focus(world, c, changes.get(c.ward, {})), world.tick_count) + "\n"
                                  for c in group)]
    if missed:
        lines.append("Their first answers did not mention what happened, or repeated an old line. Name it plainly this time.")
    lines.append(f"How does each of these {len(group)} react? Reply with the JSON object only.")
    return "\n".join(lines)


def who_thinks(world: World, changes: dict[str, dict[str, float]]) -> list[Citizen]:
    """Event-driven: citizens whose ward changed or who heard news. On a quieter day than
    IDLE_THINKERS, the ones who have been silent longest fill in, so the city never goes mute."""
    woken = [c for c in world.citizens.values() if c.ward in changes or c.pending_news]
    spare = idle_thinkers() - len(woken)
    if spare > 0:
        ids = {c.id for c in woken}
        rest = [c for c in world.citizens.values() if c.id not in ids]
        woken += sorted(rest, key=lambda c: c.last_thought_tick)[:spare]
    return woken


def idle_thinkers() -> int:
    return int(os.getenv("IDLE_THINKERS") or 3)


def batch_size(provider: str) -> int:
    """Residents per model call. Groq's limits count requests (100 a day on gpt-oss when this was
    written), so it gets bigger groups; small local models lose track with that many."""
    return max(1, int(os.getenv("BATCH_SIZE") or (7 if provider == "groq" else 4)))


async def think(llm: LLMClient, world: World, group: list[Citizen],
                changes: dict[str, dict[str, float]], missed: bool = False) -> dict[str, Decision]:
    """One model call for a group. Anyone missing or garbled in the reply is asked for once more.
    ``missed`` marks the single second try for answers that ignored the scenario."""
    done: dict[str, Decision] = {}
    cheapest = world.cheapest_ward()
    for attempt in range(1 if missed else 2):
        todo = [c for c in group if c.id not in done]
        if not todo:
            break
        context = {"residents": [{"id": c.id, "persona": c.persona(), "changes": changes.get(c.ward, {}),
                                  "news": c.pending_news, "mood": c.mood, "opinions": c.views(),
                                  "cheapest_ward": cheapest if cheapest != c.ward else None} for c in todo]}
        try:
            raw = await llm.complete_json("agent", SYSTEM_PROMPT, build_prompt(world, todo, changes, missed), context)
        except RuntimeError as exc:
            log.error("%s: LLM failed: %s", ", ".join(c.id for c in todo), exc)
            break
        items = raw.get("residents") if isinstance(raw, dict) else raw
        if items is None and len(todo) == 1:
            items = [{**raw, "id": todo[0].id}]  # small models drop the list for a single resident
        wanted = {c.id for c in todo}
        for item in items if isinstance(items, list) else []:
            cid = str(item.get("id", "")).strip("[] ") if isinstance(item, dict) else ""
            if cid not in wanted or cid in done:
                continue
            try:
                done[cid] = Decision.model_validate(item)
                done[cid].failed = False
            except ValidationError as exc:
                log.warning("%s gave an invalid reply (attempt %d): %s", cid, attempt + 1, str(exc)[:200])
    missing = [c for c in group if c.id not in done]
    for c in missing:
        done[c.id] = Decision(thought=c.current_thought or "Just getting through the day.", failed=True)
    if missing and not missed and not llm.last_error:
        llm.last_error = "LLM call failed: the model's reply left out some residents"
    return done


def misses(world: World, c: Citizen, d: Decision, changes: dict[str, float]) -> bool:
    """True if the answer ignores what happened, or only repeats an old line."""
    return not d.failed and (not Focus(world, c, changes).on_topic(d.thought, d.post)
                             or too_similar(d.thought, sample(c.name)) or too_similar(d.thought, c.current_thought))


def apply_decision(world: World, c: Citizen, d: Decision, changes: dict[str, float]) -> dict[str, Any]:
    """Write a decision back to the citizen and the world. Returns what happened, for the tick log."""
    c.last_thought_tick = world.tick_count
    if d.failed:  # no answer: leave them as they were, and let them hear the news again next tick
        return {"id": c.id, "name": c.name, "ward": c.ward, "thought": c.current_thought, "action": "stay",
                "mood": c.mood, "post": None, "shifts": {}, "failed": True}
    allowed = Focus(world, c, changes).topics  # before a move: it is about the ward they reacted from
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
            home = c.opinions["my_area"]  # a new area: whatever they thought of the old one no longer applies
            home.stance, home.confidence, home.why = 0.1, 0.3, f"I just moved from {old}, hoping it works out"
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
    shifts = {}
    for s in d.opinions:
        if s.topic not in allowed or (action == "move_ward" and s.topic == "my_area"):
            continue
        applied = apply_shift(c.opinions[s.topic], s.shift, s.why, c.traits)
        if abs(applied) >= 0.01:
            shifts[s.topic] = {"by": applied, "why": s.why.strip()[:160]}
    c.pending_news.clear()
    post = d.post if d.post else (d.thought if action in ("post", "complain", "celebrate") else None)
    if post:
        world.add_post(c, post)
    return {"id": c.id, "name": c.name, "ward": c.ward, "thought": d.thought, "action": action,
            "mood": c.mood, "post": post, "shifts": shifts, "failed": False}


async def run_agents(llm: LLMClient, world: World, changes: dict[str, dict[str, float]],
                     on_thought: Callable[[dict[str, Any]], Awaitable[None]] | None = None) -> list[dict[str, Any]]:
    """Groups of thinkers call the model concurrently (the client's semaphore limits parallelism).

    Each group acts as soon as its answer is in and is passed to on_thought, because on a
    rate-limited free tier the last answer can come a minute after the first."""
    llm.last_error = None
    order = {name: i for i, name in enumerate(world.wards)}
    thinkers = sorted(who_thinks(world, changes), key=lambda c: order[c.ward])
    size = batch_size(llm.provider)

    out: list[dict[str, Any]] = []
    held: list[tuple[Citizen, Decision]] = []

    async def settle(c: Citizen, d: Decision) -> None:
        out.append(apply_decision(world, c, d, changes.get(c.ward, {})))
        if on_thought:
            await on_thought(out[-1])

    async def run_group(group: list[Citizen]) -> None:
        decisions = await think(llm, world, group, changes)
        for c in group:
            d = decisions[c.id]
            if llm.provider != "mock" and misses(world, c, d, changes.get(c.ward, {})):
                held.append((c, d))
            else:
                await settle(c, d)

    await asyncio.gather(*(run_group(thinkers[i:i + size]) for i in range(0, len(thinkers), size)))
    if held:  # one extra call a day at most, however many missed: the free tier counts requests
        again = held[:size]
        log.info("%d answer(s) missed the scenario, asking again: %s", len(held), ", ".join(c.name for c, _ in again))
        error = llm.last_error
        second = await think(llm, world, [c for c, _ in again], changes, missed=True)
        llm.last_error = error  # they do have a first answer, so a failed second try is not an outage
        for c, first in held:
            d = second.get(c.id)
            if d is None or d.failed or misses(world, c, d, changes.get(c.ward, {})):
                log.warning("%s still off the scenario: %s", c.name, first.thought)
                d = first
            await settle(c, d)
    place = {c.id: i for i, c in enumerate(thinkers)}
    return sorted(out, key=lambda r: place[r["id"]])
