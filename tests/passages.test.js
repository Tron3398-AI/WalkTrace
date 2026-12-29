import test from 'node:test'
import assert from 'node:assert/strict'
import { clearOfWalls } from '../src/core.js'
import { receiver } from '../src/link.js'
import { spotPlan } from '../src/spots.js'
import { modelStream } from '../phone/model-stream.js'
import { confirm, mapContext } from '../phone/places.js'
import { crossings, displayPath, wallsFor } from '../phone/passages.js'
import { roomAt } from '../phone/polygon.js'
import { acceptPose, inRoom, matchLabel } from '../phone/spatial.js'
import { followFix } from '../phone/alignment.js'
import { aggregate } from '../phone/metrics.js'
import { editRoom } from '../phone/edits.js'
import { describeCell, roomHeat } from '../phone/heat.js'

const pos = (x, z = 2) => ({ x, z })
const room = (x, right) => [pos(x, 0), pos(right, 0), pos(right, 4), pos(x, 4)]
function walk() {
  return {
    native: true,
    rooms: [room(0, 4), room(4.1, 8)],
    zones: [1, 2],
    names: ['Home', 'Kitchen', 'Office'],
    path: [pos(3.5), pos(4.6)],
    views: [
      { ...pos(3.5), zone: 1 },
      { ...pos(4.6), zone: 2 },
    ],
  }
}

function receive(data, context, fix) {
  const state = receiver()
  const packet = {
    session: 'a'.repeat(32),
    at: 10000,
    type: 'point',
    source: fix ? 'visual' : 'camera',
    seg: 0,
    ...pos(4.05),
    rooms: data.rooms,
    context,
  }
  if (!state.accept(JSON.parse(JSON.stringify(packet)), 10000)) return null
  return state.read(10000).context
}

test('a walked threshold opens both walls and retracing it does not erase the jambs', () => {
  const { rooms, path } = walk()
  const initial = crossings(rooms, path)
  assert.equal(initial.length, 2)
  assert.deepEqual(
    initial.map((d) => [d.room, d.edge]),
    [
      [0, 1],
      [1, 3],
    ],
  )
  path.push(pos(3.6, 2.35), pos(4.6, 2.42))
  assert.deepEqual(crossings(rooms, path), initial)
  const walls = wallsFor(rooms, path)
  for (let x = 3.5; x < 4.6; x += 0.05) assert.ok(clearOfWalls(pos(x), walls))
  assert.equal(clearOfWalls(pos(4, 2.7), walls), false)
  assert.equal(clearOfWalls(pos(4, 2), wallsFor(rooms, [], initial.slice(0, 1), true)), false)
  assert.ok(clearOfWalls(pos(4, 2), wallsFor(rooms, [], [{ ...pos(4), width: 1 }])))
  path.push(pos(3.4, 3.6), pos(4.6, 3.6))
  assert.ok(crossings(rooms, path).length > initial.length)
  rooms[1] = room(5, 8)
  assert.ok(crossings(rooms, path).every((d) => d.room === 0))
})

test('no openings from tracking resets, big jumps, grazing a wall or clipping a corner', () => {
  const { rooms } = walk()
  for (const path of [
    [pos(3.6), { ...pos(4.5), seg: 1 }],
    [pos(2.6), pos(5)],
    [pos(3.9), pos(4.04), pos(3.93), pos(3.6)],
    [pos(3.5, 0.07), pos(4.6, 0.07)],
    [pos(3.5), pos(4), pos(3.7)],
  ])
    assert.deepEqual(crossings(rooms, path), [])
  const turn = ({ x, z }) => ({ x: (x - z) * Math.SQRT1_2, z: (x + z) * Math.SQRT1_2 })
  const tilted = rooms.map((poly) => poly.map(turn))
  const path = [pos(3.6), pos(3.95), pos(4.06), pos(4.3)].map(turn)
  assert.equal(crossings(tilted, path).length, 2)
  assert.ok(clearOfWalls(turn(pos(4)), wallsFor(tilted, path)))
})

test('AR loss, silent interruption or teleport splits both the trail and landmark evidence', () => {
  const pose = (x) => ({ ...pos(x), normal: true, y: 1.4, yaw: 0, tilt: 0 })
  for (const pause of ['lost', 'jump', 'silent', 'none']) {
    const s = { ...walk(), path: [pos(0)], tracker: { state: { samples: 0 } } }
    acceptPose(s, pose(3.5), 100)
    if (pause === 'lost') acceptPose(s, { normal: false }, 250)
    acceptPose(s, pose(pause === 'jump' ? 6.5 : 4.6), pause === 'silent' ? 2400 : 400)
    assert.equal(spotPlan(s).runs.length, pause === 'none' ? 1 : 2)
    assert.equal(crossings(s.rooms, s.path).length, pause === 'none' ? 2 : 0)
  }
  const s = { ...walk(), lookup: true, tracker: { state: { samples: 0 } }, recent: [{}] }
  acceptPose(s, pose(1), 50)
  s.guess = 1
  acceptPose(s, pose(1), 1800)
  assert.equal(s.trackingEpoch, 1)
  assert.deepEqual(s.recent, [])
  assert.equal(s.guess, null)
})

