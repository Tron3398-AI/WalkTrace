import assert from 'node:assert/strict'
import test from 'node:test'
import { confirm } from '../phone/places.js'
import { features, identify, locatePhoto } from '../hub/vision.mjs'
import { depthScene } from './depth-scene.js'

const home = { x: 0, y: 1.35, z: 0, yaw: 0 }
const origin = { x: 0, y: 1.35, z: 0, yaw: 1.3 }
function reference(seed, zone, x) {
  const { photo, depth, pose } = depthScene(seed, home, { origin: { ...home, x, z: 2 } })
  return { ...pose, zone, features: features(photo), depth }
}
const refs = [reference(3, 1, 0), reference(5, 2, 7), reference(7, 3, 14)]
function sample(x, z, yaw, light, dy = 0, seed = 5) {
  const { photo, depth } = depthScene(
    seed,
    { x, z, yaw, y: home.y + dy },
    { origin, light, noise: 0.03, drop: 0.06 },
  )
  return { query: features(photo), depth }
}
function trial(x, z, yaw, dy = 0, seed = 5) {
  let result
  for (const light of [6, 12]) {
    const { query, depth } = sample(x, z, yaw, light, dy, seed)
    const hit = identify(query, refs, depth)
    result = confirm(refs, result?.candidate, hit, origin)
  }
  return result
}

test('3D consensus recovers a shifted view with parallax and refuses a matching second room', () => {
  const duplicate = reference(5, 4, 21)
  const { query, depth } = sample(0.83, 0.3, -0.1, 12)
  assert.equal(identify(query, refs).reason, 'unfamiliar')
  const hit = identify(query, refs, depth)
  assert.equal(hit.index, 1)
  assert.ok(hit.adjusted.support >= 16)
  assert.ok(Math.hypot(hit.adjusted.x - 7.83, hit.adjusted.z - 2.3) < 0.08)
  assert.equal(identify(query, [...refs, duplicate], depth).reason, 'ambiguous')
  assert.equal(
    identify(query, refs, { ...depth, mm: Buffer.alloc(96 * 72 * 2).toString('base64') }).reason,
    'unfamiliar',
  )
})

test('two noisy observations locate a new origin with different heading and height', () => {
  for (const [x, z, yaw, dy] of [
    [0.2, -0.1, -0.08, 0],
    [0.15, 0, 0.12, 0.08],
    [0.83, 0.3, -0.1, 0],
    [-0.86, -0.6, 0.3, 0],
  ]) {
    const { fix } = trial(x, z, yaw, dy)
    assert.equal(fix?.index, 1)
    assert.equal(fix.aligned, true)
    assert.ok(Math.hypot(fix.x - 7 - x, fix.z - 2 - z) < 0.08)
    assert.ok(Math.abs(fix.yaw - yaw) < 0.08)
    assert.ok(Math.abs(fix.y - home.y - dy) < 0.02)
  }
})

test('partial, inconsistent and unfamiliar views produce no confirmed location', () => {
  for (const p of [
    [0.6, 0, 0.35],
    [0, -0.3, 0, 0.325],
    [0.4, 0, 0.4, 0, 8],
    [0, 0, 0, 0, 47],
  ]) {
    assert.equal(trial(...p).fix, undefined)
  }
})

test('collecting only a visual landmark skips duplicate textures without changing its features', async () => {
  const { visualSession } = await import('../hub/vision.mjs')
  const hub = visualSession()
  const pose = { ...home, tilt: 0 }
  const data = depthScene(5, pose)
  const request = { ...data, at: 10000, session: 'a'.repeat(32), action: 'learn', gridVersion: 2 }
  const first = hub.accept({ ...request, nonce: '1'.repeat(32), index: 0 }, 10000)
  const second = hub.accept({ ...request, nonce: '2'.repeat(32), index: null }, 10000)
  assert.ok(first.cloud && first.features)
  assert.equal(first.features, features(data.photo))
  assert.equal(second.features, first.features)
  assert.equal(second.cloud, '')
  assert.equal(second.count, 0)
  assert.deepEqual(hub.geometry(request.session, 10000).tiles, [first.cloud])
})

