import assert from 'node:assert/strict'
import test from 'node:test'
import { features, identify, locatePhoto, visualSession } from '../hub/vision.mjs'
import { confirm } from '../phone/places.js'
import { depthScene } from './depth-scene.js'
import { capture, target, views } from './revisit.js'

test('a sparse return can use a second scale but still needs two independent captures', () => {
  const session = visualSession()
  let count = 0
  const call = (action, payload) =>
    session.accept({
      action,
      at: 500,
      session: 'c'.repeat(32),
      nonce: String(++count).padStart(32, '0'),
      ...payload,
    }, 500)
  assert.equal(call('open', { refs: views }).loaded, 3)
  call('tiles', { tiles: views.map(({ depth }, index) => ({ depth, index })) })

  const first = capture(15)
  assert.equal(identify(features(first.photo), views, first.depth).reason, 'ambiguous')
  const hit = call('locate', { photo: first.photo, depth: first.depth })
  assert.equal(hit.index, 2)
  assert.ok(hit.adjusted)
  assert.deepEqual(Object.keys(hit).sort(), ['adjusted', 'index', 'inliers', 'nonce', 'type'])
  const checking = confirm(views, null, hit, first.pose)
  assert.equal(checking.reason, 'checking')
  assert.equal(checking.fix, undefined)
  const second = capture(10)
  const match = call('locate', { photo: second.photo, depth: second.depth })
  const { fix } = confirm(views, checking.candidate, match, second.pose)
  assert.ok(fix?.aligned)
  assert.equal(fix.zone, 3)
  assert.ok(Math.hypot(fix.x - target.x - 12, fix.z - target.z + 4) < 0.03)
})

test('a second scale cannot hide a duplicate room or replace missing 3D support', () => {
  const { photo, depth } = capture(15)
  const distant = { ...views[2], zone: 4, x: 24 }
  assert.equal(locatePhoto(photo, [...views, distant], depth).reason, 'ambiguous')
  const empty = { ...depth, mm: Buffer.alloc(depth.w * depth.h * 2).toString('base64') }
  assert.equal(locatePhoto(photo, views, empty).reason, 'ambiguous')
  assert.deepEqual(locatePhoto(photo, views), identify(features(photo), views))
})

test('straightforward and smaller captures preserve the original result', () => {
  for (const { photo, depth } of [capture(10), depthScene(47, target)]) {
    const original = identify(features(photo), views, depth)
    assert.deepEqual(locatePhoto(photo, views, depth), original)
  }
})
