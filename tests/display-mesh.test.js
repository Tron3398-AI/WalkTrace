import test from 'node:test'
import assert from 'node:assert/strict'
import jpeg from 'jpeg-js'
import { depthGrid } from '../phone/grid.js'
import { computeMesh, displayMesh } from '../src/mesh-jobs.js'
import { angledScene } from './angled-scene.js'

function fixture(drop, textured) {
  const { depth } = angledScene({ drop, seed: 439, yaw: 0.21 })
  const { w, h } = depth
  const pixels = Buffer.alloc(w * h * 3)
  for (let i = 0; i < pixels.length; i++) pixels[i] = (13 * i) % 251
  const image = textured
    ? jpeg.encode({ width: w * 4, height: h * 4, data: Buffer.alloc(w * h * 64, 178) }, 90).data
    : null
  return { tile: depthGrid(depth, pixels, image) }
}

test('packed sparse vertices preserve both triangle lists, every color and subpixel camera coordinates', () => {
  for (const drop of [0, 0.08, 0.45]) {
    for (const textured of [false, true]) {
      const job = fixture(drop, textured)
      const raw = computeMesh(job),
        sent = displayMesh(job)
      assert.equal(sent.count, raw.count)
      assert.deepEqual(sent.box, raw.box)
      assert.deepEqual(sent.landmarks, raw.landmarks)
      assert.equal(sent.fullCount, raw.quick ? raw.indices.length : undefined)
      assert.equal(sent.texture, raw.texture)
      if (textured) assert.ok(sent.uv instanceof Uint16Array)
      else assert.equal(sent.uv, undefined)
      const ids = [...raw.indices, ...(raw.quick || [])]
      assert.equal(ids.length, sent.indices.length)
      if (drop) {
        assert.equal(sent.position.length, 3 * new Set(ids).size)
        assert.ok(sent.position.byteLength <= raw.position.byteLength * (1 - drop * 0.85))
      }
      let error = 0
      for (let k = 0; k < ids.length; k++) {
        const a = ids[k],
          b = sent.indices[k]
        for (let j = 0; j < 3; j++) {
          assert.equal(sent.position[3 * b + j], raw.position[3 * a + j])
          assert.equal(sent.color[3 * b + j], raw.color[3 * a + j])
        }
        if (textured)
          for (let j = 0; j < 2; j++)
            error = Math.max(error, 384 * Math.abs(raw.uv[a * 2 + j] - sent.uv[b * 2 + j] / 65535))
      }
      assert.ok(error < 0.003)
      const solid = (t, packed) =>
        computeMesh({
          inputs: [
            {
              position: t.position,
              indices: packed ? t.indices.subarray(0, t.fullCount) : t.indices,
              quick: packed ? (t.fullCount ? t.indices.subarray(t.fullCount) : null) : t.quick,
            },
          ],
        })
      const full = solid(raw, false),
        reduced = solid(sent, true)
      for (const key of ['indices', 'position', 'normal', 'quick'])
        assert.deepEqual(reduced[key], full[key])
    }
  }
})

test('a surface with no valid triangles draws only the measured points with their own colors', () => {
  const { depth } = angledScene({ drop: 0 })
  const bytes = Buffer.alloc(depth.w * depth.h * 2)
  const colors = Buffer.alloc(depth.w * depth.h * 3)
  const ids = [7, 500, 6200]
  ids.forEach((id, i) => {
    bytes.writeUInt16LE(1000 + 750 * i, id * 2)
    colors[3 * id + i] = 255
  })
  depth.mm = bytes.toString('base64')
  const points = displayMesh({ tile: depthGrid(depth, colors) })
  assert.equal(points.mesh, false)
  assert.equal(points.count, 3)
  assert.deepEqual([...points.indices], [0, 1, 2])
  assert.deepEqual([...points.color], [1, 0, 0, 0, 1, 0, 0, 0, 1])
  assert.equal(points.position.length, 9)
  assert.equal(points.uv, undefined)
})
