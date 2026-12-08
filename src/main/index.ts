import { app, dialog, ipcMain, nativeTheme, session } from 'electron'
import type {
  ActionResult,
  AppSettings,
  AppSettingsPatch,
  NotchDragInput,
  OrcaSnapshot,
  SoundCue,
  SoundKind
} from '@shared/types'
import { NotchWindow } from './windows'
import { NotchTray } from './tray'
import { SettingsStore } from './settings'
import { OrcaCli } from './orca/cli'
import { OrcaMonitor } from './orca/monitor'
import { OrcaWindowWatcher, type OrcaWindowState } from './orca/orcaWindow'
import { BridgeServer } from './orca/bridge'
import { connectPlugin, refreshInstalledPlugin } from './orca/plugin'

/**
 * How long Orca has to stay out of view before the notch appears. Switching
 * windows passes through moments where Orca is briefly covered; without this
 * the notch would blink on and off with every Alt-Tab.
 */
const SHOW_AFTER_HIDDEN_MS = 900
/** How long a new question holds the panel open before it folds back to the pill. */
const QUESTION_PEEK_MS = 9_000
/** How long launching Notch again keeps it on screen when it would otherwise hide. */
const HELLO_MS = 5_000

const notch = new NotchWindow()
const cli = new OrcaCli()
const monitor = new OrcaMonitor(cli)
const orcaWindow = new OrcaWindowWatcher()
const bridge = new BridgeServer()
let tray: NotchTray | null = null
let settingsStore: SettingsStore | null = null
let quitting = false
let cueSequence = 0
let showTimer: NodeJS.Timeout | null = null
let helloUntil = 0

/** Set NOTCH_DEBUG=1 to trace why the notch is, or is not, on screen. */
function debug(...parts: unknown[]): void {
  if (process.env.NOTCH_DEBUG === '1') console.log('[notch]', new Date().toISOString().slice(11, 23), ...parts)
}

// `exit` rather than `quit`: a losing instance that merely queues a quit still
// runs the whenReady handler below and fights over the plugin pipe.
if (!app.requestSingleInstanceLock()) {
  app.exit(0)
} else {
  // Launching again is how someone checks it is running. Show it, even if Orca
  // is in view and it would normally stay away.
  app.on('second-instance', () => {
    debug('launched again')
    helloUntil = Date.now() + HELLO_MS
    applyVisibility()
    notch.peek(HELLO_MS - 1_000)
    setTimeout(applyVisibility, HELLO_MS + 50)
  })
}

function summarize(snapshot: OrcaSnapshot): string {
  if (snapshot.connection === 'cli-missing') return 'Orca is not installed'
  if (snapshot.connection === 'not-running') return 'Orca is not running'
  if (snapshot.connection === 'error') return 'Cannot reach Orca'
  const count = (kind: string): number => snapshot.items.filter((item) => item.kind === kind).length
  const needsYou = count('needs-you')
  const failed = count('failed')
  const ready = count('ready')
  const parts: string[] = []
  if (needsYou) parts.push(`${needsYou} need${needsYou === 1 ? 's' : ''} you`)
  if (failed) parts.push(`${failed} failed`)
  if (ready) parts.push(`${ready} ready`)
  if (snapshot.workingCount) parts.push(`${snapshot.workingCount} working`)
  return parts.length > 0 ? parts.join(' · ') : 'All quiet'
}

/**
 * The rule the app exists for: the notch is on screen when Orca is running but
 * cannot be seen, and off screen the moment Orca is back in view.
 */
function wantShown(): boolean {
  if (Date.now() < helloUntil) return true
  if (process.env.NOTCH_ALWAYS_SHOW === '1' || settingsStore?.get().alwaysShow) return true
  return orcaWindow.current === 'hidden'
}