test('sparse depth reads match the full mesh for the same pixels, including missing returns', async () => {
  const { depthReader, depthPoints } = await import('../hub/geometry.mjs')
  const { depth } = depthScene(4, home, { drop: 0.1, noise: 0.02 })
  const sample = depthReader(depth)
  const projected = depthPoints(depth)
  let n = 0
  const bytes = Buffer.from(depth.mm, 'base64')
  for (let v = 0; v < depth.h; v += 1)
    for (let u = 0; u < depth.w; u += 1) {
      if (bytes.readUInt16LE(2 * (v * depth.w + u)) === 0) assert.equal(sample(u, v), null)
      else assert.deepEqual(sample(u, v), projected[n++])
    }
  assert.equal(n, projected.length)
  assert.ok(n > 0 && n < depth.w * depth.h)
  assert.equal(sample(-1, 0), null)
  assert.equal(sample(0, depth.h), null)
})

test('a shared cabinet or wall cannot override contradicting surfaces in portrait scans', () => {
  for (const [x, z, yaw, tilt, materials] of [
    [-0.7, 0, 0.12, 0.06, [5]],
    [0, -0.2, 0, -0.15, [null, null, 5]],
  ]) {
    const pose = { ...home, x, z, yaw, tilt, roll: Math.PI / 2 }
    const saved = depthScene(5, pose)
    const views = [{ ...pose, zone: 1, features: features(saved.photo), depth: saved.depth }]
    const options = { materials, light: 6, drop: 0.08, noise: 0.035, origin }
    const other = depthScene(103, pose, options)
    const image = features(other.photo)
    assert.equal(identify(image, views).index, 0)
    assert.deepEqual(identify(image, views, other.depth), { reason: 'ambiguous' })
    const known = depthScene(5, pose, options)
    const match = identify(features(known.photo), views, known.depth)
    assert.equal(match.index, 0)
    assert.ok(Math.hypot(match.adjusted.x - x, match.adjusted.z - z) < 0.05)
  }
})

test('two depth-edge outliers on a familiar wall do not confirm a different room', () => {
  // Preserve the exact projection of trial 118 from seed 371849. Rounding
  // changes which side of an occlusion the low resolution grid samples.
  const pose = { ...home, z: -0.2, tilt: -0.15, roll: Math.PI / 2 }
  const saved = depthScene(22, pose)
  const views = [{ ...pose, features: features(saved.photo), depth: saved.depth, zone: 1 }]
  const returning = {
    x: 0.2159207107499242,
    z: -0.15,
    y: 1.4627055401355027,
    yaw: 0.01,
    roll: 1.517733304668453,
    tilt: -0.12,
  }
  for (const light of [13, 8]) {
    const { photo, depth } = depthScene(198, returning, {
      light,
      drop: 0.08,
      noise: 0.035,
      origin: { ...home, yaw: 1.2 },
      materials: [null, null, 22],
    })
    const query = features(photo)
    assert.ok(identify(query, views).inliers >= 20)
    assert.deepEqual(identify(query, views, depth), { reason: 'ambiguous' })
  }
})

test('subpixel landmarks and mesh vertices use one calibration and preserve occlusions', async () => {
  const { depthReader, landmarkReader } = await import('../hub/geometry.mjs')
  const bytes = Buffer.alloc(32)
  for (let j = 0; j < 4; j++)
    for (let i = 0; i < 4; i++) bytes.writeUInt16LE(i < 2 ? 1000 + i * 40 : 4000, (j * 4 + i) * 2)
  bytes.writeUInt16LE(0, 0)
  const f = {
    w: 4,
    h: 4,
    k: [4, 4, 2, 2],
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    mm: bytes.toString('base64'),
  }
  const point = landmarkReader(f)
  assert.deepEqual(point(0.375, 0.625), depthReader(f)(1, 2))
  assert.deepEqual(point(0.25, 0.5), { x: -0.255, y: 0, z: -1.02, u: 0.25, v: 0.5 })
  assert.equal(point(0.499, 0.5).z, -1.04)
  assert.equal(point(0.501, 0.5).z, -4)
  assert.equal(point(0.15, 0.15), null)
  for (const x of [-1, 1, Infinity, NaN]) assert.equal(point(x, 0.5), null)
})
test('a minority of slightly displaced landmarks cannot drag a depth fit sideways', async () => {
  const { alignLandmarks } = await import('../hub/geometry.mjs')
  const pairs = Array.from({ length: 32 }, (_, i) => {
    const x = (i % 8) / 4 - 1,
      z = 0.5 * Math.floor(i / 8)
    return [
      { x, y: 1, z },
      { x: x + 1 + (i % 4 === 0 ? 0.115 : 0), y: 1.3, z: z - 3 },
    ]
  })
  const hit = alignLandmarks(pairs, { x: 0, z: 0 })
  assert.ok(Math.hypot(hit.x - 1, hit.z + 3) < 0.01)
  assert.equal(hit.support, 32)
})

