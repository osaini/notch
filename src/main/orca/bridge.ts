import { EventEmitter } from 'node:events'
import net from 'node:net'

/**
 * The receiving end of the Orca plugin in `orca-plugin/`.
 *
 * The plugin does one thing: it tells the notch the moment any agent's status
 * changes, so the notch can re-read Orca then instead of on a timer. This is
 * the listener it calls.
 *
 * The channel is one-way and carries no authority. A message only ever means
 * "look again" — what the notch then shows comes from Orca's CLI, not from the
 * message — and nothing is sent back. So a stray local process writing here can
 * cause a wasted refresh and nothing else, which is why there is no handshake.
 */

/** Must match `PIPE` in `orca-plugin/src/worker.ts`. */
export const BRIDGE_PIPE = String.raw`\\.\pipe\notch-orca-bridge`

/** Longest line accepted before a client is dropped as not speaking the protocol. */
const MAX_LINE_BYTES = 4_096

export class BridgeServer extends EventEmitter {
  private server: net.Server | null = null
  private readonly sockets = new Set<net.Socket>()

  start(): void {
    if (this.server) return
    const server = net.createServer((socket) => this.accept(socket))
    this.server = server
    server.on('error', (error) => {
      // Most likely another Notch already owns the pipe. The single-instance
      // lock makes that unreachable in practice; polling covers it regardless.
      this.emit('error', error)
    })
    server.listen(BRIDGE_PIPE)
  }

  stop(): void {
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    this.server?.close()
    this.server = null
  }

  private accept(socket: net.Socket): void {
    this.sockets.add(socket)
    let buffered = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      buffered += chunk
      let newline = buffered.indexOf('\n')
      while (newline >= 0) {
        const line = buffered.slice(0, newline)
        buffered = buffered.slice(newline + 1)
        if (line.length <= MAX_LINE_BYTES && isStatusPing(line)) this.emit('ping')
        newline = buffered.indexOf('\n')
      }
      // Whatever is left is one unfinished line; a real one is under 200 bytes.
      if (buffered.length > MAX_LINE_BYTES) socket.destroy()
    })
    socket.on('error', () => socket.destroy())
    socket.on('close', () => this.sockets.delete(socket))
  }
}

/** True for the one message the plugin sends. Anything else is ignored. */
export function isStatusPing(line: string): boolean {
  try {
    const message = JSON.parse(line) as { v?: unknown; type?: unknown }
    return message.v === 1 && message.type === 'agent.status.changed'
  } catch {
    return false
  }
}
