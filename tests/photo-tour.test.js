import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { randomUUID, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import jpeg from 'jpeg-js'
import { pair } from '../src/link.js'
import { aimAt, target, detailSurvey, outbox } from '../phone/detail.js'
import { persistMaster, unpackMaster, photoViewer } from '../hub/photos.mjs'

const start = { x: 0, y: 1.4, z: 0, yaw: Math.PI - 0.01, tilt: 0 }
function setup(intercept) {
  let now = 1000
  const s = { ready: true, zone: 0, detailRun: randomUUID() }
  const requests = [], saved = []
  const survey = detailSurvey(s, async data => {
    const request = JSON.parse(data)
    requests.push(request)
    return intercept?.(request) || { id: randomUUID(), width: 4032, pose: s.nativePose, depth: true }
  }, () => saved.push(s.detailRun), () => now)
  async function tick(i, advance, extra) {
    now += advance
    s.nativePose = { ...start, ...target(start, i), at: now, ...extra }
    await survey.tick()
  }
  return { s, survey, requests, saved, tick }
}

test('a guided stop saves all three rings across the yaw wrap, then walks and starts a new stop', async () => {
  const { survey, tick, requests, saved } = setup()
  assert.equal(aimAt(start, target(start, 1)).hint, 'Turn right 30°')
  for (let i = 0; i < 36; i++) {
    await tick(i, 500)
    assert.equal(requests.length, i)
    await tick(i, 350)
    assert.equal(requests.at(-1).slot, i)
    assert.equal(requests.at(-1).order, i)
    assert.equal(requests.at(-1).station, 1)
    assert.equal(survey.state.flags[i], 2)
  }
  assert.equal(saved.length, 36)
  assert.equal(survey.state.active, false)
  await tick(35, 1000)
  assert.equal(requests.length, 36)
  await tick(35, 1000, { x: 0.32 })
  assert.equal(requests.at(-1).slot, -1)
  assert.equal(requests.at(-1).station, 0)
  await tick(34, 1000, { x: 0.32 })
  assert.equal(requests.length, 38)
  survey.toggle()
  await tick(0, 1000)
  await tick(0, 340)
  assert.equal(requests.at(-1).station, 2)
  assert.equal(requests.at(-1).slot, 0)
})

test('fast movement, position drift, tracking breaks and stopped surveys cannot finish a target', async () => {
  const { survey, tick, s, requests } = setup()
  s.angularSpeed = 40
  await tick(0, 0)
  await tick(0, 1000)
  s.angularSpeed = 0
  await tick(0, 1000, { z: 0.6 })
  await tick(0, 400, { z: 0.6 })
  await tick(0, 1000)
  s.lost = true
  await tick(0, 400)
  s.lost = false
  s.trackingEpoch = 1
  await tick(0, 500)
  assert.equal(survey.state.active, false)
  survey.stop()
  await tick(0, 1000)
  assert.equal(requests.length, 0)
})

test('a failed save stays on the same target and weak captures are flagged after repeated attempts', async () => {
  const { survey, tick, saved } = setup(r => r.keep ?
    { id: 'a', pose: start, warning: 'blur' } : { issue: 'blur' })
  for (const attempt of [1, 2, 3]) {
    await tick(0, 1500)
    await tick(0, 350)
    assert.equal(survey.state.index, attempt === 3 ? 1 : 0)
    assert.equal(saved.length, survey.state.index)
    assert.equal(survey.state.flags[0], -1)
  }
})

test('old queued photos stay on the phone until the user explicitly resumes', async t => {
  const sent = [], updates = []
  const scanner = {
    async detailPending() { return { old: 1 } },
    async detailSync(run) { sent.push(run); return -2 }
  }
  const queue = outbox(scanner, {}, update => updates.push(update))
  t.after(() => queue.stop())
  await queue.check()
  assert.deepEqual(sent, [])
  assert.equal(updates.at(-1).count, 1)
  await queue.resume()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(sent, ['old'])
  assert.equal(updates.at(-1).warning, 'Mac storage low')
})

function frame() {
  const camera = { m: [1,0,0,0,0,1,0,0,0,0,1,0,0,1.4,0,1], k: [45,45,32,24], stamp: 1, width: 64, height: 48 }
  const meta = { run: randomUUID(), id: randomUUID(), zone: 0, station: 1, slot: 3, order: 3, epoch: 0,
    capturedAt: Date.now()/1000, camera, depthCamera: camera,
    depth: { w: 8, h: 6, mm: Buffer.alloc(96, 9).toString('base64'), confidence: Buffer.alloc(48, 2).toString('base64') } }
  const { data } = jpeg.encode({ width: 64, height: 48, data: Buffer.alloc(64*48*4, 128) })
  function raw(patch = {}) { return Buffer.concat([Buffer.from(JSON.stringify({ ...meta, ...patch })+'\n'), data]) }
  return { meta, raw, data }
}
test('a photo must carry a valid run, matching station, depth and confidence dimensions', () => {
  const { meta, raw, data } = frame()
  assert.deepEqual(unpackMaster(raw()).jpg, data)
  assert.throws(() => unpackMaster(raw({ run: '../' })))
  assert.throws(() => unpackMaster(raw({ station: 0 })))
  assert.throws(() => unpackMaster(raw({ depth: { ...meta.depth, w: 4 } })))
  assert.throws(() => unpackMaster(raw({ depth: { ...meta.depth, confidence: 'AA==' } })))
  assert.throws(() => unpackMaster(raw().subarray(0, -1)))
  assert.equal(unpackMaster(raw({ station: 0, slot: -1, depth: undefined })).m.slot, -1)
})

test('archive authenticates, saves once, rejects a conflicting retry, and receipts identify the saved original', async t => {
  const root = await mkdtemp(join(tmpdir(), 'walktrace-photo-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const { meta, raw } = frame()
  const { key } = await pair('192.168.1.42/'+randomBytes(16).toString('hex'))
  async function seal(input) {
    const iv = randomBytes(12)
    const plain = Buffer.concat([Buffer.from('WT06\n'), input])
    const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain)
    return Buffer.concat([iv, Buffer.from(body)])
  }
  const invalid = await seal(raw())
  invalid[20] ^= 1
  await assert.rejects(persistMaster(key, invalid, root))
  assert.deepEqual(await readdir(root), [])
  const send = async () => persistMaster(key, await seal(raw()), root)
  for (const ack of await Promise.all([send(), send()])) {
    const msg = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ack.subarray(0, 12) }, key, ack.subarray(12))
    assert.equal(Buffer.from(msg).toString(), 'WT06:'+meta.run+':'+meta.id)
  }
  await assert.rejects(persistMaster(key, await seal(raw({ order: 123 })), root), /Conflicting/)
  const dir = join(root, meta.run), name = meta.id+'.wt'
  assert.deepEqual(await readdir(dir), [name])
  assert.deepEqual(await readFile(join(dir, name)), raw())
  assert.equal((await stat(join(dir, name))).mode & 0o077, 0)
})

test('photo dashboard rejects remote hosts, cross-site requests and unmarked builds', async () => {
  const photos = photoViewer()
  for (const [host, site, method] of [['192.168.1.2:4199', 'none', 'GET'],
    ['127.0.0.1:4199', 'cross-site', 'GET'], ['127.0.0.1:4199', 'same-origin', 'POST']]) {
    let status
    await photos({ method, headers: { host, 'sec-fetch-site': site },
      url: method==='GET'?'/photos/list':'/photos/'+randomUUID()+'/build' },
      { writeHead(code) { status = code }, end() {} })
    assert.equal(status, 404)
  }
})
