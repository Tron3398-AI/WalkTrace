import test from 'node:test'
import assert from 'node:assert/strict'
import { features, identify, visualSession } from '../hub/vision.mjs'
import { hasNearbyDepth } from '../phone/depth-area.js'
import { visualLoop } from '../phone/visual.js'
import { pair, pack, unpack } from '../src/link.js'
import { depthScene } from './depth-scene.js'

const start = { x: 0, z: 0, y: 1.35, roll: Math.PI / 2, yaw: 0, tilt: 0 }
const opts = { width: 640, noise: 0.035, drop: 0.16 }
const views = [
  {}, { x: 0.13, tilt: -0.37 }, { x: -0.09, tilt: 0.38 },
  { x: -1.12, yaw: 0.28 }, { x: 1.16, yaw: -0.23 },
].map((change, light) => {
  const p = { ...start, ...change }
  const f = depthScene(117, p, { ...opts, light })
  return { ...p, zone: 1, features: features(f.photo), depth: light ? f.depth : undefined }
})
const origin = { ...start, yaw: 1.58 }
const shutter = (light) => depthScene(117, { ...start, x: 0.2 }, { ...opts, light, origin })

test('a photo near measured views can locate the new camera without borrowing a different room', () => {
  const f = shutter(5)
  const q = features(f.photo)
  assert.equal(identify(q, views).index, 0)
  const hit = identify(q, views, f.depth)
  assert.ok(views[hit.index].depth)
  assert.ok(Math.hypot(hit.adjusted.x - 0.2, hit.adjusted.z) < 0.03)
  const empty = { ...f.depth, mm: Buffer.alloc(2 * f.depth.w * f.depth.h).toString('base64') }
  assert.equal(identify(q, views, empty).reason, 'ambiguous')
  for (const x of [0.1, 5]) {
    const rival = { ...views[0], x, zone: 2 }
    assert.equal(identify(q, [...views, rival], f.depth).reason, 'ambiguous')
  }
  const otherRoom = views.map((v, i) => i === hit.index ? { ...v, zone: 2 } : v)
  assert.equal(identify(q, otherRoom, f.depth).reason, 'ambiguous')
})

test('only a local depth view in the same zone requires a depth return', () => {
  const ref = views[0]
  const nearby = { ...views[1], x: 1.7 }
  assert.ok(hasNearbyDepth([ref, nearby], ref))
  assert.ok(!hasNearbyDepth(views, undefined))
  for (const v of [ref, { ...nearby, x: 1.701 }, { ...nearby, x: 0, zone: 2 }])
    assert.ok(!hasNearbyDepth([ref, v], ref))
})

async function returning(library) {
  const { key } = await pair('10.0.0.2/' + '7'.repeat(32))
  const server = visualSession()
  let at = 5000, serial = 0, frame
  const channel = {
    async view(action, payload) {
      const request = { ...payload, session: 'f'.repeat(32), action, at, nonce: String(++serial).padStart(32, '0') }
      const reply = server.accept(await unpack(key, await pack(key, request), 2400000), at)
      return unpack(key, await pack(key, reply), 2400000)
    },
  }
  const state = {
    native: true, ready: true, lookup: true, zone: 0, views: library, rooms: [], surfaces: [],
    path: [start], tracker: { state: { yaw: 0, at } }, speed: 0, angularSpeed: 0,
  }
  const loop = visualLoop(state, channel, () => frame, () => {}, () => at)
  return async (light, withDepth) => {
    at += 1000
    state.nativePose = { ...origin, at }
    frame = { ...shutter(light), frameTime: at / 1000 }
    if (!withDepth) delete frame.depth
    await loop.tick()
    return state
  }
}

test('encrypted lookup needs two fresh measured views after each LiDAR dropout', async () => {
  const tick = await returning(views)
  for (let pass = 0; pass < 2; pass++) {
    for (const light of [5, 8]) {
      const waiting = await tick(light, false)
      assert.equal(waiting.reason, 'depth')
      assert.ok(!waiting.fix && !waiting.anchor)
    }
    assert.equal((await tick(5, true)).reason, 'checking')
    const { fix } = await tick(8, true)
    assert.ok(fix?.aligned)
    assert.equal(fix.zone, 1)
    assert.ok(Math.hypot(fix.x - 0.2, fix.z) < 0.03)
  }
})

test('camera-only areas still show the closest view after two encrypted checks', async () => {
  for (const withDepth of [false, true]) {
    const tick = await returning([views[0]])
    assert.equal((await tick(5, withDepth)).reason, 'checking')
    const { fix } = await tick(8, withDepth)
    assert.equal(fix?.index, 0)
    assert.ok(!fix.aligned)
  }
})
