import assert from 'node:assert/strict'
import test from 'node:test'
import jpeg from 'jpeg-js'
import { roomFusion } from '../hub/fusion.mjs'
import { depthGrid, header } from '../phone/grid.js'
import { modelStream } from '../phone/model-stream.js'
import { rememberPreview } from '../phone/surface-preview.js'
import { batchSize, surfaceTiles } from '../phone/preview.js'
import { previewGrid } from '../src/preview.js'
import { decodeSurface } from '../src/surfaces.js'
import { displayMesh } from '../src/mesh-jobs.js'
const w = 96,
  h = 72,
  n = w * h
const linear = Float32Array.from({ length: 256 }, (_, i) => i / 255)
function depth(w, h, value) {
  const mm = Buffer.alloc(w * h * 2)
  for (let i = 0; i < w * h; i++) mm.writeUInt16LE(value(i % w, (i / w) | 0), 2 * i)
  return { w, h, mm: mm.toString('base64') }
}
function wall(read = () => 1800, tx = 0, tone = 90, texture = false) {
  const frame = {
    ...depth(w, h, read),
    k: [80, 80, 48, 36],
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, 1, 0, 1],
  }
  const rgb = Buffer.alloc(3 * n, tone)
  const img = texture
    ? jpeg.encode({ width: 192, height: 144, data: Buffer.alloc(192 * 144 * 4, tone) }, 90).data
    : null
  return depthGrid(frame, rgb, img)
}
const mmAt = (cloud, x, y) => {
  const d = Buffer.from(cloud, 'base64')
  return d.readUInt16LE(header + 2 * (x + d.readUInt16LE(2) * y))
}
const gap = wall((x, y) => (Math.abs(x - 48) < 3 && Math.abs(y - 36) < 3 ? 0 : 1800))
test('completion fills an enclosed 5 by 5 patch without inventing large openings or an isolated railing', () => {
  const model = roomFusion()
  const overlay = model.refine(gap, 0)
  assert.equal(overlay.inferred, 25)
  const result = previewGrid(gap, overlay)
  assert.ok(Math.abs(mmAt(result, 48, 36) - 1800) <= 3)
  assert.equal(mmAt(gap, 48, 36), 0)
  for (const enclose of [
    (x, y) => x === 48 && Math.abs(y - 36) < 18,
    (x, y) => Math.abs(x - 48) < 12 && Math.abs(y - 36) < 23,
    (x, y) => Math.abs(x - 48) < 3 && Math.abs(y - 36) < 4,
  ]) {
    model.clear()
    const raw = wall((x, y) => (enclose(x, y) ? 0 : x < 48 ? 1100 : 2800))
    assert.equal(mmAt(previewGrid(raw, model.refine(raw, 1)), 48, 36), 0)
  }
})
test('camera registration recovers hidden measured rays only with real support, clears and rejects foreground conflicts', () => {
  const model = roomFusion()
  const blank = wall((x, y) => (Math.abs(x - 48) < 12 && Math.abs(y - 36) < 12 ? 0 : 1800))
  model.refine(
    wall(() => 1800, -0.045),
    0,
  )
  const single = model.refine(blank, 1)
  assert.equal(mmAt(previewGrid(blank, single), 48, 36), 0)
  model.refine(
    wall(() => 1800, 0.045),
    2,
  )
  model.refine(
    wall(() => 1800, 0.09),
    3,
  )
  const agreed = model.refine(blank, 4)
  assert.ok(agreed.restored > 200)
  assert.equal(mmAt(agreed.surface, 48, 36), 1800)
  const front = wall(() => 880, 0, 210)
  const foreground = model.refine(front, 5)
  assert.equal(mmAt(previewGrid(front, foreground), 48, 36), 880)
  model.clear()
  assert.equal(mmAt(previewGrid(blank, model.refine(blank, 4)), 48, 36), 0)
})
test('texture blending changes the overlapping JPEG and does not repaint a different material', () => {
  const model = roomFusion()
  model.refine(
    wall(() => 1800, -0.045, 132, true),
    0,
  )
  const raw = wall(() => 1800, 0, 90, true)
  const overlay = model.refine(raw, 1)
  assert.ok(overlay.blended > 6000)
  function middle(cloud) {
    const bytes = Buffer.from(cloud, 'base64')
    const offset = header + 5 * n
    const image = jpeg.decode(bytes.subarray(offset, offset + bytes.readUInt32LE(89)))
    return image.data[4 * (72 * 192 + 96)]
  }
  assert.ok(middle(overlay.surface) > middle(raw) + 6)
  assert.ok(middle(overlay.surface) < 132)
  assert.equal(
    model.refine(
      wall(() => 1800, 0, 230, true),
      2,
    ).blended,
    0,
  )
  assert.equal(
    previewGrid(
      wall(() => 1800, 1),
      overlay,
    ),
    wall(() => 1800, 1),
  )
})
test('native 256×192 rays feed the Mac, preserve the original tile and use a bounded WebGL mesh', () => {
  const raw = wall()
  const nativeDepth = depth(256, 192, (x, y) => (x < 128 ? 1100 : 2200))
  const model = roomFusion()
  const overlay = model.refine(raw, 0, null, nativeDepth)
  assert.equal(overlay.native, true)
  const result = previewGrid(raw, overlay)
  const surface = decodeSurface(result, linear)
  assert.deepEqual([surface.width, surface.height], [128, 96])
  assert.equal(mmAt(result, 34, 28), 1100)
  assert.equal(mmAt(result, 93, 28), 2200)
  assert.equal(mmAt(raw, 34, 28), 1800)
  assert.ok(result.length <= 200000)
  const mesh = displayMesh({ tile: result })
  assert.ok(mesh.rimStart > 0)
  assert.ok(mesh.indices.every((i) => i < mesh.position.length / 3))
  assert.ok(mesh.position.every(Number.isFinite))
  const fallback = roomFusion().refine(raw, 0, null, { w: 256, h: 192, mm: 'bad' })
  assert.equal(previewGrid(raw, fallback), raw)
  const rows = Array.from({ length: 6 }, () => ({ cloud: raw, nativeDepth }))
  assert.equal(batchSize(surfaceTiles({ surfaces: rows })), 4)
  assert.ok((JSON.stringify(surfaceTiles({ surfaces: rows }).slice(0, 4)).length * 4) / 3 < 2400000)
})
test('a delayed Mac overlay updates the phone viewer without changing the saved record or duplicating the landmark', () => {
  const packets = []
  const stream = modelStream((_, packet) => packets.push(packet))
  const row = { cloud: gap }
  const data = { path: [{ x: 0, z: 0 }], views: [], names: [], rooms: [], surfaces: [row] }
  const before = JSON.stringify(data)
  stream.message('ready')
  stream.update(data, null, true)
  const overlay = roomFusion().refine(gap, 0)
  rememberPreview(row, overlay)
  stream.message('decoded:' + packets[0].batch)
  assert.deepEqual(packets[1].tiles, [{ index: 0, cloud: gap, overlay }])
  assert.equal(JSON.stringify(data), before)
  assert.deepEqual(surfaceTiles(data), [{ index: 0, cloud: gap }])
})
