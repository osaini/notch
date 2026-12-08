import type { PromptMenu, PromptOption } from '@shared/types'

/**
 * Reads the numbered menu an agent is showing, from the terminal as rendered.
 *
 * Claude Code and Codex both draw every prompt they block on — a question, a
 * multi-select, an approval — as options numbered from 1, with a marker on the
 * highlighted one and a line of key hints underneath. Typing an option's number
 * chooses it in both. Claude Code:
 *
 *     ─────────────────────────────────────────
 *       Ask · Color
 *       Which color do you prefer?
 *       ❯ 1. Red
 *            Choose red
 *         2. Green
 *         3. Type something else
 *       ↑/↓ to navigate · Enter to select · Esc to cancel
 *
 * Codex:
 *
 *       Would you like to run the following command?
 *       Reason: May I write notes.txt as requested?
 *       $ Set-Content notes.txt hi
 *     › 1. Yes, proceed (y)
 *       2. Yes, and don't ask again for commands that start with `Set-Content` (p)
 *       3. No, and tell Codex what to do differently (esc)
 *       Press enter to confirm or esc to cancel
 *
 * Parsing that, rather than the tool call behind it, means the notch offers
 * exactly the keys the terminal would accept, never has to guess how an option
 * maps to a number, and needs nothing agent-specific: anything that draws a
 * menu this way gets buttons.
 */

/** A full-width rule: Claude Code separates the prompt from the transcript with one. */
const RULE = /^\s*[─━╌┄-]{12,}\s*$/
/** Indent, the highlight marker if this is the highlighted row, number, text. */
const OPTION = /^(\s*)([❯›>▶])?\s*(\d{1,2})\.\s+(\S.*?)\s*$/
const CHECKBOX = /^\[([ xX✔✓●◉])\]\s*(.*)$/
/** The key hints under a menu. Without them a numbered list is just a list. */
const LEGEND =
  /\b(?:esc to (?:cancel|interrupt)|enter to (?:select|submit|confirm)|space to toggle|to navigate)\b/i
const ADVANCE_LEGEND = /←\/→ to switch/
/** A key hint at the end of an option: "(y)", "(esc)", "(shift+tab)". */
const KEY_HINT = /\s*\((?:shift\+tab|esc|tab|[a-z])\)\s*$/i
/** Options that open a text field instead of answering. */
const NEEDS_TYPING = /^(?:Type something|Other$)/i
/**
 * How a line of transcript starts in either agent. Codex draws no rule above
 * its prompt, so this is what marks where the prompt's own lines begin.
 */
const TRANSCRIPT = /^\s*[•●▸›❯>✻⎿└✔✗■╭╰│]/
/** Lines that end in a question mark without being the question. */
const NOT_THE_QUESTION = /^(?:\$ |Reason:)/i
const MAX_ABOVE = 40
const MAX_CONTEXT_LINES = 3
const MAX_DETAIL_LINES = 4
const MAX_OPTIONS = 12

function clean(line: string): string {
  return line.replace(/\s+/g, ' ').trim()
}

