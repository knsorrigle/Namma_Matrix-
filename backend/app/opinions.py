"""What each citizen thinks about the city, and how that changes.

Everyone holds a stance on five statements, from -1 (strongly disagree) to +1 (strongly
agree), with a confidence and a reason in their own words.

1. Start: from the persona, with no model call. A little per-citizen noise keeps two
   similar people from being clones.
2. Experience: when a citizen thinks, the model proposes shifts. They are filtered through
   the person: evidence against a view counts less the surer they are (confirmation bias),
   and stubborn people move less.
3. Neighbours: a post about something the author changed their mind on pulls the ward
   towards the author, but only people who are not too far apart already (bounded
   confidence, after Deffuant et al. 2000). Also no model call.

Ported from namma/agents/opinions.py and adapted to this backend's personas.
"""

from __future__ import annotations

import random
from typing import TYPE_CHECKING

from pydantic import BaseModel, Field

if TYPE_CHECKING:
    from .world import Citizen, World

TOPICS = {
    "big_companies": "Big tech companies coming in is good for people like me.",
    "government": "The government is running the city well.",
    "metro": "Namma Metro is worth it for people like me.",
    "my_area": "My area is a good place to live.",
    "future_here": "I see my future in Bengaluru.",
}

MAX_SHIFT = 0.3  # the most one day can move a stance, before the filters below
BOUND = 0.8  # people further apart than this don't sway each other
SOCIAL_RATE = 0.12  # how far one post pulls a neighbour, before their own openness

TRAIT_OPENNESS = {"stubborn": 0.5, "sceptical": 0.8, "sociable": 1.2, "talkative": 1.1, "curious": 1.25, "anxious": 1.1}
TRAIT_CONFIDENCE = {"stubborn": 0.25, "outspoken": 0.1, "sceptical": 0.1, "curious": -0.1, "anxious": -0.1, "quiet": -0.05}
DRIVERS = ("auto driver", "cab driver")


class Opinion(BaseModel):
    stance: float = Field(ge=-1, le=1)
    confidence: float = Field(default=0.5, ge=0, le=1)
    why: str = ""


