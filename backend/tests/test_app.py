"""Tests for the app/ backend. Run from backend/:  pytest tests_app -q"""

import asyncio
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app import llm as llm_mod
from app.agents import Decision
from app.godmode import GodModeError, validate_plan
from app.llm import MockClient, OpenAICompatClient
from app.opinions import TOPICS, Opinion, apply_shift
from app.sim import Simulation
from app.world import DATA_DIR, World


@pytest.fixture(autouse=True)
def offline(monkeypatch, tmp_path):
    monkeypatch.setenv("LLM_PROVIDER", "mock")
    monkeypatch.setattr("app.sim.SNAPSHOT_DIR", tmp_path)
    monkeypatch.setattr("app.recording.RECORDINGS_DIR", tmp_path / "recordings")


def test_seed_spreads_citizens_across_wards():
    w = World.seed(20)
    assert len(w.citizens) == 20
    assert {c.ward for c in w.citizens.values()} == set(w.wards)


def test_quiet_world_wakes_only_idle_thinkers_in_turn(monkeypatch):
    sim = Simulation(MockClient("a", "b"), World.seed(20))
    first, second = asyncio.run(sim.tick()), asyncio.run(sim.tick())
    ids = [c["id"] for r in (first, second) for c in r["citizens"]]
    assert len(ids) == 6 == len(set(ids))  # three a day, and nobody goes twice before the rest


def test_quiet_world_can_be_silent(monkeypatch):
    monkeypatch.setenv("IDLE_THINKERS", "0")
    sim = Simulation(MockClient("a", "b"), World.seed(20))
    r = asyncio.run(sim.tick())
    assert r["thinkers"] == 0  # nothing changed, nobody calls the model


def test_more_jobs_push_rent_up_and_wake_that_ward():
    world = World.seed(20)
    sim = Simulation(MockClient("a", "b"), world)
    rent = world.wards["Whitefield"].rent_index
    world.wards["Whitefield"].it_jobs *= 1.3
    r = asyncio.run(sim.tick())
    assert world.wards["Whitefield"].rent_index > rent
    assert r["thinkers"] == sum(1 for c in world.citizens.values() if c.ward == "Whitefield")


def test_godmode_rejects_unknown_ward_and_field():
    w = World.seed(5)
    with pytest.raises(GodModeError):
        validate_plan(w, {"changes": [{"ward": "Koramangala", "field": "it_jobs", "op": "multiply", "value": 1.1}], "summary": "x"})
    with pytest.raises(GodModeError):
        validate_plan(w, {"changes": [{"ward": "Whitefield", "field": "happiness", "op": "add", "value": 1}], "summary": "x"})
    with pytest.raises(GodModeError):
        validate_plan(w, {"changes": [{"ward": "Whitefield", "field": "it_jobs", "op": "multiply", "value": 50}], "summary": "x"})


def test_decision_validation_clips_and_rejects():
    d = Decision.model_validate({"thought": "hi", "mood_delta": 5, "action": "Move Ward", "target_ward": "Jayanagar", "post": None})
    assert d.mood_delta == 0.3 and d.action == "move_ward"
    with pytest.raises(Exception):
        Decision.model_validate({"thought": "hi", "mood_delta": 0, "action": "riot"})


def test_api_end_to_end(tmp_path):
    from app.main import app
    with TestClient(app) as client:
        assert len(client.get("/state").json()["wards"]) == 3
        p = client.post("/godmode", json={"command": "Two MNCs open in Whitefield"}).json()
        assert p["changes"] and p["changes"][0]["ward"] == "Whitefield"
        with client.websocket_connect("/ws") as ws:
            assert ws.receive_json()["type"] == "state"
            client.post("/godmode/apply", json={"preview_id": p["preview_id"]})
            assert ws.receive_json()["type"] == "godmode"
            r = client.post("/tick").json()
            thoughts = [ws.receive_json() for _ in range(r["thinkers"])]
            assert {t["type"] for t in thoughts} == {"thought"}
            assert ws.receive_json()["type"] == "tick"
        assert r["thinkers"] > 0
        assert client.post("/godmode/apply", json={"preview_id": p["preview_id"]}).status_code == 404
        assert client.post("/run", json={"ticks": 2}).json()["ticks"] == 2
        cid = r["citizens"][0]["id"]
        assert client.get(f"/citizens/{cid}").json()["memories"]
        assert client.get("/feed").status_code == 200
        assert client.post("/snapshot/save", json={"name": "t"}).status_code == 200
        assert client.post("/snapshot/load", json={"name": "t"}).json()["loaded"] == "t.json"
        assert client.post("/snapshot/load", json={"name": "nope"}).status_code == 404


