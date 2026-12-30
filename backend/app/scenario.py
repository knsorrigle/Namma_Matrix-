"""What is going on in the city, who it touches, and whether an answer is really about it.

The scenario is built from facts: recent God Mode changes and the measured changes in each
ward. It stays in front of the citizens for FOLLOW_DAYS, because rents and traffic keep
moving for days after a change and people should know why.

``on_topic`` is a plain word check, not a judgement by a model. It catches answers that never
mention what happened; it cannot tell whether an opinion is sensible.
"""

from __future__ import annotations

import difflib
import re
from typing import TYPE_CHECKING, Iterable

if TYPE_CHECKING:
    from .world import Citizen, World

FOLLOW_DAYS = 4
ANGLES = ("their work or earnings", "home and family", "the street and getting around",
          "someone they met today", "what they now do differently")
MAX_NEWS = 3

LABELS = {"rent_index": "rent", "it_jobs": "IT jobs", "other_jobs": "non-IT jobs", "price_index": "prices",
          "traffic": "traffic", "pollution": "pollution", "population": "population"}

# Beginnings of words that show a sentence is about this part of life.
_JOBS = ("job", "hir", "compan", "office", "mnc", "tech park", "techie", "it park", "campus", "layoff", "laid off", "firm",
         "recruit", "opening", "salar", "resume", "interview", "startup", "kelsa", "employ", "vacanc", "appraisal", "offer")
FIELD_WORDS: dict[str, tuple[str, ...]] = {
    "rent_index": ("rent", "landlord", "house owner", "deposit", "lease", "broker", "flat", "tenant", "pg", "bhk"),
    "it_jobs": _JOBS,
    "other_jobs": (*_JOBS, "factor", "shift", "overtime", "contract", "wage", "site"),
    "price_index": ("price", "cost", "expens", "bill", "gst", "tax", "rate", "grocer", "jaasti", "vegetable", "petrol", "budget"),
    "traffic": ("traffic", "road", "commut", "jam", "signal", "bus", "metro", "ride", "trip", "drive", "travel", "junction", "km"),
    "pollution": ("pollut", "air", "dust", "smoke", "smog", "lake", "garbage", "cough", "mask", "clean", "flood", "drain", "breath"),
    "population": ("people", "crowd", "moving in", "moving out", "newcomer", "neighbour", "population"),
}
# Other ways people talk about the same news without using its headline word.
NEWS_WORDS = {"metro": ("station", "train", "line", "platform"), "flood": ("water", "knee", "rain", "drain", "wading"),
              "water": ("tanker", "tap", "borewell", "bucket"), "power": ("current", "inverter", "light", "generator"),
              "tax": ("tax", "gst"), "petrol": ("fuel", "tank", "mileage"), "strike": ("bandh", "protest", "shut")}
# Which of the five opinions a change can honestly move.
FIELD_TOPICS = {"rent_index": ("my_area", "future_here"), "it_jobs": ("big_companies", "future_here"),
                "other_jobs": ("future_here", "big_companies"), "price_index": ("future_here", "government"),
                "traffic": ("my_area", "government"), "pollution": ("my_area", "government"), "population": ("my_area",)}
WORD_TOPICS = {"metro": ("metro",), "train": ("metro",), "compan": ("big_companies",), "mnc": ("big_companies",),
               "tech park": ("big_companies",), "startup": ("big_companies",),
               "tax": ("government",), "gst": ("government",), "govt": ("government",), "government": ("government",),
               "ban": ("government", "future_here"), "scheme": ("government",), "subsid": ("government",),
               "free": ("government",), "rent control": ("government", "my_area"), "flood": ("government", "my_area")}
_STOP = set("""about above after again against also area areas around because been before begin being between bengaluru bangalore
both cause causes city could does down during each every from gets give goes government have heavily heavy high higher huge impact
increase increased increases into introduce introduced just large launch launches leading less like local lower major make makes many
more most much near nearby needs news offline open opened opening opens other over parser people plan reduce reduced reduces residents
rise rises rising said shows sees sharp some start starts still such than that their them there these they this those three through two
under until very want ward wards were what when where which while will with would year years your four five announce announced announces
new big the and for but are has its due per all one out set may""".split())


def _has(text: str, stems: Iterable[str]) -> bool:
    return any(re.search(rf"\b{re.escape(s)}", text) for s in stems)


def recent_events(world: "World") -> list[dict]:
    return [e for e in world.events if 0 <= world.tick_count - e["tick"] <= FOLLOW_DAYS][-MAX_NEWS:]


def news_words(event: dict, ward_names: Iterable[str]) -> set[str]:
    """The nouns and verbs that make this news this news: "metro", "gst", "mncs"."""
    text = f"{event.get('command', '')} {event.get('summary', '')}".lower()
    names = {w.lower() for w in ward_names}
    words = {w for w in re.findall(r"[a-z]{3,}", text) if w not in _STOP and w not in names}
    return {w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w for w in words}


def fields_of(event: dict, ward: str) -> list[str]:
    here = [c["field"] for c in event["changes"] if c["ward"] == ward]
    return list(dict.fromkeys(here or [c["field"] for c in event["changes"]]))


# Money talk that needs a price in the news. In the first real run three people complained about
# metro fares that nobody had announced.
_MONEY = re.compile(r"\b(pric(e|es|ey|y|ing)|fares?|expensive|costly|cheap(er|est)?|ticket)\b|₹|\brs\.? ?\d", re.I)
_MONEY_NEWS = ("pric", "fare", "tax", "gst", "cost", "fee", "free", "subsid", "cheap", "expens", "inflation", "petrol", "fuel", "toll", "rent")
# American phrases the model falls back on; nobody in the city talks like this.
_NOT_LOCAL = re.compile(r"\b(gigs?|gotta|my kid|snag(ged)?|paychecks?|no win|win-win|bucks|gonna|wanna|y'all|the kid|game.changer|bigger raise)\b", re.I)


