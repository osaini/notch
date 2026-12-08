import { EventEmitter } from 'node:events'
import type {
  ActionResult,
  AttentionItem,
  NotchColor,
  OrcaConnection,
  OrcaSnapshot,
  PromptMenu,
  SoundKind
} from '@shared/types'
import { AttentionTracker, tidyTitle, type TrackerOutput } from './attention'
import { OrcaCli, OrcaCliError, type OrcaTerminal } from './cli'
import { parsePromptMenu } from './promptMenu'
import { raiseOrcaWindow, type OrcaWindowState } from './orcaWindow'

/**
 * Keeps one current picture of Orca's agents and acts on it.
 *
 * A refresh is a single `orca worktree ps`. Everything the notch shows and every
 * sound it makes is derived from two consecutive refreshes, so there is exactly
 * one path by which state arrives. The plugin and the timers below only decide
 * *when* to refresh; neither carries state of its own.
 */

/** Pause after a plugin ping, to fold a burst of changes into one refresh. */
const PING_DEBOUNCE_MS = 120
/** Without the plugin, while agents are running and the notch is on screen. */
const POLL_ACTIVE_MS = 4_000
/** Without the plugin, with nothing running. */
const POLL_QUIET_MS = 12_000
/** With the plugin pushing changes, polling is only a safety net. */
const POLL_WITH_BRIDGE_MS = 20_000
/** While the notch is off screen, nothing here is time-critical. */
const POLL_UNWATCHED_MS = 60_000
/**
 * While the list is open. What each agent is doing changes without its status
 * changing, so the plugin says nothing about it; someone reading the list
 * should still see it move.
 */
const POLL_PANEL_OPEN_MS = 3_000
/** How long a terminal's handle and title are trusted before re-listing. */
const TERMINALS_TTL_MS = 30_000
/** A menu is drawn a beat after the state flips, so the first read can miss it. */
const MENU_RETRY_MS = 500
const MENU_ATTEMPTS = 4
/** After a key is sent, how long the terminal gets to redraw before re-reading. */
const AFTER_KEY_MS = 450
const RIGHT_ARROW = '\x1b[C'

interface MenuEntry {
  /** `since` of the prompt this was read for; a new prompt invalidates it. */
  since: number
  menu: PromptMenu | null
  state: AttentionItem['menuState']
  attempts: number
  readAt: number
}

export class OrcaMonitor extends EventEmitter {
  private readonly tracker = new AttentionTracker()
  private tracked: TrackerOutput = emptyOutput()
  private readonly menus = new Map<string, MenuEntry>()
  private terminals = new Map<string, OrcaTerminal>()
  private terminalsAt = 0
  private connection: OrcaConnection = 'connected'
  private error: string | undefined
  private windowState: OrcaWindowState | null = null
  /** The next refresh adopts what it finds without announcing it. */
  private quietNext = true
  private bridgeSeen = false
  private watched = false
  private panelOpen = false
  private remind = true
  private updatedAt = 0

  private timer: NodeJS.Timeout | null = null
  private inFlight: Promise<void> | null = null
  private again = false
  private stopped = false

  constructor(private readonly cli: OrcaCli = new OrcaCli()) {
    super()
  }

