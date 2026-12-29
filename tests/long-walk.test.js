import test from 'node:test'
import assert from 'node:assert/strict'
import { features, visualSession } from '../hub/vision.mjs'
import { scanReadout } from '../hub/dashboard.js'
import { mapCapacity, referenceBatch } from '../phone/capacity.js'
import { mapContext } from '../phone/places.js'
import { visualLoop } from '../phone/visual.js'
import { guidance } from '../phone/metrics.js'
import { sharePreview } from '../phone/preview.js'
import { pack, pair, unpack, receiver } from '../src/link.js'
import { savedScan } from '../src/saved.js'
import { validate } from '../src/core.js'
import { capture, target, views } from './revisit.js'
import { picture } from './scene.js'

const session = 'd'.repeat(32)
const now = 5000
const noop = () => {}
function walk() {
  return {
    native: true,
    ready: true,
    depthReady: true,
    zone: 0,
    path: [{ x: 0, z: 0 }],
    rooms: [],
    views: [],
    surfaces: [],
    names: ['Home', 'Study', 'Hall', 'Office'],
    tracker: { state: { yaw: 0, at: now } },
  }
}

function link() {
  const server = visualSession()
  let count = 0
  const message = (action, extra, at = now) => ({
    session,
    action,
    at,
    nonce: String(++count).padStart(32, '0'),
    ...extra,
  })
  const view = (action, extra, at) => server.accept(message(action, extra, at), at ?? now)
  return { server, message, view }
}

test('a partial library cannot locate, mix retries or outlive its upload session', () => {
  const { view } = link()
  const ref = { x: 0, z: 0, zone: 1, features: 'a'.repeat(15360) }
  const refs = Array(referenceBatch).fill(ref)
  const total = mapCapacity
  for (const invalid of [total + 1, 95, 98.5, null])
    assert.throws(() => view('open', { refs, total: invalid }))
  const old = view('open', { refs, total })
  const result = view('open', { refs, total })
  assert.equal(result.loaded, referenceBatch)
  assert.equal(result.total, total)
  const rest = { start: result.nonce, refs: refs.slice(0, total - referenceBatch) }
  assert.throws(() => view('extend', { ...rest, start: old.nonce }))
  assert.throws(() => view('extend', { ...rest, session: 'b'.repeat(32) }))
  assert.throws(() => view('extend', { ...rest, refs: rest.refs.slice(1) }))
  assert.throws(() => view('extend', { ...rest, refs: [...rest.refs, ref] }))
  assert.equal(view('locate', {}).reason, 'incomplete')
  assert.equal(view('tiles', { tiles: [] }).reason, 'incomplete')
  assert.equal(view('extend', rest).loaded, total)
  assert.throws(() => view('extend', rest))
  const again = view('open', { refs, total })
  view('close')
  assert.throws(() => view('extend', { ...rest, start: again.nonce }))
  const last = view('open', { refs, total })
  assert.throws(() => view('extend', { ...rest, start: last.nonce }, now + 61000))
  assert.equal(view('locate', {}, now + 61000).reason, 'expired')
})

test('an encrypted return finds the last landmark with two shutters and checks both batches for aliases', async () => {
  const { key } = await pair('10.0.0.2/' + '7'.repeat(32))
  const { message, server } = link()
  const missing = features(picture(610))
  const fillers = Array.from({ length: mapCapacity - views.length }, (_, i) => ({
    x: -12 - i,
    z: 0,
    zone: 2,
    features: missing,
  }))
  const state = { ...walk(), lookup: true, views: fillers.concat(views), speed: 0, angularSpeed: 0 }
  const frames = [capture(10), capture(15)]
  const actions = []
  let time = now
  const channel = {
    async view(action, payload) {
      const body = await pack(key, message(action, payload, time))
      assert.ok(body.length < 2400000)
      const request = await unpack(key, body, 2400000)
      assert.equal(request.frameTime, undefined)
      actions.push(action)
      const reply = server.accept(request, time)
      return unpack(key, await pack(key, reply), 2400000)
    },
  }
  const loop = visualLoop(
    state,
    channel,
    () => ({ ...frames.shift(), frameTime: time / 1000 }),
    noop,
    () => time,
  )
  await loop.tick()
  assert.deepEqual(actions, ['open', 'extend', 'tiles', 'locate'])
  assert.equal(state.reason, 'checking')
  assert.ok(!state.fix)
  for (let i = 1; i <= 3; i++) {
    time += 180
    await loop.tick()
    if (i < 3) assert.ok(!state.fix)
  }
  assert.equal(state.fix?.index, mapCapacity - 1)
  assert.equal(state.fix.zone, 3)
  assert.ok(state.fix.aligned)
  assert.ok(Math.hypot(state.fix.x - target.x - 12, state.fix.z - target.z + 4) < 0.03)
  loop.stop()

  const ambiguous = { ...walk(), lookup: true, views: [...state.views] }
  ambiguous.views[0] = { ...views[2], zone: 1, x: 75 }
  const retry = visualLoop(
    ambiguous,
    channel,
    () => capture(15),
    noop,
    () => time,
  )
  for (let i = 0; i < 2; i++) {
    time += 1000
    await retry.tick()
    assert.equal(ambiguous.reason, 'ambiguous')
    assert.ok(!ambiguous.fix)
  }
})

