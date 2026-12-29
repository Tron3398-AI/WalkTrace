import jpeg from 'jpeg-js'
import { adjustTexture, balanceExposure } from './exposure.mjs'
import { planeRange } from './local-plane.mjs'
import { depthGrid, maxTexture } from '../phone/grid.js'

const valid = (n) => Number.isFinite(n) && Math.abs(n) < 100
// Apple camera space looks along -Z with Y up. The original camera image,
// depth grid and intrinsics are all in the same sensor orientation.
function calibratedDepth(frame) {
  const { w, h, k, m } = frame
  if (
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    w < 4 ||
    h < 4 ||
    w * h > 8000 ||
    k?.length !== 4 ||
    m?.length !== 16 ||
    !m.every(valid) ||
    !k.every(Number.isFinite) ||
    k[0] <= 0 ||
    k[1] <= 0 ||
    typeof frame.mm !== 'string'
  )
    throw Error('Depth dimensions')
  const mm = Buffer.from(frame.mm, 'base64')
  if (mm.length !== 2 * w * h) throw Error('Depth length')
  function read(i, j) {
    if (i < 0 || j < 0 || i >= w || j >= h) return 0
    const d = mm.readUInt16LE(2 * (j * w + i)) / 1000
    return d >= 0.2 && d <= 6 ? d : 0
  }
  function project(u, v, d) {
    const x = ((u - k[2]) * d) / k[0],
      y = ((k[3] - v) * d) / k[1]
    const axis = (j) => m[j] * x + m[j + 4] * y - m[j + 8] * d + m[j + 12]
    return { x: axis(0), y: axis(1), z: axis(2), u: u / w, v: v / h }
  }
  return { read, project }
}
export function depthReader(frame) {
  const { read, project } = calibratedDepth(frame)
  return (i, j) => {
    if (!Number.isInteger(i) || !Number.isInteger(j)) return null
    const d = read(i, j)
    return d ? project(i + 0.5, j + 0.5, d) : null
  }
}

// A camera keypoint lies between LiDAR samples. Keep its original ray,
// smoothing range only among returns on the same side of a depth edge.
// Dropouts can be interpolated for matching only, never for the saved mesh.
export function landmarkReader(frame) {
  const { read, project } = calibratedDepth(frame)
  return (u, v) => {
    if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return null
    const x = u * frame.w,
      y = v * frame.h
    const d = read(Math.floor(x), Math.floor(y))
    const smooth = planeRange(read, x, y)
    if (smooth && (!d || Math.abs(d - smooth) < 0.025)) return project(x, y, smooth)
    if (!d) return null
    // Keep the original edge-aware interpolation for nonplanar regions.
    const i = Math.floor(x - 0.5),
      j = Math.floor(y - 0.5)
    const dx = x - i - 0.5,
      dy = y - j - 0.5
    const limit = Math.max(0.05, 0.035 * d)
    let sum = 0,
      total = 0
    for (let b = 0; b < 2; b++)
      for (let a = 0; a < 2; a++) {
        const depth = read(i + a, j + b)
        if (!depth || Math.abs(d - depth) > limit) continue
        const weight = (a ? dx : 1 - dx) * (b ? dy : 1 - dy)
        total += weight
        sum += depth * weight
      }
    return project(x, y, sum / total)
  }
}
export function depthPoints(frame) {
  const point = depthReader(frame),
    result = []
  for (let v = 0; v < frame.h; v++)
    for (let u = 0; u < frame.w; u++) {
      const p = point(u, v)
      if (p) result.push(p)
    }
  return result
}
function ray(p, u, v) {
  const a = (u - 0.5) * p.fx,
    b = (0.5 - v) * p.fy
  const c = Math.cos(p.tilt),
    s = Math.sin(p.tilt)
  const f = c + b * s,
    len = Math.hypot(1, a, b)
  return [
    (Math.sin(p.yaw) * f + Math.cos(p.yaw) * a) / len,
    (b * c - s) / len,
    (-Math.cos(p.yaw) * f + Math.sin(p.yaw) * a) / len,
  ]
}
// Closest points on two viewing rays. Reject near-parallel rays, points
// behind either camera, and large reprojection disagreements.
export function triangulate(a, b, pairs) {
  const delta = [b.x - a.x, b.y - a.y, b.z - a.z]
  const dot = (x, y) => x.reduce((n, v, i) => n + v * y[i], 0)
  const points = []
  for (const [u, v, r, s] of pairs) {
    const x = ray(a, u, v),
      y = ray(b, r, s),
      c = dot(x, y)
    if (c > 0.992) continue
    const t = (dot(delta, x) - c * dot(delta, y)) / (1 - c * c),
      k = c * t - dot(delta, y)
    if (!(t > 0.35 && t < 7 && k > 0.35 && k < 7)) continue
    const err = delta.map((d, i) => d + y[i] * k - x[i] * t)
    if (Math.hypot(...err) > 0.045 * Math.min(t, k)) continue
    points.push({ x: a.x + t * x[0], y: a.y + t * x[1], z: a.z + t * x[2], u, v })
  }
  return points.length >= 5 ? points : []
}
// Box-filter the camera image in sensor space. A source pixel may only
// contribute to the depth cell containing its center. This avoids importing
// color from behind an occlusion or from an unmeasured part of the image.
function footprints(size, cells, scale) {
  const step = size / (cells * scale)
  return Array.from({ length: cells * scale }, (_, i) => {
    const cell = Math.floor(i / scale)
    const start = i * step,
      end = (i + 1) * step
    const taps = []
    for (let j = Math.floor(start); j < Math.min(size, Math.ceil(end)); j++) {
      if (Math.floor(((j + 0.5) * cells) / size) !== cell) continue
      taps.push({ j, weight: Math.min(end, j + 1) - Math.max(start, j) })
    }
    return taps
  })
}

