import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type {
  ActionResult,
  AppSettings,
  AttentionItem,
  NotchDragState,
  OrcaSnapshot,
  PromptOption,
  WorkingItem
} from '@shared/types'
import { playSound } from './sound'

const EMPTY_SNAPSHOT: OrcaSnapshot = {
  connection: 'connected',
  orcaVisible: null,
  items: [],
  working: [],
  workingCount: 0,
  agentCount: 0,
  color: 'grey',
  bridge: false,
  updatedAt: 0
}

const DEFAULT_SETTINGS: AppSettings = {
  position: { displayId: null, edge: 'top', offset: 0.5 },
  launchAtLogin: false,
  sound: true,
  alwaysShow: false,
  remind: true,
  followCursor: true
}

/** Pointer travel before a press on the pill becomes a drag instead of a click. */
const DRAG_THRESHOLD_PX = 3
/** Must match the open/close transition in styles.css. */
const PANEL_TRANSITION_MS = 240
/** Absorb one-frame boundary noise as the clipped hit region changes shape. */
const HOVER_LEAVE_GRACE_MS = 48
/** How long the pill's contents stay hidden while it turns onto a perpendicular edge. */
const TURN_FADE_MS = 180
/** Must match --max-panel in styles.css. */
const MAX_PANEL_HEIGHT = 520

/** Live gesture bookkeeping. Refs only: none of this should re-render the tree. */
interface PillGesture {
  pointerId: number
  origin: { x: number; y: number }
  /** Cursor offset from the pill's centre when the press landed. */
  grab: { x: number; y: number }
  latest: { x: number; y: number }
  started: boolean
  frame: number | null
}

function pillLabel(snapshot: OrcaSnapshot): string {
  if (snapshot.connection === 'cli-missing') return 'Orca not found'
  if (snapshot.connection === 'not-running') return 'Orca is closed'
  if (snapshot.connection === 'error') return 'Cannot reach Orca'
  const count = (kind: AttentionItem['kind']): number =>
    snapshot.items.filter((item) => item.kind === kind).length
  const needsYou = count('needs-you')
  if (needsYou > 0) return needsYou === 1 ? 'Needs you' : `${needsYou} need you`
  const failed = count('failed')
  if (failed > 0) return failed === 1 ? 'Failed' : `${failed} failed`
  const ready = count('ready')
  if (ready > 0) return ready === 1 ? 'Ready' : `${ready} ready`
  if (snapshot.workingCount > 0) return 'Working'
  return 'All quiet'
}

function age(since: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - since) / 1000))
  if (seconds < 45) return 'now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`
}

/** Orca's agent ids are lowercase; anything unrecognised is shown as it comes. */
function agentName(agent: string): string {
  if (agent === 'claude') return 'Claude'
  if (agent === 'codex') return 'Codex'
  return agent
}

