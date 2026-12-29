import { photoViewer } from './photos.mjs'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:http'
import { networkInterfaces } from 'node:os'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pair, pack, privateIP, receiver, unpack } from '../src/link.js'
import { wallsFor } from '../phone/spatial.js'
import { savedScan } from '../src/saved.js'
import { createWalk, record } from '../src/core.js'

const addresses = Object.values(networkInterfaces())
  .flat()
  .map((n) => n.address)
  .filter(privateIP)
const native = process.argv.includes('--native')
const phone = native || process.argv.includes('--phone')
const host = process.argv.slice(2).find((v) => !v.startsWith('--')) || addresses[0]
if (!host || !addresses.includes(host))
  throw Error('Select your computer’s private IPv4 address. Available addresses  ' + addresses.join(', '))
const code = host + '/' + randomBytes(16).toString('hex')
const { key } = await pair(code),
  state = receiver()
const mobile = phone
  ? (await import('../phone/gateway.mjs')).gateway({ host, code, key, state, native })
  : null
const photos = photoViewer()
const boot = randomBytes(8).toString('hex')
const template = readFileSync(new URL('../dist/dashboard.html', import.meta.url), 'utf8')
function exportWalk({ points, rooms, context }, tiles) {
  const w = createWalk(randomBytes(16).toString('hex'), 'My walk', 'steps')
  if (context) {
    // Saved walks contain step coordinates. Replay at approximate walking pace.
    points = context.path.map((p, i) => ({ ...p, seg: p.seg ?? 0, at: i * 520 }))
    w.tiles = tiles || []
    w.scan = savedScan(context, rooms)
    w.latency = context.cells?.length
      ? context.cells.filter((c) => c.ms !== null).map(({ x, z, ms }) => ({ x, z, ms }))
      : context.latency
    w.samples = (context.cells || [])
      .filter((c) => c.dbm != null)
      .map(({ x, z, dbm }, i) => ({ x, z, t: i, values: { pairedAP: dbm } }))
    context.names.forEach((name, zone) => {
      const spot = context.views.find((v) => v.zone === zone)
      if (spot && zone) w.rooms.push({ x: spot.x, z: spot.z, name })
    })
  }
  points.forEach((p, i) => {
    w.segment = p.seg
    const next = points[i + 1]
    const q = next && next.seg === p.seg ? next : p
    const last = w.points.at(-1)
    record(w, {
      x: p.x,
      z: p.z,
      y: 1.5,
      t: (p.at - points[0].at) / 1000,
      yaw: q.x === p.x && q.z === p.z ? (last?.yaw ?? 0) : Math.atan2(q.x - p.x, p.z - q.z),
    })
  })
  for (const [i, room] of rooms.entries()) {
    const mean = (k) => room.reduce((sum, p) => sum + p[k], 0) / room.length
    const zone = context?.zones[i]
    if (!zone || !context.views.some((v) => v.zone === zone))
      w.rooms.push({ x: mean('x'), z: mean('z'), name: context?.names[zone] || 'Room ' + (i + 1) })
  }
  w.walls = wallsFor(rooms, points, context?.doors, context?.doorsResolved)
  return w
}
// A display-local number separates consecutive walks without exposing the
// session identifier to the viewer. Geometry and pose arrive independently.
const heatRevisions = new WeakMap()
let heatRevision = 0
let displayedSession, displayId = 0
function currentDisplay() {
  if (state.sessionId() !== displayedSession) {
    displayedSession = state.sessionId()
    displayId++
  }
  return displayId
}
const udp = createSocket('udp4')
udp.on('message', async (msg, peer) => {
  if (!privateIP(peer.address) || msg.length > 1024) return
  try {
    const ack = state.accept(await unpack(key, msg.toString()))
    if (ack) udp.send(await pack(key, ack), peer.port, peer.address)
  } catch {} // Ignore malformed datagrams without exposing details to senders.
})
udp.bind(4200, host, () => {
  createServer(async (req, res) => {
    if(native && (req.url==='/photos'||req.url.startsWith('/photos/')))return photos(req,res)
    const cursor = /^\/geometry\?since=(\d{1,12})$/.exec(req.url)
    const resource = cursor ? '/geometry' : req.url
    if (
      req.method !== 'GET' ||
      req.headers.host !== '127.0.0.1:4199' ||
      !['/', '/route', '/walk', '/map', '/replay', '/scene', '/geometry'].includes(resource)
    ) {
      res.writeHead(404)
      res.end()
      return
    }
    if (req.url === '/scene' || resource === '/geometry') {
      const scene = req.url === '/scene'
      const session = state.sessionId()
      let geometry
      const expected = req.headers['x-walktrace-display-id']
      if (!scene && expected !== undefined && expected !== String(currentDisplay())) {
        res.writeHead(409, { 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      if (!scene && state.read().context && mobile) {
        try {
          geometry = await mobile.geometry(
            cursor ? Number(cursor[1]) : undefined,
            req.headers['x-walktrace-preview'] === 'enhanced',
          )
          if (session !== state.sessionId() || !state.read().context) geometry = null
        } catch {
          res.writeHead(503)
          res.end()
          return
        }
      }
      res.writeHead(200, {
        'Content-Type': scene ? 'text/html; charset=utf-8' : 'application/json',
        'Cache-Control': 'no-store',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Frame-Options': 'SAMEORIGIN',
      })
      if (scene) {
        try {
          res.end(readFileSync(new URL('../dist/scene.html', import.meta.url)))
        } catch {
          res.end('Build the viewer with npm run build.')
        }
      } else res.end(JSON.stringify(geometry || {}))
      return
    }
    if (req.url === '/replay') {
      try {
        const page = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8')
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'X-Frame-Options': 'DENY',
        })
        res.end(page.replace('<body>', '<body data-file-view>'))
      } catch {
        res.writeHead(503)
        res.end('Build the viewer with npm run build, then reload.')
      }
      return
    }
    if (req.url === '/walk' || req.url === '/map') {
      const data = state.read()
      if (!data.points.length && !data.context?.path.length) {
        res.writeHead(404)
        res.end('Open a saved map on your phone and tap View on Mac to share it again.')
        return
      }
      const session = state.sessionId()
      let tiles
      if (mobile && data.context) {
        try {
          tiles = (await mobile.geometry()).tiles
          // Export the committed phone snapshot. A new shutter may have
          // reached the worker just ahead of its position acknowledgement.
          const count = data.context.surfaceCount
          if (count) tiles = tiles.slice(0, count)
          if (
            session !== state.sessionId() ||
            !state.read().context ||
            (count && tiles.filter(Boolean).length !== count) ||
            (data.context.preview && tiles.filter(Boolean).length !== data.context.expected)
          )
            throw Error('Incomplete model')
        } catch {
          res.writeHead(503)
          res.end('The model is still syncing. Wait for the dashboard and try again.')
          return
        }
      }
      if (req.url === '/map') {
        try {
          const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8')
          // Geometry may have waited behind OpenCV. Recheck the current
          // location before attaching a live marker to the exported map.
          const latest = state.read()
          const selected = latest.live && latest.context?.lookup ? latest.context.match : -1
          const shot = {
            walk: exportWalk(data, tiles),
            location: selected >= 0 ? latest.points.at(-1) : null,
            name: selected >= 0 ? latest.context.matchLabel : null,
          }
          const json = JSON.stringify(shot).replaceAll('<', '\\u003c')
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Cross-Origin-Resource-Policy': 'same-origin',
            'X-Frame-Options': 'DENY',
          })
          res.end(
            html.replace(
              '<body>',
              () => '<body><script type="application/json" id="hub-walk">' + json + '</script>',
            ),
          )
        } catch {
          res.writeHead(503)
          res.end('Build the viewer with npm run build, then reload.')
        }
        return
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Content-Disposition': 'attachment; filename="live.walktrace"',
      })
      res.end(JSON.stringify(exportWalk(data, tiles)))
      return
    }
    res.writeHead(200, {
      'Content-Type': req.url === '/' ? 'text/html; charset=utf-8' : 'application/json',
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'none'; connect-src 'self'; frame-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    })
    const stage = mobile?.status() ?? 'native'
    const snapshot = state.read()
    // The live viewer already receives a bounded path. Keep the unabridged
    // route available for exports and clients that need the sample history.
    if (req.headers['x-walktrace-display'] === 'latest' && snapshot.context?.path?.length) {
      snapshot.points = snapshot.points.slice(-1)
      // Keep the full map for exports. A display polling for the latest
      // position can reuse the last immutable set of measured cells.
      const { cells } = snapshot.context
      if (!heatRevisions.has(cells)) heatRevisions.set(cells, ++heatRevision)
      snapshot.heatRevision = heatRevisions.get(cells)
      if (req.headers['x-walktrace-heat'] === String(snapshot.heatRevision))
        snapshot.context = { ...snapshot.context, cells: undefined }
    }
    res.end(
      req.url === '/'
        ? template
            .replace('<!--QR-->', stage === 'ready' || stage === 'installed' ? mobile.qr : '')
            .replace('<!--PHOTO_TOURS-->',native?'<a href="/photos" target="_blank" rel="noopener" style="color:#006e5c;font-weight:700">Photo tours ↗</a>':'')
            .replace('STAGE_ID', stage)
            .replace('BOOT_ID', boot)
            .replace(
              '<!--LOGIN-->',
              stage === 'login' && process.env.WALKTRACE_LOGIN_LINK === '1'
                ? '<a href="http://127.0.0.1:4197/" target="_blank" rel="noreferrer">Sign in with Expo on this Mac</a>'
                : '',
            )
        : JSON.stringify({
            ...snapshot,
            displayId: currentDisplay(),
            boot,
            stage,
            paired: mobile?.paired() ?? false,
            ...(snapshot.context && mobile ? mobile.summary() : { surfaces: 0, version: 0 }),
          }),
    )
  }).listen(4199, '127.0.0.1', () => {
    console.log(
      'Dashboard  http://127.0.0.1:4199/\nPairing code  ' +
        (phone ? 'on the dashboard' : code) +
        '\nKeep this code private. Ctrl+C clears the route and ends sharing.',
    )
    if (native && process.argv.includes('--pair-usb')) {
      import('./usb.mjs')
        .then(({ pairUSB }) => pairUSB(code, process.argv.includes('--wait-unlock')
          ? () => !mobile.paired() && !state.read().live && !state.read().context : undefined))
        .then(
          () => console.log('WalkTrace launched. Allow Local Network and check for Mac connected.'),
          () => console.warn('USB launch unavailable. Open WalkTrace and scan the dashboard QR.'),
        )
    }
  })
})
setInterval(() => state.read(), 2000).unref()
