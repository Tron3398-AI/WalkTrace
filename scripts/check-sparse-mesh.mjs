// Compare generated surfaces with a known sloped wall and foreground panel.
// Count typed buffers leaving the worker, excluding JPEG data and metadata.
import assert from 'node:assert/strict'
import { angledScene } from '../tests/angled-scene.js'
import { depthGrid } from '../phone/grid.js'
import { displayMesh } from '../src/mesh-jobs.js'
import jpeg from 'jpeg-js'

const size = 96 * 72
const texture = jpeg.encode(
  { width: 192, height: 144, data: Buffer.alloc(size * 16, 255) },
  90,
).data
const rgb = Buffer.alloc(3 * size, 100)
for (const [drop, noise] of [
  [0, 0],
  [0, 0.036],
  [0.07, 0.036],
  [0.23, 0.036],
  [0.37, 0.036],
  [0.52, 0.036],
  [0.62, 0.055],
  [0.47, 0.065],
]) {
  const errors = []
  let bytes = 0,
    points = 0,
    faces = 0
  for (let i = 0; i < 10; i++) {
    const { depth, ray } = angledScene({
      x: 0.43 * Math.sin(0.43 * i),
      yaw: 0.23 * Math.sin(0.9 * i),
      noise,
      drop,
      seed: 330 + i,
    })
    const { w, h } = depth
    const mm = Buffer.from(depth.mm, 'base64')
    const job = { tile: depthGrid(depth, rgb, texture) }
    const surface = displayMesh(job)
    bytes += Object.values(surface)
      .filter(ArrayBuffer.isView)
      .reduce((s, a) => s + a.byteLength, 0)
    const { position, indices, uv, fullCount, count } = surface
    assert.equal(
      count,
      Array.from({ length: size }, (_, j) => mm.readUInt16LE(j * 2)).filter(Boolean).length,
    )
    points += count
    faces += (fullCount || indices.length) / 3
    const scale = uv instanceof Uint16Array ? 65535 : 1
    const panels = []
    for (const id of new Set(indices)) {
      const u = Math.floor((w * uv[id * 2]) / scale)
      const v = Math.floor(h * (1 - uv[id * 2 + 1] / scale))
      assert.ok(mm.readUInt16LE((v * w + u) * 2) > 0)
      const p = ray(u + 0.5, v + 0.5)
      panels[id] = p.panel
      errors.push(
        1000 *
          Math.hypot(
            position[id * 3] - p.x,
            position[id * 3 + 1] - p.y,
            position[id * 3 + 2] - p.z,
          ),
      )
    }
    for (let k = 0; k < indices.length; k += 3) {
      assert.equal(panels[indices[k]], panels[indices[k + 1]])
      assert.equal(panels[indices[k]], panels[indices[k + 2]])
    }
  }
  errors.sort((a, b) => a - b)
  const mmError = [0.5, 0.9, 1].map((q) =>
    Number(errors[Math.ceil(q * errors.length) - 1].toFixed(2)),
  )
  console.log(JSON.stringify({ drop, noise, points, faces, mmError, bytes }))
  assert.ok(mmError[2] < 42)
  if (drop === 0.52) {
    assert.ok(mmError[1] < 9)
    assert.ok(bytes < 1_200_000)
  }
}
