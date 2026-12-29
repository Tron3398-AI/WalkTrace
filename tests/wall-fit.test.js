import test from 'node:test'
import assert from 'node:assert/strict'
import { roomSweep } from '../phone/rooms.js'
import { rectangularWalls } from '../phone/wall-fit.js'
import { wallScene } from './wall-scene.js'
import { area } from '../phone/survey.js'
import { contains } from '../phone/polygon.js'

test('an off-center sweep of a rotated room resists nearby furniture and a distant doorway', () => {
  for (const seed of [983, 20364, 39745, 59126]) {
    const scene = wallScene(seed, { blocked: true, opening: true })
    const sweep = roomSweep(scene.center)
    let closed
    for (const [i, frame] of scene.frames.entries()) {
      const { polygon } = sweep.add(frame)
      if (i < 60) assert.equal(polygon, null)
      if (!polygon) continue
      closed = polygon
      break
    }
    assert.equal(closed?.length, 4)
    assert.ok(Math.abs(area(closed) / scene.area - 1) < 0.02)
    for (const [x, z] of scene.corners) assert.ok(closed.some((p) => Math.hypot(p.x - x, p.z - z) < 0.1))
  }
})
test('irregular rooms keep their measured boundary and missing walls do not produce rectangles', () => {
  const center = { x: 0, z: 0 }
  for (const shape of ['bay', 'L', 'round', 'slanted', 'missing']) {
    const samples = []
    for (let i = 0; i < 36; i++) {
      const x = Math.cos((i * Math.PI) / 18),
        z = Math.sin((i * Math.PI) / 18)
      let d = Math.min(2.5 / Math.abs(x), 2 / Math.abs(z))
      if (shape === 'L' && x > 0 && z > 0) d = Math.min(d, Math.max(0.55 / x, 0.56 / z))
      if (shape === 'round') d = 2
      if (shape === 'bay' && x > 0 && Math.abs(z * d) < 1.35) d = 3.8 / x
      if (shape === 'slanted' && x > 0)
        d = Math.min(2 / Math.abs(z), 2.5 / (x + 0.25 * z) > 0 ? 2.5 / (x + 0.25 * z) : Infinity)
      if (shape === 'missing' && x * d > 2.45) continue
      samples.push({ x: x * d, z: z * d })
    }
    assert.equal(rectangularWalls(samples, center), null, shape)
    const sweep = roomSweep(center)
    const frame = samples.flatMap(({ x, z }) => [
      [x, z],
      [x, z],
    ])
    assert.equal(sweep.add(frame).polygon, null)
    const { polygon } = sweep.add(frame)
    if (shape === 'missing') assert.equal(polygon, null)
    else {
      assert.ok(polygon && contains(polygon, center))
      if (shape === 'L') assert.ok(!contains(polygon, { x: 1.7, z: 1.6 }))
      if (shape === 'bay') assert.ok(contains(polygon, { x: 3.2, z: 0 }))
    }
  }
})
