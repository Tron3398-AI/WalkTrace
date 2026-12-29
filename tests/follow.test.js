import test from 'node:test'
import assert from 'node:assert/strict'
import { cameraMotion, canFollow, steadyCamera } from '../src/follow.js'
import { liveLens, mapContext } from '../phone/places.js'
import { receiver } from '../src/link.js'

const pose = { x: 1, y: 1.45, z: 2, yaw: Math.PI - 0.05, tilt: -0.12 }
test('phone perspective uses measured movement and the shortest rotation, with no extrapolation', () => {
  const target = { ...pose, x: 1.7, y: 1.75, yaw: -Math.PI + 0.05, tilt: 0.12 }
  const sample = cameraMotion(pose, target, 280)
  assert.deepEqual(sample(-30), pose)
  assert.equal(sample(140).x, 1.35)
  assert.equal(sample(140).tilt, 0)
  assert.ok(Math.abs(Math.abs(sample(140).yaw) - Math.PI) < 1e-6)
  assert.equal(sample(1000), target)
  assert.equal(cameraMotion(pose, target, 2500), null)
  assert.equal(cameraMotion(pose, { ...target, x: 5 }, 150), null)
  assert.equal(cameraMotion(pose, { ...target, yaw: 0 }, 150), null)
  assert.equal(canFollow({ ...pose, tilt: NaN }), false)
})
test('only a live scan or an aligned depth return may supply the current phone view', () => {
  const s = {
    native: true,
    nativePose: pose,
    names: ['Home'],
    path: [pose],
    views: [{ ...pose, zone: 0 }],
  }
  const lens = { y: pose.y, tilt: pose.tilt }
  assert.deepEqual(liveLens(s, false), lens)
  assert.equal(liveLens(s, true, { index: 0 }), undefined)
  const fix = { index: 0, aligned: true, rotation: 1, yaw: 0 }
  assert.deepEqual(liveLens(s, true, fix), lens)
  assert.equal(liveLens({ ...s, lost: true }, true, fix), undefined)
  const state = receiver()
  const context = mapContext(s, false)
  const point = {
    type: 'point',
    at: 5000,
    source: 'camera',
    session: 'b'.repeat(32),
    x: 1,
    z: 2,
    seg: 0,
    motion: { yaw: pose.yaw, steps: 0, active: true, scanning: false },
    context,
  }
  for (const bad of [null, { y: Infinity, tilt: 0 }, { y: 1, tilt: 3 }, { y: 2 }])
    assert.equal(state.accept({ ...point, context: { ...context, lens: bad } }, 5000), null)
  assert.ok(state.accept(point, 5000))
  assert.ok(canFollow(state.read(5100).points[0]))
  assert.equal(state.read(8900).live, false)
  const visual = { ...point, at: 9000, source: 'visual', motion: undefined }
  assert.equal(
    state.accept({ ...visual, context: { ...mapContext(s, true, { index: 0 }), lens } }, 9000),
    null,
  )
  assert.ok(state.accept({ ...visual, context: mapContext(s, true, fix) }, 9000))
  assert.ok(canFollow(state.read(9000).points[0]))
  assert.equal(state.read(12500).points.length, 0)
})

test('a stationary display holds through tiny changes, including heading wrap, until motion accumulates', () => {
  const a = { ...pose, yaw: Math.PI - 0.0005 }
  const b = { ...pose, x: a.x + 0.001, yaw: -Math.PI + 0.0005 }
  assert.ok(steadyCamera(a, b))
  assert.equal(steadyCamera(a, { ...b, y: a.y + 0.0019 }), false)
  assert.equal(steadyCamera(a, { ...b, tilt: a.tilt - 0.0013 }), false)
  assert.equal(steadyCamera(a, { ...b, seg: 1 }), false)
  assert.equal(steadyCamera(a, { ...b, x: NaN }), false)
  assert.equal(steadyCamera(null, b), false)
  let shown = a
  for (let i = 1; i <= 20; i++) {
    const next = { ...a, x: a.x + i * 0.0008 }
    if (!steadyCamera(shown, next)) {
      // The new target draws directly at full detail.
      assert.equal(cameraMotion(shown, next, 90), null)
      shown = next
    }
    assert.ok(Math.abs(next.x - shown.x) < 0.002)
  }
  assert.ok(shown.x > a.x + 0.014)
  assert.ok(cameraMotion(shown, { ...shown, tilt: a.tilt + 0.01 }, 90))
  assert.ok(cameraMotion(shown, { ...shown, x: a.x + 0.04 }, 90))
})
