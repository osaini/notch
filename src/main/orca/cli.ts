import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { RawWorktree } from './attention'

/**
 * Everything the notch knows about Orca, and everything it does to Orca, goes
 * through Orca's own `orca` CLI. That is the interface Orca publishes for other
 * programs: it finds the running app, authenticates to it, and keeps working
 * across Orca updates, none of which a private socket protocol would promise.
 *
 * SECURITY INVARIANT: the CLI is always spawned with an argv array and never
 * through a shell. Terminal handles and typed text come from Orca and from the
 * terminal's own screen, and must not be able to become command syntax.
 */

const CLI_TIMEOUT_MS = 10_000

export type OrcaCliErrorCode = 'cli-missing' | 'not-running' | 'failed'

export class OrcaCliError extends Error {
  constructor(
    readonly code: OrcaCliErrorCode,
    message: string,
    /** Orca's own error code, for the few callers that branch on one. */
    readonly orcaCode = '',
    readonly data: unknown = undefined
  ) {
    super(message)
  }
}

export interface OrcaTerminal {
  handle: string
  /** `<tabId>:<leafId>`, the id `worktree ps` uses for the agent in this pane. */
  paneKey: string
  title: string
  worktreeId: string
}

/** Error codes the CLI uses for "there is no Orca to talk to". */
const NOT_RUNNING = new Set(['runtime_unavailable', 'runtime_timeout', 'runtime_not_running'])

function candidates(): string[] {
  const found: string[] = []
  if (process.env.NOTCH_ORCA_CLI) found.push(process.env.NOTCH_ORCA_CLI)
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir) found.push(path.join(dir, 'orca.exe'))
  }
  // The per-user installer's location, for when PATH has not caught up yet —
  // a login item starts before a freshly edited PATH reaches it.
  if (process.env.LOCALAPPDATA) {
    found.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'))
  }
  return found
}

export function resolveOrcaCli(): string | null {
  for (const candidate of candidates()) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      // Not there; try the next one.
    }
  }
  return null
}

export class OrcaCli {
  private exe: string | null = null

  /** Runs one CLI command and resolves its `result`. */
  run<T>(args: readonly string[], timeoutMs = CLI_TIMEOUT_MS): Promise<T> {
    // Re-resolved after a miss, so installing Orca while the notch is running
    // is picked up without a restart.
    this.exe ??= resolveOrcaCli()
    const exe = this.exe
    if (!exe) {
      return Promise.reject(new OrcaCliError('cli-missing', 'The orca command was not found.'))
    }
    return new Promise<T>((resolve, reject) => {
      const child = spawn(exe, [...args, '--json'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        // Run from somewhere neutral: several commands default to "the
        // workspace of the current directory", which must never be ours.
        cwd: process.env.SystemRoot ?? undefined
      })
      const stdout: Buffer[] = []
      const timer = setTimeout(() => child.kill(), timeoutMs)
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk))
      child.stderr.resume()
      child.once('error', (error: NodeJS.ErrnoException) => {
        clearTimeout(timer)
        if (error.code === 'ENOENT') this.exe = null
        reject(
          new OrcaCliError(
            error.code === 'ENOENT' ? 'cli-missing' : 'failed',
            `Could not run the orca command: ${error.message}`
          )
        )
      })
      child.once('close', () => {
        clearTimeout(timer)
        const text = Buffer.concat(stdout).toString('utf8').trim()
        let parsed: { ok?: boolean; result?: T; error?: { code?: string; message?: string } }
        try {
          parsed = JSON.parse(text) as typeof parsed
        } catch {
          reject(new OrcaCliError('failed', 'Orca did not answer.'))
          return
        }
        if (parsed.ok && parsed.result !== undefined) {
          resolve(parsed.result)
          return
        }
        const code = parsed.error?.code ?? ''
        reject(
          new OrcaCliError(
            NOT_RUNNING.has(code) ? 'not-running' : 'failed',
            parsed.error?.message ?? 'Orca refused the request.',
            code,
            (parsed.error as { data?: unknown } | undefined)?.data
          )
        )
      })
    })
  }

  async worktrees(): Promise<RawWorktree[]> {
    const result = await this.run<{ worktrees?: RawWorktree[] }>(['worktree', 'ps'])
    return result.worktrees ?? []
  }

  async terminals(): Promise<OrcaTerminal[]> {
    const result = await this.run<{
      terminals?: {
        handle: string
        tabId?: string
        leafId?: string
        recordedPaneKey?: string
        title?: string | null
        worktreeId?: string
      }[]
    }>(['terminal', 'list'])
    return (result.terminals ?? []).map((terminal) => ({
      handle: terminal.handle,
      // A terminal Orca re-adopted after a restart keeps its pane under
      // `recordedPaneKey`; its tab and leaf ids are placeholders by then.
      paneKey: terminal.recordedPaneKey ?? `${terminal.tabId ?? ''}:${terminal.leafId ?? ''}`,
      title: terminal.title ?? '',
      worktreeId: terminal.worktreeId ?? ''
    }))
  }

  /** The terminal as drawn right now, one string per row. */
  async screen(handle: string): Promise<string[]> {
    const result = await this.run<{ terminal?: { tail?: string[]; source?: string } }>([
      'terminal',
      'read',
      '--terminal',
      handle,
      '--screen',
      '--limit',
      '80'
    ])
    // Without a rendered screen the CLI falls back to raw output, where a
    // repainted menu comes back as stacked fragments. Better no menu than a
    // wrong one.
    if (result.terminal?.source && result.terminal.source !== 'screen') return []
    return result.terminal?.tail ?? []
  }

  /** Writes `text` to the terminal exactly as given, with no Enter added. */
  async type(handle: string, text: string): Promise<void> {
    await this.run(['terminal', 'send', '--terminal', handle, '--text', text])
  }

  async switchTo(handle: string): Promise<void> {
    await this.run(['terminal', 'switch', '--terminal', handle])
  }

  /** Starts Orca if needed and asks it to show its window. */
  async open(): Promise<void> {
    await this.run(['open'], 30_000)
  }
}
