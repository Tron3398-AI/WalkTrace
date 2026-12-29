import assert from 'node:assert/strict'
import test from 'node:test'
import { visualSession } from '../hub/vision.mjs'
import { visionClient } from '../hub/vision-client.mjs'
import { mapCapacity, repairBatch } from '../phone/capacity.js'
import { visualLoop } from '../phone/visual.js'
import { acceptPose } from '../phone/spatial.js'
import { mapContext } from '../phone/places.js'
import { likelyArea, probeFinish, probeStart } from '../phone/metrics.js'
import { receiver } from '../src/link.js'

const session = 'a'.repeat(32)
const other = 'b'.repeat(32)
const tile = (index) => ({ index, cloud: String(index + 1).padStart(12, '0') })
const noop = () => {}
const pose = (x) => ({ x, y: 1.3, z: 1, yaw: 0, tilt: 0, normal: true })
const view = { ...pose(0), zone: 1, features: 'private' }
const home = () => ({
  path: [pose(4)],
  native: true,
  ready: true,
  tracker: { state: { samples: 0 } },
  surfaces: Array.from({ length: mapCapacity }, (_, i) => tile(i)),
  views: [view],
  names: ['Home', 'Study', 'Hall'],
  zone: 0,
  rooms: [],
  recent: [],
})
const ids = () => {
  let n = 0
  return (action, extra, at = Date.now()) => ({
    action,
    session,
    nonce: String(++n).padStart(32, '0'),
    at,
    ...extra,
  })
}

test('a resumed scan fills lost slots without overwriting a newer view or enabling recognition', () => {
  const server = visualSession(),
    message = ids()
  let time = 10000
  const send = (action, extra) => server.accept(message(action, extra, time), time)
  const repair = (...tiles) => send('repair', { tiles })
  send('open', { refs: [view] })
  send('tiles', { tiles: [tile(0)] })
  server.touch(session, time)
  const revision = server.geometry(session, time).version
  time += 31000
  assert.equal(server.summary(other), null)
  assert.deepEqual(server.geometry(session, time).tiles, [])
  const newest = { index: 2, cloud: 'A'.repeat(12) }
  repair(newest)
  assert.equal(send('locate', {}).reason, 'expired')
  const full = server.geometry(session, time, revision)
  assert.equal(full.tiles[2], newest.cloud)
  repair(tile(0), tile(1), tile(2))
  assert.deepEqual(server.geometry(session, time, full.version).changes, [tile(0), tile(1)])
  assert.deepEqual(server.geometry(session, time).tiles, [
    tile(0).cloud,
    tile(1).cloud,
    newest.cloud,
  ])
  const stable = server.summary(session).version
  repair(tile(0), tile(2))
  assert.equal(stable, server.summary(session).version)
  assert.throws(() => repair(tile(3), tile(mapCapacity)))
  assert.throws(() => repair(tile(3), { ...tile(4), depth: {} }))
  assert.throws(() => repair({ ...tile(3), cloud: '' }))
  assert.throws(() => repair(...Array(repairBatch + 1).fill(tile(3))))
  assert.equal(send('repair', { session: other, tiles: [tile(3)] }).reason, 'expired')
  assert.equal(server.summary(session).surfaces, 3)
  send('close')
  assert.equal(repair(tile(3)).reason, 'expired')
  time += 30001
  assert.deepEqual(server.geometry(session, time).tiles, [])
  send('preview', { count: 1 })
  assert.throws(() => repair(tile(0)))
})

