// Reproducible dense surfaces, including overlap and slightly bowed walls.
// Keep correctness independent from machine speed and other processes.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { computeMesh } from '../src/mesh-jobs.js'
import { depthGrid } from '../phone/grid.js'
import { fuse } from '../src/fuse.js'
const w = 96,
  h = 72,
  mm = Buffer.alloc(w * h * 2),
  rgb = Buffer.alloc(w * h * 3)
for (let i = 0; i < w * h; i++) mm.writeUInt16LE(1800 + Math.round(Math.cos((i % 96) / 8) * 7), i * 2)
const sources = Array.from({ length: 144 }, (_, i) =>
  computeMesh({
    tile: depthGrid(
      {
        w,
        h,
        k: [80, 80, 48, 36],
        m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i % 16) * 0.095, 1.45, Math.floor(i / 16) * 0.56, 1],
        mm: mm.toString('base64'),
      },
      rgb,
    ),
  }),
)
// Check the calibrated source before pinning the welded output. Every
// fixture vertex must stay on its original camera ray, including borders.
for (const [i, mesh] of sources.entries()) {
  assert.equal(mesh.indices.length, (w - 1) * (h - 1) * 6)
  for (let j = 0; j < w * h; j++) {
    const x = mesh.position[3 * j] - (i % 16) * 0.095
    const y = mesh.position[3 * j + 1] - 1.45
    const d = Math.floor(i / 16) * 0.56 - mesh.position[3 * j + 2]
    assert.ok(Math.abs(d - mm.readUInt16LE(j * 2) / 1000) < 0.001)
    assert.ok(Math.abs(48 + (80 * x) / d - ((j % w) + 0.5)) < 0.0001)
    assert.ok(Math.abs(36 - (80 * y) / d - (Math.floor(j / w) + 0.5)) < 0.0001)
  }
}
// Baselines after filtering in inverse depth. Corrected vertex positions
// change which 16 mm cells are shared between overlapping measurements.
const baselines = [
  [8, '63f95f740c'],
  [32, '14749a1af3'],
  [64, '65499bfb0e'],
  [96, '58f074554c'],
  [144, 'a58b3a2b50'],
]
for (const [count, expected] of baselines) {
  global.gc?.()
  const inputs = sources.slice(0, count)
  const start = performance.now()
  const { position, indices } = fuse(inputs)
  const elapsed = performance.now() - start
  const digest = createHash('sha256').update(position).update(indices).digest('hex').slice(0, 10)
  assert.equal(digest, expected)
  console.log(
    count +
      ' surfaces · ' +
      Math.round(elapsed) +
      ' ms · ' +
      Math.round(process.memoryUsage().rss / 1048576) +
      ' MiB process RSS · ' +
      position.length / 3 +
      ' vertices · ' +
      indices.length / 3 +
      ' triangles',
  )
}
