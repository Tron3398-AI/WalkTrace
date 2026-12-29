import { blockedTransfer } from './passages.js'
import { contains, roomAt } from './polygon.js'

// Camera poses from a return visit use a new AR origin. The hub estimates
// its horizontal rotation relative to the saved map from depth landmarks.
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const complete = (p) => p && [p.x, p.z, p.yaw].every(Number.isFinite)

// Both shutters must agree in the saved coordinate system. Missing
// heights from older hubs leave the legacy horizontal result intact.
export function sharedHeight(a, b) {
  if (a.y === undefined || b.y === undefined) return undefined
  if (
    ![a.y, b.y].every((y) => Number.isFinite(y) && Math.abs(y) < 100) ||
    Math.abs(a.y - b.y) > 0.12
  )
    return null
  return (a.y + b.y) / 2
}

function project(base, rotation, origin, current) {
  const x = current.x - origin.x,
    z = current.z - origin.z
  const c = Math.cos(rotation),
    s = Math.sin(rotation)
  return {
    ...([base.y, origin.y, current.y].every(Number.isFinite)
      ? { y: base.y + (current.y - origin.y) }
      : {}),
    x: base.x + x * c - z * s,
    z: base.z + x * s + z * c,
    yaw: wrap(current.yaw + rotation),
  }
}

export function combineFits(a, b, acrossRooms = false) {
  const from = a.adjusted,
    to = b.adjusted
  const poses = complete(a.pose) && complete(b.pose)
  if (poses && Number.isFinite(from.rotation) && Number.isFinite(to.rotation)) {
    const turn = wrap(to.rotation - from.rotation)
    if (Math.abs(turn) > (acrossRooms ? 0.1 : 0.22) || distance(a.pose, b.pose) > 1.75) return null
    const predicted = project(from, from.rotation, a.pose, b.pose)
    if (distance(predicted, to) > (acrossRooms ? 0.18 : 0.4)) return null
    const y = sharedHeight(predicted, to)
    if (y === null) return null
    const rotation = wrap(from.rotation + turn / 2)
    return {
      ...(y === undefined ? {} : { y }),
      x: (predicted.x + to.x) / 2,
      z: (predicted.z + to.z) / 2,
      yaw: wrap(b.pose.yaw + rotation),
      rotation,
    }
  }
  if (distance(from, to) > 0.55 || (poses && distance(a.pose, b.pose) > 0.5)) return null
  return { x: (from.x + to.x) / 2, z: (from.z + to.z) / 2 }
}

// Only move a confirmed dot between fresh matches. Project from the original
// shutter pose each time to avoid accumulating drift frame by frame.
export function followFix(s, now) {
  const a = s.anchor
  if (!a) return
  const current = s.nativePose
  const moving = Number.isFinite(a.fix.rotation)
  if (
    !s.lost &&
    complete(current) &&
    now - a.at < 3500 &&
    now - current.at < 700 &&
    distance(a.pose, current) <= (moving ? 1.75 : 0.45)
  ) {
    const fix = moving ? { ...a.fix, ...project(a.fix, a.fix.rotation, a.pose, current) } : a.fix
    if (distance(fix, s.views[fix.index]) < 2.5) {
      const rooms = s.rooms || []
      const room = roomAt(rooms, fix)
      if (moving && room !== -1 && rooms.length > 1) {
        const start = a.inside || (roomAt(rooms, a.fix) < 0 ? s.views[fix.index] : a.fix)
        if (blockedTransfer(s, start, fix)) {
          // A reply captured on the old side cannot restore the same dot.
          s.trackingEpoch = (s.trackingEpoch || 0) + 1
          s.guess = null
          if (s.recent) s.recent.length = 0
          s.anchor = s.fix = s.search = null
          s.reason = 'boundary'
          return
        }
        // Remember the actual approach to a doorway through a small gap
        // or overlap. A straight chord from the original shutter can cut
        // across a jamb after a person has already rounded the corner.
        if (!rooms.some((poly, i) => i !== room && contains(poly, fix))) a.inside = fix
      }
      const zone = s.zones?.[room] ?? (s.zones?.includes(fix.zone) ? 0 : fix.zone)
      s.fix = zone === fix.zone ? fix : { ...fix, zone }
      return
    }
  }
  s.anchor = s.fix = null
  s.reason = 'busy'
}
