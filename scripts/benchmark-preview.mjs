// Measure only the incremental geometry pass. Exclude photo decoding,
// feature extraction, network and WebGL from the reported worker cost.
import { angledScene } from '../tests/angled-scene.js'
import { previewRefiner } from '../hub/refine.mjs'
import { reconstructPixels } from '../hub/geometry.mjs'
import { previewGrid } from '../src/preview.js'

const scenes = Array.from({ length: 8 }, (_, i) => {
  const sample = angledScene({
    x: i * 0.03,
    yaw: i * 0.06,
    noise: 0.024,
    drop: 0.12,
    seed: 91 + i,
  })
  const { image, depth, pose } = sample
  const grid = reconstructPixels(image, depth, pose, [], null, null, 2)
  return { image, grid }
})
const refiner = previewRefiner()
const work = [], unpack = [], size = []
for (let pass = 0; pass <= 10; pass++) {
  refiner.clear()
  for (const [index, { image, grid }] of scenes.entries()) {
    const start = performance.now()
    const overlay = refiner.refine(grid, index, image)
    const processed = performance.now()
    if (previewGrid(grid, overlay) === grid) throw Error('Expected a preview')
    const end = performance.now()
    if (!pass) continue
    work.push(processed - start)
    unpack.push(end - processed)
    size.push(Buffer.byteLength(JSON.stringify(overlay)))
  }
}
function report(label, rows) {
  rows.sort((a,b) => a - b)
  const percentile = (p) => rows[Math.ceil(rows.length * p) - 1].toFixed(2)
  console.log(label, 'median', percentile(0.5), 'p95', percentile(0.95))
}
console.log(process.version, work.length, 'synthetic 96 × 72 frames after warmup')
report('Mac preview (ms)', work)
report('Node viewer unpack (ms)', unpack)
report('Extra JSON (bytes)', size)
