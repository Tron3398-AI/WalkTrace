// A deterministic stationary return test across several synthetic
// rooms. Runs locally. No household data, user scans, camera access or hub.
import { depthScene } from '../tests/depth-scene.js'
import { locatePhoto, features } from '../hub/vision.mjs'
import { nextAngle, turnRemaining } from '../phone/angles.js'
import { confirm } from '../phone/places.js'
const at = { x: 0, z: 0, y: 1.35, yaw: 0, roll: Math.PI / 2 }
const suites = [
  { rooms: [3, 5, 7, 9], seed: 5201 },
  { rooms: [11, 17, 22, 23], seed: 371849 },
  { rooms: [29, 31, 34, 37], seed: 714825 },
]
const width = process.argv.includes('--native') ? 640 : 480
function pack({ photo, depth, pose }, query = false) {
  return { ...pose, ...(query ? { photo } : { features: features(photo) }), depth }
}

function setup({ rooms, seed }) {
  const refs = rooms.flatMap((material, i) =>
    [
      [-0.7, 0, 0.12],
      [0.55, 0, -0.06],
      [0, -0.2, 0],
    ].map(([x, z, yaw], k) => {
      const p = { ...at, x, z, yaw, tilt: k === 2 ? -0.15 : 0.06 }
      return {
        ...pack(depthScene(material, p, { width, origin: { ...p, x: x + i * 6, z: z + 3 } })),
        zone: i + 1,
      }
    }),
  )
  let state = seed
  const rand = () => (state = (1664525 * state + 1013904223) >>> 0) / 4294967296
  const trials = []
  for (let j = 0; j < 128; j++) {
    const id = j % 4,
      material = rooms[id]
    const p = {
      ...at,
      x: rand() * 2 - 1,
      z: rand() * 0.96 - 0.48,
      y: 1.23 + rand() * 0.26,
      yaw: rand() * 0.67 - 0.335,
      tilt: rand() * 0.4 - 0.2,
      roll: Math.PI / 2 + rand() * 0.14 - 0.07,
    }
    const kind = j < 80 ? 'known' : j < 96 ? 'unknown' : j < 112 ? 'furniture' : 'wall'
    if (kind === 'furniture')
      Object.assign(p, { x: -0.68 + rand() * 0.16, z: rand() * 0.22, yaw: 0.1, tilt: 0.045 })
    if (kind === 'wall') Object.assign(p, { x: 0.05 + rand() * 0.2, z: -0.15, yaw: 0.01, tilt: -0.12 })
    const materials = kind === 'wall' ? [null, null, material] : kind === 'furniture' ? [material] : []
    const sample = (turn, light) =>
      pack(
        depthScene(
          kind === 'known' ? material : 80 + j,
          { ...p, yaw: p.yaw + turn },
          {
            width,
            origin: { ...at, yaw: 1.2 + turn },
            light,
            noise: 0.035,
            drop: 0.08,
            materials,
          },
        ),
        true,
      )
    trials.push({ id, kind, sample, target: { x: p.x + id * 6, z: p.z + 3 } })
  }
  return { refs, trials }
}
// In guided mode the simulated user follows the same heading prompt shown by
// the app. Each check uses the real confirmation state from the previous one.
function locate(refs, sample, guided) {
  let last,
    search,
    turn = 0
  const lights = [6, 13, 8, 15, 7, 12, 10, 14, 9, 11, 5, 16]
  for (const [i, light] of lights.entries()) {
    const capture = sample(turn, light)
    const match = locatePhoto(capture.photo, refs, capture.depth)
    last = confirm(refs, last?.candidate, match, capture)
    if (last.fix) return { fix: last.fix, first: i < 2 }
    if (!guided && i === 1) break
    search = nextAngle(search, capture, last.reason)
    const angle = turnRemaining({
      native: true,
      lookup: true,
      search,
      reason: last.reason,
      nativePose: capture,
    })
    if (angle === undefined) break
    turn += (angle * Math.PI) / 180
  }
  return {}
}
function evaluate(suite, guided) {
  const { refs, trials } = setup(suite)
  const stats = {}
  for (const { id, kind, sample, target } of trials) {
    const stat = (stats[kind] ??= {
      trials: 0,
      first: 0,
      confirmed: 0,
      aligned: 0,
      wrong: 0,
      unknown: 0,
      errors: [],
    })
    stat.trials++
    const { fix, first } = locate(refs, sample, guided)
    if (first) stat.first++
    if (!fix) stat.unknown++
    else {
      stat.confirmed++
      if (fix.aligned) stat.aligned++
      if (kind !== 'known' || fix.zone !== id + 1) stat.wrong++
      if (kind === 'known')
        stat.errors.push(Math.round(1000 * Math.hypot(fix.x - target.x, fix.z - target.z)))
    }
  }
  for (const [kind, { errors, ...stat }] of Object.entries(stats)) {
    if (stat.wrong || (kind === 'known' && stat.confirmed < (guided ? 75 : 50))) process.exitCode = 1
    errors.sort((a, b) => a - b)
    console.log(
      suite.seed,
      kind,
      JSON.stringify(stat),
      errors.length
        ? 'error in mm, median / p90 / max  ' +
            [0.5, 0.9, 1].map((p) => errors[Math.ceil(errors.length * p) - 1]).join(' / ')
        : '',
    )
  }
}
for (const suite of suites) evaluate(suite, process.argv.includes('--guided'))
