import assert from 'node:assert/strict'
import test from 'node:test'
import { previewRefiner } from '../hub/refine.mjs'
import { reconstructPixels } from '../hub/geometry.mjs'
import { visualSession } from '../hub/vision.mjs'
import { depthGrid, header } from '../phone/grid.js'
import { modelStream } from '../phone/model-stream.js'
import { surfacePreview, rememberPreview } from '../phone/surface-preview.js'
import { previewGrid } from '../src/preview.js'
import { decodeSurface } from '../src/surfaces.js'
import { angledScene } from './angled-scene.js'
import { depthScene } from './depth-scene.js'

const w = 96,
  h = 72,
  n = w * h,
  pixel = (x, y) => x + y * w
const center = pixel(48, 36)
const linear = Float32Array.from({ length: 256 }, (_, i) => i / 255)
const wall = (range, tx = 0) => {
  const mm = Buffer.alloc(2 * n)
  for (let i = 0; i < n; i++) mm.writeUInt16LE(range(i % w, (i / w) | 0, i), 2 * i)
  return depthGrid(
    {
      w,
      h,
      k: [80, 80, 48, 36],
      m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, 1, 0, 1],
      mm: mm.toString('base64'),
    },
    new Uint8Array(n * 3).fill(130),
  )
}
const depth = (cloud, index) => Buffer.from(cloud, 'base64').readUInt16LE(header + 2 * index)
const isolated = wall((x, y, i) => (i === center ? 0 : 2000))
const correction = previewRefiner().refine(isolated, 0)

test('small enclosed holes get depth and padded color, never a change to the measured tile', () => {
  const cloud = wall((x, y) => ([47, 48].includes(x) && [35, 36].includes(y) ? 0 : 2000))
  const overlay = previewRefiner().refine(cloud, 0)
  const result = previewGrid(cloud, overlay)
  const mesh = decodeSurface(result, linear)
  assert.equal(overlay.filled, 4)
  assert.equal(mesh.count, n)
  assert.equal(mesh.indices.length, (w - 1) * (h - 1) * 6)
  assert.ok(Math.abs(mesh.color[center * 3] - 130 / 255) < 1e-6)
  assert.equal(depth(result, center), 2000)
  assert.equal(depth(cloud, center), 0)
  assert.equal(decodeSurface(cloud, linear).count, n - 4)
  assert.equal(previewGrid(cloud, { ...overlay, delta: 'bad' }), cloud)
  assert.equal(previewGrid(result, overlay), result)
  assert.equal(previewGrid(cloud, { ...overlay, filled: 3 }), cloud)
  assert.equal(previewRefiner().refine('invalid', 0), undefined)
})

test('no spreading into a long missed rail, diagonal crack, large blank, ledge or camera silhouette', () => {
  for (const gap of [
    (x, y) => x === 48 && y >= 18 && y < 46,
    (x, y) => x - 48 === y - 36 && y >= 18 && y < 46,
    (x, y) => x >= 40 && x <= 54 && y >= 31 && y <= 41,
    (x, y) => x === 0 && y === 12,
  ]) {
    const cloud = wall((x, y) => (gap(x, y) ? 0 : 2000))
    assert.equal(previewRefiner().refine(cloud, 0)?.filled ?? 0, 0)
  }
  for (const step of [30, 40, 60, 200, 1000]) {
    const cloud = wall((x, y, i) => (i === center ? 0 : x >= 48 ? 2000 + step : 2000))
    const result = previewGrid(cloud, previewRefiner().refine(cloud, 0))
    assert.equal(depth(result, center), 0)
    assert.ok(depth(result, center + 1) - depth(result, center - 1) > step * 0.75)
  }
  const image = { data: Buffer.alloc(n * 4, 240), width: w, height: h }
  image.data.fill(10, 4 * center, 4 * center + 3)
  assert.equal(previewRefiner().refine(isolated, 0, image)?.filled ?? 0, 0)
})

test('a previous measured foreground vetoes wall fill after camera translation, then expires', () => {
  const last = wall((x, y) => (x === 44 && y === 36 ? 1000 : 2000), 0.05)
  const refiner = previewRefiner()
  refiner.refine(last, 0)
  assert.equal(refiner.refine(isolated, 1)?.filled ?? 0, 0)
  refiner.clear()
  assert.equal(refiner.refine(isolated, 2).filled, 1)
  // A predicted depth cannot become a conflicting vote against a later scan.
  const near = wall((x, y, i) => (i === center ? 0 : 1300))
  assert.equal(refiner.refine(near, 3).filled, 1)
})