test('the phone renderer and Mac preserve short detours, openings and breaks in a long walk', () => {
  const map = walk()
  const path = Array.from({ length: 2700 }, (_, i) => pos(3.5, 2 + 0.3 * Math.sin(i / 12)))
  path.splice(1201, 5, pos(3.5), pos(4.05), pos(4.6), pos(4), pos(3.5))
  path.push({ ...pos(4.8, 3), seg: 1 }, { ...pos(5.1, 3), seg: 1 })
  map.path = path
  const summary = displayPath(path)
  assert.ok(summary.length <= 181)
  for (const i of [0, 1203, 2699, 2700, 2701]) assert.ok(summary.includes(path[i]))
  const context = receive(map, mapContext(map))
  assert.equal(context.path.at(-1).seg, 1)
  assert.equal(context.doorsResolved, true)
  assert.equal(context.doors.length, 2)
  const walls = wallsFor(map.rooms, context.path, context.doors, context.doorsResolved)
  assert.ok(clearOfWalls(pos(4), walls))
  assert.equal(clearOfWalls(pos(4, 3), walls), false)
  let sent
  const stream = modelStream((json) => {
    sent = JSON.parse(json)
  })
  stream.message('ready')
  stream.update(map, null, false)
  assert.equal(sent.path.length, summary.length)
  assert.deepEqual(sent.doors, context.doors)
  assert.equal(sent.doorsResolved, true)
  assert.equal(spotPlan(sent).runs.length, 2)
  assert.equal(spotPlan(sent).walls.length, walls.length)
  path.push({ ...pos(6), seg: 1 })
  assert.equal(displayPath(path).at(-1), path.at(-1))
})

test('receiver rejects malformed opening or path data and keeps legacy paths readable', () => {
  const map = walk()
  for (const damage of [
    (c) => (c.doors[0].room = 2),
    (c) => (c.doors[0].edge = 4),
    (c) => (c.doors[0].room = -1),
    (c) => delete c.doors[0].edge,
    (c) => (c.doorsResolved = 'yes'),
    (c) => delete c.doors,
    (c) => (c.path[0].seg = -1),
    (c) => (c.path[0].seg = 0.9),
  ]) {
    const c = mapContext(map)
    damage(c)
    assert.equal(receive(map, c), null)
  }
  const c = mapContext(map)
  delete c.doorsResolved
  delete c.doors
  assert.deepEqual(receive(map, c).path, map.path)
})

test('two strong fits may agree across a walked doorway, weak or conflicting evidence must wait', () => {
  const map = walk(),
    pose = { ...pos(0, 0), yaw: 0 }
  const fit = (index, extra = {}) => ({
    index,
    inliers: 24,
    adjusted: { ...pos(4.05), support: 18, rotation: 0, ...extra },
  })
  const first = confirm(map.views, null, fit(0), pose, map).candidate
  const resolve = (second = fit(1), data = map, origin = pose) =>
    confirm(data.views, first, second, origin, data).fix
  const fix = resolve()
  assert.equal(fix.aligned, true)
  assert.equal(fix.zone, 0)
  assert.equal(fix.x, 4.05)
  assert.equal(matchLabel(map, fix, fix.index), 'Doorway · Kitchen / Office')
  assert.equal(receive(map, mapContext(map, true, fix), fix).matchLabel, 'Doorway · Kitchen / Office')
  assert.doesNotMatch(matchLabel(map, pos(4.05), 1), /Doorway/)
  for (const second of [
    fit(1, { support: 11 }),
    fit(1, { rotation: 0.15 }),
    fit(1, { x: 4.26 }),
    { index: 1, inliers: 30 },
  ])
    assert.equal(resolve(second), undefined)
  assert.equal(resolve(fit(1), map, { ...pose, x: 0.25 }), undefined)
  assert.equal(resolve(fit(1), { ...map, path: [pos(3.5)] }), undefined)
  assert.equal(resolve(fit(1), { ...map, path: [pos(3.5, 3), pos(4.5, 3)] }), undefined)
  assert.equal(resolve(fit(1), { ...map, zones: [2, 1] }), undefined)
  assert.equal(confirm(map.views, first, fit(1), pose).fix, undefined)
  const s = { ...map, anchor: { pose, fix, at: 1000 }, nativePose: { ...pose, x: 0.68, at: 1420 } }
  followFix(s, 1500)
  assert.equal(s.fix.zone, 2)
  assert.equal(matchLabel(map, s.fix, s.fix.index), 'Near Office')
  assert.equal(matchLabel(map, pos(6, -0.1), 0), 'Closest room · Office')
})