test('matching can interpolate enclosed pinholes but never a missing edge or a depth jump', async () => {
  const { landmarkReader, depthReader } = await import('../hub/geometry.mjs')
  const bytes = Buffer.alloc(50)
  for (let i = 0; i < 25; i++) bytes.writeUInt16LE(2300, i * 2)
  bytes.writeUInt16LE(0, 24)
  const frame = () => ({
    w: 5,
    h: 5,
    k: [4, 4, 2.5, 2.5],
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    mm: bytes.toString('base64'),
  })
  assert.equal(depthReader(frame())(2, 2), null)
  const interpolated = () => Math.abs(landmarkReader(frame())(0.5, 0.5).z + 2.3) < 1e-9
  assert.ok(interpolated())
  bytes.writeUInt16LE(3100, 26)
  assert.equal(landmarkReader(frame())(0.5, 0.5), null)
  bytes.writeUInt16LE(0, 26)
  assert.ok(interpolated())
  // Clear both diagonals on that side, leaving five samples on a half-ring.
  bytes.writeUInt16LE(0, 16)
  bytes.writeUInt16LE(0, 36)
  assert.equal(landmarkReader(frame())(0.5, 0.5), null)
})

test('a strong image with insufficient shared LiDAR cannot fall back to the reference coordinates', () => {
  const ref = refs[0]
  const depth = { ...ref.depth, mm: Buffer.alloc(ref.depth.w * ref.depth.h * 2).toString('base64') }
  assert.equal(identify(ref.features, refs).index, 0)
  assert.equal(identify(ref.features, refs, depth).reason, 'ambiguous')
  assert.equal(identify(ref.features, [{ ...ref, depth }], ref.depth).reason, 'ambiguous')
})

test('a sliver of unfamiliar background behind a matching cabinet blocks a false return', () => {
  // A cabinet covers nearly the entire image. Only 9–10 background points
  // have depth in the new view, but none agrees with the original room.
  const saved = { ...home, x: -0.6, yaw: 0.108, tilt: 0.07, roll: Math.PI / 2 }
  const opts = { width: 640, noise: 0.055, drop: 0.2 }
  const ref = depthScene(47, saved, { ...opts, light: 1, origin: { ...saved, x: 11.4, z: -4 } })
  const map = [{ ...ref.pose, depth: ref.depth, features: features(ref.photo), zone: 3 }]
  const p = {
    x: -0.7440222539007664,
    z: -0.026591984345577635,
    y: 1.368033839687705,
    yaw: -0.1028437426313758,
    roll: 1.5627921701085308,
    tilt: 0.08529277376364916,
  }
  const origin = {
    x: 1.9461323549039662,
    z: -0.6255456386134028,
    y: 1.35,
    yaw: p.yaw + 0.5250508193198433,
  }
  for (const light of [10, 15]) {
    const image = depthScene(117, p, { ...opts, origin, materials: [47], light })
    const desc = features(image.photo)
    assert.equal(identify(desc, map).index, 0)
    assert.equal(identify(desc, map, image.depth).reason, 'ambiguous')
    assert.equal(locatePhoto(image.photo, map, image.depth).reason, 'ambiguous')
  }
})