test('moving textured scene gets more closed mesh and lower error on real rays than the existing filter', (t) => {
  const refiner = previewRefiner()
  let missing = 0,
    filled = 0,
    before = 0,
    after = 0,
    worst = 0
  for (let i = 0; i < 4; i++) {
    const {
      depth: frame,
      image,
      pose,
      ray,
    } = angledScene({
      seed: 91 + i,
      noise: 0.024,
      drop: 0.12,
      x: i * 0.03,
      yaw: i * 0.06,
    })
    const cloud = reconstructPixels(image, frame, pose, [], null, null, 2)
    const overlay = refiner.refine(cloud, i, image)
    if (i) assert.ok(overlay.blended > 1000)
    const original = decodeSurface(cloud, linear)
    const enhanced = decodeSurface(previewGrid(cloud, overlay), linear)
    assert.equal(enhanced.texture, original.texture)
    assert.ok(enhanced.indices.length > original.indices.length)
    const mm = Buffer.from(frame.mm, 'base64')
    for (let j = 0; j < n; j++) {
      const target = ray((j % w) + 0.5, Math.floor(j / w) + 0.5)
      const error = (view) => Math.abs((view.position[3 * j + 2] - target.z) * 1000)
      if (mm.readUInt16LE(j * 2)) {
        before += error(original)
        after += error(enhanced)
      } else {
        missing++
        if (enhanced.position[3 * j + 2]) {
          filled++
          worst = Math.max(worst, error(enhanced))
        }
      }
    }
  }
  t.diagnostic(
    JSON.stringify({
      missing,
      filled,
      worst,
      meanZ: [before / (4 * n - missing), after / (4 * n - missing)],
    }),
  )
  assert.ok(filled > missing * 0.7)
  assert.ok(worst < 6)
  assert.ok(after < before * 0.85)
})

test('only the viewer sees the correction and a replacement, expiry or new session cannot inherit it', () => {
  const hub = visualSession(),
    session = 'a'.repeat(32),
    at = 10000
  const pose = { x: 0, y: 1.35, z: 0, yaw: 0, tilt: 0 }
  const data = depthScene(5, pose, { drop: 0.05, noise: 0.018 })
  const originalDepth = structuredClone(data.depth)
  let nonce = 0
  const send = (action, payload) =>
    hub.accept({ session, action, at, nonce: String(++nonce).padStart(32, '0'), ...payload }, at)
  const saved = send('learn', { ...data, index: 0, gridVersion: 2, enhance: true })
  assert.ok(saved.overlay?.smoothed > 0)
  assert.deepEqual(data.depth, originalDepth)
  assert.equal(hub.geometry(session, at).overlays, undefined)
  const previous = hub.geometry(session, at, undefined, true)
  assert.equal(previous.overlays[0], saved.overlay)
  assert.equal(previous.tiles[0], saved.cloud)
  assert.equal(
    Buffer.from(saved.cloud, 'base64')
      .subarray(header, header + 2 * n)
      .toString('base64'),
    originalDepth.mm,
  )
  const surface = { ...pose, count: saved.count, cloud: saved.cloud }
  rememberPreview(surface, saved.overlay)
  assert.equal(surfacePreview(structuredClone(surface)), undefined)
  const packets = []
  const stream = modelStream((model, packet) => packets.push(packet))
  stream.message('ready')
  stream.update({ surfaces: [surface], views: [], path: [pose], rooms: [], names: [] }, pose, false)
  assert.deepEqual(packets[0].tiles, [{ index: 0, cloud: saved.cloud, overlay: saved.overlay }])
  const refs = [{ ...pose, zone: 1, features: saved.features }]
  send('open', { refs })
  send('tiles', { tiles: [{ index: 0, depth: originalDepth }] })
  const query = { photo: data.photo, depth: data.depth }
  const { nonce: first, ...hit } = send('locate', query)
  assert.equal(hit.index, 0)
  assert.ok(hit.adjusted)
  send('tiles', { tiles: [{ index: 0, cloud: isolated, overlay: correction }] })
  const changes = hub.geometry(session, at, previous.version, true).changes
  assert.deepEqual(changes, [{ index: 0, cloud: isolated }])
  const { nonce: second, ...same } = send('locate', query)
  assert.deepEqual(hit, same)
  const other = 'b'.repeat(32)
  send('preview', { session: other, count: 1 })
  send('tiles', { session: other, tiles: [{ index: 0, cloud: isolated }] })
  assert.deepEqual(hub.geometry(session, at, undefined, true), { version: 0, tiles: [] })
  assert.equal(hub.geometry(other, at, undefined, true).overlays[0].filled, 1)
  assert.deepEqual(hub.geometry(other, at + 61000, undefined, true), { version: 0, tiles: [] })
})
