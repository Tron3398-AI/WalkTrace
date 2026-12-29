import assert from 'node:assert/strict'
import test from 'node:test'
import { replayPose } from '../src/core.js'
import { computeMesh } from '../src/mesh-jobs.js'
import { depthGrid } from '../phone/grid.js'
import { visualSession } from '../hub/vision.mjs'

test('replay smoothly crosses north and stops at interrupted segments', () => {
  const a = { t: 0, seg: 1, x: 0, y: 1, z: 0, yaw: Math.PI - 0.1 }
  const b = { t: 0.52, seg: 1, x: 2, y: 1.4, z: -1, yaw: -Math.PI + 0.1 }
  const p = replayPose(a, b, 0.26)
  assert.equal(p.x, 1)
  assert.equal(p.y, 1.2)
  assert.equal(p.z, -0.5)
  assert.ok(Math.abs(p.yaw - Math.PI) < 1e-6)
  assert.equal(replayPose(a, { ...b, seg: 2 }, 0.25), a)
  assert.equal(replayPose(a, { ...b, t: 9 }, 0.25), a)
  assert.equal(replayPose(a, null, 0.25), a)
})
test('moving the camera reduces flat patches but keeps holes and depth boundaries', () => {
  const w = 32,
    h = 24
  const depths = Buffer.alloc(w * h * 2)
  for (let i = 0; i < w * h; i++) depths.writeUInt16LE(i % w < 16 ? 1000 : 2500, 2 * i)
  const hole = w * 9 + 7
  depths.writeUInt16LE(0, 2 * hole)
  const frame = {
    w,
    h,
    k: [60, 60, w / 2, h / 2],
    mm: depths.toString('base64'),
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0, 1],
  }
  const { indices, quick } = computeMesh({ tile: depthGrid(frame, Buffer.alloc(w * h * 3)) })
  assert.ok(quick.length > 0 && quick.length < indices.length / 2)
  for (const list of [quick, indices]) {
    assert.ok(!list.includes(hole))
    for (let i = 0; i < list.length; i += 3) {
      const face = [...list.slice(i, i + 3)]
      assert.equal(new Set(face.map((id) => id % w < 16)).size, 1)
      const crossesHole =
        face.every((id) => Math.abs((id % w) - 7) <= 1 && Math.abs(((id / w) | 0) - 9) <= 1) &&
        Math.max(...face) - Math.min(...face) > w + 1
      assert.equal(crossesHole, false)
    }
  }
})
test('geometry updates only include changed slots and reset between scans', () => {
  const hub = visualSession()
  let nonce = 0
  const send = (session, action, body) =>
    hub.accept({ session, action, nonce: String(++nonce).padStart(32, '0'), at: 5000, ...body }, 5000)
  const a = 'a'.repeat(32),
    b = 'b'.repeat(32)
  const open = { refs: [{ x: 0, z: 0, zone: 0, features: 'ok' }] }
  const tile = (index, c) => ({ index, cloud: c.repeat(12) })
  send(a, 'open', open)
  send(a, 'tiles', { tiles: [tile(0, 'p'), tile(1, 'q')] })
  const { version } = hub.geometry(a, 5000)
  assert.deepEqual(hub.geometry(a, 5000, version).changes, [])
  send(a, 'tiles', { tiles: [tile(2, 'a'), tile(2, 'b')] })
  assert.deepEqual(hub.geometry(a, 5000, version).changes, [tile(2, 'b')])
  send(b, 'open', open)
  send(b, 'tiles', { tiles: [tile(0, 'w')] })
  assert.deepEqual(hub.geometry(b, 5000, version).tiles, ['w'.repeat(12)])
  assert.deepEqual(hub.geometry(a, 5000, version).tiles, [])
})

