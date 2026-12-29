import { contains, roomAt } from './polygon.js'

// Infer openings from the full walk before reducing the route for display.
// Width is a navigation allowance. The path alone cannot measure the jambs.
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const segment = (p) => p.seg ?? 0
const scans = new WeakMap()
// Translated or rotated coordinates can round an exact two-meter step
// a few ulps upward. Use the same limit during capture and replay.
const epsilon = 1e-9
export const trackingJump = (a, b) => distance(a, b) > 2 + epsilon

function edges(rooms) {
  const result = []
  rooms.forEach((poly, room) =>
    poly.forEach((a, edge) => {
      const b = poly[(edge + 1) % poly.length],
        len = distance(a, b)
      if (len < 0.05) return
      const x = (b.x - a.x) / len,
        z = (b.z - a.z) / len
      result.push({
        room,
        edge,
        len,
        along: (p) => (p.x - a.x) * x + (p.z - a.z) * z,
        side: (p) => (p.x - a.x) * z - (p.z - a.z) * x,
        at: (t) => ({ x: a.x + x * t, z: a.z + z * t }),
      })
    }),
  )
  return result
}

function advance(w, p, reset, list) {
  const side = w.side(p)
  if (reset) w.anchor = null
  // A touch or a few centimeters of drift along a wall is not a crossing.
  if (Math.abs(side) < 0.1 - epsilon) return
  const prev = w.anchor
  w.anchor = { p, side }
  if (!prev || prev.side * side >= 0 || trackingJump(prev.p, p)) return
  const a = w.along(prev.p),
    b = w.along(p)
  const t = a + (prev.side / (prev.side - side)) * (b - a)
  if (t < 0.16 - epsilon || t > w.len - 0.16 + epsilon) return
  const center = w.at(t)
  // Retreading one threshold should not gradually erase the whole wall.
  if (list.some((d) => d.room === w.room && d.edge === w.edge && distance(center, d) < 0.65)) return
  if (list.length < 40) list.push({ ...center, room: w.room, edge: w.edge, width: 1.1 })
}

export function crossings(rooms, path) {
  if (!rooms.length || !path?.length) return []
  // A running walk only appends points. An edited room, reopened file or
  // replaced endpoint requires a fresh pass, including earlier crossings.
  const shape = JSON.stringify(rooms)
  let s = scans.get(path)
  if (!s || shape !== s.shape || path[s.count - 1] !== s.last) {
    s = { shape, walls: edges(rooms), count: 0, list: [] }
    scans.set(path, s)
  }
  for (let i = s.count; i < path.length; i++) {
    const p = path[i],
      prev = path[i - 1]
    const reset = !prev || segment(p) !== segment(prev) || trackingJump(prev, p)
    for (const w of s.walls) advance(w, p, reset, s.list)
  }
  s.count = path.length
  s.last = path.at(-1)
  return s.list.slice()
}

export function doorsFor({ rooms = [], path = [], doors = [], doorsResolved }) {
  if (doorsResolved) return doors
  return [...doors, ...crossings(rooms, path)].slice(0, 40)
}

export function wallsFor(rooms, path, doors = [], doorsResolved = false) {
  const result = []
  const openings = doorsFor({ rooms, path, doors, doorsResolved })
  for (const w of edges(rooms)) {
    const holes = []
    for (const d of openings) {
      if (d.room !== undefined && (d.room !== w.room || d.edge !== w.edge)) continue
      if (Math.abs(w.side(d)) < 0.24) holes.push([w.along(d), d.width / 2])
    }
    let end = 0
    for (const [pos, r] of holes.sort((a, b) => a[0] - a[1] - (b[0] - b[1]))) {
      if (pos - r >= w.len || pos + r <= end) continue
      if (pos - r > end + 0.04) result.push([w.at(end), w.at(pos - r)])
      end = Math.max(end, pos + r)
    }
    if (end < w.len - 0.04) result.push([w.at(end), w.at(w.len)])
  }
  return result
}

// Only use a walked crossing to reconcile adjacent room names. An observed
// or manually supplied door alone doesn't prove that the path went through it.
export function doorwayZones(map, p, radius = 0.32) {
  const zones = new Set()
  for (const door of doorsFor(map)) {
    const zone = map.zones?.[door.room]
    if (zone && distance(door, p) <= radius) zones.add(zone)
  }
  return zones
}

