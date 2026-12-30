// Small seeded random helpers, so the city looks the same on every machine.

export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function hashString(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

// Smooth 2D value noise in roughly [-1, 1].
export function makeNoise(seed) {
  const rand = mulberry32(seed)
  const size = 256
  const perm = new Uint8Array(size * 2)
  const vals = new Float32Array(size)
  for (let i = 0; i < size; i++) { perm[i] = i; vals[i] = rand() * 2 - 1 }
  for (let i = size - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]] }
  for (let i = 0; i < size; i++) perm[i + size] = perm[i]
  const v = (x, y) => vals[perm[(perm[x & 255] + y) & 255]]
  const fade = (t) => t * t * (3 - 2 * t)
  const lerp = (a, b, t) => a + (b - a) * t
  const n = (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y)
    const xf = fade(x - xi), yf = fade(y - yi)
    return lerp(lerp(v(xi, yi), v(xi + 1, yi), xf), lerp(v(xi, yi + 1), v(xi + 1, yi + 1), xf), yf)
  }
  return (x, y) => 0.65 * n(x, y) + 0.35 * n(x * 2.1 + 17, y * 2.1 + 31)
}

export const pick = (rand, list) => list[Math.floor(rand() * list.length)]
