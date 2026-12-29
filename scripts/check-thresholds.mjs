// Stand still and pan between the two halves of the same scene. The only
// reference shutters are in different rooms, on opposite sides of the seam.
import { depthScene } from '../tests/depth-scene.js'
import { features, locatePhoto } from '../hub/vision.mjs'
import { confirm } from '../phone/places.js'
import { matchLabel } from '../phone/spatial.js'

const base = { x: 0, z: 0, y: 1.35, yaw: 0, roll: Math.PI / 2, tilt: 0 }
const pt = (x, z = 0) => ({ x, z })
const room = (left, right) => [pt(left, -3), pt(right, -3), pt(right, 3), pt(left, 3)]
const map = {
  rooms: [room(-4, -0.04), room(0.04, 4)],
  names: ['Home', 'Den', 'Kitchen'],
  zones: [1, 2],
  path: [pt(-0.8), pt(0.8)],
}
const scene = (id, p, opts, query = false) => {
  const image = depthScene(id, p, { width: 640, noise: 0.045, drop: 0.2, ...opts })
  return {
    ...image.pose,
    ...(query ? { photo: image.photo } : { features: features(image.photo) }),
    depth: image.depth,
  }
}
let seed = 2814829
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const stationary = process.argv.includes('--still')
const cases = 36
let fixed = 0,
  named = 0,
  wrong = 0,
  ambiguous = 0,
  opposite = 0
const errors = []
for (let i = 0; i < cases; i++) {
  const id = 77 + i
  const views = [-0.37, 0.37].map((x, k) => ({
    ...scene(id, { ...base, x, yaw: x * 0.32, tilt: 0.04 }, { light: k + 1 }),
    zone: k + 1,
  }))
  const x = (random() - 0.5) * 0.18,
    z = (random() - 0.5) * 0.28,
    heading = (random() - 0.5) * 5.5
  const position = { ...base, x, z, y: 1.29 + random() * 0.14 }
  for (const mode of ['known', 'unfamiliar', 'cabinet']) {
    let prev
    for (const [k, angle] of (stationary ? [0, 0, 0] : [-0.17, 0.17, 0.02]).entries()) {
      const pose = { ...position, yaw: angle, tilt: stationary ? 0 : -0.05 + 0.04 * k }
      const origin = { ...pose, x: -1.7, z: 1.3, yaw: angle + heading }
      const sample = scene(
        mode === 'known' ? id : id + 120,
        pose,
        {
          light: 10 + k * 5,
          origin,
          materials: mode === 'cabinet' ? [id] : [],
        },
        true,
      )
      const match = locatePhoto(sample.photo, views, sample.depth)
      if (mode === 'known' && match.reason === 'ambiguous') ambiguous++
      const result = confirm(views, prev, match, sample, { ...map, views })
      if (!result.fix) {
        prev = result.candidate
        continue
      }
      const fix = result.fix
      if (mode !== 'known' || !fix.aligned) wrong++
      else {
        fixed++
        if (fix.index !== undefined && prev.index !== result.candidate.index) opposite++
        const error = Math.hypot(fix.x - x, fix.z - z)
        errors.push(Math.round(1000 * error))
        if (error > 0.1) wrong++
        if (matchLabel({ ...map, views }, fix, fix.index).startsWith('Doorway')) named++
      }
      break
    }
  }
}
errors.sort((a, b) => a - b)
console.log({
  cases,
  fixed,
  named,
  opposite,
  ambiguous,
  wrong,
  negatives: cases * 2,
  mm: [0.5, 0.9, 1].map((q) => errors[Math.ceil(q * errors.length) - 1]),
})
if (wrong || named !== fixed || fixed < (stationary ? 34 : 36)) process.exitCode = 1
