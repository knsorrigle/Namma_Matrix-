"""How each resident sounds: a short style note, a few local words with meanings, one tone sample."""

from __future__ import annotations

import json
import random
from functools import lru_cache
from pathlib import Path

PATH = Path(__file__).resolve().parent.parent / "data" / "voice" / "residents.json"


@lru_cache(maxsize=1)
def load() -> dict[str, dict]:
    return json.loads(PATH.read_text(encoding="utf-8"))["voices"] if PATH.exists() else {}


def voice_line(name: str, day: int) -> str:
    """Only about half the answers are offered a local word: real people don't use one in every line."""
    v = load().get(name)
    if not v:
        return "Voice: plain, everyday Bengaluru English."
    rng = random.Random(f"{name}-{day}")
    word = f' May use once: {rng.choice(v["words"])}.' if rng.random() < 0.55 else " No local words today."
    return f'Voice: {v["style"]}{word} Tone sample (never reuse): "{v["sample"]}"'


def sample(name: str) -> str:
    return load().get(name, {}).get("sample", "")
