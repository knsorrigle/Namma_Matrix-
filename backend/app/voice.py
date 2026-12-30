"""How each resident sounds: their day, a style note, local words, two sample lines."""

from __future__ import annotations

import json
import random
from functools import lru_cache
from pathlib import Path

PATH = Path(__file__).resolve().parent.parent / "data" / "voice" / "residents.json"


@lru_cache(maxsize=1)
def load() -> dict[str, dict]:
    return json.loads(PATH.read_text(encoding="utf-8"))["voices"] if PATH.exists() else {}


def day_line(name: str) -> str:
    """How they travel and earn, so that the reasons they give make sense for them."""
    v = load().get(name)
    return f"Their day: {v['day']}." if v else ""


def voice_line(name: str, day: int) -> str:
    """Two of their own lines work better than a description of them. Two answers in three are also
    offered one local word: real people don't use one in every line."""
    v = load().get(name)
    if not v:
        return "Talks: plain, everyday Bengaluru English."
    rng = random.Random(f"{name}-{day}")
    word = f' Fits today: {rng.choice(v["words"])}.' if rng.random() < 0.67 else ""
    lines = " / ".join(f'"{s}"' for s in v["samples"])
    return f'Talks: {v["style"]}{word} Other days they said: {lines}'


def samples(name: str) -> list[str]:
    return load().get(name, {}).get("samples", [])
