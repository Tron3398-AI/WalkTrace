import { mapCapacity } from '../phone/capacity.js'
import { validScan } from './saved.js'

// Right-handed metres; Y up. Heading 0 looks down -Z and turns clockwise.
export const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
export const validPower = (v) => Number.isFinite(v) && v >= -110 && v < 0

export function createWalk(id, name, source) {
  return {
    version: 1,
    id,
    name,
    source,
    date: Date.now(),
    points: [],
    rooms: [],
    samples: [],
    events: [],
    frames: [],
    walls: [],
    planes: [],
    latency: [],
    segment: 0,
  }
}
export function step(p, yaw, length, t) {
  return { x: p.x + length * Math.sin(yaw), z: p.z - length * Math.cos(yaw), y: p.y, yaw, t }
}
export function record(w, p) {
  const last = w.points.at(-1)
  if (![p.x, p.y, p.z, p.yaw, p.t].every(Number.isFinite) || p.t < 0 || (last && last.t >= p.t)) return false
  if (
    last &&
    last.seg === w.segment &&
    w.source === 'camera' &&
    (p.t - last.t > 2 || distance(p, last) > 0.45 + 3 * (p.t - last.t))
  )
    w.segment++
  w.points.push({ ...p, seg: w.segment })
  return true
}
export function length(w) {
  return w.points.reduce(
    (sum, p, i, ps) => (i && ps[i - 1].seg === p.seg ? sum + distance(p, ps[i - 1]) : sum),
    0,
  )
}
// Timestamp matching never bridges an interruption or extrapolates into unobserved space.
export function atTime(w, t, skew = 0.65) {
  if (!Number.isFinite(t)) return null
  const ps = w.points
  let lo = 0,
    hi = ps.length
  while (lo < hi) {
    const m = (lo + hi) >> 1
    if (ps[m].t < t) lo = m + 1
    else hi = m
  }
  const a = ps[lo - 1],
    b = ps[lo]
  if (b?.t === t) return b
  if (w.source === 'steps' && a && a.seg === w.segment) return a
  if (!a || !b) {
    const p = a || b
    return p && Math.abs(p.t - t) <= skew ? p : null
  }
  if (a.seg !== b.seg || b.t - a.t > 2 * skew) return null
  const u = (t - a.t) / (b.t - a.t)
  return { x: a.x + (b.x - a.x) * u, z: a.z + (b.z - a.z) * u }
}
// Rendering interpolates only between consecutive samples in one segment.
// Sensor matching still uses the actual recorded positions and timestamps.
export function replayPose(a, b, t) {
  if (!b || b.seg !== a.seg || b.t <= a.t || b.t - a.t > 2) return a
  const u = clamp((t - a.t) / (b.t - a.t), 0, 1)
  const delta = b.yaw - a.yaw
  return {
    x: a.x + (b.x - a.x) * u,
    y: a.y + (b.y - a.y) * u,
    z: a.z + (b.z - a.z) * u,
    yaw: a.yaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * u,
  }
}
export function fingerprint(values) {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([k, v]) => /^[a-zA-Z0-9_-]{1,64}$/.test(k) && !Object.hasOwn(Object.prototype, k) && validPower(v),
    ),
  )
}
export function addSample(w, values, t, now) {
  const v = fingerprint(values),
    p = atTime(w, t)
  if (
    !p ||
    !Object.keys(v).length ||
    !Number.isFinite(now) ||
    t < 0 ||
    t > now + 0.05 ||
    now - t > 2 ||
    w.samples.at(-1)?.t >= t
  )
    return false
  w.samples.push({ x: p.x, z: p.z, t, values: v })
  return true
}
export function roomAt(w, p, radius = 2.8) {
  const found = w.rooms.map((r) => ({ ...r, d: distance(p, r) })).sort((a, b) => a.d - b.d)
  if (!found.length || found[0].d > radius || found[1]?.d - found[0].d < 0.45) return null
  return found[0].name
}
// Compare only separate, live observations against saved fingerprints. Refuse
// weak matches and similar fingerprints at distant points instead of averaging across walls.
export function locate(w, values) {
  const live = fingerprint(values),
    options = []
  for (const s of w.samples) {
    const common = Object.keys(live).filter((k) => Object.hasOwn(s.values, k))
    if (common.length < 2) continue
    const rmse = Math.sqrt(common.reduce((a, k) => a + (live[k] - s.values[k]) ** 2, 0) / common.length)
    const n = new Set([...Object.keys(live), ...Object.keys(s.values)]).size
    options.push({ ...s, error: rmse + 6 * (1 - common.length / n) })
  }
  options.sort((a, b) => a.error - b.error)
  const best = options[0]
  if (!best) return { unknown: 'Need two shared Wi-Fi signals' }
  if (best.error > 9) return { unknown: 'No close signal match' }
  const near = options.filter((o) => o.error <= best.error + 3)
  if (near.some((o) => distance(best, o) > 2.5)) return { unknown: 'Several places match' }
  let x = 0,
    z = 0,
    total = 0
  for (const o of near.slice(0, 4)) {
    const weight = 1 / (1 + o.error) ** 2
    x += weight * o.x
    z += weight * o.z
    total += weight
  }
  const p = { x: x / total, z: z / total }
  return { ...p, room: roomAt(w, p), error: best.error }
}
export function heatColor(dbm) {
  return dbm >= -55 ? 0x0cbb95 : dbm >= -67 ? 0x88bc45 : dbm >= -77 ? 0xf4ae43 : 0xef6549
}
export function latencyColor(ms) {
  return ms <= 15 ? 0x0cbb95 : ms <= 40 ? 0x88bc45 : ms <= 100 ? 0xf4ae43 : 0xef6549
}
export function bounds(w) {
  let x0 = Infinity,
    z0 = Infinity,
    x1 = -Infinity,
    z1 = -Infinity
  const add = ({ x, z }) => {
    x0 = Math.min(x0, x)
    x1 = Math.max(x1, x)
    z0 = Math.min(z0, z)
    z1 = Math.max(z1, z)
  }
  w.points.forEach(add)
  w.walls.forEach(([a, b]) => {
    add(a)
    add(b)
  })
  return x0 === Infinity
    ? { x: 0, z: 0, size: 5 }
    : { x: (x0 + x1) / 2, z: (z0 + z1) / 2, size: Math.max(4, x1 - x0, z1 - z0) }
}
export function clearOfWalls(p, walls, r = 0.19) {
  return !walls.some(([a, b]) => {
    const dx = b.x - a.x,
      dz = b.z - a.z
    const u = clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1), 0, 1)
    return Math.hypot(a.x + dx * u - p.x, a.z + dz * u - p.z) < r
  })
}
// Back-project a sampled depth camera (millimetres) with its matching intrinsics.
// ARKit delivers a column-major camera-to-world matrix. Rows start at image top.
export function surface(frame, depth) {
  const {
    width: w,
    height: h,
    k: [fx, fy, cx, cy],
    matrix: m,
  } = frame
  if (w * h !== depth.length || fx <= 0 || fy <= 0 || m.length !== 16) throw Error('Invalid depth frame')
  const vertices = new Float32Array(w * h * 3),
    uv = new Float32Array(w * h * 2),
    triangles = []
  function triangle(a, b, c) {
    const lo = Math.min(depth[a], depth[b], depth[c]),
      hi = Math.max(depth[a], depth[b], depth[c])
    if (lo >= 180 && hi <= 6000 && hi - lo < Math.max(100, 0.07 * lo)) triangles.push(a, b, c)
  }
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const a = j * w + i,
        d = depth[a] * 0.001,
        x = ((i + 0.5 - cx) * d) / fx,
        y = ((cy - j - 0.5) * d) / fy
      for (let r = 0; r < 3; r++) vertices[3 * a + r] = x * m[r] + y * m[4 + r] - d * m[8 + r] + m[12 + r]
      uv[2 * a] = (i + 0.5) / w
      uv[2 * a + 1] = 1 - (j + 0.5) / h
      if (i + 1 < w && j + 1 < h) {
        triangle(a, a + w, a + 1)
        triangle(a + 1, a + w, a + w + 1)
      }
    }
  return { vertices, uv, triangles }
}
export function validate(w) {
  if (
    !w ||
    w.version !== 1 ||
    !['camera', 'steps', 'manual', 'sample'].includes(w.source) ||
    (w.scan !== undefined && !validScan(w.scan)) ||
    typeof w.name !== 'string' ||
    !['points', 'rooms', 'samples', 'events', 'walls', 'frames', 'planes'].every((k) =>
      Array.isArray(w[k]),
    ) ||
    !w.points.length ||
    w.points.length > 100000 ||
    w.frames.length > 300 ||
    w.rooms.length > 500 ||
    w.samples.length > 10000 ||
    w.walls.length > 5000 ||
    w.planes.length > 1000 ||
    w.events.length > 5000 ||
    !Number.isFinite(w.date) ||
    w.name.length > 120 ||
    (w.floor !== undefined && !Number.isFinite(w.floor))
  )
    throw Error('Invalid walk file')
  w.latency ??= []
  if (
    w.tiles !== undefined &&
    (!Array.isArray(w.tiles) ||
      w.tiles.length > mapCapacity ||
      w.tiles.some(
        (t) =>
          t !== null &&
          (typeof t !== 'string' || t.length > 161000 || t.length % 12 !== 0 || !/^[a-zA-Z0-9+/]*$/.test(t)),
      ))
  )
    throw Error('Invalid surface data')
  const pos = (p) => [p.x, p.z].every((v) => Number.isFinite(v) && Math.abs(v) < 10000)
  if (
    !Array.isArray(w.latency) ||
    w.latency.length > 20000 ||
    w.latency.some((p) => !pos(p) || !Number.isFinite(p.ms) || p.ms <= 0)
  )
    throw Error('Invalid hub measurements')
  if (
    w.points.some(
      (p, i) =>
        !pos(p) || ![p.y, p.t, p.yaw, p.seg].every(Number.isFinite) || (i && w.points[i - 1].t >= p.t),
    ) ||
    w.rooms.some((p) => !pos(p) || typeof p.name !== 'string') ||
    w.walls.some((a) => !Array.isArray(a) || a.length !== 2 || !a.every(pos)) ||
    w.samples.some(
      (p) =>
        !pos(p) ||
        !Number.isFinite(p.t) ||
        !Object.keys(p.values).length ||
        Object.keys(p.values).length > 500 ||
        Object.keys(fingerprint(p.values)).length !== Object.keys(p.values).length,
    ) ||
    w.events.some((p) => !pos(p)) ||
    w.planes.some(
      (a) =>
        !Array.isArray(a) ||
        a.length % 9 !== 0 ||
        a.length > 90000 ||
        a.some((v) => !Number.isFinite(v) || Math.abs(v) > 10000),
    ) ||
    w.frames.some(
      (f) =>
        !/^data:image\/jpeg;base64,[a-zA-Z0-9+/=]+$/.test(f.photo) ||
        !Number.isInteger(f.width) ||
        !Number.isInteger(f.height) ||
        f.width < 2 ||
        f.height < 2 ||
        f.width > 256 ||
        f.height > 256 ||
        f.k?.length !== 4 ||
        !f.k.every(Number.isFinite) ||
        f.k[0] <= 0 ||
        f.k[1] <= 0 ||
        f.matrix?.length !== 16 ||
        !f.matrix.every(Number.isFinite) ||
        (f.depth && atob(f.depth).length !== 2 * f.width * f.height),
    )
  )
    throw Error('Invalid geometry or readings')
  return w
}

