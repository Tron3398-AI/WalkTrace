// Synthetic counterexamples for compressing a long walk. The opening is
// known from the path. No image or LiDAR matching takes place in this test.
import assert from 'node:assert/strict'
import { mapContext } from '../phone/places.js'
import { wallsFor } from '../phone/spatial.js'
import { receiver } from '../src/link.js'
import { clearOfWalls } from '../src/core.js'
import { modelStream } from '../phone/model-stream.js'

let seed = 4516
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2 ** 32
}
const trials = 180
let open = 0,
  falseOpen = 0,
  clipped = 0,
  bytes = 0,
  longest = 0
for (let i = 0; i < trials; i++) {
  const a = random() * 2 * Math.PI,
    c = Math.cos(a),
    s = Math.sin(a)
  const x0 = random() * 10,
    z0 = random() * 10
  const at = (x, z) => ({ x: x0 + c * x - s * z, z: z0 + s * x + c * z })
  const outline = (x0, x1) => [at(x0, -3), at(x1, -3), at(x1, 3), at(x0, 3)]
  const gap = 0.18 * random()
  const rooms = [outline(-5, 0), outline(gap, 5)]
  const n = Math.floor(1100 + random() * 2700)
  const doorZ = random() * 2 - 1
  const heading = (random() - 0.5) * 0.75
  const walk = (x) => at(x, doorZ + x * heading)
  const path = Array.from({ length: n }, (_, t) =>
    at(-1.2 + 0.6 * Math.cos(t * 0.24), doorZ + Math.sin(t * 0.24)),
  )
  const start = Math.floor(300 + random() * (n - 500))
  const out = Array.from({ length: 7 + (i % 5) }, (_, k) => walk(-0.65 + k * 0.2))
  const trip = [...out, ...out.slice(0, -1).reverse()]
  path.splice(start, trip.length, ...trip)
  // A false crossing from an AR reset and another from short wall jitter.
  const noiseZ = doorZ > 0 ? -1.9 : 1.9
  path.push(at(-0.55, noiseZ), at(-0.03, noiseZ), at(0.05, noiseZ), at(-0.4, noiseZ), {
    ...at(0.52, noiseZ),
    seg: 1,
  })
  const map = { path, rooms, zones: [1, 2], names: ['Home', 'Den', 'Hall'], native: true, views: [] }
  const context = mapContext(map)
  const state = receiver()
  assert.ok(
    state.accept(
      {
        type: 'point',
        source: 'camera',
        at: 10000,
        session: '1'.repeat(32),
        rooms,
        context,
        ...path.at(-1),
      },
      10000,
    ),
  )
  const received = state.read(10000).context
  const walls = wallsFor(rooms, received.path, received.doors, received.doorsResolved)
  const clear = (z) => clearOfWalls(at(0, z), walls)
  if (Array.from({ length: 21 }, (_, j) => walk(-0.5 + 0.05 * j)).every((p) => clearOfWalls(p, walls)))
    open++
  if (clear(noiseZ)) falseOpen++
  if (clear(doorZ + 0.84) || clear(doorZ - 0.84)) clipped++
  const stream = modelStream((json) => {
    bytes += Buffer.byteLength(json)
  })
  stream.message('ready')
  stream.update(map, path.at(-1), false)
  longest = Math.max(longest, received.path.length)
}
console.log(
  JSON.stringify({
    trials,
    open,
    falseOpen,
    clipped,
    longest,
    meanViewerBytes: Math.round(bytes / trials),
  }),
)
assert.equal(open, trials)
assert.equal(falseOpen, 0)
assert.equal(clipped, 0)
assert.ok(longest <= 181)
