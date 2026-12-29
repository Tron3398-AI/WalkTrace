// Start a new session while holding the camera above or below the
// recorded angles. The simulated person follows only visible instructions.
// Location still has to come from two independently rendered shutters.
import { depthScene } from '../tests/depth-scene.js'
import { locatePhoto, features } from '../hub/vision.mjs'
import { confirm } from '../phone/places.js'
import { nextAngle, guidanceAngles } from '../phone/angles.js'

const at = { x: 0, z: 0, y: 1.35, yaw: 0, roll: Math.PI / 2 }
const level = process.argv.includes('--level')
const other = process.argv.includes('--other')
const imprecise = process.argv.includes('--imprecise')
const rooms = other ? [491, 492, 493, 494] : [420, 421, 422, 423]
let seed = other ? 927102 : 7101273
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const opts = { width: 640, drop: other ? 0.36 : 0.22, noise: other ? 0.058 : 0.045 }
const refs = rooms.flatMap((scene, i) =>
  [-0.65, 0, 0.65].map((x, n) => {
    const p = { ...at, x, yaw: -x * 0.18, tilt: n === 1 ? -0.12 : 0.07 }
    const frame = depthScene(scene, p, {
      ...opts, origin: { ...p, x: x + i * 6, z: 3 }, light: n + 2,
    })
    return { ...frame.pose, depth: frame.depth, zone: i + 1, features: features(frame.photo) }
  }),
)
const radians = Math.PI / 180
function visit(scene, materials, target, heading, trial) {
  let last, search, turn = 0, tilt = target.tilt, adjusted = false
  for (let k = 0; k < 10; k++) {
    const p = { ...target, yaw: target.yaw + turn, tilt }
    const origin = { ...p, x: 0, z: 0, y: 1.35, yaw: p.yaw + heading }
    const v = depthScene(scene, p, { ...opts, origin, materials, light: 5 + ((k * 7) % 11) })
    const match = locatePhoto(v.photo, refs, v.depth)
    last = confirm(refs, last?.candidate, match, origin)
    if (last.fix) return { fix: last.fix, adjusted, shutters: k + 1 }
    search = nextAngle(search, origin, last.reason, refs)
    const cue = guidanceAngles({
      native: true, lookup: true, search, reason: last.reason, nativePose: origin,
    })
    // Do not advance the random sequence by a variable number of frames.
    const drift = imprecise ? ((trial * 7 + k * 3) % 9) - 4 : 0
    if (cue.tiltBy) {
      tilt += (cue.tiltBy + drift) * radians
      adjusted = true
    } else if (cue.turn === undefined) break
    else if (cue.turn) turn += (cue.turn + drift) * radians
  }
  return { adjusted }
}

let confirmed = 0, wrong = 0, negatives = 0
for (const mode of ['both', 'left', 'right', 'unfamiliar', 'cabinet', 'wall']) {
  const stranger = ['unfamiliar', 'cabinet', 'wall'].includes(mode)
  const trials = stranger ? 12 : 20
  if (stranger) negatives += trials
  let hits = 0, prompted = 0, first = 0, errors = 0, maxMm = 0
  for (let j = 0; j < trials; j++) {
    const id = j % 4, room = rooms[id]
    const target = {
      ...at,
      x: rand() * 1.6 - 0.8,
      z: rand() * 0.7 - 0.35,
      y: 1.23 + rand() * 0.24,
      yaw: rand() * 0.58 - 0.29,
      tilt: (j % 2 ? 1 : -1) * (level ? rand() * 0.15 : 0.28 + rand() * 0.31),
      roll: Math.PI / 2 + rand() * 0.14 - 0.07,
    }
    const heading = rand() * 6 - 3
    const alt = 800 + id * 100 + j
    // In a known room change one foreground texture. In a stranger's
    // room reuse only a foreground cabinet or only the wall.
    const materials = {
      left: [alt], right: [null, alt], cabinet: [room], wall: [null, null, room],
    }[mode] || []
    const { fix, adjusted, shutters } = visit(stranger ? 600 + j : room, materials, target, heading, j)
    if (adjusted) prompted++
    if (!fix) continue
    const error = Math.hypot(fix.x - target.x - id * 6, fix.z - target.z - 3)
    if (stranger || !fix.aligned || fix.zone !== id + 1 || !(error < 0.1) || shutters < 2) {
      console.error('Unexpected position', mode, j)
      errors++
    } else {
      if (shutters === 2) first++
      maxMm = Math.max(maxMm, Math.round(error * 1000))
      hits++
    }
  }
  confirmed += hits
  wrong += errors
  console.log(mode, { trials, hits, first, prompted, errors, maxMm })
}
console.log({ known: 60, confirmed, negatives, wrong })
if (wrong || confirmed < (imprecise ? 48 : other ? 50 : 55)) process.exitCode = 1