function texturePixels(data, width, height, w, h, mask, scale, rgb) {
  const tw = w * scale,
    th = h * scale
  const pixels = Buffer.alloc(4 * tw * th)
  const cols = footprints(width, w, scale),
    rows = footprints(height, h, scale)
  const sums = rgb && new Uint32Array(3 * w * h)
  for (let y = 0; y < th; y++) {
    const row = Math.floor(y / scale) * w
    for (let x = 0; x < tw; x++) {
      const cell = row + Math.floor(x / scale)
      if (!mask[cell]) continue
      let r = 0,
        g = 0,
        b = 0,
        total = 0
      for (const vy of rows[y])
        for (const vx of cols[x]) {
          const from = 4 * (vy.j * width + vx.j)
          const weight = vy.weight * vx.weight
          r += data[from] * weight
          g += data[from + 1] * weight
          b += data[from + 2] * weight
          total += weight
        }
      if (!total) continue
      const dst = (y * tw + x) * 4
      pixels[dst] = Math.round(r / total)
      pixels[dst + 1] = Math.round(g / total)
      pixels[dst + 2] = Math.round(b / total)
      pixels[dst + 3] = 255
      if (sums) for (let k = 0; k < 3; k++) sums[3 * cell + k] += pixels[dst + k]
    }
  }
  if (sums) for (let i = 0; i < rgb.length; i++) rgb[i] = Math.round(sums[i] / (scale * scale))
  return { data: pixels, width: tw, height: th }
}

