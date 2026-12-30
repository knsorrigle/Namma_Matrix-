import { useEffect, useRef, useState } from 'react'
import { loadSnapshot, saveSnapshot } from '../api.js'
import { FIELDS, moodColor, moodWord, signed } from '../format.js'

function Spark({ points, label }) {
  if (points.length < 2) return null
  const lo = Math.min(...points), hi = Math.max(...points), span = hi - lo || 1
  const xy = points.map((p, i) => [(i / (points.length - 1)) * 116 + 2, 26 - ((p - lo) / span) * 22])
  return (
    <svg className="spark" viewBox="0 0 120 30" role="img" aria-label={label}>
      <polyline points={xy.map((p) => p.join(',')).join(' ')} />
      <rect x={xy[xy.length - 1][0] - 2} y={xy[xy.length - 1][1] - 2} width="4" height="4" />
    </svg>
  )
}

export default function WardsPanel({ world, selected, onLocate, onLoaded, busy, replay }) {
  const refs = useRef({})
  const [note, setNote] = useState('')
  useEffect(() => { refs.current[selected]?.scrollIntoView({ block: 'nearest' }) }, [selected])

  const save = async () => {
    try { const r = await saveSnapshot('dashboard'); setNote(`Saved day ${r.tick}.`) } catch (e) { setNote(e.message) }
  }
  const load = async () => {
    try { const r = await loadSnapshot('dashboard'); await onLoaded(); setNote(`Back to day ${r.tick}.`) } catch (e) { setNote(e.message.startsWith('no snapshot') ? 'Nothing saved yet.' : e.message) }
  }

  return (
    <div>
      {world.wards.map((w) => {
        const h = world.stats.map((r) => ({ tick: r.day, mood: r.wards[w.name]?.avg_mood, rent: r.wards[w.name]?.rent_index })).filter((r) => r.rent !== undefined)
        const first = h[0]
        return (
          <section key={w.name} ref={(el) => { refs.current[w.name] = el }} className={`card ward ${selected === w.name ? 'on' : ''}`}>
            <div className="split">
              <h3>{w.name}</h3>
              <button onClick={() => onLocate(w.name)}>Show on map</button>
            </div>
            <p className="muted">{w.description}</p>
            <div className="mood">
              <i style={{ background: moodColor(w.avg_mood) }} /> {moodWord(w.avg_mood)} <span className="num">{signed(w.avg_mood)}</span>
              <span className="muted">· {w.citizens} citizens here</span>
            </div>
            <dl>
              {Object.entries(FIELDS).map(([k, f]) => <div key={k}><dt>{f.label}</dt><dd>{f.fmt(w[k])}</dd></div>)}
            </dl>
            {h.length > 1 && (
              <div className="sparks">
                <figure><figcaption>Mood, {signed(w.avg_mood - first.mood)}</figcaption><Spark points={h.map((x) => x.mood)} label={`Mood since day ${first.tick}`} /></figure>
                <figure><figcaption>Rent, {signed(w.rent_index - first.rent, 1)}</figcaption><Spark points={h.map((x) => x.rent)} label={`Rent since day ${first.tick}`} /></figure>
              </div>
            )}
          </section>
        )
      })}
      {!replay && <h2>Saved city</h2>}
      {!replay && <div className="row">
        <button onClick={save} disabled={busy}>Save this day</button>
        <button onClick={load} disabled={busy}>Go back to saved</button>
      </div>}
      {note && <p className="note" role="status">{note}</p>}
    </div>
  )
}
