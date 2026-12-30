"""Records every run as it happens, so it can be played back later without calling a model.

A recording is the messages the dashboard received, in order: the starting state, then each
God Mode change and each day. It is saved after every day, so a crash loses nothing.
"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .world import DATA_DIR

if TYPE_CHECKING:
    from .llm import LLMClient
    from .world import World

log = logging.getLogger("namma.recording")
RECORDINGS_DIR = DATA_DIR / "recordings"


class Recorder:
    def __init__(self, llm: "LLMClient", world: "World"):
        now = datetime.now().astimezone()
        self.id = now.strftime("%Y%m%d-%H%M%S-%f")
        self.meta = {"id": self.id, "started": now.isoformat(timespec="seconds"), "provider": llm.provider,
                     "model": llm.agent_model, "from_day": world.tick_count, "days": 0, "answers": 0, "unanswered": 0,
                     "changes": []}
        citizens = [{**c.persona(), **c.summary()} for c in world.citizens.values()]
        # Copied through JSON because the world keeps changing underneath.
        self.messages: list[dict[str, Any]] = [json.loads(json.dumps({
            "type": "state", **world.state(), "citizens": citizens, "events": world.events, "stats": world.stats,
            "feed": list(world.feed)}))]

    def add(self, message: dict[str, Any]) -> None:
        self.messages.append(json.loads(json.dumps(message)))
        if message["type"] == "godmode":
            self.meta["changes"].append(message["summary"])
            return
        self.meta["days"] += 1
        self.meta["answers"] += message["thinkers"] - message["unanswered"]
        self.meta["unanswered"] += message["unanswered"]
        try:
            RECORDINGS_DIR.mkdir(parents=True, exist_ok=True)
            path = RECORDINGS_DIR / f"{self.id}.json"
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps({"meta": self.meta, "messages": self.messages}))
            tmp.replace(path)  # never leaves a half-written recording behind
        except OSError as exc:  # a full disk must not stop the city
            log.warning("could not save the recording: %s", exc)


def list_recordings() -> list[dict[str, Any]]:
    out = []
    for path in sorted(RECORDINGS_DIR.glob("*.json"), reverse=True):
        try:
            out.append(json.loads(path.read_text())["meta"])
        except (OSError, ValueError, KeyError):
            log.warning("skipping unreadable recording %s", path.name)
    return out


def read_recording(rid: str) -> dict[str, Any]:
    if not re.fullmatch(r"[\w-]+", rid):
        raise FileNotFoundError(rid)
    return json.loads(Path(RECORDINGS_DIR / f"{rid}.json").read_text())
