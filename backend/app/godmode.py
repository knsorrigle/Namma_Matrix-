"""God Mode: plain English -> validated list of ward changes -> preview -> apply."""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any, Literal

from pydantic import BaseModel, Field, ValidationError, field_validator

from .llm import LLMClient
from .world import EDITABLE_FIELDS, World, clamp

log = logging.getLogger("namma.godmode")

FieldName = Literal["population", "rent_index", "it_jobs", "other_jobs", "price_index", "traffic", "pollution"]
assert set(FieldName.__args__) == set(EDITABLE_FIELDS)

# Sanity limits so one command can't break the world.
MAX_MULTIPLY = 3.0
MIN_MULTIPLY = 0.3


class Change(BaseModel):
    ward: str
    field: FieldName
    op: Literal["multiply", "add", "set"]
    value: float

    @field_validator("value")
    @classmethod
    def _finite(cls, v: float) -> float:
        if v != v or abs(v) == float("inf"):
            raise ValueError("value must be a finite number")
        return v


class Plan(BaseModel):
    changes: list[Change] = Field(max_length=20)
    summary: str = Field(min_length=1, max_length=300)


class GodModeError(ValueError):
    pass


def system_prompt(world: World) -> str:
    wards = {w.name: {f: getattr(w, f) for f in EDITABLE_FIELDS} for w in world.wards.values()}
    return f"""You turn a plain-English "God Mode" command about Bengaluru into structured changes to a city simulation.

Wards and their current values:
{json.dumps(wards, indent=1)}

Field meanings: population (people), rent_index and price_index (100 = city average), it_jobs and other_jobs (job counts),
traffic and pollution (0 to 1).

Rules:
- Only use the ward names and field names above. If the command names a place that is not one of these wards, map it to the nearest listed ward or leave it out.
- op is "multiply" (relative change, e.g. 1.15 = +15%), "add" (absolute) or "set". Prefer multiply. Keep multiply between {MIN_MULTIPLY} and {MAX_MULTIPLY}.
- Model indirect effects briefly and plausibly (e.g. a heavy tax on new companies means fewer jobs than without it). Do not invent effects on fields the command clearly does not touch.
- Metro lines, buses, roads and flyovers change traffic, not job counts. Only change jobs if the command is about companies, factories, hiring or layoffs.
- If the command is not about the city at all, return an empty changes list.
- "summary" is one short neutral news-style sentence describing what happened, as residents would hear it. State only what the command says, without predicting benefits. Do not mention caste, religion or community.

Reply with ONLY a JSON object:
{{"changes": [{{"ward": str, "field": str, "op": "multiply"|"add"|"set", "value": number}}], "summary": str}}"""


def validate_plan(world: World, raw: Any) -> Plan:
    if isinstance(raw, list):  # tolerate a bare list of changes
        raw = {"changes": raw, "summary": "City changes"}
    try:
        plan = Plan.model_validate(raw)
    except ValidationError as exc:
        raise GodModeError(f"parser output failed validation: {exc.errors()[:3]}") from exc
    by_lower = {name.lower(): name for name in world.wards}
    for c in plan.changes:  # accept "whitefield" for "Whitefield"
        c.ward = by_lower.get(c.ward.strip().lower(), c.ward)
    unknown = sorted({c.ward for c in plan.changes} - set(world.wards))
    if unknown:
        raise GodModeError(f"unknown ward(s): {', '.join(unknown)}. Known: {', '.join(world.wards)}")
    for c in plan.changes:
        if c.op == "multiply" and not MIN_MULTIPLY <= c.value <= MAX_MULTIPLY:
            raise GodModeError(f"multiply {c.value} on {c.ward}.{c.field} is outside {MIN_MULTIPLY}..{MAX_MULTIPLY}")
    return plan


def new_value(world: World, ch: Change) -> float:
    old = getattr(world.wards[ch.ward], ch.field)
    v = old * ch.value if ch.op == "multiply" else old + ch.value if ch.op == "add" else ch.value
    if ch.field in ("traffic", "pollution"):
        return round(clamp(v, 0, 1), 3)
    return round(max(v, 1.0 if ch.field.endswith("_index") else 0.0), 2)


class GodMode:
    def __init__(self, llm: LLMClient):
        self.llm = llm
        self.previews: dict[str, dict[str, Any]] = {}

    async def preview(self, world: World, command: str) -> dict[str, Any]:
        context = {"command": command, "wards": list(world.wards)}
        try:
            raw = await self.llm.complete_json("godmode", system_prompt(world), f"Command: {command}", context)
        except RuntimeError as exc:
            raise GodModeError(f"parser LLM failed: {exc}") from exc
        plan = validate_plan(world, raw)
        if not plan.changes:
            raise GodModeError("the parser found nothing in that command to change in the city")
        rows = [{**ch.model_dump(), "before": getattr(world.wards[ch.ward], ch.field), "after": new_value(world, ch)}
                for ch in plan.changes]
        pid = uuid.uuid4().hex[:12]
        self.previews[pid] = {"command": command, "plan": plan, "tick": world.tick_count}
        return {"preview_id": pid, "command": command, "summary": plan.summary, "changes": rows}

    def apply(self, world: World, preview_id: str) -> dict[str, Any]:
        entry = self.previews.pop(preview_id, None)
        if entry is None:
            raise KeyError(preview_id)
        plan: Plan = entry["plan"]
        applied = []
        for ch in plan.changes:  # recompute against current values, in case ticks ran since the preview
            before = getattr(world.wards[ch.ward], ch.field)
            after = new_value(world, ch)
            setattr(world.wards[ch.ward], ch.field, after)
            if ch.field in ("rent_index", "traffic") and before:
                # A direct edit is structural (a new metro line, rent control): move the
                # baseline too, so the tick rules don't pull it straight back.
                world.baseline[ch.ward][ch.field] *= after / before
            applied.append({**ch.model_dump(), "before": before, "after": after})
        affected = sorted({ch.ward for ch in plan.changes})
        news = f"{plan.summary} ({', '.join(affected)})"
        for c in world.citizens.values():
            if c.ward in affected:
                c.pending_news.append(news)
        event = {"tick": world.tick_count, "command": entry["command"], "summary": plan.summary,
                 "wards": affected, "changes": applied}
        world.events.append(event)
        log.info("God Mode applied: %s", plan.summary)
        return event
