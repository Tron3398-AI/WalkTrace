import assert from 'node:assert/strict'
import test from 'node:test'
import { modelStream } from '../phone/model-stream.js'
const rows = Array.from({ length: 144 }, (_, i) => ({
  x: i,
  z: 3,
  yaw: 1,
  count: 4200,
  cloud: 'surface-' + i,
}))
function session() {
  const packets = []
  const stream = modelStream((description, packet) =>
    packets.push({ ...JSON.parse(description), ...packet }),
  )
  const saved = {
    path: [{ x: 0, z: 0 }],
    views: [],
    rooms: [],
    names: ['Home'],
    native: true,
    surfaces: rows,
    file: 'home',
  }
  return { packets, stream, saved }
}
test('a full saved map opens at a recorded pose and streams only after the viewer draws', () => {
  const { packets, stream, saved } = session()
  stream.update(saved, null, true)
  assert.equal(packets.length, 0)
  stream.message('ready')
  assert.equal(packets.length, 1)
  assert.equal(packets[0].enter, true)
  assert.equal(packets[0].total, 144)
  assert.equal(packets[0].views.length, 144)
  assert.equal(packets[0].views[0].cloud, undefined)
  for (let i = 0; i < 36; i++) {
    assert.equal(packets.length, i + 1)
    assert.equal(packets[i].tiles.length, 4)
    assert.equal(packets[i].enter, i === 0)
    stream.message('decoded:' + packets[i].batch)
  }
  assert.equal(packets.length, 36)
  assert.deepEqual(
    packets.flatMap((p) => p.tiles),
    rows.map(({ cloud }, index) => ({ index, cloud })),
  )
})
test('the marker stays live during decode, superseded acknowledgments cannot add stale tiles', () => {
  const { packets, stream, saved } = session()
  stream.message('ready')
  stream.update(saved, null, false)
  assert.equal(packets[0].enter, false)
  const marker = { x: 2, z: 3 }
  stream.update(saved, marker, false)
  assert.equal(packets.length, 2)
  assert.deepEqual(packets[1].marker, marker)
  assert.equal(packets[1].tiles, undefined)
  stream.update({ ...saved, file: 'other', surfaces: rows.slice(2, 10) }, null, true)
  assert.equal(packets[2].reset, true)
  stream.message('decoded:' + packets[0].batch)
  assert.equal(packets.length, 3)
  stream.suspend()
  stream.message('decoded:' + packets[2].batch)
  assert.equal(packets.length, 3)
  stream.message('ready')
  assert.equal(packets[3].tiles[0].cloud, 'surface-2')
  assert.equal(packets[3].enter, true)
  stream.message('decoded:' + packets[3].batch)
  assert.equal(packets[4].tiles[3].cloud, 'surface-9')
})
test('empty landmarks and new live surfaces stay in the correct slots', () => {
  const { packets, stream, saved } = session()
  const live = { ...saved, surfaces: [], views: [{}, ...rows.slice(0, 4), {}] }
  stream.message('ready')
  stream.update(live, null, false)
  assert.equal(packets[0].total, 4)
  assert.deepEqual(
    packets[0].tiles.map((t) => t.index),
    [1, 2, 3, 4],
  )
  stream.message('decoded:' + packets[0].batch)
  live.views.push(rows[4])
  stream.update(live, null, false)
  assert.deepEqual(packets[1].tiles, [{ index: 6, cloud: 'surface-4' }])
})

test('improved surfaces replace just their slot, even during a pending decode', () => {
  const { packets, stream, saved } = session()
  const live = { ...saved, surfaces: rows.slice(0, 4) }
  stream.message('ready')
  stream.update(live, null, false)
  live.surfaces[2] = { ...rows[2], cloud: 'better' }
  stream.update(live, null, false)
  assert.equal(packets.length, 1)
  stream.message('decoded:' + packets[0].batch)
  assert.equal(packets[1].reset, false)
  assert.deepEqual(packets[1].tiles, [{ index: 2, cloud: 'better' }])
  stream.message('decoded:' + packets[1].batch)
  live.surfaces[0] = { ...rows[0], cloud: 'sharp' }
  stream.update(live, null, false)
  assert.deepEqual(packets[2].tiles, [{ index: 0, cloud: 'sharp' }])
  assert.equal(packets[2].reset, false)
  assert.equal(packets[2].total, 4)
})

test('live movements transfer only a marker, keep tracking breaks and explicitly clear a lost pose', () => {
  const { packets, stream, saved } = session()
  const marker = { x: 1, y: 1.3, z: 2, tilt: 0, yaw: 0.2 }
  stream.message('ready')
  stream.update(saved, marker, false)
  const first = packets[0]
  assert.ok(first.path && first.names && first.tiles && !first.partial)
  marker.yaw = 0.38
  stream.update(saved, marker, false)
  assert.deepEqual(packets[1], { partial: true, marker, reset: false })
  stream.update(saved, marker, false)
  assert.equal(packets.length, 2)
  saved.trackingEpoch = 3
  stream.update(saved, marker, false)
  assert.deepEqual(packets[2].marker, { ...marker, seg: 3 })
  stream.update(saved, null, false)
  assert.deepEqual(packets[3], { partial: true, marker: null, reset: false })
  stream.message('decoded:' + first.batch)
  assert.equal(packets[4].partial, true)
  assert.equal(packets[4].tiles[0].index, 4)
  assert.ok(!('marker' in packets[4]))
})

test('in-place path and label changes survive a paused renderer and reload starts with a full scene', () => {
  const { packets, stream, saved } = session()
  stream.message('ready')
  stream.update(saved, null, false)
  saved.path.push({ x: 1, z: 0 })
  saved.names[0] = 'Home updated'
  stream.update(saved, null, false)
  assert.deepEqual(packets[1], {
    partial: true,
    reset: false,
    path: saved.path,
    names: saved.names,
  })
  stream.suspend()
  saved.path[1].z = 1
  stream.update(saved, null, false)
  assert.equal(packets.length, 2)
  stream.message('ready')
  const full = packets[2]
  assert.ok(!full.partial)
  assert.deepEqual(full.path, saved.path)
  assert.deepEqual(full.names, saved.names)
  assert.deepEqual(full.rooms, saved.rooms)
  assert.equal(full.tiles[0].index, 0)
  assert.equal(full.marker, null)
  stream.update({ ...saved, file: 'next' }, null, false)
  assert.equal(packets[3].reset, true)
  assert.ok(!packets[3].partial && packets[3].path)
})
