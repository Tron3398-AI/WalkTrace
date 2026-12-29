import test from 'node:test'
import assert from 'node:assert/strict'
import { sharePreview } from '../phone/preview.js'
import { receiver } from '../src/link.js'
import { visionClient } from '../hub/vision-client.mjs'

const session = '7'.repeat(32)
const data = {
  native: true,
  names: ['Home', 'Study'],
  path: [{ x: 1, z: 2 }],
  rooms: [],
  observations: [{ field: 'raw' }],
  views: [{ x: 1, z: 2, zone: 1, features: 'private', depth: { mm: 'private' } }],
  surfaces: Array.from({ length: 15 }, (_, i) => ({
    x: i,
    y: 1.25,
    z: 2,
    zone: 1,
    yaw: 0.8,
    tilt: -0.2,
    count: 4000,
    cloud: 'x'.repeat(12),
  })),
}
const noop = () => {}
test('a saved preview shares display data without a marker, camera or recognition library', async () => {
  const state = receiver()
  let msg,
    seq = 0,
    now = 10000,
    pulse
  const channel = {
    async send(position, rooms, seg, motion, context) {
      assert.equal(position, null)
      msg = { session, type: 'point', source: 'preview', at: ++now, rooms, seg, motion, context }
      assert.ok(state.accept(msg, now))
      assert.doesNotMatch(JSON.stringify(msg), /private|observations|field|features|cloud/)
    },
    async view(action, payload) {
      if (action === 'preview') {
        assert.deepEqual(payload, { count: 15 })
        return { preview: true }
      }
      assert.equal(action, 'tiles')
      assert.ok(payload.tiles.length <= 6)
      for (const t of payload.tiles) assert.deepEqual(t, { index: seq++, cloud: 'x'.repeat(12) })
      return {}
    },
  }
  const progress = []
  await sharePreview(
    data,
    channel,
    () => true,
    (n) => progress.push(n),
    (fn) => {
      pulse = fn
    },
  )
  assert.deepEqual(progress, [0, 6, 12, 15])
  await pulse()
  const d = state.read(now)
  assert.equal(d.context.preview, true)
  assert.equal(d.context.views[0].yaw, 0.8)
  assert.equal(d.points.length, 0)
  assert.equal(state.accept({ ...msg, at: ++now, x: 1, z: 2 }, now), null)
  assert.equal(state.accept({ ...msg, at: ++now, source: 'visual' }, now), null)
  assert.equal(state.read(now + 3501).context, null)
  state.end(session)
  assert.equal(state.read(now).context, null)
  assert.equal(state.accept({ ...msg, at: ++now }, now), null)
})
test('preview stops on cancellation and supports route-only saves', async () => {
  for (const map of [data, { ...data, surfaces: [], views: [] }]) {
    let open = true,
      n = 0
    await sharePreview(
      map,
      {
        async send() {},
        async view(action) {
          if (action === 'preview') return { preview: true }
          n++
          open = false
          return {}
        },
      },
      () => open,
      noop,
      noop,
    )
    assert.equal(n, map.views.length)
  }
})
test('the worker separates preview from matching, validates chunks and discards closed previews', async () => {
  const vision = visionClient()
  let id = 0
  const send = (action, extra = {}) =>
    vision.accept({
      at: Date.now(),
      nonce: String(++id).padStart(32, '0'),
      session,
      action,
      ...extra,
    })
  try {
    await send('preview', { count: 1 })
    await assert.rejects(send('locate'))
    await assert.rejects(send('tiles', { tiles: [{ index: 1, cloud: 'x'.repeat(12) }] }))
    await send('tiles', { tiles: [{ index: 0, cloud: 'x'.repeat(12) }] })
    assert.equal(vision.summary(session).surfaces, 1)
    assert.deepEqual((await vision.geometry(session)).tiles, ['x'.repeat(12)])
    await send('close')
    assert.deepEqual((await vision.geometry(session)).tiles, [])
  } finally {
    await vision.close()
  }
})
