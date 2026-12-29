import assert from 'node:assert/strict'
import test from 'node:test'
import { computeMesh } from '../src/mesh-jobs.js'
import { depthGrid } from '../phone/grid.js'
import { angledScene } from './angled-scene.js'

function grid(mmAt) {
  const w = 32,
    h = 24
  const raw = Buffer.alloc(2 * w * h)
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) raw.writeUInt16LE(Math.round(mmAt(i, j)), 2 * (i + j * w))
  const frame = {
    w,
    h,
    k: [80, 80, w / 2, h / 2],
    mm: raw.toString('base64'),
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.45, 0, 1],
  }
  return computeMesh({ tile: depthGrid(frame, Buffer.alloc(3 * w * h)) })
}

test('nearby layers stay separate in color and motion even far from the lens', () => {
  for (const [base, step] of [
    [380, 35],
    [3000, 60],
    [3000, 110],
    [3850, 140],
  ]) {
    for (const side of [(x) => x >= 16, (x, y) => y >= 12, (x, y) => x + y >= 28]) {
      const { position, indices, quick } = grid((x, y) => base + step * side(x, y))
      assert.ok(indices.length >= 3850)
      for (let i = 0; i < position.length / 3; i++) {
        const expected = base + step * side(i % 32, Math.floor(i / 32))
        assert.ok(Math.abs(-1000 * position[i * 3 + 2] - expected) < 0.01)
      }
      for (const faces of [indices, quick]) {
        assert.ok(faces?.length)
        const layer = (i) => side(i % 32, Math.floor(i / 32))
        for (let i = 0; i < faces.length; i += 3) {
          assert.equal(layer(faces[i]), layer(faces[i + 1]))
          assert.equal(layer(faces[i]), layer(faces[i + 2]))
        }
      }
    }
  }
})

test('a steep continuous wall stays closed, including image borders', () => {
  for (const slope of [0.0047, -0.0047]) {
    const mm = (i, j) => 1000 / (1 / 3.55 + slope * (i - 15.5) + slope * (j - 11.5) * 0.15)
    const { position, indices } = grid(mm)
    assert.equal(indices.length, 31 * 23 * 6)
    for (let i = 0; i < 32 * 24; i++)
      assert.ok(Math.abs(-1000 * position[3 * i + 2] - mm(i % 32, Math.floor(i / 32))) < 0.6)
  }
})

test('measured points project back onto their own texture coordinates around sparse gaps', () => {
  const { depth } = angledScene({ drop: 0.35, x: -0.18, yaw: 0.14 })
  const { w, h, k, m } = depth
  const { position, indices, uv } = computeMesh({ tile: depthGrid(depth, Buffer.alloc(3 * w * h)) })
  const mm = Buffer.from(depth.mm, 'base64')
  const used = new Set(indices)
  for (let i = 0; i < w * h; i++) {
    if (!mm.readUInt16LE(i * 2)) {
      assert.ok(!used.has(i))
      continue
    }
    const x = position[3 * i] - m[12],
      y = position[3 * i + 1] - m[13],
      z = position[3 * i + 2] - m[14]
    const d = -(x * m[8] + z * m[10])
    assert.ok(Math.abs(k[2] + (k[0] * (x * m[0] + z * m[2])) / d - w * uv[2 * i]) < 0.0001)
    assert.ok(Math.abs(k[3] - (k[1] * y) / d - h * (1 - uv[2 * i + 1])) < 0.0001)
  }
})

test('sparse range fitting leaves a shallow depth step and every missing sample intact', () => {
  for (const [base, step] of [
    [380, 35],
    [3000, 60],
  ]) {
    const mm = (x, y) => ((x * 7 + y * 11) % 13 < 4 ? 0 : base + step * (x + y >= 28))
    const { position, indices } = grid(mm)
    assert.ok(indices.length > 1000)
    for (let i = 0; i < position.length / 3; i++) {
      const expected = mm(i % 32, Math.floor(i / 32))
      assert.ok(Math.abs(-1000 * position[3 * i + 2] - expected) < 0.01)
    }
    for (let k = 0; k < indices.length; k += 3) {
      const range = (i) => mm(i % 32, Math.floor(i / 32))
      const d = range(indices[k])
      assert.ok(d > 0)
      assert.equal(range(indices[k + 1]), d)
      assert.equal(range(indices[k + 2]), d)
    }
  }
})
