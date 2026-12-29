// Compare Track Me with the original and current iPhone sampling on the
// same synthetic 256 x 192 sensor inputs. Also check reopening an old walk.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { depthGrid } from '../phone/grid.js'
import { decodeSurface } from '../src/surfaces.js'
import { angledScene } from '../tests/angled-scene.js'
import { depthScene } from '../tests/depth-scene.js'
import { locatePhoto, features } from '../hub/vision.mjs'
import { confirm } from '../phone/places.js'

const root = mkdtempSync(join(tmpdir(), 'walktrace-depth-'))
const sampler = join(root, 'sampler')
const at = { x: 0, y: 1.35, z: 0, yaw: 0, roll: Math.PI / 2 }
const rooms = [34, 57, 67, 83]
let seed = 314719
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296

function sampleTiles(input) {
  assert.equal(input.length, 256 * 192 * 2)
  return execFileSync(sampler, ['--tiles'], { input, timeout: 5000 })
}

function capture(room, p, origin, light, drop, materials = []) {
  const { photo, depth } = depthScene(room, p, {
    origin,
    light,
    drop,
    width: 640,
    depthWidth: 256,
    noise: 0.045,
    materials,
  })
  const grids = sampleTiles(Buffer.from(depth.mm, 'base64'))
  const n = 96 * 72 * 2
  assert.equal(grids.length, 2 * n)
  const tiles = [0, 1].map((i) => ({
    w: 96,
    h: 72,
    m: depth.m,
    k: depth.k.map((v) => (v * 96) / 256),
    mm: grids.subarray(i * n, (i + 1) * n).toString('base64'),
  }))
  return { photo, tiles, origin }
}

function checkMesh(drop) {
  const errors = [[], []]
  let state = 726491
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296
  const linear = Array.from({ length: 256 }, (_, i) => i / 255)
  for (let i = 0; i < 8; i++) {
    const { ray, depth } = angledScene({ x: 0.33 * Math.sin(i), yaw: 0.23 * Math.cos(i) })
    const raw = Buffer.alloc(256 * 192 * 2)
    for (let v = 0; v < 192; v++)
      for (let u = 0; u < 256; u++) {
        const p = ray(((u + 0.5) * 96) / 256, ((v + 0.5) * 72) / 192)
        if (random() >= drop && p.d < 5.9)
          raw.writeUInt16LE(Math.round(1000 * p.d + 36 * (random() - 0.5)), (v * 256 + u) * 2)
      }
    const grids = sampleTiles(raw)
    const n = depth.w * depth.h
    for (const side of [0, 1]) {
      const bytes = grids.subarray(2 * n * side, 2 * n * (side + 1))
      const tile = depthGrid({ ...depth, mm: bytes.toString('base64') }, Buffer.alloc(n * 3))
      const { position, indices, mesh } = decodeSurface(tile, linear)
      assert.ok(mesh)
      const labels = []
      for (let j = 0; j < n; j++) {
        if (!bytes.readUInt16LE(j * 2)) continue
        const x = (j % 96) + 0.5,
          y = Math.floor(j / 96) + 0.5
        const p = ray(x, y)
        // A source beam can be across the panel boundary from the
        // calibrated tile center. Score only like-for-like surface points.
        const actual = ray(
          ((Math.floor((x * 256) / 96) + 0.5) * 96) / 256,
          ((Math.floor((y * 192) / 72) + 0.5) * 72) / 192,
        )
        labels[j] = actual.panel
        if (actual.panel !== p.panel) continue
        errors[side].push(
          1000 *
            Math.hypot(position[3 * j] - p.x, position[3 * j + 1] - p.y, position[3 * j + 2] - p.z),
        )
      }
      for (let j = 0; j < indices.length; j += 3) {
        const label = labels[indices[j]]
        assert.ok(
          label !== undefined &&
            label === labels[indices[j + 1]] &&
            label === labels[indices[j + 2]],
        )
      }
    }
  }
  assert.equal(errors[0].length, errors[1].length)
  const p90 = errors.map((e) => e.sort((a, b) => a - b)[Math.ceil(0.9 * e.length) - 1])
  console.log(
    drop,
    errors[0].length,
    'mesh points, p90 mm old / new',
    ...p90.map((v) => v.toFixed(2)),
  )
  assert.ok(p90[1] < p90[0])
}

