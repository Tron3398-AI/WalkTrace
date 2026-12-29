import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { pair, pack, unpack, receiver, share } from '../src/link.js'

const code = () => '192.168.1.22/' + randomBytes(16).toString('hex')
const point = {
  type: 'point',
  session: 'a'.repeat(32),
  x: 1.2,
  z: 0.3,
  source: 'camera',
  at: 500000,
  seg: 0,
}

test('hub accepts private IPv4 destinations and validates the pairing key', async () => {
  assert.equal((await pair(code())).host, '192.168.1.22')
  for (const invalid of ['example.org', '127.0.0.1', '8.8.8.8', '172.32.0.1', '10.0.0.267'])
    await assert.rejects(pair(invalid + '/' + code().split('/')[1]))
  await assert.rejects(pair('10.0.0.2/short'))
})
test('encrypted position and reply round trip, rejecting an unrelated pairing', async () => {
  const session = code(),
    phone = await pair(session),
    hub = await pair(session),
    other = await pair(code())
  const packet = await pack(phone.key, point)
  await assert.rejects(unpack(other.key, packet))
  const data = await unpack(hub.key, packet)
  assert.deepEqual(data, point)
  const ack = receiver().accept(data, point.at)
  assert.deepEqual(await unpack(phone.key, await pack(hub.key, ack)), {
    type: 'ack',
    at: point.at,
    session: point.session,
  })
})
test('hub rejects stale positions and hides expired fixes then clears history', () => {
  const state = receiver(),
    t = point.at
  assert.equal(state.accept(point, t + 15000), null)
  assert.equal(state.accept({ ...point, x: Infinity }, t), null)
  assert.ok(state.accept(point, t))
  assert.equal(state.accept(point, t), null)
  assert.equal(state.read(t + 1).live, true)
  assert.equal(state.read(t + 4000).live, false)
  assert.equal(state.read(t + 31000).points.length, 0)
})
test('phone shares only relative position, records round trip once and stops', async () => {
  const link = await pair(code()),
    state = receiver()
  const s = {
    w: { name: 'Private room', source: 'steps', latency: [], points: [{ x: 3, z: 7, t: 3, seg: 0 }] },
    token: point.session,
  }
  let client
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('missing position')), 2000)
      client = share(
        link,
        s,
        async (type, { packet }) => {
          try {
            assert.equal(type, 'send')
            const data = await unpack(link.key, packet)
            assert.deepEqual(Object.keys(data).sort(), ['at', 'seg', 'session', 'source', 'type', 'x', 'z'])
            const ack = await pack(link.key, state.accept(data))
            await client.reply(ack)
            await client.reply(ack)
            clearTimeout(timeout)
            resolve()
          } catch (err) {
            reject(err)
          }
        },
        {},
      )
    })
    assert.equal(s.w.latency.length, 1)
    assert.equal(s.w.latency[0].z, 7)
  } finally {
    client?.close()
  }
})
