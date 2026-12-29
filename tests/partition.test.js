import test from 'node:test'
import assert from 'node:assert/strict'
import { blockedTransfer } from '../phone/passages.js'
import { confirm, mapContext } from '../phone/places.js'
import { acceptPose } from '../phone/spatial.js'
import { visualLoop } from '../phone/visual.js'

const p = (x, z = 0) => ({ x, z })
const pose = (x, z) => ({ ...p(x, z), yaw: 0, tilt: 0, y: 1.35, normal: true })
const room = (a, b) => [p(a, -3), p(b, -3), p(b, 3), p(a, 3)]
const home = (gap = 0.1) => ({
  rooms: [room(-4, -gap / 2), room(gap / 2, 4)],
  zones: [1, 2],
  names: ['Home', 'Kitchen', 'Office'],
  path: [p(-1), p(1)],
  views: [
    { ...pose(-0.5, 1.2), zone: 1 },
    { ...pose(0.5, 1.2), zone: 2 },
  ],
  native: true,
  lookup: true,
  zone: 0,
  tracker: { state: { samples: 0 } },
  trackingEpoch: 0,
})
const fit = (index, x, z) => ({
  index,
  inliers: 24,
  adjusted: { x, z, support: 22, rotation: 0 },
})

test('the same saved view cannot confirm a position across a closed partition', () => {
  const map = home()
  const twice = (z) => {
    const match = fit(0, 0.5, z)
    const first = confirm(map.views, null, match, pose(0, 0), map)
    return confirm(map.views, first.candidate, match, pose(0, 0), map)
  }
  assert.deepEqual(twice(1.2), { reason: 'boundary' })
  map.views[0].z = 0
  assert.equal(twice(0).fix.zone, 2)
  map.path = [p(-1), { ...p(1), seg: 1 }]
  assert.equal(twice(0).fix, undefined)
})

test('thin shared walls block both directions without constraining unmapped spaces', () => {
  for (const gap of [-0.16, 0, 0.15, 0.35]) {
    const map = home(gap)
    for (const sign of [1, -1]) {
      const a = p(-0.7 * sign, 1.1),
        b = p(0.7 * sign, 1.7)
      assert.equal(blockedTransfer(map, a, b), true)
      assert.equal(blockedTransfer(map, p(-0.6 * sign, -0.3), p(0.6 * sign, 0.3)), false)
      assert.equal(blockedTransfer(map, a, p(-0.4 * sign, 2)), false)
      assert.equal(blockedTransfer(map, a, p(0.5, 3.1)), false)
      assert.equal(blockedTransfer(home(1), a, b), false)
    }
  }
  // Even a long oblique segment can cross closely spaced outlines.
  assert.equal(blockedTransfer(home(0.35), p(-0.3, 0.9), p(0.3, 2.1)), true)
  assert.equal(blockedTransfer(home(-0.2), p(-0.5, 1), p(0, 1)), false)
})

test('a turn just inside a recorded door stays live while crossing a wall clears the dot', () => {
  for (const offset of [0, 1.6]) {
    const s = home()
    s.anchor = {
      pose: pose(-0.5, 1 + offset),
      at: 1000,
      fix: { ...p(-0.5, 1 + offset), zone: 1, index: 0, aligned: true, rotation: 0 },
    }
    let now = 1000
    for (const [x, z] of [
      [-0.3, 0.4],
      [-0.12, 0],
      [0, 0],
      [0.14, 0],
      [0.24, 0.5],
      [0.4, 0.95],
    ]) {
      acceptPose(s, pose(x, z + offset), (now += 100))
    }
    if (!offset) {
      assert.equal(s.fix.zone, 2)
      assert.equal(s.trackingEpoch, 0)
    } else {
      assert.equal(s.fix, null)
      assert.equal(s.reason, 'boundary')
      assert.equal(s.trackingEpoch, 1)
    }
  }
})

test('late matches cannot revive a rejected crossing and the new room needs two fresh views', async () => {
  const s = home()
  let now = 1000,
    release,
    index = 0,
    defer = false
  const channel = {
    async view(action) {
      if (action === 'open') return { loaded: s.views.length }
      if (action === 'tiles') return {}
      const hit = fit(index, index ? 0.5 : -0.5, 1.2)
      if (defer)
        return new Promise((resolve) => {
          release = () => resolve(hit)
        })
      return hit
    },
  }
  const loop = visualLoop(
    s,
    channel,
    () => ({ photo: '/9j/test', pose: s.nativePose }),
    () => {},
    () => now,
  )
  const move = (x) => acceptPose(s, pose(x, 1.2), (now += 900))
  move(-0.5)
  await loop.tick()
  move(-0.5)
  await loop.tick()
  assert.equal(s.fix.zone, 1)
  defer = true
  move(-0.5)
  const pending = loop.tick()
  await Promise.resolve()
  move(0.5)
  assert.equal(s.fix, null)
  assert.equal(s.reason, 'boundary')
  release()
  await pending
  assert.equal(s.fix, null)
  assert.equal(mapContext(s, true, s.fix, s.reason).match, -1)
  defer = false
  index = 1
  move(0.5)
  await loop.tick()
  assert.equal(s.fix, null)
  assert.equal(s.reason, 'checking')
  move(0.5)
  await loop.tick()
  assert.equal(s.fix.zone, 2)
})

test('door and wall decisions survive map rotation, winding and a shifted origin', () => {
  for (let i = 0; i < 72; i++) {
    const gap = [-0.2, 0, 0.08, 0.24][i % 4]
    const angle = (i * Math.PI) / 36
    const c = Math.cos(angle),
      s = Math.sin(angle)
    const turn = ({ x, z }) => ({ x: 8 + c * x - s * z, z: -5 + s * x + c * z })
    const map = home(gap)
    map.rooms = map.rooms.map((r, j) => (i % 3 === j ? r.reverse() : r).map(turn))
    map.path = map.path.map(turn)
    for (const direction of [1, -1]) {
      const across = (z) =>
        blockedTransfer(
          map,
          turn(p(-0.6 * direction, z - 0.25)),
          turn(p(0.6 * direction, z + 0.25)),
        )
      assert.equal(across(0), false)
      assert.equal(across(1.3), true)
      assert.equal(across(-1.5), true)
    }
  }
})

test('a tracking jump just over two meters interrupts both capture and doorway inference', () => {
  const a = (20 * Math.PI) / 180
  const turn = (x, z = 0) =>
    p(8 + x * Math.cos(a) - z * Math.sin(a), -5 + x * Math.sin(a) + z * Math.cos(a))
  for (const extra of [0, 0.000001]) {
    const s = home()
    s.rooms = s.rooms.map((poly) => poly.map(({ x, z }) => turn(x, z)))
    s.path = [turn(-1), turn(1 + extra)]
    acceptPose(s, { ...pose(0, 0), ...s.path[0] }, 1000)
    acceptPose(s, { ...pose(0, 0), ...s.path[1] }, 1400)
    assert.equal(s.trackingEpoch, extra ? 1 : 0)
    assert.equal(blockedTransfer(s, turn(-0.6), turn(0.6)), !!extra)
  }
})