// Project a world-space triangle onto the best fully covering camera frame.
// Prefer large projected area. Planes recovered without depth can still show
// occluders such as furniture, so leave unmatched triangles visibly neutral.
export function projectTriangle(tri, frames) {
  let best = null,
    area = 0
  for (const frame of frames) {
    const {
      matrix: m,
      width,
      height,
      k: [fx, fy, cx, cy],
    } = frame
    const uv = []
    for (let i = 0; i < 9; i += 3) {
      const x = tri[i] - m[12],
        y = tri[i + 1] - m[13],
        z = tri[i + 2] - m[14]
      const d = -(x * m[8] + y * m[9] + z * m[10])
      if (d < 0.25 || d > 8) break
      const u = (cx + (fx * (x * m[0] + y * m[1] + z * m[2])) / d) / width
      const v = 1 - (cy - (fy * (x * m[4] + y * m[5] + z * m[6])) / d) / height
      if (u < 0.01 || u > 0.99 || v < 0.01 || v > 0.99) break
      uv.push(u, v)
    }
    if (uv.length !== 6) continue
    const [a, b, c, d, e, f] = uv
    const size = Math.abs((c - a) * (f - b) - (d - b) * (e - a))
    if (size > area) {
      best = { frame, uv }
      area = size
    }
  }
  return best
}

// Subdivide large triangles before projection so a small patch of wall
// can use a photo that would not cover the whole wall.
export function* patches(v, depth = 0) {
  const edges = [0, 3, 6].map((i) => Math.hypot(...[0, 1, 2].map((k) => v[i + k] - v[((i + 3) % 9) + k])))
  const longest = Math.max(...edges)
  if (longest < 0.65 || depth >= 7) {
    yield v
    return
  }
  const i = edges.indexOf(longest) * 3
  const corner = (j) => v.slice(j, j + 3)
  const a = corner(i),
    b = corner((i + 3) % 9),
    c = corner((i + 6) % 9),
    mid = a.map((value, k) => (value + b[k]) / 2)
  yield* patches([...a, ...mid, ...c], depth + 1)
  yield* patches([...mid, ...b, ...c], depth + 1)
}
