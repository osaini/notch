import type { AttentionItem, AttentionKind, SoundKind } from '@shared/types'

/**
 * Turns Orca's view of its agents into the short list the notch shows, and
 * decides when a change is worth a sound.
 *
 * Pure on purpose — no Electron, no child processes — so the rules about what
 * counts as "needs you" and what counts as "just finished" can be pinned by
 * `scripts/testAttention.ts` rather than discovered by ear.
 */

/** One agent row from `orca worktree ps --json`. Only the fields read here. */
export interface RawAgent {
  paneKey: string
  parentPaneKey?: string | null
  state: 'working' | 'waiting' | 'blocked' | 'done' | string
  agentType?: string | null
  prompt?: string | null
  conversationName?: string | null
  lastAssistantMessage?: string | null
  toolName?: string | null
  toolInput?: string | null
  interrupted?: boolean
  stateStartedAt?: number
  hasLivePty?: boolean
  /** What the agent program itself last reported, independent of Orca's hooks. */
  programStatus?: {
    state?: string
    kind?: string
    message?: string
    observedAt?: number
  } | null
}

export interface RawWorktree {
  worktreeId: string
  repo?: string
  displayName?: string
  isActive?: boolean
  unread?: boolean
  agents?: RawAgent[]
}

export type Phase = 'needs-you' | 'working' | 'done'

/**
 * What an agent is actually doing.
 *
 * Orca reports two things per agent: `state`, from its hooks, and
 * `programStatus`, which the agent writes into its own terminal. They can
 * disagree, and the case that matters is a declined approval: Claude Code goes
 * back to its prompt, but the hook state stays `waiting` because no hook fires
 * for "the user said no". Left alone that would hold the notch red over a
 * terminal that wants nothing. So a newer program report that the agent is at
 * rest wins over a hook state that says it is blocked — and, the other way, a
 * newer report that it is blocked wins over a hook state that says it is not.
 *
 * A newer report of `working` does not clear a block. Not every agent says
 * when it is blocked, and one that keeps reporting progress while a prompt is
 * up must not be able to hide that prompt; the next hook clears it soon enough.
 */
export function phaseOf(agent: RawAgent): Phase {
  const program = agent.programStatus
  const programIsNewer =
    program?.state !== undefined &&
    (program.observedAt ?? 0) >= (agent.stateStartedAt ?? 0)
  const hookBlocked = agent.state === 'waiting' || agent.state === 'blocked'

  if (programIsNewer) {
    if (program?.state === 'blocked') return 'needs-you'
    if (hookBlocked && (program?.state === 'idle' || program?.state === 'done')) return 'done'
  }
  if (hookBlocked) return 'needs-you'
  return agent.state === 'working' ? 'working' : 'done'
}

function clip(line: string, max: number): string {
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line
}

