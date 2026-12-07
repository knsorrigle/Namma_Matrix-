# Namma Matrix backend (`app/`)

A small LLM-agent simulation of Bengaluru with a plain-English God Mode.
Three wards (Whitefield, Jayanagar, Yelahanka), 20 citizens by default, in-memory state,
JSON snapshots. FastAPI + WebSocket.

```
app/
  main.py      FastAPI routes + /ws
  sim.py       the tick loop: world rules -> citizens think -> moods, usage log
  world.py     Ward / Citizen models, deterministic rules, snapshots
  agents.py    citizen prompt, strict-JSON decision, applying actions
  godmode.py   command -> validated changes -> preview -> apply + news
  llm.py       one LLM interface: Groq, Ollama or offline mock
data/
  wards.json      seed values for the 3 wards (placeholders, hand-estimated)
  personas.json   24 placeholder personas (first name + initial only)
  snapshots/      saved worlds (git-ignored)
scripts/demo.py   seed -> God Mode -> 3 ticks -> print moods and thoughts
```

The older `namma/` package (batched citizens, opinions, voice pack) is still here because the
current React dashboard talks to it. See "Frontend" below.

## Setup

Python 3.11+.

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # then put your key in GROQ_API_KEY
python scripts/demo.py      # or: python scripts/demo.py "Rent control comes to Jayanagar"
uvicorn app.main:app --reload --port 8000
```

### Choosing the model

| `LLM_PROVIDER` | What runs | Default models (citizens / God Mode) |
| --- | --- | --- |
| `groq` | Groq API, needs `GROQ_API_KEY` | `openai/gpt-oss-20b` / `openai/gpt-oss-120b` |
| `ollama` | local Ollama at `OLLAMA_URL` (default `http://localhost:11434`) | `llama3.1:8b` / `llama3.1:8b` |
| `mock` | no model: rule-based replies, for offline dev and tests | none |

Unset, it is `groq` when `GROQ_API_KEY` is set and `mock` otherwise. Override models with
`AGENT_MODEL` and `GODMODE_MODEL`. Groq retired `llama-3.1-8b-instant` and
`llama-3.3-70b-versatile` on 16 Aug 2026 for non-enterprise accounts, which is why the
defaults are the gpt-oss models Groq recommends as replacements.

For Ollama: `ollama serve`, `ollama pull llama3.1:8b`, then `LLM_PROVIDER=ollama` in `.env`.

## How a tick works

1. **World rules** (`World.apply_rules`, no LLM). Jobs per person above the ward's seeded level
   pull rent up (40% of the way to the new target each tick); rent pushes prices; affordability
   is `10000 / (rent_index * price_index)`; wards less affordable than the city average lose
   people to the most affordable ward (migration pressure); traffic follows jobs; pollution follows traffic.
2. **Who thinks** (event-driven). A citizen calls the LLM only if a watched field in their
   ward (rent, jobs, prices, traffic, pollution) moved at least 1.5% since citizens last noticed
   it, or if a God Mode news item reached them. A quiet tick costs nothing.
3. **Think**. Prompt = persona + last 8 memories + ward numbers + what changed + news. The
   reply must be strict JSON: `{"thought", "mood_delta", "action", "target_ward", "post"}`,
   validated with pydantic (bad replies are retried once, then the citizen stays put).
   Calls run concurrently with `asyncio.gather`, capped by `LLM_CONCURRENCY` (default 2 on Groq, whose free tier rate-limits hard, 4 otherwise); HTTP 429/5xx are
   retried with exponential backoff (honours `retry-after`).
4. **Act**. `move_ward` moves the citizen and 500 residents' worth of population;
   `change_job` shifts a job slot; `complain`, `celebrate` and `post` go to the feed. Memories
   keep the last 15 entries.
5. **Moods and cost**. Ward mood = 70% residents' mood + 30% living conditions. Each tick logs
   tokens in/out and estimated USD.

Prompts tell citizens and the God Mode parser never to stereotype by caste, religion or
community and to keep content respectful.

**Rough cost on Groq** (Dec 2026 prices: gpt-oss-20b $0.17 / $0.36 per million tokens in/out):
one citizen call is about 550 prompt tokens plus 100 to 200 output tokens, so a tick where all
20 citizens think is about $0.003, and a quiet tick is free. Check the `tick N: ... est $` log lines for real numbers.

## API

| Method | Path | Body | What |
| --- | --- | --- | --- |
| GET | `/state` | | wards (with affordability, migration pressure) + citizen summaries + usage |
| GET | `/citizens/{id}` | | full profile, memories, opinions, thought |
| POST | `/tick` | | advance one tick |
| POST | `/run` | `{"ticks": n}` (1 to 50) | advance n ticks |
| GET | `/feed?limit=50` | | recent citizen posts |
| POST | `/godmode` | `{"command": "..."}` | parse into a preview (nothing changes yet) |
| POST | `/godmode/apply` | `{"preview_id": "..."}` | apply it and tell affected citizens |
| POST | `/snapshot/save` | `{"name": "demo"}` | save to `data/snapshots/demo.json` |
| POST | `/snapshot/load` | `{"name": "demo"}` | load it back |
| WS | `/ws` | | sends `{"type":"state"}` on connect, then `{"type":"tick"}` and `{"type":"godmode"}` events |

God Mode rejects unknown wards, unknown fields, and `multiply` outside 0.3 to 3 (HTTP 422).
Editable fields: `population, rent_index, it_jobs, other_jobs, price_index, traffic, pollution`.

### curl examples

```bash
B=http://localhost:8000
curl $B/state
curl -X POST $B/godmode -H 'Content-Type: application/json' \
  -d '{"command": "Three MNCs open in Whitefield but govt taxes them heavily"}'
# copy preview_id from the answer:
curl -X POST $B/godmode/apply -H 'Content-Type: application/json' -d '{"preview_id": "PASTE_ID"}'
curl -X POST $B/tick
curl -X POST $B/run -H 'Content-Type: application/json' -d '{"ticks": 3}'
curl $B/citizens/c01
curl "$B/feed?limit=10"
curl -X POST $B/snapshot/save -H 'Content-Type: application/json' -d '{"name": "demo"}'
curl -X POST $B/snapshot/load -H 'Content-Type: application/json' -d '{"name": "demo"}'
```

WebSocket from a browser console: `new WebSocket('ws://localhost:8000/ws').onmessage = e => console.log(JSON.parse(e.data))`.

CORS allows any `http://localhost:*` and `http://127.0.0.1:*` origin.

## Tests

```bash
cd backend && pytest
```

`tests/test_app.py` covers the new backend (offline mock + a fake HTTP server for the
Groq/Ollama client, including a 429 retry). The other test files cover the legacy `namma/` package.

## Frontend

The React dashboard in `frontend/` still calls the legacy API (`/api/control`,
`/api/godmode/parse`, ...) on `uvicorn namma.server:app`. It has not been switched to this
backend yet; that needs `api.js`, `useWorld.js` and the Vite proxy pointed at the routes above.