test('a sparse portrait return can use reverse matches without breaking a tie between rooms', () => {
  const capture = (p, origin, light) => {
    const scene = depthScene(41, p, { width: 640, drop: 0.52, noise: 0.055, origin, light })
    return { ...scene.pose, depth: scene.depth, features: features(scene.photo) }
  }
  const views = [-0.6, 0, 0.6].map((x, i) => {
    const p = { ...home, x, roll: Math.PI / 2, yaw: -x * 0.18, tilt: i === 1 ? -0.12 : 0.07 }
    return { ...capture(p, p, i + 1), zone: 1 }
  })
  const now = { x: -0.646, z: 0.07, y: 1.219, roll: 1.587, yaw: -0.098, tilt: -0.079 }
  const start = { ...now, x: 0, y: 1.35, z: 0, yaw: 1.28 }
  let result
  for (const light of [10, 15]) {
    const frame = capture(now, start, light)
    const match = identify(frame.features, views, frame.depth)
    result = confirm(views, result?.candidate, match, frame)
    if (light === 10) assert.equal(result.reason, 'checking')
    const ambiguous = [...views, { ...views[0], zone: 2 }]
    assert.equal(identify(frame.features, ambiguous, frame.depth).reason, 'ambiguous')
  }
  assert.ok(result.fix?.aligned)
  assert.equal(result.fix.zone, 1)
  assert.ok(Math.hypot(result.fix.x - now.x, result.fix.z - now.z) < 0.02)
})

test('a displaced foreground edge has little influence on the return heading and the blue dot', async () => {
  const { alignLandmarks } = await import('../hub/geometry.mjs')
  for (const offset of [0.08, 0.115, 0.14]) {
    for (const yaw of [0, 0.72, -1.87]) {
      const c = Math.cos(yaw),
        s = Math.sin(yaw)
      const pairs = Array.from({ length: 32 }, (_, i) => {
        const x = (i % 8) / 4 - 1,
          z = 1.5 + 0.5 * Math.floor(i / 8),
          y = 1 + (i % 5) * 0.1
        return [
          { x, y, z },
          { x: 1 + x * c - z * s + (i % 4 === 0 ? offset : 0), y: y + 0.3, z: -3 + z * c + x * s },
        ]
      })
      const fit = alignLandmarks(pairs, { x: 0, z: 0 })
      assert.equal(fit.support, 32)
      assert.ok(Math.hypot(fit.x - 1, fit.z + 3) < 0.004)
      assert.ok(Math.abs(fit.rotation - yaw) < 0.0015)
    }
  }
})

test('an unstable angle needs a consistent neighbor, and a distant duplicate still blocks the fix', () => {
  // Reproduce the oblique camera in trial 58 of the first guided suite.
  const at = { ...home, roll: Math.PI / 2 }
  const target = {
    x: -0.4620498828589916, z: 0.4276176396757364,
    y: 1.3595413462165742, yaw: -0.0497634349321015,
    tilt: -0.13335212804377078, roll: 1.6210196228420848,
  }
  const room = (i) =>
    [
      [-0.7, 0, 0.12],
      [0.55, 0, -0.06],
      [0, -0.2, 0],
    ].map(([x, z, yaw], k) => {
      const p = { ...at, x, z, yaw, tilt: k === 2 ? -0.15 : 0.06 }
      const { photo, depth, pose } = depthScene(7, p, {
        width: 640,
        origin: { ...p, x: x + 6 * i, z: z + 3 },
      })
      return { ...pose, zone: i + 1, features: features(photo), depth }
    })
  const mapped = room(2)
  const captures = [6, 13].map((light) =>
    depthScene(7, target, {
      width: 640,
      origin: { ...at, yaw: 1.2 },
      light,
      noise: 0.035,
      drop: 0.08,
    }),
  )
  function check(views) {
    let last
    for (const { photo, depth, pose } of captures) {
      const hit = locatePhoto(photo, views, depth)
      if (!last) assert.equal(confirm(views, null, hit, pose).fix, undefined)
      last = confirm(views, last?.candidate, hit, pose)
    }
    return last.fix
  }
  const fix = check(mapped)
  assert.ok(fix.aligned)
  assert.ok(Math.hypot(fix.x - 12 - target.x, fix.z - 3 - target.z) < 0.01)
  assert.equal(check([mapped[0]]), undefined)
  assert.equal(check(mapped.concat(room(4))), undefined)
})

