import { spawn, type ChildProcess } from 'node:child_process'

/**
 * How long a one-shot PowerShell query may run before it is killed.
 *
 * A stuck-process backstop, not a latency budget. It has to clear Windows
 * PowerShell 5.1's one-time "Preparing modules for first use" pass, paid by the
 * first invocation after boot: about 2.5 s on a cold machine against 0.3 s warm.
 */
export const POWERSHELL_QUERY_TIMEOUT_MS = 10_000

/**
 * `-EncodedCommand` takes base64 of UTF-16LE. Encoding the whole program this
 * way means a script can contain quotes and newlines without any shell quoting.
 */
function encodedPowerShell(script: string): string {
  return Buffer.from(compactScript(script), 'utf16le').toString('base64')
}

/**
 * Drops indentation, blank lines and whole-line comments before encoding.
 *
 * The encoded form costs 2.7 characters per source character and the whole
 * command line is capped at 32,767 by Windows, so a commented C# helper would
 * otherwise sit uncomfortably close to the limit. Trimming also happens to put
 * a here-string's closing `"@` in column 0, where PowerShell requires it.
 */
export function compactScript(script: string): string {
  return script
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//') && !line.startsWith('#'))
    .join('\n')
}

function powerShellArgs(script: string): string[] {
  return ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedPowerShell(script)]
}

/** Spawns a hidden PowerShell that streams lines until killed. */
export function spawnPowerShellStream(script: string): ChildProcess {
  return spawn('powershell.exe', powerShellArgs(script), {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

/** Runs a script to completion and resolves its trimmed stdout. */
export function runPowerShell(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', powerShellArgs(script), {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    const timer = setTimeout(() => child.kill(), POWERSHELL_QUERY_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      const output = Buffer.concat(stdout).toString('utf8').trim()
      if (code === 0) resolve(output)
      else
        reject(
          new Error(Buffer.concat(stderr).toString('utf8').trim() || `PowerShell exited ${code}`)
        )
    })
  })
}