class Focus:
    """What one resident is asked to react to."""

    def __init__(self, world: "World", c: "Citizen", changes: dict[str, float]):
        events = recent_events(world)
        mine = [e for e in events if c.ward in e["wards"]]
        # Only today's news, or else the latest. With every recent story in the prompt, answers became
        # a pile of headlines: "Vegetable price jump, traffic zero, maybe the metro...".
        fresh = [e for e in mine if world.tick_count - e["tick"] <= 1 or any(e["summary"] in n for n in c.pending_news)]
        self.events = fresh or mine[-1:] or ([] if changes else events[-1:])
        self.elsewhere = bool(self.events) and not mine
        self.fresh = bool(fresh)
        # A different side of the same news each day, so nobody needs yesterday's line quoted to avoid it.
        self.angle = ANGLES[(world.tick_count + int(c.id[1:])) % len(ANGLES)]
        # On the day itself show only what the news changed directly. Its knock-on effects on rent
        # and traffic come up on the following days; listed at once they drew answers about rent only.
        direct = {f for e in fresh for f in fields_of(e, c.ward)}
        shown = {f: p for f, p in changes.items() if f in direct or not fresh}
        self.changes = dict(sorted(shown.items(), key=lambda kv: -abs(kv[1]))[:3])
        self.texts = [n for n in c.pending_news if not any(e["summary"] in n for e in self.events)]
        ago = {id(e): world.tick_count - e["tick"] for e in self.events}
        self.lines = [f'"{e["summary"]}" ({", ".join(e["wards"])}, '
                      f'{"today" if ago[id(e)] <= 1 else f"{ago[id(e)] - 1} days ago"})' for e in self.events]
        self.lines += [f'"{t}"' for t in self.texts]
        # On the day itself an answer must touch the news. Later, its knock-on effects count too.
        source = fresh or self.events
        self.words = {w for e in source for w in news_words(e, world.wards)}
        self.words |= {w for t in self.texts for w in news_words({"summary": t}, world.wards)}
        self.words |= {alt for w in list(self.words) for stem, alts in NEWS_WORDS.items() if w.startswith(stem) for alt in alts}
        fields = [f for e in source for f in fields_of(e, c.ward)]
        if not fresh:
            fields += list(self.changes)
        self.words |= {w for f in fields for w in FIELD_WORDS.get(f, ())}

        text = " ".join([*(f'{e["command"]} {e["summary"]}' for e in self.events), *self.texts]).lower()
        self.money = _has(text, _MONEY_NEWS) or bool({"rent_index", "price_index"} & {*self.changes, *fields})
        topics = [t for e in self.events for f in fields_of(e, c.ward) for t in FIELD_TOPICS.get(f, ())]
        topics += [t for f in self.changes for t in FIELD_TOPICS.get(f, ()) if t != "government" or not self.lines]
        named = [t for stem, ts in WORD_TOPICS.items() if _has(text, [stem]) for t in ts]
        self.topics = list(dict.fromkeys(named + topics))[:2]

    @property
    def quiet(self) -> bool:
        return not (self.lines or self.changes)

    def describe(self, ward: str) -> str:
        if self.quiet:
            return "Nothing new in the city. One small ordinary moment from their own day. \"opinions\" must be []."
        parts = []
        if self.lines:
            where = f" It is not in {ward}, so they hear about it from outside." if self.elsewhere else ""
            parts.append(f"{' AND '.join(self.lines)}.{where}")
        if self.changes:
            moved = ", ".join(f"{LABELS[f]} {'UP' if p > 0 else 'DOWN'} {abs(p):.1f}%" for f, p in self.changes.items())
            parts.append(f"Measured in {ward} since last time: {moved}{' (follows from that news)' if self.lines and not self.fresh else ''}.")
        if self.lines and not self.fresh:
            parts.append(f"It is no longer fresh: say what living with it is like now, looking at {self.angle}.")
        return " ".join(parts)

    def on_topic(self, thought: str, post: str | None = None) -> bool:
        if self.quiet or not self.words:
            return True
        return _has(thought.lower(), self.words) or bool(post and _has(post.lower(), self.words))

    def about_something_else(self, thought: str) -> bool:
        """Clearly on another city story, not just a loose mention: "lunch crowd is gone" may well be about
        today's closures, "traffic is zero" is not."""
        others = {w for f, ws in FIELD_WORDS.items() if f != "population" for w in ws} - self.words
        return not self.on_topic(thought) and _has(thought.lower(), others)

    def invents(self, text: str) -> bool:
        """Talks about a price or fare although nothing in the news is about money."""
        return not self.quiet and not self.money and bool(_MONEY.search(text or ""))


def not_local(text: str) -> bool:
    return bool(_NOT_LOCAL.search(text or ""))


def clipped(text: str) -> bool:
    """A string of headline fragments instead of a sentence."""
    return (text or "").count(",") >= 3 and not re.search(r"[.?!]", text)


def too_similar(a: str, b: str) -> bool:
    a, b = (a or "").lower(), (b or "").lower()
    if not a or not b:
        return False
    first_a, first_b = re.findall(r"\w+", a)[:4], re.findall(r"\w+", b)[:4]
    same_start = len(first_a) == 4 and first_a[:3] == first_b[:3]
    return same_start or difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() > 0.75
