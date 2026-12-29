import test from 'node:test'
import assert from 'node:assert/strict'
import { visualLoop } from '../phone/visual.js'
import { acceptPose } from '../phone/spatial.js'
import { confirm, mapContext } from '../phone/places.js'
import { receiver } from '../src/link.js'
import { alignLandmarks } from '../hub/geometry.mjs'

const views = [{ x: 2, z: 3, zone: 1, yaw: 1, features: 'private', depth: { mm: 'private' } }]
const pose = (x) => ({ normal: true, x, y: 1, z: 0, yaw: 0, tilt: 0 })
const match = (z, rotation = Math.PI / 2) => ({
  index: 0,
  inliers: 18,
  adjusted: { x: 2, z, rotation },
})

test('motion-compensated fixes agree only for consistent positions and rotations', () => {
  const pairs = Array.from({ length: 15 }, (_, i) => {
    const x = i % 5,
      z = Math.floor(i / 5)
    return [
      { x, y: 1, z },
      { x: 2 - z, y: 1, z: 3 + x },
    ]
  })
  const solution = alignLandmarks(pairs, pose(0))
  assert.ok(Math.abs(solution.rotation - Math.PI / 2) < 1e-6)
  const a = confirm(views, null, { ...match(3), adjusted: solution }, pose(0)).candidate
  assert.equal(confirm(views, a, match(3.8), pose(0.8)).fix.z, 3.8)
  assert.equal(confirm(views, a, match(3.8), pose(0)).fix, undefined)
  assert.equal(confirm(views, a, match(3, 1), pose(0)).fix, undefined)
  const b = confirm(views, null, match(3, 3.13), pose(0)).candidate
  assert.ok(Math.abs(confirm(views, b, match(3, -3.13), pose(0)).fix.yaw) > 3.1)
})

test('Track me loads depth first, follows movement in map axes and clears on a miss or interrupted tracking', async () => {
  let t = 10000,
    x = 0,
    blank = false,
    release
  const calls = []
  const s = {
    views,
    path: [{ x: 22, z: 0 }],
    rooms: [],
    names: ['Home', 'Desk'],
    zone: 0,
    lookup: true,
    native: true,
    surfaces: [{ cloud: 'test' }],
    tracker: { state: { samples: 0 } },
  }
  const move = (next) => {
    x = next
    acceptPose(s, pose(x), t)
  }
  const channel = {
    async view(action, payload) {
      calls.push(action === 'tiles' ? Object.keys(payload.tiles[0])[1] : action)
      if (action === 'open') return { loaded: 1 }
      if (action === 'tiles') return {}
      if (blank === 'defer')
        return new Promise((resolve) => {
          release = resolve
        })
      return blank ? { reason: 'low-detail' } : match(3 + x)
    },
  }
  const loop = visualLoop(
    s,
    channel,
    () => ({ pose: pose(x), photo: '/9j/test' }),
    () => {},
    () => t,
  )
  move(0)
  await loop.tick()
  assert.deepEqual(calls, ['open', 'depth', 'cloud', 'locate'])
  assert.equal(s.fix, null)
  t += 910
  move(0.7)
  await loop.tick()
  assert.equal(s.fix.z, 3.7)
  t += 150
  move(1)
  assert.equal(s.fix.z, 4)
  const context = mapContext(s, true, s.fix)
  const msg = {
    type: 'point',
    session: '1'.repeat(32),
    at: t,
    source: 'visual',
    seg: 0,
    x: 2,
    z: 4,
    context,
  }
  const hub = receiver()
  assert.ok(hub.accept(msg, t))
  assert.equal(hub.read(t).points[0].yaw, Math.PI / 2)
  assert.equal(hub.read(t).context.aligned, true)
  blank = true
  t += 950
  move(1)
  await loop.tick()
  move(1.1)
  assert.equal(s.fix, null)
  assert.equal(s.anchor, null)
  blank = false
  for (let i = 0; i < 2; i++) {
    t += 900
    move(1)
    await loop.tick()
  }
  assert.equal(s.fix.z, 4)
  blank = 'defer'
  t += 900
  move(1)
  const pending = loop.tick()
  await Promise.resolve()
  acceptPose(s, { normal: false }, t)
  move(1)
  release(match(4))
  await pending
  assert.equal(s.fix, null)
  blank = false
  t += 900
  move(1)
  await loop.tick()
  assert.equal(s.fix, null)
  t += 900
  move(1)
  await loop.tick()
  assert.equal(s.fix.z, 4)
  t += 3600
  move(1)
  assert.equal(s.fix, null)
  assert.deepEqual(s.path, [{ x: 22, z: 0 }])
})

