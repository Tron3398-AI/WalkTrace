// Check for accidental interior boundaries in the reduced viewing mesh.
// The measured silhouette and holes must match the original in grid space.
import assert from 'node:assert/strict'
import { depthGrid } from '../phone/grid.js'
import { computeMesh } from '../src/mesh-jobs.js'
import { angledScene } from '../tests/angled-scene.js'
import { footprint } from '../tests/footprint.js'

const cases = [
  [0, 0],
  [0.016, 0.02],
  [0.036, 0],
  [0.036, 0.05],
  [0.036, 0.17],
  [0.036, 0.39],
]
for (const [noise, drop] of cases) {
  let full = 0,
    motion = 0,
    extra = 0,
    missing = 0
  for (let i = 0; i < 6; i++) {
    const { depth, ray } = angledScene({
      x: 0.39 * Math.sin(0.43 * i),
      yaw: 0.23 * Math.sin(0.9 * i),
      noise,
      drop,
      seed: 150 + i,
    })
    const { w, h } = depth
    const { indices, quick } = computeMesh({ tile: depthGrid(depth, Buffer.alloc(w * h * 3)) })
    const fast = quick || indices
    const source = footprint(indices, w),
      reduced = footprint(fast, w)
    assert.equal(reduced.area, source.area)
    for (const e of reduced.boundary) if (!source.boundary.has(e)) extra++
    for (const e of source.boundary) if (!reduced.boundary.has(e)) missing++
    const near = Array.from(
      { length: w * h },
      (_, j) => ray((j % w) + 0.5, Math.floor(j / w) + 0.5).panel,
    )
    for (let j = 0; j < fast.length; j += 3) {
      assert.equal(near[fast[j]], near[fast[j + 1]])
      assert.equal(near[fast[j]], near[fast[j + 2]])
    }
    full += indices.length / 3
    motion += fast.length / 3
  }
  console.log({ noise, drop, full, motion, extra, missing })
  assert.equal(extra + missing, 0)
  assert.ok(motion <= full)
  if (!drop) assert.ok(motion < full / 5)
}
