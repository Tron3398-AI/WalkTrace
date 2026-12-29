// Ray intersections in a rotated, off-center floor plan. Each frame covers
// 48 degrees with 12 horizontal sensor columns and up to eight height rows.
export function wallScene(seed, { opening = false, blocked = false } = {}) {
  let state = seed
  const rand = () => (state = (1664525 * state + 1013904223) >>> 0) / 4294967296
  const width = 3 + rand() * 2.6,
    height = 2.7 + rand() * 1.9
  const center = { x: rand() * 12 - 6, z: rand() * 12 - 6 }
  const left = -width * (0.35 + rand() * 0.3),
    bottom = -height * (0.35 + rand() * 0.3)
  const right = left + width,
    top = bottom + height
  const angle = rand() * Math.PI * 2,
    c = Math.cos(angle),
    s = Math.sin(angle)
  const at = (x, z) => [center.x + c * x - s * z, center.z + s * x + c * z]
  const corners = [at(left, bottom), at(right, bottom), at(right, top), at(left, top)]
  const frames = []
  for (let k = 0; k < 90; k++) {
    const edges = []
    for (let i = 0; i < 12; i++) {
      const bearing = ((4 * k - 22 + 4 * i + rand() * 1.5) * Math.PI) / 180
      const x = Math.cos(bearing),
        z = Math.sin(bearing)
      const d = Math.min((x > 0 ? right : left) / x, (z > 0 ? top : bottom) / z)
      for (let j = 0; j < 8; j++) {
        if (rand() < 0.13) continue
        let dist = d + (rand() - 0.5) * 0.06
        if (opening && x > 0 && Math.abs(d * z) < 0.34) dist += 1.2
        if (blocked && z < 0 && d * x > -0.42 && d * x < 0.35 && j < 6) dist *= 0.64
        if (rand() < 0.04) dist *= 0.72
        edges.push(at(dist * x, dist * z))
      }
    }
    frames.push(edges)
  }
  return { center, corners, area: width * height, frames }
}
