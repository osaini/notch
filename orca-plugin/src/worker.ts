// The Orca half of Notch (https://github.com/osaini/notch).
//
// It does one thing: when any agent's status changes, it tells the Notch
// overlay to look again. The message carries no agent data worth protecting and
// nothing ever comes back — Notch reads what it shows from Orca's own CLI — so
// this needs only `agent:read`, and cannot type into a terminal or change Orca.
//
// Orca transpiles this file when it loads: there is no build step.
import net from 'node:net'
import type { OrcaWorkerApi } from 'orca/worker'

/** Must match `BRIDGE_PIPE` in Notch's `src/main/orca/bridge.ts`. */
export const PIPE = String.raw`\\.\pipe\notch-orca-bridge`

/** After a failed connect, leave Notch alone this long: it is probably not running. */
const RETRY_AFTER_MS = 5_000

export interface StatusPing {
  v: 1
  type: 'agent.status.changed'
  paneKey: string
  state: string
}

let socket: net.Socket | null = null
let connecting: Promise<net.Socket | null> | null = null
let refusedAt = 0

function connect(pipe: string): Promise<net.Socket | null> {
  if (socket && !socket.destroyed) return Promise.resolve(socket)
  if (connecting) return connecting
  if (Date.now() - refusedAt < RETRY_AFTER_MS) return Promise.resolve(null)
  connecting = new Promise<net.Socket | null>((resolve) => {
    const next = net.createConnection(pipe)
    const fail = (): void => {
      refusedAt = Date.now()
      next.destroy()
      resolve(null)
    }
    next.once('error', fail)
    next.once('connect', () => {
      next.off('error', fail)
      next.on('error', () => next.destroy())
      next.on('close', () => {
        if (socket === next) socket = null
      })
      // An open pipe must not, by itself, keep an otherwise idle worker alive.
      next.unref()
      socket = next
      resolve(next)
    })
  }).finally(() => {
    connecting = null
  })
  return connecting
}

/** Sends one ping, connecting first if needed. Resolves false when Notch is not listening. */
export async function send(ping: StatusPing, pipe = PIPE): Promise<boolean> {
  const target = await connect(pipe)
  if (!target) return false
  return new Promise((resolve) => {
    target.write(`${JSON.stringify(ping)}\n`, (error) => resolve(!error))
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.events.on('agent.status.changed', (event) => {
    // Never awaited and never allowed to throw: a missing Notch is the normal
    // state for anyone who has the plugin but is not running the overlay.
    void send({
      v: 1,
      type: 'agent.status.changed',
      paneKey: event.paneKey,
      state: event.state
    }).catch(() => false)
  })
}

export function deactivate(): void {
  socket?.destroy()
  socket = null
}
