import { surfaceCues } from './scan-cues.js'
import { viewCoverage } from './scan-coverage.js'
import { capacityHint } from './capacity.js'
import { cellKey } from './heat.js'
import { roomAt } from './polygon.js'

export { viewCoverage }

// Hub rounds include app and LAN time. Only a separate, measured reading
// can populate the dBm layer. Keep each observation at its departure pose.
export function median(values) {
  if (!values.length) return null
  const a = values.slice().sort((x, y) => x - y)
  const i = Math.floor(a.length / 2)
  return (a[i] + a[a.length - 1 - i]) / 2
}
const power = (n) => Number.isFinite(n) && n >= -110 && n < 0
export function observe(s, now, result, pose, zone, field) {
  const obs = {
    at: now,
    x: +pose.x.toFixed(2),
    z: +pose.z.toFixed(2),
    zone,
    ms: result?.ms ?? null,
    field: field && now - field.at < 1400 ? field.value : null,
  }
  if (power(result?.dbm)) {
    obs.dbm = result.dbm
    obs.source = 'access point'
  }
  if (result?.quality) obs.quality = result.quality
  const samples = s.lookup ? s.recent : s.observations
  samples.push(obs)
  if (samples.length > (s.lookup ? 10 : 8000)) samples.shift()
  if (!s.lookup) appendReading(s, obs)
  return obs
}
const ratings = ['minimal', 'moderate', 'good']
function summarize(a) {
  const r = a.map((m) => m.ms).filter((n) => Number.isFinite(n) && n > 0)
  const p = a.map((m) => m.dbm).filter(power)
  const middle = median(r)
  const rated = a.map((m) => ratings.indexOf(m.quality)).filter((v) => v >= 0)
  return {
    x: a[0].x,
    z: a[0].z,
    n: a.length,
    ms: middle,
    jitter: r.length > 1 ? median(r.map((v) => Math.abs(v - middle))) : null,
    loss: Math.round(100 * (1 - r.length / a.length)),
    dbm: median(p),
    ...(rated.length ? { quality: Math.floor(median(rated)) } : {}),
  }
}

function add(groups, rooms, sample) {
  const room = roomAt(rooms, sample)
  const key = cellKey(sample) + '/' + room
  let group = groups.get(key)
  if (!group) {
    group = { index: groups.size, readings: [] }
    groups.set(key, group)
  }
  group.readings.push(sample)
  return group
}

function groupAll(samples, rooms) {
  const groups = new Map()
  for (const obs of samples) add(groups, rooms, obs)
  const cells = Array.from(groups.values(), (g) => summarize(g.readings))
  return { groups, cells, samples, count: samples.length }
}

export function aggregate(samples, rooms = []) {
  return groupAll(samples, rooms).cells
}

// Keep the index out of saved files. A changed boundary, restored scan or
// eviction from the bounded history requires regrouping all remaining data.
const active = new WeakMap()
export function regroup(s) {
  const next = groupAll(s.observations, s.rooms || [])
  active.set(s, next)
  s.cells = next.cells
}
function appendReading(s, obs) {
  const { observations, rooms = [] } = s
  const state = active.get(s)
  if (
    !state ||
    state.samples !== observations ||
    state.count + 1 !== observations.length ||
    state.cells !== s.cells
  ) {
    return regroup(s)
  }
  const group = add(state.groups, rooms, obs)
  const next = s.cells.slice()
  next[group.index] = summarize(group.readings)
  state.count++
  s.cells = state.cells = next
}

export function probeStart(s, now) {
  if (s.native && (s.lost || !s.nativePose || now - s.nativePose.at > 700)) return null
  return {
    // The return pose lives only in the short in-memory sensor window.
    // It is unrelated to the saved coordinate frame until a visual match.
    pose: s.nativePose || (s.lookup ? { x: 0, z: 0 } : s.path.at(-1)),
    epoch: s.trackingEpoch,
    zone: s.zone,
    field: s.field,
    quality: s.quality,
    at: now,
  }
}
export function probeFinish(s, start, result) {
  if (!start || s.lost || start.epoch !== s.trackingEpoch) return null
  return observe(s, start.at, { ...result, quality: start.quality }, start.pose, start.zone, start.field)
}
export function magneticField({ x, y, z }, now) {
  const value = Math.hypot(x, y, z)
  return value > 5 && value < 180 ? { value: Math.round(value * 10) / 10, at: now } : null
}
function paired(m) {
  return Number.isFinite(m.field) && Number.isFinite(m.ms) && m.ms > 0
}