test('motion and full-detail fits use identical order statistics without re-sorting the room', async () => {
  const { select } = await import('../src/framing.js')
  for (const n of [1, 2, 3, 21, 87, 350, 5000, 33600]) {
    for (const fn of [
      (i) => i,
      (i) => -i,
      (i) => i % 7,
      (i) => Math.sin(i * 315),
      (i) => (i === 13 ? 100 : 0),
    ]) {
      const values = Float64Array.from({ length: n }, (_, i) => fn(i))
      const sorted = values.slice().sort()
      for (const index of [
        Math.floor(n * 0.015),
        n - 1 - Math.floor(n * 0.015),
        Math.floor((n - 1) * 0.99),
        0,
        n - 1,
      ])
        assert.equal(select(values, index), sorted[index])
    }
  }
})
test('worker bounds omit unobserved pixels, lighting agrees with Three on a welded mesh', async () => {
  const T = await import('three')
  const { measureSurface } = await import('../src/framing.js')
  const shape = {
    position: Float32Array.from([0, 0, 0, 7, 1, 2, 8, 1, 2, 7, 2, 2, 8, 2, 3]),
    indices: Uint16Array.from([1, 2, 3, 3, 2, 4]),
    mesh: true,
  }
  measureSurface(shape)
  assert.deepEqual(shape.box, [7, 1, 2, 8, 2, 3])
  assert.equal(shape.landmarks.length, 18)
  const solid = computeMesh({ inputs: [shape, { ...shape, indices: [3, 2, 1, 2, 4, 3] }] })
  assert.equal(solid.indices.length, 6)
  assert.equal(solid.position.length, 12)
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.BufferAttribute(solid.position, 3))
  g.setIndex(new T.BufferAttribute(solid.indices, 1))
  g.computeVertexNormals()
  assert.deepEqual(solid.normal, g.attributes.normal.array)
})
test('dense collisions, opposite windings and distinct faces sharing an edge survive fusion correctly', async () => {
  const { fuse } = await import('../src/fuse.js')
  const position = [],
    indices = []
  for (let i = 0; i < 73; i++) {
    position.push(-4, 0, 0, -3, 0, 0, i * 0.2, 1, 0)
    const a = i * 3
    indices.push(a, a + 1, a + 2, a + 2, a + 1, a)
  }
  const solid = fuse([{ position, indices }])
  assert.equal(solid.position.length, 75 * 3)
  assert.equal(solid.indices.length, 73 * 3)
  for (let i = 0; i < 73; i++)
    assert.deepEqual([...solid.indices.slice(3 * i, 3 * i + 3)], [0, 1, 2 + i])
})

test('solid motion uses welded vertices, keeps the depth gap and restores exact triangles and normals', async () => {
  const { displayMesh } = await import('../src/mesh-jobs.js')
  const w = 96,
    h = 72
  const mm = Buffer.alloc(w * h * 2)
  for (let i = 0; i < w * h; i++) mm.writeUInt16LE(i % w < 48 ? 1600 : 2900, 2 * i)
  const origin = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.4, 0, 1]
  const inputs = []
  for (let i = 0; i < 13; i++) {
    const m = origin.slice()
    m[12] = 1.9 * i
    const grid = { w, h, mm: mm.toString('base64'), k: [80, 80, 48, 36], m }
    const tile = depthGrid(grid, Buffer.alloc(w * h * 3))
    const raw = computeMesh({ tile })
    const packed = displayMesh({ tile })
    assert.deepEqual(packed.indices.subarray(0, packed.fullCount), raw.indices)
    assert.deepEqual(packed.indices.subarray(packed.fullCount), raw.quick)
    inputs.push(raw)
  }
  // An older, non-reducible surface must remain present at either detail level.
  inputs[0].quick = null
  const baseline = computeMesh({
    inputs: inputs.map(({ position, indices }) => ({ position, indices })),
  })
  const solid = displayMesh({ inputs })
  const quick = solid.indices.subarray(solid.fullCount)
  assert.ok(quick.length > 0 && quick.length < solid.fullCount / 2)
  assert.deepEqual(solid.position, baseline.position)
  assert.deepEqual(solid.normal, baseline.normal)
  assert.deepEqual(solid.indices.subarray(0, solid.fullCount), baseline.indices)
  const first = computeMesh({ inputs: [inputs[0]] })
  assert.deepEqual(quick.subarray(0, first.indices.length), first.indices)
  assert.ok(quick.some((i) => i > 65535))
  for (let i = 0; i < quick.length; i += 3) {
    const a = solid.position[quick[i] * 3 + 2]
    for (const k of [1, 2]) {
      const b = solid.position[quick[i + k] * 3 + 2]
      assert.ok(Math.abs(a - b) < 0.01)
    }
  }
})
