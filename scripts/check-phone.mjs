import { randomBytes } from 'node:crypto'
import { decodeSurface } from '../src/surfaces.js'
import { surfacePreview } from '../phone/surface-preview.js'
import { picture } from '../tests/scene.js'
import { mapCapacity } from '../phone/capacity.js'
import { cellSync } from '../phone/cell-sync.js'
import { mapContext } from '../phone/places.js'
import { visualLoop } from '../phone/visual.js'
import { acceptPose } from '../phone/spatial.js'
import { sharePreview } from '../phone/preview.js'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { parsePair } from '../phone/survey.js'
import { pair, pack, unpack } from '../src/link.js'
import { clearOfWalls, validate } from '../src/core.js'
const require = createRequire(new URL('../phone/package.json', import.meta.url))
const { prepareZXingModule, readBarcodes } = require('zxing-wasm/reader')
prepareZXingModule({
  overrides: { wasmBinary: readFileSync('phone/node_modules/zxing-wasm/dist/reader/zxing_reader.wasm') },
})
const native = process.argv.includes('--native')
const scratch = mkdtempSync(join(tmpdir(), 'walktrace-test-'))
const feed = join(scratch, 'power.json')
const server = spawn(process.execPath, ['hub/start.mjs', native ? '--native' : '--phone'], {
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, WALKTRACE_RSSI_FILE: feed, WALKTRACE_DEVICE: 'test-device' },
})
try {
  await once(server.stdout, 'data', { signal: AbortSignal.timeout(3500) })
  const root = 'http://127.0.0.1:4199/'
  for (let i = 0; i < 100; i++) {
    const { stage } = await (await fetch(root + 'route')).json()
    if (stage === (native ? 'installed' : 'ready')) break
    if (stage === 'login') throw Error('Sign into the Expo CLI before this test')
    if (stage === 'failed' || i === 99) throw Error('Expo launcher did not become ready')
    await delay(500)
  }
  const page = await (await fetch(root)).text()
  const filePage = await (await fetch(root + 'replay')).text()
  assert.ok(filePage.includes('<body data-file-view>'))
  assert.ok(!filePage.includes('id="hub-walk"'))
  const n = Number(page.match(/viewBox="-4 -4 (\d+)/)[1])
  const width = n * 6,
    data = new Uint8ClampedArray(width * width * 4).fill(255)
  for (const [, x, y] of page.matchAll(/M(\d+) (\d+)h1v1h-1Z/g)) {
    for (let a = 0; a < 6; a++)
      for (let b = 0; b < 6; b++) {
        const start = 4 * ((6 * (4 + Number(y)) + b) * width + (6 * (4 + Number(x)) + a))
        data.fill(0, start, start + 3)
      }
  }
  const list = await readBarcodes({ data, width, height: width }, { formats: ['QRCode'] })
  const parsed = parsePair(list[0]?.text)
  if (!parsed) throw Error('QR did not decode')
  const { host, key } = await pair(parsed.host + '/' + parsed.secret)
  const base = 'http://' + host + ':8082/'
  if (native) {
    assert.match(page, /data-stage="installed"/)
    assert.equal((await fetch(base)).status, 404)
  } else {
    const manifest = await (
      await fetch(base, { headers: { accept: 'application/expo+json', 'expo-platform': 'ios' } })
    ).json()
    assert.equal(manifest.runtimeVersion, 'exposdk:58.0.0')
    assert.ok(manifest.extra.expoGo.username)
    assert.equal(new URL(manifest.launchAsset.url).origin, base.slice(0, -1))
    const bundle = await (await fetch(manifest.launchAsset.url)).arrayBuffer()
    assert.ok(bundle.byteLength > 1000000)
    for (const text of [
      'Map my home',
      'Track me',
      'WalkTraceScanner',
      'Move or turn for another view',
      'Save map',
      'Nearby views',
      'Edit room',
      'Save a copy',
    ])
      assert.ok(Buffer.from(bundle).includes(text), text)
  }
  const send = (body) => fetch(base + 'point', { method: 'POST', body })
  assert.equal((await send('test')).status, 400)
  let session = randomBytes(16).toString('hex')
  const nonce = randomBytes(16).toString('hex')
  const probe = await fetch(base + 'probe', {
    method: 'POST',
    body: await pack(key, { session, nonce, at: Date.now() }),
  })
  const metrics = await unpack(key, await probe.text())
  assert.equal(metrics.nonce, nonce)
  assert.equal(metrics.dbm, null)
  assert.equal((await (await fetch(root + 'route')).json()).paired, false)
  writeFileSync(feed, JSON.stringify({ device: 'test-device', at: Date.now(), dbm: -62 }))
  const hello = { session, nonce: randomBytes(16).toString('hex'), pairing: true }
  const check = async (at) =>
    fetch(base + 'probe', {
      method: 'POST',
      body: await pack(key, { ...hello, at }),
    })
  assert.equal((await check(Date.now() - 30000)).status, 400)
  assert.equal((await (await fetch(root + 'route')).json()).paired, false)
  const ack = await unpack(key, await (await check(Date.now())).text())
  assert.equal(ack.nonce, hello.nonce)
  assert.equal(ack.dbm, null)
  const ready = await (await fetch(root + 'route')).json()
  assert.equal(ready.paired, true)
  assert.equal(ready.live, false)
  assert.equal(ready.points.length, 0)
  assert.equal(ready.rooms.length, 0)
  assert.ok(!ready.context)
  const measured = await fetch(base + 'probe', {
    method: 'POST',
    body: await pack(key, { session, nonce: randomBytes(16).toString('hex'), at: Date.now() }),
  })
  const { dbm } = await unpack(key, await measured.text())
  assert.equal(dbm, -62)
  const msg = {
    type: 'point',
    session: 'a'.repeat(32),
    source: 'steps',
    at: Date.now(),
    x: 0.8,
    z: 1.1,
    seg: 0,
    motion: { steps: 6, yaw: 1.2, active: true, scanning: true },
    rooms: [
      [
        { x: 0, z: 0 },
        { x: 3, z: 0 },
        { x: 0, z: 3 },
      ],
    ],
  }
  const res = await send(await pack(key, msg))
  assert.equal((await unpack(key, await res.text())).at, msg.at)
  const route = await (await fetch(root + 'route')).json()
  assert.equal(route.live, true)
  assert.equal(route.rooms.length, 1)
  assert.equal(route.points.at(-1).steps, 6)
  const walk = validate(await (await fetch(root + 'walk')).json())
  assert.equal(walk.walls.length, 3)
  const channel = {
    async view(action, extra = {}) {
      const nonce = randomBytes(16).toString('hex')
      const body = await pack(key, { action, nonce, session, at: Date.now(), ...extra })
      const res = await fetch(base + 'view', { method: 'POST', body })
      assert.equal(res.status, 200)
      const reply = await unpack(key, await res.text(), 2400000)
      assert.equal(reply.nonce, nonce)
      assert.equal((await fetch(base + 'view', { method: 'POST', body })).status, 400)
      return reply
    },
  }
  const dataMap = {
    native,
    surfaces: [],
    path: [],
    views: [],
    names: ['Home', 'Office', 'Hall'],
    latency: [{ x: 1, z: 0, ms: 17 }],
    cells: [{ x: 1, z: 0, ms: 17, n: 1, jitter: 0, loss: 0, dbm, quality: 2 }],
    tracker: { state: { yaw: 0 } },
    ready: true,
  }
  let now = Date.now(),
    image
  const camera = async () => image
  // The simulated camera advances faster than real time. Carry its age
  // into the real network clock without sending a future shutter.
  const liveContext = (s, at) =>
    mapContext({ ...s, fixAt: s.fix ? at - (now - s.fixAt) : undefined }, true, s.fix, s.reason)
  const learn = visualLoop(
    dataMap,
    channel,
    camera,
    () => {},
    () => now,
  )
  for (const zone of [0, 1, 2]) {
    dataMap.zone = zone
    now += 1300
    dataMap.tracker.state.at = now
    dataMap.path.push({ x: zone * 4, z: 0 })
    const bytes = Buffer.alloc(80 * 60 * 2)
    for (let j = 0; j < 80 * 60; j++) bytes.writeUInt16LE(2100, j * 2)
    if (native && zone === 2) {
      for (let j = 3; j < 57; j += 6) {
        for (let i = 3; i < 77; i += 6) bytes.writeUInt16LE(0, 2 * (80*j + i))
      }
    }
    image = {
      photo: picture(zone + 1),
      depth: {
        w: 80,
        h: 60,
        mm: bytes.toString('base64'),
        k: [65, 65, 40, 30],
        m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, zone * 4, 1.35, 0, 1],
      },
    }
    if (native && zone === 0) {
      const mm=Buffer.alloc(256*192*2)
      for(let j=0;j<256*192;j++) mm.writeUInt16LE(2100,2*j)
      image.nativeDepth={w:256,h:192,mm:mm.toString('base64')}
    }
    await learn.tick()
    if (image.nativeDepth) {
      assert.deepEqual(dataMap.surfaces[zone].nativeDepth, image.nativeDepth)
      assert.equal(surfacePreview(dataMap.surfaces[zone]).native, true)
      assert.equal(dataMap.views[zone].nativeDepth, undefined)
      assert.deepEqual(dataMap.views[zone].depth, image.depth)
    }
    assert.equal(dataMap.views.length, zone + 1)
    assert.ok((native ? dataMap.surfaces[zone] : dataMap.views[zone]).cloud.length > 1000)
  }
  let scanDisplay
  if (native) {
    for (const x of [2, 2.25]) {
      const nativePose = { x, y: 1.37, z: 0, tilt: -0.17, yaw: 0.34 }
      const point = {
        ...msg, source: 'camera', session, at: Date.now(), x, z: 0,
        motion: { steps: 0, active: true, scanning: false, yaw: nativePose.yaw },
        context: mapContext({ ...dataMap, nativePose }),
      }
      assert.equal((await send(await pack(key, point))).status, 200)
      await delay(5)
    }
    const screen = await (await fetch(root + 'route', {
      headers: { 'X-WalkTrace-Display': 'latest' },
    })).json()
    const history = await (await fetch(root + 'route')).json()
    scanDisplay = screen.displayId
    assert.ok(Number.isSafeInteger(scanDisplay))
    assert.equal(history.displayId, scanDisplay)
    assert.ok(!JSON.stringify(screen).includes(session))
    assert.equal(screen.points.length, 1)
    assert.equal(history.points.length, 2)
    assert.deepEqual(screen.points[0], history.points.at(-1))
    assert.equal(screen.context.surfaceCue, 'start')
    assert.equal(screen.points[0].x, 2.25)
    assert.equal(screen.points[0].y, 1.37)
    assert.equal(screen.points[0].tilt, -0.17)
    assert.deepEqual(screen.context.path, dataMap.path)
    const enhanced = { headers: { 'X-WalkTrace-Preview': 'enhanced' } }
    const geometry = await (await fetch(root + 'geometry', enhanced)).json()
    const phoneOverlay = surfacePreview(dataMap.surfaces[2])
    assert.ok(phoneOverlay.filled > 0)
    assert.deepEqual(geometry.overlays[2], phoneOverlay)
    const change = await (await fetch(root + 'geometry?since=' + (geometry.version - 1), enhanced)).json()
    assert.deepEqual(change.changes, [{ index: 2, cloud: geometry.tiles[2], overlay: phoneOverlay }])
    assert.equal((await (await fetch(root + 'geometry')).json()).overlays, undefined)
    const correction = phoneOverlay.surface || phoneOverlay.delta
    assert.ok(correction && !JSON.stringify(dataMap).includes(correction))
    // Test the actual phone protocol and replay export with a very short
    // crossing in a long route and a later tracking interruption.
    const outline = (left, right) => [
      { x: left, z: -2 }, { x: right, z: -2 }, { x: right, z: 2 }, { x: left, z: 2 },
    ]
    const rooms = [outline(0, 4), outline(4.1, 8)]
    const path = Array.from({ length: 2700 }, () => ({ x: 3.5, z: 0 }))
    path[1202] = { x: 4.6, z: 0 }
    path.push({ x: 3.5, z: 1 }, { x: 4.6, z: 1, seg: 1 })
    const context = mapContext({ ...dataMap, rooms, zones: [1, 2], path })
    const crossing = { ...msg, session, source: 'camera', rooms, context, at: Date.now(), ...path.at(-1) }
    assert.equal((await send(await pack(key, crossing))).status, 200)
    const replay = validate(await (await fetch(root + 'walk')).json())
    assert.deepEqual(replay.tiles, dataMap.surfaces.map((t) => t.cloud))
    assert.ok(!JSON.stringify(replay).includes(correction))
    assert.equal(replay.points.at(-1).seg, 1)
    assert.equal(replay.points.at(-2).seg, 0)
    assert.ok(clearOfWalls({ x: 4.05, z: 0 }, replay.walls))
    assert.equal(clearOfWalls({ x: 4.05, z: 1 }, replay.walls), false)
    console.log('Live direction, latest display, route breaks and doorway export passed')
    if (process.argv.includes('--dropout')) {
      // Keep the phone's copy while letting the actual hub retention timers run.
      await delay(31000)
      const idle = await (await fetch(root + 'route')).json()
      assert.equal(idle.context,null)
      assert.equal(idle.live,false)
      const reconnect = async () => {
        const context = { ...crossing.context, surfaceCount: learn.surfaceCount() }
        const request = { ...crossing, at: Date.now(), context }
        const res = await send(await pack(key,request))
        assert.equal(res.status,200)
        return (await unpack(key,await res.text())).missing
      }
      // The first pulse also wakes a worker whose expiry timer has yet to fire.
      await reconnect()
      await delay(300)
      const lost = await reconnect()
      assert.deepEqual(lost,[0,1,2])
      assert.equal((await fetch(root+'map')).status,503)
      await learn.repair(lost)
      assert.deepEqual(await reconnect(),[])
      const resumed = validate(await (await fetch(root+'walk')).json())
      assert.deepEqual(resumed.tiles,replay.tiles)
      assert.deepEqual(resumed.scan.cells,replay.scan.cells)
      assert.deepEqual(resumed.scan.rooms,replay.scan.rooms)
      console.log('Recovered all measured surfaces, rooms and Wi-Fi cells after a 31-second interruption')
    }
  }
  learn.stop()
  await channel.view('close')
  session = randomBytes(16).toString('hex')
  const saved = JSON.parse(JSON.stringify(dataMap))
  saved.lookup = true
  const find = visualLoop(
    saved,
    channel,
    camera,
    () => {},
    () => now,
  )
  for (const [img, expected] of [
    [picture(2, 8, 12), -1],
    [picture(2, -8, 14, 1.035, 8), 1],
    [picture(0), -1],
  ]) {
    image = img
    now += 1200
    await find.tick()
    assert.equal(saved.fix?.index ?? -1, expected)
    const context = liveContext(saved, Date.now())
    if (native && expected < 0) {
      if (context.reason === 'low-detail') context.tiltBy = -24
      else context.turn = 20
    }
    const msg2 = {
      ...msg,
      at: Date.now(),
      source: 'visual',
      session,
      context,
      x: saved.fix?.x,
      z: saved.fix?.z,
      motion: undefined,
    }
    assert.equal((await send(await pack(key, msg2))).status, 200)
    const route = await (await fetch(root + 'route')).json()
    assert.ok(!JSON.stringify(route).includes('features'))
    if (native) {
      assert.notEqual(route.displayId, scanDisplay)
      const stale = await fetch(root + 'geometry', {
        headers: { 'X-WalkTrace-Display-Id': String(scanDisplay) },
      })
      assert.equal(stale.status, 409)
    }
    assert.equal(route.context.match, expected)
    assert.equal(route.context.turn, context.turn)
    assert.equal(route.context.tiltBy, context.tiltBy)
    if (expected < 0) assert.equal(route.context.heading, undefined)
    assert.equal(route.context.cells[0].quality, 2)
    assert.equal(route.context.matchLabel, expected === 1 ? 'Near Office' : undefined)
    assert.equal(route.points.length, expected < 0 ? 0 : 1)
    const html = await (await fetch(root + 'map')).text()
    const snapshot = JSON.parse(html.match(/id="hub-walk">(.+?)<\/script>/)[1])
    const walk = validate(snapshot.walk)
    assert.equal(walk.scan.cells[0].quality, 2)
    assert.equal(walk.scan.cells[0].dbm, -62)
    assert.equal(walk.scan.rooms.length, 1)
    assert.equal(walk.scan.views.length, 3)
    assert.ok(!JSON.stringify(walk.scan).includes('features'))
    assert.equal(walk.points.length, 3)
    assert.equal(walk.tiles.length, 3)
    const surface = decodeSurface(
      walk.tiles[1],
      Array.from({ length: 256 }, (_, v) => v / 255),
    )
    assert.equal(surface.mesh, true)
    assert.equal(surface.precise, native)
    if (native) assert.ok(surface.texture)
    assert.equal(surface.count, 80 * 60)
    assert.equal(surface.indices.length, 79 * 59 * 6)
    assert.equal(walk.latency.length, 1)
    assert.equal(walk.samples[0].values.pairedAP, -62)
    assert.equal(walk.rooms[0].name, 'Office')
    assert.equal(snapshot.location?.x, expected < 0 ? undefined : 4)
    assert.equal(walk.points.at(-1).x, 8)
  }
  if (native) {
    // A return walk starts in its own local coordinate frame. Translating a
    // textured plane by 32 pixels at 2.1 m simulates a lateral camera shift.
    // The visit starts 23 cm lower in its own frame even though the
    // shutter sees the same shelf at the same height as the saved scan.
    const pose = { normal: true, x: 0, y: 1.12, z: 0, yaw: 0, tilt: 0 }
    const depth = structuredClone(saved.views[1].depth)
    depth.m[12] = 0
    depth.m[13] = pose.y
    saved.tracker.state.samples = 0
    for (const light of [4, 8]) {
      now += 1200
      acceptPose(saved, pose, now)
      image = { photo: picture(2, 32, 0, 1, light), depth, pose }
      await find.tick()
      if (light === 4) assert.equal(saved.fix, null)
    }
    assert.equal(saved.fix?.aligned, true)
    const expected = 4 - ((32 / 320) * depth.w * 2.1) / depth.k[0]
    assert.ok(Math.abs(saved.fix.x - expected) < 0.06)
    const first = saved.fix
    now += 150
    assert.ok(Math.abs(first.y - 1.35) < 0.01)
    acceptPose(saved, { ...pose, x: 0.18, y: pose.y + 0.17 }, now)
    assert.ok(Math.abs(saved.fix.y - first.y - 0.17) < 1e-6)
    assert.ok(Math.abs(saved.fix.x - first.x - 0.18) < 0.01)
    const { x, z } = saved.fix
    const sentAt = Date.now()
    const point = {
      type: 'point',
      at: sentAt,
      session,
      source: 'visual',
      seg: 0,
      x,
      z,
      context: liveContext(saved, sentAt),
    }
    assert.equal((await send(await pack(key, point))).status, 200)
    const dashboard = await (await fetch(root + 'route')).json()
    assert.equal(dashboard.context.matchLabel, 'Near Office')
    assert.equal(dashboard.context.aligned, true)
    assert.equal(dashboard.points[0].x, x)
    assert.equal(dashboard.points[0].z, z)
    assert.equal(dashboard.points[0].y, saved.fix.y)
    assert.ok(Math.abs(dashboard.points[0].y - 1.52) < 0.01)
    assert.equal(dashboard.points[0].tilt, pose.tilt)
    assert.ok(Math.abs(dashboard.points[0].yaw) < 0.05)
    assert.equal(dashboard.context.path.at(-1).x, 8)
    console.log('Native depth return, vertical motion, dashboard heading and 3D position passed')
    // A stamped camera shutter can temporarily lack depth. Do not fall
    // back to the original Office camera position. Recovery starts fresh.
    for (const [hasDepth, reason] of [
      [false, 'depth'], [false, 'depth'], [true, 'checking'], [false, 'depth'],
      [true, 'checking'], [true, ''],
    ]) {
      now += 1100
      acceptPose(saved, pose, now)
      image = {
        pose, frameTime: now / 1000, photo: picture(2, 32, 0, 1, hasDepth ? 4 : 8),
        ...(hasDepth ? { depth } : {}),
      }
      await find.tick()
      assert.equal(saved.reason, reason)
      assert.equal(!!saved.fix, !reason)
      const at = Date.now()
      const packet = {
        ...point, at, x: saved.fix?.x, z: saved.fix?.z, context: liveContext(saved, at),
      }
      assert.equal((await send(await pack(key, packet))).status, 200)
      const screen = await (await fetch(root + 'route')).json()
      assert.equal(screen.context.reason, reason)
      if (reason) {
        assert.equal(screen.context.match, -1)
        assert.deepEqual(screen.points, [])
      } else {
        assert.equal(screen.context.aligned, true)
        assert.ok(Math.abs(screen.points[0].x - expected) < 0.06)
      }
    }
    console.log('Depth dropout cleared the saved dot and required two new aligned shutters')
  }
  assert.ok((await (await fetch(root + 'scene')).text()).includes('Walk inside'))
  const complete = await (await fetch(root + 'geometry')).json()
  assert.equal(complete.tiles.length, 3)
  const delta = await (await fetch(root + 'geometry?since=' + (complete.version - 1))).json()
  assert.deepEqual(delta.changes, [{ index: 2, cloud: complete.tiles[2] }])
  const unchanged = await (await fetch(root + 'geometry?since=' + complete.version)).json()
  assert.deepEqual(unchanged.changes, [])
  assert.equal((await fetch(root + 'geometry?since=bad')).status, 404)
  find.stop()
  await channel.view('close')
  assert.equal((await (await fetch(root + 'route')).json()).live, false)
  session = randomBytes(16).toString('hex')
  const previewMap = native
    ? { ...dataMap, surfaces: Array.from({ length: mapCapacity }, (_, i) => dataMap.surfaces[i % 3]) }
    : dataMap
  // Mirror the phone's 1.2 s heartbeat while the hub refines large tile batches.
  let nextPulse = 0
  let keepAlive
  await sharePreview(
    previewMap,
    {
      ...channel,
      async view(action, payload) {
        if (keepAlive && Date.now() >= nextPulse) await keepAlive()
        return channel.view(action, payload)
      },
      async send(position, rooms, seg, motion, context) {
        nextPulse = Date.now() + 1200
        assert.equal(position, null)
        const packet = { session, type: 'point', at: Date.now(), source: 'preview', seg, context }
        assert.equal((await send(await pack(key, packet))).status, 200)
        assert.equal((await fetch(root + 'map')).status, 503)
      },
    },
    () => true,
    () => {},
    (pulse) => { keepAlive = pulse },
  )
  if (native) assert.equal(surfacePreview(previewMap.surfaces[0]).native, true)
  const preview = await (await fetch(root + 'route')).json()
  assert.equal(preview.context.preview, true)
  assert.equal(preview.context.surfaceCue, undefined)
  assert.equal(preview.surfaces, native ? mapCapacity : 3)
  if (native) {
    const full = validate(await (await fetch(root + 'walk')).json())
    assert.equal(full.tiles.length, mapCapacity)
    assert.equal(full.tiles.at(-1), dataMap.surfaces[2].cloud)
  }
  assert.deepEqual(preview.points, [])
  assert.equal(200, (await fetch(root + 'map')).status)
  await channel.view('close')
  assert.equal((await (await fetch(root + 'route')).json()).context, null)
  assert.equal((await fetch(root + 'map')).status, 404)
  assert.deepEqual(await (await fetch(root + 'geometry')).json(), {})
  if (native) {
    session = randomBytes(16).toString('hex')
    // Force the only correct landmark to be in the second encrypted
    // batch. The saved preview above already exercised full texture sync.
    assert.equal(dataMap.capacity, mapCapacity)
    const large = {
      ...dataMap,
      lookup: true,
      surfaces: [],
      views: [...Array(mapCapacity - 1).fill(dataMap.views[0]), dataMap.views[1]],
    }
    const search = visualLoop(large, channel, camera, () => {}, () => now)
    for (const offset of [8, -8]) {
      now += 1200
      image = picture(2, offset, 12)
      await search.tick()
      assert.equal(large.fix?.index ?? -1, offset > 0 ? -1 : mapCapacity - 1)
    }
    const sentAt = Date.now()
    const location = {
      ...msg, source: 'visual', session, at: sentAt, motion: undefined,
      context: liveContext(large, sentAt), x: large.fix.x, z: large.fix.z,
    }
    assert.equal((await send(await pack(key, location))).status, 200)
    const located = await (await fetch(root + 'route')).json()
    assert.equal(located.context.match, mapCapacity - 1)
    assert.equal(located.points[0].x, 4)
    const tiles = dataMap.surfaces.map(({ cloud }, index) => ({ index, cloud }))
    const interrupted = async (session) => {
      const nonce = randomBytes(16).toString('hex')
      const body = await pack(key, { action: 'repair', session, nonce, at: Date.now(), tiles })
      return (await fetch(base + 'view', { method: 'POST', body })).status
    }
    assert.equal(await interrupted(session), 400)
    await channel.view('tiles', { tiles: [tiles[1]] })
    const resume = async () => {
      const context = { ...location.context, surfaceCount: tiles.length }
      const body = await pack(key, { ...location, context, at: Date.now() })
      const result = await send(body)
      assert.equal(result.status, 200)
      return (await unpack(key, await result.text())).missing
    }
    const missing = await resume()
    assert.deepEqual(missing,[0,2])
    assert.equal(await interrupted(randomBytes(16).toString('hex')),400)
    assert.equal((await fetch(root+'walk')).status,503)
    assert.equal((await fetch(root+'map')).status,503)
    await channel.view('repair',{tiles:missing.map(i=>tiles[i])})
    assert.deepEqual(await resume(),[])
    const fullModel = validate(await (await fetch(root + 'walk')).json())
    assert.deepEqual(fullModel.tiles,tiles.map(t=>t.cloud))
    search.stop()
    await channel.view('close')
    assert.equal(await interrupted(session),400)
    console.log('Encrypted interrupted sync, partial export guard and same-session repair passed')
    console.log('Full native preview, export and return at view', mapCapacity, 'passed')
    session = randomBytes(16).toString('hex')
    const sync = cellSync()
    const cells = Array.from({ length: 2000 }, (_, i) => ({
      ...dataMap.cells[0], x:(i % 50) / 2, z:Math.floor(i / 50) / 2,
    }))
    const transmit = async (cells, expected) => {
      const state = mapContext({ ...dataMap, cells })
      const context = sync.encode(state)
      assert.equal(context.cells.length, expected)
      const packet = { ...msg, session, at: Date.now(), context }
      const body = await pack(key, packet)
      const url = context.cells.length > 240 ? 'survey' : 'point'
      const response = await fetch(base + url, {method:'POST',body})
      assert.equal(response.status, 200)
      sync.received(state, await unpack(key, await response.text()))
      return body.length
    }
    const full = await transmit(cells, cells.length)
    assert.ok(full > 144000)
    const headers = { 'X-WalkTrace-Display': 'latest' }
    const original = await (await fetch(root + 'route', { headers })).json()
    assert.equal(original.context.cells.length, 2000)
    headers['X-WalkTrace-Heat'] = String(original.heatRevision)
    const poseOnly = await (await fetch(root + 'route', { headers })).json()
    assert.equal(poseOnly.context.cells, undefined)
    assert.deepEqual(poseOnly.points, original.points)
    const changed = cells.slice()
    changed[0] = { ...cells[0], ms: 55 }
    await delay(5)
    const patch = await transmit(changed, 1)
    assert.ok(patch < full / 10)
    const refreshed = await (await fetch(root + 'route', { headers })).json()
    assert.notEqual(original.heatRevision, refreshed.heatRevision)
    assert.deepEqual(refreshed.context.cells, changed)
    const restored = validate(await (await fetch(root + 'walk')).json())
    assert.deepEqual(restored.scan.cells, changed)
    assert.equal(restored.samples.length, cells.length)
    console.log('2000-cell walk and return passed with encrypted byte counts', full, patch)
  }
  console.log(
    native ? 'Native hub mode' : 'Expo launch manifest and iOS bundle',
    'passed QR decode, encrypted walk, learning, stationary return to earlier spot, no match, clearing, replay rejection, 3D export and camera-free preview',
  )
} finally {
  server.kill()
  rmSync(scratch, { recursive: true, force: true })
}
