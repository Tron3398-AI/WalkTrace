import assert from 'node:assert/strict'
import test from 'node:test'
import { depthCoverage, improvesDepth, sweepSpeed } from '../phone/capture.js'
import { visualLoop } from '../phone/visual.js'
import { confirm } from '../phone/places.js'

function depth(valid) {
  const w = 12,
    h = 9,
    mm = Buffer.alloc(2 * w * h)
  for (let x = 0; x < w; x++)
    for (let y = 0; y < h; y++) if (valid(x, y)) mm.writeUInt16LE(2000, 2 * (w * y + x))
  return { w, h, mm: mm.toString('base64') }
}
const sparse = depth((x) => x < 4),
  dense = depth(() => true),
  other = depth((x) => x >= 4)

test('a larger but disjoint depth patch cannot erase good measurements', () => {
  const quality = depthCoverage(sparse)
  assert.equal(quality.count, 36)
  assert.equal(improvesDepth(quality, depthCoverage(dense)), true)
  assert.equal(improvesDepth(quality, depthCoverage(other)), false)
  assert.equal(improvesDepth(quality, depthCoverage(sparse)), false)
  assert.equal(improvesDepth(quality, null), false)
})

test('camera speed includes vertical sweeps and handles wraparound', () => {
  const p = { yaw: Math.PI - 0.01, tilt: 0 }
  assert.ok(sweepSpeed(p, { ...p, tilt: 0.5 }, 200) > 140)
  assert.ok(sweepSpeed(p, { ...p, yaw: -p.yaw }, 200) < 6)
  assert.equal(sweepSpeed(p, p, 0), 0)
})

function camera() {
  let at = 10000
  const pose = { x: 1, y: 1.3, z: 0, yaw: 0, tilt: 0 }
  const s = {
    tracker: { state: { yaw: 0, at } },
    path: [pose],
    nativePose: pose,
    views: [],
    surfaces: [],
    native: true,
    ready: true,
    zone: 1,
  }
  const calls = []
  let captured = 0,
    next
  const loop = visualLoop(
    s,
    {
      async view(action, data) {
        assert.equal(action, 'learn')
        calls.push(data.index)
        return {
          cloud: 'tile' + captured,
          count: depthCoverage(data.depth).count,
          features: 'ref' + captured,
        }
      },
    },
    () => {
      captured++
      return { photo: '/9j/test', depth: next, pose: { ...pose } }
    },
    () => {},
    () => at,
  )
  return {
    s,
    calls,
    pose,
    tick: async (frame) => {
      next = frame
      at += 600
      s.tracker.state.at = at
      await loop.tick()
      return captured
    },
  }
}
test('a stationary rescan improves one slot and its synchronized reference', async () => {
  const { s, calls, tick, pose } = camera()
  await tick(sparse)
  assert.ok(s.weakUntil > 0)
  await tick(other)
  assert.equal(s.surfaces[0].cloud, 'tile1')
  assert.equal(s.views[0].depth, sparse)
  pose.x += 0.03
  await tick(dense)
  assert.deepEqual(calls, [0, 0])
  assert.equal(s.surfaces.length, 1)
  assert.equal(s.surfaces[0].cloud, 'tile3')
  assert.equal(s.views.length, 1)
  assert.equal(s.views[0].depth, dense)
  assert.equal(s.views[0].features, 'ref3')
  assert.equal(s.views[0].x, pose.x)
  assert.equal(s.weakUntil, 0)
  assert.equal(await tick(dense), 3)
})
test('a weak view has two bounded retries, and movement or lost tracking cancels replacement', async () => {
  for (const reason of ['limit', 'motion', 'interrupt']) {
    const { s, pose, tick, calls } = camera()
    await tick(sparse)
    if (reason === 'limit') {
      await tick(sparse)
      await tick(other)
    }
    if (reason === 'motion') pose.x += 0.4
    if (reason === 'interrupt') s.trackingEpoch = 1
    assert.equal(await tick(dense), reason === 'limit' ? 3 : 1)
    assert.deepEqual(calls, [0])
    assert.equal(s.surfaces[0].cloud, 'tile1')
  }
})
test('one depth and one image result cannot snap a returning user to a saved spot', () => {
  const refs = [{ x: 0, z: 0, zone: 1 }]
  const a = { index: 0, inliers: 15 }
  const b = { ...a, adjusted: { x: 1.2, z: 0 } }
  for (const [first, second] of [
    [a, b],
    [b, a],
  ]) {
    const r = confirm(refs, confirm(refs, null, first).candidate, second)
    assert.equal(r.reason, 'checking')
    assert.equal(r.fix, undefined)
    assert.equal(confirm(refs, r.candidate, second).fix.x, second.adjusted?.x ?? 0)
  }
})

