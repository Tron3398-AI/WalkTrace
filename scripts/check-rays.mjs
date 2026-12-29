// Deterministic calibrated fixture. No captured frames or browser needed.
import assert from 'node:assert/strict'
import { depthGrid } from '../phone/grid.js'
import { decodeSurface } from '../src/surfaces.js'
import { angledScene } from '../tests/angled-scene.js'

const linear = Array.from({ length: 256 }, (_, i) => i / 255)
const rates = [0, 0.17, 0.39]
const errors = rates.map(() => [])
let maxDrift = 0,
  faces = 0
for (let i = 0; i < 12; i++) {
  const group = i % rates.length
  const { ray, depth } = angledScene({
    yaw: 0.23 * Math.sin(i * 0.9),
    x: 0.39 * Math.sin(0.43 * i),
    drop: rates[group],
    seed: 150 + i,
  })
  const { w, h, m, k } = depth
  const raw = Buffer.from(depth.mm, 'base64')
  const { position, indices, mesh } = decodeSurface(depthGrid(depth, Buffer.alloc(3 * w * h)), linear)
  assert.ok(mesh)
  const labels = new Uint8Array(w * h)
  for (let j = 0; j < w * h; j++) {
    if (!raw.readUInt16LE(2 * j)) continue
    const u = (j % w) + 0.5,
      v = Math.floor(j / w) + 0.5
    const p = ray(u, v)
    labels[j] = p.panel ? 1 : 2
    const x = position[3 * j],
      y = position[3 * j + 1],
      z = position[3 * j + 2]
    errors[group].push(1000 * Math.hypot(p.x - x, p.y - y, p.z - z))
    const d = -((x - m[12]) * m[8] + z * m[10])
    const du = k[2] + (k[0] * ((x - m[12]) * m[0] + z * m[2])) / d - u
    const dv = k[3] - (k[1] * (y - m[13])) / d - v
    maxDrift = Math.max(maxDrift, Math.hypot(du, dv))
  }
  for (let j = 0; j < indices.length; j += 3) {
    const label = labels[indices[j]]
    assert.ok(label && labels[indices[j + 1]] === label && labels[indices[j + 2]] === label)
    faces++
  }
}
console.log('Faces', faces, 'maximum reprojection error in depth pixels', maxDrift.toFixed(6))
for (const [i, group] of errors.entries()) {
  group.sort((a, b) => a - b)
  const mm = [0.5, 0.9, 0.99].map((q) => group[Math.ceil(q * group.length) - 1])
  console.log(
    rates[i],
    'missing, points',
    group.length,
    'error in mm (median, p90, p99)',
    mm.map((x) => x.toFixed(2)),
  )
  assert.ok(mm[1] < [5, 6, 9][i])
}
assert.ok(faces > 100000 && maxDrift < 0.0001)
