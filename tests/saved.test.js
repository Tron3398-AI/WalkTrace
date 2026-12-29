import test from 'node:test'
import assert from 'node:assert/strict'
import { createWalk, validate } from '../src/core.js'
import { savedDestinations, savedHeat, savedScan } from '../src/saved.js'

const path = [{ x: 1, z: 1, t: 0, y: 1.4, yaw: 0, seg: 0 }]
const rooms = [
  [
    { x: 0, z: 0 },
    { x: 5, z: 0 },
    { x: 0, z: 5 },
  ],
]
const context = {
  model: 'depth',
  names: ['Home', 'Study'],
  zones: [1],
  views: [
    { x: 1, z: 1, zone: 1, y: 1.5, yaw: 2, tilt: 0.25, features: 'private' },
    { x: 2, z: 1, zone: 1 },
  ],
  cells: [{ x: 1, z: 1, n: 3, ms: 8, quality: 2, dbm: null, jitter: 3, loss: 0 }],
  match: 0,
  lookup: true,
}
const scan = savedScan(context, rooms)
const walk = { ...createWalk('saved', 'Saved scan', 'steps'), points: path, scan }
test('replay retains the camera direction, outline and available Wi-Fi layers without tracking state', () => {
  const w = validate(JSON.parse(JSON.stringify(walk)))
  assert.deepEqual(w.scan.rooms, rooms)
  assert.doesNotMatch(JSON.stringify(w.scan), /private|features|lookup|match/)
  assert.equal(w.scan.views.length, 1)
  const spot = savedDestinations(w).get('Study')
  assert.equal(spot.yaw, 2)
  assert.equal(spot.tilt, 0.25)
  assert.match(savedHeat(scan, 'quality').description, /Good/)
  assert.match(savedHeat(scan, 'jitter').description, /3 ms/)
  assert.match(savedHeat(scan, 'loss').description, /0%/)
  assert.equal(savedHeat(scan, 'dbm'), null)
  const old = validate({ ...walk, scan: undefined })
  assert.equal(savedDestinations(old).size, 0)
})
test('corrupt or oversized optional replay layers are rejected', () => {
  for (const change of [
    { rooms: [[{ x: 1, z: 1 }]] },
    { names: [{}] },
    { zones: [3] },
    { views: [{ ...context.views[0], yaw: NaN }] },
    { cells: Array(8001).fill(context.cells[0]) },
    { cells: [{ ...context.cells[0], dbm: 35 }] },
    { cells: [{ ...context.cells[0], quality: 5 }] },
    { rooms: [Array(90).fill(path[0])] },
    { views: [null] },
  ])
    assert.throws(() => validate({ ...walk, scan: { ...scan, ...change } }), /Invalid walk file/)
})