// Mipmaps and JPEG blocks straddle the mesh boundary. Black texels at
// pinholes can darken valid triangles and cost more bytes than the wall.
// Pad the texture only, with the mean of nearby measured colors. Never
// read the hidden camera pixels or use padding to support another cell.
function padTexture(image, mask, rgb, frame) {
  const { w, h } = frame
  const mm = Buffer.from(frame.mm, 'base64')
  const scale = image.width / w
  const pixels = image.data
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) continue
    const x = i % w,
      y = Math.floor(i / w)
    let near = Infinity,
      far = 0,
      count = 0,
      sides = 0,
      r = 0,
      g = 0,
      b = 0
    for (let v = -1; v <= 1; v++) {
      if (y + v < 0 || y + v >= h) continue
      for (let u = -1; u <= 1; u++) {
        const j = i + v * w + u
        if (x + u < 0 || x + u >= w || !mask[j]) continue
        const depth = mm.readUInt16LE(2 * j)
        near = Math.min(near, depth)
        far = Math.max(far, depth)
        if (u < 0) sides |= 1
        if (u > 0) sides |= 2
        if (v < 0) sides |= 4
        if (v > 0) sides |= 8
        count++
        r += rgb[3 * j]
        g += rgb[3 * j + 1]
        b += rgb[3 * j + 2]
      }
    }
    if (count < 3 || sides !== 15 || far - near > Math.max(90, near * 0.08)) continue
    r = Math.round(r / count)
    g = Math.round(g / count)
    b = Math.round(b / count)
    for (let v = 0; v < scale; v++) {
      let to = 4 * ((y * scale + v) * image.width + x * scale)
      for (let u = 0; u < scale; u++, to += 4) {
        pixels[to] = r
        pixels[to + 1] = g
        pixels[to + 2] = b
      }
    }
  }
}

// Retain a masked color texture only on observed geometry. Original camera
// frames, metadata, and image regions missing depth are never stored here.
function texturedGrid(frame, points, data, width, height, recent) {
  const { w, h } = frame
  const rgb = new Uint8Array(w * h * 3)
  const mask = new Uint8Array(w * h)
  const scale = Math.min(4, Math.floor(width / w), Math.floor(height / h))
  for (const p of points) {
    const i = Math.floor(p.u * w) + Math.floor(p.v * h) * w
    mask[i] = 1
    if (scale < 2) {
      const from = 4 * (Math.floor(p.v * height) * width + Math.floor(p.u * width))
      rgb.set(data.subarray(from, from + 3), 3 * i)
    }
  }
  if (scale < 2) return depthGrid(frame, rgb)
  const pixels = texturePixels(data, width, height, w, h, mask, scale, rgb)
  const lut = recent && balanceExposure(recent, frame, points, rgb)
  adjustTexture(pixels.data, lut)
  if (points.length < w * h) padTexture(pixels, mask, rgb, frame)
  let texture = jpeg.encode(pixels, 86).data
  // One bounded retry retains a texture on high-detail scenes without
  // expanding either the packet or the saved-map limit.
  if (texture.length > maxTexture) {
    const smaller = scale > 2 ? texturePixels(data, width, height, w, h, mask, scale - 1) : pixels
    if (smaller !== pixels) {
      adjustTexture(smaller.data, lut)
      if (points.length < w * h) padTexture(smaller, mask, rgb, frame)
    }
    texture = jpeg.encode(smaller, 68).data
  }
  return depthGrid(frame, rgb, texture.length <= maxTexture ? texture : null)
}

