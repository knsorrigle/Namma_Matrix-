// Thin wrappers over the backend in backend/app/main.py. Vite proxies /api and /ws to it.

async function call(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    let detail = await res.text()
    try { detail = JSON.parse(detail).detail ?? detail } catch { /* plain text */ }
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail))
  }
  return res.json()
}

export const getState = () => call('GET', '/state')
export const getFeed = (limit = 100) => call('GET', `/feed?limit=${limit}`)
export const getCitizen = (id) => call('GET', `/citizens/${id}`)
export const tick = () => call('POST', '/tick')
export const previewGodMode = (command) => call('POST', '/godmode', { command })
export const applyGodMode = (previewId) => call('POST', '/godmode/apply', { preview_id: previewId })
export const saveSnapshot = (name) => call('POST', '/snapshot/save', { name })
export const loadSnapshot = (name) => call('POST', '/snapshot/load', { name })

// Opens the live stream and reconnects if the backend restarts.
export function connect(onMessage, onStatus) {
  let ws
  let closed = false
  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws'
    ws = new WebSocket(`${proto}://${location.host}/ws`)
    ws.onopen = () => onStatus(true)
    ws.onmessage = (e) => onMessage(JSON.parse(e.data))
    ws.onclose = () => {
      onStatus(false)
      if (!closed) setTimeout(open, 1500)
    }
  }
  open()
  return () => {
    closed = true
    ws?.close()
  }
}
