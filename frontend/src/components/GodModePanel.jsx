import { useState } from 'react'
import { applyGodMode, previewGodMode } from '../api.js'
import { FIELDS } from '../format.js'

const EXAMPLES = [
  'Three big MNCs open offices in Whitefield',
  'A new metro line reaches Yelahanka and cuts traffic',
  'Rent control comes to Jayanagar',
  'Two IT companies in Whitefield shut down',
]

export function Changes({ changes }) {
  return (
    <ul className="changes">
      {changes.map((c, i) => {
        const f = FIELDS[c.field] ?? { label: c.field, fmt: String }
        const pct = c.before ? ((c.after - c.before) / c.before) * 100 : null
        return (
          <li key={i}>
            <span>{c.ward}<br /><b>{f.label}</b></span>
            <span className="num">{f.fmt(c.before)} to <b>{f.fmt(c.after)}</b></span>
            {pct !== null && <span className="delta">{pct > 0 ? '+' : ''}{pct.toFixed(0)}%</span>}
          </li>
        )
      })}
    </ul>
  )
}

export default function GodModePanel({ world, onApplied, busyDay, replay }) {
  const [text, setText] = useState('')
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(null)

  const attempt = async (work) => {
    setBusy(true)
    setNote(null)
    try { await work() } catch (e) { setNote({ bad: true, text: e.message }) } finally { setBusy(false) }
  }
  const look = () => attempt(async () => setPreview(await previewGodMode(text.trim())))
  const apply = () => attempt(async () => {
    try {
      await applyGodMode(preview.preview_id)
    } catch (e) {
      setPreview(null) // a preview can only be used once; make them ask again
      throw e
    }
    setPreview(null)
    setText('')
    onApplied() // nobody reacts until a day passes, so let it pass
    setNote({ text: 'Done. The next day is running, so people can react.' })
  })

  return (
    <div className="god">
      {replay && <p>This is a recording, so the city can't be changed. Go back to live to use God Mode.</p>}
      <div hidden={replay}>
      <h2><label htmlFor="command">Change the city</label></h2>
      <textarea
        id="command" rows={3} value={text} maxLength={500} disabled={Boolean(preview)}
        placeholder="Say what happens, in plain English"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (text.trim().length >= 3 && !busy) look() } }}
      />
      {!preview && (
        <>
          <button className="primary wide" disabled={busy || text.trim().length < 3} onClick={look}>{busy ? 'Working it out…' : 'Preview changes'}</button>
          <div className="examples">
            {EXAMPLES.map((ex) => <button key={ex} onClick={() => setText(ex)}>{ex}</button>)}
          </div>
        </>
      )}
      {preview && (
        <section className="card preview">
          <h3>{preview.summary}</h3>
          <Changes changes={preview.changes} />
          <div className="row">
            <button className="primary" disabled={busy || busyDay} onClick={apply}>{busyDay ? 'Waiting for the day to end…' : 'Make it happen'}</button>
            <button disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
          </div>
        </section>
      )}
      {note && <p className={note.bad ? 'note bad' : 'note'} role="status">{note.text}</p>}
      </div>
      {world.events.length > 0 && (
        <>
          <h2>What changed the city</h2>
          {world.events.slice().reverse().map((e, i) => (
            <details key={world.events.length - i} className="card">
              <summary><small>Day {e.tick}</small> {e.summary}</summary>
              <Changes changes={e.changes} />
            </details>
          ))}
        </>
      )}
    </div>
  )
}
