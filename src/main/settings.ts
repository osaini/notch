import { EventEmitter } from 'node:events'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { AppSettings, AppSettingsPatch, ScreenEdge } from '@shared/types'

const EDGES = new Set<ScreenEdge>(['top', 'bottom', 'left', 'right'])

export const DEFAULT_SETTINGS: AppSettings = {
  position: {
    displayId: null,
    edge: 'top',
    offset: 0.5
  },
  launchAtLogin: false,
  sound: true,
  alwaysShow: false,
  remind: true,
  followCursor: true
}

/**
 * Keys only the pre-Orca Notch wrote. Finding one means this file predates the
 * rescope, when the notch was a general agent dashboard parked wherever suited
 * that — so its position is not carried over, and the notch starts where the
 * new one belongs: top centre. Everything else in the file still applies.
 */
const LEGACY_KEYS = ['theme', 'mobileBridge']

function clampOffset(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(0, Math.min(1, value))
}

function normalize(raw: unknown, current = DEFAULT_SETTINGS): AppSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return current
  const value = raw as Record<string, unknown>
  const legacy = LEGACY_KEYS.some((key) => key in value)
  const rawPosition =
    !legacy && value.position && typeof value.position === 'object' && !Array.isArray(value.position)
      ? (value.position as Record<string, unknown>)
      : {}
  const edge = EDGES.has(rawPosition.edge as ScreenEdge)
    ? (rawPosition.edge as ScreenEdge)
    : current.position.edge
  const displayId =
    rawPosition.displayId === null || typeof rawPosition.displayId === 'string'
      ? rawPosition.displayId
      : current.position.displayId

  return {
    position: {
      displayId,
      edge,
      offset: clampOffset(rawPosition.offset, current.position.offset)
    },
    launchAtLogin:
      typeof value.launchAtLogin === 'boolean' ? value.launchAtLogin : current.launchAtLogin,
    sound: typeof value.sound === 'boolean' ? value.sound : current.sound,
    alwaysShow: typeof value.alwaysShow === 'boolean' ? value.alwaysShow : current.alwaysShow,
    remind: typeof value.remind === 'boolean' ? value.remind : current.remind,
    followCursor:
      typeof value.followCursor === 'boolean' ? value.followCursor : current.followCursor
  }
}

export class SettingsStore extends EventEmitter {
  private readonly filePath: string
  private value: AppSettings = DEFAULT_SETTINGS
  private startupValueAuthoritative = false
  /**
   * Settings can arrive faster than the filesystem can persist them (a drag
   * landing while a tray toggle is still being written, say). Keep the merge, write, and event in
   * one ordered transaction so concurrent callers neither race over the same
   * temporary file nor let an older snapshot win on disk.
   */
  private updateWork: Promise<void> = Promise.resolve()

  constructor(userDataDir: string) {
    super()
    this.filePath = path.join(userDataDir, 'settings.json')
  }

  async load(): Promise<AppSettings> {
    let text: string
    try {
      text = await fsp.readFile(this.filePath, 'utf8')
    } catch (error) {
      this.value = DEFAULT_SETTINGS
      // On Windows, reading "file-as-directory/settings.json" can also report
      // ENOENT. Only a genuinely absent file inside a readable directory is an
      // authoritative first run.
      this.startupValueAuthoritative = false
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        try {
          this.startupValueAuthoritative =
            (await fsp.stat(path.dirname(this.filePath))).isDirectory()
        } catch {
          this.startupValueAuthoritative = false
        }
      }
      return this.value
    }
    try {
      this.value = normalize(JSON.parse(text))
      this.startupValueAuthoritative = true
    } catch {
      // A transient/partial read is not evidence that launch-at-login was
      // disabled. Show safe defaults, but do not apply them to OS state.
      this.value = DEFAULT_SETTINGS
      this.startupValueAuthoritative = false
    }
    return this.value
  }

  /** Whether startup may safely mirror the loaded value into OS integrations. */
  canApplyStartupSideEffects(): boolean {
    return this.startupValueAuthoritative
  }

  get(): AppSettings {
    return this.value
  }

  update(patch: AppSettingsPatch): Promise<AppSettings> {
    const result = this.updateWork.then(async () => {
      const current = this.value
      const merged: AppSettings = {
        ...current,
        ...patch,
        position: {
          ...current.position,
          ...(patch.position ?? {})
        }
      }
      const next = normalize(merged, current)
      await this.save(next)
      // Do not expose a value that failed to reach disk, and do not emit an
      // update whose side effects cannot survive a restart.
      this.value = next
      this.emit('update', next)
      return next
    })
    // A failed write rejects its own caller but must not poison later updates.
    this.updateWork = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async save(value: AppSettings): Promise<void> {
    await fsp.mkdir(path.dirname(this.filePath), { recursive: true })
    const temporary = `${this.filePath}.tmp`
    await fsp.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await fsp.rename(temporary, this.filePath)
  }
}