function compare(drop) {
  const maps = [[], []]
  for (const [i, room] of rooms.entries()) {
    for (const [j, x] of [-0.6, 0, 0.6].entries()) {
      const p = { ...at, x, tilt: j === 1 ? -0.12 : 0.07, yaw: -x * 0.18 }
      const saved = { ...p, x: x + i * 6, z: -4 }
      const { photo, tiles } = capture(room, p, saved, j + 1, drop)
      const desc = features(photo)
      for (const [k, depth] of tiles.entries())
        maps[k].push({ ...saved, zone: i + 1, features: desc, depth })
    }
  }

  const methods = [
    { mode: 'original', views: maps[0], tile: 0 },
    { mode: 'updated', views: maps[1], tile: 1 },
    { mode: 'old map', views: maps[0], tile: 1 },
  ].map((m) => ({ ...m, errors: new Map() }))
  const trials = 48
  for (let t = 0; t < trials + 24; t++) {
    const i = t % rooms.length
    const p = {
      x: rand() * 1.5 - 0.75,
      z: rand() * 0.62 - 0.31,
      y: 1.17 + 0.36 * rand(),
      yaw: 0.36 * rand() - 0.18,
      tilt: 0.28 * rand() - 0.14,
      roll: at.roll + rand() * 0.14 - 0.07,
    }
    const heading = rand() * Math.PI * 2 - Math.PI
    const x = rand() * 4 - 2,
      z = rand() * 4 - 2
    const negative = t >= trials
    const materials =
      !negative || t % 3 === 0 ? [] : t % 3 === 1 ? [rooms[i]] : [null, null, rooms[i]]
    for (const method of methods) method.previous = null
    for (let k = 0; k < 3; k++) {
      const step = t % 2 ? 0.16 * k : 0
      const pose = { ...p, x: p.x + step }
      const origin = {
        ...at,
        x: x + Math.cos(heading) * step,
        z: z + Math.sin(heading) * step,
        yaw: p.yaw + heading,
        roll: p.roll,
        tilt: p.tilt,
      }
      const scan = capture(negative ? 255 + t : rooms[i], pose, origin, 10 + 5 * k, drop, materials)
      for (const method of methods) {
        if (method.errors.has(t)) continue
        const match = locatePhoto(scan.photo, method.views, scan.tiles[method.tile])
        const result = confirm(method.views, method.previous, match, scan.origin)
        method.previous = result.candidate
        if (!result.fix) continue
        assert.ok(!negative && result.fix.zone === i + 1 && result.fix.aligned, method.mode)
        const mm = 1000 * Math.hypot(result.fix.x - pose.x - 6 * i, result.fix.z - pose.z + 4)
        assert.ok(mm < 100)
        method.errors.set(t, mm)
      }
      if (methods.every((m) => m.errors.has(t))) break
    }
  }
  const shared = [...methods[0].errors.keys()].filter((t) => methods.every((m) => m.errors.has(t)))
  assert.ok(shared.length >= 42)
  for (const m of methods.slice(1)) assert.ok(m.errors.size >= methods[0].errors.size)
  for (const { mode, errors } of methods) {
    const values = shared.map((t) => errors.get(t)).sort((a, b) => a - b)
    const mean = values.reduce((a, b) => a + b) / values.length
    console.log(
      drop,
      mode,
      errors.size,
      'of',
      trials,
      'matched',
      values.length,
      'mean / p90 / max mm',
      mean.toFixed(2),
      values[Math.ceil(values.length * 0.9) - 1].toFixed(2),
      values.at(-1).toFixed(2),
    )
  }
}
try {
  execFileSync('swiftc', [
    '-O',
    'phone/modules/walktrace/ios/DepthSampling.swift',
    'scripts/check-sampling.swift',
    '-o',
    sampler,
  ])
  execFileSync(sampler, [], { stdio: 'inherit' })
  for (const drop of [0, 0.17, 0.32]) checkMesh(drop)
  for (const drop of [0.17, 0.32]) compare(drop)
} finally {
  rmSync(root, { recursive: true, force: true })
}