def _clamp(x: float, lo: float = -1.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def openness(traits: list[str]) -> float:
    o = 1.0
    for t in traits:
        o *= TRAIT_OPENNESS.get(t, 1.0)
    return o


def stance_word(stance: float) -> str:
    if stance >= 0.6:
        return "strongly agree"
    if stance >= 0.2:
        return "agree"
    if stance > -0.2:
        return "unsure"
    if stance > -0.6:
        return "disagree"
    return "strongly disagree"


def _leanings(c: "Citizen", rent_index: float) -> dict[str, list[tuple[float, str]]]:
    """What in this person's life pushes each topic, with the reason they would give."""
    low, it, t = c.income_band == "low", c.sector == "it", set(c.traits)
    driver = c.job in DRIVERS
    return {
        "big_companies": [
            (0.5 if it else 0, "I work in IT, so new companies mean more jobs and better hikes for me"),
            (0.2 if c.sector in ("services", "retail") and not low else 0, "more offices nearby means more customers"),
            (0.25 if driver else 0, "office crowds are my best customers"),
            (-0.35 if low and not driver else 0, "every new tech park pushes rents up for people like me"),
            (0.2 if t & {"career growth", "ambitious"} else 0, "big companies are where careers grow"),
            (-0.3 if t & {"clean environment", "nostalgic"} else 0, "tech parks mean more concrete, traffic and fewer trees"),
            (-0.25 if "tradition" in t else 0, "the old Bengaluru is disappearing under glass buildings"),
        ],
        "government": [
            (-0.15, "roads, water and garbage never seem to get fixed"),
            (-0.35 if "sceptical" in t else 0, "I don't trust what the government promises"),
            (0.4 if t & {"optimistic", "hopeful"} else 0, "slowly, things are getting built"),
            (0.3 if t & {"stability", "tradition"} else 0, "at least the city keeps running day to day"),
            (-0.15 if low else 0, "nobody in power thinks about workers like me"),
        ],
        "metro": [
            (-0.35 if driver else 0, "every new metro station means fewer rides for me"),
            (0.35 if it else 0, "the metro saves me from sitting in office traffic"),
            (-0.25 if c.ward == "Yelahanka" else 0, "the metro still isn't close to my home"),
            (-0.2 if low and not driver else 0, "I manage with the bus, the metro never felt made for me"),
            (0.2 if "clean environment" in t else 0, "more metro means fewer vehicles and cleaner air"),
            (0.2 if c.age < 30 else 0.1, "it is the one thing in this city that runs on time"),
        ],
        "my_area": [
            (0.2, "my area has everything I need nearby"),
            (-0.5 if low and rent_index > 110 else 0, "rent here eats most of what I earn"),
            (0.25 if t & {"community", "sociable", "talkative"} else 0, "I know my neighbours and the shopkeepers here"),
            (0.25 if c.age >= 55 else 0, "I've lived here for decades, this is home"),
            (0.2 if rent_index < 95 else 0, "I can still afford a decent place here"),
        ],
        "future_here": [
            (0.15, "this city has more opportunities than anywhere else I know"),
            (0.3 if t & {"career growth", "ambitious", "enterprising"} else 0, "my work can only grow in a city like this"),
            (-0.35 if t & {"anxious", "tired"} else 0, "I worry about how long I can keep up with this city"),
            (-0.3 if low else 0, "it gets harder every year to make ends meet here"),
            (0.2 if "children's education" in t else 0, "my children will get a better education here"),
            (0.25 if c.age >= 55 else 0, "my whole life is here now"),
        ],
    }


def seed_opinions(c: "Citizen", rent_index: float, seed: int = 42) -> dict[str, Opinion]:
    rng = random.Random(f"{seed}-{c.id}-{c.name}")
    confidence = 0.5 + sum(TRAIT_CONFIDENCE.get(t, 0.0) for t in c.traits)
    out = {}
    for topic, factors in _leanings(c, rent_index).items():
        stance = _clamp(sum(w for w, _ in factors) + rng.uniform(-0.12, 0.12))
        weight, why = max(factors, key=lambda f: f[0] * stance)
        if weight * stance <= 0 or abs(stance) < 0.05:
            why = "I haven't really made up my mind about this"
        out[topic] = Opinion(stance=round(stance, 3), why=why,
                             confidence=round(_clamp(confidence + abs(stance) * 0.2, 0.2, 0.95), 3))
    return out


def strongest(opinions: dict[str, Opinion]) -> str:
    return max(opinions, key=lambda k: abs(opinions[k].stance))


def apply_shift(op: Opinion, shift: float, why: str, traits: list[str]) -> float:
    """Move one opinion by a proposed shift, filtered by the person. Returns the applied change."""
    shift = _clamp(shift, -MAX_SHIFT, MAX_SHIFT) * openness(traits)
    agrees = shift * op.stance >= 0
    # Views firm up more slowly the stronger they are; contrary evidence is discounted by confidence.
    shift *= (1 - abs(op.stance)) if agrees else (1 - op.confidence)
    before = op.stance
    op.stance = round(_clamp(before + shift), 3)
    applied = round(op.stance - before, 3)
    if agrees:
        op.confidence = round(min(0.95, op.confidence + abs(applied) * 0.3), 3)
    else:
        op.confidence = round(max(0.2, op.confidence - abs(applied) * 0.5), 3)
    # Keep the old reason if the new one argues against where they still stand.
    if why and applied and applied * op.stance >= 0:
        op.why = why.strip()[:160]
    return applied


def social_pull(mine: Opinion, theirs: float, traits: list[str]) -> float:
    gap = theirs - mine.stance
    if abs(gap) > BOUND:
        return 0.0
    before = mine.stance
    mine.stance = round(_clamp(before + SOCIAL_RATE * openness(traits) * (1 - mine.confidence) * gap), 3)
    return round(mine.stance - before, 3)


def spread(world: "World", results: list[dict]) -> None:
    """Posts by people whose mind just changed pull on their neighbours' view of the same thing."""
    said = []
    for r in results:
        if r["post"] and r["shifts"]:
            topic = max(r["shifts"], key=lambda k: abs(r["shifts"][k]["by"]))
            said.append((r["id"], r["ward"], topic, world.citizens[r["id"]].opinions[topic].stance))
    for author, ward, topic, stance in said:
        for c in world.citizens.values():
            if c.ward == ward and c.id != author:
                social_pull(c.opinions[topic], stance, c.traits)


def prompt_lines(opinions: dict[str, Opinion]) -> list[str]:
    return [f"{k}: {stance_word(o.stance)} ({o.stance:+.1f}), because {o.why}" for k, o in opinions.items()]


def mock_shifts(persona: dict, changes: dict[str, float], news: str) -> list[dict]:
    """What the offline mock proposes. A real model writes its own."""
    low, it = persona.get("income_band") == "low", persona.get("sector") == "it"
    s: list[dict] = []
    rent, jobs = changes.get("rent_index", 0), changes.get("it_jobs", 0)
    if rent > 1.5:
        s.append({"topic": "my_area", "shift": -0.25 if low else -0.1, "why": "rents here keep climbing faster than my pay"})
        if low:
            s.append({"topic": "future_here", "shift": -0.15, "why": "I'm not sure how long I can afford this city"})
    elif rent < -1.5:
        s.append({"topic": "my_area", "shift": 0.12, "why": "rent has finally eased a little around here"})
    if jobs > 2:
        s.append({"topic": "big_companies", "shift": 0.2 if it else -0.1 if low else 0.05,
                  "why": "new companies hiring nearby means better offers for me" if it else
                         "the new offices are not hiring people like me" if low else "new offices bring more customers"})
    elif jobs < -2:
        s.append({"topic": "big_companies", "shift": -0.2, "why": "these companies drop people the moment profits dip"})
    if "metro" in news:
        s.append({"topic": "metro", "shift": 0.15, "why": "if the metro really comes closer, my days get easier"})
    if "tax" in news:
        s.append({"topic": "government", "shift": -0.1 if it else 0.1,
                  "why": "taxing companies only drives jobs away" if it else "the big companies should pay their share"})
    return s[:2]
