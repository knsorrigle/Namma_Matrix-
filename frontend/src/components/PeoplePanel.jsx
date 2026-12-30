import { useEffect, useState } from 'react'
import { getCitizen } from '../api.js'
import { ACTION, moodColor, moodWord, sentence, signed, stanceWord, TOPICS } from '../format.js'
import Sprite from './Sprite.jsx'

function Opinions({ opinions, shifts }) {
  return Object.entries(TOPICS).filter(([k]) => opinions?.[k]).map(([k, t]) => {
    const { stance, why } = opinions[k]
    const moved = shifts?.[k]
    return (
      <div className="opinion" key={k}>
        <div className="split"><b>{t.label}</b><span>{stanceWord(stance)}</span></div>
        <div className="meter" aria-hidden="true"><i style={{ left: `${(stance + 1) * 50}%` }} /></div>
        <p>{sentence(why)}</p>
        {moved ? <p className="moved">Today: {moved.by > 0 ? 'agrees more' : 'agrees less'} ({signed(moved.by)}). {moved.why !== why && sentence(moved.why)}</p> : null}
      </div>
    )
  })
}

function Person({ world, id, follow, onSelect, onFollow, replay }) {
  const c = world.citizens[id]
  const [full, setFull] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (replay) return
    let current = true
    setError('')
    getCitizen(id).then((d) => current && setFull(d)).catch((e) => current && setError(e.message))
    return () => { current = false }
  }, [id, world.tick, replay])
  // A recording carries the persona and each day's thought, not the full memory list.
  const diary = (world.diary[id] ?? []).map((m) => `Day ${m.tick}: ${m.text}`)
  const d = replay ? { ...c, memories: diary } : full?.id === id ? full : null

  return (
    <div>
      <div className="split">
        <button onClick={() => onSelect(null)}>All people</button>
        <button aria-pressed={follow} onClick={() => onFollow(!follow)}>{follow ? 'Following' : 'Follow'}</button>
      </div>
      <div className="person-head">
        <div className="portrait"><Sprite citizen={c} scale={6} /></div>
        <div>
          <h2>{c.name}</h2>
          <p>{c.age ? `${c.age}, ` : ''}{c.job}</p>
          <p className="muted">{c.ward}</p>
          <div className="mood"><i style={{ background: moodColor(c.mood) }} /> {moodWord(c.mood)} <span className="num">{signed(c.mood)}</span></div>
        </div>
      </div>
      <div className="meter" aria-hidden="true"><i style={{ left: `${(c.mood + 1) * 50}%` }} /></div>
      <blockquote>{c.thought}</blockquote>
      <p className="muted">{ACTION[c.last_action] ?? c.last_action}</p>
      <h3>Opinions</h3>
      <Opinions opinions={c.opinions} shifts={world.lastTick?.shifts[id]} />
      {error && <p className="note bad">{error}</p>}
      {d && (
        <>
          <h3>Life</h3>
          <dl className="facts">
            <div><dt>Home</dt><dd>{d.family}</dd></div>
            <div><dt>Speaks</dt><dd>{d.language}</dd></div>
            <div><dt>Income</dt><dd>{d.income_band}</dd></div>
            <div><dt>Cares about</dt><dd>{d.traits.join(', ')}</dd></div>
          </dl>
          <h3>{replay ? 'Thoughts so far' : 'Remembers'}</h3>
          <ol className="memories">{d.memories.slice().reverse().map((m, i) => <li key={d.memories.length - i}>{m.replace(/^Tick (\d+):/, 'Day $1:')}</li>)}</ol>
        </>
      )}
    </div>
  )
}

export default function PeoplePanel(props) {
  const { world, id, onSelect } = props
  if (world.citizens[id]) return <Person key={id} {...props} />
  const people = Object.values(world.citizens)
  return (
    <div>
      {world.wards.map((w) => (
        <section key={w.name}>
          <h2>{w.name}</h2>
          <ul className="people">
            {people.filter((c) => c.ward === w.name).map((c) => (
              <li key={c.id}>
                <button onClick={() => onSelect(c.id)}>
                  <Sprite citizen={c} scale={2} />
                  <span><b>{c.name}</b><small>{c.job}</small></span>
                  <span className="mood"><i style={{ background: moodColor(c.mood) }} />{moodWord(c.mood)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