export function parsePromptMenu(screen: readonly string[]): PromptMenu | null {
  // Only the block under the last rule can be a live prompt; anything above it
  // is transcript, which may well contain an old numbered list.
  let start = 0
  for (let index = screen.length - 1; index >= 0; index -= 1) {
    if (RULE.test(screen[index]) && /[─━]/.test(screen[index])) {
      start = index + 1
      break
    }
  }
  const block = screen.slice(start)

  // Anchor on the key legend and walk up to option 1. Scanning down from the top
  // instead would let a numbered list inside a command or file preview — which
  // an approval prompt shows above its real options — pass for the menu.
  let legendAt = -1
  for (let index = block.length - 1; index >= 0; index -= 1) {
    if (LEGEND.test(block[index])) {
      legendAt = index
      break
    }
  }
  if (legendAt < 0) return null

  let firstOptionAt = -1
  let expected: number | null = null
  for (let index = legendAt - 1; index >= 0; index -= 1) {
    const match = OPTION.exec(block[index])
    if (!match) continue
    const number = Number(match[3])
    if (expected !== null && number !== expected) break
    if (number === 1) {
      firstOptionAt = index
      break
    }
    expected = number - 1
  }
  if (firstOptionAt < 0) return null

  const options: PromptOption[] = []
  let lastOptionAt = -1
  const optionIndent = block[firstOptionAt].search(/\d/)
  let multi = false
  let highlighted = false

  for (let index = firstOptionAt; index < legendAt; index += 1) {
    const line = block[index]
    const match = OPTION.exec(line)
    if (match && Number(match[3]) === options.length + 1 && options.length < MAX_OPTIONS) {
      lastOptionAt = index
      if (match[2]) highlighted = true
      // Codex puts a description on the option's own line, set off by a gap.
      const [head, ...rest] = match[4].split(/\s{2,}/)
      const option: PromptOption = { key: match[3], label: head }
      if (rest.length > 0) option.description = clean(rest.join(' '))
      const checkbox = CHECKBOX.exec(option.label)
      if (checkbox) {
        multi = true
        option.checked = checkbox[1] !== ' '
        option.label = checkbox[2]
      }
      option.label = clean(option.label.replace(KEY_HINT, ''))
      if (NEEDS_TYPING.test(option.label)) option.needsTyping = true
      options.push(option)
      continue
    }
    // An indented line straight under an option is that option's description.
    if (
      options.length > 0 &&
      index === lastOptionAt + 1 &&
      line.trim() &&
      !LEGEND.test(line) &&
      !RULE.test(line) &&
      line.search(/\S/) > optionIndent
    ) {
      const previous = options[options.length - 1]
      const text = clean(line)
      // A multi-select ends in an unnumbered "Next" row; it is not a description.
      if (!previous.description && !/^(?:Next|Submit)$/i.test(text)) previous.description = text
    }
  }

  // A live menu always has one row highlighted. A numbered list in an agent's
  // reply never does — and Codex shows "esc to interrupt" under those while it
  // works, so the legend alone is not proof of a prompt.
  if (options.length === 0 || !highlighted) return null

  // The prompt's own lines sit directly above option 1, back to the nearest
  // rule, blank line, or line of transcript.
  const above: string[] = []
  for (let index = firstOptionAt - 1; index >= 0 && above.length < MAX_ABOVE; index -= 1) {
    const line = block[index]
    if (!line.trim() || RULE.test(line)) {
      if (above.length > 0) break
      continue
    }
    if (TRANSCRIPT.test(line)) break
    above.unshift(clean(line))
  }

  // Claude Code asks right above the options; Codex asks first and then shows
  // the command. Either way the question is the last line that reads as one.
  let questionAt = -1
  for (let index = above.length - 1; index >= 0; index -= 1) {
    if (above[index].endsWith('?') && !NOT_THE_QUESTION.test(above[index])) {
      questionAt = index
      break
    }
  }
  if (questionAt < 0) questionAt = above.length - 1
  const question = above[questionAt] ?? ''
  const context = above.slice(Math.max(0, questionAt - MAX_CONTEXT_LINES), Math.max(0, questionAt))
  // What is being decided on — for Codex, the command itself, which comes last.
  const details = above.slice(questionAt + 1).slice(-MAX_DETAIL_LINES)

  return {
    context,
    question,
    details,
    options,
    multi,
    canAdvance: multi && block.some((line) => ADVANCE_LEGEND.test(line)),
    signature: menuSignature(question, options, [...context, ...details])
  }
}

/**
 * Identifies a menu by what it says, so an answer is never sent to a different
 * one. The surrounding lines count: two approvals in a row ask the same question
 * with the same options, and only the command shown beside them tells them apart.
 *
 * What is ticked does not count — neither a checkbox nor the tick a multi-part
 * ask puts on a finished step — or toggling an option would make the very next
 * click look like it was aimed at a stale menu.
 */
export function menuSignature(
  question: string,
  options: readonly PromptOption[],
  surroundings: readonly string[] = []
): string {
  return [
    question,
    ...options.map((option) => `${option.key}.${option.label}`),
    ...surroundings.map((line) => clean(line.replace(/[✔✓]/g, '')))
  ].join('\u0001')
}