  start(): void {
    this.stopped = false
    this.schedule(0)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** The plugin reported a status change. */
  ping(): void {
    this.bridgeSeen = true
    this.schedule(PING_DEBOUNCE_MS)
  }

  /** Whether the notch is on screen. Off screen, polling drops to a trickle. */
  setWatched(watched: boolean): void {
    if (this.watched === watched) return
    this.watched = watched
    if (watched) this.schedule(0)
  }

  /** Whether the list is open and being read. */
  setPanelOpen(open: boolean): void {
    if (this.panelOpen === open) return
    this.panelOpen = open
    if (open) this.schedule(0)
  }

  /** Whether unanswered questions are pinged again. */
  setRemind(remind: boolean): void {
    this.remind = remind
  }

  setWindowState(state: OrcaWindowState): void {
    const previous = this.windowState
    if (previous === state) return
    this.windowState = state
    // Whatever happened while Orca was in view was seen there, not missed.
    if (previous !== 'hidden' && state === 'hidden') this.quietNext = true
    if (state === 'absent') {
      this.connection = 'not-running'
      this.clear()
      this.publish()
      return
    }
    this.schedule(0)
  }

  getSnapshot(): OrcaSnapshot {
    const items: AttentionItem[] = this.tracked.items.map((item) => {
      const entry = this.menus.get(item.paneKey)
      return {
        ...item,
        title: tidyTitle(this.terminals.get(item.paneKey)?.title, item.agent) || item.title,
        menu: item.kind === 'needs-you' ? entry?.menu ?? null : null,
        menuState: item.kind === 'needs-you' ? entry?.state ?? 'loading' : 'none'
      }
    })
    const has = (kind: AttentionItem['kind']): boolean => items.some((item) => item.kind === kind)
    const color: NotchColor = has('needs-you')
      ? 'red'
      : has('failed')
        ? 'violet'
        : has('ready')
          ? 'green'
          : this.tracked.workingCount > 0
            ? 'yellow'
            : 'grey'
    return {
      connection: this.connection,
      orcaVisible: this.windowState === null ? null : this.windowState === 'visible',
      items,
      working: this.tracked.working.map((item) => ({
        ...item,
        title: tidyTitle(this.terminals.get(item.paneKey)?.title, item.agent) || item.title
      })),
      workingCount: this.tracked.workingCount,
      agentCount: this.tracked.agentCount,
      color,
      bridge: this.bridgeSeen,
      updatedAt: this.updatedAt,
      ...(this.error ? { error: this.error } : {})
    }
  }

  /* ── actions ──────────────────────────────────────────────────────────── */

  /** Brings Orca forward on the terminal behind `paneKey`. */
  async openItem(paneKey: string): Promise<ActionResult> {
    try {
      const terminal = await this.terminal(paneKey)
      // Switch the tab and raise the window together: neither needs the other,
      // and done in sequence the window would come up on the wrong terminal.
      const [, raised] = await Promise.all([
        terminal ? this.cli.switchTo(terminal.handle) : Promise.resolve(),
        raiseOrcaWindow().catch(() => 'no-window' as const)
      ])
      // No window at all means Orca is in the tray; ask Orca to show itself.
      if (raised === 'no-window') await this.cli.open()
      this.tracker.dismiss(paneKey)
      this.schedule(0)
      if (!terminal) return { ok: false, message: 'Orca is open, but that terminal has closed.' }
      return raised === 'refused'
        ? { ok: false, message: 'Windows kept focus where it was. Orca is flashing in the taskbar.' }
        : { ok: true, message: 'Opened in Orca.' }
    } catch (error) {
      return { ok: false, message: describe(error) }
    }
  }

  /** Brings Orca forward as it is, starting it if it is not running. */
  async openOrca(): Promise<ActionResult> {
    try {
      const raised = await raiseOrcaWindow().catch(() => 'no-window' as const)
      // No window: Orca is in the tray, or not running. `orca open` covers both.
      if (raised === 'no-window') await this.cli.open()
      this.schedule(0)
      return raised === 'refused'
        ? { ok: false, message: 'Windows kept focus where it was. Orca is flashing in the taskbar.' }
        : { ok: true, message: 'Opened Orca.' }
    } catch (error) {
      return { ok: false, message: describe(error) }
    }
  }

  /** Chooses option `key` of the menu identified by `signature`. */
  answer(paneKey: string, key: string, signature: string): Promise<ActionResult> {
    return this.press(paneKey, signature, (menu) => {
      const option = menu.options.find((candidate) => candidate.key === key)
      if (!option) return null
      // Choosing it opens a text field only the terminal can fill.
      if (option.needsTyping) return null
      return key
    })
  }

  /** Moves a multi-part ask to its next step. */
  advance(paneKey: string, signature: string): Promise<ActionResult> {
    return this.press(paneKey, signature, (menu) => (menu.canAdvance ? RIGHT_ARROW : null))
  }

  dismiss(paneKey: string): void {
    this.tracker.dismiss(paneKey)
    this.schedule(0)
  }

  /** Re-reads the menus on show, in case one was answered in Orca meanwhile. */
  revalidateMenus(): void {
    const now = Date.now()
    for (const item of this.tracked.items) {
      const entry = this.menus.get(item.paneKey)
      if (item.kind === 'needs-you' && entry && now - entry.readAt > 2_000) {
        void this.loadMenu(item.paneKey, item.since, true)
      }
    }
  }

  /**
   * Types into a terminal, but only after confirming the terminal is still
   * showing the menu the user clicked on. A prompt can be answered in Orca, or
   * replaced by the next one, in the time it takes to move the mouse — and a
   * bare "1" sent to the wrong prompt can approve something nobody looked at.
   */
  private async press(
    paneKey: string,
    signature: string,
    keysFor: (menu: PromptMenu) => string | null
  ): Promise<ActionResult> {
    try {
      const terminal = await this.terminal(paneKey)
      if (!terminal) return { ok: false, message: 'That terminal has closed.' }
      const current = parsePromptMenu(await this.cli.screen(terminal.handle))
      const item = this.tracked.items.find((candidate) => candidate.paneKey === paneKey)
      if (!current || current.signature !== signature) {
        this.storeMenu(paneKey, item?.since ?? 0, current)
        this.publish()
        this.schedule(0)
        return {
          ok: false,
          message: current
            ? 'The prompt changed. Check the options and choose again.'
            : 'That prompt is no longer waiting.'
        }
      }
      const keys = keysFor(current)
      if (keys === null) return { ok: false, message: 'That option has to be answered in Orca.' }
      await this.cli.type(terminal.handle, keys)
      setTimeout(() => {
        void this.loadMenu(paneKey, item?.since ?? 0, true)
        this.schedule(0)
      }, AFTER_KEY_MS)
      return { ok: true, message: 'Sent.' }
    } catch (error) {
      return { ok: false, message: describe(error) }
    }
  }

  /* ── refresh ──────────────────────────────────────────────────────────── */

  private schedule(delayMs: number): void {
    if (this.stopped) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.refresh()
    }, delayMs)
  }

  private nextPollMs(): number {
    if (!this.watched) return POLL_UNWATCHED_MS
    if (this.panelOpen && this.tracked.workingCount > 0) return POLL_PANEL_OPEN_MS
    if (this.bridgeSeen) return POLL_WITH_BRIDGE_MS
    const busy = this.tracked.workingCount > 0 || this.tracked.items.length > 0
    return busy ? POLL_ACTIVE_MS : POLL_QUIET_MS
  }

  private refresh(): Promise<void> {
    if (this.inFlight) {
      // A change arrived mid-read; the read in flight may have missed it.
      this.again = true
      return this.inFlight
    }
    this.inFlight = this.refreshOnce().finally(() => {
      this.inFlight = null
      if (this.stopped) return
      if (this.again) {
        this.again = false
        this.schedule(0)
      } else if (!this.timer) {
        this.schedule(this.nextPollMs())
      }
    })
    return this.inFlight
  }

  private async refreshOnce(): Promise<void> {
    // The window sweep already knows Orca is not running; do not spawn the CLI
    // every few seconds just to be told the same thing more slowly.
    if (this.windowState === 'absent') return
    try {
      const worktrees = await this.cli.worktrees()
      const quiet = this.quietNext
      this.quietNext = false
      const next = this.tracker.update({
        worktrees,
        orcaVisible: this.windowState === 'visible',
        quiet,
        remind: this.remind
      })
      // Titles and handles come from a second command, fetched only when there
      // is something new to label. A stale list is not worth a spawn per refresh.
      if ([...next.items, ...next.working].some((item) => !this.terminals.has(item.paneKey))) {
        await this.loadTerminals().catch(() => undefined)
      }
      this.tracked = next
      this.connection = 'connected'
      this.error = undefined
      this.updatedAt = Date.now()
      this.syncMenus()
      this.publish()
      // Sounds are for what you could not have seen: with Orca in view, its own
      // sidebar already shows the change.
      if (this.windowState !== 'visible') {
        for (const cue of next.cues) this.emit('cue', cue satisfies SoundKind)
      }
    } catch (error) {
      const code = error instanceof OrcaCliError ? error.code : 'failed'
      this.connection = code === 'failed' ? 'error' : code
      this.error = describe(error)
      // Unknown is not the same as nothing waiting, but a list that can no
      // longer be acted on is worse than an honest empty one.
      if (code !== 'failed') {
        this.clear()
        // Coming back from an outage, what is found is the baseline, not news.
        this.quietNext = true
      }
      this.publish()
    }
  }

  private clear(): void {
    this.tracked = emptyOutput()
    this.menus.clear()
  }

  private publish(): void {
    this.emit('snapshot', this.getSnapshot())
  }

  /* ── terminals ────────────────────────────────────────────────────────── */

  private async loadTerminals(): Promise<void> {
    const list = await this.cli.terminals()
    this.terminals = new Map(list.map((terminal) => [terminal.paneKey, terminal]))
    this.terminalsAt = Date.now()
  }

  private async terminal(paneKey: string): Promise<OrcaTerminal | null> {
    if (!this.terminals.has(paneKey) || Date.now() - this.terminalsAt > TERMINALS_TTL_MS) {
      await this.loadTerminals()
    }
    return this.terminals.get(paneKey) ?? null
  }

  /* ── menus ────────────────────────────────────────────────────────────── */

  private syncMenus(): void {
    const waiting = new Map(
      this.tracked.items
        .filter((item) => item.kind === 'needs-you')
        .map((item) => [item.paneKey, item.since] as const)
    )
    for (const paneKey of [...this.menus.keys()]) {
      if (!waiting.has(paneKey)) this.menus.delete(paneKey)
    }
    for (const [paneKey, since] of waiting) {
      const entry = this.menus.get(paneKey)
      if (entry && entry.since === since) continue
      this.menus.set(paneKey, { since, menu: null, state: 'loading', attempts: 0, readAt: 0 })
      void this.loadMenu(paneKey, since, false)
    }
  }

  private storeMenu(paneKey: string, since: number, menu: PromptMenu | null): void {
    const entry = this.menus.get(paneKey)
    this.menus.set(paneKey, {
      since: entry?.since ?? since,
      menu,
      state: menu ? 'ready' : 'none',
      attempts: entry?.attempts ?? 0,
      readAt: Date.now()
    })
  }

  private async loadMenu(paneKey: string, since: number, reread: boolean): Promise<void> {
    const entry = this.menus.get(paneKey)
    // Superseded: the prompt this read was for has gone or been replaced.
    if (!entry || entry.since !== since) return
    try {
      const terminal = await this.terminal(paneKey)
      const menu = terminal ? parsePromptMenu(await this.cli.screen(terminal.handle)) : null
      const latest = this.menus.get(paneKey)
      if (!latest || latest.since !== since) return
      latest.attempts += 1
      if (!menu && !reread && latest.attempts < MENU_ATTEMPTS) {
        setTimeout(() => void this.loadMenu(paneKey, since, false), MENU_RETRY_MS)
        return
      }
      this.storeMenu(paneKey, since, menu)
      this.publish()
    } catch {
      const latest = this.menus.get(paneKey)
      if (latest && latest.since === since && latest.state === 'loading') {
        this.storeMenu(paneKey, since, null)
        this.publish()
      }
    }
  }
}

function emptyOutput(): TrackerOutput {
  return { items: [], working: [], workingCount: 0, agentCount: 0, cues: [] }
}

function describe(error: unknown): string {
  if (error instanceof OrcaCliError) {
    if (error.code === 'cli-missing') return 'The orca command was not found. Is Orca installed?'
    if (error.code === 'not-running') return 'Orca is not running.'
    return error.message
  }
  return error instanceof Error ? error.message : 'Something went wrong talking to Orca.'
}
