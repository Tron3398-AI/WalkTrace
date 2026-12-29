import { mapCapacity, referenceBatch } from '../phone/capacity.js'
import { surfaceCues } from '../phone/scan-cues.js'
import { matchLabel } from '../phone/spatial.js'
// Only the explicit pairing code contains the session key. Never persist it in a walk.
export function privateIP(address) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return false
  const parts = address.split('.').map(Number)
  if (parts.join('.') !== address || parts.some((n) => n > 255)) return false
  const [a, b] = parts
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}
export async function pair(code) {
  const [host, secret, ...extra] = code.trim().split('/')
  if (!privateIP(host) || extra.length || !/^[a-f0-9]{32}$/.test(secret))
    throw Error('Paste the entire code printed by your WalkTrace hub.')
  if (!globalThis.crypto?.subtle)
    throw Error('Encryption unavailable. Clear the hub code to record offline.')
  const key = await crypto.subtle.importKey(
    'raw',
    Uint8Array.from(secret.match(/../g), (s) => parseInt(s, 16)),
    'AES-GCM',
    false,
    ['encrypt', 'decrypt'],
  )
  return { host, key }
}
export async function pack(key, message) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const bytes = new TextEncoder().encode(JSON.stringify(message))
  const body = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)
  const data = new Uint8Array(body)
  let binary = String.fromCharCode(...iv)
  for (let i = 0; i < data.length; i += 8192)
    binary += String.fromCharCode(...data.subarray(i, i + 8192))
  return btoa(binary)
}
export async function unpack(key, data, limit = 1024) {
  if (typeof data !== 'string' || data.length > limit) throw Error('Oversized packet')
  const binary = atob(data)
  const raw = new Uint8Array(binary.length)
  for (let i = 0; i < raw.length; i++) raw[i] = binary.charCodeAt(i)
  const bytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: raw.slice(0, 12) },
    key,
    raw.slice(12),
  )
  return JSON.parse(new TextDecoder().decode(bytes))
}
// A packet contains a disposable session ID, relative coordinates and a timestamp.
// Distinct message types keep acknowledgements separate from position updates.
function validContext(c) {
  const validPoint = (p) => [p?.x, p?.z].every((v) => Number.isFinite(v) && Math.abs(v) < 10000)
  const metric = (n) => n === null || (Number.isFinite(n) && n >= 0 && n <= 60000)
  const zone = (n) => Number.isInteger(n) && n >= 0 && n < c.names.length
  return (
    c &&
    typeof c.lookup === 'boolean' &&
    (c.preview === undefined ||
      (c.preview === true &&
        !c.lookup &&
        c.match === -1 &&
        c.guess == null &&
        Number.isInteger(c.expected) &&
        c.expected >= 0 &&
        c.expected <= mapCapacity)) &&
    (c.surfaceCount === undefined ||
      (!c.preview &&
        Number.isInteger(c.surfaceCount) &&
        c.surfaceCount > 0 &&
        c.surfaceCount <= mapCapacity)) &&
    (c.turn === undefined ||
      (c.lookup && c.match === -1 && Number.isInteger(c.turn) && Math.abs(c.turn) <= 75)) &&
    (c.surfaceCue === undefined ||
      (!c.lookup && !c.preview && typeof c.surfaceCue === 'string' && Object.hasOwn(surfaceCues, c.surfaceCue))) &&
    (c.tiltBy === undefined ||
      (c.lookup && c.match === -1 && c.turn === undefined &&
        Number.isInteger(c.tiltBy) && Math.abs(c.tiltBy) >= 6 && Math.abs(c.tiltBy) <= 120)) &&
    (c.lens === undefined ||
      (!c.preview &&
        (!c.lookup || c.heading !== undefined) &&
        Number.isFinite(c.lens?.y) &&
        Math.abs(c.lens.y) < 100 &&
        Number.isFinite(c.lens.tilt) &&
        Math.abs(c.lens.tilt) <= 1.571)) &&
    (c.heading === undefined ||
      (c.lookup &&
        c.aligned === true &&
        c.match >= 0 &&
        Number.isFinite(c.heading) &&
        Math.abs(c.heading) <= Math.PI)) &&
    typeof c.reason === 'string' &&
    c.reason.length <= 30 &&
    Array.isArray(c.names) &&
    c.names.length <= 40 &&
    c.names.every((n) => typeof n === 'string' && n.length <= 36) &&
    (c.guess == null || zone(c.guess)) &&
    (c.zones == null || (Array.isArray(c.zones) && c.zones.length <= 16 && c.zones.every(zone))) &&
    (c.doorsResolved === undefined || (c.doorsResolved === true && Array.isArray(c.doors))) &&
    (c.doors == null ||
      (Array.isArray(c.doors) &&
        c.doors.length <= 40 &&
        c.doors.every(
          (d) =>
            validPoint(d) &&
            Number.isFinite(d.width) &&
            d.width > 0 &&
            d.width < 12 &&
            ((d.room === undefined && d.edge === undefined) ||
              (c.doorsResolved &&
                Number.isInteger(d.room) &&
                d.room >= 0 &&
                d.room < 16 &&
                Number.isInteger(d.edge) &&
                d.edge >= 0 &&
                d.edge < 16)),
        ))) &&
    (c.cells == null ||
      (Array.isArray(c.cells) &&
        c.cells.length <= 8000 &&
        c.cells.every(
          (p) =>
            validPoint(p) &&
            metric(p.ms) &&
            metric(p.jitter) &&
            (p.quality == null || [0, 1, 2].includes(p.quality)) &&
            Number.isInteger(p.n) &&
            p.n > 0 &&
            Number.isFinite(p.loss) &&
            p.loss >= 0 &&
            p.loss <= 100 &&
            (p.dbm === null || (Number.isFinite(p.dbm) && p.dbm >= -110 && p.dbm < 0)),
        ))) &&
    Array.isArray(c.path) &&
    c.path.length > 0 &&
    c.path.length <= 185 &&
    c.path.every(
      (p) => validPoint(p) && (p.seg === undefined || (Number.isSafeInteger(p.seg) && p.seg >= 0)),
    ) &&
    (c.capacity === undefined || c.capacity === mapCapacity || c.capacity === referenceBatch) &&
    Array.isArray(c.views) &&
    c.views.length <= mapCapacity &&
    c.views.every(
      (p) =>
        validPoint(p) &&
        Number.isInteger(p.zone) &&
        p.zone >= 0 &&
        p.zone < c.names.length &&
        [p.y, p.yaw, p.tilt].every((v) => v === undefined || (Number.isFinite(v) && Math.abs(v) < 100)),
    ) &&
    Number.isInteger(c.match) &&
    c.match >= -1 &&
    c.match < c.views.length &&
    Array.isArray(c.latency) &&
    c.latency.length <= 120 &&
    c.latency.every((p) => validPoint(p) && Number.isFinite(p.ms) && p.ms > 0)
  )
}
export function receiver() {
  let last = 0,
    received = 0,
    fixUntil = 0,
    context = null,
    ended = false,
    rooms = [],
    points = [],
    session = null
  return {
    sessionId() {
      return session
    },
    accept(p, now = Date.now()) {
      if (p?.context !== undefined && !validContext(p.context)) return null
      const lookup = p?.source === 'visual'
      if (lookup !== !!p?.context?.lookup) return null
      const preview = p?.source === 'preview'
      if (preview !== !!p?.context?.preview || (preview && p.motion !== undefined)) return null
      const searching = preview || (lookup && p.context.match === -1)
      if (searching && (p.x !== undefined || p.z !== undefined)) return null
      if (!lookup && p?.context && p.context.match !== -1) return null
      if (
        p?.context?.fixAt !== undefined &&
        (!lookup || searching || !Number.isSafeInteger(p.context.fixAt) || p.context.fixAt > p.at)
      )
        return null
      if (lookup && !searching) {
        const ref = p.context.views[p.context.match]
        if (Math.hypot(p.x - ref.x, p.z - ref.z) > (p.context.aligned === true ? 2.51 : 0.02))
          return null
      }
      if (
        p?.type !== 'point' ||
        !/^[0-9a-f]{32}$/.test(p.session) ||
        !Number.isSafeInteger(p.at) ||
        Math.abs(now - p.at) > 10000 ||
        p.at <= last ||
        (!searching && ![p.x, p.z].every((n) => Number.isFinite(n) && Math.abs(n) < 10000)) ||
        !Number.isInteger(p.seg) ||
        !['steps', 'camera', 'estimate', 'visual', 'preview'].includes(p.source)
      )
        return null
      if (p.rooms !== undefined) {
        if (
          !Array.isArray(p.rooms) ||
          p.rooms.length > 16 ||
          p.rooms.some(
            (room) =>
              !Array.isArray(room) ||
              room.length < 3 ||
              room.length > 16 ||
              room.some((v) => ![v?.x, v?.z].every((n) => Number.isFinite(n) && Math.abs(n) < 10000)),
          )
        )
          return null
      }
      const motion = p.motion
      if (
        motion !== undefined &&
        (!motion ||
          !Number.isSafeInteger(motion.steps) ||
          motion.steps < 0 ||
          !Number.isFinite(motion.yaw) ||
          typeof motion.active !== 'boolean' ||
          typeof motion.scanning !== 'boolean')
      )
        return null
      if (ended && p.session === session) return null
      const c = p.context
      if (c?.doors?.some((d) => d.room !== undefined && !p.rooms?.[d.room]?.[d.edge])) return null
      const patch = c?.patch
      const old = context?.cells
      if (
        patch !== undefined &&
        (!patch ||
          c.cellSync !== 1 ||
          !Array.isArray(c.cells) ||
          p.session !== session ||
          ended ||
          !old ||
          patch.base !== last ||
          now - received > 30000 ||
          !Number.isSafeInteger(patch.start) ||
          patch.start < 0 ||
          patch.start > old.length ||
          patch.start + c.cells.length > 8000)
      )
        return null
      if (p.session !== session) {
        points = []
        session = p.session
        ended = false
      }
      rooms = (p.rooms || []).map((r) => r.map(({ x, z }) => ({ x, z })))
      last = p.at
      received = now
      // Repeating a position pulse must not buy another 3.5 seconds for
      // the same camera result. Keep the shutter clock off public routes.
      fixUntil =
        lookup && !searching ? Math.min(now, p.at) + 3500 - (p.at - (c.fixAt ?? p.at)) : 0
      const pos = ({ x, z }) => ({ x, z })
      // Never mutate a previous read or retain unvalidated packet fields.
      const updates = (c?.cells || []).map(({ x, z, n, ms, loss, jitter, dbm, quality }) => ({
        x,
        z,
        n,
        ms,
        loss,
        jitter,
        dbm,
        quality,
      }))
      const cells = patch ? (updates.length ? old.slice() : old) : updates
      if (patch)
        updates.forEach((v, i) => {
          cells[patch.start + i] = v
        })
      context = c
        ? {
            ...(preview ? { preview: true, expected: c.expected } : {}),
            ...(c.surfaceCount ? { surfaceCount: c.surfaceCount } : {}),
            ...(c.capacity !== undefined ? { capacity: c.capacity } : {}),
            zones: c.zones || [],
            guess: c.guess ?? null,
            model: ['depth', 'camera'].includes(c.model) ? c.model : 'motion',
            faces: Number.isSafeInteger(c.faces) && c.faces > 0 ? c.faces : 0,
            progress:
              Number.isInteger(c.progress) && c.progress >= 0 && c.progress <= 100 ? c.progress : 0,
            corners: Number.isInteger(c.corners) && c.corners >= 0 && c.corners <= 16 ? c.corners : 0,
            ...(c.doorsResolved ? { doorsResolved: true } : {}),
            doors: (c.doors || []).map(({ x, z, width, room, edge }) => ({
              x,
              z,
              width,
              ...(room === undefined ? {} : { room, edge }),
            })),
            cells,
            lookup,
            ...(lookup && !searching && c.aligned === true ? { aligned: true } : {}),
            reason: c.reason,
            ...(c.surfaceCue ? { surfaceCue: c.surfaceCue } : {}),
            ...(c.turn !== undefined ? { turn: c.turn } : {}),
            ...(c.tiltBy !== undefined ? { tiltBy: c.tiltBy } : {}),
            match: c.match,
            names: c.names.slice(),
            path: c.path.map((p) => ({ ...pos(p), ...(p.seg ? { seg: p.seg } : {}) })),
            views: c.views.map(({ x, z, zone, y, yaw, tilt }) => ({
              x,
              z,
              zone,
              ...(yaw !== undefined ? { y, yaw, tilt } : {}),
            })),
            latency: c.latency.map(({ x, z, ms }) => ({ x, z, ms })),
          }
        : null
      if (lookup && !searching) context.matchLabel = matchLabel({ ...context, rooms }, p, context.match)
      if (lookup || preview) points = []
      if (!searching)
        points.push({
          x: p.x,
          z: p.z,
          seg: p.seg,
          source: p.source,
          ...(c?.lens ? { y: c.lens.y, tilt: c.lens.tilt } : {}),
          ...(c?.heading !== undefined ? { yaw: c.heading } : {}),
          at: now,
          ...(motion
            ? { steps: motion.steps, yaw: motion.yaw, active: motion.active, scanning: motion.scanning }
            : {}),
        })
      if (points.length > 1800) points.shift()
      return { type: 'ack', session, at: p.at, ...(c?.cellSync === 1 ? { cellSync: 1 } : {}) }
    },
    end(id) {
      if (id !== session) return
      ended = true
      if (context?.preview) {
        rooms = []
        points = []
        context = null
      }
    },
    read(now = Date.now()) {
      const age = now - received
      if (age > 30000) {
        points = []
        rooms = []
        context = null
      }
      const live = !ended && received > 0 && age < 3500
      if (!live && context?.preview) return { live, points: [], rooms: [], context: null }
      if (context?.lookup && (!live || (context.match >= 0 && now >= fixUntil)))
        return {
          live,
          points: [],
          rooms,
          context: {
            ...context,
            match: -1,
            matchLabel: null,
            guess: null,
            turn: undefined,
            tiltBy: undefined,
            heading: undefined,
            lens: undefined,
            aligned: undefined,
            reason: live ? 'slow' : 'paused',
          },
        }
      return { live, points, rooms, context }
    },
  }
}

