"""World state: wards, citizens, the feed, and the deterministic tick rules.

All state is in memory. ``World.to_dict`` / ``World.from_dict`` are the snapshot format.
"""

from __future__ import annotations

import json
import random
from collections import deque
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from .opinions import TOPICS, Opinion, seed_opinions, strongest
from .stats import measure

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

# Fields God Mode may change. avg_mood is derived from citizens, so it is not editable.
EDITABLE_FIELDS = ("population", "rent_index", "it_jobs", "other_jobs", "price_index", "traffic", "pollution")
# Fields citizens are told about when they move by at least CHANGE_THRESHOLD percent.
WATCHED_FIELDS = ("rent_index", "it_jobs", "other_jobs", "price_index", "traffic", "pollution")
CHANGE_THRESHOLD = 1.5  # percent
PEOPLE_PER_CITIZEN = 500  # one simulated citizen moving stands for this many residents
MEMORY_LIMIT = 15


class Ward(BaseModel):
    name: str
    description: str = ""
    population: float
    rent_index: float
    it_jobs: float
    other_jobs: float
    price_index: float
    traffic: float = Field(ge=0, le=1)
    pollution: float = Field(ge=0, le=1)
    avg_mood: float = Field(ge=-1, le=1)

    @property
    def jobs_per_person(self) -> float:
        return (self.it_jobs + self.other_jobs) / max(self.population, 1)

    @property
    def affordability(self) -> float:
        """1.0 means city-average rent and prices; lower is harder to afford."""
        return 10000 / (self.rent_index * self.price_index)


class Citizen(BaseModel):
    id: str
    name: str
    age: int
    gender: str
    job: str
    sector: str
    income_band: str
    ward: str
    language: str
    family: str
    traits: list[str]
    memories: list[str] = Field(default_factory=list)
    opinions: dict[str, Opinion] = Field(default_factory=dict)
    mood: float = 0.0
    current_thought: str = ""
    last_action: str = "stay"
    pending_news: list[str] = Field(default_factory=list)
    last_thought_tick: int = -1  # so quiet days take turns

    def remember(self, text: str) -> None:
        self.memories.append(text)
        del self.memories[:-MEMORY_LIMIT]

    def persona(self) -> dict[str, Any]:
        return self.model_dump(include={"name", "age", "gender", "job", "sector", "income_band", "ward",
                                        "language", "family", "traits"})

    def summary(self) -> dict[str, Any]:
        return {"id": self.id, "name": self.name, "ward": self.ward, "job": self.job,
                "mood": round(self.mood, 3), "thought": self.current_thought, "last_action": self.last_action,
                "opinions": self.views()}

    def views(self) -> dict[str, dict[str, Any]]:
        return {k: {"stance": o.stance, "why": o.why} for k, o in self.opinions.items()}


def clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


