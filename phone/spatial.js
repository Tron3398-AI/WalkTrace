import { recentSignals, regroup } from './metrics.js'
import { roomAt, wallDistance } from './polygon.js'
import { doorwayZones, trackingJump } from './passages.js'
export { wallsFor } from './passages.js'
export { contains } from './polygon.js'
import { followFix } from './alignment.js'
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
export function updateRoom(s, polygon, id) {
  if (
    polygon.length < 3 ||
    polygon.length > 16 ||
    !polygon.every((p) => [p.x, p.z].every(Number.isFinite))
  )
    return
  let index = id ? s.floorIds.indexOf(id) : -1
  if (index < 0) {
    if (s.rooms.length >= 16) return
    index = s.rooms.length
    let zone = s.zone
    if (!zone || s.zones.includes(zone)) {
      if (s.names.length >= 40) return
      zone = s.names.push('Room ' + (index + 1)) - 1
    }
    s.floorIds.push(id || 'sweep-' + index)
    s.zones.push(zone)
  }
  s.rooms[index] = polygon
  if (s.observations.length) regroup(s)
  for (const list of [s.views, s.observations, s.surfaces || []]) {
    for (const p of list) {
      const i = roomAt(s.rooms, p)
      if (i >= 0) p.zone = s.zones[i]
      else if (s.zones.includes(p.zone)) p.zone = 0
    }
  }
  inRoom(s, s.nativePose || s.path.at(-1))
}
export function zoneAt(s, p, fallback) {
  const i = roomAt(s.rooms || [], p)
  if (i !== -1) return s.zones?.[i] ?? fallback
  return s.zones?.includes(fallback) ? 0 : fallback
}
export function inRoom(s, p) {
  s.zone = zoneAt(s, p, s.zone)
}
export function acceptPose(s, e, now) {
  const valid = e.normal && [e.x, e.z, e.y, e.yaw, e.tilt].every(Number.isFinite)
  // ARKit can go silent or jump without an explicit loss event. Do not
  // match across that break or include it in walked distance or speed.
  const old = s.nativePose
  const interrupted = !valid || (old && (now - old.at > 1500 || trackingJump(old, e)))
  if (interrupted && !s.lost) {
    s.trackingEpoch = (s.trackingEpoch || 0) + 1
    s.anchor = s.fix = null
    s.guess = null
    if (s.lookup && s.recent) s.recent.length = 0
    s.speed = s.angularSpeed = 0
  }
  if (!valid) {
    s.ready = false
    s.lost = true
    return
  }
  s.ready = true
  s.lost = false
  const { x, z, y, yaw, tilt } = e
  s.nativePose = { x, z, y, yaw, tilt, at: now }
  s.tracker.state.at = now
  s.tracker.state.samples++
  s.tracker.state.yaw = yaw
  if (s.lookup) {
    if (s.guess && recentSignals(s, now).length < 3) s.guess = null
    return followFix(s, now)
  }
  const last = s.path.at(-1)
  const seg = s.trackingEpoch || 0
  const next = seg ? { x, z, seg } : { x, z }
  if (s.path.length === 1 && !s.arStarted) {
    s.arStarted = true
    s.path[0] = next
  } else if (distance(next, last) > 0.16 || (last.seg ?? 0) !== seg) {
    s.path.push(next)
  }
  inRoom(s, { x, z })
}

// A doorway or hallway may be a recognizable spot even without a label.
// Keep its measured position and describe the nearest known room separately.
export function matchLabel(map, point, index) {
  const { rooms = [], zones = [], views, names } = map
  const inside = roomAt(rooms, point)
  const inDoor = point.aligned || map.aligned ? doorwayZones(map, point) : null
  if (inDoor?.size === 2 && (inside < 0 || inDoor.has(zones[inside])))
    return 'Doorway · ' + [...inDoor].map((zone) => names[zone]).join(' / ')
  const own = zones[inside]
  if (own && names[own]) return 'Near ' + names[own]
  const label = views[index]?.zone
  // A landmark with no outline can still be a manually named area.
  // A camera recorded inside a room is not proof the phone is still there.
  if (label && !zones.includes(label) && names[label] && distance(views[index], point) < 0.85)
    return 'Near ' + names[label]
  let best = Infinity,
    nearest
  function consider(zone, d) {
    if (zone && names[zone] && d < best) {
      best = d
      nearest = zone
    }
  }
  for (const v of views) if (!zones.includes(v.zone)) consider(v.zone, distance(point, v))
  rooms.forEach((poly, i) => consider(zones[i], wallDistance(poly, point)))
  return nearest ? 'Closest room · ' + names[nearest] : 'Saved spot ' + (index + 1)
}
