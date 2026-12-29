import assert from 'node:assert/strict'
import test from 'node:test'
import jpeg from 'jpeg-js'
import { reconstruct } from '../hub/geometry.mjs'
import { depthGrid, recoverGrid } from '../phone/grid.js'
import { decodeSurface } from '../src/surfaces.js'
import { fuse } from '../src/fuse.js'

const linear = Array.from({ length: 256 }, (_, i) => i / 255)
const pose = { x: 0, y: 1.3, z: 0, yaw: 0, tilt: 0 }
const raw = Buffer.alloc(96 * 72 * 2)
for (let i = 0; i < 96 * 72; i++) raw.writeUInt16LE(335, 2 * i)
const frame = {
  w: 96,
  h: 72,
  k: [80, 80, 48, 36],
  m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.3, 0, 1],
  mm: raw.toString('base64'),
}
// Match Scanner.swift's camera sampling dimensions.
const pixels = Buffer.alloc(640 * 480 * 4, 255)
for (let i = 0; i < 640 * 480; i++) pixels[i * 4] = Math.floor(i / 640) % 256
const image = jpeg.encode({ width: 640, height: 480, data: pixels }, 86).data.toString('base64')
test('close-up grids keep millimeter depth and reject collapsed triangles', () => {
  const data = reconstruct(image, frame, pose, [], null, null, 2)
  assert.ok(data.length <= 161000 && data.length % 12 === 0)
  const { precise, count, position, texture, indices } = decodeSurface(data, linear)
  assert.ok(precise)
  assert.equal(count, 96 * 72)
  assert.ok(Math.abs(position[2] + 0.335) < 0.0001)
  assert.equal(indices.length, 95 * 71 * 6)
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3)
    for (const [x, y] of [
      [a, b],
      [b, c],
      [c, a],
    ])
      assert.ok(
        Math.hypot(position[3 * x] - position[3 * y], position[3 * x + 1] - position[3 * y + 1]) >=
          0.001,
      )
  }
  const decoded = jpeg.decode(Buffer.from(texture.split(',')[1], 'base64'))
  assert.equal(decoded.width, 384)
  assert.equal(decoded.height, 288)
})
test('textures are masked to measured returns and reject invalid dimensions', () => {
  const mm = Buffer.from(raw)
  for (let i = 0; i < 96 * 72; i++) if (i % 96 < 48) mm.writeUInt16LE(0, i * 2)
  const encoded = reconstruct(image, { ...frame, mm: mm.toString('base64') }, pose, [], null, null, 2)
  const result = decodeSurface(encoded, linear)
  const decoded = jpeg.decode(Buffer.from(result.texture.split(',')[1], 'base64'))
  assert.ok(decoded.data[0] < 4 && decoded.data[1] < 4 && decoded.data[2] < 4)
  assert.equal(result.count, 96 * 36)
  const bytes = Buffer.from(encoded, 'base64')
  bytes.writeUInt32LE(0xffffffff, 89)
  assert.equal(decodeSurface(bytes.toString('base64'), linear), null)
  const bad = depthGrid(frame, Buffer.alloc(3 * 96 * 72), Buffer.alloc(400))
  assert.equal(decodeSurface(bad, linear), null)
})
test('repair requires an exact original pose and preserves the original file data', () => {
  const cloud = reconstruct(image, frame, pose, [], null, null)
  const tile = { ...pose, cloud },
    ref = { ...pose, depth: frame }
  assert.equal(recoverGrid(tile, [{ ...ref, yaw: 0.01 }]), tile)
  const result = recoverGrid(tile, [ref])
  assert.equal(tile.cloud, cloud)
  assert.equal(decodeSurface(result.cloud, linear).precise, true)
  assert.equal(recoverGrid(result, [ref]), result)
  assert.equal(decodeSurface(result.cloud, linear).texture, null)
})
test('solid preview combines duplicate views without spanning gaps', () => {
  const left = { position: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }
  const right = { position: [4, 0, 0, 5, 0, 0, 4, 1, 0], indices: [0, 1, 2] }
  const data = fuse([left, left, right])
  assert.equal(data.indices.length, 6)
  assert.equal(data.position.length, 18)
  assert.ok(data.indices.slice(0, 3).every((i) => data.position[i * 3] < 2))
  assert.ok(data.indices.slice(3).every((i) => data.position[i * 3] > 3))
})
test('fine patterned surfaces keep a bounded texture instead of flickering to point colors', async () => {
  const { reconstructPixels } = await import('../hub/geometry.mjs')
  const data = Buffer.alloc(640 * 480 * 4, 255)
  for (const kind of ['checker', 'color']) {
    let state = 37
    for (let i = 0; i < 640 * 480; i++)
      for (let k = 0; k < 3; k++)
        data[4 * i + k] =
          kind === 'checker'
            ? 255 * ((i + Math.floor(i / 640)) % 2)
            : (state = (1664525 * state + 1013904223) >>> 0) >>> 24
    const cloud = reconstructPixels({ data, width: 640, height: 480 }, frame, pose, [], null, null, 2)
    assert.ok(cloud.length <= 161000)
    const { texture } = decodeSurface(cloud, linear)
    assert.ok(texture)
    const decoded = jpeg.decode(Buffer.from(texture.split(',')[1], 'base64'))
    assert.ok(decoded.width >= 288)
    if (kind === 'checker') {
      let error = 0
      for (let i = 0; i < decoded.data.length; i += 4) error += Math.abs(decoded.data[i] - 127.5)
      assert.ok(error / (decoded.width * decoded.height) < 12)
    }
  }
})

test('camera pixels in a masked cell never alter stored colors, even at fractional cell boundaries', async () => {
  const { reconstructPixels } = await import('../hub/geometry.mjs')
  const mm = Buffer.from(raw)
  for (let i = 0; i < 96 * 72; i++) if (i % 96 === 20) mm.writeUInt16LE(0, i * 2)
  const image = { width: 640, height: 480, data: Buffer.alloc(640 * 480 * 4, 128) }
  const capture = () =>
    reconstructPixels(image, { ...frame, mm: mm.toString('base64') }, pose, [], null, null, 2)
  const before = capture()
  for (let x = 0; x < 640; x++)
    if (Math.floor(((x + 0.5) * 96) / 640) === 20)
      for (let y = 0; y < 480; y++) image.data[(640 * y + x) * 4 + 1] = 255
  assert.ok(before === capture())
})
