import assert from 'node:assert/strict'
import test from 'node:test'
import { receiver } from '../src/link.js'
import { mapContext } from '../phone/places.js'
import { cellSync } from '../phone/cell-sync.js'
import { aggregate, observe, probeStart, probeFinish } from '../phone/metrics.js'
import { updateRoom, acceptPose } from '../phone/spatial.js'
import { editRoom } from '../phone/edits.js'
import { spotKey, inspectHeat } from '../phone/heat.js'

const path = [{ x: 0.01, z: 0.8 }]
const home = () => ({
  path,
  views: [],
  names: ['Home'],
  rooms: [],
  zones: [],
  floorIds: [],
  observations: [],
  zone: 0,
})
const wall = [
  { x: 0, z: 0 },
  { x: 2, z: 0 },
  { x: 2, z: 2 },
  { x: 0, z: 2 },
]
test('room creation, movement and editing split or recombine a half-meter square without losing probes', () => {
  const s = home()
  for (const x of [-0.1, 0.1]) observe(s, 100, { ms: x < 0 ? 4 : 125 }, { x, z: 1 }, 0)
  assert.equal(s.cells.length, 1)
  updateRoom(s, wall, 'first')
  assert.deepEqual(
    s.cells.map((c) => c.ms),
    [4, 125],
  )
  for (const c of s.cells) assert.equal(inspectHeat(s.cells, 'ms', spotKey(c)).point, c)
  const before = s.cells
  observe(s, 110, { ms: 101 }, { x: 0.08, z: 1 }, 1)
  assert.equal(s.cells[0], before[0])
  assert.equal(before[1].ms, 125)
  assert.equal(s.cells[1].ms, 113)
  const copy = editRoom(
    s,
    1,
    'Kitchen',
    wall.map(({ x, z }) => ({ x: x - 0.3, z })),
  )
  assert.equal(copy.cells.length, 1)
  assert.deepEqual(copy.cells, aggregate(s.observations))
  assert.equal(s.cells.length, 2)
})
test('native probes keep the original pose and quality and ignore a lost tracking interval', () => {
  const s = { ...home(), native: true, tracker: { state: { samples: 0 } } }
  assert.equal(probeStart(s, 1200), null)
  const point = { normal: true, x: 0.3, z: 2, y: 1.5, yaw: 0, tilt: 0 }
  acceptPose(s, point, 1300)
  s.quality = 'minimal'
  const a = probeStart(s, 1310)
  s.quality = 'good'
  acceptPose(s, { ...point, x: 1.8 }, 1470)
  probeFinish(s, a, { ms: 185 })
  assert.equal(s.cells[0].x, 0.3)
  assert.equal(s.cells[0].quality, 0)
  const b = probeStart(s, 1500)
  acceptPose(s, { normal: false }, 1600)
  acceptPose(s, point, 1670)
  assert.equal(probeFinish(s, b, { ms: 220 }), null)
  assert.equal(s.observations.length, 1)
  assert.equal(probeStart(s, 2800), null)
})
test('delta updates preserve 8000 measured spots through a revisit, dropped reply, stale packet and rollover', () => {
  const s = home(),
    sync = cellSync(),
    hub = receiver()
  const session = '1'.repeat(32)
  let at = 12000
  const packet = (context) => ({
    type: 'point',
    session,
    source: 'steps',
    at: ++at,
    x: 0,
    z: 0,
    seg: 0,
    context,
  })
  const commit = (snapshot, n) => {
    const context = sync.encode(snapshot)
    assert.equal(context.cells.length, n)
    const ack = hub.accept(packet(context), at)
    assert.ok(ack)
    sync.received(snapshot, ack)
    assert.deepEqual(JSON.parse(JSON.stringify(hub.read(at).context.cells)), snapshot.cells)
  }
  for (let i = 0; i < 7999; i++) s.observations.push({ x: i % 100, z: Math.floor(i / 100), ms: 14 })
  observe(s, 100, { ms: 200 }, { x: 99, z: 79 }, 0)
  const initial = mapContext(s)
  commit(initial, 8000)
  const old = hub.read(at)
  commit(initial, 0)
  // Mutate a middle cell, without changing either end.
  s.observations.splice(-2)
  observe(s, 200, { ms: 30 }, { x: 4, z: 1 }, 0)
  const shorter = mapContext(s)
  commit(shorter, 7998)
  observe(s, 201, { ms: 31 }, { x: 4, z: 1 }, 0)
  commit(mapContext(s), 1)
  assert.equal(old.context.cells[104].ms, 14)
  const stale = sync.encode(mapContext(s))
  assert.ok(hub.accept(packet(stale), at))
  for (const patch of [stale.patch, { base: at, start: -1 }, { base: at, start: 8000 }]) {
    assert.equal(hub.accept(packet({ ...stale, patch }), at), null)
  }
  sync.received()
  commit(mapContext(s), 7998)
  observe(s, 202, { ms: 100 }, { x: 99, z: 79 }, 0)
  commit(mapContext(s), 7998)
  assert.deepEqual(s.cells, aggregate(s.observations))
  assert.equal(hub.accept(packet({ ...initial, cells: [...initial.cells, initial.cells[0]] }), at), null)
})
