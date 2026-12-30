import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { biggestShift, moodColor, moodWord, sentence, strongestView, TOPICS, VIEWS } from '../format.js'
import { generateCity, H, TILE as T, W } from './mapgen.js'
import { newCanvas, paintBorders, paintCity, paintOverlay } from './paint.js'
import { hashString, mulberry32, pick } from './rng.js'
import { citizenSheet, drawEmote, SH, SW } from './sprites.js'

const WW = W * T
const HH = H * T
const BUBBLE_MS = 15000
const EMOTE_MS = 12000
const MAX_BUBBLES = 5
const CANDIDATES = 9 // more than fit, because neighbours' bubbles hide each other
const DAY_MS = 100000 // one cosmetic day/night cycle; simulation days are the ticks
const CAR_COLORS = ['#e8e8ec', '#c23b3b', '#3b6fc2', '#2c2f38', '#d8d2c4', '#8a94a5']
const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

function makeCars(city) {
  const rand = mulberry32(7)
  const cars = []
  const add = (segs, owner, n) => {
    for (let i = 0; i < n && segs.length; i++) {
      const s = pick(rand, segs)
      const type = rand() < 0.28 ? 'auto' : rand() < 0.12 ? 'bus' : 'car'
      cars.push({ s, owner, rank: i / n, t: rand(), dir: rand() < 0.5 ? 1 : -1, type, color: pick(rand, CAR_COLORS), v: 0.8 + rand() * 0.5 })
    }
  }
  for (const name of city.wardNames) add(city.segments.filter((s) => s.owner === name), name, 45)
  add(city.segments.filter((s) => !s.owner), null, 45)
  return cars
}

function drawCar(g, car, x, y, flat, night) {
  const [len, wid] = car.type === 'bus' ? [13, 6] : car.type === 'auto' ? [6, 5] : [8, 5]
  const w = flat ? len : wid, h = flat ? wid : len
  x = Math.round(x - w / 2); y = Math.round(y - h / 2)
  g.fillStyle = 'rgba(10,12,20,0.35)'; g.fillRect(x + 1, y + 2, w, h)
  g.fillStyle = car.type === 'bus' ? '#3f7fd0' : car.type === 'auto' ? '#f2c230' : car.color
  g.fillRect(x, y, w, h)
  g.fillStyle = car.type === 'auto' ? '#2f8f4b' : '#26303f'
  if (flat) g.fillRect(x + (car.dir > 0 ? len - 4 : 2), y + 1, 2, wid - 2)
  else g.fillRect(x + 1, y + (car.dir > 0 ? len - 4 : 2), wid - 2, 2)
  if (night > 0.3) {
    g.fillStyle = '#fff3b0'
    if (flat) g.fillRect(car.dir > 0 ? x + w : x - 2, y + 1, 2, wid - 2)
    else g.fillRect(x + 1, car.dir > 0 ? y + h : y - 2, wid - 2, 2)
  }
}

