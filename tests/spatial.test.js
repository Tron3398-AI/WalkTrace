import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { alignLandmarks, depthPoints, triangulate } from '../hub/geometry.mjs'
import { decodeSurface } from '../src/surfaces.js'
import { signal } from '../hub/radio.mjs'
import { visualSession } from '../hub/vision.mjs'
import { aggregate, guidance, likelyArea, magneticField, observe, viewCoverage } from '../phone/metrics.js'
import { editRoom, validOutline } from '../phone/edits.js'
import { confirm } from '../phone/places.js'
import { matchLabel, acceptPose, contains, inRoom, updateRoom, wallsFor } from '../phone/spatial.js'

const square = [
  { x: 0, z: 0 },
  { x: 4, z: 0 },
  { x: 4, z: 4 },
  { x: 0, z: 4 },
]
const middle = { x: 2, z: 2 }
const scan = () => ({
  names: ['Home'],
  zone: 0,
  zones: [],
  rooms: [],
  floorIds: [],
  path: [middle],
  views: [{ ...middle, zone: 0, yaw: 0, tilt: 0 }],
  observations: [{ ...middle, zone: 0, ms: 17 }],
  tracker: { state: { samples: 0 } },
})
test('depth is in meters, in the same world coordinates as the phone', () => {
  const b = Buffer.alloc(32)
  for (let i = 0; i < 16; i++) b.writeUInt16LE(2000, i * 2)
  b.writeUInt16LE(0, 0)
  const frame = {
    w: 4,
    h: 4,
    mm: b.toString('base64'),
    k: [4, 4, 2, 2],
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 1, 5, 1],
  }
  const cloud = depthPoints(frame)
  assert.equal(cloud.length, 15)
  assert.deepEqual(cloud[9], { x: 2.25, y: 0.75, z: 3, u: 0.625, v: 0.625 })
  assert.throws(() => depthPoints({ ...frame, mm: 'AA==' }))
  assert.throws(() => depthPoints({ ...frame, k: [0, 0, 0, 0] }))
})
test('multi-view fallback triangulates only in front of both cameras and requires parallax', () => {
  const a = { x: 0, z: 0, y: 1, yaw: 0, tilt: 0, fx: 1, fy: 1 },
    b = { ...a, x: 1 }
  const pairs = Array.from({ length: 6 }, (_, i) => [0.5 + 0.03 * i, 0.5, 0.25 + 0.03 * i, 0.5])
  const pts = triangulate(a, b, pairs)
  assert.equal(pts.length, 6)
  assert.ok(pts.every((p) => Math.abs(p.z + 4) < 1e-6))
  assert.deepEqual(triangulate(b, a, pairs), [])
  assert.deepEqual(triangulate(a, b, Array(10).fill([0.5, 0.5, 0.5, 0.5])), [])
})
test('a new depth origin can be located in the saved coordinate system despite outliers', () => {
  const pairs = Array.from({ length: 24 }, (_, i) => {
    const x = i % 6,
      z = Math.floor(i / 6)
    return [
      { x, z, y: 1 },
      { x: 3 - z, z: x - 2, y: 1.2 },
    ]
  })
  pairs.push([middle, { x: -2, z: -4, y: 1 }], [middle, { x: 4, z: -3, y: 1 }])
  const estimate = alignLandmarks(pairs, { x: 1, z: 1 })
  assert.equal(estimate.support, 24)
  assert.ok(Math.hypot(estimate.x - 2, estimate.z + 1) < 1e-6)
  assert.equal(alignLandmarks(pairs.slice(0, 8), middle), null)
})
test('only two consistent depth fits adjust the dot away from a saved location', () => {
  const { views } = scan(),
    a = { index: 0, inliers: 22, adjusted: { x: 2.4, z: 2 } }
  const first = confirm(views, null, a).candidate
  const second = confirm(views, first, { ...a, adjusted: { x: 2.6, z: 2 } })
  assert.equal(second.fix.x, 2.5)
  assert.equal(second.fix.aligned, true)
  assert.equal(confirm(views, first, { ...a, adjusted: { x: 1, z: 2 } }).fix, undefined)
})
test('room updates preserve labels and classify previously captured observations', () => {
  const s = scan()
  updateRoom(s, square, 'floor1')
  s.names[1] = 'Kitchen'
  updateRoom(s, square, 'floor1')
  assert.equal(s.rooms.length, 1)
  assert.equal(s.views[0].zone, 1)
  assert.equal(s.observations[0].zone, 1)
  assert.equal(s.names[s.zone], 'Kitchen')
  inRoom(s, { x: 5, z: 2 })
  assert.equal(s.zone, 0)
  inRoom(s, middle)
  assert.equal(s.zone, 1)
})
test('losing tracking clears the estimate and cannot change a saved route', () => {
  const s = scan(),
    e = { normal: true, x: 4, y: 1, z: 7, tilt: 0.2, yaw: 1 }
  acceptPose(s, e, 100)
  acceptPose(s, { ...e, x: 4.05 }, 200)
  assert.equal(s.path.length, 1)
  acceptPose(s, { ...e, x: 5 }, 300)
  assert.equal(s.path.length, 2)
  s.lookup = true
  s.fix = middle
  acceptPose(s, { ...e, x: 10 }, 400)
  assert.equal(s.path.length, 2)
  acceptPose(s, { normal: false }, 500)
  assert.equal(s.ready, false)
  assert.equal(s.fix, null)
})
test('walking through a wall or detecting a doorway cuts an opening for replay', () => {
  const across = [
    { x: 3.6, z: 2 },
    { x: 4.3, z: 2 },
  ]
  const open = wallsFor([square], across)
  assert.equal(open.length, 5)
  assert.deepEqual(wallsFor([square], [], [{ x: 4, z: 2, width: 1.1 }]), open)
  assert.equal(wallsFor([square], [middle, { x: 8, z: 2 }]).length, 4)
  assert.equal(
    open.some(([a, b]) => a.x === 4 && b.x === 4 && a.z < 2 && b.z > 2),
    false,
  )
})
test('editing a corner reclassifies the right views and readings without mutating the source', () => {
  const s = scan()
  updateRoom(s, square, 'floor1')
  const narrower = square.map((p) => ({ ...p, x: p.x / 3 }))
  const result = editRoom(s, 1, ' Study  room ', narrower)
  assert.equal(result.names[1], 'Study room')
  assert.equal(result.views[0].zone, 0)
  assert.equal(result.observations[0].zone, 0)
  assert.equal(s.observations[0].zone, 1)
  assert.equal(s.views[0].zone, 1)
  assert.ok(contains(s.rooms[0], middle))
  assert.equal(validOutline([square[0], square[2], square[3], { x: 2, z: 0 }]), false)
  assert.throws(() => editRoom(s, 1, '', square))
  assert.throws(() => editRoom(s, 1, 'Bad', square.slice(0, 2)))
})
test('measurements keep the probe departure point and separate power, variation and misses', () => {
  const s = scan()
  s.observations = []
  const point = { ...middle }
  for (const result of [{ ms: 10, dbm: -60 }, { ms: 14, dbm: -62 }, null, { ms: 18, dbm: 0 }])
    observe(s, 10000, result, point, 1, { at: 7000, value: 23 })
  point.x = 9
  assert.equal(s.observations[0].field, null)
  assert.deepEqual(s.cells, [{ ...middle, n: 4, ms: 14, dbm: -61, jitter: 4, loss: 25 }])
  assert.equal(aggregate([{ ...middle, ms: null }])[0].loss, 100)
  assert.equal(aggregate([{ ...middle, ms: 4 }])[0].dbm, null)
  assert.equal(
    aggregate([
      { ...middle, ms: null, quality: 'minimal' },
      { ...middle, ms: 5, quality: 'moderate' },
      { ...middle, ms: 1, quality: 'good' },
    ])[0].quality,
    1,
  )
  assert.equal(magneticField({ x: 3, y: 4, z: 12 }, 421).value, 13)
})
test('the access point must supply a fresh reading for this device', () => {
  const r = { device: 'carried', at: 9000, dbm: -72 }
  assert.equal(signal(r, r.device, 10000), -72)
  assert.equal(signal(r, r.device, 11100), null)
  assert.equal(signal(r, 'other', 10000), null)
  assert.equal(signal({ ...r, dbm: -2147483648 }, r.device, 10000), null)
})
test('magnetic field plus independent link readings can suggest an area and abstain when similar', () => {
  const group = (zone, field, ms) => [0, 1, 2].map((i) => ({ at: 9000 + i, zone, field, ms }))
  const s = {
    names: ['Home', 'Hall', 'Study'],
    observations: [...group(1, 30, 9), ...group(2, 52, 26)],
    recent: group(0, 31, 10),
  }
  assert.equal(likelyArea(s, 10000), 1)
  assert.equal(likelyArea(s, 14000), null)
  s.observations = [...group(1, 30, 9), ...group(2, 31, 9)]
  assert.equal(likelyArea(s, 10000), null)
})
test('coaching responds to speed and missing angles near the current spot only', () => {
  const s = scan()
  s.views.push({ ...s.views[0], yaw: 1 })
  s.speed = 2
  assert.match(guidance(s, 1), /Slow down/)
  s.speed = 0
  assert.match(guidance(s, 1), /Tilt up/)
  s.views.push({ ...s.views[0], tilt: -0.45 }, { ...s.views[0], tilt: 0.5, x: 8 })
  assert.match(guidance(s, 1), /Tilt down/)
  assert.deepEqual(viewCoverage({ ...s, yaw: 0 }).sectors[0], [true, true, false])
})
test('viewing the dashboard cannot extend retention or restore a closed session', () => {
  const s = visualSession(),
    session = 'a'.repeat(32)
  let i = 0
  const request = (action, at, data = {}) =>
    s.accept({ action, at, session, nonce: String(++i).padStart(32, '0'), ...data }, at)
  request('open', 1000, { refs: [{ ...middle, features: 'ok', zone: 0 }] })
  request('tiles', 1100, { tiles: [{ index: 0, cloud: 'a'.repeat(12) }] })
  s.touch(session, 1500)
  request('close', 2000)
  assert.equal(s.geometry(session, 31000).tiles.length, 1)
  assert.equal(s.geometry(session, 32001).tiles.length, 0)
  assert.equal(request('locate', 33000).reason, 'expired')
})
test('the dashboard inline controller parses as a browser script', () => {
  const html = readFileSync(new URL('../hub/viewer.html', import.meta.url), 'utf8')
  const code = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  assert.doesNotThrow(() => new Function(code))
})
test('colored depth mesh preserves holes and never draws across large depth discontinuities', () => {
  const tile = Buffer.alloc(9 * 17)
  tile.writeInt16LE(32767, 0)
  tile.writeUInt16LE(4, 2)
  tile.writeUInt16LE(4, 4)
  const linear = Array.from({ length: 256 }, (_, i) => i / 255)
  for (let i = 0; i < 16; i++) {
    const off = (i + 1) * 9
    tile.writeInt16LE((i % 4) * 4, off)
    tile.writeInt16LE(Math.floor(i / 4) * 4, off + 2)
    tile.writeInt16LE(i % 4 < 2 ? -100 : -240, off + 4)
    tile[off + 6] = 255
  }
  tile.writeInt16LE(32767, 9)
  const { mesh, count, indices, color } = decodeSurface(tile.toString('base64'), linear)
  assert.equal(mesh, true)
  assert.equal(count, 15)
  assert.equal(color[3], 1)
  assert.equal(indices.includes(0), false)
  assert.equal(indices.length, 33)
  for (let i = 0; i < indices.length; i += 3)
    assert.equal(new Set(indices.slice(i, i + 3).map((j) => j % 4 < 2)).size, 1)
  tile.writeUInt16LE(900, 2)
  assert.equal(decodeSurface(tile.toString('base64'), linear), null)
})
test('a matched hallway reports the closest room without snapping the dot to it', () => {
  const p = { x: 4.2, z: 2 }
  const map = {
    names: ['Home', 'Kitchen', 'Office'],
    rooms: [square],
    zones: [1],
    views: [
      { ...p, zone: 0 },
      { x: 5, z: 2, zone: 2 },
    ],
  }
  assert.equal(matchLabel(map, p, 0), 'Closest room · Kitchen')
  assert.deepEqual(p, { x: 4.2, z: 2 })
  assert.equal(matchLabel(map, middle, 0), 'Near Kitchen')
  assert.equal(matchLabel({ ...map, rooms: [], views: [{ ...p, zone: 0 }] }, p, 0), 'Saved spot 1')
})
