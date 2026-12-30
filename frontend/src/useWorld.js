import { useCallback, useEffect, useReducer } from 'react'
import { connect, getCitizen, getFeed, getState } from './api.js'

const HISTORY = 60 // ticks of ward history kept for the sparklines

const initial = {
  connected: false,
  loaded: false,
  tick: 0,
  wards: [],
  citizens: {}, // id -> summary merged with the full persona once fetched
  feed: [],
  events: [],
  llm: null,
  usage: null,
  lastTick: null,
  speech: {}, // id -> { text, post, action, tick, at } : the latest thing each citizen said
  history: {}, // ward -> [{ tick, ...numbers }]
  news: null, // the latest God Mode headline seen live
  flashes: [], // God Mode strikes waiting to be drawn: { id, wards }
}

let flashId = 0

const pushHistory = (history, tickNo, wards) => {
  const out = { ...history }
  for (const w of wards) {
    const prev = out[w.name] ?? []
    if (prev.length && prev[prev.length - 1].tick === tickNo) continue
    out[w.name] = [...prev, { tick: tickNo, mood: w.avg_mood, rent: w.rent_index, population: w.population, traffic: w.traffic, pollution: w.pollution, jobs: w.it_jobs + w.other_jobs }].slice(-HISTORY)
  }
  return out
}

// Fold what citizens just thought, did and posted into the world.
function hear(state, updates, tick) {
  const citizens = { ...state.citizens }
  const speech = { ...state.speech }
  const posts = []
  const now = Date.now()
  updates.forEach((u, i) => {
    if (u.failed) return // the model never answered, so they have nothing new to say
    if (citizens[u.id]) citizens[u.id] = { ...citizens[u.id], ward: u.ward, mood: u.mood, thought: u.thought, last_action: u.action }
    speech[u.id] = { text: u.post || u.thought, post: Boolean(u.post), action: u.action, shifts: u.shifts ?? {}, tick, at: now + i * 350 }
    if (u.post) posts.push({ tick, citizen_id: u.id, name: u.name, ward: u.ward, text: u.post })
  })
  return { citizens, speech, feed: [...posts.reverse(), ...state.feed].slice(0, 200) }
}

function reducer(state, msg) {
  switch (msg.type) {
    case 'status':
      return { ...state, connected: msg.connected }
    case 'state': {
      // Sent by the socket on connect, and fetched after a snapshot loads. Resets the view.
      const citizens = {}
      for (const c of msg.citizens) citizens[c.id] = { ...(state.citizens[c.id] ?? {}), ...c }
      const reset = msg.reset || msg.tick < state.tick
      return {
        ...state,
        loaded: true,
        tick: msg.tick,
        wards: msg.wards,
        citizens,
        history: pushHistory(reset ? {} : state.history, msg.tick, msg.wards),
        speech: reset ? {} : state.speech,
        ...(msg.events ? { events: msg.events } : {}),
        ...(msg.llm ? { llm: msg.llm } : {}),
        ...(msg.usage ? { usage: msg.usage } : {}),
      }
    }
    case 'feed':
      return { ...state, feed: msg.posts }
    case 'details': {
      const c = state.citizens[msg.citizen.id]
      if (!c) return state
      const { mood, current_thought, last_action, ward, opinions, ...persona } = msg.citizen
      return { ...state, citizens: { ...state.citizens, [c.id]: { ...c, ...persona, detailTick: msg.tick } } }
    }
    case 'thought': {
      // One citizen's answer, sent as soon as it is in. The day itself ends with 'tick'.
      const heard = hear(state, [msg.citizen], msg.tick)
      const c = heard.citizens[msg.citizen.id]
      if (c) heard.citizens[c.id] = { ...c, opinions: msg.opinions }
      return { ...state, ...heard }
    }
    case 'tick': {
      if (msg.tick <= state.tick && state.lastTick?.tick === msg.tick) return state // already seen (socket + HTTP)
      const heard = hear(state, msg.citizens.filter((u) => state.speech[u.id]?.tick !== msg.tick), msg.tick)
      for (const [id, opinions] of Object.entries(msg.opinions ?? {})) {
        if (heard.citizens[id]) heard.citizens[id] = { ...heard.citizens[id], opinions }
      }
      return {
        ...state,
        ...heard,
        tick: msg.tick,
        wards: msg.wards,
        usage: msg.total_usage ?? state.usage,
        lastTick: { tick: msg.tick, seconds: msg.seconds, thinkers: msg.thinkers, unanswered: msg.unanswered ?? 0, error: msg.llm_error, shifts: Object.fromEntries(msg.citizens.map((u) => [u.id, u.shifts ?? {}])) },
        history: pushHistory(state.history, msg.tick, msg.wards),
      }
    }
    case 'godmode': {
      const { type, ...event } = msg
      // Show the new numbers now; the next tick sends the full ward state.
      const wards = state.wards.map((w) => {
        const mine = event.changes.filter((c) => c.ward === w.name)
        return mine.length ? { ...w, ...Object.fromEntries(mine.map((c) => [c.field, c.after])) } : w
      })
      flashId += 1
      return { ...state, wards, news: { id: flashId, text: event.summary }, events: [...state.events, event], flashes: [...state.flashes, { id: flashId, wards: event.wards, at: Date.now() }] }
    }
    case 'flash-done':
      return { ...state, flashes: state.flashes.filter((f) => f.id !== msg.id) }
    default:
      return state
  }
}

// The whole live world, kept in sync with the backend over the WebSocket.
export function useWorld() {
  const [state, dispatch] = useReducer(reducer, initial)

  const refresh = useCallback(async (reset = false) => {
    const [s, f] = await Promise.all([getState(), getFeed(100)])
    dispatch({ type: 'state', ...s, reset })
    dispatch({ type: 'feed', posts: f.posts })
    // Personas (gender, age, sector...) only come from the per-citizen route.
    await Promise.all(s.citizens.map((c) => getCitizen(c.id).then((citizen) => dispatch({ type: 'details', citizen, tick: s.tick })).catch(() => {})))
  }, [])

  useEffect(() => connect(dispatch, (connected) => {
    dispatch({ type: 'status', connected })
    if (connected) refresh().catch(() => {})
  }), [refresh])

  return { state, dispatch, refresh }
}
