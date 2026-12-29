import test from 'node:test'
import assert from 'node:assert/strict'
import { depthGrid } from '../phone/grid.js'
import { computeMesh } from '../src/mesh-jobs.js'
import { motionIndices } from '../src/motion.js'
import { cameraMotion } from '../src/follow.js'

import { footprint } from './footprint.js'

function patch(w, h, mmAt) {
  const mm = Buffer.alloc(2 * w * h)
  for (let i = 0; i < w * h; i++) mm.writeUInt16LE(Math.round(mmAt(i % w, Math.floor(i / w))), i * 2)
  return computeMesh({
    tile: depthGrid(
      {
        w,
        h,
        mm: mm.toString('base64'),
        k: [80, 80, w / 2, h / 2],
        m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.45, 0, 1],
      },
      Buffer.alloc(w * h * 3),
    ),
  })
}

test('motion detail preserves the complete measured boundary around holes, creases and odd-sized frames', () => {
  for (const [w, h] of [
    [32, 24],
    [35, 29],
    [65, 48],
    [96, 72],
  ]) {
    const samples = [
      (x, y) => 1800 + 7 * Math.cos(x / 8),
      (x, y) => (x + y < Math.floor(w * 0.7) ? 1400 : 2850),
      (x, y) => (Math.hypot(x - w / 2, y - h / 2) < 3 ? 0 : 1700 + Math.max(0, x - 12) ** 1.4),
      (x, y) =>
        x === 11 && y > 7 ? 0 : 1750 + (y > 10 && x > 12 ? 12 * Math.cos(x / 2) * Math.sin(y / 2) : 0),
    ]
    for (const depth of samples) {
      const { indices, quick } = patch(w, h, depth)
      assert.ok(quick && quick.length < indices.length)
      const full = footprint(indices, w),
        small = footprint(quick, w)
      assert.equal(small.area, full.area)
      assert.equal(small.boundary.size, full.boundary.size)
      assert.deepEqual(small.boundary, full.boundary)
    }
  }
})
test('planar regions shed most faces and preserve a localized raised feature', () => {
  const w = 96,
    h = 72
  const { position, indices, quick } = patch(w, h, () => 2000)
  assert.ok(quick.length < indices.length / 6)
  const raised = 15 * w + 15
  assert.ok(!quick.includes(raised))
  position[3 * raised + 2] += 0.025
  const bent = motionIndices({ width: w, height: h, indices, position })
  assert.ok(bent.includes(raised))
  assert.deepEqual(footprint(bent, w), footprint(indices, w))
})
test('live camera smoothing stops at a tracking break even during an unfinished transition', () => {
  const a = { x: 1, y: 1.4, z: 1, tilt: 0, yaw: 1, seg: 3 }
  const b = { ...a, x: 1.4 }
  const partial = cameraMotion(a, b, 250)(120)
  assert.equal(partial.seg, 3)
  assert.ok(cameraMotion(partial, b, 120))
  assert.equal(cameraMotion(partial, { ...b, seg: 4 }, 120), null)
  assert.equal(cameraMotion({ ...a, seg: undefined }, { ...b, seg: 1 }, 120), null)
})

test('mixed diagonals and randomly missing faces retain their exact boundary and projected area', () => {
  let seed = 42
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
  let checked = 0
  for (let trial = 0; trial < 200; trial++) {
    const w = 16 + Math.floor(random() * 64),
      h = 17 + Math.floor(random() * 65)
    const p = new Float32Array(w * h * 3),
      faces = []
    const drop = random() * 0.15,
      noise = random() * 0.018
    for (let i = 0; i < w * h; i++) {
      const x = i % w,
        y = Math.floor(i / w)
      p.set([x * 0.025, y * 0.025, 1 + Math.sin(x / 6 + y / 4) * 0.012 + noise * random()], 3 * i)
      if (x === 0 || y === 0) continue
      const a = i - w - 1,
        b = a + 1,
        c = a + w,
        d = i
      for (const triangle of random() < 0.5
        ? [
            [a, c, b],
            [b, c, d],
          ]
        : [
            [a, c, d],
            [a, d, b],
          ])
        if (random() > drop) faces.push(...triangle)
    }
    const quick = motionIndices({ width: w, height: h, indices: faces, position: p })
    if (quick) {
      assert.deepEqual(footprint(faces, w), footprint(quick, w))
      checked++
    }
  }
  assert.ok(checked > 180)
})
