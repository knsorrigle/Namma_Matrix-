// Pixel people. One 10x14 sprite sheet per citizen, coloured by job, age and gender.

import { newCanvas, shade } from './paint.js'
import { hashString } from './rng.js'

export const SW = 10
export const SH = 14
const SKIN = ['#c68a5e', '#a86e46', '#8d5a38', '#d9a273']
const SECTOR = { it: '#3f7fd0', services: '#e08a1e', retail: '#3a9a62', construction: '#f2c230', manufacturing: '#4b5a94', none: '#efe8d8' }
const SARI = ['#c2356b', '#7b3fa0', '#1f8a7a', '#d9542b', '#2f6fb8', '#c99a1e']

const sheets = new Map()

// Three frames side by side: stand, left step, right step.
export function citizenSheet(c) {
  const key = [c.id, c.gender, c.sector, c.age].join('|')
  if (sheets.has(key)) return sheets.get(key)
  const h = hashString(c.id + c.name)
  const skin = SKIN[h % 4]
  const hair = c.age >= 58 ? '#c9c9c9' : (h >>> 3) % 3 ? '#1f1a1c' : '#38261c'
  const woman = c.gender === 'F'
  const top = woman ? SARI[(h >>> 5) % SARI.length] : SECTOR[c.sector] ?? '#8893a5'
  const helmet = c.sector === 'construction'
  const sheet = newCanvas(SW * 3, SH)
  const g = sheet.getContext('2d')
  for (let f = 0; f < 3; f++) {
    const p = (col, x, y, w = 1, hh = 1) => { g.fillStyle = col; g.fillRect(f * SW + x, y, w, hh) }
    p('#20222c', 2, 0, 6, 6); p('#20222c', 1, 6, 8, 5) // outline
    p(hair, 3, 0, 4, 2); p(hair, 2, 1, 6, 2)
    p(skin, 3, 2, 4, 4); p('#20222c', 3, 3); p('#20222c', 6, 3)
    if (woman) { p(hair, 2, 1, 1, 5); p(hair, 7, 1, 1, 5); p('#d92b3a', 5, 2) }
    if (helmet) { p('#f2a020', 3, 0, 4, 1); p('#f2a020', 2, 1, 6, 1) }
    p(top, 2, 6, 6, 4); p(skin, 1, 8, 1, 2); p(skin, 8, 8, 1, 2); p(shade(top, -0.25), 7, 6, 1, 4)
    if (woman) {
      p(top, 2, 10, 6, 3); p('#ffe08a', 2, 12, 6, 1)
      for (let i = 0; i < 4; i++) p('#ffe08a', 3 + i, 6 + i)
      p(skin, f === 1 ? 2 : 3, 13); p(skin, f === 2 ? 7 : 6, 13)
    } else {
      const legs = f === 0 ? [3, 5] : f === 1 ? [2, 5] : [3, 6]
      for (const x of legs) { p('#343a4c', x, 10, 2, 3); p('#15161c', x, 13, 2, 1) }
    }
  }
  sheets.set(key, sheet)
  return sheet
}

export function drawEmote(g, action, x, y) {
  const r = (c, a, b, w, h) => { g.fillStyle = c; g.fillRect(x + a, y + b, w, h) }
  if (action === 'complain') { r('#fff', -4, -9, 9, 9); r('#e23b3b', -1, -8, 3, 4); r('#e23b3b', -1, -3, 3, 2) }
  else if (action === 'celebrate') { r('#ffd23f', -1, -9, 3, 9); r('#ffd23f', -4, -6, 9, 3); r('#fff3b0', 0, -6, 1, 3) }
  else if (action === 'move_ward' || action === 'change_job') { r('#6b4226', -1, -9, 4, 2); r('#a9683a', -4, -7, 10, 6); r('#f2c230', 0, -5, 2, 2) }
  else if (action === 'post') { r('#fff', -5, -9, 11, 6); r('#fff', -2, -3, 3, 2); r('#3f7fd0', -3, -7, 7, 1); r('#3f7fd0', -3, -5, 5, 1) }
}
