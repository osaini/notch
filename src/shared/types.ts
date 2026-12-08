/* ── status ─────────────────────────────────────────────────────────────── */

/**
 * red: an agent needs you. violet: one stopped on an error. green: one
 * finished. yellow: still working.
 */
export type NotchColor = 'red' | 'violet' | 'green' | 'yellow' | 'grey'

/**
 * Why a terminal is in the list.
 *
 * - `needs-you`: blocked on a question or an approval.
 * - `failed`: its turn ended on an error — a refused model, a rate limit, a
 *   dropped connection. Finished, but not in the way you were waiting for.
 * - `ready`: its turn ended normally.
 */
export type AttentionKind = 'needs-you' | 'failed' | 'ready'

/** `reminder` is a second ping for a `needs-you` that has gone unanswered. */
export type SoundKind = AttentionKind | 'reminder'

/** An agent that is mid-turn: nothing to do about it but know it is there. */
export interface WorkingItem {
  paneKey: string
  workspace: string
  repo: string
  title: string
  agent: string
  /** When the turn started, epoch ms. */
  since: number
  /** What it is doing right now, in its own words. Empty when it does not say. */
  activity: string
}

/** One selectable line of the menu an agent is showing in its terminal. */
export interface PromptOption {
  /** What gets typed to choose it: the option's own number. */
  key: string
  label: string
  description?: string
  /** Set on a multi-select menu, where choosing toggles instead of answering. */
  checked?: boolean
  /** The option opens a text field, which only the terminal itself can fill. */
  needsTyping?: boolean
}

/**
 * The numbered menu on an agent's screen, read from the terminal as drawn.
 *
 * Deliberately not built from the tool call that produced it: the buttons send
 * the numbers the terminal is showing, so what you click is what would have
 * happened had you pressed that key in Orca.
 */
export interface PromptMenu {
  /** Lines shown above the question, such as the tab strip of a multi-part ask. */
  context: string[]
  question: string
  /** Lines between the question and the options, such as the command to approve. */
  details: string[]
  options: PromptOption[]
  multi: boolean
  /** A multi-part ask that moves on with the right-arrow key. */
  canAdvance: boolean
  /** Identifies this exact menu, so an answer is never sent to a different one. */
  signature: string
}

export interface AttentionItem {
  /** Orca's id for the terminal pane. Stable for the life of the pane. */
  paneKey: string
  kind: AttentionKind
  /** Orca workspace name, e.g. "Orca addon pivot". */
  workspace: string
  repo: string
  /** Terminal tab title, or the conversation name when the tab has none. */
  title: string
  agent: string
  /** When it entered this state, epoch ms. */
  since: number
  /** One line of why: the question, the approval being asked, or the last reply. */
  detail: string
  menu: PromptMenu | null
  /** `loading` until the terminal's screen has been read once. */
  menuState: 'loading' | 'ready' | 'none'
}

export type OrcaConnection =
  /** Talking to a running Orca. */
  | 'connected'
  /** The CLI answered, but Orca itself is not running. */
  | 'not-running'
  /** No `orca` executable could be found. */
  | 'cli-missing'
  | 'error'

export interface OrcaSnapshot {
  connection: OrcaConnection
  /** Null until the first window sweep has come back. */
  orcaVisible: boolean | null
  items: AttentionItem[]
  working: WorkingItem[]
  workingCount: number
  agentCount: number
  color: NotchColor
  /** True once the Orca plugin has pushed a change, so updates are instant. */
  bridge: boolean
  updatedAt: number
  error?: string
}

export interface ActionResult {
  ok: boolean
  /** Prose, shown to the user verbatim. */
  message: string
}

export interface SoundCue {
  /** Increments per cue so two of the same kind in a row both play. */
  id: number
  kind: SoundKind
}

/* ── geometry ───────────────────────────────────────────────────────────── */

export type ScreenEdge = 'top' | 'bottom' | 'left' | 'right'

export interface NotchPosition {
  displayId: string | null
  edge: ScreenEdge
  /** Normalized position along the selected edge. */
  offset: number
}

export interface NotchPositionPreset {
  label: string
  edge: ScreenEdge
  offset: number
}

