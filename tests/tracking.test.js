import test from 'node:test'
import assert from 'node:assert/strict'
import { tracker, sweep, vertical } from '../phone/tracking.js'
import { area } from '../phone/survey.js'
import { receiver } from '../src/link.js'

function sample(up, heading = 0, tilt = 0.48) {
  const dy = Math.cos(tilt),
    dz = Math.sin(tilt)
  return {
    rotation: { alpha: -heading, beta: Math.PI / 2 - tilt, gamma: 0 },
    acceleration: { x: 0, y: dy * up, z: dz * up },
    accelerationIncludingGravity: { x: 0, y: dy * (up - 9.81), z: dz * (up - 9.81) },
  }
}
test('live steps appear before a delayed pedometer batch, without double counting', () => {
  const t = tracker(0.7)
  for (let i = 0; i < 100; i++) {
    t.motion(sample(1.5 * Math.sin((-i * 2 * Math.PI) / 16), i < 48 ? 0 : Math.PI / 2), 10000 + i * 35)
  }
  const count = t.state.path.length - 1
  assert.equal(count, 6)
  assert.ok(t.state.path.at(-1).x > 1.9)
  assert.ok(t.state.path.at(-1).z < -1.9)
  t.pedometer(count, 14000)
  assert.equal(t.state.path.length - 1, count)
  t.pedometer(count + 2, 15000)
  assert.equal(t.state.path.length - 1, count + 2)
})
test('a quiet turn updates the arrow, no phantom steps', () => {
  const t = tracker()
  for (let i = 0; i < 200; i++) t.motion(sample(0.18 * Math.sin(i), i * 0.01, i * 0.003), i * 35)
  assert.equal(t.state.path.length, 1)
  assert.ok(t.state.yaw > 1.9)
  assert.ok(Math.abs(vertical(sample(2, 1, 0.6)) - 2) < 1e-6)
})
test('initial batched steps wait for a heading and are not lost', () => {
  const t = tracker()
  t.pedometer(3, 300)
  t.motion(sample(0), 400)
  assert.equal(t.state.path.length, 4)
})
test('a complete hands-free sweep makes a room, a partial sweep stays open', () => {
  const s = sweep(1.35),
    t = tracker()
  for (let i = 0; i < 360; i++) {
    const a = (i * Math.PI) / 180
    const range = 2 / Math.max(Math.abs(Math.sin(a)), Math.abs(Math.cos(a)))
    t.motion(sample(0, a, Math.atan(1.35 / range)), i * 35)
    s.read(t.state.path.at(-1), t.state.aim)
    if (i === 180) assert.equal(s.result().ready, false)
  }
  const result = s.result()
  assert.equal(result.ready, true)
  assert.equal(result.percent, 100)
  assert.ok(area(result.room) > 13 && area(result.room) < 17)
  assert.equal(t.state.path.length, 1)
})
test('hub shows real step total and motion status even during a room scan', () => {
  const r = receiver(),
    at = Date.now()
  const point = { type: 'point', source: 'steps', session: 'a'.repeat(32), at, x: 0, z: 0, seg: 0 }
  const motion = { steps: 7, active: true, yaw: 1, scanning: true }
  assert.equal(r.accept({ ...point, motion: { ...motion, steps: -1 } }, at), null)
  assert.ok(r.accept({ ...point, motion }, at))
  assert.equal(r.read(at).points[0].steps, 7)
  assert.equal(r.read(at).points[0].scanning, true)
})
