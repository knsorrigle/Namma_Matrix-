// Procedural pixel-art Bengaluru. Not a real map: a stylised city where each simulated ward
// sits roughly where it is in the real city (Yelahanka north, Whitefield east, Jayanagar south)
// around an unsimulated city centre, with lakes, a metro cross and an outer ring road.

import { makeNoise, mulberry32, pick } from './rng.js'

export const TILE = 16
export const W = 112
export const H = 84

export const G = { GRASS: 0, WATER: 1, ROAD: 2, FIELD: 3, DIRT: 4, PARK: 5, SAND: 6, PLAZA: 7 }

// Where each ward goes and how it is built. Unknown wards get the next free slot.
export const LAYOUT = {
  Yelahanka: { cx: 30, cy: 19, r: 21, style: 'outskirts' },
  Whitefield: { cx: 89, cy: 43, r: 21, style: 'tech' },
  Jayanagar: { cx: 34, cy: 66, r: 19, style: 'old' },
}
const SPARE_SLOTS = [
  { cx: 86, cy: 10, r: 15, style: 'outskirts' },
  { cx: 88, cy: 72, r: 11, style: 'tech' },
  { cx: 12, cy: 43, r: 11, style: 'old' },
]
const CORE = { name: '__core', cx: 58, cy: 43, r: 13, style: 'core' }

const LAKES = [
  [19, 13, 5.5, 3.5], [46, 23, 4, 2.6], [65, 36, 2.8, 2], [99, 59, 6, 3.6], [78, 61, 5, 3], [50, 71, 3.5, 2.6], [8, 70, 4, 3], [80, 13, 4, 2.6],
]

export function layoutFor(wardNames) {
  const out = {}
  let spare = 0
  for (const name of wardNames) {
    out[name] = LAYOUT[name] ?? SPARE_SLOTS[spare++ % SPARE_SLOTS.length]
  }
  return out
}