// A saved pose and a new estimate need not be in the same room. Only
// reject a transfer if two distinct, nearby outlines both describe a
// partition along the segment. An open hall has no such paired boundary.
function firstExit(poly, a, b) {
  const dx = b.x - a.x,
    dz = b.z - a.z
  let hit
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i],
      q = poly[(i + 1) % poly.length]
    const x = q.x - p.x,
      z = q.z - p.z
    const det = dx * z - dz * x
    if (Math.abs(det) < 1e-9) continue
    const u = ((p.x - a.x) * dz - (p.z - a.z) * dx) / det
    const t = ((p.x - a.x) * z - (p.z - a.z) * x) / det
    if (u < 0 || u > 1 || t < 0 || t > 1 || (hit && t >= hit.t)) continue
    // Measure the gap normal to the wall. A diagonal walk can travel
    // much farther than the wall thickness between these two crossings.
    const scale = Math.hypot(x, z)
    hit = { t, edge: i, x: a.x + t * dx, z: a.z + t * dz, nx: z / scale, nz: -x / scale }
  }
  return hit
}

export function blockedTransfer(map, from, to) {
  if (!from || !to || !(map?.rooms?.length > 1)) return false
  const { rooms } = map
  const a = roomAt(rooms, from),
    b = roomAt(rooms, to)
  if (a < 0 || b < 0 || a === b || contains(rooms[b], from) || contains(rooms[a], to)) return false
  const exit = firstExit(rooms[a], from, to)
  const entry = firstExit(rooms[b], to, from)
  if (!exit || !entry) return false
  const gap = (wall) => Math.abs((exit.x - entry.x) * wall.nx + (exit.z - entry.z) * wall.nz)
  if (Math.max(gap(exit), gap(entry)) > 0.45 + epsilon) return false
  const doors = doorsFor(map)
  const open = (room, hit) =>
    doors.some(
      (d) => d.room === room && d.edge === hit.edge && distance(d, hit) <= d.width / 2 + 0.05 + epsilon,
    )
  return !open(a, exit) || !open(b, entry)
}

// Keep bends and the two sides of a tracking interruption in the bounded
// route sent to the Mac. Split the stretch with the largest position error
// first. Equal spacing on a straight stretch preserves approximate timing.
const routes = new WeakMap()
export function displayPath(path) {
  const cap = 181
  if (path.length <= cap) return path
  const old = routes.get(path)
  if (old?.length === path.length && old.last === path.at(-1)) return old.points
  const ids = [0],
    spans = []
  function span(a, b) {
    if (b - a < 2) return
    const p = path[a],
      q = path[b],
      dx = (q.x - p.x) / (b - a),
      dz = (q.z - p.z) / (b - a)
    let cut = (a + b) >> 1,
      worst = 0.0001
    for (let i = a + 1; i < b; i++) {
      const x = path[i].x - p.x - (i - a) * dx,
        z = path[i].z - p.z - (i - a) * dz
      const d = x * x + z * z
      if (d > worst) {
        worst = d
        cut = i
      }
    }
    spans.push({ a, b, cut, score: worst + 0.00001 * (b - a) })
  }
  let start = 0
  for (let i = 1; i <= path.length; i++) {
    if (i < path.length && segment(path[i]) === segment(path[i - 1])) continue
    if (i - 1 > start) ids.push(i - 1)
    span(start, i - 1)
    if (i < path.length) ids.push(i)
    start = i
  }
  if (ids.length > cap) {
    // More breaks than available slots. Never connect distinct segments.
    const all = ids.splice(0)
    for (let i = 0; i < cap; i++) ids.push(all[Math.round((i * (all.length - 1)) / (cap - 1))])
  }
  while (ids.length < cap && spans.length) {
    let best = 0
    for (let j = 1; j < spans.length; j++) if (spans[j].score > spans[best].score) best = j
    const { a, b, cut } = spans[best]
    spans[best] = spans.at(-1)
    spans.pop()
    ids.push(cut)
    span(a, cut)
    span(cut, b)
  }
  const points = ids.sort((a, b) => a - b).map((i) => path[i])
  routes.set(path, { length: path.length, last: path.at(-1), points })
  return points
}
