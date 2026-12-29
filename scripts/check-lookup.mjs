// A full, deliberately repetitive gallery forces the image geometry check
// to dismiss many weak matches. Time the hub search only, after extraction.
import assert from 'node:assert/strict'
import { picture } from '../tests/scene.js'
import { features, identify } from '../hub/vision.mjs'

const gallery = Array.from({ length: 144 }, (_, i) => ({
  x: i * 3,
  z: 0,
  zone: i % 12,
  features: features(picture(i + 10)),
}))
const visits = [0, 11, 22, 29, 5, 2, 4, 1, 3, 143, 999, 400, 201].map((i) => ({
  i,
  desc: features(picture(i + 10, 7, -8, 1.03, 12)),
}))
for (const n of [12, 48, 96, 144]) {
  const refs = gallery.slice(0, n)
  const times = []
  let check
  for (let pass = 0; pass < 3; pass++) {
    const results = []
    for (const { i, desc } of visits) {
      const start = performance.now()
      const hit = identify(desc, refs)
      times.push(performance.now() - start)
      if (i < n) assert.equal(hit.index, i)
      else assert.equal(hit.reason, 'unfamiliar')
      results.push(hit.inliers ?? 0)
    }
    if (check) assert.deepEqual(results, check)
    check = results
  }
  times.sort((a, b) => a - b)
  const percentile = (q) => Math.round(times[Math.ceil(q * times.length) - 1])
  console.log(
    n,
    'references',
    times.length,
    'checks, median',
    percentile(0.5),
    'ms, p90',
    percentile(0.9),
    'ms, inliers',
    check.join('/'),
  )
}

// Check the entire library for another plausible location, including the
// last slot. Stopping after the first strong hit would place the wrong dot.
const repeated = gallery.slice()
repeated[143] = { ...repeated[143], features: gallery[0].features }
assert.equal(identify(visits[0].desc, repeated).reason, 'ambiguous')