def test_openai_client_retries_429_and_counts_tokens(monkeypatch):
    monkeypatch.setattr(llm_mod.asyncio, "sleep", _no_sleep)
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content))
        if len(calls) == 1:
            return httpx.Response(429, headers={"retry-after": "1"}, json={"error": "rate limited"})
        return httpx.Response(200, json={
            "choices": [{"message": {"content": '```json\n{"thought": "ok", "mood_delta": 0.1, "action": "stay", "target_ward": null, "post": null}\n```'}}],
            "usage": {"prompt_tokens": 1000, "completion_tokens": 100}})

    client = OpenAICompatClient("groq", "https://example.test/v1", "k", "openai/gpt-oss-20b", "openai/gpt-oss-120b",
                                transport=httpx.MockTransport(handler))
    out = asyncio.run(client.complete_json("agent", "s", "u"))
    assert out["thought"] == "ok" and len(calls) == 2
    assert calls[0]["model"] == "openai/gpt-oss-20b" and calls[0]["reasoning_effort"] == "low"
    assert client.usage.prompt_tokens == 1000
    assert client.usage.cost_usd == pytest.approx((1000 * 0.17 + 100 * 0.36) / 1e6)


def test_opinions_start_from_the_persona():
    w = World.seed(20)
    assert all(set(c.opinions) == set(TOPICS) and all(o.why for o in c.opinions.values()) for c in w.citizens.values())
    def avg(topic, pick):
        xs = [c.opinions[topic].stance for c in w.citizens.values() if pick(c)]
        return sum(xs) / len(xs)
    assert avg("big_companies", lambda c: c.sector == "it") > avg("big_companies", lambda c: c.income_band == "low") + 0.3


def test_opinion_shift_is_filtered_by_confidence():
    sure, unsure = Opinion(stance=0.5, confidence=0.9, why="old"), Opinion(stance=0.5, confidence=0.2, why="old")
    a, b = apply_shift(sure, -0.3, "new", []), apply_shift(unsure, -0.3, "new", [])
    assert b < a < 0 and sure.why == "old"  # still agrees, so keeps a reason for agreeing


def test_bad_opinions_do_not_cost_the_thought():
    d = Decision.model_validate({"thought": "hi", "mood_delta": 0, "action": "stay", "opinions": [
        {"topic": "aliens", "shift": 0.1}, "nonsense", {"topic": "metro", "shift": "0.2", "why": "faster"}]})
    assert [(s.topic, s.shift) for s in d.opinions] == [("metro", 0.2)]
    assert Decision.model_validate({"thought": "hi", "opinions": None}).opinions == []


def test_godmode_changes_minds_through_a_day():
    world = World.seed(20)
    sim = Simulation(MockClient("a", "b"), world)
    p = asyncio.run(sim.godmode.preview(world, "Three big MNCs open offices in Whitefield"))
    sim.godmode.apply(world, p["preview_id"])
    r = asyncio.run(sim.tick())
    assert r["unanswered"] == 0 and any("big_companies" in c["shifts"] for c in r["citizens"])


def test_failed_calls_are_reported_and_news_is_kept():
    class Broken(MockClient):
        async def complete_json(self, *a, **k):
            self.last_error = "LLM call to x failed: HTTP 429"
            raise RuntimeError(self.last_error)
    world = World.seed(20)
    for c in world.citizens.values():
        c.pending_news.append("Metro opens")
    before = {c.id: len(c.memories) for c in world.citizens.values()}
    r = asyncio.run(Simulation(Broken("a", "b"), world).tick())
    assert r["unanswered"] == 20 and "429" in r["llm_error"]
    assert all(c.pending_news and len(c.memories) == before[c.id] for c in world.citizens.values())


def test_old_snapshots_with_text_opinions_still_load():
    d = World.seed(3).to_dict()
    d["citizens"][0]["opinions"] = {"my_area": "Fine.", "cost_of_living": "Tight."}
    assert set(World.from_dict(d).citizens["c01"].opinions) == set(TOPICS)