test('a real hub session replaces a weak tile in the phone and in its incremental preview', async () => {
  const { visualSession } = await import('../hub/vision.mjs')
  const { depthScene } = await import('./depth-scene.js')
  const hub = visualSession()
  let now = 10000,
    serial = 0
  const pose = { x: 1, y: 1.3, z: 0, yaw: 0, tilt: 0, roll: Math.PI / 2 }
  const data = depthScene(41, pose, { width: 640 })
  const mm = Buffer.from(data.depth.mm, 'base64')
  for (let i = 0; i < mm.length; i += 2) if (i % 6 !== 0) mm.writeUInt16LE(0, i)
  const weak = { ...data, depth: { ...data.depth, mm: mm.toString('base64') } }
  const s = {
    tracker: { state: { yaw: 0, at: now } },
    path: [pose],
    nativePose: pose,
    views: [],
    surfaces: [],
    native: true,
    ready: true,
    zone: 1,
  }
  const id = '1'.repeat(32)
  const channel = {
    view: (action, msg) =>
      hub.accept(
        { ...msg, action, session: id, at: now, nonce: String(++serial).padStart(32, '0') },
        now,
      ),
  }
  let frame = weak
  const loop = visualLoop(
    s,
    channel,
    () => frame,
    () => {},
    () => now,
  )
  await loop.tick()
  const before = hub.geometry(id, now)
  const first = s.surfaces[0]
  assert.equal(first.cloud, before.tiles[0])
  assert.ok(s.views[0].features)
  now += 610
  frame = data
  await loop.tick()
  assert.ok(s.surfaces[0].count > 2 * first.count)
  assert.equal(s.views[0].depth.mm, data.depth.mm)
  const delta = hub.geometry(id, now, before.version)
  assert.equal(delta.changes.length, 1)
  assert.equal(delta.changes[0].index, 0)
  assert.ok(delta.changes[0].cloud === s.surfaces[0].cloud)
  assert.equal(hub.summary(id).surfaces, 1)
})

test('walking across a doorway during encoding or transfer preserves the shutter room in both directions', async () => {
  const room = (x) => [
    { x, z: -2 },
    { x: x + 3, z: -2 },
    { x: x + 3, z: 2 },
    { x, z: 2 },
  ]
  const point = (zone) => ({ x: zone === 1 ? -0.22 : 0.22, y: 1.35, z: 0, yaw: 0, tilt: 0 })
  for (const start of [1, 2]) {
    const end = 3 - start
    for (const crossing of ['before shutter', 'encoding', 'transfer', 'lost']) {
      let at = 5000
      const s = {
        native: true,
        ready: true,
        zone: start,
        path: [point(start)],
        nativePose: point(start),
        rooms: [room(-3), room(0)],
        zones: [1, 2],
        views: [],
        surfaces: [],
        tracker: { state: { yaw: 0, at } },
      }
      function move() {
        s.nativePose = point(end)
        s.zone = end
      }
      let sent = 0
      const loop = visualLoop(
        s,
        {
          async view(action, data) {
            sent++
            if (crossing === 'transfer') move()
            if (crossing === 'lost') s.trackingEpoch = 1
            return { cloud: 'surface', features: 'features', count: 5000 }
          },
        },
        async () => {
          if (crossing === 'before shutter') move()
          const pose = { ...s.nativePose }
          if (crossing === 'encoding') move()
          return { pose, photo: '/9j/test', depth: dense }
        },
        () => {},
        () => at,
      )
      await loop.tick()
      if (crossing === 'lost') {
        assert.equal(s.views.length + s.surfaces.length, 0)
        continue
      }
      const shutter = crossing === 'before shutter' ? end : start
      assert.equal(s.zone, end)
      for (const list of [s.views, s.surfaces]) {
        assert.equal(list[0]?.zone, shutter)
        assert.equal(list[0]?.x, point(shutter).x)
      }
      at += 600
      await loop.tick()
      assert.equal(sent, shutter === end ? 1 : 2)
      for (const list of [s.views, s.surfaces]) assert.equal(list.at(-1).zone, end)
    }
  }
})