test('both camera fits must agree with the background and share one projection per view', async () => {
  const { consistentScene } = await import('../hub/support.mjs')
  const plane = Array.from({ length: 20 }, (_, i) => {
    const p = { x: i * 0.1, y: 1, z: 2 }
    return [p, p]
  })
  const stable = { x: 0, z: 0, rotation: 0 }
  const shifted = { ...stable, x: -0.039 }
  const accepts = (original, adjusted) => {
    const reads = []
    const outcome = consistentScene(
      { inliers: plane, origin: home, original, adjusted },
      'now',
      'saved',
      (which) => {
        reads.push(which)
        return Array.from({ length: 8 }, (_, i) => ({
          x: i * 0.35 + (which === 'saved' ? 0.08 : 0),
          y: 0.8,
          z: 4,
          desc: Buffer.alloc(32, i),
        }))
      },
    )
    assert.deepEqual(reads, ['saved', 'now'])
    return outcome
  }
  assert.ok(accepts(stable, stable))
  assert.equal(accepts(stable, shifted), false)
  assert.equal(accepts(shifted, stable), false)
})

test('when only the repeated wall remains in frame, wait for independent landmarks on both sides', async () => {
  const { consistentScene } = await import('../hub/support.mjs')
  const inliers = Array.from({ length: 20 }, (_, i) => {
    const p = { x: i * 0.1, y: 1, z: 2 }
    return [p, p]
  })
  const fit = { x: 0, z: 0, rotation: 0 }
  const evidence = { inliers, origin: home, original: fit, adjusted: fit }
  const check = (visible, stored) => consistentScene(evidence, visible, stored, (n) =>
    Array.from({ length: n }, (_, i) => ({
      x: i * 0.22, y: 1, z: 3, desc: Buffer.alloc(32, i),
    })))
  assert.ok(check(0, 0))
  assert.equal(check(0, 83), false)
  assert.equal(check(83, 0), false)
  assert.equal(check(1, 10), false)
  assert.ok(check(3, 10))
  assert.ok(check(10, 3))
})

test('a high camera angle exposing only a copied wall cannot confirm an unfamiliar room', () => {
  // Two real failures of the previous matcher on generated inputs from
  // check-aim.mjs. Replay the original yaw even when guidance has improved.
  const opts = { width: 640, drop: 0.22, noise: 0.045 }
  const saved = [420, 421, 422, 423].flatMap((room, i) =>
    [-0.65, 0, 0.65].map((x, k) => {
      const p = { ...home, x, yaw: -x * 0.18, tilt: k === 1 ? -0.12 : 0.07, roll: Math.PI / 2 }
      const ref = depthScene(room, p, { ...opts, origin: { ...p, x: x + 6 * i, z: 3 }, light: k + 2 })
      return { ...ref.pose, depth: ref.depth, features: features(ref.photo), zone: i + 1 }
    }),
  )
  for (const [j, step, room, heading, target] of [
    [4, 2, 420, 2.7879535211250186, {
      x: 0.038202945888042406, z: -0.11540679044555871, y: 1.4108164070919156,
      yaw: -0.17721178791951386 + Math.PI / 9, roll: 1.5802683455406243, tilt: -0.5342174751311541,
    }],
    [10, 0, 422, 1.5725458357483149, {
      x: 0.43214550241827965, z: 0.24942817527335137, y: 1.280980956405401,
      yaw: 0.1283661170816049, roll: 1.5285658307934666, tilt: -0.5568378476193174,
    }],
  ]) {
    const origin = { ...target, x: 0, z: 0, y: 1.35, yaw: target.yaw + heading }
    let result
    for (const k of [step, step + 1]) {
      const v = depthScene(600 + j, target, {
        ...opts, origin, materials: [null, null, room], light: 5 + ((k * 7) % 11),
      })
      const match = locatePhoto(v.photo, saved, v.depth)
      result = confirm(saved, result?.candidate, match, origin)
      assert.equal(result.fix, undefined)
    }
  }
})
