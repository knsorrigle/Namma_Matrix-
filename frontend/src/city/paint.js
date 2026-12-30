// Paints the generated city once into offscreen canvases: `base` (everything by day) and
// `lights` (windows and street lamps, faded in at night).

import { G, H, TILE as T, W } from './mapgen.js'
import { mulberry32, pick } from './rng.js'

const GRASS = {
  wild: ['#7fae4e', '#76a548', '#89b757'],
  outskirts: ['#86b553', '#7cab4b', '#91bf5e'],
  tech: ['#74b265', '#6aa75c', '#7fbc70'],
  old: ['#5f9e4c', '#569344', '#6aaa56'],
  core: ['#7aa95c', '#709e54', '#85b467'],
}
const WALLS = {
  house: ['#f0b8a0', '#f2d48f', '#a9d8c0', '#a8c8e8', '#e9e0cc', '#e8a5b5', '#c9b6e0'],
  apartment: ['#e8d5b8', '#d9b8a0', '#cfd8dc', '#e6c3a5', '#dcd0e0'],
  highrise: ['#c8ccd4', '#d8c8b0', '#a8b4c4', '#c4a898'],
  tower: ['#3f8fb8', '#3a7ca8', '#4aa8b8', '#5488c8', '#2f6f94'],
}
const SIGNS = ['#ff5d5d', '#ffc145', '#5df2a0', '#7aa8ff', '#ff8ad0']

export function newCanvas(w, h) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