test('the actual camera pose avoids a duplicate tile and can reveal a lower surface', async () => {
  const { s, pose, tick, calls } = camera()
  await tick(dense)
  // The last pose update says the phone is facing a new angle. The
  // shutter itself already turned back to the original view.
  s.nativePose = { ...pose, yaw: 1.2 }
  await tick(dense)
  assert.deepEqual(calls, [0])
  assert.equal(s.views.length, 1)
  pose.y -= 0.8
  s.nativePose = pose
  await tick(dense)
  assert.deepEqual(calls, [0, 1])
  assert.equal(s.surfaces.length, 2)
  assert.equal(s.views.length, 1)
})

test('a native photo can recover depth only from a comparable shutter in the same tracked room', async () => {
  for (const mode of ['recover', 'empty', 'sparse', 'distance', 'height', 'angle', 'epoch', 'zone', 'poor']) {
    let at = 10000, calls = 0, captures = 0
    const start = { x: 0, y: 1.3, z: 0, yaw: 0, tilt: 0 }
    const s = {
      tracker: { state: { at } }, path: [start], nativePose: start,
      views: [], surfaces: [], native: true, ready: true, zone: 1,
    }
    let next = mode === 'empty' ? depth(() => false) : undefined
    const loop = visualLoop(s, {
      view: async () => {
        calls++
        return calls === 1
          ? { features: 'a'.repeat(100), cloud: '', count: 0 }
          : { features: 'b'.repeat(mode === 'poor' ? 79 : 80), cloud: 'tile', count: depthCoverage(next).count }
      },
    }, () => {
      captures++
      return { pose: { ...s.nativePose }, frameTime: at / 1000, photo: '/9j/sample', depth: next }
    }, () => {}, () => at)
    async function snap() {
      at += 600
      s.tracker.state.at = at
      await loop.tick()
    }
    await snap()
    const ref = s.views[0]
    assert.equal(ref.features.length, 100)
    s.depthReady = false
    await snap()
    assert.equal(captures, 1)
    s.depthReady = true
    await snap()
    assert.equal(calls, 1)
    next = mode === 'sparse' ? sparse : dense
    s.nativePose = { ...start, x: mode === 'distance' ? 0.25 : 0.04 }
    if (mode === 'angle') s.nativePose.tilt = 0.2
    if (mode === 'height') s.nativePose.y += 0.28
    if (mode === 'epoch') s.trackingEpoch = 1
    if (mode === 'zone') s.zone = 2
    await snap()
    assert.equal(s.surfaces.length, 1)
    if (mode === 'sparse') {
      assert.equal(ref.features.length, 100)
      next = dense
      await snap()
    }
    const accepted = ['recover', 'empty', 'sparse'].includes(mode)
    assert.equal(ref.x, accepted ? 0.04 : 0, mode)
    assert.equal(ref.features, accepted ? 'b'.repeat(80) : 'a'.repeat(100), mode)
    assert.equal(ref.depth, accepted ? dense : undefined, mode)
    assert.equal(s.views.length, mode === 'zone' ? 2 : 1)
    assert.equal(ref.zone, 1)
    loop.stop()
  }
})

test('a photo without depth cannot occupy a LiDAR slot with triangulated camera points', async () => {
  const { reconstructPixels } = await import('../hub/geometry.mjs')
  const pose = { x: 0, y: 1.3, z: 0, yaw: 0, tilt: 0 }
  const history = [{ ...pose, x: 1, descriptor: 'old' }]
  let matches = 0
  const match = () => { matches++; return [] }
  const image = { width: 320, height: 240, data: Buffer.alloc(320 * 240 * 4) }
  assert.equal(reconstructPixels(image, null, pose, history, 'new', match, 2), '')
  assert.equal(matches, 0)
  assert.equal(history.length, 1)
  reconstructPixels(image, null, pose, history, 'new', match, 0)
  assert.equal(matches, 1)
  assert.equal(history.length, 2)
})
