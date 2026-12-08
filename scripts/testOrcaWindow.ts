/**
 * Covers the parts of the Orca-visibility helper that can be checked without a
 * desktop: how its output is read, and that the script it is built from still
 * fits on a Windows command line. The window walk itself is exercised by hand —
 * see CONTRIBUTING.md.
 */
import assert from 'node:assert/strict'
import {
  parseSweepLine,
  raiseScript,
  sweepScript,
  VISIBLE_FRACTION
} from '../src/main/orca/orcaWindow'
import { compactScript } from '../src/main/powershell'
import { isStatusPing } from '../src/main/orca/bridge'

// --- Reading the sweep ------------------------------------------------------

assert.equal(parseSweepLine('absent'), 'absent')
assert.equal(parseSweepLine('fraction 1'), 'visible')
assert.equal(parseSweepLine('fraction 0'), 'hidden')
assert.equal(parseSweepLine('fraction -1\r'), 'hidden', 'no window at all is hidden, and CRLF is tolerated')
assert.equal(parseSweepLine(`fraction ${VISIBLE_FRACTION}`), 'visible', 'the threshold itself counts as visible')
assert.equal(parseSweepLine('fraction 0.299'), 'hidden', 'a sliver peeking out is not visible')
assert.equal(parseSweepLine('fraction 0.871'), 'visible', 'a window partly covered by a small one still is')
assert.equal(parseSweepLine(''), null)
assert.equal(parseSweepLine('fraction 0,5'), null, 'a comma decimal would mean the culture leaked in')
assert.equal(parseSweepLine('Add-Type : error CS1002'), null, 'noise is ignored rather than guessed at')

// --- Encoding ---------------------------------------------------------------

const compacted = compactScript(`
  # a PowerShell comment
  Add-Type @"
    // a C# comment
    public static class X { }

  "@
  [X]::new()
`)
assert.equal(
  compacted,
  'Add-Type @"\npublic static class X { }\n"@\n[X]::new()',
  'comments and indentation go, and the here-string terminator lands in column 0'
)

// The helpers are passed with -EncodedCommand: base64 of UTF-16LE, so each source
// character costs 8/3 on the command line, which Windows caps at 32,767.
for (const [name, script] of [
  ['sweep', sweepScript(4242)],
  ['raise', raiseScript()]
] as const) {
  const encoded = Buffer.from(compactScript(script), 'utf16le').toString('base64')
  assert.ok(
    encoded.length < 28_000,
    `the ${name} helper encodes to ${encoded.length} characters, too close to the 32,767 limit`
  )
}

// --- The plugin's message ---------------------------------------------------

assert.equal(
  isStatusPing('{"v":1,"type":"agent.status.changed","paneKey":"a:b","state":"done"}'),
  true
)
assert.equal(isStatusPing('{"v":2,"type":"agent.status.changed"}'), false, 'an unknown version is ignored')
assert.equal(isStatusPing('{"v":1,"type":"terminal.send","text":"rm -rf /"}'), false)
assert.equal(isStatusPing('not json'), false)
assert.equal(isStatusPing('null'), false)

console.log('orca window: all assertions passed')
