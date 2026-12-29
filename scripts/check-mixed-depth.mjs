// A photo-only view between two angled LiDAR views. A visual match to the
// photo cannot determine the current position of the camera by itself.
import assert from 'node:assert/strict'
import { features, locatePhoto } from '../hub/vision.mjs'
import { depthScene } from '../tests/depth-scene.js'
import { confirm, shouldCapture } from '../phone/places.js'
import { nextAngle, guidanceAngles } from '../phone/angles.js'

const other = process.argv.includes('--other')
const guided = process.argv.includes('--guided')
const rooms = other ? [543, 674, 1380, 474] : [117, 256, 412, 397]
const opts = { width: 640, noise: other ? 0.059 : 0.035, drop: other ? 0.35 : 0.16 }
const start = { x: 0, z: 0, y: 1.35, roll: Math.PI / 2, yaw: 0, tilt: 0 }
const angles = [
  {}, { x: 0.13, tilt: -0.37 }, { x: -0.09, tilt: 0.38 },
  { x: -1.12, yaw: 0.28 }, { x: 1.16, yaw: -0.23 },
]
const refs = rooms.flatMap((seed, i) => {
  const list = []
  for (const [index, change] of angles.entries()) {
    const p = { ...start, ...change }
    const origin = { ...p, x: p.x + 6 * i, z: 3 }
    assert.ok(shouldCapture(list, origin, p.yaw, i + 1, p.tilt))
    const frame = depthScene(seed, p, { ...opts, origin, light: index })
    list.push({
      ...origin, zone: i + 1, features: features(frame.photo),
      depth: index ? frame.depth : undefined,
    })
  }
  return list
})

let state = other ? 89122 : 25204
const rand = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
function visit(scene, materials) {
  const p = {
    ...start,
    x: rand() * 0.82 - 0.41, z: rand() * 0.36 - 0.18, y: 1.27 + rand() * 0.16,
    yaw: rand() * 0.22 - 0.11, tilt: rand() * 0.21 - 0.105,
    roll: Math.PI / 2 + rand() * 0.08 - 0.04,
  }
  const angle = rand() * 6 - 3
  let last, search
  for (let k = 0; k < (guided ? 9 : 3); k++) {
    const origin = { ...p, x: 0, z: 0, y: 1.35, yaw: p.yaw + angle }
    const frame = depthScene(scene, p, { ...opts, origin, light: 4 + ((k * 7) % 11), materials })
    const hit = locatePhoto(frame.photo, refs, frame.depth)
    last = confirm(refs, last?.candidate, hit, origin)
    if (last.fix) return { fix: last.fix, p, shutters: k + 1 }
    if (!guided) continue
    search = nextAngle(search, origin, last.reason, refs)
    const cue = guidanceAngles({ native: true, lookup: true, nativePose: origin, search, reason: last.reason })
    if (cue.tiltBy) p.tilt += cue.tiltBy * Math.PI / 180
    else if (cue.turn === undefined) break
    else p.yaw += cue.turn * Math.PI / 180
  }
  return {}
}

let confirmed = 0, errors = 0, closest = 0
for (const mode of ['known', 'changed', 'wall', 'cabinet', 'stranger']) {
  const familiar = ['known', 'changed'].includes(mode), trials = familiar ? 24 : 12
  let aligned = 0, coarse = 0, wrong = 0, first = 0
  for (let i = 0; i < trials; i++) {
    const room = i % 4, seed = rooms[room]
    const materials = { changed: [null, 3000 + i], wall: [null, null, seed], cabinet: [seed] }[mode] || []
    const { fix, p, shutters } = visit(familiar ? seed : 2271 + i, materials)
    if (!fix) continue
    const error = Math.hypot(fix.x - (p.x + 6 * room), fix.z - (p.z + 3))
    if (!familiar || fix.zone !== room + 1 || (fix.aligned && !(error < 0.1)) || shutters < 2) wrong++
    else if (!fix.aligned) coarse++
    else {
      aligned++
      if (shutters === 2) first++
    }
  }
  errors += wrong
  closest += coarse
  confirmed += aligned
  console.log(mode, { trials, aligned, first, coarse, wrong })
}
console.log({ known: 48, confirmed, closest, negatives: 36, errors })
assert.equal(errors + closest, 0)
assert.ok(confirmed >= (guided ? 38 : 30))
