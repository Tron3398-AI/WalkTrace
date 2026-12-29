import assert from 'node:assert/strict'
import test from 'node:test'
import jpeg from 'jpeg-js'
import { depthPoints, landmarkReader, reconstructPixels } from '../hub/geometry.mjs'
import { visualSession } from '../hub/vision.mjs'
import { planeRange } from '../hub/local-plane.mjs'
import { header } from '../phone/grid.js'
import { angledScene } from './angled-scene.js'

test('inverse-depth fit follows a sloping wall at subpixel positions without writing new geometry', () => {
  const scene = angledScene({ x: 0.21, yaw: 0.14, noise: 0, drop: 0 })
  const bytes = Buffer.from(scene.depth.mm, 'base64')
  const x = 68.15,
    y = 29.84
  bytes.writeUInt16LE(0, 2 * (29 * 96 + 68))
  const frame = { ...scene.depth, mm: bytes.toString('base64') }
  const p = landmarkReader(frame)(x / 96, y / 72)
  const actual = scene.ray(x, y)
  assert.ok(Math.hypot(actual.x - p.x, actual.y - p.y, actual.z - p.z) < 0.001)
  assert.ok(!depthPoints(frame).some((p) => Math.floor(p.u * 96) === 68 && Math.floor(p.v * 72) === 29))
  assert.equal(frame.mm, bytes.toString('base64'))
})
test('a corner, thin obstruction, unsupported gap or a line cannot be treated as a plane', () => {
  const h = 2.5
  for (const read of [
    (i, j) => (i === 2 && j === 2 ? 2.07 : 2),
    (i, j) => (Math.abs(i - 2) <= 1 ? 0 : 2),
    (i, j) => (i < 2 ? 1.2 : 3.6),
    (i, j) => (i === j ? 2 : 0),
    (i, j) => (Math.hypot(i - 2, j - 2) < 1.5 ? 0 : 2),
    (i, j) => (i <= 2 ? 0 : 2),
    (i, j) => (i + j > 4 || (i === 2 && j === 2) ? 0 : 2),
    (i, j) => (i < j || (i === 2 && j === 2) ? 0 : 2),
  ]) {
    assert.equal(planeRange(read, h, h), 0)
  }
})

function tile({ image, depth, pose }, history) {
  return reconstructPixels(image, depth, pose, [], null, null, 2, history)
}

test('the texture correction respects occlusions, color changes and unrelated rooms', () => {
  const prior = angledScene({ drop: 0 })
  const recent = []
  tile(prior, recent)
  const next = angledScene({ gain: 1.1, drop: 0 })
  const hidden = { ...next.depth, mm: Buffer.from(next.depth.mm, 'base64') }
  for (let i = 0; i < hidden.mm.length; i += 2) hidden.mm.writeUInt16LE(600, i)
  hidden.mm = hidden.mm.toString('base64')
  for (const scene of [
    { ...next, depth: hidden },
    angledScene({ gain: 1.1, offset: Math.PI }),
    angledScene({ gain: 1.1, tint: 32 }),
    angledScene({ gain: 1.1, x: 2 }),
    angledScene({ gain: 1.1, drop: 0.97 }),
    angledScene({ gain: 1.4 }),
  ]) {
    assert.ok(tile(scene, recent.slice()) === tile(scene))
  }
  assert.ok(tile(next, recent) !== tile(next))
})

