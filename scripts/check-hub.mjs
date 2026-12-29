import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createSocket } from 'node:dgram'
import assert from 'node:assert/strict'
import { pair, pack, unpack } from '../src/link.js'
const server = spawn(process.execPath, ['hub/start.mjs'], { stdio: ['ignore', 'pipe', 'inherit'] })
const client = createSocket('udp4')
const signal = AbortSignal.timeout(4000)
try {
  const [output] = await once(server.stdout, 'data', { signal })
  const link = await pair(output.toString().split('Pairing code  ')[1].split('\n')[0])
  const message = {
    type: 'point',
    x: 1.25,
    z: -3.4,
    at: Date.now(),
    seg: 0,
    session: 'a'.repeat(32),
    source: 'steps',
  }
  client.send(await pack(link.key, message), 4200, link.host)
  const [data] = await once(client, 'message', { signal })
  assert.equal((await unpack(link.key, data.toString())).at, message.at)
  const state = await (await fetch('http://127.0.0.1:4199/route')).json()
  assert.equal(state.live, true)
  assert.equal(state.points.at(-1).x, 1.25)
  console.log('UDP to dashboard and acknowledgement passed on same host')
} finally {
  client.close()
  server.kill()
}
