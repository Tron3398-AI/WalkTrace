// Time the entire hub lookup, including JPEG decode, across 144 references.
// The three near views have depth. Other scenes are camera-only distractors.
import assert from 'node:assert/strict'
import { features, identify, locatePhoto } from '../hub/vision.mjs'
import { picture } from '../tests/scene.js'
import { views, capture } from '../tests/revisit.js'

const refs = views.concat(
  Array.from({ length: 141 }, (_, i) => ({
    x: -10 - i,
    z: 0,
    zone: 4 + Math.floor(i / 3),
    features: features(picture(i + 500)),
  })),
)
const methods = [
  ({ photo, depth }) => identify(features(photo), refs, depth),
  ({ photo, depth }) => locatePhoto(photo, refs, depth),
]
const ordinary = capture(10)
const sparse = capture(15)
assert.deepEqual(methods[0](ordinary), methods[1](ordinary))
assert.equal(methods[0](sparse).reason, 'ambiguous')
assert.equal(methods[1](sparse).index, 2)
for (const sample of [ordinary, sparse]) {
  const times = [[], []]
  for (let i = 0; i < 12; i++) {
    for (const j of [i % 2, 1 - (i % 2)]) {
      const start = performance.now()
      const hit = methods[j](sample)
      times[j].push(Math.round(performance.now() - start))
      if (sample === sparse && !j) assert.equal(hit.reason, 'ambiguous')
      else assert.equal(hit.index, 2)
    }
  }
  for (const [i, t] of times.entries()) {
    t.sort((a, b) => a - b)
    console.log(sample === ordinary ? 'ordinary' : 'sparse', i ? 'current' : 'original',
      'median / p90 / max (ms)', t[5], t[10], t[11])
  }
}
refs[143] = { ...refs[2], zone: 90, x: 99 }
assert.equal(methods[1](sparse).reason, 'ambiguous')
