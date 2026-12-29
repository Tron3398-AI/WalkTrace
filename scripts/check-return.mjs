// Return from a different height, with shuffled furniture textures, sparse
// depth, an arbitrary world origin, and the phone's 640-pixel camera feed.
import { depthScene } from '../tests/depth-scene.js'
import { features, locatePhoto } from '../hub/vision.mjs'
import { confirm } from '../phone/places.js'

const at = { x: 0, z: 0, y: 1.35, yaw: 0, roll: Math.PI / 2 }
const standard = [41, 43, 47, 53]
const profiles = {
  default: { rooms: standard, seed: 827513, noise: 0.055, drop: 0.2 },
  '--noisy': { rooms: [63, 67, 71, 76], seed: 3525328, noise: 0.063, drop: 0.35 },
  '--sparse': { rooms: standard, seed: 10923429, noise: 0.055, drop: 0.52 },
  '--additional': { rooms: [217, 223, 239, 247], seed: 46119071, noise: 0.061, drop: 0.475 },
  '--mixed': { rooms: [152, 149, 142, 137], seed: 65782391, noise: 0.06, drop: 0.425 },
  '--oblique': { rooms: [301, 303, 307, 309], seed: 5302187, noise: 0.057, drop: 0.42 },
}
const modeName = process.argv[2] || 'default'
if (process.argv.length > 3 || !Object.hasOwn(profiles, modeName))
  throw Error('Choose one return test per run')
const { rooms, noise, drop } = profiles[modeName]
let { seed } = profiles[modeName]
const oblique = modeName === '--oblique'
const sparse = modeName === '--sparse'
const additional = modeName === '--additional'
const samples = sparse ? 9 : additional ? 10 : 12
const unknownStart = modeName === '--mixed' ? 499 : 99
// Never score a known scene as an unfamiliar room, including the
// background behind a deliberately shared wall or cabinet.
for (let j = 0; j < samples * rooms.length; j++) {
  if (rooms.includes(unknownStart + j) || rooms.includes(81 + j)) throw Error('Room seeds overlap')
}
const rand = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296
const frame = (room, p, options, query = false) => {
  const image = depthScene(room, p, {
    width: 640,
    noise,
    drop,
    ...options,
  })
  return {
    ...image.pose,
    ...(query ? { photo: image.photo } : { features: features(image.photo) }),
    depth: image.depth,
  }
}
const refs = rooms.flatMap((room, i) =>
  [-0.6, 0, 0.6].map((x, j) => {
    const p = { ...at, x, tilt: j === 1 ? -0.12 : 0.07, yaw: -x * 0.18 }
    return { ...frame(room, p, { origin: { ...p, x: x + i * 6, z: -4 }, light: j + 1 }), zone: i + 1 }
  }),
)
function precision(errors) {
  errors.sort((a, b) => a - b)
  if (!errors.length) return { meanMm: null, mm: [] }
  return {
    meanMm: Number((errors.reduce((sum, e) => sum + e, 0) / errors.length).toFixed(3)),
    mm: [0.5, 0.9, 1].map((q) => Number(errors[Math.ceil(errors.length * q) - 1].toFixed(3))),
  }
}

const confirmed = []
const heightErrors = []
const uncorrected = []
let falseFixes = 0
for (const mode of ['stationary', 'walking', 'changed', 'unfamiliar', 'shared']) {
  const errors = []
  let wrong = 0,
    aligned = 0
  for (let j = 0; j < samples * rooms.length; j++) {
    const i = j % rooms.length,
      room = rooms[i]
    const pose = {
      ...at,
      x: rand() * 1.6 - 0.8,
      z: rand() * 0.66 - 0.33,
      y: 1.17 + rand() * 0.36,
      roll: at.roll + rand() * 0.16 - 0.08,
      yaw: oblique ? rand() * 0.6 - 0.3 : rand() * 0.4 - 0.2,
      tilt: oblique ? rand() * 0.42 - 0.21 : rand() * 0.3 - 0.15,
    }
    const heading = rand() * Math.PI * 2 - Math.PI
    const ox = rand() * 6 - 3,
      oz = rand() * 6 - 3
    let last
    for (let k = 0; k < 3; k++) {
      const step = mode === 'walking' ? 0.16 * k : 0
      const p = { ...pose, x: pose.x + step }
      const origin = {
        ...p,
        x: ox + Math.cos(heading) * step,
        z: oz + Math.sin(heading) * step,
        yaw: p.yaw + heading,
        y: 1.35,
      }
      const stranger = mode === 'shared' || mode === 'unfamiliar'
      const materials =
        mode === 'shared' ? (j % 3 ? [null, null, room] : [room]) : mode === 'changed' ? [81 + j] : []
      const scan = frame(
        stranger ? j + unknownStart : room,
        p,
        { origin, materials, light: 10 + k * 5 },
        true,
      )
      last = confirm(refs, last?.candidate, locatePhoto(scan.photo, refs, scan.depth), scan)
      if (!last.fix) continue
      if (stranger || last.fix.zone !== i + 1) wrong++
      else {
        if (last.fix.aligned) aligned++
        if (!Number.isFinite(last.fix.y)) throw Error('Missing camera height')
        uncorrected.push(1000 * Math.abs(origin.y - p.y))
        heightErrors.push(1000 * Math.abs(last.fix.y - p.y))
        errors.push(1000 * Math.hypot(last.fix.x - p.x - 6 * i, last.fix.z - p.z + 4))
      }
      break
    }
  }
  confirmed.push(...errors)
  falseFixes += wrong
  console.log(mode, {
    trials: samples * rooms.length,
    correct: errors.length,
    aligned,
    wrong,
    ...precision(errors),
  })
  const floors = sparse || oblique
    ? { stationary: 24, walking: 27, changed: 10 }
    : additional
      ? { stationary: 35, walking: 33, changed: 18 }
      : { stationary: 38, walking: 36, changed: 28 }
  const minimum = floors[mode] ?? 0
  if (wrong || errors.length < minimum || aligned !== errors.length || (errors.at(-1) ?? 0) > 100)
    process.exitCode = 1
}
const initialHeight = precision(uncorrected)
const alignedHeight = precision(heightErrors)
console.log('Profile', modeName, {
  known: 3 * samples * rooms.length,
  confirmed: confirmed.length,
  negativeTrials: 2 * samples * rooms.length,
  falseFixes,
  ...precision(confirmed),
  initialHeight,
  alignedHeight,
})
if (alignedHeight.mm[2] > 100 || alignedHeight.meanMm >= initialHeight.meanMm) process.exitCode = 1
