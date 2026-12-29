import test from 'node:test'
import assert from 'node:assert/strict'
import { features, identify, locatePhoto } from '../hub/vision.mjs'
import { confirm } from '../phone/places.js'
import { depthScene } from './depth-scene.js'

// Exactly eight ordinary matches have depth, one short of the minimum.
// Two selected descriptor pairs form a square in Hamming distance.
// Corresponding corners differ by 40 bits and their runners-up by 47.
function corners({ best = 40, second = 47, reverse = second, strong = true, enough = false } = {}) {
  const current = Buffer.alloc(36 * 32)
  const saved = Buffer.alloc(current.length)
  const mm = Buffer.alloc(96 * 72 * 2)
  let seed = 435
  for (let i = 0; i < 32; i++) {
    const u = 100 + (i % 8) * 110
    const v = 100 + Math.floor(i / 8) * 240
    current.writeUInt16LE(u, i * 36)
    current.writeUInt16LE(v, i * 36 + 2)
    for (let j = 4; j < 36; j++) {
      seed = (1664525 * seed + 1013904223) >>> 0
      current[i * 36 + j] = seed >>> 24
    }
    if ([0, 3, 6, 9, 12, 17, 19, 23, 28].includes(i) || (enough && i === 26))
      mm.writeUInt16LE(2000, 2 * (Math.floor(u * 0.096) + 96 * Math.floor(v * 0.072)))
  }
  current.copy(saved)
  function flip(target, row, start, n) {
    for (let j = start; j < start + n; j++) target[row * 36 + 4 + (j >> 3)] ^= 1 << j % 8
  }
  const first = strong ? (enough ? 26 : 28) : 0
  for (let i = first; i < 30; i += 2) {
    current.copy(current, 36 * (i + 1) + 4, 36 * i + 4, 36 * (i + 1))
    current.copy(saved, 36 * (i + 1) + 4, 36 * i + 4, 36 * (i + 1))
    flip(saved, i, 0, best)
    flip(saved, i + 1, best, second)
    flip(current, i + 1, 0, best + (enough && i === 26 ? 60 : reverse))
  }
  const depth = {
    w: 96,
    h: 72,
    k: [80, 80, 48, 36],
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.35, 0, 1],
    mm: mm.toString('base64'),
  }
  const query = current.toString('base64')
  const refs = [{ x: 0, z: 0, zone: 1, features: saved.toString('base64'), depth }]
  return { image: identify(query, refs), hit: identify(query, refs, depth) }
}

test('a two-way match can complete depth support without supplying an image vote', () => {
  const { image, hit } = corners()
  assert.equal(image.index, 0)
  assert.equal(image.inliers, 30)
  assert.equal(hit.inliers, image.inliers)
  assert.equal(hit.adjusted?.support, 9)
  for (const options of [{ best: 49, second: 60 }, { best: 40, second: 40 }, { reverse: 40 }])
    assert.equal(corners(options).hit.reason, 'ambiguous')
  const onlyPairs = corners({ strong: false })
  assert.equal(onlyPairs.image.index, undefined)
  assert.equal(onlyPairs.hit.index, undefined)
})

test('a ninth strong reverse match takes priority over a tenth tentative pair', () => {
  const { image, hit } = corners({ enough: true })
  assert.equal(image.inliers, 28)
  assert.equal(hit.inliers, image.inliers)
  assert.equal(hit.adjusted?.support, 9)
})

// Trial 18 of the walking profile in check-return.mjs --noisy. The new
// ARKit origin and orientation differ from those in the saved walk.
test('a moving return across sparse depth needs fresh support and still rejects repeated objects', () => {
  const data = {
    x: -0.7525012221187354,
    z: 0.033396647069603214,
    y: 1.2898736691009252,
    yaw: -0.14533424256369473,
    roll: 1.6170384103294948,
    tilt: 0.010742891393601905,
  }
  const heading = 1.7198612758797873,
    ox = 2.292452028952539,
    oz = 1.1299000619910657
  const opts = { width: 640, noise: 0.063, drop: 0.35 }
  const refs = [-0.6, 0, 0.6].map((x, i) => {
    const p = { x, z: 0, y: 1.35, yaw: -x * 0.18, tilt: i === 1 ? -0.12 : 0.07, roll: Math.PI / 2 }
    const f = depthScene(71, p, { ...opts, origin: { ...p, x: x + 12, z: -4 }, light: i + 1 })
    return { ...f.pose, depth: f.depth, zone: 3, features: features(f.photo) }
  })
  for (const label of ['known', 'repeated', 'empty', 'shared']) {
    let previous
    for (let k = 0; k < 3; k++) {
      const step = k * 0.16
      const p = { ...data, x: data.x + step }
      const origin = {
        ...p,
        x: ox + Math.cos(heading) * step,
        z: oz + Math.sin(heading) * step,
        yaw: p.yaw + heading,
        y: 1.35,
      }
      const { photo, depth } = depthScene(label === 'shared' ? 572 : 71, p, {
        ...opts,
        origin,
        light: 10 + k * 5,
        materials: label === 'shared' ? [71] : [],
      })
      const views = label === 'repeated' ? refs.concat({ ...refs[0], x: 42, zone: 5 }) : refs
      if (label === 'empty') depth.mm = Buffer.alloc(96 * 72 * 2).toString('base64')
      const hit = locatePhoto(photo, views, depth)
      previous = confirm(views, previous?.candidate, hit, origin)
      if (label !== 'known' || k < 2) assert.equal(previous.fix, undefined)
      else {
        const { fix } = previous
        assert.ok(fix?.aligned)
        assert.equal(fix.zone, 3)
        assert.ok(Math.hypot(fix.x - p.x - 12, fix.z - p.z + 4) < 0.03)
      }
    }
  }
})
