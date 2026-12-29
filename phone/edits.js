import { aggregate } from './metrics.js'
import { area } from './survey.js'
import { roomAt } from './polygon.js'

export function validOutline(poly) {
  if (
    !Array.isArray(poly) ||
    poly.length < 3 ||
    poly.length > 16 ||
    !poly.every((p) => Number.isFinite(p?.x) && Number.isFinite(p?.z)) ||
    area(poly) < 0.8
  )
    return false
  const turn = (a, b, p) => (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x)
  const overlap = (a, b, c, d) =>
    Math.max(Math.min(a, b), Math.min(c, d)) <= Math.min(Math.max(a, b), Math.max(c, d))
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length]
    if (Math.hypot(a.x - b.x, a.z - b.z) < 0.06) return false
    for (let j = i + 2; j < poly.length; j++) {
      if (!i && j === poly.length - 1) continue
      const c = poly[j],
        d = poly[(j + 1) % poly.length]
      if (
        overlap(a.x, b.x, c.x, d.x) &&
        overlap(a.z, b.z, c.z, d.z) &&
        turn(a, b, c) * turn(a, b, d) <= 0 &&
        turn(c, d, a) * turn(c, d, b) <= 0
      )
        return false
    }
  }
  return true
}

// Re-label the views and sensor samples together, only where the boundary moved.
// Keep their original coordinates, timestamps and measured geometry.
export function editRoom(map, zone, label, poly) {
  const name = label.trim().replace(/\s+/g, ' ').slice(0, 32)
  if (!name) throw Error('Enter a room name.')
  if (map.names.some((v, i) => i !== zone && v.toLowerCase() === name.toLowerCase()))
    throw Error('Choose a different name for each area.')
  const rooms = map.rooms.slice(),
    names = map.names.slice()
  const index = map.zones.indexOf(zone)
  if (index !== -1) {
    if (!validOutline(poly)) throw Error('Check for crossed walls or corners too close together.')
    rooms[index] = poly
  }
  const target = zone || names.length
  if (target >= 40) throw Error('This map already has 39 named areas.')
  names[target] = name
  const reassign = (p) => {
    if (!zone && p.zone === 0) return { ...p, zone: target }
    if (index < 0) return p
    const next = roomAt(rooms, p)
    if (next === roomAt(map.rooms, p) && !map.zones.includes(p.zone)) return p
    const zoneAtPoint = next < 0 ? 0 : map.zones[next]
    return p.zone === zoneAtPoint ? p : { ...p, zone: zoneAtPoint }
  }
  const observations = map.observations.map(reassign)
  return {
    ...map,
    names,
    rooms,
    views: map.views.map(reassign),
    ...(map.surfaces ? { surfaces: map.surfaces.map(reassign) } : {}),
    observations,
    ...(observations.length ? { cells: aggregate(observations, rooms) } : {}),
  }
}
