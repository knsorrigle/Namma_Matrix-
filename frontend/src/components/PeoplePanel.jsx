import { useEffect, useState } from 'react'
import { getCitizen } from '../api.js'
import { ACTION, moodColor, moodWord, signed } from '../format.js'
import Sprite from './Sprite.jsx'

const TOPIC = { my_area: 'My area', cost_of_living: 'Cost of living' }

function Person({ world, id, follow, onSelect, onFollow }) {
  const c = world.citizens[id]
  const [full, setFull] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    setError('')
    getCitizen(id).then((d) => current && setFull(d)).catch((e) => current && setError(e.message))
    return () => { current = false }
  }, [id, world.tick])
  const d = full?.id === id ? full : null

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
      {error && <p className="note bad">{error}</p>}
      {d && (
        <>
          <dl className="facts">
            <div><dt>Home</dt><dd>{d.family}</dd></div>
            <div><dt>Speaks</dt><dd>{d.language}</dd></div>
            <div><dt>Income</dt><dd>{d.income_band}</dd></div>
            <div><dt>Cares about</dt><dd>{d.traits.join(', ')}</dd></div>
          </dl>
          <h3>Opinions</h3>
          <dl className="facts">
            {Object.entries(d.opinions).map(([k, v]) => <div key={k}><dt>{TOPIC[k] ?? k.replaceAll('_', ' ')}</dt><dd>{v}</dd></div>)}
          </dl>
          <h3>Remembers</h3>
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
