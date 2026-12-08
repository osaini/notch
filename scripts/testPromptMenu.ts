/**
 * Pins the reading of an agent's on-screen menu. Every fixture below is a
 * terminal captured from Claude Code 2.1 running in Orca (`orca terminal read
 * --screen`), not a mock-up: the buttons the notch shows are only as right as
 * this parse, and a wrong one types the wrong number into someone's terminal.
 */
import assert from 'node:assert/strict'
import { parsePromptMenu } from '../src/main/orca/promptMenu'

const RULE = '─'.repeat(120)
const DASHES = '╌'.repeat(120)

// --- A single question ------------------------------------------------------

const single = parsePromptMenu([
  '❯ Use the AskUserQuestion tool to ask me which color I prefer.',
  RULE,
  '  Ask · Color',
  '  Which color do you prefer?',
  '  ❯ 1. Red',
  '       Choose red',
  '    2. Green',
  '       Choose green',
  '    3. Blue',
  '       Choose blue',
  '    4. Type something else',
  '  ↑/↓ to navigate · Enter to select · Esc to cancel'
])
assert.ok(single, 'a question is recognised')
assert.equal(single.question, 'Which color do you prefer?')
assert.deepEqual(single.context, ['Ask · Color'])
assert.deepEqual(
  single.options.map((option) => [option.key, option.label, option.description]),
  [
    ['1', 'Red', 'Choose red'],
    ['2', 'Green', 'Choose green'],
    ['3', 'Blue', 'Choose blue'],
    ['4', 'Type something else', undefined]
  ]
)
assert.equal(single.multi, false)
assert.equal(single.canAdvance, false)
assert.equal(single.options[3].needsTyping, true, 'a free-text option is not offered as a button')
assert.equal(single.options[0].needsTyping, undefined)

// --- A multi-select step of a multi-part ask --------------------------------

const multiScreen = [
  RULE,
  '  Ask  Size ✔   Toppings   Submit',
  '  Which toppings?',
  '  ❯ 1. [ ] Cheese',
  '           Cheese topping',
  '    2. [✔] Olives',
  '           Olives topping',
  '    3. [ ] Peppers',
  '           Peppers topping',
  '    4. [ ] Type something else',
  '       Next',
  '  ↑/↓ to navigate · ←/→ to switch · Space to toggle · Esc to cancel'
]
const multi = parsePromptMenu(multiScreen)
assert.ok(multi)
assert.equal(multi.multi, true)
assert.equal(multi.canAdvance, true, 'a multi-select moves on with the arrow key, not a number')
assert.deepEqual(
  multi.options.map((option) => [option.label, option.checked]),
  [
    ['Cheese', false],
    ['Olives', true],
    ['Peppers', false],
    ['Type something else', false]
  ]
)
assert.equal(
  multi.options[3].description,
  undefined,
  'the unnumbered Next row is not mistaken for a description'
)

// Ticking a box must not change the signature, or the very next click would be
// refused as aimed at a stale menu.
const ticked = parsePromptMenu(multiScreen.map((line) => line.replace('[ ] Cheese', '[✔] Cheese')))
assert.equal(ticked?.signature, multi.signature)
assert.equal(ticked?.options[0].checked, true)

// --- The submit step --------------------------------------------------------

const submit = parsePromptMenu([
  RULE,
  '  Ask  Size ✔   Toppings ✔   Submit',
  '  Size:      Medium',
  '  Toppings:  Cheese',
  '  ❯ 1. Submit answers',
  '    2. Cancel',
  '  ↑/↓ to navigate · ←/→ to switch · Enter to select · Esc to cancel'
])
assert.ok(submit)
assert.deepEqual(submit.options.map((option) => option.label), ['Submit answers', 'Cancel'])
assert.equal(submit.question, 'Toppings: Cheese')
assert.equal(submit.canAdvance, false, 'only a multi-select offers Next')
assert.notEqual(submit.signature, multi.signature, 'each step of an ask is its own menu')

// --- An approval, with a file preview above it ------------------------------

const approval = parsePromptMenu([
  '● Write(notes.md)',
  RULE,
  ' Create file',
  ' notes.md',
  DASHES,
  '  1 # Plan',
  '  2 1. First do this',
  '  3 2. Then that',
  DASHES,
  ' Do you want to create notes.md?',
  ' ❯ 1. Yes',
  '   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)',
  '   3. No',
  ' Tab to amend · ctrl+x r to report unwanted prompt · Esc to cancel'
])
assert.ok(approval)
assert.equal(approval.question, 'Do you want to create notes.md?')
assert.deepEqual(approval.context, [], 'the preview above the dashed rule is not context')
assert.equal(approval.options.length, 3, 'a numbered list in the file being written is not the menu')
assert.equal(approval.options[0].label, 'Yes')
assert.equal(
  approval.options[1].label,
  'Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session',
  'the key hint is dropped from the label'
)
assert.equal(approval.options[2].label, 'No')

// A command preview that itself looks like a menu, directly above the real one.
const decoy = parsePromptMenu([
  RULE,
  ' Bash command',
  '   1. echo one',
  '   2. echo two',
  '   3. echo three',
  '   4. echo four',
  ' Do you want to proceed?',
  ' ❯ 1. Yes',
  '   2. No',
  ' Esc to cancel'
])
assert.deepEqual(
  decoy?.options.map((option) => option.label),
  ['Yes', 'No'],
  'the menu is the list nearest the key legend'
)

// --- Things that are not a prompt -------------------------------------------

assert.equal(
  parsePromptMenu([
    '● Here is the plan:',
    '  1. Read the code',
    '  2. Write the fix',
    RULE,
    '❯',
    RULE,
    '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 1 agent'
  ]),
  null,
  'a numbered list in the transcript above an idle input box is not a menu'
)
assert.equal(parsePromptMenu([]), null, 'an unreadable screen yields no menu')
assert.equal(
  parsePromptMenu([RULE, '  1. Red', '  2. Green']),
  null,
  'options with no key legend are not trusted'
)
assert.equal(
  parsePromptMenu([RULE, '  Pick one', '  2. Green', '  3. Blue', '  Enter to select · Esc to cancel']),
  null,
  'a list that does not start at 1 is not a menu'
)

console.log('prompt menu: all assertions passed')