function applyVisibility(): void {
  const want = wantShown()
  if (showTimer) {
    clearTimeout(showTimer)
    showTimer = null
  }
  if (!want) {
    setShown(false)
    return
  }
  if (notch.isShown()) return
  // Appearing is debounced; disappearing is not. Being late to show costs a
  // second; lingering over an Orca you are trying to read is the thing to avoid.
  const immediate = Date.now() < helloUntil || orcaWindow.current !== 'hidden'
  showTimer = setTimeout(
    () => {
      showTimer = null
      if (wantShown()) setShown(true)
    },
    immediate ? 0 : SHOW_AFTER_HIDDEN_MS
  )
}

function setShown(shown: boolean): void {
  if (notch.isShown() !== shown) debug(shown ? 'show' : 'hide', 'orca is', orcaWindow.current)
  notch.setShown(shown)
  monitor.setWatched(shown)
}

function playCue(kind: SoundKind): void {
  debug('cue', kind, notch.isShown() ? '' : '(notch off screen)')
  // A question folds the panel open so its answers are one click away. A
  // reminder does not: it is the same question, and it opened once already.
  if (kind === 'needs-you' && notch.isShown()) notch.peek(QUESTION_PEEK_MS)
  if (!settingsStore?.get().sound) return
  cueSequence += 1
  notch.send('notch:sound', { id: cueSequence, kind } satisfies SoundCue)
}

function applyLoginSetting(settings: AppSettings): void {
  // A dev build would register the bare Electron binary as the login item.
  if (!app.isPackaged) return
  try {
    // `path` is required on Windows: without it the Run entry points at
    // whatever Electron resolved at install time rather than the shipped exe.
    app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin, path: process.execPath })
  } catch (error) {
    console.error('[autostart]', (error as Error).message)
  }
}

function updateSettings(patch: AppSettingsPatch): void {
  void settingsStore?.update(patch).catch((error: unknown) => {
    console.error('[settings] could not save:', (error as Error).message)
  })
}

async function runConnectPlugin(): Promise<void> {
  const result = await connectPlugin(cli)
  await dialog.showMessageBox({
    type: result.ok ? 'info' : 'warning',
    title: 'Notch',
    message: result.message,
    detail: result.ok
      ? 'Notch will now hear about changes as they happen. The menu shows "Orca plugin connected" after the first one arrives.'
      : undefined,
    buttons: ['OK'],
    noLink: true
  })
}

function isString(value: unknown, max = 512): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
}

const BAD_REQUEST: ActionResult = { ok: false, message: 'That request was not understood.' }

function registerIpc(): void {
  ipcMain.handle('notch:getSnapshot', () => monitor.getSnapshot())
  ipcMain.handle('notch:getSettings', () => settingsStore?.get())
  ipcMain.handle('notch:updateSettings', (_event, patch: AppSettingsPatch) => {
    if (!settingsStore) throw new Error('Settings are not ready')
    // The store normalizes every field, so a malformed patch cannot persist.
    return settingsStore.update(patch)
  })
  ipcMain.handle('notch:getDragState', () => notch.getDragState())

  ipcMain.on('notch:setInteractive', (_event, interactive: unknown) => {
    notch.setInteractive(Boolean(interactive))
    monitor.setPanelOpen(Boolean(interactive))
    // The panel just opened: make sure the buttons match the terminals.
    if (interactive) monitor.revalidateMenus()
  })

  // These three reach a terminal, so each argument is shape-checked here rather
  // than trusted. What is actually typed is decided in the monitor, from the
  // menu the terminal is showing — never from text the renderer supplies.
  ipcMain.handle('notch:openItem', (_event, paneKey: unknown) =>
    isString(paneKey) ? monitor.openItem(paneKey) : BAD_REQUEST
  )
  ipcMain.handle('notch:openOrca', () => monitor.openOrca())
  ipcMain.handle('notch:answer', (_event, paneKey: unknown, key: unknown, signature: unknown) =>
    isString(paneKey) && isString(key, 2) && /^\d{1,2}$/.test(key) && isString(signature, 8_192)
      ? monitor.answer(paneKey, key, signature)
      : BAD_REQUEST
  )
  ipcMain.handle('notch:advance', (_event, paneKey: unknown, signature: unknown) =>
    isString(paneKey) && isString(signature, 8_192)
      ? monitor.advance(paneKey, signature)
      : BAD_REQUEST
  )
  ipcMain.on('notch:dismissItem', (_event, paneKey: unknown) => {
    if (isString(paneKey)) monitor.dismiss(paneKey)
  })

  ipcMain.on('notch:drag', (_event, input: unknown) => {
    if (!settingsStore || !input || typeof input !== 'object') return
    const candidate = input as Partial<NotchDragInput>
    if (
      (candidate.phase !== 'start' && candidate.phase !== 'move' && candidate.phase !== 'end') ||
      !Number.isFinite(candidate.screenX) ||
      !Number.isFinite(candidate.screenY) ||
      // The grab offset is optional, but a non-finite one is not: it is added to
      // the anchor on `start` and would poison every frame of the gesture.
      (candidate.grabX !== undefined && !Number.isFinite(candidate.grabX)) ||
      (candidate.grabY !== undefined && !Number.isFinite(candidate.grabY))
    ) {
      return
    }
    const landed = notch.handleDrag(candidate as NotchDragInput)
    if (landed) updateSettings({ position: landed })
  })

  ipcMain.on('notch:quit', () => {
    quitting = true
    app.quit()
  })
}