test('a legacy hub never receives a lookup with only the first batch of a larger map', async () => {
  const state = { ...walk(), lookup: true, views: Array(referenceBatch + 1).fill(views[0]) }
  const actions = []
  const channel = {
    view(action, payload) {
      assert.equal(payload.frameTime, undefined)
      actions.push(action)
      return { loaded: payload.refs.length }
    },
  }
  let time = now
  const loop = visualLoop(state, channel, noop, noop, () => time)
  await loop.tick()
  time += 1000
  await loop.tick()
  assert.deepEqual(actions, ['open'])
  assert.equal(state.reason, 'upgrade')
  assert.ok(!state.fix)
})

test('surface and landmark limits are independent during a walk and on both displays', async () => {
  const shot = { photo: '/9j/mock', pose: { x: 3, y: 1.35, z: 4, yaw: 1, tilt: 0 } }
  const old = { x: 0, z: 0, yaw: 0, tilt: 0, zone: 0 }
  for (const capacity of [referenceBatch, mapCapacity]) {
    for (const full of ['views', 'surfaces']) {
      const state = walk()
      let taken = 0
      const channel = {
        view(action, body) {
          assert.equal(action, 'learn')
          if (taken === 2) assert.equal(body.index, full === 'surfaces' ? null : capacity - 1)
          return {
            cloud: body.index === null ? '' : 'a'.repeat(12),
            count: 44,
            features: 'features',
            ...(capacity === mapCapacity ? { capacity } : {}),
          }
        },
      }
      let time = now
      const loop = visualLoop(
        state,
        channel,
        () => {
          taken++
          return shot
        },
        noop,
        () => time,
      )
      await loop.tick()
      assert.equal(state.capacity, capacity)
      for (const name of ['views', 'surfaces'])
        state[name] = Array(name === full ? capacity : capacity - 1).fill(old)
      const hint = guidance(state, time)
      assert.match(hint, full === 'views' ? /Views full.*3D/ : /3D full.*views/)
      const receiverState = receiver()
      const packet = {
        session,
        type: 'point',
        source: 'camera',
        x: 0,
        z: 0,
        seg: 0,
        at: time,
        context: mapContext(state),
        motion: { steps: 1, active: true, scanning: true, yaw: 0 },
      }
      assert.ok(receiverState.accept(packet, time))
      const display = receiverState.read(time)
      assert.equal(scanReadout()({ ...display, surfaces: state.surfaces.length }).guide, hint)
      state.nativePose = shot.pose
      time += 500
      await loop.tick()
      assert.equal(state.views.length, capacity)
      assert.equal(state.surfaces.length, capacity)
      assert.match(guidance(state, time), /3D and views full/)
      time += 500
      state.nativePose = { ...shot.pose, x: 20 }
      await loop.tick()
      assert.equal(taken, 2)
      assert.equal(state.views[0], old)
      assert.equal(state.surfaces[0], old)
    }
  }
})

test('a full saved model survives preview, position validation and export without recognition data', async () => {
  const { server, view } = link()
  const state = walk()
  const point = { x: 1.12345678901234, z: -3.12345678901234 }
  state.surfaces = Array.from({ length: mapCapacity }, (_, i) => ({
    ...point,
    y: 1.345678912345678,
    yaw: 1.912345678912345,
    tilt: -0.123456789012345,
    zone: 1,
    count: 6300,
    cloud: String(i).padStart(12, '0'),
  }))
  state.views = state.surfaces.map((t) => ({ ...t, features: 'private' }))
  state.path = Array.from({ length: 185 }, (_, i) => ({ ...point, x: 0.56 * i, seg: i }))
  state.cells = Array.from({ length: 240 }, (_, i) => ({
    ...point,
    x: point.x + i,
    n: 11,
    ms: 12.12345678912345,
    jitter: 1.123456789012345,
    loss: 1,
    dbm: -57,
    quality: 2,
  }))
  state.latency = Array(120).fill({ ...point, ms: 3.12456789123456 })
  const { key } = await pair('10.0.0.2/' + '7'.repeat(32))
  const route = receiver()
  const send = async (_, rooms, seg, motion, context) => {
    const packet = {
      type: 'point',
      session,
      source: 'preview',
      at: now,
      rooms,
      seg,
      motion,
      context,
    }
    const bytes = await pack(key, packet)
    assert.ok(bytes.length < 144000)
    assert.ok(route.accept(await unpack(key, bytes, 144000), now))
  }
  await sharePreview(state, { send, view }, () => true, noop, noop)
  assert.equal(server.summary(session).surfaces, mapCapacity)
  const { tiles } = server.geometry(session, now)
  assert.deepEqual(
    tiles,
    state.surfaces.map((t) => t.cloud),
  )
  const preview = route.read(now)
  assert.equal(preview.context.expected, mapCapacity)
  const scan = savedScan(preview.context, [])
  assert.equal(scan.views.length, mapCapacity)
  assert.doesNotMatch(JSON.stringify(scan), /private|cloud|features/)
  const file = {
    version: 1,
    source: 'camera',
    name: 'Home',
    date: now,
    scan,
    tiles,
    rooms: [],
    samples: [],
    walls: [],
    frames: [],
    planes: [],
    events: [],
    points: [{ ...point, y: 1, yaw: 0, seg: 0, t: 0 }],
  }
  validate(file)
  assert.throws(() => validate({ ...file, tiles: [...tiles, tiles[0]] }))
  assert.throws(() =>
    validate({ ...file, scan: { ...scan, views: [...scan.views, scan.views[0]] } }),
  )
  assert.throws(() => view('tiles', { tiles: [{ index: mapCapacity, cloud: tiles[0] }] }))
  assert.throws(() => view('preview', { session: 'b'.repeat(32), count: mapCapacity + 1 }))
})