test('overlap assignment is consistent in Track me, room edits, spot selection and heat readings', () => {
  const map = walk()
  const p = { ...pos(3.87), zone: 1, ms: 42 }
  map.views = [p]
  map.observations = [p]
  map.surfaces = [p]
  const changed = editRoom(map, 2, 'Office', room(3.55, 8))
  assert.equal(roomAt(changed.rooms, p), 1)
  assert.equal(roomAt(changed.rooms.slice().reverse(), p), 0)
  inRoom(changed, p)
  assert.equal(changed.zone, 2)
  for (const rows of [changed.views, changed.observations, changed.surfaces])
    assert.equal(rows[0].zone, 2)
  assert.equal(map.views[0].zone, 1)
  assert.equal(matchLabel(changed, p, 0), 'Near Office')
  assert.equal(spotPlan(changed).spots[0].name, 'Office')
  assert.match(describeCell(changed.cells[0], 'ms', changed), /Office/)
  assert.match(roomHeat(changed, 'ms')[1].label, /42/)
  assert.equal(aggregate([p, { ...p, x: 3.72 }], changed.rooms).length, 2)
})

test('two fits from one shutter never count as two observations or excuse a room conflict', () => {
  const map = walk(),
    pose = { ...pos(0, 0), yaw: 0 }
  const hit = (index, extra = {}) => ({
    index,
    inliers: 21,
    adjusted: { ...pos(4.05), rotation: 0, support: 20, ...extra },
  })
  const query = (right = hit(1), data = map, previous = null) =>
    confirm(map.views, previous, { reason: 'ambiguous', threshold: [hit(0), right] }, pose, data)
  const levels = (y) =>
    confirm(map.views, null, {
      reason: 'ambiguous',
      threshold: [hit(0, { y: 1.45 }), hit(1, { y })],
    }, { ...pose, y: 1.25 }, map)
  assert.equal(levels(1.55).candidate.adjusted.y, 1.5)
  assert.equal(levels(1.65).reason, 'ambiguous')
  const first = query()
  assert.equal(first.reason, 'checking')
  assert.equal(first.fix, undefined)
  assert.equal(query(hit(1), map, first.candidate).fix.x, 4.05)
  assert.equal(query(hit(1), { ...map, path: [] }, first.candidate).reason, 'ambiguous')
  assert.equal(query(hit(1), { ...map, path: [pos(3), { ...pos(4.5), seg: 1 }] }).reason, 'ambiguous')
  for (const right of [
    hit(0),
    hit(1, { support: 15 }),
    hit(1, { x: 3.8 }),
    hit(1, { rotation: 0.1 }),
    hit(1, { z: NaN }),
  ]) {
    assert.deepEqual(query(right, map, first.candidate), { reason: 'ambiguous' })
  }
  assert.equal(confirm(map.views, first.candidate, hit(0, { support: 10 }), pose, map).fix, undefined)
  assert.equal(confirm(map.views, first.candidate, { index: 0, inliers: 22 }, pose, map).fix, undefined)
})

test('an interrupted startup preserves the first real crossing and a later jump clears a return fix', () => {
  const s = { ...walk(), path: [pos(0)], tracker: { state: { samples: 0 } } }
  const frame = (x) => ({ ...pos(x), normal: true, y: 1.4, yaw: 0, tilt: 0 })
  acceptPose(s, { normal: false }, 0)
  acceptPose(s, frame(3.7), 100)
  acceptPose(s, frame(4.4), 250)
  assert.equal(s.path[0].seg, s.path[1].seg)
  assert.equal(crossings(s.rooms, s.path).length, 2)
  const prior = s.trackingEpoch
  s.lookup = true
  s.fix = pos(4)
  s.recent = [{ ms: 17 }]
  s.guess = 2
  acceptPose(s, frame(7.5), 300)
  assert.equal(s.trackingEpoch, prior + 1)
  assert.deepEqual(s.recent, [])
  assert.equal(s.fix, null)
  assert.equal(s.guess, null)
  assert.equal(s.path.length, 2)
})
