// Compare the exact same camera observations at a walked opening and at
// a contradictory partition. The LiDAR scene alone cannot tell them apart.
import assert from 'node:assert/strict'
import { depthScene } from '../tests/depth-scene.js'
import { features, locatePhoto } from '../hub/vision.mjs'
import { confirm } from '../phone/places.js'

const point = (x, z) => ({ x, z })
const room = (a, b) => [point(a, -3), point(b, -3), point(b, 3), point(a, 3)]
const at = { x: 0, z: 0, y: 1.35, yaw: 0, tilt: 0, roll: Math.PI / 2 }
let seed = 41260
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const cases = 48
let original = 0,
  open = 0,
  closed = 0,
  interrupted = 0,
  worst = 0
for (let i = 0; i < cases; i++) {
  const sign = i % 2 ? -1 : 1
  const gap = [-0.16, 0, 0.1, 0.24][Math.floor(i / 2) % 4]
  const map = { rooms: [room(-4, -gap / 2), room(gap / 2, 4)], zones: [1, 2] }
  const paths = [
    null,
    [point(-0.8, 0), point(0.8, 0)],
    [point(-0.8, 1.6), point(0.8, 1.6)],
    [point(-0.8, 0), { ...point(0.8, 0), seg: 1 }],
  ]
  const opts = { width: 640, noise: 0.036, drop: 0.17 }
  const saved = depthScene(
    173 + i,
    { ...at, x: sign * (-0.23 - rand() * 0.12), yaw: 0.05 * sign },
    { ...opts, light: 2 },
  )
  const views = [
    {
      ...saved.pose,
      zone: sign === 1 ? 1 : 2,
      features: features(saved.photo),
      depth: saved.depth,
    },
  ]
  const pos = {
    ...at,
    x: sign * (0.21 + rand() * 0.14),
    z: rand() * 0.22 - 0.11,
    yaw: rand() * 0.2 - 0.1,
    y: 1.26 + rand() * 0.15,
  }
  const origin = { ...at, x: 0.9, z: -1.4, yaw: rand() * 5 - 2.5 }
  const attempts = [7, 13, 19].map((light) => {
    const q = depthScene(173 + i, pos, { ...opts, origin, light })
    return locatePhoto(q.photo, views, q.depth)
  })
  const results = paths.map((path) => {
    let previous
    for (const hit of attempts) {
      const result = confirm(views, previous, hit, origin, path ? { ...map, path } : undefined)
      previous = result.candidate
      if (result.fix) return result.fix
    }
  })
  if (results[0]) original++
  if (results[1]) {
    open++
    assert.equal(results[1].zone, sign === 1 ? 2 : 1)
    worst = Math.max(worst, Math.hypot(results[1].x - pos.x, results[1].z - pos.z))
  }
  if (results[2]) closed++
  if (results[3]) interrupted++
}
console.log({ cases, original, open, closed, interrupted, maxErrorMM: Math.round(worst * 1000) })
assert.ok(original >= 30 && open === original && closed === 0 && interrupted === 0 && worst < 0.08)
