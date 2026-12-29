// One measured return per covered bearing. In a rectangular room, projection
// onto either wall normal produces two tight clusters, one on each side of
// the scanner. Each cluster must be supported along the length of its wall.
const tolerance = 0.09
function offset(values) {
  if (values.length < 3) return
  values.sort((a, b) => a - b)
  let first = 0,
    count = 0,
    start = 0
  for (let end = 0; end < values.length; end++) {
    while (values[end] - values[first] > 2 * tolerance) first++
    if (end - first + 1 > count) {
      count = end - first + 1
      start = first
    }
  }
  if (count < 3) return
  return (values[start + Math.floor(count / 2)] + values[start + Math.floor((count - 1) / 2)]) / 2
}

function fit(points, angle) {
  const c = Math.cos(angle),
    s = Math.sin(angle)
  const sides = [[], [], [], []]
  const projected = points.map((p) => {
    const u = p.x * c + p.z * s,
      v = p.z * c - p.x * s
    sides[u < 0 ? 0 : 1].push(u)
    sides[v < 0 ? 2 : 3].push(v)
    return [u, v]
  })
  const limits = sides.map(offset)
  if (!limits.every(Number.isFinite)) return
  const [left, right, bottom, top] = limits
  if (right - left < 0.9 || top - bottom < 0.9) return
  const spans = sides.map(() => ({ n: 0, min: Infinity, max: -Infinity }))
  let score = 0,
    hits = 0,
    run = 0,
    prefix = 0
  let opening, inset
  for (const [u, v] of projected) {
    const i = u < 0 ? 0 : 1,
      j = v < 0 ? 2 : 3
    const du = Math.abs(limits[i] - u),
      dv = Math.abs(limits[j] - v)
    const over = Math.max(left - u, u - right, bottom - v, v - top)
    // A doorway can expose a farther wall. Intersect those rays with
    // the proposed room boundary. Ignore only a narrow opening on ONE
    // side with measured wall on both sides. Keep large annexes intact.
    if (over > tolerance) {
      const k = limits[i] / u < limits[j] / v ? i : j
      const along = k === i ? (v * limits[i]) / u : (u * limits[j]) / v
      if (!opening) opening = { k, min: along, max: along }
      if (opening.k !== k) return
      opening.min = Math.min(opening.min, along)
      opening.max = Math.max(opening.max, along)
      if (opening.max - opening.min > 1.05) return
      continue
    }
    if (Math.min(du, dv) > tolerance) {
      // Two separated insets can be the shoulders of an alcove. Do not
      // extend its far wall across the rest of the room.
      if (Math.min(du, dv) > 0.22) {
        if (inset && Math.hypot(inset.u - u, inset.v - v) > 1.05) return
        inset = { u, v }
      }
      if (!hits) prefix++
      if (++run > 2) return
      continue
    }
    run = 0
    hits++
    score += 1 - (Math.min(du, dv) / tolerance) ** 2
    const wall = spans[du < dv ? i : j],
      along = du < dv ? v : u
    wall.n++
    wall.min = Math.min(wall.min, along)
    wall.max = Math.max(wall.max, along)
  }
  if (run + prefix > 2 || hits < points.length * 0.86) return
  if (opening) {
    const { min, max } = spans[opening.k]
    if (min > opening.min - 0.18 || max < opening.max + 0.18) return
  }
  for (let i = 0; i < 4; i++) {
    const { n, min, max } = spans[i]
    const low = i < 2 ? bottom : left,
      high = i < 2 ? top : right
    // Reject extrapolated corners if only the middle of a wall was seen.
    if (
      n < 3 ||
      min > low + 0.4 * (high - low) ||
      max < high - 0.4 * (high - low) ||
      max - min < 0.48 * (high - low)
    )
      return
  }
  return { score, angle, limits }
}

export function rectangularWalls(points, center) {
  if (points.length < 31) return null
  const relative = points.map((p) => ({ x: p.x - center.x, z: p.z - center.z }))
  let best
  function consider(degrees) {
    const candidate = fit(relative, (degrees * Math.PI) / 180)
    if (candidate && (!best || candidate.score > best.score)) best = { ...candidate, degrees }
  }
  for (let degree = 0; degree < 90; degree += 2) consider(degree)
  if (!best) return null
  const coarse = best.degrees
  for (let i = -9; i <= 9; i++) if (i) consider(coarse + i / 5)
  const c = Math.cos(best.angle),
    s = Math.sin(best.angle)
  const corner = (u, v) => ({ x: center.x + c * u - s * v, z: center.z + s * u + c * v })
  const [left, right, bottom, top] = best.limits
  return [corner(left, bottom), corner(right, bottom), corner(right, top), corner(left, top)]
}