export function decodeImage(photo) {
  if (typeof photo !== 'string' || photo.length > 1300000 || !photo.startsWith('/9j/'))
    throw Error('Invalid frame')
  return jpeg.decode(Buffer.from(photo, 'base64'), {
    useTArray: true,
    maxResolutionInMP: 2,
    maxMemoryUsageInMB: 64,
  })
}
export function reconstruct(photo, ...args) {
  return reconstructPixels(decodeImage(photo), ...args)
}
export function reconstructPixels(
  image,
  frame,
  pose,
  history,
  descriptor,
  match,
  gridVersion = 0,
  recent,
) {
  if (!pose || ![pose.x, pose.y, pose.z, pose.tilt, pose.yaw].every(valid)) return ''
  const { data, width, height } = image
  const fx = 1.22,
    fy = (fx * height) / width
  const cur = { ...pose, fx, fy }
  const points = frame ? depthPoints(frame) : []
  // A temporary LiDAR dropout must leave the native slot available for
  // a measured grid. Camera-only surveys still use triangulation below.
  if (gridVersion === 2)
    return points.length ? texturedGrid(frame, points, data, width, height, recent) : ''
  if (!frame && descriptor) {
    for (const other of history.slice(-6)) {
      const d = Math.hypot(cur.x - other.x, cur.z - other.z)
      if (d < 0.42 || d > 3.5 || Math.cos(cur.yaw - other.yaw) < 0.45) continue
      points.push(...triangulate(cur, other, match(descriptor, other.descriptor)))
    }
    history.push({ ...cur, descriptor })
    if (history.length > 6) history.shift()
  }
  const grid = frame && frame.w * frame.h < 8000
  const out = Buffer.alloc((grid ? frame.w * frame.h + 1 : Math.min(8000, points.length)) * 9),
    taken = new Set()
  let off = 0,
    count = 0
  if (grid) {
    for (let i = 0; i < out.length; i += 9) out.writeInt16LE(32767, i)
    out.writeUInt16LE(frame.w, 2)
    out.writeUInt16LE(frame.h, 4)
  }
  for (const p of points) {
    const xyz = [p.x, p.y, p.z]
    if (!xyz.every(valid)) continue
    if (grid) off = 9 * (1 + Math.floor(p.v * frame.h) * frame.w + Math.floor(p.u * frame.w))
    else {
      const cell = xyz.map((v) => Math.round(v * 25)).join('/')
      if (taken.has(cell)) continue
      taken.add(cell)
    }
    count++
    const j =
      4 *
      (Math.min(height - 1, Math.floor(p.v * height)) * width +
        Math.min(width - 1, Math.floor(p.u * width)))
    xyz.forEach((v, i) => out.writeInt16LE(Math.round(v * 100), off + 2 * i))
    out.set(data.subarray(j, j + 3), off + 6)
    off += 9
    if (off === out.length) break
  }
  if (!count) return ''
  if (grid) {
    out.writeUInt16LE(count, 6)
    return out.toString('base64')
  }
  return out.subarray(0, off).toString('base64')
}

