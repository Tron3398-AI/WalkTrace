import test from 'node:test'
import assert from 'node:assert/strict'
import jpeg from 'jpeg-js'
import { roomDraft, measureRoom, finishRoom, pinCorner } from '../phone/rooms.js'
import { visualLoop } from '../phone/visual.js'
import { mapContext } from '../phone/places.js'
import { receiver } from '../src/link.js'
import { visualSession } from '../hub/vision.mjs'
import { decodeSurface } from '../src/surfaces.js'

function scan() {
  return {
    ready: true,
    arStarted: true,
    native: true,
    depthReady: true,
    surfaces: [],
    names: ['Home'],
    tracker: { state: { at: 10000, yaw: 0 } },
    path: [{ x: 0, z: 0 }],
    rooms: [],
    floorIds: [],
    zones: [],
    zone: 0,
    views: [],
    observations: [],
    faces: 150,
  }
}
test('a single wall stays a draft, a measured sweep closes once and retains its name', () => {
  const s = scan()
  roomDraft(s, 'Kitchen')
  const edges = []
  for (let i = 0; i < 36; i++) {
    const x = Math.cos((i * Math.PI) / 18),
      z = Math.sin((i * Math.PI) / 18)
    const d = Math.min(2 / Math.abs(x), 2 / Math.abs(z))
    edges.push([x * d, z * d], [x * d, z * d])
  }
  const sample = (points) => measureRoom(s, { x: 0, z: 0, edges: points })
  sample(edges.slice(0, 22))
  sample(edges.slice(0, 22))
  assert.equal(s.rooms.length, 0)
  sample(edges)
  sample(edges)
  sample(edges)
  assert.equal(s.rooms.length, 1)
  assert.equal(s.names[s.zones[0]], 'Kitchen')
  assert.ok(Math.abs(s.lastRoom.area - 16) < 2)
  assert.equal(s.draft, null)
  roomDraft(s, 'Hall', true)
  for (const x of [3, 5])
    for (const z of x === 3 ? [1, -1] : [-1, 1]) assert.equal(pinCorner(s, { x, z }), '')
  assert.equal(finishRoom(s), '')
  assert.equal(s.rooms.length, 2)
  assert.equal(s.names[s.zones[1]], 'Hall')
  assert.equal(s.lastRoom.area, 4)
  const hub = receiver()
  const ctx = mapContext(s)
  assert.ok(
    hub.accept(
      {
        session: '1'.repeat(32),
        type: 'point',
        seg: 0,
        at: 10000,
        x: 3,
        z: 0,
        rooms: s.rooms,
        source: 'camera',
        context: ctx,
      },
      10000,
    ),
  )
  assert.equal(hub.read(10001).rooms.length, 2)
  assert.equal(hub.read(10001).context.faces, 150)
  s.depthReady = false
  assert.equal(mapContext(s).model, 'camera')
})
test('corner placement rejects duplicate, missing and crossing corners and permits undo', () => {
  const s = scan()
  roomDraft(s, 'Office', true)
  assert.ok(pinCorner(s, null))
  assert.equal(pinCorner(s, { x: 0, z: 0 }), '')
  assert.ok(pinCorner(s, { x: 0.05, z: 0.02 }))
  for (const [x, z] of [
    [3, 0],
    [0, 3],
    [3, 3],
  ])
    pinCorner(s, { x, z })
  assert.ok(finishRoom(s))
  s.draft.corners.pop()
  assert.equal(finishRoom(s), '')
  assert.equal(s.rooms.length, 1)
})
test('a featureless wall still gives a measured 3D mesh without fabricating a Track me reference', async () => {
  const s = scan()
  const photo = jpeg
    .encode({ width: 320, height: 240, data: Buffer.alloc(320 * 240 * 4, 180) }, 80)
    .data.toString('base64')
  const bytes = Buffer.alloc(80 * 60 * 2)
  for (let i = 0; i < 80 * 60; i++) bytes.writeUInt16LE(2000, i * 2)
  const depth = {
    w: 80,
    h: 60,
    mm: bytes.toString('base64'),
    k: [68, 68, 40, 30],
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0, 1],
  }
  const session = 'a'.repeat(32)
  const server = visualSession()
  const channel = {
    view: async (action, msg) =>
      server.accept({ action, ...msg, nonce: 'b'.repeat(32), session, at: 10000 }, 10000),
  }
  const loop = visualLoop(
    s,
    channel,
    async () => ({ photo, depth }),
    () => {},
    () => 10000,
  )
  await loop.tick()
  assert.equal(s.views.length, 0)
  assert.equal(s.surfaces.length, 1)
  assert.equal(s.surfaces[0].count, 4800)
  assert.equal(server.geometry(session, 10005).tiles[0], s.surfaces[0].cloud)
  assert.equal(decodeSurface(s.surfaces[0].cloud, Array(256).fill(1)).mesh, true)
  assert.equal(s.reason, 'low-detail')
  assert.equal(JSON.stringify(s.surfaces).includes(photo), false)
})

test('the sweep compass follows camera yaw and unfinished walls leave a gap on the plan', async () => {
  const { roomSweep, sweepHint } = await import('../phone/rooms.js')
  const bins = roomSweep({ x: 0, z: 0 })
  const group = []
  for (let i = 0; i < 36; i++) {
    // Missing east (+X) and west (-X), but the north and south walls were seen.
    if (Math.abs(Math.sin(i * Math.PI / 18)) < 0.4) continue
    const point = [2 * Math.cos(i * Math.PI / 18), 2 * Math.sin(i * Math.PI / 18)]
    group.push(point, point)
  }
  bins.add(group)
  const draft = bins.add(group)
  assert.equal(draft.runs.length, 2)
  assert.equal(draft.covered[9], false)
  assert.equal(draft.covered[0], true)
  assert.match(sweepHint(draft, Math.PI / 2), /Hold steady/)
  assert.match(sweepHint(draft, 0.3), /right/)
  assert.match(sweepHint(draft, -0.3), /left/)
  assert.equal(draft.polygon, null)
})
