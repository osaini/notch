/**
 * Pins what counts as "needs you", what counts as "just finished", and when
 * either is worth a sound. These rules are the product: get one wrong and the
 * notch either cries wolf or sits silent over a blocked agent.
 *
 * Agent rows are shaped like `orca worktree ps --json` output, including the
 * two real captures that motivated `phaseOf`.
 */
import assert from 'node:assert/strict'
import {
  AttentionTracker,
  phaseOf,
  tidyTitle,
  type RawAgent,
  type RawWorktree
} from '../src/main/orca/attention'

const PANE = 'tab-1:leaf-1'

function agent(patch: Partial<RawAgent> = {}): RawAgent {
  return {
    paneKey: PANE,
    parentPaneKey: null,
    state: 'working',
    agentType: 'claude',
    conversationName: 'Fix the parser',
    stateStartedAt: 1_000,
    hasLivePty: true,
    interrupted: false,
    ...patch
  }
}

function worktree(agents: RawAgent[], patch: Partial<RawWorktree> = {}): RawWorktree {
  return {
    worktreeId: 'wt-1',
    repo: 'parser',
    displayName: 'Parser fix',
    isActive: false,
    unread: false,
    agents,
    ...patch
  }
}

/** One update with Orca out of view, which is when the notch is on screen. */
function hidden(tracker: AttentionTracker, worktrees: RawWorktree[], quiet = false) {
  return tracker.update({ worktrees, orcaVisible: false, quiet })
}

// --- phaseOf ----------------------------------------------------------------

assert.equal(phaseOf(agent({ state: 'working' })), 'working')
assert.equal(phaseOf(agent({ state: 'done' })), 'done')
assert.equal(phaseOf(agent({ state: 'waiting' })), 'needs-you')
assert.equal(phaseOf(agent({ state: 'blocked' })), 'needs-you')

// Captured: a question on screen. Hook and program agree.
assert.equal(
  phaseOf(agent({
    state: 'waiting',
    stateStartedAt: 1796754985545,
    programStatus: {
      state: 'blocked',
      kind: 'question',
      message: 'answer: Which color do you prefer? (Red · Green · Blue)',
      observedAt: 1796754985574
    }
  })),
  'needs-you'
)

// Captured: an approval was declined. Claude Code is back at its prompt, but no
// hook fires for "the user said no", so the hook state is stuck on `waiting`.
assert.equal(
  phaseOf(agent({
    state: 'waiting',
    toolName: 'Write',
    stateStartedAt: 1796755201614,
    programStatus: { state: 'idle', observedAt: 1796755232388 }
  })),
  'done',
  'a declined approval is not still waiting'
)

assert.equal(
  phaseOf(agent({
    state: 'waiting',
    stateStartedAt: 5_000,
    programStatus: { state: 'working', observedAt: 6_000 }
  })),
  'needs-you',
  'an agent that reports progress while a prompt is up cannot hide the prompt'
)

// Captured: Codex 0.174 at an approval. It reports its own block, like Claude.
assert.equal(
  phaseOf(agent({
    agentType: 'codex',
    state: 'waiting',
    toolName: 'Bash',
    stateStartedAt: 1796758217013,
    programStatus: { state: 'blocked', kind: 'permission', observedAt: 1796758217068 }
  })),
  'needs-you'
)
// Captured: Codex 0.162 at the same prompt. It reports nothing of its own.
assert.equal(
  phaseOf(agent({ agentType: 'codex', state: 'waiting', toolName: 'Bash', programStatus: null })),
  'needs-you'
)
// Captured: Codex after the command was declined. Orca ends the turn itself.
assert.equal(
  phaseOf(agent({
    agentType: 'codex',
    state: 'done',
    interrupted: true,
    stateStartedAt: 1796758252809,
    programStatus: { state: 'idle', observedAt: 1796758252970 }
  })),
  'done'
)
assert.equal(
  phaseOf(agent({
    state: 'waiting',
    stateStartedAt: 5_000,
    programStatus: { state: 'idle', observedAt: 4_000 }
  })),
  'needs-you',
  'a program report older than the hook state does not overrule it'
)
assert.equal(
  phaseOf(agent({
    state: 'working',
    stateStartedAt: 5_000,
    programStatus: { state: 'blocked', kind: 'permission', observedAt: 6_000 }
  })),
  'needs-you',
  'the program reporting a block is believed ahead of the hook'
)
assert.equal(
  phaseOf(agent({
    state: 'working',
    stateStartedAt: 5_000,
    programStatus: { state: 'idle', observedAt: 6_000 }
  })),
  'working',
  'a quiet program does not end a turn the hooks say is running'
)

