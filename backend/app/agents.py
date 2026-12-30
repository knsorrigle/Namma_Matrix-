"""Citizen minds: who thinks this tick, the prompt, validating the reply, applying the action."""

from __future__ import annotations

import asyncio
import logging
import os
import re
from typing import Any, Awaitable, Callable, Literal, Optional

from pydantic import BaseModel, Field, ValidationError, field_validator

from .llm import LLMClient
from .opinions import TOPICS, apply_shift, prompt_lines, strongest
from .scenario import Focus, clipped, not_local, too_similar
from .voice import day_line, samples, voice_line
from .world import PEOPLE_PER_CITIZEN, Citizen, Ward, World, clamp

log = logging.getLogger("namma.agents")

Action = Literal["stay", "move_ward", "change_job", "complain", "celebrate", "post"]

SYSTEM_PROMPT = """You write what residents of Bengaluru say to a friend when they hear some news. Each is a different person. Use their job, their day and their family to decide what the news really changes for them, then say it the way they would say it aloud.

For each resident:
1. "moment": the one real thing in THEIR day this news touches, under 8 words. Think about who pays them, how they travel and who they live with. It must follow logically: someone on his own bike has no use for a station, fewer office workers means fewer lunch customers.
2. "thought": one or two short, complete, grammatical sentences about that moment, 10 to 30 words in all. Mention the news so a stranger understands.

Example news: "The old market is shifting to a new building."
Bad: "Market shift, customers up; my wallet smiles, no?" (fragments, forced)
Bad: "The market move means better facilities and more business." (could be anyone)
Good, a flower seller: "I sat near that market gate for twenty years. Who will find me on the second floor?"
Good, a student: "My shortcut to college goes through the old market. Now I have to actually wake up on time."

Rules:
- React only to their "React to" line. UP and DOWN are facts. Add no prices, numbers, companies or other news.
- Plain, natural Indian English. Do not tack on "no?", "only", "ayyo", "man" or "it seems" for flavour. No semicolons, no poetic lines about wallets or pockets, no American slang ("gotta", "kid", "gigs", "paycheck").
- "Talks" describes their manner. Take the attitude from the sample lines, never the words or the subject.
- People disagree: some are pleased, some worried, some not bothered. No two start the same way or make the same point.
- Never stereotype or generalise about any caste, religion, community, language group, gender or region, and do not mention anyone's caste or religion. No slurs, no hate, no calls to violence.

Other fields:
- "post": null unless they would really post; one or two in a group do. Under 200 characters.
- "mood_delta": -0.3 to 0.3.
- "action": stay, move_ward, change_job, complain, celebrate or post. Usually "stay". move_ward only for a serious reason, with "target_ward" set to a ward name given; otherwise target_ward is null.
- "opinions": only from the ones listed for that resident, only if this news moves them, at most 2, often []. "shift" is -0.3 to 0.3: positive means they agree MORE with the statement. "why": one plain full sentence, 5 to 15 words, about this news.
Opinion statements:
""" + "\n".join(f"- {k}: {v}" for k, v in TOPICS.items()) + """

Reply with ONLY a JSON object, no other text, with one entry per resident and their id copied exactly:
{"residents": [{"id": str, "moment": str, "thought": str, "mood_delta": float, "action": str, "target_ward": str|null, "post": str|null, "opinions": [{"topic": str, "shift": float, "why": str}]}]}"""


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


def describe_resident(c: Citizen, focus: Focus) -> str:
    # Only the opinions this news can touch. Showing all five invited answers about the other four.
    topics = focus.topics or [strongest(c.opinions)]
    lines = [f"[{c.id}] {c.name}, {c.age}, {c.gender}, {c.job}, {c.income_band} income, lives in {c.ward}. "
             f"Family: {c.family}. Is / cares about: {', '.join(c.traits)}. Mood {c.mood:+.2f}. {day_line(c.name)}".rstrip(),
             "Opinions before this: " + "; ".join(prompt_lines({t: c.opinions[t] for t in topics}))]
    lines.append("React to: " + focus.describe(c.ward))
    lines.append(voice_line(c.name))  # last, right before they speak: earlier in the block it was ignored
    return "\n".join(lines)


def build_prompt(world: World, group: list[Citizen], changes: dict[str, dict[str, float]],
                 missed: dict[str, str] | None = None) -> str:
    home = {c.ward for c in group}
    others = [f"{n} (rent index {w.rent_index:.0f})" for n, w in world.wards.items() if n not in home]
    lines = ["Wards:", *(describe_ward(w) for n, w in world.wards.items() if n in home)]
    if others:
        lines.append(f"Other wards: {', '.join(others)}.")
    lines += ["", "Residents:", *(describe_resident(c, Focus(world, c, changes.get(c.ward, {}))) + "\n"
                                  for c in group)]
    if missed:
        lines.append("Their first answers were turned down. Write new ones. " +
                     " ".join(f"[{c.id}] {missed[c.id]}" for c in group))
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
                changes: dict[str, dict[str, float]], missed: dict[str, str] | None = None) -> dict[str, Decision]:
    """One model call for a group. Anyone missing or garbled in the reply is asked for once more.
    ``missed`` marks the single second try, with what was wrong with each first answer."""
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


LOOSE_RETRY = 3  # this many small slips in a day are worth one more call
_TAG = re.compile(r"[,\u2014-]?\s+(no|na|ayyo|aiyo|only|man|it seems|fits today)\s*[?.!]*$", re.I)


