// No phone, real household scan or network required.
import assert from 'node:assert/strict'
import { angledScene } from '../tests/angled-scene.js'
import { landmarkReader, reconstructPixels } from '../hub/geometry.mjs'
import { header } from '../phone/grid.js'
import jpeg from 'jpeg-js'

function capture({ pose, depth, image }, series) {
  const packet = Buffer.from(reconstructPixels(image, depth, pose, [], null, null, 2, series), 'base64')
  const first = header + depth.w * depth.h * 5
  const n = packet.readUInt32LE(89)
  assert.ok(n)
  return jpeg.decode(packet.subarray(first, first + n)).data
}
function error(image, reference) {
  let sum = 0
  for (let i = 0; i < image.length; i += 4)
    for (let k = 0; k < 3; k++) sum += Math.abs(image[i + k] - reference[i + k])
  return sum / ((image.length / 4) * 3)
}

const series = []
const errors = []
let before = 0,
  after = 0,
  frames = 0
capture(angledScene(), series)
for (let i = 1; i <= 12; i++) {
  const options = {
    x: 0.42 * Math.sin(i * 0.65),
    yaw: 0.26 * Math.sin(i * 0.82),
    seed: 300 + i,
    drop: i % 2 ? 0.18 : 0.44,
  }
  const neutral = angledScene(options)
  const scene = angledScene({ ...options, gain: i % 2 ? 0.92 : 1.1 })
  const target = capture(neutral)
  before += error(capture(scene), target)
  after += error(capture(scene, series), target)
  frames++
  const sample = landmarkReader(scene.depth)
  for (let j = 2; j < 70; j += 2)
    for (let k = 2; k < 94; k += 2) {
      const u = k + 0.21,
        v = j + 0.78
      const p = sample(u / 96, v / 72)
      if (!p) continue
      const truth = scene.ray(u, v)
      if (truth.panel !== scene.ray(k + 0.5, j + 0.5).panel) continue
      errors.push(1000 * Math.hypot(p.x - truth.x, p.y - truth.y, p.z - truth.z))
    }
}
errors.sort((a, b) => a - b)
const p = (q) => Number(errors[Math.ceil(q * errors.length) - 1].toFixed(2))
console.log(
  'Valid landmark estimates',
  errors.length,
  'error in mm (median, p90, p99)',
  p(0.5),
  p(0.9),
  p(0.99),
)
console.log(
  'Mean absolute JPEG channel error over',
  frames,
  'views before and after balancing',
  (before / frames).toFixed(2),
  (after / frames).toFixed(2),
)
assert.ok(errors.length > 15000 && p(0.9) < 11)
assert.ok(after < before * 0.55)
