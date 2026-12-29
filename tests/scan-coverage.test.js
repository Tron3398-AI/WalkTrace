import test from 'node:test'
import assert from 'node:assert/strict'
import { scanReadout } from '../hub/dashboard.js'
import { depthGrid } from '../phone/grid.js'
import { guidance, viewCoverage } from '../phone/metrics.js'
import { mapContext } from '../phone/places.js'
import { sharePreview } from '../phone/preview.js'
import { receiver } from '../src/link.js'

const pose = { x: 0, y: 1.35, z: 0, yaw: 0, tilt: 0 }
const ref = { ...pose, zone: 1 }
function tile(count, change = {}) {
  const mm = Buffer.alloc(96)
  for (let i = 0; i < count; i++) mm.writeUInt16LE(1400, i * 2)
  const frame = {
    w: 8, h: 6, mm: mm.toString('base64'), k: [7, 7, 4, 3],
    m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1.35, 0, 1],
  }
  return { ...ref, count, cloud: depthGrid(frame, new Uint8Array(144)), ...change }
}
function walk(...surfaces) {
  return {
    native: true, nativePose: pose, zone: 1, path: [pose],
    names: ['Home', 'Office', 'Hall'], views: [ref], rooms: [], surfaces,
  }
}
test('the live grid follows actual range samples, even without recognition features', () => {
  const scan = walk()
  assert.equal(viewCoverage(scan).cue, 'start')
  assert.deepEqual(viewCoverage(scan).sectors[0], [false, false, false])
  scan.surfaces.push(tile(12, { count: 999 }))
  assert.equal(viewCoverage(scan).fractions[0][1], 0.25)
  assert.equal(viewCoverage(scan).cue, 'sparse')
  assert.match(guidance(scan, 10), /Sparse depth/)
  scan.surfaces[0] = tile(42)
  scan.views = []
  assert.equal(viewCoverage(scan).fractions[0][1], 0.875)
  assert.equal(viewCoverage(scan).cue, 'landmark')
  scan.views.push(ref)
  scan.surfaces.push(tile(2))
  assert.equal(viewCoverage(scan).fractions[0][1], 0.875)
  assert.equal(viewCoverage(scan).cue, 'side')
})
test('adjacent rooms, stale positions and incomplete headers do not add local depth', () => {
  const other = walk(tile(48, { zone: 2, x: 0.2 }), tile(48, { x: 1.5 }), tile(0))
  for (const [byte, value] of [[0, 0], [2, 0], [4, 3], [6, 49], [8, 1]]) {
    const bytes = Buffer.from(tile(48).cloud, 'base64')
    bytes[byte] = value
    other.surfaces.push(tile(48, { cloud: bytes.toString('base64') }))
  }
  for (const cloud of ['bad', '?'.repeat(444), tile(48).cloud.slice(0, 432)])
    other.surfaces.push(tile(48, { cloud }))
  assert.ok(viewCoverage(other).fractions.flat().every((v) => !v))
  assert.equal(viewCoverage({}).active, -1)
  const old = viewCoverage({ path: [{ ...pose, yaw: 1 }], views: [ref], yaw: 0 })
  assert.equal(old.active, 0)
  assert.equal(old.sectors[0][1], true)
  for (const change of [{ active: false }, { lost: true }, { nativePose: { ...pose, yaw: NaN } }]) {
    const state = viewCoverage({ ...walk(tile(24)), ...change })
    assert.equal(state.active, -1)
    assert.equal(state.cue, undefined)
  }
})
test('coverage coaching uses the missing depth band and wraps around the back of the phone', () => {
  const scan = walk(tile(48), tile(32, { yaw: 1 }))
  scan.views.push({ ...ref, tilt: -0.42 })
  assert.match(guidance(scan, 2), /Tilt up/)
  scan.nativePose = { ...pose, yaw: -Math.PI + 0.01, tilt: -0.32 }
  scan.surfaces.push(tile(24, { yaw: Math.PI - 0.01, tilt: -0.32 }))
  const { active, row, fractions } = viewCoverage(scan)
  assert.equal(row, 0)
  assert.equal(active, 4)
  assert.equal(fractions[active][row], 0.5)
  assert.match(guidance(scan, 3), /Tilt down/)
  scan.surfaces.push(tile(32, { yaw: 1, tilt: 0.33 }))
  assert.equal(viewCoverage(scan).cue, 'varied')
  assert.match(guidance({ ...scan, angularSpeed: 72 }, 4), /Slow down/)
  scan.surfaces.splice(0, 2)
  assert.equal(viewCoverage(scan).cue, 'middle')
})
test('the Mac receives a fixed scan instruction only while surveying', async () => {
  const scan = walk(tile(12))
  const context = mapContext(scan)
  assert.equal(context.surfaceCue, 'sparse')
  assert.ok(!JSON.stringify(context).includes('cloud'))
  assert.equal(mapContext(scan, true).surfaceCue, undefined)
  assert.equal(mapContext({ ...scan, lost: true }).surfaceCue, undefined)
  const point = {
    type: 'point', at: 5000, source: 'camera', session: 'b'.repeat(32), x: 0, z: 0, seg: 0,
    motion: { yaw: 0, steps: 0, active: true, scanning: false }, context,
  }
  const state = receiver()
  for (const surfaceCue of [null, [], 'toString', 'untrusted', 1])
    assert.equal(state.accept({ ...point, context: { ...context, surfaceCue } }, 5000), null)
  assert.ok(state.accept(point, 5000))
  const display = { ...state.read(5150), surfaces: 1 }
  assert.equal(scanReadout()(display).guide, guidance(scan, 5000))
  let sent
  await sharePreview(scan, {
    view: async () => ({ preview: true }),
    send: async (p, rooms, seg, motion, packet) => { sent = packet },
  }, () => true, () => {}, () => {})
  assert.equal(sent.preview, true)
  assert.equal(sent.surfaceCue, undefined)
  assert.equal(sent.lens, undefined)
})
