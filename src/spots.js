import { wallsFor } from '../phone/passages.js'
import { roomAt } from '../phone/polygon.js'

// Take the user to an actual recorded pose, including the camera's heading,
// tilt and height. A room center may be inside furniture or an unmeasured gap.
export function spotPlan({ rooms, names, zones, path, views, doors, doorsResolved }) {
  const all = [...rooms.flat(), ...path, ...views]
  function bounds(key) {
    const values = all.map((p) => p[key])
    const low = Math.min(...values),
      high = Math.max(...values)
    return { mid: (low + high) / 2, size: high - low }
  }
  const bx = bounds('x'),
    bz = bounds('z')
  const scale = Math.min(68, 280 / bx.size, 148 / bz.size)
  const position = (p) => [160 + (p.x - bx.mid) * scale, 94 + (p.z - bz.mid) * scale]
  const spots = views.map((v, index) => {
    const room = roomAt(rooms, v)
    const zone = room >= 0 ? zones?.[room] : v.zone
    const name = (zone && names[zone]) || (room >= 0 ? 'Room ' + (room + 1) : '')
    return { index, xy: position(v), name }
  })
  const destinations = new Map()
  for (const spot of spots) {
    if (!spot.name) continue
    const other = destinations.get(spot.name)
    if (!other || Math.abs(views[spot.index].tilt ?? 0) < Math.abs(views[other.index].tilt ?? 0))
      destinations.set(spot.name, spot)
  }
  const trail = path.map(position)
  const runs = []
  trail.forEach((point, i) => {
    if (!i || (path[i].seg ?? 0) !== (path[i - 1].seg ?? 0)) runs.push([])
    runs.at(-1).push(point)
  })
  const walls = wallsFor(rooms, path, doors, doorsResolved).map((pair) => pair.map(position))
  return {
    spots,
    destinations,
    rooms: rooms.map((poly) => poly.map(position)),
    path: trail,
    runs,
    walls,
  }
}
