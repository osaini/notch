import { Menu, Tray, nativeImage } from 'electron'
import type { AppSettings, NotchColor } from '@shared/types'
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
  onToggleSound: (enabled: boolean) => void
  onToggleAlwaysShow: (enabled: boolean) => void
  onToggleLaunchAtLogin: (enabled: boolean) => void
  /** Null when the plugin is already connected and there is nothing to offer. */
  onConnectPlugin: () => void
  onQuit: () => void
}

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

  private render(): void {
    if (!this.tray) return
    this.tray.setToolTip(`Notch for Orca — ${this.summary}`)
    const settings = this.settings
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: this.summary, enabled: false },
        { type: 'separator' },
        {
          label: 'Play sounds',
          type: 'checkbox',
          checked: settings?.sound ?? true,
          click: (item) => this.actions.onToggleSound(item.checked)
        },
        {
          label: 'Show even when Orca is visible',
          type: 'checkbox',
          checked: settings?.alwaysShow ?? false,
          click: (item) => this.actions.onToggleAlwaysShow(item.checked)
        },
        {
          label: 'Start with Windows',
          type: 'checkbox',
          checked: settings?.launchAtLogin ?? false,
          click: (item) => this.actions.onToggleLaunchAtLogin(item.checked)
        },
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
