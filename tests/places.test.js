import test from 'node:test'
import assert from 'node:assert/strict'
import { receiver, pack, unpack, pair } from '../src/link.js'
import { mapContext, confirm, markArea, shouldCapture } from '../phone/places.js'
import { visualLoop } from '../phone/visual.js'
import { visualSession } from '../hub/vision.mjs'

function map() {
  const path = [
    { x: 0, z: 0 },
    { x: 3, z: 4 },
    { x: 3, z: 5 },
    { x: 6, z: 10 },
  ]
  const views = path.map((p, i) => ({ ...p, zone: [0, 1, 1, 2][i], yaw: 0, features: 'private' }))
  return {
    views,
    names: ['Home', 'Study', 'Hall'],
    path,
    zone: 2,
    ready: true,
    tracker: { state: { yaw: 0, at: 10000 } },
  }
}
test('mapping skips a duplicate heading but captures turns, steps and a new zone', () => {
  const { views, path } = map()
  assert.equal(shouldCapture(views, path[0], Math.PI * 2 - 0.15, 0), false)
  assert.equal(shouldCapture(views, path[0], 0.8, 0), true)
  assert.equal(shouldCapture(views, { x: 0, z: -1.2 }, 0, 0), true)
  assert.equal(shouldCapture(views, path[0], 0, 1), true)
  assert.equal(shouldCapture(Array(96).fill(views[0]), path[2], 2, 1), true)
  assert.equal(shouldCapture(Array(144).fill(views[0]), path[2], 2, 1), false)
})
test('naming a spot includes views just captured, leaving earlier places alone', () => {
  const s = map()
  markArea(s, '  Front   door ')
  assert.equal(s.names[s.zone], 'Front door')
  assert.equal(s.views[3].zone, s.zone)
  assert.equal(s.views[1].zone, 1)
  markArea(s, 'study')
  assert.equal(s.zone, 1)
})
test('a stationary estimate needs two nearby observations from the same area', () => {
  const { views } = map()
  const one = confirm(views, null, { index: 1, inliers: 30 })
  assert.equal(one.reason, 'checking')
  assert.equal(one.fix, undefined)
  assert.equal(confirm(views, one.candidate, { index: 2, inliers: 17 }).fix.index, 1)
  assert.equal(confirm(views, one.candidate, { index: 3, inliers: 50 }).fix, undefined)
  assert.deepEqual(confirm(views, one.candidate, { reason: 'ambiguous' }), { reason: 'ambiguous' })
  views[2].zone = 0
  assert.equal(confirm(views, one.candidate, { index: 2, inliers: 60 }).fix, undefined)
})
test('the hub shows no old walking endpoint on lookup or after a miss, stop or timeout', () => {
  const s = map(),
    state = receiver(),
    t = 140000
  const msg = { session: 'a'.repeat(32), type: 'point', seg: 0, at: t, source: 'steps', ...s.path.at(-1) }
  assert.ok(state.accept(msg, t))
  function publish(time, idx) {
    const context = mapContext(s, true, idx === undefined ? null : { index: idx })
    const frame = {
      ...msg,
      source: 'visual',
      session: 'b'.repeat(32),
      at: time,
      context,
      x: s.views[idx]?.x,
      z: s.views[idx]?.z,
    }
    assert.ok(state.accept(frame, time))
    return state.read(time)
  }
  assert.deepEqual(publish(t + 1).points, [])
  const hit = publish(t + 2, 1)
  assert.equal(hit.points.length, 1)
  assert.equal(hit.points[0].x, 3)
  assert.equal(JSON.stringify(hit).includes('private'), false)
  assert.deepEqual(publish(t + 3).points, [])
  publish(t + 4, 2)
  assert.equal(state.read(t + 3600).context.match, -1)
  assert.equal(state.read(t + 3600).points.length, 0)
  publish(t + 4000, 1)
  state.end('b'.repeat(32))
  assert.equal(state.read(t + 4001).live, false)
  assert.equal(state.read(t + 4001).context.match, -1)
  assert.equal(state.read(t + 35000).context, null)
})
test('a delayed camera or network reply cannot restore a stopped or stale location', async () => {
  const s = { ...map(), lookup: true }
  let t = 10000,
    release
  const channel = {
    view: async (action) => (action === 'open' ? { loaded: 4 } : { index: 1, inliers: 27 }),
  }
  let pause = false
  const loop = visualLoop(
    s,
    channel,
    () =>
      pause
        ? new Promise((r) => {
            release = r
          })
        : '/9j/test',
    () => {},
    () => t,
  )
  await loop.tick()
  t += 1050
  await loop.tick()
  assert.equal(s.fix.index, 1)
  pause = true
  t += 1200
  const delayed = loop.tick()
  t += 4000
  await loop.tick()
  assert.equal(s.fix, null)
  release('/9j/test')
  await delayed
  assert.equal(s.reason, 'slow')
  t += 1000
  const stopped = loop.tick()
  loop.stop()
  release('/9j/test')
  await stopped
  assert.equal(s.fix, null)
  assert.equal(s.reason, 'slow')
})
test('one full reference batch fits its encrypted request and expires in memory', async () => {
  const { key } = await pair('10.0.0.2/' + '7'.repeat(32))
  const refs = Array.from({ length: 96 }, (_, i) => ({
    x: i,
    z: 0,
    zone: 1,
    yaw: 1,
    features: 'a'.repeat(15360),
  }))
  const session = 'a'.repeat(32)
  let i = 0
  const req = (action, at) => ({ session, at, action, nonce: String(++i).padStart(32, '0') })
  const server = visualSession()
  const ciphertext = await pack(key, { ...req('open', 130000), refs })
  assert.ok(ciphertext.length < 2400000)
  const message = await unpack(key, ciphertext, 2400000)
  assert.equal(server.accept(message, 130000).loaded, 96)
  assert.throws(() => server.accept(message, 130001))
  assert.equal(server.accept(req('locate', 191000), 191000).reason, 'expired')
  assert.throws(() => server.accept({ ...req('open', 200000), refs: [...refs, refs[0]] }, 200000))
})
test('a map with a fake marker, unbounded geometry or missing place labels is rejected', () => {
  const s = map(),
    state = receiver(),
    time = 135000
  const context = mapContext(s, true, { index: 1 })
  const msg = {
    session: 'b'.repeat(32),
    type: 'point',
    seg: 0,
    at: time,
    source: 'visual',
    x: 3,
    z: 4,
    context,
  }
  assert.equal(state.accept({ ...msg, x: 8 }, time), null)
  assert.equal(state.accept({ ...msg, context: { ...context, match: -1 } }, time), null)
  assert.equal(state.accept({ ...msg, context: { ...context, path: [{ x: Infinity, z: 0 }] } }, time), null)
  assert.equal(state.accept({ ...msg, context: { ...context, names: [] } }, time), null)
  assert.equal(state.accept({ ...msg, context: { ...context, views: [null] } }, time), null)
  assert.ok(state.accept(msg, time))
})
