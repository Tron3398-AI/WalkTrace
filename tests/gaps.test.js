import assert from 'node:assert/strict'
import test from 'node:test'
import { checkGap, grid } from '../phone/gaps.js'
import { visualLoop } from '../phone/visual.js'
import { visualSession } from '../hub/vision.mjs'
import { depthScene } from './depth-scene.js'
import { displayMesh } from '../src/mesh-jobs.js'

const origin = { x: 0, y: 1.35, z: 0, yaw: 0, tilt: 0, roll: Math.PI / 2 }
const scene = depthScene(117, origin, { width: 640 })
function missing(data, left, top, width, height) {
  const { depth } = data
  const bytes = Buffer.from(depth.mm, 'base64')
  for (let j = top; j < top + height; j++) {
    const start = 2 * (j * depth.w + left)
    bytes.fill(0, start, start + width * 2)
  }
  return { ...data, depth: { ...depth, mm: bytes.toString('base64') } }
}
const incomplete = missing(scene, 42, 30, 12, 12)

function setup() {
  let at = 10000, serial = 0, captures = 0, next
  const id = 'c'.repeat(32), hub = visualSession()
  const s = {
    native: true, ready: true, depthReady: true, zone: 1, path: [origin], rooms: [],
    views: [], surfaces: [], nativePose: origin, tracker: { state: { at, yaw: 0 } },
  }
  const calls = []
  const channel = {
    view(action, msg) {
      calls.push(msg.index)
      return hub.accept({ ...msg, action, session: id, at, nonce: String(++serial).padStart(32, '0') }, at)
    },
  }
  const loop = visualLoop(s, channel, () => {
    captures++
    return { ...next, frameTime: at / 1000 }
  }, () => {}, () => at)
  async function tick(data, repeat = 1) {
    next = data
    for (let i = 0; i < repeat; i++) {
      at += 540
      s.tracker.state.at = at
      await loop.tick()
    }
    return captures
  }
  return { s, calls, tick, loop, geometry: (since) => hub.geometry(id, at, since) }
}

test('pausing on a 98% measured view restores the center on the phone and hub without changing Track me', async () => {
  const { s, calls, tick, geometry } = setup()
  await tick(incomplete)
  const first = geometry()
  const original = structuredClone(s.views)
  assert.ok(original[0]?.features)
  assert.equal(s.surfaces[0].count, 96 * 72 - 144)
  assert.equal(await tick(scene, 2), 1)
  await tick(scene)
  assert.deepEqual(calls, [0, 1])
  assert.deepEqual(s.views, original)
  assert.equal(s.surfaces[0].cloud, first.tiles[0])
  assert.match(s.rescanHint, /New surface/)
  const delta = geometry(first.version)
  assert.deepEqual(delta.changes, [{ index: 1, cloud: s.surfaces[1].cloud }])
  const meshes = s.surfaces.map(({ cloud }) => displayMesh({ tile: cloud }))
  assert.ok(meshes[1].count > meshes[0].count)
  // Stillness after success gets at most one local check, no repeated uploads.
  assert.equal(await tick(scene, 24), 3)
  assert.deepEqual(calls, [0, 1])
})

test('Rescan finds smaller holes and explains unchanged or missing returns without using another slot', async () => {
  const { s, calls, tick, loop } = setup()
  await tick(missing(scene, 46, 34, 4, 4))
  await tick(scene, 5)
  assert.deepEqual(calls, [0])
  loop.rescan()
  assert.ok(s.rescanning)
  await tick(scene)
  assert.deepEqual(calls, [0, 1])
  assert.equal(s.rescanning, false)
  loop.rescan()
  await tick(scene)
  assert.match(s.rescanHint, /No new detail/)
  loop.rescan()
  await tick(missing(scene, 35, 20, 28, 32))
  assert.match(s.rescanHint, /No clear depth/)
  assert.deepEqual(calls, [0, 1])
})

test('supplemental shots never use a stale aim, lost tracking, a different room or a full map', async () => {
  const { s, calls, tick, loop } = setup()
  await tick(incomplete)
  loop.rescan()
  await tick({ ...scene, pose: { ...origin, x: 0.2 } })
  assert.match(s.rescanHint, /hold still/)
  loop.rescan()
  s.lost = true
  await tick(scene)
  assert.ok(!s.rescanning)
  s.lost = false
  loop.rescan()
  s.trackingEpoch = 2
  await tick(scene)
  assert.match(s.rescanHint, /hold still/)
  loop.rescan()
  s.capacity = 1
  await tick(scene, 5)
  assert.match(s.rescanHint, /full/)
  assert.deepEqual(calls, [0])
  s.capacity = 144
  loop.rescan()
  s.zone = 2
  await tick(scene)
  assert.equal(s.surfaces.at(-1).zone, 2)
  assert.equal(s.views.length, 2)
  assert.ok(!s.rescanning)
})

test('returning to a similar pose after moving away retriggers a missed gap once', async () => {
  const { s, tick, calls } = setup()
  await tick(incomplete, 6)
  assert.deepEqual(calls, [0])
  s.angularSpeed = 76
  await tick(scene, 4)
  assert.deepEqual(calls, [0])
  s.angularSpeed = 0
  await tick(scene, 5)
  assert.deepEqual(calls, [0, 1])
})

test('the same measured wall projects across sensor shifts, and overlapping frames cover each other', () => {
  const w = 96, h = 72
  function wall(x, y, side) {
    const mm = Buffer.alloc(w * h * 2)
    for (let i = 0; i < w * h; i++)
      if (!side || (i % w < w / 2) === (side === 'left')) mm.writeUInt16LE(2000, 2 * i)
    return grid({ w, h, mm: mm.toString('base64'), k: [80,80,48,36],
      m: [1,0,0,0,0,1,0,0,0,0,1,0,x,y,0,1] })
  }
  const a = wall(0, 0, 'left'), b = wall(0, 0, 'right')
  for (const shift of [-0.32, 0, 0.32]) {
    const live = wall(shift, -0.18)
    assert.equal(checkGap(live, [a], false), 'new')
    assert.equal(checkGap(live, [a, b], false), 'covered')
    assert.equal(checkGap(live, [wall(0, 0)], true), 'covered')
  }
})

test('scattered valid returns do not masquerade as a patch of new detail', () => {
  const { w, h } = scene.depth
  const mm = Buffer.from(scene.depth.mm, 'base64')
  for (let y = 18; y < h - 12; y += 8) {
    for (let x = 23; x < w - 16; x += 8) {
      for (let row = y; row < y + 2; row++) {
        const start = 2 * (row * w + x)
        mm.fill(0, start, start + 4)
      }
    }
  }
  const scattered = grid({ ...scene.depth, mm: mm.toString('base64') })
  assert.equal(checkGap(grid(scene.depth), [scattered], false), 'covered')
  assert.equal(checkGap(grid(scene.depth), [scattered], true), 'covered')
})
