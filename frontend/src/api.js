// Thin wrappers over the backend in backend/app/main.py. Vite proxies /api and /ws to it.

// The backend passes model errors through as raw text. Say what went wrong and what to do.
export function plain(detail) {
  if (/the parser found nothing/.test(detail)) return 'That did not change anything in the city. Try naming a ward and what happens there.'
  if (!/LLM call|parser LLM failed/.test(detail)) return detail
  if (/failed: 40[13]\b/.test(detail)) return 'The AI service rejected the API key. Check GROQ_API_KEY in backend/.env, then restart the backend.'
  if (/HTTP 429/.test(detail)) return 'The AI service is busy or your free limit is used up. Wait a minute and try again; the free limit also resets daily.'
  if (/failed: 404\b/.test(detail)) return 'The AI model was not found. Check the model name in backend/.env.'
  if (/connect|timed? ?out|failed: *$/i.test(detail)) return 'Could not reach the AI model. Check your internet, or that Ollama is running.'
  return 'The AI model could not answer. Try again; the backend terminal has the details.'
}

async function call(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) {
    let detail = await res.text()
    try { detail = JSON.parse(detail).detail ?? detail } catch { /* plain text */ }
    throw new Error(plain(typeof detail === 'string' ? detail : JSON.stringify(detail)))
  }
  return res.json()
}

export const getState = () => call('GET', '/state')
export const getFeed = (limit = 100) => call('GET', `/feed?limit=${limit}`)
export const getCitizen = (id) => call('GET', `/citizens/${id}`)
export const getStats = () => call('GET', '/stats')
export const getRecordings = () => call('GET', '/recordings')
export const getRecording = (id) => call('GET', `/recordings/${id}`)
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