/** Named positions that the drag interaction snaps to. */
export const NOTCH_POSITION_PRESETS: readonly NotchPositionPreset[] = [
  { label: 'Top left', edge: 'top', offset: 0 },
  { label: 'Top center', edge: 'top', offset: 0.5 },
  { label: 'Top right', edge: 'top', offset: 1 },
  { label: 'Bottom left', edge: 'bottom', offset: 0 },
  { label: 'Bottom center', edge: 'bottom', offset: 0.5 },
  { label: 'Bottom right', edge: 'bottom', offset: 1 },
  { label: 'Left center', edge: 'left', offset: 0.5 },
  { label: 'Right center', edge: 'right', offset: 0.5 }
]

export type NotchDragPhase = 'start' | 'move' | 'end'

export interface NotchDragInput {
  phase: NotchDragPhase
  /** Cursor position in screen (DIP) coordinates. */
  screenX: number
  screenY: number
  /** Vector from the pill's centre to the grab point; only read on `start`. */
  grabX?: number
  grabY?: number
}

/**
 * Live shape hints streamed by the main process while the notch is in motion,
 * so the renderer can morph between "flush against an edge" and "free floating
 * pill" in step with the native window.
 */
export interface NotchDragState {
  /** True while dragging and while settling back onto an edge. */
  active: boolean
  /** Edge the notch is attached to, or would reattach to right now. */
  edge: ScreenEdge
  /** True once the pill has pulled far enough to fly free of its edge. */
  floating: boolean
  /** 0 = flush against the edge, 1 = fully detached. */
  detach: number
  /**
   * Where to draw the pill's centre, as an offset from the centre of the
   * overlay window. The main process positions the native window against the
   * same numbers, which is what keeps the pill glued to the cursor.
   */
  offsetX: number
  offsetY: number
  pillWidth: number
  pillHeight: number
}

/* ── settings ───────────────────────────────────────────────────────────── */

export interface AppSettings {
  position: NotchPosition
  launchAtLogin: boolean
  /** Play a sound when an agent finishes or asks for you. */
  sound: boolean
  /**
   * Keep the notch on screen even while Orca is in view. Off by default: the
   * notch exists for when you cannot see Orca.
   */
  alwaysShow: boolean
  /** Ping again when a question has sat unanswered for a few minutes. */
  remind: boolean
  /**
   * Show the notch on whichever display the cursor is on, rather than always
   * on the one in `position`. The edge and offset still come from `position`.
   */
  followCursor: boolean
}

/** Settings updates are shallow except for position, whose fields may be patched independently. */
export type AppSettingsPatch = Omit<Partial<AppSettings>, 'position'> & {
  position?: Partial<NotchPosition>
}

/* ── renderer bridge ────────────────────────────────────────────────────── */

/** The contextBridge surface exposed to the renderer as `window.notch`. */
export interface NotchApi {
  onSnapshot(cb: (snapshot: OrcaSnapshot) => void): () => void
  getSnapshot(): Promise<OrcaSnapshot>
  onSound(cb: (cue: SoundCue) => void): () => void
  onSettings(cb: (settings: AppSettings) => void): () => void
  getSettings(): Promise<AppSettings>
  updateSettings(patch: AppSettingsPatch): Promise<AppSettings>
  onDragState(cb: (state: NotchDragState) => void): () => void
  /**
   * The drag state as it stands right now. The resting state carries the offset
   * that places the pill, so a renderer that subscribed after the last message
   * was sent has to ask for it rather than wait for the next gesture.
   */
  getDragState(): Promise<NotchDragState>
  onForceExpand(cb: () => void): () => void
  onForceCollapse(cb: () => void): () => void
  setInteractive(interactive: boolean): void
  dragNotch(input: NotchDragInput): void
  /** Brings Orca forward on this terminal. */
  openItem(paneKey: string): Promise<ActionResult>
  /** Brings Orca forward as it is, starting it if it is not running. */
  openOrca(): Promise<ActionResult>
  /** Chooses a menu option by typing its number into the terminal. */
  answer(paneKey: string, key: string, signature: string): Promise<ActionResult>
  /** Moves a multi-part ask on to its next step. */
  advance(paneKey: string, signature: string): Promise<ActionResult>
  /** Drops a finished terminal from the list without opening it. */
  dismissItem(paneKey: string): void
  quit(): void
}