test('a steady native depth match can request one earlier confirmation using a fresh shutter', async () => {
  for (const mode of [
    'still',
    'walking',
    'turning',
    'duplicate',
    'reordered',
    'weak',
    'ambiguous',
    'camera',
    'legacy',
    'upload',
  ]) {
    const s = {
      views,
      path: [pose(0)],
      rooms: [],
      zone: 0,
      native: true,
      lookup: true,
      ready: true,
      tracker: { state: {} },
      speed: mode === 'walking' ? 1 : 0,
      angularSpeed: mode === 'turning' ? 50 : 0,
    }
    let at = 5000,
      count = 0,
      shutter = 100
    const channel = {
      view(action, payload) {
        if (action === 'open') {
          if (mode === 'upload') at += 2200
          return { loaded: views.length }
        }
        if (action === 'tiles') return {}
        assert.equal(action, 'locate')
        assert.equal(payload.frameTime, undefined)
        count++
        if (mode === 'ambiguous') return { reason: 'ambiguous' }
        const hit = match(3)
        if (mode === 'camera') delete hit.adjusted
        else hit.adjusted.support = mode === 'weak' ? 11 : 24
        return hit
      },
    }
    const loop = visualLoop(
      s,
      channel,
      () => ({
        photo: '/9j/test',
        pose: pose(0),
        frameTime: mode === 'legacy' ? undefined : shutter,
      }),
      () => {},
      () => at,
    )
    await loop.tick()
    assert.equal(count, 1)
    assert.ok(!s.fix)
    at += 360
    await loop.tick()
    assert.equal(count, 1)
    at += 180
    if (mode !== 'duplicate') shutter += mode === 'reordered' ? -0.54 : 0.54
    await loop.tick()
    if (['still', 'upload'].includes(mode)) {
      assert.equal(count, 2)
      assert.ok(s.fix.aligned)
      // Once confirmed, do not keep polling at the faster cadence.
      at += 540
      await loop.tick()
      assert.equal(count, 2)
    } else {
      assert.equal(count, 1)
      assert.ok(!s.fix)
      if (['duplicate', 'reordered'].includes(mode)) {
        assert.equal(s.reason, 'busy')
        at += 900
        shutter = 102
        await loop.tick()
        assert.equal(count, 2)
        assert.equal(s.reason, 'checking')
        assert.ok(!s.fix)
      }
    }
  }
})

test('the saved 3D view follows measured height changes from the shutter, including a delayed reply', () => {
  const depth = (y) => {
    const hit = match(3)
    hit.adjusted.y = y
    return hit
  }
  const start = { ...pose(0), y: 1.2 }
  const next = { ...pose(0), y: 1.43 }
  const a = confirm(views, null, depth(1.5), start).candidate
  // The phone rose 23 cm before confirmation. Keeping the same height
  // would contradict its motion even with a perfect X/Z fit.
  for (const y of [1.5, 2.1, Infinity, NaN])
    assert.equal(confirm(views, a, depth(y), next).fix, undefined)
  const { fix } = confirm(views, a, depth(1.75), next)
  assert.ok(Math.abs(fix.y - 1.74) < 1e-6)
  const s = {
    views, lookup: true, native: true, path: [start],
    tracker: { state: { samples: 0 } },
    anchor: { pose: next, at: 1000, fix },
  }
  for (const height of [1.55, 1.42, 1.18, 1.43]) {
    acceptPose(s, { ...next, y: height }, 1400)
    assert.ok(Math.abs(s.fix.y - (height + 0.31)) < 1e-6)
    assert.equal(s.fix.z, 3)
    assert.equal(mapContext(s, true, s.fix).lens.y, s.fix.y)
    assert.equal(mapContext(s, false).lens.y, height)
  }
  const legacy = confirm(views, a, match(3), next).fix
  assert.equal(legacy.y, undefined)
  assert.equal(mapContext(s, true, legacy).lens.y, next.y)
  acceptPose(s, { normal: false }, 1410)
  assert.equal(s.fix, null)
  assert.equal(mapContext(s, true, fix).lens, undefined)
})
