// Shapes the daily rows from the backend into what the graphs need. Nothing here invents
// numbers: every value is read from a row, or is a difference between two rows.

import { FIELDS, signed } from './format.js'

const pct = (v) => `${Math.round(v * 100)}%`
const big = (v) => Math.round(v).toLocaleString('en-IN')

// One colour per ward, everywhere. Checked for colour blindness as a set of three.
const WARD_COLORS = ['#1f7fa8', '#c4571f', '#6b3a8c']
export const wardColor = (names, name) => WARD_COLORS[names.indexOf(name)] ?? '#5b5566'
export const INCOME = [['low', 'Low income', '#b87f14'], ['middle', 'Middle income', '#8a5a08'], ['high', 'High income', '#553600']]

// minSpan stops a tiny wobble from filling the whole chart and looking dramatic.
export const WARD_CHARTS = [
  { key: 'avg_mood', title: 'Mood', note: '−1 angry to +1 happy', fmt: (v) => signed(v), minSpan: 0.4, clamp: [-1, 1] },
  { key: 'rent_index', title: 'Rent index', note: '100 is the city average', fmt: (v) => v.toFixed(0), minSpan: 40 },
  { key: 'it_jobs', title: 'IT jobs', note: 'jobs in the ward', fmt: big, minSpan: 20000, clamp: [0, Infinity] },
  { key: 'population', title: 'Population', note: 'people in the ward', fmt: big, minSpan: 40000, clamp: [0, Infinity] },
  { key: 'price_index', title: 'Prices', note: '100 is the city average', fmt: (v) => v.toFixed(0), minSpan: 20 },
  { key: 'traffic', title: 'Traffic', note: '100% is jammed', fmt: pct, minSpan: 0.3, clamp: [0, 1] },
  { key: 'pollution', title: 'Pollution', note: '100% is worst', fmt: pct, minSpan: 0.3, clamp: [0, 1] },
]

const wards = (row) => Object.values(row.wards)
const sum = (row, f) => wards(row).reduce((n, w) => n + f(w), 0)
export const cityNumbers = {
  mood: (r) => r.mood,
  population: (r) => sum(r, (w) => w.population),
  jobs: (r) => sum(r, (w) => w.it_jobs + w.other_jobs),
  // Weighted by where people live, so a big ward counts for more.
  rent: (r) => sum(r, (w) => w.rent_index * w.population) / sum(r, (w) => w.population),
}

export const total = (rows, key) => rows.reduce((n, r) => n + (r[key] ?? 0), 0)

// Ends of the days a God Mode change can be judged on: the day it was made, and the last day
// before the next change (or today).
export function eventWindow(rows, events, i) {
  const from = events[i].tick
  const next = events.find((e, j) => j > i && e.tick > from)
  const last = rows[rows.length - 1].day
  return [rows.find((r) => r.day === from), rows.find((r) => r.day === Math.min(next ? next.tick : last, last))]
}

export function sourceLabel(rows) {
  const used = [...new Set(rows.filter((r) => r.thinkers > 0).map((r) => (r.provider === 'mock' ? 'offline rules, no AI model' : `${r.model} on ${r.provider === 'groq' ? 'Groq' : 'Ollama'}`)))]
  return used.length ? used.join(' and ') : 'no citizen has been asked anything yet'
}

export function toCsv(rows) {
  const fields = Object.keys(FIELDS).concat('avg_mood')
  const topics = Object.keys(rows[0].opinions)
  const lines = [['day', 'ward', ...fields, ...topics.map((t) => `opinion_${t}`), 'model'].join(',')]
  for (const r of rows) for (const [name, w] of Object.entries(r.wards)) {
    lines.push([r.day, `"${name.replaceAll('"', '""')}"`, ...fields.map((f) => w[f]), ...topics.map((t) => r.opinions[t][name] ?? ''), r.model].join(','))
  }
  return lines.join('\n')
}