// --- Finishing --------------------------------------------------------------

{
  const tracker = new AttentionTracker()
  let out = hidden(tracker, [worktree([agent({ state: 'working' })])], true)
  assert.deepEqual(out.items, [])
  assert.equal(out.workingCount, 1)
  assert.equal(out.agentCount, 1)

  out = hidden(tracker, [worktree([agent({
    state: 'done',
    stateStartedAt: 2_000,
    lastAssistantMessage: '**Done.** All 12 tests pass.\n\nDetails follow.'
  })])])
  assert.deepEqual(out.cues, ['ready'], 'finishing while Orca is out of view pings')
  assert.equal(out.items.length, 1)
  assert.equal(out.items[0].kind, 'ready')
  assert.equal(out.items[0].workspace, 'Parser fix')
  assert.equal(out.items[0].title, 'Fix the parser')
  assert.equal(out.items[0].detail, 'Done. All 12 tests pass.', 'the detail is the reply, unformatted')
  assert.equal(out.workingCount, 0)

  out = hidden(tracker, [worktree([agent({ state: 'done', stateStartedAt: 2_000 })])])
  assert.deepEqual(out.cues, [], 'it pings once, not on every refresh')
  assert.equal(out.items.length, 1, 'and stays listed until looked at')

  tracker.dismiss(PANE)
  out = hidden(tracker, [worktree([agent({ state: 'done', stateStartedAt: 2_000 })])])
  assert.deepEqual(out.items, [], 'dismissing removes it')
}

// A whole turn between two refreshes never appears as `working`.
{
  const tracker = new AttentionTracker()
  hidden(tracker, [worktree([agent({ state: 'done', stateStartedAt: 1_000 })])], true)
  const out = hidden(tracker, [worktree([agent({ state: 'done', stateStartedAt: 9_000 })])])
  assert.deepEqual(out.cues, ['ready'], 'a newer start time on a finished row is a new finish')
}

// An interrupted turn is the user's own doing.
{
  const tracker = new AttentionTracker()
  hidden(tracker, [worktree([agent({ state: 'working' })])], true)
  const out = hidden(tracker, [worktree([agent({ state: 'done', stateStartedAt: 2_000, interrupted: true })])])
  assert.deepEqual(out.cues, [])
  assert.deepEqual(out.items, [])
}

// --- Needing you ------------------------------------------------------------

{
  const tracker = new AttentionTracker()
  hidden(tracker, [worktree([agent({ state: 'working' })])], true)
  const asking = agent({
    state: 'waiting',
    stateStartedAt: 3_000,
    toolName: 'AskUserQuestion',
    programStatus: {
      state: 'blocked',
      kind: 'question',
      message: 'answer: Which color do you prefer? (Red · Green · Blue)',
      observedAt: 3_010
    }
  })
  let out = hidden(tracker, [worktree([asking])])
  assert.deepEqual(out.cues, ['needs-you'])
  assert.equal(out.items[0].kind, 'needs-you')
  assert.equal(out.items[0].detail, 'Which color do you prefer?', 'the options are left to the buttons')

  out = hidden(tracker, [worktree([asking])])
  assert.deepEqual(out.cues, [], 'still waiting is not a second ping')
  assert.equal(out.items.length, 1)

  out = hidden(tracker, [worktree([agent({ state: 'working', stateStartedAt: 4_000 })])])
  assert.deepEqual(out.items, [], 'answered: gone from the list')

  out = hidden(tracker, [worktree([agent({
    state: 'waiting',
    stateStartedAt: 5_000,
    toolName: 'Write',
    programStatus: { state: 'blocked', kind: 'permission', message: 'approve Write: C:\\src\\notes.md', observedAt: 5_010 }
  })])])
  assert.deepEqual(out.cues, ['needs-you'], 'a second prompt pings again')
  assert.equal(out.items[0].detail, 'Allow Write: C:\\src\\notes.md')
}