test('the smaller JPEG retry and the vertex colors get the same exposure correction', () => {
  const recent = []
  function capture(gain, history) {
    const scene = angledScene({ drop: 0 })
    const { data } = scene.image
    // Fine color detail forces the first JPEG to exceed the texture budget.
    let seed = 37
    for (let i = 0; i < data.length; i += 4)
      for (let k = 0; k < 3; k++) {
        const rand = (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296
        data[i + k] = Math.round(gain * (0.5 * data[i + k] + 130 * rand))
      }
    const packet = Buffer.from(tile(scene, history), 'base64')
    const n = scene.depth.w * scene.depth.h
    const texture = jpeg.decode(packet.subarray(header + 5 * n))
    assert.equal(texture.width, 3 * scene.depth.w)
    const rgb = packet.subarray(header + 2 * n, header + 5 * n)
    const mean = (bytes) => bytes.reduce((a, b) => a + b, 0) / bytes.length
    return [mean(rgb), mean(texture.data)]
  }
  const neutral = capture(1, recent)
  const raw = capture(1.1)
  const adjusted = capture(1.1, recent)
  for (let i = 0; i < 2; i++) {
    assert.ok(raw[i] - neutral[i] > 8)
    assert.ok(Math.abs(adjusted[i] - neutral[i]) < 1)
  }
})

test('exposure matching preserves holes, calibration, timing order and only three masked references', () => {
  const recent = []
  tile(angledScene(), recent)
  for (let i = 0; i < 4; i++) {
    const frame = angledScene({ x: 0.09 * i, yaw: 0.07 * i, seed: 17 + i, gain: i % 2 ? 1.1 : 0.92 })
    const raw = Buffer.from(tile(frame), 'base64')
    const adjusted = Buffer.from(tile(frame, recent), 'base64')
    assert.ok(raw.subarray(0, 89).equals(adjusted.subarray(0, 89)))
    const mm = Buffer.from(frame.depth.mm, 'base64')
    assert.ok(adjusted.subarray(header, header + mm.length).equals(mm))
    const rgb = adjusted.subarray(header + mm.length, header + 5 * 96 * 72)
    for (let k = 0; k < 96 * 72; k++)
      if (!mm.readUInt16LE(k * 2)) assert.equal(rgb.readUIntLE(3 * k, 3), 0)
    assert.ok(recent.length <= 3)
  }
  assert.equal(recent.length, 3)
  assert.deepEqual(Object.keys(recent[0]).sort(), ['h', 'k', 'm', 'mm', 'rgb', 'w'])
})

test('return features use the original shutter, and color corrections end with the scan', () => {
  let serial = 0,
    now = 10000
  const hub = visualSession()
  const view = (id, action, props = {}) =>
    hub.accept(
      {
        ...props,
        session: id.repeat(32),
        action,
        at: now,
        nonce: (++serial).toString(16).padStart(32, '0'),
      },
      now,
    )
  function camera(gain) {
    const { image, depth, pose } = angledScene({ gain })
    // Small sharp markers supply the corners the broad sinusoidal
    // stripes lack. Keep the same markers during exposure changes.
    for (let j = 36; j < 450; j += 44)
      for (let i = 36; i < 615; i += 48)
        for (let y = j; y < j + 9; y++)
          for (let x = i; x < i + 9; x++) {
            const k = (y * image.width + x) * 4
            image.data.fill(12, k, k + 3)
          }
    return { depth, pose, gridVersion: 2, photo: jpeg.encode(image, 86).data.toString('base64') }
  }
  const a = camera(1),
    b = camera(1.1)
  const standalone = view('a', 'learn', { ...b, index: 0 })
  view('b', 'learn', { ...a, index: 0 })
  const corrected = view('b', 'learn', { ...b, index: 1 })
  assert.ok(standalone.features && standalone.features === corrected.features)
  assert.equal(standalone.count, corrected.count)
  assert.ok(standalone.cloud !== corrected.cloud)
  view('b', 'close')
  assert.ok(view('b', 'learn', { ...b, index: 2 }).cloud === standalone.cloud)
  view('c', 'learn', { ...a, index: 0 })
  now += 61000
  hub.expire(now)
  assert.ok(view('c', 'learn', { ...b, index: 0 }).cloud === standalone.cloud)
  assert.throws(() => view('d', 'learn', { ...a, index: 144 }))
  assert.ok(view('d', 'learn', { ...b, index: 1 }).cloud === standalone.cloud)
})
