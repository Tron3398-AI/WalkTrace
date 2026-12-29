// Interrupt depth on the first shutter of a new map, then return to nearby
// spots in a new coordinate frame. No camera or saved household scans.
import assert from 'node:assert/strict'
import { visualSession } from '../hub/vision.mjs'
import { visualLoop } from '../phone/visual.js'
import { depthScene } from '../tests/depth-scene.js'

const start = { x: 0, y: 1.35, z: 0, yaw: 0, tilt: 0.06, roll: Math.PI / 2 }
const empty = (depth) => ({ ...depth, mm: Buffer.alloc(2 * depth.w * depth.h).toString('base64') })
let clock = 10000, serial = 0
const session = () => String(++serial).padStart(32, '0')
function app(hub, views = []) {
  const id = session()
  const state = {
    path: [start], views, surfaces: [], names: ['Home', 'Room'], rooms: [],
    native: true, nativePose: start, zone: 1, lookup: !!views.length, ready: true,
    depthReady: false, speed: 0, angularSpeed: 0, tracker: { state: { yaw: 0 } },
  }
  let frame
  const channel = {
    view(action, packet) {
      return hub.accept({ ...packet, action, session: id, at: clock, nonce: session() }, clock)
    },
  }
  const loop = visualLoop(state, channel, () => frame, () => {}, () => clock)
  async function tick(image) {
    clock += 1100
    state.tracker.state.at = clock
    state.depthReady = !!image.depth
    state.nativePose = { ...image.pose, at: clock }
    frame = { ...image, frameTime: clock / 1000 }
    await loop.tick()
  }
  return { state, tick, stop() { loop.stop(); channel.view('close') } }
}
const other = process.argv.includes('--other')
const seeds = other ? [661, 672, 683, 694, 705, 716] : [120, 131, 142, 153, 164, 175]
const opts = { width: 640, noise: other ? 0.051 : 0.036, drop: other ? 0.31 : 0.14 }
let aligned = 0, closest = 0, missing = 0, wrong = 0, recovered = 0, negatives = 0, falseFixes = 0
const errors = []
for (const first of ['absent', 'empty']) {
  for (const seed of seeds) {
    const hub = visualSession()
    const scan = app(hub)
    const photo = depthScene(seed, start, opts)
    await scan.tick({ ...photo, depth: first === 'absent' ? undefined : empty(photo.depth) })
    assert.equal(scan.state.views.length, 1)
    const second = depthScene(seed, { ...start, x: other ? -0.04 : 0.02 }, { ...opts, light: other ? 7 : 2 })
    await scan.tick(second)
    const { views, surfaces } = scan.state
    assert.equal(views.length, 1)
    assert.equal(surfaces.length, 1)
    if (views[0].depth?.mm === second.depth.mm && views[0].x === second.pose.x) recovered++
    scan.stop()
    for (const x of other ? [-0.31, 0.14, 0.29] : [-0.24, 0.19, 0.36]) {
      const find = app(hub, views)
      for (const light of [4, 11, 7]) {
        const p = { ...start, x, yaw: -x * 0.1 }
        await find.tick(depthScene(seed, p, { ...opts, origin: { ...start, yaw: -1.5 }, light }))
        if (find.state.fix) break
      }
      const fix = find.state.fix
      if (fix) {
        const error = Math.hypot(fix.x - x, fix.z)
        errors.push(error)
        if (!fix.aligned) closest++
        else if (fix.zone === 1 && error < 0.1) aligned++
        else wrong++
      } else missing++
      find.stop()
    }
    for (const materials of [[], [seed], [null, null, seed]]) {
      const find = app(hub, views)
      negatives++
      for (const light of [4, 11, 7]) {
        const p = { ...start, x: -0.14, yaw: 0.05 }
        await find.tick(depthScene(2001 + seed, p, { ...opts, origin: start, materials, light }))
        if (find.state.fix) {
          falseFixes++
          break
        }
      }
      find.stop()
    }
  }
}
errors.sort((a, b) => a - b)
console.log({ recorded: 12, recovered, returns: 36, aligned, closest, missing, wrong,
  negatives, falseFixes, medianMm: Math.round(errors[Math.floor(errors.length / 2)] * 1000) })
assert.equal(recovered, 12)
assert.equal(closest + wrong + falseFixes, 0)
assert.ok(aligned >= 30)