// Codex, as Orca reports it: no message from the program, but the tool and its
// input from Orca's hooks.
{
  const tracker = new AttentionTracker()
  hidden(tracker, [worktree([agent({ agentType: 'codex', state: 'working' })])], true)
  let out = hidden(tracker, [worktree([agent({
    agentType: 'codex',
    state: 'waiting',
    stateStartedAt: 3_000,
    toolName: 'Bash',
    toolInput: "Set-Content -LiteralPath '.\\notes.txt' -Value 'hi' -NoNewline"
  })])])
  assert.deepEqual(out.cues, ['needs-you'], 'a Codex approval pings like any other')
  assert.equal(out.items[0].agent, 'codex')
  assert.equal(
    out.items[0].detail,
    "Allow Bash: Set-Content -LiteralPath '.\\notes.txt' -Value 'hi' -NoNewline",
    'the command comes from the hook when the program sends no message'
  )

  out = hidden(tracker, [worktree([agent({
    agentType: 'codex',
    state: 'waiting',
    stateStartedAt: 3_000,
    toolName: 'request_user_input',
    toolInput: null
  })])])
  assert.equal(out.items[0].detail, 'Waiting for your answer', "Codex's question tool is not an approval")

  out = hidden(tracker, [worktree([agent({
    agentType: 'codex',
    state: 'done',
    stateStartedAt: 4_000,
    lastAssistantMessage: 'Created `notes.txt` containing `hi`.'
  })])])
  assert.deepEqual(out.cues, ['ready'], 'and a Codex turn finishing pings too')
  assert.equal(out.items[0].detail, 'Created notes.txt containing hi.')
}

// Needs-you sorts above ready, however recent the ready one is.
{
  const tracker = new AttentionTracker()
  const other = 'tab-2:leaf-2'
  hidden(tracker, [worktree([agent({ state: 'working' }), agent({ paneKey: other, state: 'working' })])], true)
  const out = hidden(tracker, [worktree([
    agent({ state: 'done', stateStartedAt: 9_000 }),
    agent({ paneKey: other, state: 'waiting', stateStartedAt: 2_000 })
  ])])
  assert.deepEqual(out.items.map((item) => item.kind), ['needs-you', 'ready'])
  assert.deepEqual([...out.cues].sort(), ['needs-you', 'ready'])
}

// --- What Orca itself already showed ---------------------------------------

// The first read is a baseline, never news.
{
  const tracker = new AttentionTracker()
  const out = hidden(tracker, [worktree([agent({ state: 'waiting' })])], true)
  assert.deepEqual(out.cues, [], 'starting up beside a waiting agent does not ping')
  assert.equal(out.items.length, 1, 'but it is listed')
}

// Old finished sessions are not dredged up on first sight...
{
  const tracker = new AttentionTracker()
  const out = hidden(tracker, [worktree([agent({ state: 'done' })])], true)
  assert.deepEqual(out.items, [])
}
// ...unless Orca still marks the workspace unread.
{
  const tracker = new AttentionTracker()
  let out = hidden(tracker, [worktree([agent({ state: 'done' })], { unread: true })], true)
  assert.equal(out.items.length, 1)
  assert.deepEqual(out.cues, [])
  // Orca clears the mark when the workspace is opened; so does the notch.
  out = hidden(tracker, [worktree([agent({ state: 'done' })], { unread: false })])
  assert.deepEqual(out.items, [], 'read in Orca means read here')
}

// With Orca in view, the workspace on screen has been seen.
{
  const tracker = new AttentionTracker()
  tracker.update({ worktrees: [worktree([agent({ state: 'working' })], { isActive: true })], orcaVisible: true, quiet: false })
  const out = tracker.update({
    worktrees: [worktree([agent({ state: 'done', stateStartedAt: 2_000 })], { isActive: true })],
    orcaVisible: true,
    quiet: false
  })
  assert.deepEqual(out.cues, [])
  assert.deepEqual(out.items, [], 'finishing in front of you is not listed')
}

