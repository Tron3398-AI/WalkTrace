import test from 'node:test'
import assert from 'node:assert/strict'
import { picture } from './scene.js'
import { features, identify } from '../hub/vision.mjs'

const refs = [1, 2, 3].map((k, i) => ({ x: i * 5, z: 0, zone: i, features: features(picture(k)) }))
test('a new stationary observation finds the stored spot after a shift, zoom and exposure change', () => {
  for (const [i, k] of [1, 2, 3].entries()) {
    const q = features(picture(k, 12, -10, 1.045, 18))
    const match = identify(q, refs)
    assert.equal(match.index, i, JSON.stringify(match))
    assert.ok(match.inliers >= 10)
  }
})
test('unseen scenes, blank views, and lookalike spots give no position', () => {
  assert.equal(identify(features(picture(0)), refs).reason, 'low-detail')
  assert.equal(identify(features(picture(999)), refs).reason, 'unfamiliar')
  assert.equal(identify(features(picture(2, 10, 17)), [...refs, { ...refs[1], z: 8 }]).reason, 'ambiguous')
})
test('corrupt descriptors are rejected before computer vision processing', () => {
  assert.throws(() => identify(refs[0].features, [{ x: 0, z: 0, features: 'bad' }]))
  assert.throws(() => features('bad'))
})