function Card({
  item,
  now,
  onOpened
}: {
  item: AttentionItem
  now: number
  onOpened: () => void
}): React.JSX.Element {
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // A new menu means the old complaint is about something that is gone.
  const signature = item.menu?.signature
  useEffect(() => setNotice(null), [signature])

  const run = useCallback(
    async (id: string, action: () => Promise<ActionResult>, onOk?: () => void) => {
      if (busy) return
      setBusy(id)
      setNotice(null)
      try {
        const result = await action()
        if (result.ok) onOk?.()
        else setNotice(result.message)
      } catch {
        setNotice('Notch could not reach Orca.')
      } finally {
        setBusy(null)
      }
    },
    [busy]
  )

  const open = (): void => void run('open', () => window.notch.openItem(item.paneKey), onOpened)

  const choose = (option: PromptOption): void => {
    if (!item.menu) return
    // Its answer has to be typed, and only the terminal has somewhere to type.
    if (option.needsTyping) return open()
    void run(`option-${option.key}`, () =>
      window.notch.answer(item.paneKey, option.key, item.menu!.signature)
    )
  }

  const menu = item.menu
  return (
    <article className={`card ${item.kind}`}>
      <button type="button" className="card-head" onClick={open} title="Open in Orca">
        <span className="dot" />
        <span className="card-where">
          <strong>{item.workspace}</strong>
          {item.repo && item.repo !== item.workspace && <span>{item.repo}</span>}
        </span>
        <span className="card-age">{agentName(item.agent)} · {age(item.since, now)}</span>
        {item.title && <span className="card-title">{item.title}</span>}
        {(menu?.question || item.detail) && (
          <span className="card-detail">{menu?.question || item.detail}</span>
        )}
      </button>

      {item.kind === 'needs-you' && menu && (
        <div className="options">
          {[...menu.context, ...menu.details].map((line, index) => (
            // The command or file being decided on. One line each, cut short:
            // the terminal is one click away for anyone who needs all of it.
            <p key={index} className="options-context" title={line}>{line}</p>
          ))}
          {menu.options.map((option) => (
            <button
              key={option.key}
              type="button"
              className={[
                'option',
                option.checked ? 'checked' : '',
                option.needsTyping ? 'typing' : ''
              ].filter(Boolean).join(' ')}
              disabled={busy !== null}
              aria-busy={busy === `option-${option.key}`}
              onClick={() => choose(option)}
            >
              <kbd>{menu.multi ? (option.checked ? '✓' : '') : option.key}</kbd>
              <span className="option-text">
                <span className="option-label">{option.label}</span>
                {option.description && <small>{option.description}</small>}
              </span>
              {option.needsTyping && <span className="option-hint">in Orca ↗</span>}
            </button>
          ))}
          {menu.canAdvance && (
            <button
              type="button"
              className="option advance"
              disabled={busy !== null}
              onClick={() =>
                void run('advance', () => window.notch.advance(item.paneKey, menu.signature))
              }
            >
              <kbd>→</kbd>
              <span className="option-text"><span className="option-label">Next</span></span>
            </button>
          )}
        </div>
      )}
      {item.kind === 'needs-you' && item.menuState === 'loading' && (
        <p className="card-note">Reading the prompt…</p>
      )}

      {notice && <p className="card-note warn" role="status">{notice}</p>}

      <footer className="card-actions">
        <button type="button" className="link" disabled={busy !== null} onClick={open}>
          Open in Orca ↗
        </button>
        {item.kind !== 'needs-you' && (
          <button
            type="button"
            className="link dim"
            onClick={() => window.notch.dismissItem(item.paneKey)}
          >
            Dismiss
          </button>
        )}
      </footer>
    </article>
  )
}

/** One agent that is mid-turn. Clicking it goes to its terminal, same as a card. */
function WorkingRow({
  item,
  now,
  onOpen
}: {
  item: WorkingItem
  now: number
  onOpen: (paneKey: string) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="working-row"
      title="Open in Orca"
      onClick={() => onOpen(item.paneKey)}
    >
      <span className="dot" />
      <span className="card-where">
        <strong>{item.workspace}</strong>
        {item.title && <span>{item.title}</span>}
      </span>
      <span className="card-age">{agentName(item.agent)} · {age(item.since, now)}</span>
      {item.activity && <span className="working-activity">{item.activity}</span>}
    </button>
  )
}