// Lighten (k > 0) or darken (k < 0) a #rrggbb colour.
export function shade(hex, k) {
  const n = parseInt(hex.slice(1), 16)
  const f = (v) => Math.round(k > 0 ? v + (255 - v) * k : v * (1 + k))
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`
}

export function paintCity(city) {
  const base = newCanvas(W * T, H * T)
  const lights = newCanvas(W * T, H * T)
  const g = base.getContext('2d')
  const l = lights.getContext('2d')
  const rand = mulberry32(99)
  const rect = (c, x, y, w, h) => { g.fillStyle = c; g.fillRect(x, y, w, h) }
  const lit = (x, y, w, h, c = '#ffd98a') => { l.fillStyle = c; l.fillRect(x, y, w, h) }
  const at = (x, y) => (x < 0 || y < 0 || x >= W || y >= H ? G.GRASS : city.ground[city.idx(x, y)])
  const styleAt = (x, y) => { const r = city.region[city.idx(x, y)]; return r < 0 ? 'wild' : city.regions[r].style }

  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) paintGround(x, y)

  function paintGround(x, y) {
    const px = x * T, py = y * T, kind = at(x, y)
    const grass = GRASS[styleAt(x, y)]
    const speckle = (colors, n) => { for (let i = 0; i < n; i++) rect(pick(rand, colors), px + Math.floor(rand() * 15), py + Math.floor(rand() * 15), 2, 1) }
    if (kind === G.WATER) {
      rect('#3d8fc4', px, py, T, T)
      speckle(['#4a9dd0', '#3685b8'], 5)
      if (at(x, y - 1) !== G.WATER) rect('#2f77a8', px, py, T, 3)
    } else if (kind === G.SAND) {
      rect('#dcc78c', px, py, T, T)
      speckle(['#cfb97c', '#e6d49e'], 7)
    } else if (kind === G.ROAD) {
      rect('#5a5d68', px, py, T, T)
      speckle(['#555863', '#5f626d'], 4)
      const e = at(x + 1, y) === G.ROAD, w = at(x - 1, y) === G.ROAD, n = at(x, y - 1) === G.ROAD, s = at(x, y + 1) === G.ROAD
      if (!n) rect('#a9a698', px, py, T, 2)
      if (!s) rect('#a9a698', px, py + 14, T, 2)
      if (!w) rect('#a9a698', px, py, 2, T)
      if (!e) rect('#a9a698', px + 14, py, 2, T)
      if (e && w && !n && !s) rect('#d8d2a8', px + 4, py + 7, 7, 1)
      if (n && s && !e && !w) rect('#d8d2a8', px + 7, py + 4, 1, 7)
      // Two-tile avenues get a planted median.
      if (e && w && s && !n && at(x, y + 2) !== G.ROAD) { rect('#c9c4a4', px, py + 14, T, 3); rect('#4f9445', px + 2, py + 14, 9, 2) }
      if (n && s && e && !w && at(x + 2, y) !== G.ROAD) { rect('#c9c4a4', px + 14, py, 3, T); rect('#4f9445', px + 14, py + 2, 2, 9) }
      if ((x * 7 + y * 3) % 11 === 0 && !(e && w && n && s)) {
        const glow = l.createRadialGradient(px + 8, py + 8, 0, px + 8, py + 8, 26)
        glow.addColorStop(0, 'rgba(255,196,104,0.5)'); glow.addColorStop(1, 'rgba(255,196,104,0)')
        l.fillStyle = glow; l.fillRect(px - 18, py - 18, 52, 52)
        lit(px + 1, py + 1, 2, 2, '#fff0c0')
      }
    } else if (kind === G.FIELD) {
      const patch = (Math.floor(x / 4) * 5 + Math.floor(y / 3) * 3) % 4
      const [a, b] = [['#a8b84a', '#8fa23c'], ['#c9b458', '#b39e48'], ['#8a9f45', '#6f8a38'], ['#a5834f', '#90703f']][patch]
      rect(a, px, py, T, T)
      for (let i = 1; i < T; i += 4) rect(b, px, py + i, T, 2)
    } else if (kind === G.DIRT) {
      rect('#b8895a', px, py, T, T)
      speckle(['#a87b4e', '#c69868'], 7)
      for (const [a, b] of [[1, 1], [13, 1], [1, 13], [13, 13]]) rect('#f2ead8', px + a, py + b, 2, 2)
    } else if (kind === G.PLAZA) {
      rect('#c9c0ac', px, py, T, T)
      rect('#bab09a', px, py + 7, T, 1); rect('#bab09a', px + 7, py, 1, T)
    } else {
      const c = kind === G.PARK ? ['#4f9445', '#478a3e', '#5aa04f'] : grass
      rect(c[0], px, py, T, T)
      speckle([c[1], c[2]], 8)
      if (rand() < 0.05) rect(pick(rand, ['#ffe27a', '#ff9ecb', '#ffffff']), px + 3 + Math.floor(rand() * 9), py + 3 + Math.floor(rand() * 9), 2, 2)
    }
  }

  // Everything that stands up, back to front.
  const items = [
    ...city.trees.map((t) => ({ y: t.y + 1, draw: () => paintTree(t) })),
    ...city.buildings.map((b) => ({ y: b.y + b.h, draw: () => paintBuilding(b) })),
  ].sort((a, b) => a.y - b.y)
  for (const i of items) i.draw()

  function paintTree({ x, y, kind, s }) {
    const cx = x * T + 8 + Math.round((s - 0.5) * 4), by = y * T + 14
    rect('rgba(20,30,20,0.25)', cx - 5, by - 1, 11, 3)
    if (kind === 'rock') {
      rect('#8f8a85', cx - 5, by - 6, 11, 7); rect('#aaa49d', cx - 4, by - 8, 8, 4); rect('#75706c', cx - 5, by - 1, 11, 2)
    } else if (kind === 'palm') {
      rect('#8a6a45', cx, by - 13, 2, 13)
      rect('#3f8f45', cx - 6, by - 15, 14, 2); rect('#4fa552', cx - 4, by - 17, 10, 2)
      rect('#3f8f45', cx - 7, by - 13, 3, 3); rect('#3f8f45', cx + 6, by - 13, 3, 3); rect('#a5713a', cx - 1, by - 13, 4, 2)
    } else {
      const r = kind === 'rain' ? 8 : 5 + Math.round(s * 2)
      // Jacaranda and tabebuia: Bengaluru's purple and pink avenue trees.
      const c = s > 0.93 ? '#e07fb0' : s > 0.86 ? '#9b7fd0' : kind === 'rain' ? '#33793a' : '#3f8a42'
      rect('#6b4a30', cx - 1, by - 5, 3, 6)
      rect(shade(c, -0.25), cx - r, by - r - 5, r * 2 + 1, r + 2)
      rect(c, cx - r + 1, by - r * 2 - 2, r * 2 - 1, r + 3)
      rect(shade(c, 0.18), cx - r + 2, by - r * 2 - 1, r, 3)
      rect(shade(c, 0.18), cx + 1, by - r - 3, 3, 2)
    }
  }

  function windows(R, x, y, w, h, { sx = 4, sy = 4, ww = 2, wh = 2, color = '#4d6478', chance = 0.5 } = {}) {
    for (let yy = y + 2; yy + wh <= y + h - 1; yy += sy) for (let xx = x + 2; xx + ww <= x + w - 1; xx += sx) {
      rect(color, xx, yy, ww, wh)
      if (R() < chance) lit(xx, yy, ww, wh, R() < 0.8 ? '#ffd98a' : '#bfe6ff')
    }
  }

  function paintBuilding(b) {
    const R = mulberry32(b.seed)
    const x = b.x * T + 1, w = b.w * T - 2, by = (b.y + b.h) * T - 1
    const depth = b.w === 2 ? 14 : 7
    const box = (wall, roof, h) => {
      const top = by - h - depth
      l.clearRect(x, top, w, h + depth) // nearer buildings hide the lights behind them
      rect('rgba(15,20,35,0.28)', x + w, by - Math.min(h, 14), 4, Math.min(h, 14) + 1)
      rect(roof, x, top, w, depth)
      rect(shade(roof.startsWith('#') ? roof : '#888888', 0.25), x, top, w, 1)
      rect(wall, x, by - h, w, h)
      rect(shade(wall, -0.22), x + w - 2, by - h, 2, h)
      rect(shade(wall, -0.35), x, by - 1, w, 1)
      return { top, wy: by - h }
    }
    if (b.kind === 'house') {
      const h = 8 + Math.floor(R() * 4), tiled = R() < 0.45
      const { top, wy } = box(pick(R, WALLS.house), tiled ? '#c2613f' : '#d8d2c4', h)
      if (tiled) for (let i = 2; i < w; i += 3) rect('#a54e32', x + i, top + 1, 1, depth - 1)
      else { rect('#23262e', x + 9, top - 2, 4, 5); rect('#444955', x + 9, top - 2, 4, 1) } // rooftop water tank
      rect('#6a4028', x + 6, by - 6, 3, 5)
      for (const wx of [2, 10]) { rect('#4d6478', x + wx, wy + 3, 2, 3); if (R() < 0.6) lit(x + wx, wy + 3, 2, 3) }
    } else if (b.kind === 'shop') {
      const c = pick(R, ['#d9483b', '#2f8f5b', '#e08a1e', '#3a6fc4'])
      const { wy } = box('#efe3c8', '#b8ad98', 10)
      for (let i = 0; i < w; i += 2) rect(i % 4 ? '#fff6e0' : c, x + i, wy + 3, 2, 3)
      rect('#5a4632', x + 3, by - 4, 8, 3)
      lit(x + 3, by - 4, 8, 3)
    } else if (b.kind === 'apartment') {
      const h = 18 + Math.floor(R() * 14)
      const { top, wy } = box(pick(R, WALLS.apartment), '#a59a8c', h)
      windows(R, x, wy, w, h, { sy: 5, wh: 3 })
      rect('#23262e', x + 3, top - 2, 4, 5)
    } else if (b.kind === 'highrise' || b.kind === 'tower') {
      const glass = b.kind === 'tower'
      const h = glass ? 24 + Math.floor(R() * 30) : 22 + Math.floor(R() * 18)
      const wall = pick(R, WALLS[b.kind])
      const { top, wy } = box(wall, glass ? '#39424f' : '#8f8a85', h)
      if (glass) {
        for (let yy = wy + 2; yy < by - 2; yy += 3) rect(shade(wall, 0.32), x + 1, yy, w - 3, 1)
        rect(shade(wall, 0.5), x + 3, wy, 1, h)
        for (let yy = wy + 3; yy < by - 2; yy += 3) for (let xx = x + 1; xx < x + w - 3; xx += 3) if (R() < 0.45) lit(xx, yy, 2, 1, '#d5f0ff')
        const s = pick(R, SIGNS)
        rect(s, x + 7, wy + 1, 4, 2); lit(x + 7, wy + 1, 4, 2, s)
      } else windows(R, x, wy, w, h)
      rect('#c4c8ce', x + 9, top + 2, 3, 3)
    } else if (b.kind === 'campus' || b.kind === 'mall') {
      const wall = b.kind === 'campus' ? '#6fa9c4' : '#d9a066', h = 20 + Math.floor(R() * 8)
      const { top, wy } = box(wall, '#5c6673', h)
      for (let yy = wy + 6; yy < by - 5; yy += 5) {
        rect(shade(wall, -0.35), x + 2, yy, w - 5, 3)
        for (let xx = x + 2; xx < x + w - 5; xx += 4) if (R() < 0.6) lit(xx, yy, 3, 3)
      }
      const s = pick(R, SIGNS)
      rect(s, x + 8, wy + 1, 14, 3); lit(x + 8, wy + 1, 14, 3, s)
      rect('#7fb069', x + 3, top + 3, 9, 7); rect('#c4c8ce', x + 18, top + 4, 7, 5) // roof garden and AC
    } else if (b.kind === 'temple') {
      const colors = ['#e8c878', '#d98c5f', '#7fb8a8', '#e8c878', '#d98c5f', '#d4a03c']
      rect('rgba(15,20,35,0.28)', x + w, by - 12, 4, 13)
      rect('#d8c49a', x, by - 10, w, 10)
      colors.forEach((c, i) => {
        const inset = 3 + i * 2
        rect(c, x + inset, by - 16 - i * 6, w - inset * 2, 6)
        rect(shade(c, -0.3), x + inset, by - 11 - i * 6, w - inset * 2, 1)
        for (let xx = x + inset + 1; xx < x + w - inset - 1; xx += 4) rect(shade(c, 0.4), xx, by - 14 - i * 6, 2, 2)
      })
      rect('#ffd700', x + 14, by - 50, 3, 4)
      rect('#4a3020', x + 12, by - 9, 6, 9); lit(x + 12, by - 9, 6, 9)
    }
  }

  // Metro viaduct, above the rooftops.
  for (const { points: [[ax, ay], [bx, by]], color } of city.metroLines) {
    const flat = ay === by
    const len = (flat ? bx - ax : by - ay) * T
    for (let i = 0; i < len; i += T * 2) flat ? rect('#8c9099', ax * T + i, ay * T + 11, 4, 9) : rect('#8c9099', ax * T + 5, ay * T + i, 6, 6)
    if (flat) {
      rect('rgba(15,20,35,0.25)', ax * T, ay * T + 14, len, 4)
      rect('#b4b8c0', ax * T, ay * T + 3, len, 10); rect(color, ax * T, ay * T + 11, len, 2)
      rect('#6d717a', ax * T, ay * T + 5, len, 1); rect('#6d717a', ax * T, ay * T + 8, len, 1)
      l.clearRect(ax * T, ay * T + 3, len, 10)
    } else {
      rect('rgba(15,20,35,0.25)', ax * T + 13, ay * T, 4, len)
      rect('#b4b8c0', ax * T + 3, ay * T, 10, len); rect(color, ax * T + 11, ay * T, 2, len)
      rect('#6d717a', ax * T + 5, ay * T, 1, len); rect('#6d717a', ax * T + 8, ay * T, 1, len)
      l.clearRect(ax * T + 3, ay * T, 10, len)
    }
  }
  for (const s of city.stations) {
    const [w, h] = s.horizontal ? [32, 18] : [18, 32]
    const x = s.x * T + 8 - w / 2, y = s.y * T + 7 - h / 2
    rect('#e9ecf0', x, y, w, h); rect(s.color, x, y, w, 3); rect('#c3c8d0', x, y + h - 3, w, 3)
    rect('#fff', x + w / 2 - 3, y + h / 2 - 3, 6, 6); rect(s.color, x + w / 2 - 2, y + h / 2 - 2, 4, 4)
    lit(x + 2, y + 4, w - 4, 2, '#ffffff')
  }
  return { base, lights }
}

// One pixel per tile, tinted by ward. Drawn scaled up over the city for the data views.
export function paintOverlay(city, colorOf) {
  const c = newCanvas(W, H)
  const g = c.getContext('2d')
  const colors = city.wardNames.map(colorOf)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = city.region[city.idx(x, y)]
    if (r >= 0 && colors[r]) { g.fillStyle = colors[r]; g.fillRect(x, y, 1, 1) }
  }
  return c
}

export function paintBorders(city) {
  const c = newCanvas(W * T, H * T)
  const g = c.getContext('2d')
  g.fillStyle = '#fff6d8'
  const sim = (r) => r >= 0 && r < city.wardNames.length
  const reg = (x, y) => (x >= W || y >= H ? -1 : city.region[city.idx(x, y)])
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const a = reg(x, y), e = reg(x + 1, y), s = reg(x, y + 1)
    if (a !== e && (sim(a) || sim(e))) for (let i = 1; i < T; i += 6) g.fillRect((x + 1) * T - 1, y * T + i, 2, 4)
    if (a !== s && (sim(a) || sim(s))) for (let i = 1; i < T; i += 6) g.fillRect(x * T + i, (y + 1) * T - 1, 4, 2)
  }
  return c
}
