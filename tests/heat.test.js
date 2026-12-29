import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregate } from '../phone/metrics.js'
import { inspectHeat, cellColor, cellKey, describeCell } from '../phone/heat.js'

const cells = [
  { x: -1, z: 3, n: 5, ms: 10, dbm: -71, quality: 0, loss: 0 },
  { x: 2, z: 2, n: 10, ms: 80, dbm: -52, quality: 2, loss: 20 },
  { x: 5, z: 1, n: 1, ms: null, dbm: null, jitter: 0, loss: 100 },
]
test('Wi-Fi inspection keeps metric direction, excludes missing readings and never infers signal power', () => {
  for (const layer of ['dbm', 'quality']) {
    const h = inspectHeat(cells, layer, 'best')
    assert.equal(h.point, cells[1])
    assert.equal(h.worst, cells[0])
    assert.equal(h.values.length, 2)
    assert.equal(cellColor(layer, cells[1][layer]), cellColor('ms', 10))
    assert.equal(cellColor(layer, cells[0][layer]), cellColor('loss', 100))
  }
  assert.equal(inspectHeat(cells, 'ms', 'worst').point, cells[1])
  assert.equal(inspectHeat(cells, 'loss', 'worst').point, cells[2])
  assert.equal(inspectHeat(cells, 'jitter', 'best').point, undefined)
  assert.equal(aggregate([{ x: 1, z: 2, ms: 8 }])[0].jitter, null)
  assert.equal(inspectHeat(cells, 'dbm', cellKey(cells[2])).point, undefined)
})
test('measured spots retain selection across updates and show their room and sample count', () => {
  const p = inspectHeat(cells, 'ms', cellKey({ x: 2.1, z: 2 })).point
  const summary = describeCell(p, 'ms', {
    rooms: [
      [
        { x: 1, z: 1 },
        { x: 4, z: 1 },
        { x: 2, z: 4 },
      ],
    ],
    names: ['Home', 'Study'],
    zones: [1],
  })
  assert.equal(summary, 'Study · 80 ms · 10 probes · X 2.0 m · Z 2.0 m')
  const tied = inspectHeat([{ ...cells[0], ms: 80 }, cells[1]], 'ms', 'best')
  assert.equal(tied.varies, false)
  assert.equal(tied.point, cells[1])
})

test('the live Mac readout keeps measurements in the same room and clears on tracking loss', async () => {
  const { scanReadout } = await import('../hub/dashboard.js')
  const update = scanReadout()
  const room = [
    { x: 0, z: 0 },
    { x: 2, z: 0 },
    { x: 2, z: 3 },
    { x: 0, z: 3 },
  ]
  const context = {
    model: 'depth',
    names: ['Home', 'Kitchen'],
    zones: [1],
    views: [{ x: 1, z: 1 }],
    cells: [
      { x: -0.1, z: 1, ms: 5, dbm: -52 },
      { x: 1, z: 1, ms: 22, dbm: null, quality: 0 },
    ],
  }
  const pose = { x: 0.1, z: 1, yaw: Math.PI - 0.01, at: 5000, active: true }
  const state = { live: true, points: [pose], context, rooms: [room], surfaces: 2 }
  assert.equal(update(state).area, 'Kitchen')
  assert.equal(update(state).cell, null)
  const fast = { ...state, points: [{ ...pose, x: 1, yaw: -Math.PI + 0.02, at: 5300 }] }
  const result = update(fast)
  assert.equal(result.cell.text, 'Minimal link · 22 ms delay')
  assert.equal(result.cell.layer, 'quality')
  assert.match(result.guide, /Slow down/)
  assert.deepEqual(update(fast), result)
  const normal = { ...state, points: [{ ...pose, x: 1.12, at: 5600 }] }
  assert.equal(update(normal).guide, 'Keep this pace')
  for (const s of [
    { ...state, live: false },
    { ...state, points: [] },
    { ...state, points: [{ ...pose, active: false }] },
    { ...state, context: { ...context, lookup: true } },
    { ...state, context: { ...context, preview: true } },
  ])
    assert.equal(update(s), null)
  assert.doesNotMatch(update(normal).guide, /Keep this pace/)
})

test('room comparison counts spots once, shows missing power and keeps the hall separate', async () => {
  const { roomHeat, spotKey } = await import('../phone/heat.js')
  const rooms = [-2, 0, 2, 4].map((x) => [
    { x, z: 0 },
    { x: x + 2, z: 0 },
    { x: x + 2, z: 2 },
    { x, z: 2 },
  ])
  const samples = [
    { x: -0.1, z: 1, dbm: -50, ms: 3, n: 90 },
    { x: 0.1, z: 1, dbm: -71, ms: 45, n: 3 },
    { x: 1, z: 1, dbm: null, ms: 77, n: 4 },
    { x: 1, z: 1.5, dbm: -62, ms: 55, n: 7 },
    { x: 2.5, z: 1, dbm: null, ms: null, n: 2 },
    { x: 9, z: 0, dbm: -72, ms: 140, n: 1 },
  ]
  const map = { rooms, cells: samples, zones: [1, 2, 3], names: ['Home', 'Desk', 'Office', 'Study'] }
  const rows = roomHeat(map, 'dbm')
  assert.equal(rows[0].detail, '1 green')
  assert.equal(rows[1].detail, '1 amber · 1 red · 1 missing')
  assert.equal(rows[1].label, 'Worst · -71 dBm')
  assert.equal(rows[1].target, spotKey(samples[1]))
  assert.equal(rows[2].target, null)
  assert.equal(rows[2].detail, '1 missing')
  assert.equal(rows[3].detail, 'No probes here yet')
  assert.equal(rows[4].name, 'Outside room outlines')
  for (const row of rows.filter((r) => r.target)) {
    const hit = inspectHeat(map.cells, 'dbm', row.target).point
    assert.ok(hit)
    assert.equal(spotKey(hit), row.target)
  }
  assert.equal(roomHeat(map, 'ms')[1].target, spotKey(samples[2]))
})

test('the phone heatmap draws bounded batches and resolves taps on wide and tall screens', async () => {
  const { bandsForMap, tappedSpot } = await import('../phone/heat-drawing.js')
  const samples = Array.from({ length: 8000 }, (_, i) => ({
    x: (i % 100) * 2 + 50,
    z: Math.floor(i / 100) * 2 + 10,
    ms: [7, 23, 95, null][i % 4],
  }))
  const x = (p) => p.x,
    z = (p) => p.z
  const rows = bandsForMap(samples, 'ms', x, z, 4)
  assert.ok(rows.every((b) => b.count <= 128 && b.d.split('M').length === b.count + 1))
  assert.equal(
    rows.reduce((n, b) => n + b.count, 0),
    6000,
  )
  assert.equal(rows.length, 48)
  const points = [
    { x: 126, z: 60 },
    { x: 129, z: 61 },
  ]
  for (const [width, height] of [
    [640, 200],
    [320, 600],
    [160, 100],
  ]) {
    const ratio = Math.min(width / 320, height / 200)
    const tap = { locationX: width / 2 - 34 * ratio, locationY: height / 2 - 40 * ratio }
    assert.equal(tappedSpot(points, { width, height }, tap, x, z, 20), points[0])
    assert.equal(
      tappedSpot(points, { width, height }, { locationX: 0, locationY: 0 }, x, z, 20),
      undefined,
    )
  }
})
