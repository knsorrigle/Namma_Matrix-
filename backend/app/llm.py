"""One LLM interface for the whole backend.

Pick the provider with LLM_PROVIDER in .env:
  groq   - Groq's OpenAI-compatible API (needs GROQ_API_KEY)
  ollama - a local Ollama server (OLLAMA_URL, default http://localhost:11434)
  mock   - no model at all: rule-based answers, so the demo and tests run offline

If LLM_PROVIDER is unset we use groq when GROQ_API_KEY is set, otherwise mock.
Every client has the same method, ``complete_json``, and records token usage.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import random
import re
from dataclasses import dataclass, field
from typing import Any

import httpx

from .opinions import mock_shifts

log = logging.getLogger("namma.llm")

MAX_WAIT = 60  # seconds; a longer retry-after means a daily limit, so fail and say so

# USD per 1M tokens (input, output). Groq prices from console.groq.com/docs/models, Dec 2026.
PRICES: dict[str, tuple[float, float]] = {
    "openai/gpt-oss-20b": (0.17, 0.36),
    "openai/gpt-oss-120b": (0.33, 0.71),
}

DEFAULT_MODELS = {
    # 120b for citizens too: compared on 2026-12-30, its answers made more sense and cost about the same.
    # Both jobs then share one daily quota on Groq.
    "groq": ("openai/gpt-oss-120b", "openai/gpt-oss-120b"),
    "ollama": ("llama3.1:8b", "llama3.1:8b"),
    "mock": ("mock-agent", "mock-parser"),
}


@dataclass
class Usage:
    calls: int = 0
    failures: int = 0
    prompt_tokens: int = 0
    completion_tokens: int = 0
    cost_usd: float = 0.0
    by_model: dict[str, list[int]] = field(default_factory=dict)

    def add(self, model: str, prompt: int, completion: int) -> None:
        self.calls += 1
        self.prompt_tokens += prompt
        self.completion_tokens += completion
        pin, pout = PRICES.get(model, (0.0, 0.0))
        self.cost_usd += (prompt * pin + completion * pout) / 1_000_000
        row = self.by_model.setdefault(model, [0, 0])
        row[0] += prompt
        row[1] += completion

    def snapshot(self) -> dict[str, Any]:
        return {"calls": self.calls, "failures": self.failures, "prompt_tokens": self.prompt_tokens,
                "completion_tokens": self.completion_tokens, "cost_usd": round(self.cost_usd, 6)}

    def since(self, before: dict[str, Any]) -> dict[str, Any]:
        now = self.snapshot()
        return {k: round(now[k] - before[k], 6) if k == "cost_usd" else now[k] - before[k] for k in now}


def extract_json(text: str) -> Any:
    """Pull the first JSON object out of a model reply (tolerates ```json fences and chatter)."""
    text = (text or "").strip()
    fenced = re.search(r"```(?:json)?\s*(.*?)```", text, re.S)
    if fenced:
        text = fenced.group(1).strip()
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        start, end = text.find("{"), text.rfind("}")
        if start == -1 or end <= start:
            raise ValueError("no JSON object in model output")
        return json.loads(text[start : end + 1])


class LLMClient:
    """Base class. ``kind`` is 'agent' or 'godmode'; ``context`` is only read by the mock."""

    provider = "base"

    def __init__(self, agent_model: str, godmode_model: str, concurrency: int = 4):
        self.agent_model = agent_model
        self.godmode_model = godmode_model
        self.usage = Usage()
        self.last_error: str | None = None
        self.sem = asyncio.Semaphore(max(1, concurrency))

    def model_for(self, kind: str) -> str:
        return self.godmode_model if kind == "godmode" else self.agent_model

    async def complete_json(self, kind: str, system: str, user: str, context: dict | None = None) -> Any:
        raise NotImplementedError

    async def aclose(self) -> None:
        pass


class OpenAICompatClient(LLMClient):
    """Groq or Ollama, both via /v1/chat/completions. Retries 429/5xx with backoff."""

    def __init__(self, provider: str, base_url: str, api_key: str, agent_model: str, godmode_model: str,
                 concurrency: int = 4, max_retries: int = 8, transport: httpx.AsyncBaseTransport | None = None):
        super().__init__(agent_model, godmode_model, concurrency)
        self.provider = provider
        self.max_retries = max_retries
        self.client = httpx.AsyncClient(base_url=base_url.rstrip("/"), timeout=30 if provider == "groq" else 180, transport=transport,
                                        headers={"Authorization": f"Bearer {api_key}"})

    async def complete_json(self, kind, system, user, context=None):
        model = self.model_for(kind)
        body: dict[str, Any] = {
            "model": model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "temperature": 0.2 if kind == "godmode" else 0.8,
            "response_format": {"type": "json_object"},
        }
        if self.provider == "groq" and "gpt-oss" in model:
            body["reasoning_effort"] = "low"  # keeps hidden reasoning tokens (and cost) down
            if kind != "godmode":
                body["temperature"] = 1.0  # OpenAI's recommended setting for gpt-oss; lower made people sound alike
        delay = 1.0
        last: Exception | None = None
        for attempt in range(self.max_retries + 1):
            try:
                async with self.sem:
                    resp = await self.client.post("/chat/completions", json=body)
                if resp.status_code == 429 or resp.status_code >= 500:
                    wait = float(resp.headers.get("retry-after") or delay)
                    log.warning("LLM %s on %s, retry %d in %.1fs", resp.status_code, model, attempt + 1, wait)
                    last = RuntimeError(f"HTTP {resp.status_code}")
                    if wait > MAX_WAIT:
                        break
                    await asyncio.sleep(wait + random.random() * 0.3)
                    delay = min(delay * 2, 30)
                    continue
                resp.raise_for_status()
                data = resp.json()
                u = data.get("usage") or {}
                self.usage.add(model, u.get("prompt_tokens", 0), u.get("completion_tokens", 0))
                return extract_json(data["choices"][0]["message"].get("content") or "")
            except (httpx.TransportError, ValueError, KeyError) as exc:
                last = exc
                log.warning("LLM %s on %s, retry %d in %.1fs", type(exc).__name__, model, attempt + 1, delay)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30)
            except httpx.HTTPStatusError as exc:  # 4xx other than 429
                last = RuntimeError(f"{exc.response.status_code}: {exc.response.text[:300]}")
                # Groq answers 400 when the model's own JSON came out broken; a new try usually works.
                if "json_validate_failed" in exc.response.text and attempt < 2:
                    continue
                break
        self.usage.failures += 1
        self.last_error = f"LLM call to {model} failed: {last}"
        raise RuntimeError(self.last_error)

    async def aclose(self):
        await self.client.aclose()


class MockClient(LLMClient):
    """Offline stand-in. Reads ``context`` (structured facts) and answers with simple rules."""

    provider = "mock"

    async def complete_json(self, kind, system, user, context=None):
        context = context or {}
        await asyncio.sleep(0)
        out = mock_godmode(context) if kind == "godmode" else {
            "residents": [{"id": x["id"], **mock_agent(x)} for x in context.get("residents", [])]}
        # Rough token estimate (4 chars per token) so usage logging still shows something.
        self.usage.add(self.model_for(kind), len(system + user) // 4, len(json.dumps(out)) // 4)
        return out


def mock_agent(ctx: dict[str, Any]) -> dict[str, Any]:
    p = ctx.get("persona", {})
    changes: dict[str, float] = ctx.get("changes", {})  # field -> % change this tick
    news: list[str] = ctx.get("news", [])
    ward = p.get("ward", "my area")
    low = p.get("income_band") == "low"
    it = p.get("sector") == "it"
    rent = changes.get("rent_index", 0)
    jobs = changes.get("it_jobs", 0) + changes.get("other_jobs", 0)
    traffic = changes.get("traffic", 0)
    news_text = " ".join(news).lower()
    views = ctx.get("opinions", {})
    topic = random.choice(list(views)) if views else None
    out = {"thought": f"Another ordinary day in {ward}.", "mood_delta": 0.0, "action": "stay", "target_ward": None, "post": None,
           "opinions": mock_shifts(p, changes, news_text)}
    if topic:
        out["thought"] = f"I keep thinking, {views[topic]['why']}."
    if jobs < -2 and abs(jobs) > abs(rent):  # the closures are the story, not the rent they bring down
        out.update(thought="People are talking about job cuts. I hope my workplace is safe.", mood_delta=-0.2)
    elif rent > 1.5:
        if low:
            out.update(thought=f"Rent in {ward} keeps rising. On my income I may have to move somewhere cheaper.",
                       mood_delta=-0.2, action="move_ward" if ctx.get("mood", 0) < -0.3 else "complain",
                       target_ward=ctx.get("cheapest_ward"),
                       post=f"Rent in {ward} went up again. How do working people manage here?")
        else:
            out.update(thought=f"Rents in {ward} are up. I can manage, but it's adding up.", mood_delta=-0.05)
    elif rent < -1.5:
        out.update(thought=f"Rents in {ward} eased a bit. Maybe I can save something this month.", mood_delta=0.1)
    elif jobs > 2 or (jobs >= 0 and ("compan" in news_text or "mnc" in news_text)):
        if it:
            out.update(thought="New companies hiring nearby. Good time to look for a better offer.",
                       mood_delta=0.2, action="change_job" if p.get("income_band") != "high" else "celebrate",
                       post="New offices opening near me. Time to update the resume!")
        else:
            out.update(thought="More offices coming. More customers maybe, but surely more traffic and higher rent.",
                       mood_delta=0.0, action="post", post=f"New offices in {ward}. Hope the roads can take it.")
    if "tax" in news_text:
        out["thought"] += " And a new tax; somehow it always reaches ordinary people."
        out["mood_delta"] = round(out["mood_delta"] - 0.05, 3)
    if "metro" in news_text or traffic < -3:
        out.update(thought=out["thought"] + " If the commute gets easier, that's real time back.",
                   mood_delta=round(out["mood_delta"] + 0.1, 3))
    elif traffic > 3:
        out["thought"] += " The traffic is getting worse."
        out["mood_delta"] = round(out["mood_delta"] - 0.05, 3)
    if out["action"] == "move_ward" and not out["target_ward"]:
        out["action"] = "complain"
    return out


_FIELD_WORDS = [
    (r"\b(mnc|compan|tech park|it park|startup|office)", "it_jobs", "multiply", 1.15),
    (r"\b(factor|industr|manufactur)", "other_jobs", "multiply", 1.1),
    (r"\b(layoff|lay off|shut|clos)", "it_jobs", "multiply", 0.9),
    (r"\b(metro|flyover|bus)", "traffic", "multiply", 0.85),
    (r"\b(rent control|rent cap)", "rent_index", "multiply", 0.95),
    (r"\b(flood|garbage|smog|pollut)", "pollution", "add", 0.1),
    (r"\b(inflation|price rise|gst)", "price_index", "multiply", 1.05),
]


def mock_godmode(ctx: dict[str, Any]) -> dict[str, Any]:
    """Keyword parser used when no model is available."""
    cmd = ctx.get("command", "").lower()
    wards = [w for w in ctx.get("wards", []) if w.lower() in cmd] or list(ctx.get("wards", []))
    changes = []
    closing = re.search(r"\b(layoff|lay off|shut|clos)", cmd)
    for pattern, fld, op, value in _FIELD_WORDS:
        if closing and fld == "it_jobs" and value > 1:
            continue  # "ten companies shut down" is not ten companies arriving
        if re.search(pattern, cmd):
            for w in wards:
                changes.append({"ward": w, "field": fld, "op": op, "value": value})
    m = re.search(r"\b(three|two|four|five|ten|\d+)\s+(?:it |tech |big )?(mnc|compan)", cmd)
    if m:  # scale the jobs boost by how many companies
        n = {"two": 2, "three": 3, "four": 4, "five": 5, "ten": 10}.get(m.group(1)) or int(m.group(1))
        for c in changes:
            if c["field"] == "it_jobs" and c["op"] == "multiply" and c["value"] > 1:
                c["value"] = round(min(1 + 0.05 * n, 3), 3)
            elif c["field"] == "it_jobs" and c["op"] == "multiply":
                c["value"] = round(max(1 - 0.03 * n, 0.5), 3)
    if "tax" in cmd:
        for w in wards:  # heavy tax dampens the hiring and pushes prices a little
            for c in changes:
                if c["ward"] == w and c["field"] == "it_jobs" and c["value"] > 1:
                    c["value"] = round(1 + (c["value"] - 1) * 0.6, 3)
            changes.append({"ward": w, "field": "price_index", "op": "multiply", "value": 1.02})
    summary = ctx.get("command", "")[:160] or "No change"
    return {"changes": changes, "summary": f"(offline parser) {summary}"}


def make_llm() -> LLMClient:
    provider = (os.getenv("LLM_PROVIDER") or ("groq" if os.getenv("GROQ_API_KEY") else "mock")).lower()
    if provider not in DEFAULT_MODELS:
        raise ValueError(f"LLM_PROVIDER must be groq, ollama or mock, not {provider!r}")
    agent_default, parser_default = DEFAULT_MODELS[provider]
    agent_model = os.getenv("AGENT_MODEL") or agent_default
    godmode_model = os.getenv("GODMODE_MODEL") or parser_default
    # Groq's free tier rate-limits hard: 4 parallel calls caused failed citizens in testing, 2 does not.
    concurrency = int(os.getenv("LLM_CONCURRENCY") or (2 if provider == "groq" else 4))
    if provider == "groq":
        key = os.getenv("GROQ_API_KEY")
        if not key:
            raise RuntimeError("LLM_PROVIDER=groq needs GROQ_API_KEY in .env")
        client: LLMClient = OpenAICompatClient("groq", "https://api.groq.com/openai/v1", key,
                                               agent_model, godmode_model, concurrency)
    elif provider == "ollama":
        url = os.getenv("OLLAMA_URL", "http://localhost:11434").rstrip("/") + "/v1"
        client = OpenAICompatClient("ollama", url, "ollama", agent_model, godmode_model, concurrency)
    else:
        log.warning("No GROQ_API_KEY and no LLM_PROVIDER set: using the offline mock LLM.")
        client = MockClient(agent_model, godmode_model, concurrency)
    log.info("LLM provider=%s agent=%s godmode=%s", provider, agent_model, godmode_model)
    return client

