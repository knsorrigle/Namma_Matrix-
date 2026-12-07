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
from app.sim import Simulation
from app.world import World


@pytest.fixture(autouse=True)
def offline(monkeypatch, tmp_path):
    monkeypatch.setenv("LLM_PROVIDER", "mock")
    monkeypatch.setattr("app.sim.SNAPSHOT_DIR", tmp_path)


def test_seed_spreads_citizens_across_wards():
    w = World.seed(20)
    assert len(w.citizens) == 20
    assert {c.ward for c in w.citizens.values()} == set(w.wards)


def test_quiet_world_wakes_nobody():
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


_real_sleep = asyncio.sleep


async def _no_sleep(_s):
    await _real_sleep(0)