def test_daily_limit_fails_fast_and_broken_json_is_retried():
    replies = [httpx.Response(400, json={"error": {"code": "json_validate_failed"}}),
               httpx.Response(429, headers={"retry-after": "900"}, json={})]
    client = OpenAICompatClient("groq", "https://example.test/v1", "k", "m", "m",
                                transport=httpx.MockTransport(lambda req: replies.pop(0)))
    with pytest.raises(RuntimeError, match="429"):
        asyncio.run(asyncio.wait_for(client.complete_json("agent", "s", "u"), 5))
    assert not replies


def test_residents_left_out_of_a_reply_are_asked_again():
    class Forgetful(MockClient):
        asked = []
        async def complete_json(self, kind, system, user, context=None):
            out = await super().complete_json(kind, system, user, context)
            self.asked.append(len(context["residents"]))
            out["residents"] = out["residents"][:-1] if len(self.asked) == 1 else out["residents"]
            return out
    llm = Forgetful("a", "b")
    r = asyncio.run(Simulation(llm, World.seed(20)).tick())
    assert llm.asked == [3, 1] and r["unanswered"] == 0  # a quiet day is one call for three people


def test_stats_keep_one_honest_row_per_day_and_survive_a_snapshot():
    world = World.seed(20)
    r = asyncio.run(Simulation(MockClient("a", "b"), world).run(4))
    assert [row["day"] for row in world.stats] == [0, 1, 2, 3, 4]
    last = world.stats[-1]
    assert last["wards"]["Whitefield"]["rent_index"] == world.wards["Whitefield"].rent_index
    assert all(sum(split) == 20 for split in last["split"].values())
    assert last["thinkers"] == r[-1]["thinkers"] == sum(last["actions"].values()) and last["provider"] == "mock"
    assert World.from_dict(json.loads(json.dumps(world.to_dict()))).stats == world.stats


def test_recording_replays_the_run_as_it_happened():
    from app.main import app
    with TestClient(app) as client:
        assert client.get("/recordings").json()["recordings"] == []  # nothing until a day has run
        p = client.post("/godmode", json={"command": "Two MNCs open in Whitefield"}).json()
        client.post("/godmode/apply", json={"preview_id": p["preview_id"]})
        days = [client.post("/tick").json() for _ in range(3)]
        [meta] = client.get("/recordings").json()["recordings"]
        assert meta["days"] == 3 and len(meta["changes"]) == 1 and meta["provider"] == "mock"
        rec = client.get(f"/recordings/{meta['id']}").json()
        assert [m["type"] for m in rec["messages"]] == ["state", "godmode", "tick", "tick", "tick"]
        assert rec["messages"][0]["tick"] == 0 and rec["messages"][0]["citizens"][0]["family"]
        assert [m["stats"] for m in rec["messages"][2:]] == [d["stats"] for d in days]
        assert client.get("/stats").json()["rows"][-1] == days[-1]["stats"]
        assert client.get("/recordings/..%2F..%2Fwards").status_code == 404


_real_sleep = asyncio.sleep


async def _no_sleep(_s):
    await _real_sleep(0)


class Scripted(MockClient):
    """Stands in for a real model: ``say(resident, call_number)`` is what each resident answers."""

    provider = "scripted"

    def __init__(self, say):
        super().__init__("a", "b")
        self.say, self.prompts = say, []

    async def complete_json(self, kind, system, user, context=None):
        if kind == "godmode":
            return await super().complete_json(kind, system, user, context)
        self.prompts.append(user)
        return {"residents": [{"id": x["id"], "mood_delta": 0, "action": "stay", **self.say(x, len(self.prompts))}
                              for x in context["residents"]]}


def run_scenario(command, say, days=1):
    world, llm = World.seed(20), Scripted(say)
    sim = Simulation(llm, world)
    p = asyncio.run(sim.godmode.preview(world, command))
    sim.godmode.apply(world, p["preview_id"])
    return world, llm, asyncio.run(sim.run(days))


