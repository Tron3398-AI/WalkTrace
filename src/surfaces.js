import { planeRange } from '../hub/local-plane.mjs'
import { header, maxTexture } from '../phone/grid.js'

// jpeg-js writes baseline JPEGs. Check dimensions before creating a browser
// image, including when parsing an imported walk.
function validTexture(data, w, h) {
  if (data.length < 10 || data[0] !== 255 || data[1] !== 216) return false
  const read = (i) => data[i] * 256 + data[i + 1]
  for (let i = 2; i + 10 < data.length; ) {
    if (data[i] !== 255) return false
    const kind = data[i + 1],
      len = read(i + 2)
    if (len < 2 || i + 2 + len > data.length) return false
    if (kind === 192) {
      const scale = read(i + 7) / w
      return Number.isInteger(scale) && scale >= 2 && scale <= 4 && read(i + 5) === h * scale
    }
    if (kind !== 224 && kind !== 219 && kind !== 196) return false
    i += len + 2
  }
  return false
}
const dist2 = (p, a, b) => {
  const x = p[3 * a] - p[3 * b],
    y = p[3 * a + 1] - p[3 * b + 1],
    z = p[3 * a + 2] - p[3 * b + 2]
  return x * x + y * y + z * z
}

// In old grids many neighboring points round to the same centimeter.
// Average a small image-space window, rejecting returns on a different
// surface. Leave holes and silhouettes open instead of stretching across them.
function filterLegacy(position, valid, w, h) {
  const src = position.slice(),
    spacing = new Float32Array(w * h)
  const radius = 2
  for (let i = 0; i < w * h; i++) {
    if (!valid[i]) continue
    const x = i % w,
      y = (i / w) | 0
    let step = Infinity
    if (x > 0 && x + 1 < w && valid[i - 1] && valid[i + 1])
      step = Math.min(step, Math.sqrt(dist2(src, i - 1, i + 1)) * 0.5)
    if (y > 0 && y + 1 < h && valid[i - w] && valid[i + w])
      step = Math.min(step, Math.sqrt(dist2(src, i - w, i + w)) * 0.5)
    step = Math.max(0.006, Number.isFinite(step) ? Math.min(0.08, step) : 0.02)
    spacing[i] = step
    let sx = 0,
      sy = 0,
      sz = 0,
      total = 0
    for (let r = -radius; r <= radius; r++) {
      if (y + r < 0 || y + r >= h) continue
      for (let c = -radius; c <= radius; c++) {
        if (x + c < 0 || x + c >= w) continue
        const j = i + r * w + c
        if (!valid[j]) continue
        const d = c * c + r * r
        const limit = Math.min(0.16, 0.013 + step * (1 + Math.sqrt(d) * 1.6))
        if (dist2(src, i, j) > limit * limit) continue
        const weight = 1 / (1 + d)
        sx += weight * src[j * 3]
        sy += weight * src[j * 3 + 1]
        sz += weight * src[j * 3 + 2]
        total += weight
      }
    }
    position[i * 3] = sx / total
    position[i * 3 + 1] = sy / total
    position[i * 3 + 2] = sz / total
  }
  return spacing
}
// Filter along each original camera ray. On a plane, opposite points
// average to the center in inverse depth, even on an inclined surface.
// An unpaired sample could pull a silhouette or hole to one side.
function ranges(mm, w, h) {
  const out = new Float32Array(mm.length)
  const read = (i, j) => mm[j * w + i] / 1000
  for (let i = 0; i < mm.length; i++) {
    const center = mm[i]
    if (!center) continue
    const x = i % w,
      y = (i / w) | 0
    const dx = Math.min(2, x, w - 1 - x),
      dy = Math.min(2, y, h - 1 - y)
    const band = Math.min(48, 23 + center * 0.012)
    let sum = 1 / center,
      count = 1
    for (let row = 0; row <= dy; row++) {
      for (let col = row ? -dx : 1; col <= dx; col++) {
        const offset = row * w + col
        const a = mm[i - offset],
          b = mm[i + offset]
        if (!a || !b) continue
        const change = Math.max(Math.abs(a - center), Math.abs(b - center))
        const pair = 1 / a + 1 / b
        const residual = Math.abs(2 / pair - center)
        // For steep slopes, both ends must agree on the incline. A
        // close-up needs a tighter band to keep shallow details intact.
        if (residual > band * 0.7 || (change > band && residual > change * 0.22)) continue
        sum += pair
        count += 2
      }
    }
    out[i] = count / sum / 1000
    // Sparse measurements may have too few opposing pairs even when a
    // well-supported plane surrounds the ray. Keep the measured center
    // and existing edge rules as limits. Never fill an unobserved pixel.
    if (count < 7 && dx === 2 && dy === 2) {
      const d = planeRange(read, x + 0.5, y + 0.5, center / 1000)
      if (d && Math.abs(1000 * d - center) < Math.min(band * 0.7, 25)) out[i] = d
    }
  }
  return out
}

// A short 3D edge can still cross a step, e.g. the front of a frame on
// a distant wall. Allow a large depth change only if the slope continues
// beyond that edge. Extrapolate inverse depth along the same pixel line.
function continuous(depth, w, a, b) {
  const da = depth[a],
    db = depth[b]
  const change = Math.abs(da - db)
  if (change <= Math.min(0.052, 0.025 + 0.014 * Math.min(da, db))) return true
  const x = a % w,
    y = b % w
  const before = 2 * x - y,
    after = 2 * y - x
  const p = before >= 0 && before < w ? depth[2 * a - b] : undefined
  const q = after >= 0 && after < w ? depth[2 * b - a] : undefined
  const limit = change * 0.35
  const product = da * db
  // At an image corner a diagonal can end at both borders. The other
  // diagonal then supplies a midpoint check. The two axial edges still
  // have to pass their own slope tests below.
  if (p === undefined && q === undefined && x !== y && Math.abs(a - b) > 1) {
    const c = depth[a - x + y],
      d = depth[b - y + x]
    return c && d && Math.abs(product / (da + db) - (c * d) / (c + d)) < limit * 0.25
  }
  return (
    (p && Math.abs(p - product / (2 * db - da)) < limit) ||
    (q && Math.abs(q - product / (2 * da - db)) < limit)
  )
}