app.whenReady().then(async () => {
  if (process.platform !== 'win32') {
    dialog.showErrorBox('Unsupported platform', `Notch runs on Windows. This is ${process.platform}.`)
    app.exit(1)
    return
  }

  // Must stay byte-identical to `appId` in electron-builder.yml, or Windows
  // treats the running app and the installed shortcut as different identities.
  app.setAppUserModelId('dev.notch.app')
  nativeTheme.themeSource = 'dark'

  // A status overlay has no business with the camera, the microphone, location
  // or notifications. Electron grants several of these by default.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false)
  })
  session.defaultSession.setPermissionCheckHandler(() => false)

  settingsStore = new SettingsStore(app.getPath('userData'))
  const settings = await settingsStore.load()
  settingsStore.on('update', (next: AppSettings) => {
    notch.applySettings(next, true)
    monitor.setRemind(next.remind)
    applyLoginSetting(next)
    tray?.setSettings(next)
    notch.send('notch:settings', next)
    applyVisibility()
  })
  if (settingsStore.canApplyStartupSideEffects()) applyLoginSetting(settings)

  registerIpc()
  notch.trace = (message) => debug(message)
  notch.create()
  notch.browserWindow?.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
  })
  notch.applySettings(settings, false)
  notch.loadRenderer(process.env.ELECTRON_RENDERER_URL)

  monitor.setRemind(settings.remind)

  tray = new NotchTray({
    onChangeSettings: updateSettings,
    onOpenOrca: () => void monitor.openOrca(),
    onConnectPlugin: () => void runConnectPlugin(),
    onQuit: () => {
      quitting = true
      app.quit()
    }
  })
  tray.create()
  tray.setSettings(settings)

  monitor.on('snapshot', (snapshot: OrcaSnapshot) => {
    notch.send('notch:snapshot', snapshot)
    tray?.setStatus(snapshot.color, summarize(snapshot), snapshot.bridge)
  })
  monitor.on('cue', playCue)

  orcaWindow.on('change', (state: OrcaWindowState) => {
    debug('orca window', state)
    monitor.setWindowState(state)
    applyVisibility()
  })

  orcaWindow.on('sample', (line: string) => debug('sweep', line))

  bridge.on('ping', () => {
    debug('plugin ping')
    monitor.ping()
  })
  bridge.on('error', (error: Error) => console.error('[bridge]', error.message))

  void refreshInstalledPlugin()
  bridge.start()
  orcaWindow.start()
  monitor.start()
  applyVisibility()
})

app.on('window-all-closed', () => {
  if (quitting) app.quit()
})

app.on('before-quit', () => {
  quitting = true
  if (showTimer) clearTimeout(showTimer)
  monitor.stop()
  orcaWindow.stop()
  bridge.stop()
  tray?.destroy()
})
