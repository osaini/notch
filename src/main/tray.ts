import { Menu, Tray, nativeImage } from 'electron'
import type { AppSettings, AppSettingsPatch, NotchColor } from '@shared/types'
import { STATUS_COLORS, renderTrayMark } from './trayRender'

/** The Windows tray sits on dark chrome, so the mark carries its own backing. */
const TRAY_BACKGROUND = '#171513'
const TRAY_FOREGROUND = '#F4EFE7'

export function trayImage(color: NotchColor): Electron.NativeImage {
  const bitmap = renderTrayMark({
    logicalSize: 16,
    scale: 2,
    background: TRAY_BACKGROUND,
    foreground: TRAY_FOREGROUND,
    status: STATUS_COLORS[color]
  })
  return nativeImage.createFromBitmap(bitmap.pixels, {
    width: bitmap.width,
    height: bitmap.height,
    scaleFactor: bitmap.scaleFactor
  })
}

export interface TrayActions {
  onChangeSettings: (patch: AppSettingsPatch) => void
  onOpenOrca: () => void
  onConnectPlugin: () => void
  onQuit: () => void
}

type Toggle = 'sound' | 'remind' | 'followCursor' | 'alwaysShow' | 'launchAtLogin'

/**
 * The notch is frameless, skips the taskbar, and is off screen whenever Orca is
 * in view — so the tray icon is the one thing that is always reachable, and the
 * only place its settings and Quit can live.
 */
export class NotchTray {
  private tray: Tray | null = null
  private color: NotchColor = 'grey'
  private summary = 'Starting'
  private settings: AppSettings | null = null
  private bridge = false

  constructor(private readonly actions: TrayActions) {}

  create(): void {
    this.tray = new Tray(trayImage(this.color))
    this.tray.on('click', () => this.actions.onOpenOrca())
    this.render()
  }

  setStatus(color: NotchColor, summary: string, bridge: boolean): void {
    if (this.color === color && this.summary === summary && this.bridge === bridge) return
    if (this.color !== color) this.tray?.setImage(trayImage(color))
    this.color = color
    this.summary = summary
    this.bridge = bridge
    this.render()
  }

  setSettings(settings: AppSettings): void {
    this.settings = settings
    this.render()
  }

  destroy(): void {
    this.tray?.destroy()
    this.tray = null
  }

  private toggle(label: string, key: Toggle, fallback: boolean): Electron.MenuItemConstructorOptions {
    return {
      label,
      type: 'checkbox',
      checked: this.settings?.[key] ?? fallback,
      click: (item) => this.actions.onChangeSettings({ [key]: item.checked })
    }
  }

  private render(): void {
    if (!this.tray) return
    this.tray.setToolTip(`Notch for Orca — ${this.summary}`)
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: this.summary, enabled: false },
        { label: 'Open Orca', click: this.actions.onOpenOrca },
        { type: 'separator' },
        this.toggle('Play sounds', 'sound', true),
        this.toggle('Remind me about unanswered questions', 'remind', true),
        { type: 'separator' },
        this.toggle('Follow the screen I am using', 'followCursor', true),
        this.toggle('Show even when Orca is visible', 'alwaysShow', false),
        this.toggle('Start with Windows', 'launchAtLogin', false),
        { type: 'separator' },
        this.bridge
          ? { label: 'Orca plugin connected', enabled: false }
          : { label: 'Connect the Orca plugin…', click: this.actions.onConnectPlugin },
        { type: 'separator' },
        { label: 'Quit Notch', click: this.actions.onQuit }
      ])
    )
  }
}