export function App(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<OrcaSnapshot>(EMPTY_SNAPSHOT)
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS)
  const [expanded, setExpanded] = useState(false)
  const [drag, setDrag] = useState<NotchDragState | null>(null)
  const [turn, setTurn] = useState(0)
  const [turning, setTurning] = useState(false)
  const [flash, setFlash] = useState<{ id: number; color: 'red' | 'violet' | 'green' } | null>(
    null
  )
  const [panelHeight, setPanelHeight] = useState(120)
  const [now, setNow] = useState(() => Date.now())

  const dragging = drag?.active ?? false
  // The panel rides along collapsed: the pill is the only part a drag is about.
  const open = !dragging && expanded
  // While dragging the notch must keep receiving pointer events even though it
  // is collapsed, or the native window would go click-through mid-gesture.
  const interactive = open || dragging
  const edge = drag?.edge ?? settings.position.edge
  const upright = edge === 'left' || edge === 'right'

  const interactiveRef = useRef(false)
  const uprightRef = useRef(upright)
  const draggingRef = useRef(dragging)
  const openRef = useRef(open)
  const emptyRef = useRef(true)
  const hoverLeaveTimerRef = useRef<number | null>(null)
  const interactiveReleaseTimerRef = useRef<number | null>(null)
  const turnSequenceRef = useRef(0)
  const gestureRef = useRef<PillGesture | null>(null)
  const panelInnerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let live = true
    let snapshotPushed = false
    let settingsPushed = false
    let dragPushed = false
    const unsubSnapshot = window.notch.onSnapshot((next) => {
      snapshotPushed = true
      setSnapshot(next)
    })
    const unsubSettings = window.notch.onSettings((next) => {
      settingsPushed = true
      setSettings(next)
    })
    // Kept after the gesture ends too: the main process is the authority on
    // which edge the window is parked against, and the resting state carries
    // the offset that places the pill.
    const unsubDrag = window.notch.onDragState((next) => {
      dragPushed = true
      setDrag(next)
    })
    const unsubSound = window.notch.onSound((cue) => {
      playSound(cue.kind)
      // The sound says something happened; the flash says where to look.
      if (!openRef.current) {
        setFlash({
          id: cue.id,
          color: cue.kind === 'ready' ? 'green' : cue.kind === 'failed' ? 'violet' : 'red'
        })
      }
    })
    const unsubExpand = window.notch.onForceExpand(() => setExpanded(true))
    const unsubCollapse = window.notch.onForceCollapse(() => setExpanded(false))
    void window.notch.getDragState().then((next) => {
      if (live && !dragPushed) setDrag(next)
    }).catch((error: unknown) => console.error('[renderer] drag state failed:', error))
    void window.notch.getSnapshot().then((next) => {
      if (live && !snapshotPushed) setSnapshot(next)
    }).catch((error: unknown) => console.error('[renderer] snapshot failed:', error))
    void window.notch.getSettings().then((next) => {
      if (live && !settingsPushed && next) setSettings(next)
    }).catch((error: unknown) => console.error('[renderer] settings failed:', error))
    return () => {
      live = false
      unsubSnapshot(); unsubSettings(); unsubDrag(); unsubSound(); unsubExpand(); unsubCollapse()
    }
  }, [])

  useEffect(() => {
    openRef.current = open
  }, [open])

  useEffect(() => {
    emptyRef.current = snapshot.items.length === 0
  }, [snapshot.items.length])

  const openOrca = useCallback((): void => {
    void window.notch.openOrca().then((result) => {
      if (result.ok) setExpanded(false)
    })
  }, [])

  const openPane = useCallback((paneKey: string): void => {
    void window.notch.openItem(paneKey).then((result) => {
      if (result.ok) setExpanded(false)
    })
  }, [])

  useEffect(() => {
    draggingRef.current = dragging
  }, [dragging])

  useEffect(() => {
    if (!flash) return
    const timer = window.setTimeout(() => setFlash(null), 1320)
    return () => window.clearTimeout(timer)
  }, [flash])

  // Ages are coarse ("now", "3m"), so a slow tick is all they need.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 20_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => setNow(Date.now()), [open, snapshot])

  // The panel is as tall as what is in it. It is measured rather than computed
  // because a card's height depends on how its text happens to wrap.
  useLayoutEffect(() => {
    const element = panelInnerRef.current
    if (!element) return
    const measure = (): void => {
      // One more than the content: the panel's top border is inside its height.
      setPanelHeight(Math.min(MAX_PANEL_HEIGHT, Math.ceil(element.getBoundingClientRect().height) + 1))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  // Turning onto a perpendicular edge squeezes the bar from 276x32 to 32x276
  // while its flex direction flips in one frame, so its contents ride the turn
  // faded out rather than being visibly mangled.
  useEffect(() => {
    if (uprightRef.current === upright) return
    uprightRef.current = upright
    // Only a gesture turns the pill. Adopting an edge on load is not a turn.
    if (!draggingRef.current) return
    turnSequenceRef.current += 1
    setTurn(turnSequenceRef.current)
  }, [upright])

  useEffect(() => {
    if (!turn) return
    setTurning(true)
    const timer = window.setTimeout(() => setTurning(false), TURN_FADE_MS)
    return () => window.clearTimeout(timer)
  }, [turn])

  useEffect(() => {
    if (interactiveReleaseTimerRef.current !== null) {
      window.clearTimeout(interactiveReleaseTimerRef.current)
      interactiveReleaseTimerRef.current = null
    }

    if (interactive) {
      if (!interactiveRef.current) {
        interactiveRef.current = true
        window.notch.setInteractive(true)
      }
      return
    }

    if (!interactiveRef.current) return
    // Changing a transparent BrowserWindow between interactive and
    // click-through makes DWM rebuild its hit-test surface. Keep it interactive
    // until the closing transition is over so that switch cannot steal a frame.
    const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : PANEL_TRANSITION_MS
    interactiveReleaseTimerRef.current = window.setTimeout(() => {
      interactiveReleaseTimerRef.current = null
      interactiveRef.current = false
      window.notch.setInteractive(false)
    }, delay)

    return () => {
      if (interactiveReleaseTimerRef.current !== null) {
        window.clearTimeout(interactiveReleaseTimerRef.current)
        interactiveReleaseTimerRef.current = null
      }
    }
  }, [interactive])

  useEffect(() => () => {
    if (hoverLeaveTimerRef.current !== null) window.clearTimeout(hoverLeaveTimerRef.current)
    if (interactiveReleaseTimerRef.current !== null) {
      window.clearTimeout(interactiveReleaseTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setExpanded(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const onNotchMouseEnter = useCallback((): void => {
    if (hoverLeaveTimerRef.current !== null) {
      window.clearTimeout(hoverLeaveTimerRef.current)
      hoverLeaveTimerRef.current = null
    }
    setExpanded(true)
  }, [])

  const onNotchMouseLeave = useCallback((): void => {
    if (gestureRef.current || hoverLeaveTimerRef.current !== null) return
    const delay = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : HOVER_LEAVE_GRACE_MS
    hoverLeaveTimerRef.current = window.setTimeout(() => {
      hoverLeaveTimerRef.current = null
      if (!gestureRef.current) setExpanded(false)
    }, delay)
  }, [])

  // Cursor samples are coalesced to one per frame: pointermove can fire far
  // faster than the compositor, and every extra sample is a wasted window move.
  const flushGesture = useCallback(() => {
    const gesture = gestureRef.current
    if (!gesture) return
    gesture.frame = null
    window.notch.dragNotch({
      phase: 'move',
      screenX: gesture.latest.x,
      screenY: gesture.latest.y
    })
  }, [])

  const onPillPointerDown = (event: React.PointerEvent<HTMLElement>): void => {
    if (event.button !== 0 || gestureRef.current) return
    const pill = event.currentTarget
    const rect = pill.getBoundingClientRect()
    gestureRef.current = {
      pointerId: event.pointerId,
      origin: { x: event.screenX, y: event.screenY },
      // Where in the pill it was picked up, so the bar does not jump to centre
      // itself under the cursor. The main process clamps this to the collapsed
      // pill, which is narrower than the open one measured here.
      grab: {
        x: event.clientX - (rect.left + rect.width / 2),
        y: event.clientY - (rect.top + rect.height / 2)
      },
      latest: { x: event.screenX, y: event.screenY },
      started: false,
      frame: null
    }
    pill.setPointerCapture(event.pointerId)
  }

  const onPillPointerMove = (event: React.PointerEvent<HTMLElement>): void => {
    const gesture = gestureRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    gesture.latest = { x: event.screenX, y: event.screenY }
    if (!gesture.started) {
      const travelled = Math.hypot(
        event.screenX - gesture.origin.x,
        event.screenY - gesture.origin.y
      )
      // A plain click on the pill must not kick off a move-and-settle round trip.
      if (travelled < DRAG_THRESHOLD_PX) return
      gesture.started = true
      window.notch.dragNotch({
        phase: 'start',
        screenX: event.screenX,
        screenY: event.screenY,
        grabX: gesture.grab.x,
        grabY: gesture.grab.y
      })
      return
    }
    if (gesture.frame === null) {
      gesture.frame = window.requestAnimationFrame(flushGesture)
    }
  }

  const onPillPointerUp = (event: React.PointerEvent<HTMLElement>): void => {
    const gesture = gestureRef.current
    if (!gesture || gesture.pointerId !== event.pointerId) return
    gestureRef.current = null
    if (gesture.frame !== null) window.cancelAnimationFrame(gesture.frame)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (!gesture.started) {
      // A plain click. With cards showing, each card is its own way into Orca;
      // with none, the pill is the only thing there is to click.
      if (emptyRef.current && event.type === 'pointerup') openOrca()
      return
    }
    window.notch.dragNotch({ phase: 'end', screenX: event.screenX, screenY: event.screenY })
  }

  const working = snapshot.workingCount
  const offline = snapshot.connection !== 'connected'
  const status = offline
    ? snapshot.connection === 'cli-missing'
      ? 'Notch needs Orca installed to have anything to watch.'
      : snapshot.connection === 'not-running'
        ? 'Orca is not running.'
        : snapshot.error ?? 'Orca did not answer. Trying again shortly.'
    : null

  return (
    <div
      className={[
        'stage',
        `edge-${edge}`,
        dragging ? 'dragging' : '',
        // Collapsed, the pill is placed from the offset the main process sends;
        // open, the panel reclaims the per-edge alignment so it cannot be
        // pushed off the display by a pill parked at the end of its travel.
        open ? 'panel-open' : '',
        drag?.floating ? 'floating' : '',
        turning ? 'turning' : ''
      ].filter(Boolean).join(' ')}
      style={{
        '--detach': drag?.detach ?? 0,
        '--pill-dx': `${drag?.offsetX ?? 0}px`,
        '--pill-dy': `${drag?.offsetY ?? 0}px`,
        '--pill-width': `${drag?.pillWidth ?? 276}px`,
        '--pill-height': `${drag?.pillHeight ?? 32}px`,
        '--panel-h': `${panelHeight}px`
      } as React.CSSProperties}
    >
      <div className={`notch-wrap ${open ? 'open' : ''}`}>
        {flash && !open && (
          <span key={flash.id} className={`pill-status-flash flash-${flash.color}`} aria-hidden="true" />
        )}
        <div
          className={`notch ${open ? 'open' : ''} status-${snapshot.color}`}
          onMouseEnter={onNotchMouseEnter}
          onMouseLeave={onNotchMouseLeave}
        >
          <div
            className="pill"
            title="Drag to move"
            onPointerDown={onPillPointerDown}
            onPointerMove={onPillPointerMove}
            onPointerUp={onPillPointerUp}
            onPointerCancel={onPillPointerUp}
          >
            <span className="pill-status">
              <span className="dot beacon" />
              <span className="pill-label">{pillLabel(snapshot)}</span>
            </span>
            <span className="pill-spacer" />
            {working > 0 && (
              <span className="pill-count" aria-label={`${working} working`}>
                <i />{working}
              </span>
            )}
          </div>

          <div className="panel" aria-hidden={!open} inert={!open}>
            <div className="panel-inner" ref={panelInnerRef}>
              {snapshot.items.map((item) => (
                <Card
                  key={`${item.paneKey}:${item.kind}`}
                  item={item}
                  now={now}
                  onOpened={() => setExpanded(false)}
                />
              ))}

              {snapshot.items.length === 0 && (
                <button type="button" className="empty" onClick={openOrca}>
                  <span>{status ?? 'Nothing needs you.'}</span>
                  <span className="empty-action">
                    {snapshot.connection === 'not-running' ? 'Start Orca ↗' : 'Open Orca ↗'}
                  </span>
                </button>
              )}
              {snapshot.items.length > 0 && status && <p className="empty small">{status}</p>}

              {snapshot.working.length > 0 && (
                <section className="working">
                  <h2 className="section-label">Still working</h2>
                  {snapshot.working.map((item) => (
                    <WorkingRow key={item.paneKey} item={item} now={now} onOpen={openPane} />
                  ))}
                </section>
              )}

              <footer className="panel-footer">
                <span className="footer-status">
                  {offline
                    ? 'Orca offline'
                    : `${snapshot.agentCount} agent${snapshot.agentCount === 1 ? '' : 's'}`}
                </span>
                <span className="footer-actions">
                  <button type="button" className="link dim" onClick={openOrca}>
                    Open Orca ↗
                  </button>
                  <button
                    type="button"
                    className="link dim"
                    aria-pressed={settings.sound}
                    onClick={() => {
                      const sound = !settings.sound
                      setSettings({ ...settings, sound })
                      void window.notch.updateSettings({ sound })
                      if (sound) playSound('ready')
                    }}
                  >
                    {settings.sound ? 'Sound on' : 'Sound off'}
                  </button>
                  <button type="button" className="link dim" onClick={() => window.notch.quit()}>
                    Quit
                  </button>
                </span>
              </footer>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