// Camera gravity fixes roll and pitch. Fit a horizontal rigid transform
// from corresponding depth landmarks, rejecting matches on moving objects.
export function alignLandmarks(pairs, origin, strict = false) {
  return alignment(pairs, origin, strict)?.adjusted ?? null
}
function alignment(pairs, origin, strict) {
  const n = pairs.length
  if (n < 9) return null
  let best = []
  const angle = (a, b) => Math.atan2(b.z - a.z, b.x - a.x)
  const apply = (p, c, s) => ({ x: c * p.x - s * p.z, z: s * p.x + c * p.z })
  const hypotheses = Math.min(120, n * 4)
  for (let i = 0; i < hypotheses; i++) {
    const [a, b] = pairs[i % n],
      [u, v] = pairs[(i * 13 + 1 + Math.floor(i / n)) % n]
    const d = Math.hypot(a.x - u.x, a.z - u.z)
    if (d < 0.4 || Math.abs(d - Math.hypot(b.x - v.x, b.z - v.z)) > 0.16) continue
    const t = angle(b, v) - angle(a, u),
      c = Math.cos(t),
      s = Math.sin(t)
    const anchor = apply(a, c, s)
    const group = pairs.filter(([p, q]) => {
      const r = apply(p, c, s)
      return (
        Math.abs(q.y - p.y - b.y + a.y) < 0.18 &&
        Math.hypot(r.x - anchor.x + b.x - q.x, r.z - anchor.z + b.z - q.z) < 0.15
      )
    })
    if (group.length > best.length) best = group
  }
  if (best.length < 9 || best.length < n * 0.4) return null
  if (strict) {
    // Without a valid planar image fit, require broad, independent depth
    // support in both pictures. A close-up repeated logo is not a room.
    if (best.length < 16 || best.length < n * 0.62) return null
    for (const side of [0, 1]) {
      const points = best.map((pair) => pair[side])
      const span = (k) => Math.max(...points.map((p) => p[k])) - Math.min(...points.map((p) => p[k]))
      const sectors = new Set(points.map((p) => Math.floor(p.u * 4) + 4 * Math.floor(p.v * 4)))
      if (
        sectors.size < 4 ||
        span('u') < 0.22 ||
        span('v') < 0.16 ||
        Math.hypot(span('x'), span('z')) < 0.65
      )
        return null
    }
  }
  // A tighter fit is useful only if the same camera position remains
  // plausible under the original weighting. Large shifts indicate that a
  // small subset of points is deciding the pose. Ask for another view.
  const original = refine(best, origin, strict, apply, false)
  if (!original) return null
  const adjusted = refine(best, origin, strict, apply, true)
  if (
    !adjusted ||
    (Number.isFinite(origin.y) && Math.abs(original.y - adjusted.y) > 0.04) ||
    Math.hypot(original.x - adjusted.x, original.z - adjusted.z) > 0.04 ||
    Math.cos(original.rotation - adjusted.rotation) < Math.cos(0.02)
  )
    return null
  return { adjusted, original, inliers: best }
}
function refine(best, origin, strict, apply, robust) {
  // Refine the winning consensus without allowing a few nearly plausible
  // matches at foreground edges to pull the camera toward them. Use full
  // 3D residuals for weights but preserve gravity and the original support.
  let weights = best.map(() => 1),
    fit,
    residual
  for (let pass = 0; pass < 3; pass++) {
    const total = weights.reduce((sum, v) => sum + v, 0)
    const mean = (i, k) => best.reduce((sum, p, j) => sum + p[i][k] * weights[j], 0) / total
    const ax = mean(0, 'x'),
      az = mean(0, 'z'),
      bx = mean(1, 'x'),
      bz = mean(1, 'z'),
      h = mean(1, 'y') - mean(0, 'y')
    let cross = 0,
      dot = 0
    for (let j = 0; j < best.length; j++) {
      const [p, q] = best[j]
      dot += weights[j] * ((p.x - ax) * (q.x - bx) + (p.z - az) * (q.z - bz))
      cross += weights[j] * ((p.x - ax) * (q.z - bz) - (p.z - az) * (q.x - bx))
    }
    if (Math.hypot(cross, dot) / total < 0.04) return null
    const t = Math.atan2(cross, dot),
      c = Math.cos(t),
      s = Math.sin(t),
      delta = apply({ x: origin.x - ax, z: origin.z - az }, c, s)
    fit = { x: bx + delta.x, z: bz + delta.z, rotation: t, support: best.length }
    // The two AR sessions can start at different camera heights. Gravity
    // fixes the vertical axis, so the fit already gives its translation.
    if (Number.isFinite(origin.y)) fit.y = origin.y + h
    residual = 0
    for (let j = 0; j < best.length; j++) {
      const [p, q] = best[j]
      const v = apply({ x: p.x - ax, z: p.z - az }, c, s)
      const err = (v.x + bx - q.x) ** 2 + (v.z + bz - q.z) ** 2 + (p.y + h - q.y) ** 2
      residual += err
      // Geman–McClure weights reduce the leverage of a coherent group
      // of edge returns that just passed the initial 15 cm tolerance.
      // Every residual still counts in full for the strict fit check.
      const attenuation = 1 / (1 + err / 0.04 ** 2)
      weights[j] = robust ? attenuation * attenuation : attenuation
    }
  }
  if (strict && residual / best.length > 0.07 ** 2) return null
  return fit
}
// Keep local point readers and the supporting correspondences available on
// the worker. Only the numeric estimate can leave the matching process.
export function depthEvidence(frame, reference, pairs, strict = false) {
  // Project only matched pixels. A lookup rarely needs more than a few
  // dozen of the thousands of depth samples used when building the mesh.
  const from = landmarkReader(frame),
    to = landmarkReader(reference)
  const valid = pairs.map(([u, v, x, y]) => [from(u, v), to(x, y)]).filter(([a, b]) => a && b)
  if (valid.length < 9) return null
  const origin = { x: frame.m[12], y: frame.m[13], z: frame.m[14] }
  const fit = alignment(valid, origin, strict)
  return fit ? { ...fit, origin, from, to } : { conflict: true }
}
