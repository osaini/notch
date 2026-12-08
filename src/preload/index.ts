import { contextBridge, ipcRenderer } from 'electron'
import type {
  ActionResult,
  AppSettings,
  NotchApi,
  NotchDragState,
  OrcaSnapshot,
  SoundCue
} from '@shared/types'

/** Wraps an ipcRenderer listener so callers get an unsubscribe function. */
function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: NotchApi = {
  onSnapshot: (cb) => subscribe<OrcaSnapshot>('notch:snapshot', cb),
  getSnapshot: () => ipcRenderer.invoke('notch:getSnapshot') as Promise<OrcaSnapshot>,
  onSound: (cb) => subscribe<SoundCue>('notch:sound', cb),
  onSettings: (cb) => subscribe<AppSettings>('notch:settings', cb),
  getSettings: () => ipcRenderer.invoke('notch:getSettings') as Promise<AppSettings>,
  updateSettings: (patch) =>
    ipcRenderer.invoke('notch:updateSettings', patch) as Promise<AppSettings>,
  onDragState: (cb) => subscribe<NotchDragState>('notch:dragState', cb),
  getDragState: () => ipcRenderer.invoke('notch:getDragState') as Promise<NotchDragState>,
  onForceExpand: (cb) => subscribe<void>('notch:force-expand', () => cb()),
  onForceCollapse: (cb) => subscribe<void>('notch:force-collapse', () => cb()),
  setInteractive: (interactive) => ipcRenderer.send('notch:setInteractive', interactive),
  dragNotch: (input) => ipcRenderer.send('notch:drag', input),
  openItem: (paneKey) => ipcRenderer.invoke('notch:openItem', paneKey) as Promise<ActionResult>,
  openOrca: () => ipcRenderer.invoke('notch:openOrca') as Promise<ActionResult>,
  answer: (paneKey, key, signature) =>
    ipcRenderer.invoke('notch:answer', paneKey, key, signature) as Promise<ActionResult>,
  advance: (paneKey, signature) =>
    ipcRenderer.invoke('notch:advance', paneKey, signature) as Promise<ActionResult>,
  dismissItem: (paneKey) => ipcRenderer.send('notch:dismissItem', paneKey),
  quit: () => ipcRenderer.send('notch:quit')
}

contextBridge.exposeInMainWorld('notch', api)
