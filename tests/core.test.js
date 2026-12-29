import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createWalk,
  step,
  record,
  length,
  roomAt,
  atTime,
  addSample,
  locate,
  clearOfWalls,
  surface,
  validate,
} from '../src/core.js'
import { scoreLab } from '../src/lab.js'
import { demo } from '../src/demo.js'
import { patches, projectTriangle } from '../src/core.js'

test('photos project onto visible planes without LiDAR and reject geometry behind the camera', () => {
  const f = {
    width: 4,
    height: 4,
    k: [2, 2, 2, 2],
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  }
  const tri = [-1, 1, -2, -1, -1, -2, 1, -1, -2]
  assert.deepEqual(projectTriangle(tri, [f]).uv, [0.25, 0.75, 0.25, 0.25, 0.75, 0.25])
  assert.equal(
    projectTriangle(
      tri.map((v) => -v),
      [f],
    ),
    null,
  )
  const pieces = [...patches(tri)]
  assert.ok(pieces.length > 1)
  assert.ok(pieces.every((v) => projectTriangle(v, [f])))
})

const origin = { x: 0, y: 1.5, z: 0, yaw: 0, t: 0 }
const walk = (source = 'camera') => {
  const w = createWalk('A', 'Downstairs', source)
  record(w, origin)
  return w
}

test('east and north steps accumulate distance with a single time order', () => {
  const w = walk('steps')
  record(w, step(origin, 0, 0.7, 0.5))
  record(w, step(w.points[1], Math.PI / 2, 0.8, 1))
  assert.equal(w.points[2].x, 0.8)
  assert.equal(length(w), 1.5)
  assert.equal(record(w, { ...origin, t: 1 }), false)
  assert.equal(record(w, { ...origin, x: NaN, t: 2 }), false)
})
test('tracking gaps separate routes and prevent interpolation across rooms', () => {
  const w = walk()
  record(w, { ...origin, x: 0.5, t: 0.3 })
  assert.equal(atTime(w, 0.15).x, 0.25)
  record(w, { ...origin, x: 6, t: 0.6 })
  assert.equal(atTime(w, 0.4), null)
  record(w, { ...origin, x: 7, t: 5 })
  assert.equal(w.segment, 2)
  assert.equal(length(w), 0.5)
  assert.equal(atTime(w, 8), null)
})
test('drop stale, duplicate, invalid and future Wi-Fi readings', () => {
  const w = walk()
  assert.equal(addSample(w, { one: -65 }, 0, 3), false)
  assert.equal(addSample(w, { one: 0 }, 0, 0), false)
  assert.equal(addSample(w, { one: -49 }, 0.1, 0), false)
  assert.equal(addSample(w, { one: -49, two: -125 }, 0, 0), true)
  assert.equal(addSample(w, { one: -49 }, 0, 0), false)
  assert.deepEqual(w.samples[0].values, { one: -49 })
})
test('a fresh scan during a pause uses the last observed step, including delayed readings', () => {
  const w = walk('steps')
  record(w, step(origin, 0, 0.8, 1))
  record(w, step(w.points[1], 0, 0.8, 10))
  assert.equal(addSample(w, { one: -70 }, 9.8, 10.1), true)
  assert.equal(w.samples[0].z, -0.8)
  assert.equal(addSample(w, { one: -68 }, 25, 25.1), true)
  assert.equal(w.samples[1].z, -1.6)
})
test('match a held out observation and refuse distant, sparse, or ambiguous ones', () => {
  const w = walk()
  w.rooms = [
    { name: 'Entry', ...origin },
    { name: 'Study', x: 6, z: 0 },
  ]
  w.samples = [
    { x: 0, z: 0, values: { a: -33, b: -63 } },
    { x: 6, z: 0, values: { a: -72, b: -42 } },
  ]
  assert.equal(locate(w, { a: -70, b: -43 }).room, 'Study')
  assert.ok(locate(w, { a: -70 }).unknown)
  assert.ok(locate(w, { a: -83, b: -94 }).unknown)
  w.samples.push({ x: 0, z: 0, values: { a: -71, b: -40 } })
  assert.ok(locate(w, { a: -70, b: -43 }).unknown)
  assert.equal(roomAt(w, { x: 3, z: 0 }, 5), null)
})
test('AR depth projection applies camera transform and rejects missing depth and edges', () => {
  const f = {
    width: 2,
    height: 2,
    k: [1, 1, 1, 1],
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 1, 3, 1],
  }
  const g = surface(f, [1000, 1000, 1000, 1000])
  assert.deepEqual(Array.from(g.vertices.slice(0, 3)), [1.5, 1.5, 2])
  assert.deepEqual(Array.from(g.uv.slice(0, 2)), [0.25, 0.75])
  assert.equal(g.triangles.length, 6)
  assert.equal(surface(f, [0, 1000, 1000, 2000]).triangles.length, 0)
  assert.throws(() => surface(f, [10]))
})
test('the example route clears every wall and its doorway openings', () => {
  const w = demo()
  assert.ok(w.points.every((p) => clearOfWalls(p, w.walls)))
  assert.equal(clearOfWalls({ x: 1, z: 0 }, w.walls), false)
  assert.equal(locate(w, { a: -76, b: -64, c: -98 }).room, 'Bedroom')
})
test('a round trip validates, corrupt geometry and non-local photos fail', () => {
  const w = validate(JSON.parse(JSON.stringify(demo())))
  w.frames.push({ photo: 'https://invalid.example' })
  assert.throws(() => validate(w))
  w.frames = []
  w.points[0].z = null
  assert.throws(() => validate(w))
})
test('lab calibrates on baseline alone and counts hits separately from false alarms', () => {
  const rows = ['seconds,trial,label,dbm']
  for (const [i, label] of ['baseline', 'walk', 'still', 'walk', 'still'].entries())
    for (let j = 0; j < 10; j++)
      rows.push([(10 * i + j) / 2, i, label, -65 + (j % 2) * [1, 5, 6, 1, 0][i]].join(','))
  assert.deepEqual(scoreLab(rows.join('\n')), { cutoff: 3, hits: 1, walks: 2, falseAlarms: 1, still: 2 })
  assert.throws(() => scoreLab(rows.slice(0, 11).join('\n')))
  assert.throws(() => scoreLab(rows.concat(rows[2]).join('\n')))
})
