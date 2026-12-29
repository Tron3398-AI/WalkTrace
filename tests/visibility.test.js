import test from 'node:test'
import assert from 'node:assert/strict'
import { Triangle, Vector3 } from 'three'
import { facingBounds, mayFace, measureSurface } from '../src/framing.js'
import { displayMesh } from '../src/mesh-jobs.js'
import { depthGrid } from '../phone/grid.js'
import { angledScene } from './angled-scene.js'

test('a wall stays visible from the front, at grazing angles and when either detail level can face the eye', () => {
  const surface = {
    position: new Float32Array([60, 0, -10, 61, 0, -10, 60, 1, -10, 61, 1, -9]),
    indices: [0, 1, 2],
  }
  measureSurface(surface)
  const bounds = facingBounds(surface)
  assert.ok(mayFace(bounds, { x: 0, y: 1, z: -8 }))
  assert.ok(mayFace(bounds, { x: 0, y: 1, z: -10.001 }))
  const eye = { x: 56, y: 1, z: -12 }
  assert.equal(mayFace(bounds, eye), false)
  // The second triangle faces left and can be seen around the side.
  surface.indices.push(1, 3, 2)
  measureSurface(surface)
  assert.ok(mayFace(facingBounds(surface), eye))
  for (const indices of [[], [0, 1, 1], [0, 1, 2, 0, 2, 1]]) {
    assert.equal(facingBounds({ ...surface, indices }), null)
    assert.ok(mayFace(null, eye))
  }
})

test('every triangle skipped on an angled scan faces away, at full and moving detail', () => {
  let rejected = 0, quick = 0
  const axes = new Triangle(), normal = new Vector3(), toEye = new Vector3()
  for (const yaw of [-0.61, 0, 0.34]) {
    for (const noise of [0, 0.015, 0.05]) {
      const { depth, pose } = angledScene({ drop: noise * 5, noise, yaw, seed: 484 })
      const { position, indices, fullCount, facing } = displayMesh({
        tile: depthGrid(depth, Buffer.alloc(3 * depth.w * depth.h)),
      })
      assert.ok(mayFace(facing, pose))
      for (let step = 0; step < 32; step++) {
        const angle = 2 * Math.PI * step / 32
        const eye = new Vector3(6 * Math.sin(angle), step % 4 - 0.5, 6 * Math.cos(angle) - 2)
        if (mayFace(facing, eye)) continue
        rejected++
        if (fullCount) quick++
        for (let j = 0; j < indices.length; j += 3) {
          axes.a.fromArray(position, 3 * indices[j])
          axes.b.fromArray(position, 3 * indices[j + 1])
          axes.c.fromArray(position, 3 * indices[j + 2])
          assert.ok(axes.getNormal(normal).dot(toEye.subVectors(eye, axes.a)) < 0)
        }
      }
    }
  }
  assert.ok(rejected > 25 && quick > 10, [rejected, quick].join(', '))
})

test('solid visibility bounds include every welded triangle at both detail levels, once', () => {
  const w = 96, h = 72
  const mm = Buffer.alloc(w * h * 2)
  for (let i = 0; i < w * h; i++) mm.writeUInt16LE(i % w < 44 ? 1700 : 2500, i * 2)
  const sources = [0, 0, 0.004, 0.3, 2, 6].map((x) => {
    const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1.4, 0, 1]
    const tile = depthGrid({ w, h, mm: mm.toString('base64'), k: [80, 80, 48, 36], m }, Buffer.alloc(w * h * 3))
    const { position, indices, fullCount } = displayMesh({ tile })
    return { position, indices: indices.subarray(0, fullCount), quick: indices.subarray(fullCount) }
  })
  for (const moving of [false, true]) {
    const inputs = sources.map((s, i) => moving && i !== 3 ? s : { ...s, quick: null })
    const { indices, position, sections, fullCount, box } = displayMesh({ inputs })
    assert.equal(!!fullCount, moving)
    assert.ok(sections.length >= 3 && sections.length < sources.length)
    function checkRange(start, end, bounds) {
      assert.equal(start % 3, 0)
      assert.equal(end % 3, 0)
      for (let i = start; i < end; i++) {
        for (let j = 0; j < 3; j++) {
          const v = position[indices[i] * 3 + j]
          assert.ok(bounds[j] <= v && v <= bounds[j + 3])
          assert.ok(box[j] <= v && v <= box[j + 3])
        }
      }
    }
    let at = 0, motionAt = 0
    for (const s of sections) {
      assert.equal(s.start, at)
      assert.ok(s.end > at)
      checkRange(at, s.end, s.box)
      at = s.end
      if (moving) {
        assert.equal(s.motionStart, motionAt)
        assert.ok(s.motionEnd >= motionAt)
        checkRange(fullCount + motionAt, fullCount + s.motionEnd, s.box)
        motionAt = s.motionEnd
      }
    }
    assert.equal(at, fullCount || indices.length)
    assert.equal(at + motionAt, indices.length)
  }
})
