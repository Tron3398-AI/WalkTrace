import { cellSync } from './cell-sync.js'
import { AESEncryptionKey, AESSealedData, aesEncryptAsync, aesDecryptAsync, randomUUID } from 'expo-crypto'

const uid = () => randomUUID().replaceAll('-', '').toLowerCase()
export async function connect({ host, secret }) {
  const key = await AESEncryptionKey.import(secret, 'hex')
  const heat = cellSync()
  const session = uid(),
    requests = new Set()
  let pending = false,
    stopped = false
  async function request(route, data, timeout) {
    const controller = new AbortController()
    requests.add(controller)
    const timer = setTimeout(() => controller.abort(), timeout)
    try {
      const sealed = await aesEncryptAsync(new TextEncoder().encode(JSON.stringify(data)), key)
      const body = await sealed.combined('base64')
      if (controller.signal.aborted) throw Error('Stopped')
      const response = await fetch('http://' + host + ':8082/' + route, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body,
        signal: controller.signal,
        redirect: 'error',
      })
      if (!response.ok) throw Error(response.status === 413 ? 'Image too large' : 'No match')
      const message = AESSealedData.fromCombined(await response.text())
      return JSON.parse(new TextDecoder().decode(await aesDecryptAsync(message, key)))
    } finally {
      clearTimeout(timer)
      requests.delete(controller)
    }
  }
  async function view(action, payload = {}) {
    const nonce = uid()
    const reply = await request('view', { action, session, nonce, at: Date.now(), ...payload }, 9000)
    if (reply.type !== 'view-result' || reply.nonce !== nonce) throw Error('Unexpected reply')
    return reply
  }
  return {
    stop(notify = true) {
      stopped = true
      for (const req of requests) req.abort()
      if (notify) view('close').catch(() => {})
    },
    view(action, payload) {
      if (stopped) throw Error('Stopped')
      return view(action, payload)
    },
    async probe(pairing = false) {
      if (stopped) throw Error('Stopped')
      const at = Date.now(),
        nonce = uid()
      const ack = await request('probe', { session, nonce, at, pairing }, pairing ? 4000 : 1400)
      if (ack.type !== 'probe' || ack.nonce !== nonce) throw Error('Invalid probe')
      return { ms: Math.max(1, Date.now() - at), dbm: ack.dbm }
    },
    async send(position, rooms, segment, motion, context, repair) {
      if (stopped || pending) return
      pending = true
      const start = Date.now()
      try {
        const display = heat.encode(context)
        const ack = await request(
          display?.cells?.length > 240 ? 'survey' : 'point',
          {
            type: 'point',
            at: start,
            session,
            source: context?.preview
              ? 'preview'
              : context?.lookup
                ? 'visual'
                : ['camera', 'depth'].includes(context?.model)
                  ? 'camera'
                  : 'steps',
            seg: segment,
            x: position?.x,
            z: position?.z,
            rooms,
            motion,
            context: display,
          },
          2200,
        )
        if (ack.type !== 'ack' || ack.at !== start || ack.session !== session)
          throw Error('Unexpected reply')
        heat.received(context, ack)
        if (context?.surfaceCount && Array.isArray(ack.missing)) repair?.(ack.missing)
        return Math.max(1, Date.now() - start)
      } catch (error) {
        heat.received()
        throw error
      } finally {
        pending = false
      }
    },
  }
}