class World:
    def __init__(self, wards: dict[str, Ward], citizens: dict[str, Citizen], seed: int = 42):
        self.wards = wards
        self.citizens = citizens
        self.tick_count = 0
        self.feed: deque[dict[str, Any]] = deque(maxlen=200)
        self.events: list[dict[str, Any]] = []
        self.stats: list[dict[str, Any]] = []  # one row per day, see stats.py
        self.rng = random.Random(seed)
        # Baselines: the rules push rent/traffic relative to where a ward started, so a
        # freshly seeded world is roughly in balance and only drifts when something changes.
        self.baseline = {n: {"jobs_per_person": w.jobs_per_person, "rent_index": w.rent_index,
                             "traffic": w.traffic} for n, w in wards.items()}
        # Values citizens last noticed; God Mode edits and drift show up as changes against these.
        self.last_seen = {n: w.model_dump() for n, w in wards.items()}

    # ---------- seeding and snapshots ----------

    @classmethod
    def seed(cls, n_citizens: int = 20, seed: int = 42) -> "World":
        wards_raw = json.loads((DATA_DIR / "wards.json").read_text())["wards"]
        wards = {w["name"]: Ward(**w) for w in wards_raw}
        personas = json.loads((DATA_DIR / "personas.json").read_text())["personas"]
        # Spread the first n personas across wards in turn, so every ward gets citizens.
        by_ward: dict[str, list[dict]] = {name: [p for p in personas if p["ward"] == name] for name in wards}
        chosen: list[dict] = []
        while len(chosen) < min(n_citizens, len(personas)):
            for name in wards:
                if by_ward[name] and len(chosen) < n_citizens:
                    chosen.append(by_ward[name].pop(0))
        citizens: dict[str, Citizen] = {}
        rng = random.Random(seed)
        for i, p in enumerate(chosen, 1):
            c = Citizen(id=f"c{i:02d}", **p)
            w = wards[c.ward]
            c.mood = round(clamp(w.avg_mood + rng.uniform(-0.2, 0.2), -1, 1), 3)
            c.opinions = seed_opinions(c, w.rent_index, seed)
            why = c.opinions[strongest(c.opinions)].why
            c.current_thought = why[0].upper() + why[1:] + "."
            c.remember(f"I live in {c.ward} and work as a {c.job}.")
            citizens[c.id] = c
        world = cls(wards, citizens, seed)
        world.update_moods()
        world.stats.append(measure(world))
        return world

    def to_dict(self) -> dict[str, Any]:
        return {"tick": self.tick_count, "wards": [w.model_dump() for w in self.wards.values()],
                "citizens": [c.model_dump() for c in self.citizens.values()], "feed": list(self.feed),
                "events": self.events, "stats": self.stats, "baseline": self.baseline, "last_seen": self.last_seen}

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> "World":
        wards = {w["name"]: Ward(**w) for w in d["wards"]}
        citizens = {}
        for raw in d["citizens"]:
            # Snapshots from before opinions had stances hold plain strings: start those afresh.
            fresh = set(raw.get("opinions", {})) != set(TOPICS)
            c = Citizen(**{**raw, "opinions": {}} if fresh else raw)
            if fresh:
                c.opinions = seed_opinions(c, wards[c.ward].rent_index)
            citizens[c.id] = c
        world = cls(wards, citizens)
        world.tick_count = d.get("tick", 0)
        world.feed.extend(d.get("feed", []))
        world.events = d.get("events", [])
        world.stats = d.get("stats") or [measure(world)]
        world.baseline = d.get("baseline", world.baseline)
        world.last_seen = d.get("last_seen", world.last_seen)
        return world

    # ---------- rules ----------

    def apply_rules(self) -> None:
        """One step of simple, deterministic city dynamics.

        more jobs per person -> rent and traffic up; rent up -> prices up;
        rent/prices up -> affordability down -> migration pressure -> people move
        to the most affordable ward; traffic -> pollution.
        """
        for name, w in self.wards.items():
            base = self.baseline[name]
            demand = w.jobs_per_person / base["jobs_per_person"]  # 1.0 = as seeded
            target_rent = base["rent_index"] * demand ** 0.6
            new_rent = w.rent_index + 0.4 * (target_rent - w.rent_index)
            rent_change = (new_rent - w.rent_index) / w.rent_index
            w.rent_index = round(new_rent, 2)
            w.price_index = round(w.price_index * (1 + 0.3 * rent_change), 2)
            target_traffic = clamp(base["traffic"] * demand ** 0.5, 0, 1)
            w.traffic = round(clamp(w.traffic + 0.4 * (target_traffic - w.traffic), 0, 1), 3)
            w.pollution = round(clamp(w.pollution + 0.2 * (0.1 + 0.6 * w.traffic - w.pollution), 0, 1), 3)

        # Migration: wards that are harder to afford than the city average lose people
        # to the most affordable ward.
        mean_aff = sum(w.affordability for w in self.wards.values()) / len(self.wards)
        best = max(self.wards.values(), key=lambda w: w.affordability)
        for w in self.wards.values():
            pressure = self.migration_pressure(w, mean_aff)
            if w is not best and pressure > 0:
                movers = round(w.population * 0.01 * pressure)
                w.population -= movers
                best.population += movers

    def migration_pressure(self, w: Ward, mean_aff: float | None = None) -> float:
        if mean_aff is None:
            mean_aff = sum(x.affordability for x in self.wards.values()) / len(self.wards)
        return round(max(0.0, 1 - w.affordability / mean_aff), 4)

    def noticeable_changes(self) -> dict[str, dict[str, float]]:
        """Per ward: watched fields that moved by >= CHANGE_THRESHOLD %, as % change."""
        out: dict[str, dict[str, float]] = {}
        for name, w in self.wards.items():
            prev = self.last_seen.get(name, {})
            moved = {}
            for f in WATCHED_FIELDS:
                old, new = prev.get(f), getattr(w, f)
                if old:
                    pct = (new - old) / old * 100
                    if abs(pct) >= CHANGE_THRESHOLD:
                        moved[f] = round(pct, 1)
            if moved:
                out[name] = moved
        return out

    def mark_seen(self, noticed: dict[str, dict[str, float]]) -> None:
        """Only reset the reference for changes citizens noticed, so slow drift adds up
        until it crosses the threshold instead of being forgotten each tick."""
        for name, fields in noticed.items():
            for f in fields:
                self.last_seen[name][f] = getattr(self.wards[name], f)

    def update_moods(self) -> None:
        """Ward mood = 70% its citizens' average mood + 30% living conditions."""
        for name, w in self.wards.items():
            residents = [c.mood for c in self.citizens.values() if c.ward == name]
            conditions = clamp(0.8 * (w.affordability - 1) - 0.4 * (w.traffic - 0.5) - 0.3 * (w.pollution - 0.5), -1, 1)
            people = sum(residents) / len(residents) if residents else conditions
            w.avg_mood = round(clamp(0.7 * people + 0.3 * conditions, -1, 1), 3)

    def cheapest_ward(self) -> str:
        return max(self.wards.values(), key=lambda w: w.affordability).name

    def ward_view(self, w: Ward) -> dict[str, Any]:
        d = w.model_dump()
        d["affordability"] = round(w.affordability, 3)
        d["migration_pressure"] = self.migration_pressure(w)
        d["citizens"] = sum(1 for c in self.citizens.values() if c.ward == w.name)
        return d

    def add_post(self, citizen: Citizen, text: str) -> None:
        self.feed.appendleft({"tick": self.tick_count, "citizen_id": citizen.id, "name": citizen.name,
                              "ward": citizen.ward, "text": text})

    def state(self) -> dict[str, Any]:
        return {"tick": self.tick_count,
                "wards": [self.ward_view(w) for w in self.wards.values()],
                "citizens": [c.summary() for c in self.citizens.values()]}
