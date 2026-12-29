export function contains(poly, p) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j]
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x)
      inside = !inside
  }
  return inside
}

// A doorway sweep can leave two slightly overlapping outlines. Prefer the
// room whose boundary is farther from the point, independent of scan order.
export function wallDistance(poly, p) {
  let best = Infinity
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length]
    const x = b.x - a.x,
      z = b.z - a.z
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * x + (p.z - a.z) * z) / (x * x + z * z || 1)))
    best = Math.min(best, (p.x - a.x - x * t) ** 2 + (p.z - a.z - z * t) ** 2)
  }
  return Math.sqrt(best)
}

export function roomAt(rooms, p) {
  let best = -1,
    clearance = -1
  for (let i = 0; i < rooms.length; i++) {
    if (!contains(rooms[i], p)) continue
    if (best < 0) {
      best = i
      continue
    }
    if (clearance < 0) clearance = wallDistance(rooms[best], p)
    const d = wallDistance(rooms[i], p)
    if (d > clearance) {
      best = i
      clearance = d
    }
  }
  return best
}