// Keep only consecutive, successful samples taken close to this spot.
// A lost packet or walking out of range ends the previous room's evidence.
export function recentSignals(s, now) {
  const rows = []
  if (!s.recent?.length) return rows
  const p = s.nativePose
  if (s.native && (!p || s.lost || now - p.at > 700)) return rows
  let later = now
  for (let i = s.recent.length - 1; i >= 0; i--) {
    const m = s.recent[i]
    if (
      !paired(m) ||
      m.at > later ||
      later - m.at > 1500 ||
      now - m.at >= 3800 ||
      (p && Math.hypot(m.x - p.x, m.z - p.z) > 0.75)
    )
      break
    rows.push(m)
    later = m.at
  }
  return rows
}
// A recent magnetic signature and an independent link measurement must
// separate at least two labelled areas. Signals alone never yield a dot.
export function likelyArea(s, now) {
  const group = (a) => {
    const valid = a.filter(paired)
    if (valid.length < 3) return null
    const field = valid.map((m) => m.field)
    const ms = valid.map((m) => m.ms)
    const dbm = valid.map((m) => m.dbm).filter(power)
    const center = median(field)
    if (median(field.map((f) => Math.abs(f - center))) > 3) return null
    return { field: center, ms: median(ms), dbm: dbm.length >= 3 ? median(dbm) : null }
  }
  const cur = group(recentSignals(s, now))
  if (!cur) return null
  const groups = []
  for (let zone = 1; zone < s.names.length; zone++) {
    const g = group(s.observations.filter((m) => m.zone === zone))
    if (g) groups.push({ zone, g })
  }
  // Compare all rooms on the same radio scale when AP readings are partial.
  const usePower = power(cur.dbm) && groups.every(({ g }) => power(g.dbm))
  const scores = []
  for (const { zone, g } of groups) {
    const magnetic = Math.abs(g.field - cur.field) / 4
    const radio =
      usePower
        ? Math.abs(g.dbm - cur.dbm) / 6
        : Math.abs(Math.log((g.ms + 2) / (cur.ms + 2))) / 0.6
    scores.push({ zone, magnetic, radio, cost: magnetic + radio })
  }
  scores.sort((a, b) => a.cost - b.cost)
  const [a, b] = scores
  return b &&
    a.cost < 1.65 &&
    b.cost - a.cost > 2 &&
    b.magnetic - a.magnetic > 0.9 &&
    b.radio - a.radio > 0.35
    ? a.zone
    : null
}
export function guidance(s, now) {
  const { path, views } = s
  const last = views.at(-1)
  if (s.layoutPaused) return 'Room scan interrupted. Use Next room to resume the outline.'
  const hint = capacityHint(views.length, s.native ? s.surfaces?.length ?? 0 : null, s.capacity)
  if (hint) return hint
  if (!last) return 'Face a doorway or furniture. Hold still for your first view.'
  if (s.angularSpeed > 65 || s.speed > 1.55) return 'Slow down. Keep nearby objects in view.'
  const here = path.at(-1)
  const nearby = views.filter((v) => Math.hypot(v.x - here.x, v.z - here.z) < 1.5)
  const cue = s.native && s.nativePose && viewCoverage(s).cue
  if (cue && cue !== 'side' && cue !== 'varied') return surfaceCues[cue]
  if (!cue && nearby.length >= 2 && !nearby.some((v) => v.tilt < -0.17))
    return 'Tilt up slowly to fill in the upper walls.'
  if (!cue && nearby.length >= 2 && !nearby.some((v) => v.tilt > 0.24))
    return 'Tilt down toward the floor and furniture.'
  if (now - s.learnedAt > 4300)
    return (cue ? cue === 'side' : nearby.length < 4)
      ? 'Turn slowly to the side for another view.'
      : 'Move forward a little faster toward the next area.'
  if (s.speed > 0.25) return 'Keep this pace. Pause at doors and turns.'
  return 'Sweep slowly from side to side, then walk forward.'
}
export function positionText(p) {
  return 'X ' + p.x.toFixed(1) + ' m   ·   Z ' + p.z.toFixed(1) + ' m'
}