export function generateCity(wardNames, seed = 20260) {
  const rand = mulberry32(seed)
  const noise = makeNoise(seed)
  const layout = layoutFor(wardNames)
  const regions = [...wardNames.map((name) => ({ name, ...layout[name] })), CORE]

  const N = W * H
  const ground = new Uint8Array(N)
  const region = new Int16Array(N).fill(-1) // index into regions, -1 = countryside
  const occupied = new Uint8Array(N)
  const metro = new Uint8Array(N)
  const idx = (x, y) => y * W + x
  const inside = (x, y) => x >= 0 && y >= 0 && x < W && y < H

  // 1. Regions: nearest centre with a noisy edge.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let best = -1, bestD = 0
      regions.forEach((r, i) => {
        const d = Math.hypot(x - r.cx, (y - r.cy) * 1.15) - r.r + noise(x / 7, y / 7) * 5
        if (d < 0 && (best < 0 || d < bestD)) { best = i; bestD = d }
      })
      region[idx(x, y)] = best
    }
  }

  // 2. Lakes, with a sandy shore.
  for (const [lx, ly, rx, ry] of LAKES) {
    for (let y = Math.floor(ly - ry - 2); y <= ly + ry + 2; y++) {
      for (let x = Math.floor(lx - rx - 2); x <= lx + rx + 2; x++) {
        if (!inside(x, y)) continue
        const d = Math.hypot((x - lx) / rx, (y - ly) / ry) + noise(x / 3 + 50, y / 3) * 0.25
        if (d < 1) ground[idx(x, y)] = G.WATER
      }
    }
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (ground[idx(x, y)] !== G.GRASS) continue
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (inside(x + dx, y + dy) && ground[idx(x + dx, y + dy)] === G.WATER) { ground[idx(x, y)] = G.SAND; break }
    }
  }

  // 3. Roads. Segments are kept for the traffic.
  const segments = []
  const setRoad = (x, y) => {
    if (!inside(x, y)) return false
    const g = ground[idx(x, y)]
    if (g === G.WATER) return false
    ground[idx(x, y)] = G.ROAD
    return true
  }
  // An axis-aligned run; breaks at water so cars never drive across a lake.
  const run = (x0, y0, x1, y1, owner, wide = false) => {
    const dx = Math.sign(x1 - x0), dy = Math.sign(y1 - y0)
    let x = x0, y = y0, start = null
    const close = (ex, ey) => {
      if (start && (Math.abs(ex - start[0]) + Math.abs(ey - start[1]) >= 3)) segments.push({ x0: start[0], y0: start[1], x1: ex, y1: ey, owner, wide })
      start = null
    }
    let px = x, py = y
    for (;;) {
      const ok = setRoad(x, y) && (!wide || (dx ? setRoad(x, y + 1) : setRoad(x + 1, y)) || true)
      if (ok && !start) start = [x, y]
      if (!ok) close(px, py)
      px = x; py = y
      if (x === x1 && y === y1) break
      x += dx; y += dy
    }
    close(px, py)
  }
  const path = (points, owner, wide = true) => {
    for (let i = 0; i < points.length - 1; i++) run(...points[i], ...points[i + 1], owner, wide)
  }

  // Local street grids first, so arterials paint over them.
  regions.forEach((r, ri) => {
    const spacing = { old: 6, tech: 8, outskirts: 9, core: 5 }[r.style]
    const skip = { old: 0, tech: 0.15, outskirts: 0.45, core: 0 }[r.style]
    const x0 = Math.max(1, r.cx - r.r - 6), x1 = Math.min(W - 2, r.cx + r.r + 6)
    const y0 = Math.max(1, r.cy - r.r - 6), y1 = Math.min(H - 2, r.cy + r.r + 6)
    const owner = ri < wardNames.length ? r.name : null
    const lineRuns = (horizontal, k) => {
      // Mark contiguous stretches of this region along one grid line.
      let s = null
      const lim = horizontal ? x1 : y1
      for (let t = horizontal ? x0 : y0; t <= lim + 1; t++) {
        const x = horizontal ? t : k, y = horizontal ? k : t
        const ok = t <= lim && inside(x, y) && region[idx(x, y)] === ri && ground[idx(x, y)] !== G.WATER
        if (ok && s === null) s = t
        if (!ok && s !== null) {
          if (t - 1 - s >= 3 && rand() >= skip) horizontal ? run(s, k, t - 1, k, owner) : run(k, s, k, t - 1, owner)
          s = null
        }
      }
    }
    for (let k = y0 + ((r.cy - y0) % spacing); k <= y1; k += spacing) lineRuns(true, k)
    for (let k = x0 + ((r.cx - x0) % spacing); k <= x1; k += spacing) lineRuns(false, k)
  })

  // Arterials from the centre to each ward, and the outer ring road.
  path([[1, 43], [W - 2, 43]], null)
  path([[58, 43], [58, 28], [30, 28], [30, 1]], null)
  path([[58, 43], [58, 60], [34, 60], [34, H - 2]], null)
  path([[20, 6], [97, 6], [97, 8], [100, 8], [100, 11], [102, 11], [102, 72], [100, 72], [100, 75], [97, 75], [97, 77], [18, 77], [18, 75], [15, 75], [15, 72], [12, 72], [12, 11], [15, 11], [15, 8], [18, 8], [18, 6], [20, 6]], null)
  wardNames.forEach((name) => {
    const l = layout[name]
    if (!LAYOUT[name]) path([[CORE.cx, CORE.cy], [l.cx, CORE.cy], [l.cx, l.cy]], null)
  })

  // 4. Metro: purple line east-west, green line north-south, on pillars above everything.
  const metroLines = [
    { color: '#8e44ad', points: [[3, 39], [W - 4, 39]] },
    { color: '#27ae60', points: [[52, 3], [52, H - 4]] },
  ]
  const stations = []
  for (const line of metroLines) {
    const [[ax, ay], [bx, by]] = line.points
    const len = Math.abs(bx - ax) + Math.abs(by - ay)
    for (let t = 0; t <= len; t++) {
      const x = ax + Math.sign(bx - ax) * t, y = ay + Math.sign(by - ay) * t
      metro[idx(x, y)] = 1
      if (t % 13 === 6) stations.push({ x, y, color: line.color, horizontal: ay === by })
    }
  }

  // 5. Buildings, trees and fields.
  const buildings = []
  const trees = []
  const nearRoad = (x, y, d = 1) => {
    for (let yy = y - d; yy <= y + d; yy++) for (let xx = x - d; xx <= x + d; xx++) {
      if (inside(xx, yy) && ground[idx(xx, yy)] === G.ROAD) return true
    }
    return false
  }
  const free = (x, y, w, h) => {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) {
      if (!inside(xx, yy) || occupied[idx(xx, yy)] || metro[idx(xx, yy)]) return false
      const g = ground[idx(xx, yy)]
      if (g !== G.GRASS) return false
    }
    return true
  }
  const claim = (x, y, w, h, kind = 1) => {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) occupied[idx(xx, yy)] = kind
  }
  const place = (x, y, w, h, kind, extra = {}) => {
    claim(x, y, w, h)
    buildings.push({ x, y, w, h, kind, seed: Math.floor(rand() * 1e9), region: region[idx(x, y)], ...extra })
  }
  const order = []
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) order.push([x, y])
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]] }

  const temples = {}
  for (const [x, y] of order) {
    const ri = region[idx(x, y)]
    const style = ri >= 0 ? regions[ri].style : 'wild'
    if (!free(x, y, 1, 1)) continue
    const road = nearRoad(x, y)
    const dist = ri >= 0 ? Math.hypot(x - regions[ri].cx, y - regions[ri].cy) / regions[ri].r : 1
    const r = rand()
    if (style === 'tech') {
      if (road && r < 0.16 && free(x, y, 2, 2)) place(x, y, 2, 2, 'campus')
      else if (road && r < 0.62 - dist * 0.25) place(x, y, 1, 1, rand() < 0.55 + (1 - dist) * 0.3 ? 'tower' : 'apartment')
      else if (r < 0.75) trees.push({ x, y, kind: 'round', s: rand() }), claim(x, y, 1, 1, 2)
    } else if (style === 'old') {
      if (road && !temples[ri] && dist < 0.6 && free(x, y, 2, 2) && r < 0.05) { place(x, y, 2, 2, 'temple'); temples[ri] = true }
      else if (road && r < 0.72) place(x, y, 1, 1, rand() < 0.2 ? 'shop' : 'house')
      else if (!road && r < 0.5) { ground[idx(x, y)] = G.PARK; trees.push({ x, y, kind: 'rain', s: rand() }); claim(x, y, 1, 1, 2) }
      else if (road && r < 0.95) trees.push({ x, y, kind: 'round', s: rand() }), claim(x, y, 1, 1, 2)
    } else if (style === 'outskirts') {
      if (road && r < 0.33) place(x, y, 1, 1, rand() < 0.15 ? 'apartment' : rand() < 0.25 ? 'shop' : 'house')
      else if (!road && r < 0.45 + noise(x / 5, y / 5) * 0.3) ground[idx(x, y)] = G.FIELD
      else if (road && r < 0.5) ground[idx(x, y)] = G.DIRT // a new layout plot
      else if (r < 0.62) trees.push({ x, y, kind: rand() < 0.5 ? 'palm' : 'round', s: rand() }), claim(x, y, 1, 1, 2)
    } else if (style === 'core') {
      if (road && r < 0.12 && free(x, y, 2, 2)) place(x, y, 2, 2, 'mall')
      else if (road && r < 0.85) place(x, y, 1, 1, pick(rand, ['highrise', 'highrise', 'apartment', 'shop']))
      else if (r < 0.95) { ground[idx(x, y)] = G.PLAZA }
    } else {
      // Countryside: fields, groves, granite boulders.
      const n = noise(x / 6 + 100, y / 6)
      if (n > 0.15) ground[idx(x, y)] = G.FIELD
      else if (n < -0.25 && r < 0.6) trees.push({ x, y, kind: rand() < 0.3 ? 'palm' : 'round', s: rand() }), claim(x, y, 1, 1, 2)
      else if (r < 0.03) trees.push({ x, y, kind: 'rock', s: rand() }), claim(x, y, 1, 1, 2)
      else if (road && r < 0.12) place(x, y, 1, 1, 'house')
    }
  }

  // 6. Where citizens may stand, per ward (roads and open ground, not water or rooftops).
  const walkable = {}
  const craneSlots = {}
  wardNames.forEach((name, ri) => {
    walkable[name] = []
    craneSlots[name] = []
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = idx(x, y)
      if (region[i] !== ri) continue
      const g = ground[i]
      if (g === G.WATER || occupied[i] === 1) continue
      if (g === G.ROAD || g === G.PLAZA || g === G.PARK || (g === G.GRASS && rand() < 0.4)) walkable[name].push([x, y])
      if (g === G.DIRT && craneSlots[name].length < 6 && y > 5 && rand() < 0.3) craneSlots[name].push([x, y])
    }
    // Wards with no free plots put cranes on open grass near the centre.
    if (!craneSlots[name].length) {
      const l = layout[name]
      for (const [x, y] of walkable[name]) if (ground[idx(x, y)] === G.GRASS && Math.hypot(x - l.cx, y - l.cy) < l.r * 0.7 && craneSlots[name].length < 4) craneSlots[name].push([x, y])
    }
  })

  return { W, H, TILE, ground, region, regions, wardNames, layout, occupied, metro, metroLines, stations, segments, buildings, trees, walkable, craneSlots, idx }
}
