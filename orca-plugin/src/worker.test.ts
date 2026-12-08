import net from 'node:net'
import { assert, mountWorker, test } from 'orca/testing'
import * as main from './worker'

/** Stands in for Notch: a pipe that records every line written to it. */
function listen(pipe: string): Promise<{ lines: string[]; close: () => Promise<void> }> {
  const lines: string[] = []
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => lines.push(...chunk.split('\n').filter(Boolean)))
  })
  return new Promise((resolve) => {
    server.listen(pipe, () =>
      resolve({ lines, close: () => new Promise((done) => server.close(() => done())) })
    )
  })
}

test('sends one line per ping to a listening Notch', async () => {
  const pipe = String.raw`\\.\pipe\notch-bridge-test-${process.pid}`
  const notch = await listen(pipe)
  const sent = await main.send(
    { v: 1, type: 'agent.status.changed', paneKey: 'tab-1:pane-1', state: 'waiting' },
    pipe
  )
  assert.equal(sent, true)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual(notch.lines.map((line) => JSON.parse(line)), [
    { v: 1, type: 'agent.status.changed', paneKey: 'tab-1:pane-1', state: 'waiting' }
  ])
  main.deactivate()
  await notch.close()
})

test('a status change with no Notch running is swallowed', async () => {
  const worker = await mountWorker(main)
  await worker.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'tab-1:pane-1',
    state: 'done',
    receivedAt: 1
  })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
