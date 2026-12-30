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
from app.world import World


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
