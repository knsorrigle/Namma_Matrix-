import { useState } from 'react'
import { ACTION, FIELDS, moodColor, signed, TOPICS } from '../format.js'
import { cityNumbers, eventWindow, INCOME, sourceLabel, toCsv, total, wardColor, WARD_CHARTS } from '../stats.js'
import LineChart from './LineChart.jsx'

const inr = (v) => Math.round(v).toLocaleString('en-IN')
const pctChange = (a, b) => (a ? ((b - a) / a) * 100 : 0)
const pct = (v) => `${signed(v, 1)}%`

function Tile({ label, value, note }) {
  return <div className="tile"><span>{label}</span><b>{value}</b><small>{note}</small></div>
}

function BeforeAfter({ rows, events, names }) {
  const [picked, setPicked] = useState(null)
  const i = picked !== null && events[picked] ? picked : events.length - 1
  const [before, after] = eventWindow(rows, events, i)
  if (!before || !after) return null
  const ran = after.day > before.day
  const fields = Object.keys(FIELDS)
  const cells = fields.map((f) => names.map((n) => pctChange(before.wards[n][f], after.wards[n][f])))
  const widest = Math.max(1, ...cells.flat().map(Math.abs))
  const bar = (v, max) => <span className="diverge" aria-hidden="true"><i className={v < 0 ? 'neg' : ''} style={{ width: `${Math.min(50, (Math.abs(v) / max) * 50)}%` }} /></span>
  const views = Object.keys(TOPICS).filter((t) => before.opinions[t])

  return (
    <section className="card">
      <h2>Before and after a God Mode change</h2>
      <div className="picker" role="group" aria-label="Change to look at">
        {events.map((e, j) => <button key={j} aria-pressed={i === j} onClick={() => setPicked(j)}><b>{j + 1}</b> {e.summary}</button>)}
      </div>
      {!ran ? <p>No day has run since this change, so there is nothing to compare yet.</p> : (
        <>
          <p className="muted">Day {before.day}, just before it, against day {after.day}. Everything that happened in those days is included, also the city's normal drift. Blue is up, red is down.</p>
          <div className="scroll">
            <table className="compare">
              <thead><tr><th scope="col">Measure</th>{names.map((n) => <th scope="col" key={n}><i style={{ background: wardColor(names, n) }} />{n}</th>)}</tr></thead>
              <tbody>
                {fields.map((f, r) => (
                  <tr key={f}><th scope="row">{FIELDS[f].label}</th>
                    {names.map((n, c) => <td key={n} title={`${FIELDS[f].fmt(before.wards[n][f])} to ${FIELDS[f].fmt(after.wards[n][f])}`}>{bar(cells[r][c], widest)}<span className="num">{pct(cells[r][c])}</span></td>)}
                  </tr>
                ))}
                <tr className="rule"><th scope="row">Mood, points</th>
                  {names.map((n) => { const v = after.wards[n].avg_mood - before.wards[n].avg_mood; return <td key={n}>{bar(v, 1)}<span className="num">{signed(v)}</span></td> })}
                </tr>
                {views.map((t) => (
                  <tr key={t}><th scope="row">{TOPICS[t].label}, points</th>
                    {names.map((n) => {
                      const a = before.opinions[t][n], b = after.opinions[t][n]
                      return <td key={n}>{a === null || b === null ? 'no citizens' : <>{bar(b - a, 1)}<span className="num">{signed(b - a)}</span></>}</td>
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  )
}

function Actions({ rows }) {
  const days = rows.filter((r) => r.thinkers > 0).slice(-30)
  if (!days.length) return <p>Run a day to see what people do.</p>
  const max = Math.max(1, ...days.flatMap((r) => Object.values(r.actions)))
  return (
    <div className="scroll">
      <table className="heat">
        <thead><tr><th scope="col">Day</th>{days.map((r) => <th scope="col" key={r.day}>{r.day}</th>)}</tr></thead>
        <tbody>
          {Object.keys(ACTION).map((a) => (
            <tr key={a}><th scope="row">{ACTION[a]}</th>
              {days.map((r) => {
                const n = r.actions[a] ?? 0, k = n / max
                return <td key={r.day} style={n ? { background: `rgb(${[245 - 138 * k, 224 - 166 * k, 240 - 100 * k].map(Math.round).join(',')})`, color: k > 0.45 ? '#fff' : undefined } : undefined}>{n || ''}</td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Numbers({ rows, names }) {
  const fields = Object.keys(FIELDS)
  return (
    <div className="scroll numbers">
      <table>
        <thead><tr><th scope="col">Day</th><th scope="col">Ward</th>{fields.map((f) => <th scope="col" key={f}>{FIELDS[f].label}</th>)}<th scope="col">Mood</th></tr></thead>
        <tbody>
          {rows.slice().reverse().flatMap((r) => names.map((n) => (
            <tr key={`${r.day}-${n}`}><td>{r.day}</td><td>{n}</td>{fields.map((f) => <td key={f}>{FIELDS[f].fmt(r.wards[n][f])}</td>)}<td>{signed(r.wards[n].avg_mood)}</td></tr>
          )))}
        </tbody>
      </table>
    </div>
  )
}

export default function StatsScreen({ world, recording, wide, onWide }) {
  const [hover, setHover] = useState(null)
  const [table, setTable] = useState(false)
  const rows = world.stats
  if (!rows.length) return <div className="stats"><p>Waiting for the first numbers…</p></div>

  const names = Object.keys(rows[0].wards)
  const start = rows[0], now = rows[rows.length - 1]
  const days = rows.map((r) => r.day)
  const events = world.events.map((e, i) => ({ ...e, n: i + 1 }))
  const wardLines = (get) => names.map((n) => ({ name: n, color: wardColor(names, n), values: rows.map((r) => get(r, n)) }))
  const shared = { days, events, hover, onHover: setHover }
  const since = (k, unit) => {
    if (now.day === start.day) return 'at the start'
    const a = cityNumbers[k](start), b = cityNumbers[k](now)
    return `${unit === 'points' ? signed(b - a) : pct(pctChange(a, b))} since day ${start.day}`
  }
  const asked = total(rows, 'thinkers'), answered = asked - total(rows, 'unanswered')
  const download = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([toCsv(rows)], { type: 'text/csv' }))
    a.download = `namma-matrix-day-${start.day}-to-${now.day}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  return (
    <div className="stats">
      <div className="stats-head">
        <div>
          <h2>City statistics</h2>
          <p className="muted">{recording ? 'Recording' : 'Live run'}, day {start.day} to {now.day}. Citizens answered by {sourceLabel(rows)}. Everything here is simulated; ward starting values are the team's estimates.</p>
        </div>
        <div className="row">
          <button aria-pressed={wide} onClick={() => onWide(!wide)}>Full width</button>
          <button onClick={download}>Download CSV</button>
        </div>
      </div>

      <div className="tiles">
        <Tile label="Citizen mood" value={signed(now.mood)} note={since('mood', 'points')} />
        <Tile label="Average rent index" value={cityNumbers.rent(now).toFixed(1)} note={since('rent')} />
        <Tile label="Jobs" value={inr(cityNumbers.jobs(now))} note={since('jobs')} />
        <Tile label="Population" value={inr(cityNumbers.population(now))} note={since('population')} />
        <Tile label="Opinions moved" value={inr(total(rows, 'minds_changed'))} note="times a day changed someone's mind" />
        <Tile label="Posts" value={inr(total(rows, 'posts'))} note={`from ${Object.keys(world.citizens).length} citizens`} />
      </div>

      {events.length > 0 && (
        <ol className="event-key">
          {events.map((e) => <li key={e.n}><b>{e.n}</b> After day {e.tick}: {e.summary}</li>)}
        </ol>
      )}

      <h2>How the wards changed</h2>
      {rows.length < 2 && <p>The lines start once a day has run.</p>}
      <div className="charts">
        {WARD_CHARTS.map((c) => <LineChart key={c.key} {...shared} title={c.title} note={c.note} fmt={c.fmt} minSpan={c.minSpan} clamp={c.clamp} series={wardLines((r, n) => r.wards[n][c.key])} />)}
        <LineChart {...shared} title="Mood by income" note="citizens' average" fmt={(v) => signed(v)} minSpan={0.4} clamp={[-1, 1]}
          series={INCOME.map(([k, name, color]) => ({ name, color, values: rows.map((r) => r.mood_by_income[k]) }))} />
      </div>

      {events.length > 0 && <BeforeAfter rows={rows} events={events} names={names} />}

      <h2>What people think, by ward</h2>
      <p className="muted">Average stance, from −1 (disagrees) to +1 (agrees). A ward's line also moves when someone moves in or out.</p>
      <div className="charts">
        {Object.entries(TOPICS).filter(([k]) => now.opinions[k]).map(([k, t]) => (
          <LineChart key={k} {...shared} title={t.statement} note="" fmt={(v) => signed(v)} minSpan={0.8} clamp={[-1, 1]} series={wardLines((r, n) => r.opinions[k][n])} />
        ))}
      </div>

      <section className="card">
        <h2>Where opinion stands today</h2>
        <div className="scroll">
          <table className="matrix">
            <thead><tr><th scope="col">Statement</th>{names.map((n) => <th scope="col" key={n}>{n}</th>)}<th scope="col">Disagree, unsure, agree</th></tr></thead>
            <tbody>
              {Object.entries(TOPICS).filter(([k]) => now.opinions[k]).map(([k, t]) => (
                <tr key={k}><th scope="row">{t.label}</th>
                  {names.map((n) => { const v = now.opinions[k][n]; return <td key={n} className="stance" style={v === null ? undefined : { background: moodColor(v * 0.7) }}>{v === null ? 'none' : signed(v)}</td> })}
                  <td>
                    <div className="split-bar" aria-hidden="true">{['no', 'unsure', 'yes'].map((s, j) => now.split[k][j] > 0 && <i key={s} className={s} style={{ flexGrow: now.split[k][j] }} />)}</div>
                    <span className="num">{now.split[k].join(', ')}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>What people did each day</h2>
        <p className="muted">Number of citizens who chose each action.</p>
        <Actions rows={rows} />
      </section>

      <section className="card">
        <h2>How much thinking it took</h2>
        <div className="tiles plain">
          <Tile label="Citizen thoughts" value={inr(answered)} note={asked === answered ? 'all answered' : `${asked - answered} got no answer`} />
          <Tile label="Model calls" value={inr(total(rows, 'calls'))} note="several citizens share one" />
          <Tile label="Tokens" value={inr(total(rows, 'tokens'))} note={rows.some((r) => r.provider === 'mock') ? 'estimated for offline days' : 'as reported by the model server'} />
          <Tile label="Cost" value={`$${total(rows, 'cost_usd').toFixed(4)}`} note="at Groq's list price" />
        </div>
      </section>

      <button aria-expanded={table} onClick={() => setTable(!table)}>{table ? 'Hide all numbers' : 'Show all numbers'}</button>
      {table && <Numbers rows={rows} names={names} />}
    </div>
  )
}