const CityCanvas = forwardRef(function CityCanvas({ world, view, light, hidden, selectedId, follow, onCitizen, onWard, onUserPan, onFlashDone }, ref) {
  const wrap = useRef(null)
  const canvas = useRef(null)
  const cam = useRef({ x: WW / 2, y: HH / 2, z: 0, to: null })
  const people = useRef(new Map())
  const labelEls = useRef({})
  const bubbleEls = useRef({})
  const hoverEl = useRef(null)
  const [hover, setHover] = useState(null)
  const [now, setNow] = useState(Date.now())

  const wardKey = world.wards.map((w) => w.name).join('|')
  const city = useMemo(() => generateCity(wardKey.split('|')), [wardKey])
  const art = useMemo(() => ({ ...paintCity(city), borders: paintBorders(city), cars: makeCars(city) }), [city])
  const overlay = useMemo(() => {
    const v = VIEWS[view]
    if (!v?.get) return null
    return paintOverlay(city, (name) => { const w = world.wards.find((x) => x.name === name); return w && v.color(v.get(w)) })
  }, [city, view, world.wards])

  // The animation loop reads the newest props from here instead of restarting on each change.
  const live = useRef({})
  live.current = { hidden, world, light, selectedId, follow, city, art, overlay, hover, onFlashDone }

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [])

  const minZoom = () => {
    // Fill the stage when that only trims the countryside; otherwise show the whole map.
    const r = wrap.current.getBoundingClientRect()
    const fit = Math.min(r.width / WW, r.height / HH), fill = Math.max(r.width / WW, r.height / HH)
    return fill / fit < 1.18 ? fill : fit
  }
  const wardSpot = (name) => { const l = city.layout[name]; return [l.cx * T + 8, l.cy * T + 8] }

  useImperativeHandle(ref, () => ({
    flyToWard(name) { const [x, y] = wardSpot(name); cam.current.to = { x, y, z: Math.max(minZoom() * 1.9, 1.3) } },
    flyToCitizen(id) { const p = people.current.get(id); if (p) cam.current.to = { x: p.x, y: p.y, z: 2.6 } },
    zoomBy(k) { const c = cam.current; const base = c.to ?? c; c.to = { x: base.x, y: base.y, z: clamp(base.z * k, minZoom(), 5) } },
    reset() { cam.current.to = { x: WW / 2, y: HH / 2, z: minZoom() } },
  }))

  // Keep a walker for each citizen; a changed ward gives them somewhere new to go.
  useEffect(() => {
    for (const c of Object.values(world.citizens)) {
      const spots = city.walkable[c.ward]
      if (!spots?.length) continue
      let p = people.current.get(c.id)
      if (!p || p.city !== city) {
        const rand = mulberry32(hashString(c.id))
        const l = city.layout[c.ward]
        const near = spots.filter(([x, y]) => Math.hypot(x - l.cx, y - l.cy) < l.r * 0.75)
        const [x, y] = pick(rand, near.length ? near : spots)
        p = { city, rand, x: x * T + 8, y: y * T + 12, tx: x * T + 8, ty: y * T + 12, wait: rand() * 4, ward: c.ward, face: 1 }
        people.current.set(c.id, p)
      } else if (p.ward !== c.ward) {
        const [x, y] = pick(p.rand, spots)
        Object.assign(p, { ward: c.ward, tx: x * T + 8, ty: y * T + 12, wait: 0, moving: true })
      }
    }
    for (const id of people.current.keys()) if (!world.citizens[id]) people.current.delete(id)
  }, [world.citizens, city])

  useEffect(() => {
    const cv = canvas.current
    const g = cv.getContext('2d')
    let raf, last = performance.now()
    let vw = 0, vh = 0, dpr = 1, fitted = 0
    const resize = () => {
      const r = wrap.current.getBoundingClientRect()
      const wasFit = !cam.current.z || Math.abs(cam.current.z - fitted) < 0.001
      vw = r.width; vh = r.height; dpr = window.devicePixelRatio || 1
      cv.width = Math.round(vw * dpr); cv.height = Math.round(vh * dpr)
      fitted = minZoom()
      if (wasFit) cam.current.z = fitted
    }
    const ro = new ResizeObserver(resize)
    ro.observe(wrap.current)
    resize()

    const smog = newCanvas(64, 64)
    { const s = smog.getContext('2d'); const gr = s.createRadialGradient(32, 32, 4, 32, 32, 32); gr.addColorStop(0, 'rgba(150,140,120,1)'); gr.addColorStop(1, 'rgba(150,140,120,0)'); s.fillStyle = gr; s.fillRect(0, 0, 64, 64) }
    const ripples = []
    { const r = mulberry32(3), c = live.current.city; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (c.ground[c.idx(x, y)] === 1 && r() < 0.5) ripples.push([x * T + r() * 10, y * T + 4 + r() * 10, r() * 6]) }

    const frame = (ms) => {
      raf = requestAnimationFrame(frame)
      const dt = Math.min(0.1, (ms - last) / 1000)
      last = ms
      if (live.current.hidden) return // the statistics screen covers the city
      const { world, light, selectedId, follow, city, art, overlay, hover, onFlashDone } = live.current
      const wards = Object.fromEntries(world.wards.map((w) => [w.name, w]))
      const t = ms / 1000, wall = Date.now()
      const sun = Math.sin((ms / DAY_MS) * Math.PI * 2 + 0.6)
      const night = light === 'night' ? 1 : light === 'day' || calm ? 0 : clamp(-sun * 2.2, 0, 1)

      // Citizens walk whether or not they are on screen.
      for (const p of people.current.values()) {
        const dx = p.tx - p.x, dy = p.ty - p.y, d = Math.hypot(dx, dy)
        if (d > 1) {
          const v = (p.moving ? 70 : 13) * dt
          p.x += (dx / d) * Math.min(v, d); p.y += (dy / d) * Math.min(v, d)
          if (Math.abs(dx) > 1) p.face = Math.sign(dx)
          p.walking = true
        } else {
          p.walking = p.moving = false
          p.wait -= dt
          if (p.wait <= 0) {
            const spots = city.walkable[p.ward]
            for (let i = 0; i < 30; i++) {
              const [x, y] = pick(p.rand, spots)
              if (Math.hypot(x * T - p.x, y * T - p.y) < 7 * T) { p.tx = x * T + 8; p.ty = y * T + 12; break }
            }
            p.wait = 1 + p.rand() * 5
          }
        }
      }

      // Camera.
      const c = cam.current
      const target = people.current.get(selectedId)
      if (follow && target && !c.to) { c.x += (target.x - c.x) * Math.min(1, dt * 5); c.y += (target.y - c.y) * Math.min(1, dt * 5) }
      if (c.to) {
        const k = calm ? 1 : 1 - Math.exp(-dt * 7)
        c.x += (c.to.x - c.x) * k; c.y += (c.to.y - c.y) * k; c.z += (c.to.z - c.z) * k
        if (Math.abs(c.to.z - c.z) < 0.002 && Math.hypot(c.to.x - c.x, c.to.y - c.y) < 0.5) { c.z = c.to.z; c.to = null }
      }
      const hw = vw / 2 / c.z, hh = vh / 2 / c.z
      c.x = hw * 2 >= WW ? WW / 2 : clamp(c.x, hw, WW - hw)
      c.y = hh * 2 >= HH ? HH / 2 : clamp(c.y, hh, HH - hh)
      const toScreen = (x, y) => [(x - c.x) * c.z + vw / 2, (y - c.y) * c.z + vh / 2]

      g.setTransform(1, 0, 0, 1, 0, 0)
      g.fillStyle = '#16202b'
      g.fillRect(0, 0, cv.width, cv.height)
      const s = c.z * dpr
      g.setTransform(s, 0, 0, s, Math.round(cv.width / 2 - c.x * s), Math.round(cv.height / 2 - c.y * s))
      // Nearest-neighbour looks right zoomed in; zoomed out it drops pixels and shimmers.
      g.imageSmoothingEnabled = s < 1
      g.imageSmoothingQuality = 'high'
      g.drawImage(art.base, 0, 0)

      g.fillStyle = '#8cc8ea'
      for (const [x, y, o] of ripples) if (Math.sin(t * 1.4 + o) > 0.55) g.fillRect(Math.round(x + Math.sin(t + o) * 2), y, 5, 1)

      // Traffic: the share of cars out, and how slowly they crawl, both follow the ward's number.
      for (const car of art.cars) {
        const tr = car.owner ? wards[car.owner]?.traffic ?? 0.5 : 0.6
        if (car.rank > tr) continue
        const { x0, y0, x1, y1, wide } = car.s
        const flat = y0 === y1, len = (Math.abs(x1 - x0) + Math.abs(y1 - y0)) * T
        if (!calm) car.t += (car.dir * car.v * 52 * (1.15 - tr) * dt) / len
        if (car.t > 1 || car.t < 0) { car.dir *= -1; car.t = clamp(car.t, 0, 1) }
        const along = car.t * len, lane = wide ? (car.dir > 0 ? 20 : 11) : car.dir > 0 ? 11 : 5
        flat ? drawCar(g, car, x0 * T + 8 + along, y0 * T + lane, true, night) : drawCar(g, car, x0 * T + (wide ? 31 - lane : 16 - lane), y0 * T + 8 + along, false, night)
      }

      // Metro trains.
      city.metroLines.forEach(({ points: [[ax, ay], [bx, by]], color }, li) => {
        const flat = ay === by, len = ((flat ? bx - ax : by - ay) - 6) * T
        for (let k = 0; k < 2; k++) {
          const ph = (((calm ? 0 : t * 85) / len + k + li * 0.4) % 2 + 2) % 2
          const pos = (ph < 1 ? ph : 2 - ph) * len
          for (let i = 0; i < 4; i++) {
            const x = flat ? ax * T + pos + i * 23 : ax * T + 3, y = flat ? ay * T + 2 : ay * T + pos + i * 23
            const [w, h] = flat ? [22, 9] : [9, 22]
            g.fillStyle = '#eef1f5'; g.fillRect(x, y, w, h)
            g.fillStyle = color; flat ? g.fillRect(x, y + 6, w, 2) : g.fillRect(x + 6, y, 2, h)
            g.fillStyle = night > 0.3 ? '#ffe9a8' : '#33506b'
            for (let j = 2; j < 20; j += 5) flat ? g.fillRect(x + j, y + 2, 3, 2) : g.fillRect(x + 2, y + j, 2, 3)
          }
        }
      })

      // Cranes go up while a ward has more people or jobs than it started with.
      for (const w of world.wards) {
        const first = world.stats[0]?.wards[w.name]
        if (!first) continue
        const growth = Math.max(w.population / first.population, (w.it_jobs + w.other_jobs) / (first.it_jobs + first.other_jobs)) - 1
        const n = growth > 0.004 ? Math.min(4, Math.ceil(growth * 40)) : 0
        city.craneSlots[w.name].slice(0, n).forEach(([x, y], i) => {
          const px = x * T + 6, py = y * T + 14, swing = calm ? 1 : Math.sin(t * 0.4 + i * 2)
          g.fillStyle = '#c98f1a'; g.fillRect(px, py - 46, 4, 46)
          g.fillStyle = '#f2b632'; for (let k = 0; k < 46; k += 6) g.fillRect(px, py - k - 3, 4, 3)
          g.fillRect(px - 8, py - 48, 12, 3); g.fillRect(px, py - 48, 10 + 24 * Math.abs(swing), 3)
          g.fillStyle = '#4a4e58'; g.fillRect(px - 8, py - 45, 6, 5)
          g.fillStyle = '#e8e8ec'; g.fillRect(px + 8 + 20 * Math.abs(swing), py - 45, 1, 18)
          g.fillStyle = Math.sin(t * 4) > 0 ? '#ff4d4d' : '#7a2020'; g.fillRect(px + 1, py - 51, 2, 2)
        })
      }

      // Smog.
      for (const w of world.wards) {
        const l = city.layout[w.name]
        g.globalAlpha = clamp((w.pollution - 0.25) * 0.6, 0, 0.45)
        for (let i = 0; i < 9; i++) {
          const a = i * 2.4, rr = l.r * T * (0.25 + (i % 3) * 0.24)
          const drift = calm ? 0 : Math.sin(t * 0.08 + i) * 50
          g.drawImage(smog, l.cx * T + Math.cos(a) * rr + drift - 90, l.cy * T + Math.sin(a) * rr * 0.8 - 60, 180, 120)
        }
      }
      g.globalAlpha = 1

      if (night > 0) {
        g.fillStyle = `rgba(14,18,58,${0.54 * night})`
        g.fillRect(0, 0, WW, HH)
        g.globalAlpha = night
        g.drawImage(art.lights, 0, 0)
        g.globalAlpha = 1
      }

      if (overlay) {
        g.imageSmoothingEnabled = false
        g.globalAlpha = 0.66
        g.drawImage(overlay, 0, 0, WW, HH)
        g.globalAlpha = 1
      }
      g.globalAlpha = overlay ? 1 : 0.55
      g.drawImage(art.borders, 0, 0)
      g.globalAlpha = 1

      // Citizens, back to front, with the selected one on top. Zoomed out they are drawn larger so you can still find them.
      g.imageSmoothingEnabled = false
      const k = Math.max(1.35, 1.55 / c.z)
      const sorted = [...people.current.entries()].sort((a, b) => (a[0] === selectedId) - (b[0] === selectedId) || a[1].y - b[1].y)
      for (const [id, p] of sorted) {
        const who = world.citizens[id]
        if (!who) continue
        p.k = k
        const sheet = citizenSheet(who)
        const x = p.x, y = p.y, sel = id === selectedId
        g.save()
        g.translate(x, y)
        g.scale(k, k)
        g.fillStyle = '#14161f'; g.fillRect(-6, -2, 12, 4)
        g.fillStyle = moodColor(who.mood); g.fillRect(-5, -1, 10, 2)
        if (sel) {
          g.fillStyle = '#fff'
          for (const [a, b, w, h] of [[-9, -17, 4, 1], [-9, -17, 1, 4], [5, -17, 4, 1], [8, -17, 1, 4], [-9, 3, 4, 1], [-9, 0, 1, 4], [5, 3, 4, 1], [8, 0, 1, 4]]) g.fillRect(a, b, w, h)
        }
        g.save()
        g.scale(p.face, 1)
        const f = p.walking && !calm ? 1 + (Math.floor(t * (p.moving ? 9 : 5)) % 2) : 0
        g.drawImage(sheet, f * SW, 0, SW, SH, -SW / 2, -SH, SW, SH)
        g.restore()
        const sp = world.speech[id]
        if (sp && wall > sp.at && (wall - sp.at < EMOTE_MS || p.moving)) drawEmote(g, sp.action, 0, -SH - 2 - (calm ? 0 : Math.round(Math.abs(Math.sin(t * 3)) * 2)))
        g.restore()
      }

      // God Mode strikes.
      for (const f of world.flashes) {
        const a = (wall - f.at) / 1800
        if (a >= 1) { onFlashDone(f.id); continue }
        for (const name of f.wards) {
          const l = city.layout[name]
          if (!l) continue
          const x = l.cx * T, y = l.cy * T
          g.strokeStyle = `rgba(255,214,90,${1 - a})`
          g.lineWidth = 10 * (1 - a) + 2
          g.strokeRect(x - a * l.r * T, y - a * l.r * T * 0.85, a * l.r * T * 2, a * l.r * T * 1.7)
          if (a < 0.35 && !calm) {
            const r = mulberry32(Math.floor(a * 20) + hashString(name))
            let bx = x + (r() - 0.5) * 160, top = y - 420
            for (let yy = top; yy < y; yy += 14) {
              const nx = yy > y - 30 ? x : bx + (r() - 0.5) * 36
              g.fillStyle = '#ffd65a'; g.fillRect(Math.min(bx, nx) - 5, yy, Math.abs(nx - bx) + 12, 14)
              g.fillStyle = '#fffbe6'; g.fillRect(Math.min(bx, nx) - 2, yy, Math.abs(nx - bx) + 6, 14)
              bx = nx
            }
          }
        }
      }

      // HTML layers follow the camera.
      const labels = []
      for (const name of city.wardNames) {
        const el = labelEls.current[name]
        if (!el) continue
        const l = city.layout[name]
        const [x, y] = toScreen(l.cx * T, (l.cy - l.r * 0.62) * T)
        const ly = Math.max(y, el.offsetHeight + 6), lw = el.offsetWidth / 2
        el.style.transform = `translate(${Math.round(x - lw)}px, ${Math.round(ly - el.offsetHeight)}px)`
        labels.push([x - lw, ly - el.offsetHeight, x + lw, ly])
      }
      // Each bubble takes the first spot that is free: above or below its owner, centred or
      // leaning to a side. Covering a ward label is allowed when nothing else is.
      const taken = []
      const hits = (list, a, t, w, h) => list.some((b) => a < b[2] + 4 && a + w > b[0] - 4 && t < b[3] + 4 && t + h > b[1] - 4)
      for (const [id, el] of Object.entries(bubbleEls.current)) {
        const p = people.current.get(id)
        if (!el || !p) continue
        const [x, head] = toScreen(p.x, p.y - (SH + 12) * k)
        const [, feet] = toScreen(p.x, p.y + 8 * k)
        const w = el.offsetWidth, h = el.offsetHeight
        let spot = null
        if (taken.length < MAX_BUBBLES && x >= 0 && x <= vw && feet >= 0 && head <= vh) {
          const spots = []
          for (const below of [false, true]) for (const lean of [0.5, 0.12, 0.88]) {
            const top = below ? feet : head - h
            if (top >= 4 && top + h <= vh - 4) spots.push([clamp(x - w * lean, 8, Math.max(8, vw - w - 8)), top, below])
          }
          const free = spots.filter(([a, t]) => !hits(taken, a, t, w, h))
          spot = free.find(([a, t]) => !hits(labels, a, t, w, h)) ?? free[0]
        }
        el.style.visibility = spot ? 'visible' : 'hidden'
        if (!spot) continue
        const [left, top, below] = spot
        taken.push([left, top, left + w, top + h])
        el.classList.toggle('below', below)
        el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
        el.style.setProperty('--tail', `${clamp(x - left, 14, w - 14)}px`)
      }
      if (hoverEl.current && hover) {
        const p = people.current.get(hover)
        if (p) { const [x, y] = toScreen(p.x, p.y + 6 * k); hoverEl.current.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, 0)` }
      }
    }
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); ro.disconnect() }
  }, [city])

  // Pointer input: drag to pan, wheel or pinch to zoom, click to inspect.
  useEffect(() => {
    const el = canvas.current
    const pointers = new Map()
    let moved = 0, pinch = 0
    const local = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top, r.width, r.height] }
    const toWorld = (e) => { const [x, y, w, h] = local(e), c = cam.current; return [(x - w / 2) / c.z + c.x, (y - h / 2) / c.z + c.y] }
    const hit = (e) => {
      const [x, y] = toWorld(e)
      let best = null, bd = Infinity
      for (const [id, p] of people.current) {
        const k = p.k ?? 1, d = Math.hypot(p.x - x, p.y - 7 * k - y)
        if (d < Math.max(11 * k, 14 / cam.current.z) && d < bd) { best = id; bd = d }
      }
      return best
    }
    const zoomAt = (e, factor) => {
      const c = cam.current, [wx, wy] = toWorld(e), [x, y, w, h] = local(e)
      c.to = null
      c.z = clamp(c.z * factor, minZoom(), 5)
      c.x = wx - (x - w / 2) / c.z; c.y = wy - (y - h / 2) / c.z
    }
    const down = (e) => { el.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]); if (pointers.size === 1) moved = 0; pinch = 0 }
    const move = (e) => {
      const prev = pointers.get(e.pointerId)
      if (!prev) { const id = hit(e); el.style.cursor = id ? 'pointer' : 'grab'; setHover(id); return }
      const dx = e.clientX - prev[0], dy = e.clientY - prev[1]
      pointers.set(e.pointerId, [e.clientX, e.clientY])
      moved += Math.abs(dx) + Math.abs(dy)
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1])
        if (pinch) zoomAt({ clientX: (a[0] + b[0]) / 2, clientY: (a[1] + b[1]) / 2 }, d / pinch)
        pinch = d
      } else if (moved > 5) {
        const c = cam.current
        c.to = null; c.x -= dx / c.z; c.y -= dy / c.z
        el.style.cursor = 'grabbing'
        handlers.current.onUserPan()
      }
    }
    const up = (e) => {
      if (!pointers.delete(e.pointerId)) return
      pinch = 0
      el.style.cursor = 'grab'
      if (moved > 5 || e.type === 'pointercancel') return
      const id = hit(e)
      if (id) return handlers.current.onCitizen(id)
      const [x, y] = toWorld(e), tx = Math.floor(x / T), ty = Math.floor(y / T)
      const city = live.current.city
      const r = tx >= 0 && ty >= 0 && tx < W && ty < H ? city.region[city.idx(tx, ty)] : -1
      if (r >= 0 && city.wardNames[r]) handlers.current.onWard(city.wardNames[r])
    }
    const wheel = (e) => { e.preventDefault(); zoomAt(e, Math.exp(-clamp(e.deltaY, -80, 80) * 0.0035)) }
    const leave = () => setHover(null)
    const on = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['pointerleave', leave]]
    on.forEach(([n, f]) => el.addEventListener(n, f))
    el.addEventListener('wheel', wheel, { passive: false })
    return () => { on.forEach(([n, f]) => el.removeEventListener(n, f)); el.removeEventListener('wheel', wheel) }
  }, [])
  const handlers = useRef({})
  handlers.current = { onCitizen, onWard, onUserPan }

  // Selected citizen first, so theirs wins when bubbles would overlap.
  const recent = Object.entries(world.speech)
    .filter(([id, s]) => id !== selectedId && now >= s.at && now - s.at < BUBBLE_MS)
    .sort((a, b) => Number(b[1].post) - Number(a[1].post) || b[1].at - a[1].at)
    .slice(0, CANDIDATES)
    .map(([id, s]) => ({ id, ...s }))
  const chosen = world.citizens[selectedId]
  if (chosen) {
    const s = world.speech[selectedId]
    recent.unshift({ id: selectedId, text: s?.text ?? chosen.thought, post: s?.post, shifts: s?.shifts })
  }
  // Between days, people take turns saying the opinion they hold most strongly.
  if (recent.length < 2) {
    const all = Object.values(world.citizens).filter((c) => c.opinions && c.id !== selectedId)
    const turn = Math.floor(now / 7000)
    for (const step of all.length ? [0, 7, 13] : []) {
      const c = all[(turn * 3 + step) % all.length]
      if (!recent.some((r) => r.id === c.id)) recent.push({ id: c.id, text: sentence(strongestView(c.opinions)[1].why) })
    }
  }
  const v = VIEWS[view]
  const hovered = world.citizens[hover]

  return (
    <div className="city" ref={wrap}>
      <canvas ref={canvas} role="img" aria-label="Pixel-art map of Bengaluru. Every citizen and ward on it is also listed in the side panel." />
      <div className="layer">
        {world.wards.map((w) => (
          <div key={w.name} className="ward-label" ref={(el) => { labelEls.current[w.name] = el }}>
            <i style={{ background: moodColor(w.avg_mood) }} />{w.name}
            {v.get && <b>{v.fmt(v.get(w))}</b>}
          </div>
        ))}
        {hovered && <div className="hover-tag" ref={hoverEl}>{hovered.name} · {moodWord(hovered.mood)}</div>}
        {recent.map((b) => { const shift = biggestShift(b.shifts); return (
          <div key={b.id} className={`bubble ${b.post ? 'post' : 'thought'}`} ref={(el) => { if (el) bubbleEls.current[b.id] = el; else delete bubbleEls.current[b.id] }}>
            <strong>{world.citizens[b.id]?.name}</strong>
            <span>{b.text}</span>
            {shift && <em>{shift[1].by > 0 ? 'Warmer on' : 'Cooler on'} {TOPICS[shift[0]].label.replace(/^[A-Z](?!amma)/, (c) => c.toLowerCase())}</em>}
          </div>
        ) })}
      </div>
    </div>
  )
})

export default CityCanvas
