"""How each resident sounds: their day, a style note, two sample lines."""

from __future__ import annotations

import json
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


def voice_line(name: str) -> str:
    """Two of their own lines work better than a description of them. Local words are only in the
    samples: when the prompt offered one per answer, the model stuck it on like a sticker."""
    v = load().get(name)
    if not v:
        return "Talks: plain, everyday Bengaluru English."
    return f'Talks: {v["style"]} Samples: {" / ".join(chr(34) + s + chr(34) for s in v["samples"])}'


def samples(name: str) -> list[str]:
    return load().get(name, {}).get("samples", [])