// Out of view, the active workspace is as unseen as any other.
{
  const tracker = new AttentionTracker()
  hidden(tracker, [worktree([agent({ state: 'working' })], { isActive: true })], true)
  const out = hidden(tracker, [worktree([agent({ state: 'done', stateStartedAt: 2_000 })], { isActive: true })])
  assert.deepEqual(out.cues, ['ready'])
  // Bringing Orca back with that workspace showing clears it.
  const back = tracker.update({
    worktrees: [worktree([agent({ state: 'done', stateStartedAt: 2_000 })], { isActive: true })],
    orcaVisible: true,
    quiet: false
  })
  assert.deepEqual(back.items, [])
}

// The first read after Orca goes out of view adopts what happened while it was in view.
{
  const tracker = new AttentionTracker()
  const background = 'tab-2:leaf-2'
  tracker.update({
    worktrees: [
      worktree([agent({ state: 'working' })], { isActive: true }),
      worktree([agent({ paneKey: background, state: 'working' })], { worktreeId: 'wt-2', displayName: 'Docs' })
    ],
    orcaVisible: true,
    quiet: false
  })
  const out = hidden(tracker, [
    worktree([agent({ state: 'done', stateStartedAt: 2_000 })], { isActive: true }),
    worktree([agent({ paneKey: background, state: 'done', stateStartedAt: 2_000 })], { worktreeId: 'wt-2', displayName: 'Docs', unread: true })
  ], true)
  assert.deepEqual(out.cues, [], 'nothing that happened while Orca was in view pings')
  assert.deepEqual(
    out.items.map((item) => item.workspace),
    ['Docs'],
    'a background workspace that finished is listed; the one that was on screen is not'
  )
}

// --- Rows that are not live agents -----------------------------------------

{
  const tracker = new AttentionTracker()
  const out = hidden(tracker, [worktree([
    agent({ paneKey: 'closed', state: 'waiting', hasLivePty: false }),
    agent({ paneKey: 'child', parentPaneKey: PANE, state: 'waiting' })
  ])])
  assert.deepEqual(out.items, [], 'ended sessions and subagents are not waited on')
  assert.equal(out.agentCount, 0)
}

// A pane that disappears takes its entry with it.
{
  const tracker = new AttentionTracker()
  hidden(tracker, [worktree([agent({ state: 'working' })])], true)
  hidden(tracker, [worktree([agent({ state: 'done', stateStartedAt: 2_000 })])])
  const out = hidden(tracker, [worktree([])])
  assert.deepEqual(out.items, [])
}

// Harness plumbing is never shown as a title.
{
  const tracker = new AttentionTracker()
  const out = hidden(tracker, [worktree([agent({
    state: 'waiting',
    conversationName: '<local-command-caveat>The command below was run…',
    prompt: 'Rename the helper\nand update its callers'
  })])])
  assert.equal(out.items[0].title, 'Rename the helper')
}

// --- Titles -----------------------------------------------------------------
// Captured from `orca terminal list`: Codex writes its status into the tab title.

assert.equal(
  tidyTitle('[ ! ] Action Required | Create notch-codex-test.txt | coney', 'codex'),
  'Create notch-codex-test.txt'
)
assert.equal(tidyTitle('[ . ] Action Required | Fix the parser | app', 'codex'), 'Fix the parser')
assert.equal(tidyTitle('Create notch-codex-test.txt | coney', 'codex'), 'Create notch-codex-test.txt')
assert.equal(tidyTitle('coney', 'codex'), 'coney', 'a title with only the folder is left alone')
assert.equal(tidyTitle('Color preference question', 'claude'), 'Color preference question')
assert.equal(tidyTitle('Compare A | B layouts', 'claude'), 'Compare A | B layouts', "only Codex's titles end in the folder")
assert.equal(tidyTitle('<local-command-caveat>…', 'claude'), '')
assert.equal(tidyTitle(null, 'codex'), '')

console.log('attention: all assertions passed')
