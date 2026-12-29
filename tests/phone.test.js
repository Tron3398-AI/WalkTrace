import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sight, corner, area, move, parsePair } from '../phone/survey.js'
import { receiver } from '../src/link.js'
import { wiredPhone } from '../hub/usb.mjs'

test('automatic pairing selects a single wired, trusted development iPhone', () => {
  const p = {
    hardware: { reality: 'physical', productType: 'iPhone18,1', udid: 'a' },
    connection: { pairingState: 'paired', state: 'connected', transportType: 'wired' },
    state: { developerModeStatus: { enabled: {} } },
  }
  const devices = [{ properties: p }]
  assert.equal(wiredPhone(devices), 'a')
  assert.throws(() => wiredPhone(devices, 'b'))
  for (const change of [
    { hardware: { ...p.hardware, reality: 'simulator' } },
    { hardware: { ...p.hardware, productType: 'iPad16,3' } },
    { connection: { ...p.connection, state: 'unavailable' } },
    { connection: { ...p.connection, transportType: 'localNetwork' } },
    { connection: { ...p.connection, pairingState: 'unpaired' } },
    { state: { developerModeStatus: { disabled: {} } } },
  ]) assert.throws(() => wiredPhone([{ properties: { ...p, ...change } }]))
  devices.push({ properties: { ...p, hardware: { ...p.hardware, udid: 'b' } } })
  assert.throws(() => wiredPhone(devices))
  assert.equal(wiredPhone(devices, 'b'), 'b')
})

test('one room surveyed from a fixed camera height produces a square in meters', () => {
  const center = { x: 1, z: -2 }
  const measurements = [0, -Math.PI / 2, -Math.PI, (-3 * Math.PI) / 2].map((alpha) =>
    corner(center, sight({ alpha, beta: Math.PI / 4, gamma: 0 }, 0), 1.5),
  )
  assert.ok(Math.abs(area(measurements) - 4.5) < 1e-6)
  assert.ok(Math.abs(measurements[0].z + 3.5) < 1e-6)
  assert.ok(Math.abs(measurements[1].x - 2.5) < 1e-6)
})
test('reject a level, sideways or out of range camera sighting', () => {
  for (const [beta, gamma] of [
    [Math.PI / 2, 0],
    [1, 1],
    [0, 0],
    [1.42, 0],
  ]) {
    assert.equal(corner({ x: 0, z: 0 }, sight({ alpha: 0, beta, gamma }, 0), 1.6), null)
  }
})
test('batched steps retain a turn made during the update interval', () => {
  const path = move(
    { x: 0, z: 0 },
    [
      { yaw: 0, at: 500 },
      { yaw: Math.PI / 2, at: 1000 },
    ],
    2,
    1000,
    0.75,
  )
  assert.equal(path.length, 2)
  assert.equal(path[1].x, 0.75)
  assert.equal(path[1].z, -0.75)
})
test('the camera and launch link accept the same private hub code', () => {
  const secret = 'a'.repeat(32)
  for (const address of ['10.0.0.7', '172.22.0.2', '192.168.2.10']) {
    assert.deepEqual(
      parsePair('exp://' + address + ':8082/--/join/' + secret),
      parsePair(address + '/' + secret),
    )
  }
  assert.equal(parsePair('exp://203.0.113.1:8082/--/join/' + secret), null)
  assert.equal(parsePair('10.0.0.1/bad'), null)
})
test('room outlines are bounded, isolated by session and expire with the route', () => {
  const hub = receiver(),
    now = Date.now()
  const points = [
    { x: 1, z: 0 },
    { x: 2, z: 1 },
    { x: 1, z: 1 },
  ]
  const p = { type: 'point', session: 'a'.repeat(32), source: 'steps', at: now, x: 1, z: 0.5, seg: 0 }
  assert.equal(hub.accept({ ...p, rooms: [[null, null, null]] }, now), null)
  assert.equal(hub.accept({ ...p, rooms: [points.slice(1)] }, now), null)
  assert.ok(hub.accept({ ...p, rooms: [points] }, now))
  assert.deepEqual(hub.read(now).rooms, [points])
  assert.ok(hub.accept({ ...p, session: 'b'.repeat(32), at: now + 1 }, now + 1))
  assert.deepEqual(hub.read(now + 1).rooms, [])
  hub.accept({ ...p, at: now + 2, rooms: [points] }, now + 2)
  assert.deepEqual(hub.read(now + 31000).rooms, [])
})