test('the live worker requests only missing slots, including a hole before the last one, through 144', async () => {
  const worker = visionClient(),
    message = ids(),
    s = home()
  const batches = []
  const loop = visualLoop(
    s,
    {
      view(action, payload) {
        assert.equal(action, 'repair')
        assert.ok(payload.tiles.length <= repairBatch)
        batches.push(...payload.tiles)
        return worker.accept(message(action, payload))
      },
    },
    () => {
      throw Error('No new shutter required')
    },
    noop,
  )
  try {
    const end = tile(mapCapacity - 1)
    await worker.accept(message('repair', { tiles: [tile(0), end, tile(2)] }))
    assert.deepEqual(worker.missing(session, 4), [1, 3])
    assert.deepEqual(worker.missing(other, 4), [0, 1, 2, 3])
    for (let i = 0; i < mapCapacity; i++) {
      const missing = worker.missing(session, loop.surfaceCount())
      if (!missing.length) break
      await loop.repair(missing)
    }
    assert.equal(batches.length, mapCapacity - 3)
    assert.equal(new Set(batches.map((t) => t.index)).size, batches.length)
    assert.deepEqual(
      (await worker.geometry(session)).tiles,
      s.surfaces.map((t) => t.cloud),
    )
    assert.equal(worker.summary(session).surfaces, mapCapacity)
    assert.deepEqual(worker.missing(session, mapCapacity), [])
    assert.equal(s.fix, undefined)
    const opened = await worker.accept(message('open', { refs: [view], surfaceCount: mapCapacity }))
    assert.deepEqual(opened.missing, [])
    await worker.accept(message('preview', { session: other, count: 1 }))
    await worker.accept(message('tiles', { session: other, tiles: [tile(0)] }))
    assert.equal(worker.summary(other).surfaces, 1)
    await worker.accept(message('close', { session: other }))
    assert.deepEqual(worker.summary(other), { version: 0, surfaces: 0 })
  } finally {
    loop.stop()
    await worker.close()
  }
})

test('an interrupted Track Me upload retries in the background without blocking a fresh match', async () => {
  const s = { ...home(), lookup: true }
  let now = 10000,
    release,
    uploads = 0,
    attempts = 0
  const channel = {
    async view(action, payload) {
      if (action === 'open') return { loaded: 1 }
      if (action === 'tiles') {
        if (++uploads === 2) throw Error('Wi-Fi offline')
        return {}
      }
      if (action === 'repair') {
        assert.deepEqual(payload.tiles, [tile(6), tile(7)])
        if (++attempts === 1) throw Error('Still offline')
        return new Promise((resolve) => {
          release = resolve
        })
      }
      assert.equal(action, 'locate')
      return { index: 0, inliers: 25 }
    },
  }
  const loop = visualLoop(
    s,
    channel,
    () => ({ pose: pose(0), photo: '/9j/test', frameTime: now }),
    noop,
    () => now,
  )
  assert.equal(loop.surfaceCount(), undefined)
  acceptPose(s, pose(0), now)
  await loop.tick()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(s.modelError, true)
  assert.equal(loop.surfaceCount(), mapCapacity)
  await loop.repair([6, 7])
  await loop.repair([6, 7])
  assert.equal(attempts, 1)
  now += 1100
  acceptPose(s, pose(0), now)
  await loop.tick()
  assert.equal(s.fix.index, 0)
  now += 600
  await loop.repair([-1])
  await loop.repair([mapCapacity])
  await loop.repair(Array(repairBatch + 1).fill(6))
  assert.equal(attempts, 1)
  const pending = loop.repair([6, 7])
  await loop.repair([6, 7])
  assert.equal(attempts, 2)
  now += 500
  acceptPose(s, pose(0), now)
  await loop.tick()
  assert.equal(s.fixAt, now)
  release({})
  await pending
  assert.equal(s.modelError, false)
  loop.stop()
  await loop.repair([6, 7])
  assert.equal(attempts, 2)
})

test('a long reply cannot pair a recent camera observation with an expired first view', async () => {
  const s = { ...home(), lookup: true, surfaces: [], native: false }
  let t = 10000,
    lag = 0
  const loop = visualLoop(
    s,
    {
      async view(action) {
        if (action === 'open') return { loaded: 1 }
        assert.equal(action, 'locate')
        t += lag
        return { index: 0, inliers: 20 }
      },
    },
    () => '/9j/ok',
    noop,
    () => t,
  )
  await loop.tick()
  t += 1000
  lag = 2600
  await loop.tick()
  assert.equal(s.fix, null)
  assert.equal(s.reason, 'checking')
  t += 650
  lag = 30
  await loop.tick()
  assert.equal(s.fix.index, 0)
  assert.equal(s.fixAt, t - lag)
})

