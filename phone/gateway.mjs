import { receiveMaster } from '../hub/photos.mjs'
import { createServer } from 'node:http'
import { launcher } from './launcher.mjs'
import { visionClient } from '../hub/vision-client.mjs'
import { readSignal } from '../hub/radio.mjs'
import { toQR } from 'toqr'
import { unpack, pack, privateIP } from '../src/link.js'

export function gateway({ host, key, code, state, native }) {
  const address = host + ':8082'
  const expo = native ? { status: () => 'installed' } : launcher(address)
  const vision = visionClient()
  let lastPairCheck = 0
  const server = createServer(async (req, res) => {
    const end = (status = 404, body = '', type = 'text/plain', headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers })
      res.end(body)
    }
    const path = req.url.split('?')[0]
    if (!privateIP(req.socket.remoteAddress) || req.headers.host !== address) return end()
    if(native && path==='/detail' && req.method==='POST')return receiveMaster(key,req,res)
    if (!native && req.method === 'GET') {
      if (path === '/' || path.startsWith('/--/') || path === '/index.bundle' || path === '/status')
        return expo.proxy(req, res, path)
    }
    if (req.method !== 'POST' || !['/point', '/view', '/probe', '/survey'].includes(path)) return end()
    try {
      const limit = path === '/view' || path === '/survey' ? 2400000 : path === '/probe' ? 512 : 144000
      if (Number(req.headers['content-length']) > limit) return end(413)
      let packet = ''
      for await (const buf of req) {
        packet += buf.toString('ascii')
        if (packet.length > limit) return end(413)
      }
      const input = await unpack(key, packet, limit)
      if (path === '/survey' && input?.context?.cellSync !== 1) return end(400)
      if (path === '/probe') {
        if (
          !/^[0-9a-f]{32}$/.test(input.nonce) ||
          !Number.isSafeInteger(input.at) ||
          Math.abs(Date.now() - input.at) > 15000
        )
          return end(400)
        const checking = input.pairing === true
        const dbm = checking ? null : await readSignal(Date.now())
        const reply = await pack(key, { type: 'probe', nonce: input.nonce, dbm })
        if (checking) lastPairCheck = Date.now()
        return end(200, reply)
      }
      if (path === '/view' && input.action === 'repair') {
        const { context, live } = state.read()
        if (
          !live ||
          !context?.surfaceCount ||
          state.sessionId() !== input.session ||
          !Array.isArray(input.tiles) ||
          input.tiles.some((tile) => tile.index >= context.surfaceCount)
        )
          return end(400)
      }
      const ack = path === '/view' ? await vision.accept(input) : state.accept(input)
      if (path === '/view' && input.action === 'close') state.end(input.session)
      if (!ack) return end(400)
      if (path === '/point' || path === '/survey') {
        vision.touch(input.session)
        if (input.context?.surfaceCount)
          ack.missing = vision.missing(input.session, input.context.surfaceCount)
      }
      return end(200, await pack(key, ack))
    } catch {
      return end(400)
    }
  })
  server.requestTimeout = native ? 45000 : 5000
  server.listen(8082, host)
  // The session key is shown only as a QR on the loopback dashboard.
  const matrix = toQR('exp://' + address + '/--/join/' + code.split('/')[1])
  const n = Math.sqrt(matrix.length)
  let lines = ''
  matrix.forEach((v, i) => {
    if (v) lines += 'M' + (i % n) + ' ' + Math.floor(i / n) + 'h1v1h-1Z'
  })
  const qr =
    '<svg role="img" aria-label="WalkTrace iPhone pairing code" viewBox="-4 -4 ' +
    (n + 8) +
    ' ' +
    (n + 8) +
    '" shape-rendering="crispEdges"><rect x="-4" y="-4" width="100%" height="100%" fill="white"/><path fill="#0e2725" d="' +
    lines +
    '"/></svg>'
  return {
    qr,
    status: expo.status,
    paired: () => Date.now() - lastPairCheck < 18000,
    summary: () => vision.summary(state.sessionId()),
    geometry: (since, enhanced) => vision.geometry(state.sessionId(), since, enhanced),
  }
}