def test_off_scenario_answers_are_asked_again_once():
    def say(x, call):
        fixed = "The metro line will save me the Hope Farm crawl." if x["id"] == "c01" else "Still thinking of filter coffee."
        return {"thought": fixed if call > 1 or x["id"] == "c04" else "Rent is eating my whole salary."}
    world, llm, days = run_scenario("Metro line opens in Whitefield", say)
    said = {c["id"]: c["thought"] for c in days[0]["citizens"]}
    assert "metro" in said["c01"]  # second answer was better
    assert said["c04"].startswith("Still")  # still off: we keep the first answer and do not loop
    first_round = -(-len(said) // 4)
    assert len(llm.prompts) == first_round + 1 and "did not mention the news" in llm.prompts[-1]


def test_unrelated_opinions_do_not_move():
    shifts = [{"topic": "metro", "shift": 0.3, "why": "a"}, {"topic": "big_companies", "shift": 0.3, "why": "b"}]
    _, _, days = run_scenario("Three MNCs open in Whitefield", lambda x, n: {"thought": f"More offices, {x['id']}", "opinions": shifts})
    moved = {t for c in days[0]["citizens"] for t in c["shifts"]}
    assert moved == {"big_companies"}


def test_the_cause_stays_in_the_prompt_while_rents_keep_moving():
    _, llm, _ = run_scenario("Three MNCs open in Whitefield", lambda x, n: {"thought": f"These offices and the rent, {n} {x['id']}"}, days=3)
    late = llm.prompts[-1]
    assert "Three MNCs open" in late and "no longer fresh" in late


def test_every_resident_has_their_own_voice():
    from app.voice import load, voice_line
    names = {p["name"] for p in json.loads((DATA_DIR / "personas.json").read_text())["personas"]}
    assert set(load()) == names and all(len(v["samples"]) == 2 and v["day"] for v in load().values())
    assert len({v["style"] for v in load().values()}) == len(names)
    assert voice_line("Somebody new").startswith("Talks:")


@pytest.mark.parametrize("command,field,ward,thought,ok", [
    ("Three MNCs open in Whitefield", "it_jobs", "Whitefield", "New offices, same Varthur road.", True),
    ("Three MNCs open in Whitefield", "it_jobs", "Whitefield", "Landlord will hike again.", False),
    ("Metro line opens in Yelahanka", "traffic", "Yelahanka", "Station near my house, finally I can leave at 8.", True),
    ("Metro line opens in Yelahanka", "traffic", "Yelahanka", "My rent is killing me.", False),
    ("Heavy floods hit Jayanagar", "pollution", "Jayanagar", "Knee-deep outside the gate, and I had an exam.", True),
    ("Heavy floods hit Jayanagar", "pollution", "Jayanagar", "School fees again.", False)])
def test_word_check_knows_other_ways_to_say_it(command, field, ward, thought, ok):
    from app.scenario import Focus
    w = World.seed(20)
    w.events = [{"tick": 0, "command": command, "summary": command, "wards": [ward], "changes": [{"ward": ward, "field": field}]}]
    w.tick_count = 1
    citizen = next(c for c in w.citizens.values() if c.ward == ward)
    assert Focus(w, citizen, {}).on_topic(thought) is ok


def test_made_up_prices_and_american_phrases_get_a_second_try():
    """Kinds of answers seen in the first run on gpt-oss-20b, where the news was only about a metro line."""
    bad = {"c01": "Metro is open, so more gigs for me.", "c04": "The metro is nice but the fare is too expensive."}
    shifts = [{"topic": "metro", "shift": -0.3, "why": "too costly for me"}]
    def say(x, call):
        if call == 1 and x["id"] in bad:
            return {"thought": bad[x["id"]]}
        return {"thought": f"One stop from the metro, and still I am late, {x['id']}", "opinions": shifts}
    _, llm, days = run_scenario("Metro line opens in Whitefield", say)
    said = days[0]["citizens"]
    assert all("still I am late" in c["thought"] for c in said)
    assert "Add no facts" in llm.prompts[-1] and not any(c["shifts"] for c in said)  # an invented reason moves nobody


def test_prices_are_fine_when_the_news_is_about_money():
    say = lambda x, n: {"thought": f"GST again, everything costly for {x['id']}"}
    _, llm, _ = run_scenario("GST rises on everything", say)
    assert not any("Add no facts" in p for p in llm.prompts)


def test_a_new_story_replaces_yesterdays_and_old_lines_are_never_repeated():
    """From a real run: prices, then traffic, then ten companies closing, and the third day repeated the second."""
    stale = "Vegetable price jump, traffic zero, maybe the metro saves me from traffic, so I can get fresh veg quicker, it seems"
    fresh = "Ten offices shut and my breakfast queue went with them, swamy."
    world, answers = World.seed(20), {}
    girish = next(c for c in world.citizens.values() if c.name == "Girish E.")
    llm = Scripted(lambda x, n: {"thought": answers.get(x["id"], f"Resident {x['id']} on day {world.tick_count}: price, road, office.")})
    sim = Simulation(llm, world)

    def day(command, *said):
        sim.godmode.apply(world, asyncio.run(sim.godmode.preview(world, command))["preview_id"])
        queue = list(said)
        llm.say = lambda x, n: {"thought": (queue.pop(0) if len(queue) > 1 else queue[0]) if x["id"] == girish.id
                                else f"{x['id']} {n} {command}"}
        llm.prompts.clear()
        return {c["id"]: c["thought"] for c in asyncio.run(sim.tick())["citizens"]}

    day("Price rise in Whitefield", "Tomato price is making me cry before the onion does.")
    day("Metro makes Whitefield traffic vanish", stale)
    said = day("Ten IT companies in Whitefield shut down", stale, fresh)
    assert said[girish.id] == fresh
    asked = " ".join(llm.prompts)
    assert "Ten IT companies" in asked and "Price rise" not in asked and "traffic vanish" not in asked and stale not in asked

    said = day("Five IT companies in Whitefield shut down", stale, stale)
    assert girish.id not in said and girish.current_thought == fresh  # silent for a day, not stale


@pytest.mark.parametrize("thought,level", [
    ("Ten offices shut and my breakfast queue went with them.", 0),
    ("Half my lunch crowd is gone, swamy, and the idlis are looking at me.", 1),  # loose, but may be shown
    ("Traffic is zero, so vegetables come faster.", 3),
    ("Offices shutting, customers gone, idli waste, I'm worried", 1)])
def test_how_bad_an_answer_is(thought, level):
    from app.agents import problem
    w = World.seed(20)
    news = "Ten IT companies in Whitefield closed"
    w.events = [{"tick": 0, "command": news, "summary": news, "wards": ["Whitefield"], "changes": [{"ward": "Whitefield", "field": "it_jobs"}]}]
    w.tick_count = 1
    girish = next(c for c in w.citizens.values() if c.name == "Girish E.")
    assert problem(w, girish, Decision(thought=thought), {})[0] == level


def test_offline_parser_knows_closing_from_opening():
    from app.llm import mock_godmode
    def jobs(cmd):
        return [c["value"] for c in mock_godmode({"command": cmd, "wards": ["Whitefield"]})["changes"] if c["field"] == "it_jobs"]
    assert jobs("Ten IT companies in Whitefield shut down") == [0.7] and jobs("Two MNCs open in Whitefield") == [1.1]
    _, _, days = run_scenario("Ten IT companies in Whitefield shut down", lambda x, n: {"thought": f"Office shut, {x['id']}"})
    assert days[0]["changes"]["Whitefield"]["it_jobs"] < 0


@pytest.mark.parametrize("name,said,shown", [
    ("Rahul M.", "Less traffic, so I finish my orders sooner, no?", "Less traffic, so I finish my orders sooner."),
    ("Divya S.", "The bus will be smoother, ayyo?", "The bus will be smoother."),
    ("Anusha Q.", "I will stretch my budget till next month, only", "I will stretch my budget till next month."),
    ("Raghavendra K.", "The road was quieter in 1985, no?", "The road was quieter in 1985, no?"),  # his own habit
    ("Rahul M.", "Did they ask us? No.", "Did they ask us? No."),
    ("Rahul M.", "This helps cars only.", "This helps cars only.")])
def test_tags_stuck_on_for_flavour_are_dropped(name, said, shown):
    from app.agents import tidy
    assert tidy(said, name) == shown


def test_one_small_slip_does_not_cost_another_call():
    slip = lambda x, n: {"thought": "Metro is open, gotta try it." if x["id"] == "c01" else f"The metro is near {x['id']} now."}
    _, llm, days = run_scenario("Metro line opens in Whitefield", slip)
    assert len(llm.prompts) == 2 and len(days[0]["citizens"]) == 7  # 7 people in groups of 4, and no second try