test('a delayed pulse or repeated update cannot extend a shutter or leak its direction after expiry', () => {
  const s = { ...home(), nativePose: pose(0), fixAt: 10000 },
    hub = receiver()
  const fix = { ...pose(0), aligned: true, rotation: 0, index: 0 }
  const report = (at, received, extra = {}) =>
    hub.accept(
      {
        session,
        at,
        type: 'point',
        source: 'visual',
        seg: 0,
        x: 0,
        z: 1,
        context: { ...mapContext(s, true, fix), surfaceCount: mapCapacity, ...extra },
      },
      received,
    )
  assert.ok(report(11000, 11010))
  assert.equal(hub.read(11010).context.fixAt, undefined)
  assert.equal(hub.read(11010).context.surfaceCount, mapCapacity)
  assert.ok(report(13000, 13499))
  assert.equal(hub.read(13499).points.length, 1)
  const stale = hub.read(13500)
  assert.equal(stale.live, true)
  assert.equal(stale.context.match, -1)
  assert.equal(stale.context.heading, undefined)
  assert.equal(stale.context.lens, undefined)
  assert.equal(stale.context.reason, 'slow')
  assert.deepEqual(stale.points, [])
  assert.ok(report(13470, 14900))
  assert.equal(hub.read(14900).points.length, 0)
  assert.equal(report(15000, 15000, { fixAt: 16000 }), null)
  for (const count of [-1, 0, 1.5, mapCapacity + 1])
    assert.equal(report(15000, 15000, { surfaceCount: count }), null)
  s.fixAt = 14995
  assert.ok(report(15000, 15000))
  assert.equal(hub.read(15000).points.length, 1)
})

test('a rough room hint needs three local paired signals, resets at a dropout and clears on movement', () => {
  const saved = (zone, field, ms, dbm) =>
    Array.from({ length: 3 }, () => ({ zone, field, ms, dbm }))
  const s = {
    ...home(),
    lookup: true,
    observations: [...saved(1, 30, 9, -40), ...saved(2, 54, 36)],
  }
  const sample = (x, t, ms, field = 30) => {
    acceptPose(s, pose(x), t)
    s.field = { value: field, at: t }
    probeFinish(s, probeStart(s, t), { ms, dbm: -40 })
    s.guess = likelyArea(s, t + 1)
    assert.equal(s.fix, undefined)
    return s.guess
  }
  for (let i = 0; i < 3; i++) assert.equal(sample(0, 5000 + i * 560, 9), i === 2 ? 1 : null)
  acceptPose(s, pose(0.8), 6400)
  assert.equal(s.guess, null)
  assert.equal(sample(0.85, 6600, 9), null)
  assert.equal(sample(0.85, 7160, 9), null)
  assert.equal(sample(0.85, 7720, 9), 1)
  assert.equal(sample(0.85, 8280, null), null)
  for (let i = 0; i < 3; i++) assert.equal(sample(0.85, 8840 + i * 560, 36, 54), i === 2 ? 2 : null)
  assert.equal(likelyArea(s, 11465), null)
  assert.equal(s.observations.length, 6)
  assert.equal(s.path.length, 1)
  assert.ok(!JSON.stringify(mapContext(s, true)).includes('recent'))
})

test('room hints never combine unrelated magnetic and link readings or compare latency against dBm', () => {
  const many = (o) => Array.from({ length: 3 }, (_, i) => ({ ...o, at: 8000 + i * 560 }))
  const home = { names: ['Home', 'Study', 'Hall'], recent: many({ field: 30, ms: 9, dbm: -55 }) }
  const otherZone = many({ zone: 2, field: 53, ms: 36 })
  assert.equal(
    likelyArea(
      {
        ...home,
        observations: [...many({ zone: 1, field: 30 }), ...many({ zone: 1, ms: 9 }), ...otherZone],
      },
      9500,
    ),
    null,
  )
  assert.equal(
    likelyArea(
      { ...home, observations: [...many({ zone: 1, field: 30, ms: 36, dbm: -55 }), ...otherZone] },
      9500,
    ),
    null,
  )
})
