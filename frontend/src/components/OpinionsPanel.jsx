import { biggestShift, sentence, TOPICS } from '../format.js'

const side = (s) => (s >= 0.2 ? 'yes' : s <= -0.2 ? 'no' : 'unsure')

// What the city thinks: each statement, how people split on it, and a voice from each side.
export default function OpinionsPanel({ world, onCitizen }) {
  const people = Object.values(world.citizens).filter((c) => c.opinions)
  const shifts = world.lastTick?.shifts ?? {}
  const changed = Object.entries(shifts).map(([id, s]) => [id, biggestShift(s)]).filter(([id, b]) => b && world.citizens[id])

  return (
    <div>
      {changed.length > 0 && (
        <section>
          <h2>Changed their mind today</h2>
          <ul className="minds">
            {changed.map(([id, [topic, { by, why }]]) => (
              <li key={id}>
                <button className="link" onClick={() => onCitizen(id)}>{world.citizens[id].name}</button>{' '}
                {by > 0 ? 'agrees more' : 'agrees less'}: {TOPICS[topic].label}
                <p className="muted">{sentence(why)}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <h2>What the city thinks</h2>
      {Object.entries(TOPICS).map(([k, t]) => {
        const count = { no: 0, unsure: 0, yes: 0 }
        for (const c of people) count[side(c.opinions[k].stance)] += 1
        const sorted = people.slice().sort((a, b) => a.opinions[k].stance - b.opinions[k].stance)
        const voices = [sorted[sorted.length - 1], sorted[0]].filter((c, i) => c && side(c.opinions[k].stance) === (i ? 'no' : 'yes'))
        return (
          <section className="card topic" key={k}>
            <h3>{t.statement}</h3>
            <div className="split-bar" aria-hidden="true">
              {['no', 'unsure', 'yes'].map((s) => count[s] > 0 && <i key={s} className={s} style={{ flexGrow: count[s] }} />)}
            </div>
            <div className="split"><span>{count.no} disagree</span><span>{count.unsure} unsure</span><span>{count.yes} agree</span></div>
            {voices.map((c) => (
              <p key={c.id}><button className="link" onClick={() => onCitizen(c.id)}>{c.name}</button> {sentence(c.opinions[k].why)}</p>
            ))}
          </section>
        )
      })}
    </div>
  )
}
