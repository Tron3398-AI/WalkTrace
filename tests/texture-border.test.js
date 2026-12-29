import test from 'node:test'
import assert from 'node:assert/strict'
import jpeg from 'jpeg-js'
import { reconstructPixels } from '../hub/geometry.mjs'
import { depthGrid, header } from '../phone/grid.js'
import { decodeSurface } from '../src/surfaces.js'

const w = 96, h = 72, n = w * h
const pose = { x: 0, y: 1.35, z: 0, yaw: 0, tilt: 0 }
const gold = [222, 170, 94]
const linear = Array.from({ length: 256 }, (_, k) => k / 255)
function wall(range) {
  const mm = Buffer.alloc(2 * n)
  for (let i = 0; i < n; i++) mm.writeUInt16LE(range(i % w, Math.floor(i / w)), i * 2)
  const frame = {
    w, h, k: [80, 80, 48, 36], mm: mm.toString('base64'),
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, pose.y, 0, 1],
  }
  const data = Buffer.alloc(640 * 480 * 4, Buffer.from([...gold, 255]))
  const capture = () => reconstructPixels({ data, width: 640, height: 480 }, frame, pose, [], null, null, 2)
  return { mm, data, frame, capture }
}
function colorAt(packet, x, y) {
  const image = jpeg.decode(Buffer.from(packet, 'base64').subarray(header + 5 * n))
  const scale = image.width / w
  const i = 4 * (Math.floor((y + 0.5) * scale) * image.width + Math.floor((x + 0.5) * scale))
  return Array.from(image.data.subarray(i, i + 3))
}

test('pinholes use only measured colors for texture filtering and stay empty in the mesh', () => {
  const { mm, data, frame, capture } = wall((x, y) => (x % 3 || y % 3 ? 2000 : 0))
  const tile = capture()
  const bytes = Buffer.from(tile, 'base64')
  assert.ok(bytes.subarray(header, header + 2 * n).equals(mm))
  const rgb = bytes.subarray(header + 2 * n, header + 5 * n)
  const mesh = decodeSurface(tile, linear)
  const plain = decodeSurface(depthGrid(frame, rgb), linear)
  assert.deepEqual(mesh.indices, plain.indices)
  assert.deepEqual(mesh.position, plain.position)
  assert.ok(colorAt(tile, 15, 15).every((v, k) => Math.abs(v - gold[k]) < 6))
  for (let i = 0; i < n; i++)
    if (mm.readUInt16LE(2 * i) === 0) assert.equal(rgb.readUIntLE(3 * i, 3), 0)
  // Change every color channel behind every missing depth reading.
  for (let y = 0; y < 480; y++)
    for (let x = 0; x < 640; x++) {
      const i = Math.floor((x + 0.5) * w / 640) + w * Math.floor((y + 0.5) * h / 480)
      if (!mm.readUInt16LE(2 * i)) data.writeUInt32LE(0xff00ff00, (640 * y + x) * 4)
    }
  assert.ok(capture() === tile)
})

test('texture padding stops at open edges, large gaps and conflicting depths', () => {
  const { capture } = wall((x, y) => {
    if (x <= 5 || (Math.abs(x - 14) < 4 && Math.abs(y - 20) < 4)) return 0
    if (x === 47 && y === 24) return 0
    return x < 48 ? 1500 : 3000
  })
  const packet = capture()
  for (const [x, y] of [[5, 25], [14, 20], [47, 24]])
    assert.ok(Math.max(...colorAt(packet, x, y)) < 14)
})