export function decodeSurface(data, linear) {
  if (typeof data !== 'string' || data.length > 200000 || data.length % 12 !== 0) return null
  let binary
  try {
    binary = atob(data)
  } catch {
    return null
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i)
  const v = new DataView(bytes.buffer)
  const grid = bytes.length >= 9 && v.getInt16(0, true) === 32767
  const w = grid ? v.getUint16(2, true) : 0,
    h = grid ? v.getUint16(4, true) : 0
  const enhanced = grid && bytes[8] === 3
  const precise = grid && (bytes[8] === 2 || enhanced)
  if (grid && !precise && bytes[8] !== 0) return null
  const count = precise ? w * h : bytes.length / 9 - Number(grid)
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > (enhanced ? 128 * 96 : 8000) ||
    (grid && (w < 4 || h < 4 || w * h !== count))
  )
    return null
  const position = new Float32Array(count * 3),
    color = new Float32Array(count * 3)
  const valid = new Uint8Array(count),
    points = [],
    indices = [],
    uv = new Float32Array(count * 2)
  let k,
    m,
    texture = null
  let depth, spacing
  if (precise) {
    const off = header + 5 * count
    if (bytes.length < off) return null
    const size = v.getUint32(89, true)
    if (size > maxTexture || Math.ceil((off + size) / 9) * 9 !== bytes.length) return null
    if (size) {
      const raw = bytes.subarray(off, off + size)
      if (!validTexture(raw, w, h)) return null
      texture = 'data:image/jpeg;base64,' + btoa(binary.slice(off, off + size))
    }
    const cal = Array.from({ length: 20 }, (_, i) => v.getFloat32(9 + 4 * i, true))
    k = cal.slice(0, 4)
    m = cal.slice(4)
    if (!cal.every(Number.isFinite) || k[0] <= 0 || k[1] <= 0 || m.some((n) => Math.abs(n) > 100))
      return null
    const mm = new Uint16Array(count)
    for (let i = 0; i < count; i++) {
      const d = v.getUint16(header + i * 2, true)
      if (d >= 200 && d <= 6000) mm[i] = d
    }
    depth = ranges(mm, w, h)
    spacing = new Float32Array(count)
  }
  for (let i = 0; i < count; i++) {
    const col = i % w,
      row = Math.floor(i / w)
    if (grid) {
      uv[i * 2] = (col + 0.5) / w
      uv[i * 2 + 1] = 1 - (row + 0.5) / h
    }
    if (precise) {
      const d = depth[i]
      if (!d) continue
      spacing[i] = Math.min(0.08, d / Math.max(k[0], k[1]))
      const x = ((col + 0.5 - k[2]) * d) / k[0],
        y = ((k[3] - row - 0.5) * d) / k[1]
      for (let j = 0; j < 3; j++) {
        const value = m[j] * x + m[j + 4] * y - m[j + 8] * d + m[j + 12]
        if (!Number.isFinite(value) || Math.abs(value) > 110) return null
        position[3 * i + j] = value
        color[3 * i + j] = linear[bytes[header + 2 * count + 3 * i + j]]
      }
    } else {
      const off = (i + Number(grid)) * 9
      if (v.getInt16(off, true) === 32767) continue
      for (let j = 0; j < 3; j++) {
        position[3 * i + j] = v.getInt16(off + 2 * j, true) / 100
        color[3 * i + j] = linear[bytes[off + 6 + j]]
      }
    }
    valid[i] = 1
    points.push(i)
  }
  if (!points.length) return null
  if (grid && !precise) spacing = filterLegacy(position, valid, w, h)
  function face(a, b, c) {
    if (!valid[a] || !valid[b] || !valid[c]) return
    if (
      precise &&
      (!continuous(depth, w, a, b) || !continuous(depth, w, b, c) || !continuous(depth, w, c, a))
    )
      return
    const u = dist2(position, a, b),
      v = dist2(position, b, c),
      t = dist2(position, a, c)
    const far = Math.max(u, v, t),
      near = Math.min(u, v, t)
    const limit = Math.min(0.18, 0.016 + Math.min(spacing[a], spacing[b], spacing[c]) * 4)
    if (near < 0.000001 || far > limit * limit || far > near * 25) return
    // Squared cross product from three side lengths. Drop collinear slivers.
    if (4 * u * t - (u + t - v) ** 2 < 0.025 * far * far) return
    indices.push(a, b, c)
  }
  for (let y = 0; y < h - 1; y++)
    for (let x = 0; x < w - 1; x++) {
      const a = y * w + x,
        b = a + 1,
        c = a + w,
        d = c + 1
      if (
        valid[a] &&
        valid[d] &&
        (!valid[b] || !valid[c] || dist2(position, a, d) < dist2(position, b, c))
      ) {
        face(a, c, d)
        face(a, d, b)
      } else {
        face(a, c, b)
        face(b, c, d)
      }
    }
  return {
    position,
    color,
    indices: indices.length ? indices : points,
    count: points.length,
    mesh: !!indices.length,
    texture,
    uv,
    precise,
    ...(enhanced ? { camera: { k,m } } : {}),
    width: w,
    height: h,
  }
}
