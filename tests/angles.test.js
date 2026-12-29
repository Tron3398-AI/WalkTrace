import test from 'node:test'
import assert from 'node:assert/strict'
import { guidanceAngles, nextAngle, turnHint, turnRemaining } from '../phone/angles.js'
import { mapContext } from '../phone/places.js'
import { receiver } from '../src/link.js'
import { visualLoop } from '../phone/visual.js'
const pose = (degrees) => ({
  x: 0,
  z: 0,
  yaw: Math.atan2(Math.sin((degrees * Math.PI) / 180), Math.cos((degrees * Math.PI) / 180)),
  y: 1.35,
  tilt: 0,
})
function setup() {
  return {
    native: true,
    lookup: true,
    ready: true,
    tracker: { state: {} },
    path: [{ x: 2, z: 2 }],
    views: [{ x: 2, z: 2, yaw: 0, zone: 0 }],
    names: ['Home'],
    nativePose: pose(173),
  }
}
test('turn instructions wrap across north and never supply an estimate or a map heading', () => {
  const s = setup(),
    hub = receiver()
  const miss = (angle, reason = 'unfamiliar') => {
    s.nativePose = pose(angle)
    s.reason = reason
    s.search = nextAngle(s.search, s.nativePose, reason)
    return turnRemaining(s)
  }
  assert.equal(miss(173), 0)
  assert.equal(miss(173), 20)
  assert.equal(miss(-178), 11)
  assert.equal(miss(-167), 0)
  assert.equal(miss(-167, 'checking'), 0)
  assert.equal(miss(-167, 'ambiguous'), -40)
  assert.match(turnHint(turnRemaining(s)), /40° left/)
  const context = mapContext(s, true, null, 'ambiguous')
  const msg = { type: 'point', session: 'd'.repeat(32), at: 10000, source: 'visual', seg: 0, context }
  for (const turn of [76, -77, 2.3, 'hold', null])
    assert.equal(hub.accept({ ...msg, context: { ...context, turn } }, 10000), null)
  assert.ok(hub.accept(msg, 10000))
  const live = hub.read(10000)
  assert.equal(live.context.turn, -40)
  assert.equal(live.context.match, -1)
  assert.equal(live.context.heading, undefined)
  assert.deepEqual(live.points, [])
  assert.equal(hub.read(13500).context.turn, undefined)
  assert.equal(miss(153), 0)
  assert.equal(miss(153), undefined)
  assert.equal(turnHint(turnRemaining(s)), '')
  assert.equal(miss(153, ''), undefined)
  assert.equal(s.search, null)
})
test('only fresh camera responses advance a stationary search, and tracking loss resets it', async () => {
  const s = setup()
  let t = 9000
  const channel = {
    view: async (action) => (action === 'open' ? { loaded: 1 } : { reason: 'ambiguous' }),
  }
  const loop = visualLoop(
    s,
    channel,
    async () => ({ photo: '/9j/a', pose: s.nativePose }),
    () => {},
    () => t,
  )
  await loop.tick()
  assert.equal(turnRemaining(s), 0)
  await loop.tick()
  assert.equal(turnRemaining(s), 0)
  t += 900
  await loop.tick()
  assert.equal(turnRemaining(s), 20)
  for (const override of [
    { native: false },
    { lost: true },
    { fix: {} },
    { reason: 'offline' },
    { nativePose: { ...pose(173), x: 1 } },
  ])
    assert.equal(turnRemaining({ ...s, ...override }), undefined)
  s.lost = true
  s.trackingEpoch = 1
  await loop.tick()
  assert.equal(s.search, null)
  assert.equal(s.fix, null)
  loop.stop()
})

test('vertical guidance uses saved depth tilts, follows the phone and never supplies a location', () => {
  const s = setup()
  const radians = Math.PI / 180
  s.views = [-3, 7, 66].map((tilt) => ({ ...s.views[0], depth: {}, tilt: tilt * radians }))
  s.views.push({ ...s.views[0], depth: undefined, tilt: -0.5 })
  function read(tilt, reason = 'unfamiliar') {
    s.nativePose = { ...pose(173), tilt: tilt * radians }
    s.reason = reason
    s.search = nextAngle(s.search, s.nativePose, reason, s.views)
    return guidanceAngles(s)
  }
  assert.deepEqual(read(32), { turn: 0 })
  assert.deepEqual(read(32), { tiltBy: -30 })
  assert.match(turnHint(undefined, -30), /30° up/)
  const hub = receiver()
  const context = mapContext(s, true, null, s.reason)
  assert.equal(context.tiltBy, -30)
  assert.equal(context.turn, undefined)
  const msg = { type: 'point', session: 'a'.repeat(32), at: 10000, source: 'visual', seg: 0, context }
  for (const change of [
    { turn: 0 }, { match: 0 }, { lookup: false }, { tiltBy: 0 }, { tiltBy: -121 },
    { tiltBy: 3.5 }, { tiltBy: 121 }, { tiltBy: 'up' }, { tiltBy: null },
  ]) assert.equal(hub.accept({ ...msg, context: { ...context, ...change } }, 10000), null)
  assert.ok(hub.accept(msg, 10000))
  const live = hub.read(10000)
  assert.deepEqual(live.points, [])
  assert.equal(live.context.tiltBy, -30)
  assert.equal(live.context.match, -1)
  assert.equal(live.context.heading, undefined)
  assert.equal(live.context.lens, undefined)
  assert.equal(hub.read(13500).context.tiltBy, undefined)
  for (const override of [
    { fix: {} }, { lost: true }, { native: false }, { lookup: false }, { reason: 'offline' },
    { nativePose: { ...pose(173), x: 1 } }, { nativePose: { ...pose(173), tilt: NaN } },
  ]) assert.deepEqual(guidanceAngles({ ...s, ...override }), {})
  assert.deepEqual(read(18), { tiltBy: -16 })
  assert.deepEqual(read(7), { turn: 0 })
  assert.deepEqual(read(6), { turn: 20 })
  s.search = null
  read(-22)
  assert.deepEqual(read(-22), { tiltBy: 24 })
  assert.match(turnHint(undefined, 24), /24° down/)
  assert.deepEqual(read(-22, 'checking'), { turn: 0 })
  assert.equal(read(-22, 'offline').tiltBy, undefined)
  assert.equal(s.search, null)
})

test('a missed tilt cue times out, and absent, extreme or split scan angles retain horizontal search', () => {
  const s = setup()
  const p = { ...pose(173), tilt: 0.5 }
  const next = (guide, views) => nextAngle(guide, p, 'ambiguous', views)
  const cues = (search) => guidanceAngles({ ...s, nativePose: p, search, reason: 'ambiguous' })
  for (const tilts of [[], [0], [1, -1], [-0.4, 0.4], [null, null], [0.5, 0.4]]) {
    const views = tilts.map((tilt) => ({ depth: {}, tilt }))
    assert.deepEqual(cues(next(next(null, views), views)), { turn: 20 })
  }
  let guide
  const views = [0, 0.04].map((tilt) => ({ depth: {}, tilt }))
  for (let i = 0; i < 5; i++) guide = next(guide, views)
  assert.ok(cues(guide).tiltBy < 0)
  assert.deepEqual(cues(next(guide, views)), { turn: 20 })
})
