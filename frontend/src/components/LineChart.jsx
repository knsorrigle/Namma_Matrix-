import { useEffect, useId, useRef, useState } from 'react'

const PAD = { l: 58, r: 12, t: 12, b: 26 }

function niceTicks(lo, hi, n = 4) {
  const raw = (hi - lo) / n
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw)
  const out = []
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v)
  return out
}

function range(values, minSpan, [min, max] = [-Infinity, Infinity]) {
  let lo = Math.min(...values), hi = Math.max(...values)
  const span = Math.max((hi - lo) * 1.2, minSpan), mid = (lo + hi) / 2
  lo = mid - span / 2; hi = mid + span / 2
  if (lo < min) { hi = Math.min(max, hi + (min - lo)); lo = min }
  if (hi > max) { lo = Math.max(min, lo - (hi - max)); hi = max }
  return [lo, hi]
}

// Lines over days. All charts on the screen share the hovered day. Numbered flags mark God
// Mode changes, drawn between the day they were made and the day people reacted.
export default function LineChart({ title, note, days, series, fmt, minSpan, clamp, events = [], hover, onHover, height = 190 }) {
  const box = useRef(null)
  const [width, setWidth] = useState(420)
  const id = useId()
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(220, e.contentRect.width)))
    ro.observe(box.current)
    return () => ro.disconnect()
  }, [])

  const shown = series.map((s) => ({ ...s, points: s.values.map((v, i) => [days[i], v]).filter(([, v]) => v !== null && v !== undefined) })).filter((s) => s.points.length)
  const [lo, hi] = range(shown.flatMap((s) => s.points.map((p) => p[1])), minSpan, clamp)
  const first = days[0], last = Math.max(days[days.length - 1], first + 1)
  const x = (d) => PAD.l + ((d - first) / (last - first)) * (width - PAD.l - PAD.r)
  const y = (v) => PAD.t + (1 - (v - lo) / (hi - lo)) * (height - PAD.t - PAD.b)
  const dayStep = Math.max(1, Math.ceil((last - first) / Math.max(2, Math.floor((width - PAD.l) / 70))))
  const dayTicks = []
  for (let d = first; d <= last; d += dayStep) dayTicks.push(d)
  const at = days.includes(hover) ? hover : null
  const pick = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    const d = first + ((e.clientX - r.left - PAD.l) / (width - PAD.l - PAD.r)) * (last - first)
    onHover(days.reduce((a, b) => (Math.abs(b - d) < Math.abs(a - d) ? b : a)))
  }
  const key = (e) => {
    const i = days.indexOf(at ?? days[days.length - 1])
    const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: days.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    onHover(days[Math.max(0, Math.min(days.length - 1, to))])
  }
  // Changes made on the same day share one flag, such as "1,2".
  const flags = [...new Set(events.map((e) => e.tick))].filter((t) => t >= first && t < last)
    .map((t) => ({ tick: t, n: events.filter((e) => e.tick === t).map((e) => e.n).join(',') }))
  const readDay = at ?? days[days.length - 1]

  return (
    <figure className="chart" ref={box}>
      <figcaption id={id}><b>{title}</b> <span className="muted">{note}</span></figcaption>
      {/* The readout names every line and its value, so colour is never the only cue. */}
      <ul className="readout">
        <li className="muted">Day {readDay}</li>
        {shown.map((s) => {
          const p = s.points.find(([d]) => d === readDay)
          return <li key={s.name}><i style={{ background: s.color }} />{s.name} <b>{p ? fmt(p[1]) : 'none'}</b></li>
        })}
      </ul>
      <svg width={width} height={height} tabIndex={0} role="img" aria-labelledby={id} onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => onHover(null)} onKeyDown={key} onBlur={() => onHover(null)}>
        {niceTicks(lo, hi).map((v) => (
          <g key={v}><line className="grid" x1={PAD.l} x2={width - PAD.r} y1={y(v)} y2={y(v)} /><text className="tick" x={PAD.l - 8} y={y(v) + 5} textAnchor="end">{fmt(v)}</text></g>
        ))}
        {dayTicks.map((d) => <text key={d} className="tick" x={x(d)} y={height - 6} textAnchor="middle">{d}</text>)}
        {flags.map((e) => (
          <g key={e.tick}>
            <line className="flag" x1={x(e.tick + 0.5)} x2={x(e.tick + 0.5)} y1={PAD.t + 6} y2={height - PAD.b} />
            <rect className="flag-box" x={x(e.tick + 0.5) - 5 - e.n.length * 4} y={PAD.t - 10} width={10 + e.n.length * 8} height="18" />
            <text className="flag-n" x={x(e.tick + 0.5)} y={PAD.t + 4} textAnchor="middle">{e.n}</text>
          </g>
        ))}
        {at !== null && <line className="cross" x1={x(at)} x2={x(at)} y1={PAD.t} y2={height - PAD.b} />}
        {shown.map((s) => <polyline key={s.name} points={s.points.map(([d, v]) => `${x(d)},${y(v)}`).join(' ')} stroke={s.color} />)}
        {shown.map((s) => {
          const p = s.points.find(([d]) => d === readDay)
          return p && <circle key={s.name} cx={x(p[0])} cy={y(p[1])} r="5" fill={s.color} />
        })}
      </svg>
    </figure>
  )
}