def tidy(text: str, name: str) -> str:
    """Drop a tag stuck on the end ("..., no?"), unless it is how this person really talks.
    In a real run four people out of seven got one, which reads as mockery."""
    tag = _TAG.search(text)
    if not tag or not text[tag.start():].startswith((",", "-", "\u2014")):
        return text
    if any(s.lower().rstrip("?.!").endswith(tag.group(1).lower()) for s in samples(name)):
        return text
    return text[:tag.start()].rstrip(" ,") + "."


def earlier_lines(c: Citizen) -> list[str]:
    """What they said on recent days, without the news notes that memories carry."""
    said = [re.split(r" \(news: ", m.split(": ", 1)[1])[0] for m in c.memories[-6:] if m.startswith("Tick ") and ": " in m]
    return [*said, c.current_thought]


def problem(world: World, c: Citizen, d: Decision, changes: dict[str, float]) -> tuple[int, str]:
    """What is wrong with an answer: 0 nothing, 1 a small slip, 2 a wrong fact, 3 it should not be shown."""
    focus = Focus(world, c, changes)
    if d.failed:
        return 0, ""  # no answer at all is handled as a failure, not as a bad answer
    if any(too_similar(d.thought, old) for old in (*samples(c.name), *earlier_lines(c))):
        return 3, "It repeated an old line. Start differently and make another point."
    if not focus.on_topic(d.thought, d.post):
        return 3 if focus.about_something_else(d.thought) else 1, "It did not mention the news in their React to line."
    if focus.invents(d.thought) or focus.invents(d.post or ""):
        return 2, "It made up a price. Add no facts."
    if clipped(d.thought):
        return 1, "It was a string of fragments. Write one or two complete sentences."
    if not_local(f"{d.thought} {d.post or ''}"):
        return 1, "It sounded American."
    return 0, ""


def apply_decision(world: World, c: Citizen, d: Decision, changes: dict[str, float]) -> dict[str, Any]:
    """Write a decision back to the citizen and the world. Returns what happened, for the tick log."""
    c.last_thought_tick = world.tick_count
    if d.failed:  # no answer: leave them as they were, and let them hear the news again next tick
        return {"id": c.id, "name": c.name, "ward": c.ward, "thought": c.current_thought, "action": "stay",
                "mood": c.mood, "post": None, "shifts": {}, "failed": True}
    focus = Focus(world, c, changes)
    allowed = focus.topics  # before a move: it is about the ward they reacted from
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
    d.thought = tidy(d.thought, c.name)
    d.post = tidy(d.post, c.name) if d.post else None
    c.mood = round(clamp(c.mood + d.mood_delta, -1, 1), 3)
    c.current_thought = d.thought
    c.last_action = action
    heard = f" (news: {'; '.join(c.pending_news)})" if c.pending_news else ""
    c.remember(f"Tick {world.tick_count}: {d.thought}{heard} {note}".strip())
    shifts = {}
    for s in d.opinions:
        if s.topic not in allowed or focus.invents(s.why) or (action == "move_ward" and s.topic == "my_area"):
            continue
        # A scrap like "Faster supply" is not a reason: keep the one they already had.
        why = s.why if len(s.why.split()) >= 4 else c.opinions[s.topic].why
        applied = apply_shift(c.opinions[s.topic], s.shift, why, c.traits)
        if abs(applied) >= 0.01:
            shifts[s.topic] = {"by": applied, "why": why.strip()[:160]}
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
    held: list[tuple[Citizen, Decision]] = []  # off the story, repeated or with made-up prices
    loose: list[tuple[Citizen, Decision]] = []  # could be better

    async def settle(c: Citizen, d: Decision) -> None:
        out.append(apply_decision(world, c, d, changes.get(c.ward, {})))
        if on_thought:
            await on_thought(out[-1])

    async def run_group(group: list[Citizen]) -> None:
        decisions = await think(llm, world, group, changes)
        for c in group:
            d = decisions[c.id]
            level = 0 if llm.provider == "mock" else problem(world, c, d, changes.get(c.ward, {}))[0]
            if level >= 2:
                held.append((c, d))
            elif level:
                loose.append((c, d))
            else:
                await settle(c, d)

    await asyncio.gather(*(run_group(thinkers[i:i + size]) for i in range(0, len(thinkers), size)))
    if held or len(loose) >= LOOSE_RETRY:  # a second try costs a call, so a small slip alone isn't worth it
        held += loose
    else:
        for c, d in loose:
            await settle(c, d)
    if held:  # one extra call a day at most, however many missed: the free tier counts requests
        def judge(c: Citizen, d: Decision) -> tuple[int, str]:
            return problem(world, c, d, changes.get(c.ward, {}))
        held.sort(key=lambda cd: -judge(*cd)[0])  # the worst get the second try first
        why = {c.id: judge(c, d)[1] for c, d in held[:size]}
        again = [c for c, _ in held[:size]]
        log.info("asking again: %s", "; ".join(f"{c.name}: {why[c.id]}" for c in again))
        error = llm.last_error
        second = await think(llm, world, again, changes, missed=why)
        llm.last_error = error  # they do have a first answer, so a failed second try is not an outage
        for c, first in held:
            answers = [first] + [d for d in [second.get(c.id)] if d and not d.failed]
            best = min(answers, key=lambda d: judge(c, d)[0])
            if judge(c, best)[0] < 3:
                await settle(c, best)
            else:  # better silent for a day than an old line or a wrong story
                log.warning("%s has nothing to say today, answer dropped: %s", c.name, best.thought)
                c.last_thought_tick = world.tick_count
                c.pending_news.clear()
    place = {c.id: i for i, c in enumerate(thinkers)}
    return sorted(out, key=lambda r: place[r["id"]])