export function share(link, s, send, label) {
  let pending,
    closed = false,
    lastReply = 0
  const timer = setInterval(async () => {
    const p = s.tracking ? s.point : s.w.points.at(-1)
    if (performance.now() - lastReply > 3500 || !lastReply)
      label.textContent = 'Hub · waiting for a reply'
    if (!p || s.finishing || (!s.tracking && s.w.source === 'camera' && !s.ready)) return
    const at = Date.now()
    const source = s.radioOnly ? 'estimate' : s.w.source
    const data = {
      type: 'point',
      at,
      session: s.token,
      source,
      x: p.x,
      z: p.z,
      seg: p.seg ?? s.w.segment,
    }
    try {
      const packet = await pack(link.key, data)
      if (closed) return
      pending = { data, start: performance.now(), pose: p }
      send('send', { packet, token: s.token })
    } catch {
      label.textContent = 'Hub unavailable'
    }
  }, 500)
  return {
    close() {
      closed = true
      clearInterval(timer)
      label.textContent = ''
    },
    async reply(packet) {
      const end = performance.now()
      try {
        const ack = await unpack(link.key, packet)
        if (
          closed ||
          !pending ||
          ack.type !== 'ack' ||
          ack.session !== s.token ||
          ack.at !== pending.data.at
        )
          return
        const ms = Math.max(1, Math.round(end - pending.start))
        const { x, z, t } = pending.pose
        pending = null
        lastReply = end
        label.textContent = 'Sharing position · hub round trip ' + ms + ' ms'
        if (!s.tracking) s.w.latency.push({ x, z, t, ms })
      } catch {} // Drop unrelated datagrams.
    },
  }
}
