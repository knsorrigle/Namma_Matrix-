// Labels, number formats and the colour scales shared by the map and the panels.

const inr = (v) => Math.round(v).toLocaleString('en-IN')
const pct = (v) => `${Math.round(v * 100)}%`

export const FIELDS = {
  population: { label: 'Population', fmt: inr },
  rent_index: { label: 'Rent index', fmt: (v) => v.toFixed(1) },
  price_index: { label: 'Price index', fmt: (v) => v.toFixed(1) },
  it_jobs: { label: 'IT jobs', fmt: inr },
  other_jobs: { label: 'Other jobs', fmt: inr },
  traffic: { label: 'Traffic', fmt: pct },
  pollution: { label: 'Pollution', fmt: pct },
}

export const signed = (v, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`

export function moodWord(m) {
  if (m >= 0.5) return 'Thrilled'
  if (m >= 0.15) return 'Happy'
  if (m > -0.15) return 'Okay'
  if (m > -0.5) return 'Unhappy'
  return 'Furious'
}

const mix = (stops, t) => {
  const k = Math.max(0, Math.min(1, t)) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(k))
  return `rgb(${stops[i].map((a, j) => Math.round(a + (stops[i + 1][j] - a) * (k - i))).join(',')})`
}
// Red to blue through cream, so it also reads without red/green vision.
const MOOD = [[214, 64, 52], [246, 226, 168], [52, 128, 214]]
const HEAT = [[255, 236, 170], [240, 140, 50], [150, 28, 60]]

export const moodColor = (m) => mix(MOOD, ((m ?? 0) + 1) / 2)

// Data views for the map. Ranges are fixed, so a colour means the same thing on every day.
export const VIEWS = {
  city: { label: 'City' },
  mood: { label: 'Mood', get: (w) => w.avg_mood, fmt: (v) => signed(v), color: (v) => mix(MOOD, (v + 0.6) / 1.2), ends: ['−0.6 angry', '+0.6 happy'] },
  rent: { label: 'Rent', get: (w) => w.rent_index, fmt: (v) => v.toFixed(0), color: (v) => mix(HEAT, (v - 60) / 140), ends: ['60 cheap', '200 costly'] },
  traffic: { label: 'Traffic', get: (w) => w.traffic, fmt: pct, color: (v) => mix(HEAT, v), ends: ['0% clear', '100% jammed'] },
  pollution: { label: 'Air', get: (w) => w.pollution, fmt: pct, color: (v) => mix(HEAT, v), ends: ['0% clean', '100% smog'] },
}

export const viewGradient = (key) => {
  const stops = key === 'mood' ? MOOD : HEAT
  return `linear-gradient(90deg, ${stops.map((s) => `rgb(${s.join(',')})`).join(', ')})`
}

export const ACTION = {
  stay: 'Carrying on',
  move_ward: 'Moved ward',
  change_job: 'Changing jobs',
  complain: 'Complaining',
  celebrate: 'Celebrating',
  post: 'Posting',
}

// The five things every citizen has an opinion about (TOPICS in backend/app/opinions.py).
export const TOPICS = {
  big_companies: { label: 'Big companies', statement: 'Big tech companies coming in is good for people like me.' },
  government: { label: 'Government', statement: 'The government is running the city well.' },
  metro: { label: 'Namma Metro', statement: 'Namma Metro is worth it for people like me.' },
  my_area: { label: 'My area', statement: 'My area is a good place to live.' },
  future_here: { label: 'Future here', statement: 'I see my future in Bengaluru.' },
}

export function stanceWord(s) {
  if (s >= 0.6) return 'Strongly agrees'
  if (s >= 0.2) return 'Agrees'
  if (s > -0.2) return 'Unsure'
  if (s > -0.6) return 'Disagrees'
  return 'Strongly disagrees'
}

// The opinion that moved most, or the one held most strongly, as [topic, details].
export const biggestShift = (shifts) => Object.entries(shifts ?? {}).sort((a, b) => Math.abs(b[1].by) - Math.abs(a[1].by))[0]
export const strongestView = (opinions) => Object.entries(opinions).sort((a, b) => Math.abs(b[1].stance) - Math.abs(a[1].stance))[0]

export const sentence = (s) => (s ? `${s[0].toUpperCase()}${s.slice(1).replace(/[.\s]+$/, '')}.` : '')
