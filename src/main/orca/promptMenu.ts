import type { PromptMenu, PromptOption } from '@shared/types'

/**
 * Reads the numbered menu an agent is showing, from the terminal as rendered.
 *
 * Every prompt Claude Code blocks on — a question, a multi-select, an approval —
 * is drawn the same way: a rule across the terminal, some lines of context, then
 * options numbered from 1 that are chosen by typing their number:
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
 * Parsing that, rather than the tool call behind it, means the notch offers
 * exactly the keys the terminal would accept and never has to guess how an
 * option maps to a number.
 */

/** A full-width rule: Claude Code separates the prompt from the transcript with one. */
const RULE = /^\s*[─━╌┄-]{12,}\s*$/
const OPTION = /^(\s*)(?:[❯›>▶]\s*)?(\d{1,2})\.\s+(\S.*?)\s*$/
const CHECKBOX = /^\[([ xX✔✓●◉])\]\s*(.*)$/
/** The key legend under a menu. Its presence is what marks a live prompt. */
const LEGEND = /\b(?:Esc to cancel|Enter to select|Space to toggle|to navigate)\b/i
const ADVANCE_LEGEND = /←\/→ to switch/
const NEEDS_TYPING = /^(?:Type something|Other\b|No, and tell|Tell Claude)/i
const MAX_CONTEXT_LINES = 3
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
    const number = Number(match[2])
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

  for (let index = firstOptionAt; index < legendAt; index += 1) {
    const line = block[index]
    const match = OPTION.exec(line)
    if (match && Number(match[2]) === options.length + 1 && options.length < MAX_OPTIONS) {
      lastOptionAt = index
      let label = match[3]
      const option: PromptOption = { key: match[2], label }
      const checkbox = CHECKBOX.exec(label)
      if (checkbox) {
        multi = true
        option.checked = checkbox[1] !== ' '
        label = checkbox[2]
        option.label = label
      }
      // Drop the trailing key hint some options carry, e.g. "(shift+tab)".
      option.label = clean(option.label.replace(/\s*\((?:shift\+tab|esc)\)\s*$/i, ''))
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

  if (options.length === 0) return null

  // The question is whatever sits directly above option 1, up to the previous
  // blank line or rule. The last of those lines is the question itself.
  const above: string[] = []
  for (let index = firstOptionAt - 1; index >= 0; index -= 1) {
    const line = block[index]
    if (!line.trim() || RULE.test(line)) {
      if (above.length > 0) break
      continue
    }
    above.unshift(clean(line))
    if (above.length > MAX_CONTEXT_LINES) break
  }
  const question = above.pop() ?? ''
  const context = above.slice(-MAX_CONTEXT_LINES)

  return {
    context,
    question,
    options,
    multi,
    canAdvance: multi && block.some((line) => ADVANCE_LEGEND.test(line)),
    signature: menuSignature(question, options)
  }
}

/**
 * Identifies a menu by what it says, ignoring what is ticked: toggling a
 * checkbox must not make the next click look like it is aimed at a stale menu.
 */
export function menuSignature(question: string, options: readonly PromptOption[]): string {
  return [question, ...options.map((option) => `${option.key}.${option.label}`)].join('\u0001')
}