/** The first line of an agent's reply, with its Markdown markup taken off. */
function firstLine(text: string | null | undefined, max = 160): string {
  const line = (text ?? '')
    .split(/\r?\n/)
    .map((part) => part.replace(/[*_`#>]+/g, '').trim())
    .find((part) => part.length > 0)
  return line ? clip(line, max) : ''
}

/** The first line of a command or status message, verbatim: `_` and `>` matter there. */
function plainLine(text: string | null | undefined, max = 160): string {
  const line = (text ?? '')
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0)
  return line ? clip(line, max) : ''
}

/** Angle-bracket wrappers are harness plumbing, never something a person named. */
export function readableName(name: string | null | undefined): string {
  const value = (name ?? '').trim()
  return value.startsWith('<') ? '' : value
}

/** The tools each agent uses to put a question to the user: Claude Code's, then Codex's. */
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'request_user_input'])

/**
 * A terminal tab's title, made fit to show as a card's heading.
 *
 * Claude Code sets the title to a summary of the task, which is exactly what is
 * wanted. Codex sets it to `<task> | <folder>`, and while it waits on you puts a
 * blinking `[ ! ] Action Required | ` in front. The card already says that it
 * needs you and where it is, so only the task is kept.
 */
export function tidyTitle(title: string | null | undefined, agent: string): string {
  let value = readableName(title)
    .replace(/^\[[^\]]{0,4}\]\s*/, '')
    .replace(/^Action Required\s*\|\s*/i, '')
  if (agent === 'codex') {
    const parts = value.split(' | ')
    if (parts.length > 1) value = parts.slice(0, -1).join(' | ')
  }
  return value.trim()
}

function detailFor(agent: RawAgent, kind: AttentionKind): string {
  if (kind === 'ready') return firstLine(agent.lastAssistantMessage)
  const message = agent.programStatus?.message ?? ''
  // "answer: Which color? (Red · Green)" — the options are shown as buttons.
  const question = /^answer:\s*(.*?)(?:\s*\([^()]*\))?$/.exec(message)
  if (question?.[1]) return question[1]
  const approval = /^approve\s+(.*)$/.exec(message)
  if (approval?.[1]) return `Allow ${approval[1]}`
  if (message) return plainLine(message)
  // Codex before 0.163 reports no message of its own; Orca's hooks still carry
  // the tool and what it was called with.
  if (agent.toolName && !QUESTION_TOOLS.has(agent.toolName)) {
    const input = plainLine(agent.toolInput)
    return input ? `Allow ${agent.toolName}: ${input}` : `Allow ${agent.toolName}`
  }
  return 'Waiting for your answer'
}

interface Tracked {
  phase: Phase
  /** `stateStartedAt` of the turn this row last reported, to spot a new one. */
  startedAt: number
}

export interface TrackerInput {
  worktrees: readonly RawWorktree[]
  /** True when the user can see Orca right now. */
  orcaVisible: boolean
  /**
   * Adopt this snapshot without announcing anything in it. Used for the first
   * read, and for the first one after Orca was in view — whatever changed while
   * the user was looking at Orca is not news.
   */
  quiet: boolean
}

export interface TrackerOutput {
  items: Omit<AttentionItem, 'menu' | 'menuState'>[]
  workingCount: number
  agentCount: number
  cues: SoundKind[]
}

export class AttentionTracker {
  private readonly tracked = new Map<string, Tracked>()
  /** Finished terminals the user has not yet looked at, by pane. */
  private readonly ready = new Map<string, { since: number; sawUnread: boolean }>()

  update(input: TrackerInput): TrackerOutput {
    const live = new Set<string>()
    const items: TrackerOutput['items'] = []
    const cues = new Set<SoundKind>()
    let workingCount = 0
    let agentCount = 0

    for (const worktree of input.worktrees) {
      for (const agent of worktree.agents ?? []) {
        // Subagents ride on their parent's row; a pane without a live terminal
        // is a record of a session that has ended, not something to wait on.
        if (agent.parentPaneKey || !agent.hasLivePty) continue
        live.add(agent.paneKey)
        agentCount += 1

        const phase = phaseOf(agent)
        const startedAt = agent.stateStartedAt ?? 0
        const previous = this.tracked.get(agent.paneKey)
        this.tracked.set(agent.paneKey, { phase, startedAt })
        if (phase === 'working') workingCount += 1

        // The workspace on screen while Orca is in view has been seen. A quiet
        // read covers a stretch when Orca was in view, so the same holds for it.
        const seenInOrca =
          worktree.isActive === true && (input.orcaVisible || (input.quiet && previous !== undefined))
        const announce = !input.quiet && !seenInOrca

        if (phase === 'needs-you') {
          this.ready.delete(agent.paneKey)
          if (announce && previous?.phase !== 'needs-you') cues.add('needs-you')
          items.push(this.item(agent, worktree, 'needs-you', startedAt))
          continue
        }

        if (phase === 'done') {
          // A turn that ran start to finish between two reads never shows up as
          // `working`; its newer start time is the only trace it leaves.
          const finishedNow =
            previous !== undefined &&
            (previous.phase !== 'done' || startedAt > previous.startedAt)
          if (finishedNow && !agent.interrupted && !seenInOrca) {
            this.ready.set(agent.paneKey, { since: startedAt || Date.now(), sawUnread: false })
            if (announce) cues.add('ready')
          } else if (
            previous === undefined &&
            worktree.unread === true &&
            !agent.interrupted &&
            !seenInOrca
          ) {
            // First sight of something Orca itself still marks unread.
            this.ready.set(agent.paneKey, { since: startedAt || Date.now(), sawUnread: true })
          }
        } else {
          this.ready.delete(agent.paneKey)
        }

        const entry = this.ready.get(agent.paneKey)
        if (!entry) continue
        // Looked at in Orca: either it is the workspace on screen, or Orca has
        // cleared an unread mark this entry was seen carrying.
        if (worktree.unread === true) entry.sawUnread = true
        if (seenInOrca || (entry.sawUnread && worktree.unread === false)) {
          this.ready.delete(agent.paneKey)
          continue
        }
        items.push(this.item(agent, worktree, 'ready', entry.since))
      }
    }

    for (const paneKey of [...this.tracked.keys()]) {
      if (!live.has(paneKey)) this.tracked.delete(paneKey)
    }
    for (const paneKey of [...this.ready.keys()]) {
      if (!live.has(paneKey)) this.ready.delete(paneKey)
    }

    items.sort((a, b) =>
      a.kind === b.kind ? b.since - a.since : a.kind === 'needs-you' ? -1 : 1
    )
    return { items, workingCount, agentCount, cues: [...cues] }
  }

  /** The user dealt with a finished terminal from the notch. */
  dismiss(paneKey: string): void {
    this.ready.delete(paneKey)
  }

  private item(
    agent: RawAgent,
    worktree: RawWorktree,
    kind: AttentionKind,
    since: number
  ): TrackerOutput['items'][number] {
    return {
      paneKey: agent.paneKey,
      kind,
      workspace: worktree.displayName || worktree.repo || 'Workspace',
      repo: worktree.repo ?? '',
      // The monitor swaps in the terminal tab's title once it has listed them.
      title: readableName(agent.conversationName) || firstLine(agent.prompt, 60),
      agent: agent.agentType ?? 'agent',
      since: since || Date.now(),
      detail: detailFor(agent, kind)
    }
  }
}
