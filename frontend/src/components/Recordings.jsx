import { useEffect, useRef, useState } from 'react'
import { getRecording, getRecordings } from '../api.js'

export const when = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
export const source = (meta) => (meta.provider === 'mock' ? 'offline rules, no AI model' : meta.model)

// Every run is saved as it happens. Playing one back never calls a model.
export default function Recordings({ onOpen, onClose }) {
  const ref = useRef(null)
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!ref.current.open) ref.current.showModal()
    getRecordings().then((r) => setList(r.recordings)).catch((e) => setError(e.message))
  }, [])
  const open = async (id) => {
    try { onOpen(await getRecording(id)) } catch (e) { setError(e.message) }
  }
  return (
    <dialog ref={ref} className="recordings" onClose={onClose}>
      <div className="split"><h2>Recorded runs</h2><button onClick={() => ref.current.close()}>Close</button></div>
      <p className="muted">Every run is saved by itself, day by day. Playing one back needs no AI and no internet.</p>
      {error && <p className="note bad">{error}</p>}
      {list?.length === 0 && <p className="empty">Nothing recorded yet. Run a day and it will appear here.</p>}
      <ul>
        {list?.map((m) => (
          <li key={m.id}>
            <div>
              <b>{when(m.started)}</b>, {m.days} {m.days === 1 ? 'day' : 'days'}
              <p className="muted">{source(m)}{m.unanswered ? `, ${m.unanswered} thoughts unanswered` : ''}</p>
              {m.changes.length > 0 && <p>{m.changes.join(' · ')}</p>}
            </div>
            <button className="primary" onClick={() => open(m.id)}>Open</button>
          </li>
        ))}
      </ul>
    </dialog>
  )
}
