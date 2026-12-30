import { useCallback, useEffect, useRef, useState } from 'react'
import { plain, tick } from './api.js'
import CityCanvas from './city/CityCanvas.jsx'
import FeedPanel from './components/FeedPanel.jsx'
import GodModePanel from './components/GodModePanel.jsx'
import OpinionsPanel from './components/OpinionsPanel.jsx'
import PeoplePanel from './components/PeoplePanel.jsx'
import Recordings, { source, when } from './components/Recordings.jsx'
import StatsScreen from './components/StatsScreen.jsx'
import WardsPanel from './components/WardsPanel.jsx'
import { VIEWS, viewGradient } from './format.js'
import { useWorld } from './useWorld.js'

const TABS = ['God Mode', 'Opinions', 'People', 'Wards', 'Feed']
const PAUSE = { '1': 4000, '2': 1500, '4': 300 } // gap between days, on top of thinking time
const LIGHTS = { auto: 'Auto light', day: 'Day', night: 'Night' }

export default function App() {
  const { state: world, dispatch, refresh, openRecording, goLive } = useWorld()
  const [tab, setTab] = useState('God Mode')
  const [view, setView] = useState('city')
  const [light, setLight] = useState('auto')
  const [selected, setSelected] = useState(null)
  const [ward, setWard] = useState(null)
  const [follow, setFollow] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [busy, setBusy] = useState(false)
  const [speed, setSpeed] = useState('2')
  const [error, setError] = useState('')
  const [screen, setScreen] = useState('city')
  const [wide, setWide] = useState(false)
  const [picking, setPicking] = useState(false)
  const [replay, setReplay] = useState(null) // { rec, at }: the recording and the next message to show
  const city = useRef(null)
  const inFlight = useRef(false)

  const liveStep = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      dispatch({ type: 'tick', ...(await tick()) })
    } catch (e) {
      setPlaying(false)
      setError(`The day could not run: ${e.message}`)
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }, [dispatch])

  const total = replay?.rec.messages.length ?? 0
  const ended = replay !== null && replay.at >= total
  const replayStep = useCallback(() => {
    if (!replay || replay.at >= replay.rec.messages.length) return
    dispatch(replay.rec.messages[replay.at])
    setReplay({ ...replay, at: replay.at + 1 })
  }, [replay, dispatch])
  const step = replay ? replayStep : liveStep

  // Play runs one day, waits, then runs the next, so slow models never pile up requests.
  useEffect(() => {
    if (!playing || busy) return
    if (ended) { setPlaying(false); return }
    const id = setTimeout(step, PAUSE[speed])
    return () => clearTimeout(id)
  }, [playing, busy, speed, step, ended])

  const startReplay = (rec) => {
    setPlaying(false)
    setPicking(false)
    setError('')
    setSelected(null)
    setFollow(false)
    openRecording(rec)
    setReplay({ rec, at: 1 })
  }
  const skipToEnd = () => {
    setPlaying(false)
    replay.rec.messages.slice(replay.at).forEach(dispatch)
    setReplay({ ...replay, at: total })
  }
  const backToLive = async () => {
    setPlaying(false)
    setReplay(null)
    setSelected(null)
    setFollow(false)
    try { await goLive() } catch (e) { setError(`Could not go back to the live city: ${e.message}`) }
  }

  const openCitizen = (id) => { setSelected(id); setTab('People') }
  const showCity = () => { setScreen('city'); setWide(false) }
  const openWard = (name) => { setWard(name); setTab('Wards') }
  const flash = useCallback((id) => dispatch({ type: 'flash-done', id }), [dispatch])

  if (!world.loaded) {
    return (
      <div className="splash">
        <h1>Namma <span>Matrix</span></h1>
        <p>Waiting for the city to wake up…</p>
        <p className="muted">If this stays here, start the backend from the <code>backend</code> folder:</p>
        <pre>uvicorn app.main:app --port 8001</pre>
      </div>
    )
  }

  const last = world.lastTick
  const news = world.news
  let status = `${world.llm?.provider === 'mock' ? 'Offline rules, no AI model' : world.llm?.agent_model ?? ''}`
  if (ended) status = 'End of the recording'
  else if (busy) status = 'Citizens are thinking…'
  else if (last?.unanswered) status = `${last.unanswered} of ${last.thinkers} citizens got no answer`
  else if (last) status = last.thinkers ? `${last.thinkers} citizens reacted${last.seconds >= 0.1 ? ` in ${last.seconds.toFixed(1)}s` : ''}` : 'Quiet day, nobody spoke'

  const answered = busy ? Object.values(world.speech).filter((s) => s.tick === world.tick + 1).length : 0
  const problem = error || (!busy && last?.error ? `${last.unanswered} of ${last.thinkers} citizens could not think on day ${last.tick}. ${plain(last.error)}` : '')

  return (
    <div className="app">
      <header>
        <h1>Namma <span>Matrix</span></h1>
        <div className="day">Day <b>{world.tick}</b></div>
        <div className="controls">
          <button className="primary" onClick={() => { if (!playing) step(); setPlaying(!playing) }} disabled={replay ? ended : !world.connected}>{playing ? 'Pause' : 'Play'}</button>
          <button onClick={step} disabled={playing || busy || (replay ? ended : !world.connected)}>{replay ? 'Next' : 'Next day'}</button>
          <div className="seg" role="group" aria-label="Speed">
            {Object.keys(PAUSE).map((s) => <button key={s} aria-pressed={speed === s} onClick={() => setSpeed(s)}>{s}×</button>)}
          </div>
        </div>
        <div className="seg" role="group" aria-label="Screen">
          <button aria-pressed={screen === 'city'} onClick={() => { setScreen('city'); setWide(false) }}>City</button>
          <button aria-pressed={screen === 'stats'} onClick={() => setScreen('stats')}>Statistics</button>
        </div>
        <button onClick={() => setPicking(true)} disabled={busy || playing}>Recordings</button>
        <div className={`status ${busy ? 'busy' : ''}`} aria-live="polite">{status}</div>
        {world.usage?.cost_usd > 0 && <div className="cost">${world.usage.cost_usd.toFixed(4)} spent</div>}
      </header>

      {picking && <Recordings onOpen={startReplay} onClose={() => setPicking(false)} />}
      {replay && (
        <div className="replay-bar">
          <span><b>Recording</b> Played back from {when(replay.rec.meta.started)}, {source(replay.rec.meta)}. Nothing here is live.</span>
          <button onClick={skipToEnd} disabled={ended}>Skip to the end</button>
          <button onClick={backToLive}>Back to live</button>
        </div>
      )}
      {((!world.connected && !replay) || problem) && (
        <div className="alert" role="alert">{world.connected || replay ? problem : 'Lost the backend. Reconnecting…'}</div>
      )}

      <main className={wide && screen === 'stats' ? 'wide' : ''}>
        <section className="stage">
          <CityCanvas
            ref={city} world={world} view={view} light={light} hidden={screen === 'stats'} selectedId={selected} follow={follow}
            onCitizen={openCitizen} onWard={openWard} onUserPan={() => setFollow(false)} onFlashDone={flash}
          />
          {screen === 'stats' && <StatsScreen world={world} recording={Boolean(replay)} wide={wide} onWide={setWide} />}
          {news && screen === 'city' && <div className="news" key={news.id}><b>Breaking</b> {news.text}</div>}
          {busy && (
            <div className="thinking"><i /><i /><i /> Day {world.tick + 1}: {answered ? `${answered} citizens have reacted, waiting for the rest` : 'citizens are thinking'}</div>
          )}
          <div className="dock">
            <div className="seg" role="group" aria-label="Map view">
              {Object.entries(VIEWS).map(([k, v]) => <button key={k} aria-pressed={view === k} onClick={() => setView(k)}>{v.label}</button>)}
            </div>
            {VIEWS[view].ends && (
              <div className="legend"><span>{VIEWS[view].ends[0]}</span><i style={{ background: viewGradient(view) }} /><span>{VIEWS[view].ends[1]}</span></div>
            )}
          </div>
          <div className="tools">
            <button onClick={() => { const k = Object.keys(LIGHTS); setLight(k[(k.indexOf(light) + 1) % 3]) }} aria-label={`Lighting: ${LIGHTS[light]}. Change`}>{LIGHTS[light]}</button>
            <button onClick={() => city.current.zoomBy(1.6)} aria-label="Zoom in">+</button>
            <button onClick={() => city.current.zoomBy(1 / 1.6)} aria-label="Zoom out">−</button>
            <button onClick={() => { setFollow(false); city.current.reset() }}>Whole city</button>
          </div>
        </section>

        <aside>
          <nav>
            {TABS.map((t) => <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}
          </nav>
          <div className="panel">
            {/* Kept mounted so a half-typed command or an open preview survives switching tabs. */}
            <div hidden={tab !== 'God Mode'}><GodModePanel world={world} onApplied={liveStep} busyDay={busy} replay={Boolean(replay)} /></div>
            {tab === 'Opinions' && <OpinionsPanel world={world} onCitizen={(id) => { openCitizen(id); showCity(); city.current.flyToCitizen(id) }} />}
            {tab === 'Wards' && <WardsPanel world={world} selected={ward} onLocate={(n) => { setFollow(false); setWard(n); showCity(); city.current.flyToWard(n) }} onLoaded={() => refresh(true)} busy={busy || playing} replay={Boolean(replay)} />}
            {tab === 'People' && (
              <PeoplePanel
                replay={Boolean(replay)} world={world} id={selected} follow={follow}
                onSelect={(id) => { setSelected(id); if (id) { showCity(); city.current.flyToCitizen(id) } else setFollow(false) }}
                onFollow={(on) => { setFollow(on); if (on) { showCity(); city.current.flyToCitizen(selected) } }}
              />
            )}
            {tab === 'Feed' && <FeedPanel world={world} onCitizen={(id) => { openCitizen(id); showCity(); city.current.flyToCitizen(id) }} />}
          </div>
        </aside>
      </main>
    </div>
  )
}
