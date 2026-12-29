// Projective RGB-D fusion runs entirely in the paired Mac's vision worker.
// Index only original measurements. A rendered surface can never vote for
// another surface, enter the matching library or get written into a walk.
import jpeg from 'jpeg-js'
import { header, depthGrid, maxTexture } from '../phone/grid.js'
import { previewRefiner, unpackGrid } from './refine.mjs'
import { complete } from './completion.mjs'

function scale(frame, w, h) {
  const [a, b, c, d] = frame.k
  return { w, h, m: frame.m, k: [(a * w) / frame.w, (b * h) / frame.h, (c * w) / frame.w, (d * h) / frame.h] }
}

function nativeGrid(frame, native) {
  if (!native) return
  const { w, h, mm } = native
  if (
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    w < frame.w ||
    h < frame.h ||
    w * h > 65536 ||
    Math.abs(w / h - frame.w / frame.h) > 0.02 ||
    typeof mm !== 'string' ||
    mm.length !== 4 * Math.ceil((w * h * 2) / 3)
  )
    return
  const src = Buffer.from(mm, 'base64')
  if (src.length !== w * h * 2) return
  const ranges = new Uint16Array(w * h)
  for (let i = 0; i < ranges.length; i++) {
    const d = src.readUInt16LE(i * 2)
    if (d >= 200 && d <= 6000) ranges[i] = d
  }
  if (!ranges.some(Boolean)) return
  return { ...scale(frame, w, h), mm: ranges }
}

function samples(image, w, h) {
  const rgb = new Uint8Array(3 * w * h)
  for (let i = 0; i < w * h; i++) {
    const x = Math.floor((((i % w) + 0.5) * image.width) / w),
      y = Math.floor(((((i / w) | 0) + 0.5) * image.height) / h)
    const p = (x + y * image.width) * 4
    for (let j = 0; j < 3; j++) rgb[3 * i + j] = image.data[p + j]
  }
  return rgb
}

// Keep the native rays for reprojection. Make a bounded display grid per
// camera to avoid uploading millions of redundant vertices to the phone.
function frameFor(cloud, nativeDepth, image) {
  const base = unpackGrid(cloud)
  if (!base) return
  const data = Buffer.from(cloud, 'base64')
  const n = base.w * base.h,
    offset = header + 5 * n,
    len = data.readUInt32LE(89)
  if (len > maxTexture || offset + len > data.length) return
  base.rgb = Uint8Array.from(data.subarray(header + 2 * n, offset))
  const source = nativeGrid(base, nativeDepth)
  const texture = len ? data.subarray(offset, offset + len) : null
  if (!source) return { ...base, texture }
  const w = Math.min(source.w, 128),
    h = Math.min(source.h, 96)
  const frame = scale(base, w, h)
  const mm = new Uint16Array(w * h),
    rgb = new Uint8Array(w * h * 3)
  const live = image ? samples(image, w, h) : null
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const index = y * w + x
      const anchor = Math.floor(((y + 0.5) * base.h) / h) * base.w + Math.floor(((x + 0.5) * base.w) / w)
      const x0 = Math.floor((x * source.w) / w),
        x1 = Math.floor(((x + 1) * source.w) / w)
      const y0 = Math.floor((y * source.h) / h),
        y1 = Math.floor(((y + 1) * source.h) / h)
      let count = 0,
        total = 0,
        near = Infinity,
        far = 0
      for (let v = y0; v < y1; v++)
        for (let u = x0; u < x1; u++) {
          const d = source.mm[v * source.w + u]
          if (!d) continue
          near = Math.min(near, d)
          far = Math.max(far, d)
          total += d
          count++
        }
      if (!count) continue
      const center =
        source.mm[Math.floor(((y + 0.5) * source.h) / h) * source.w + Math.floor(((x + 0.5) * source.w) / w)]
      mm[index] = far - near > 25 + near * 0.018 ? center : Math.round(total / count)
      if (!mm[index]) continue
      for (let j = 0; j < 3; j++) rgb[3 * index + j] = live ? live[3 * index + j] : base.rgb[3 * anchor + j]
    }
  return { ...frame, mm, rgb, texture, source, base }
}

function overlap(a, b) {
  const dist = Math.hypot(a[12] - b[12], a[13] - b[13], a[14] - b[14])
  const cos = a[8] * b[8] + a[9] * b[9] + a[10] * b[10]
  return dist < 2.4 && cos > 0.35 ? dist + 1.7 * (1 - cos) : Infinity
}

// Z-buffer each shutter independently. A near object must not receive
// multiple votes just because it covers many pixels in the older view.
function project(old, frame) {
  const src = old.source || old,
    { m: a, k, mm } = src,
    { m, w, h } = frame
  const tx = (a[12] - m[12]) * 1000,
    ty = (a[13] - m[13]) * 1000,
    tz = (a[14] - m[14]) * 1000
  const z = new Uint16Array(w * h),
    id = new Uint32Array(w * h)
  for (let i = 0; i < mm.length; i++) {
    const d = mm[i]
    if (!d) continue
    const col = i % src.w,
      row = (i / src.w) | 0
    const u = ((col + 0.5 - k[2]) * d) / k[0],
      v = ((k[3] - row - 0.5) * d) / k[1]
    const x = tx + a[0] * u + a[4] * v - a[8] * d,
      y = ty + a[1] * u + a[5] * v - a[9] * d,
      r = tz + a[2] * u + a[6] * v - a[10] * d
    const depth = -(m[8] * x + m[9] * y + m[10] * r)
    if (depth < 200 || depth > 6000) continue
    const ix = Math.floor(frame.k[2] + ((m[0] * x + m[1] * y + m[2] * r) * frame.k[0]) / depth)
    const iy = Math.floor(frame.k[3] - ((m[4] * x + m[5] * y + m[6] * r) * frame.k[1]) / depth)
    if (!(ix >= 0 && ix < w && iy >= 0 && iy < h)) continue
    const j = ix + iy * w
    if (!z[j] || depth < z[j]) {
      z[j] = Math.round(depth)
      id[j] = old.source
        ? Math.floor(((row + 0.5) * old.h) / src.h) * old.w + Math.floor(((col + 0.5) * old.w) / src.w)
        : i
    }
  }
  return { z, id, rgb: old.rgb }
}

function integrate(frame, views, output, colors, hint) {
  const { mm, rgb, w, h } = frame
  let merged = 0,
    restored = 0,
    blended = 0
  for (let i = 0; i < mm.length; i++) {
    const raw = mm[i]
    let depth = raw,
      votes = 0
    // Where this shutter has no depth, choose the densest consistent
    // layer. Require two independent cameras for direct reconstruction.
    if (!raw) {
      for (const v of views) {
        const d = v.z[i]
        if (!d) continue
        let count = 0
        for (const q of views) if (q.z[i] && Math.abs(q.z[i] - d) < 17 + d * 0.012) count++
        if (count > votes || (count === votes && d < depth)) {
          votes = count
          depth = d
        }
      }
      if (!depth) continue
      hint[i] = depth
      if (votes < 2) continue
      const x = i % w,
        y = (i / w) | 0
      let close = 0,
        front = 0
      for (let b = -1; b <= 1; b++)
        for (let a = -1; a <= 1; a++) {
          if (x + a < 0 || x + a >= w || y + b < 0 || y + b >= h) continue
          const d = mm[i + b * w + a]
          if (d && Math.abs(depth - d) < 45 + depth * 0.032) close++
          if (d && d < depth - 100) front++
        }
      if (front >= 2 || (!close && votes < 3)) continue
    }
    let support = 0,
      sum = 0,
      total = 0,
      r = 0,
      g = 0,
      b = 0
    const limit = 17 + depth * 0.012
    for (const v of views) {
      const d = v.z[i],
        err = Math.abs(d - depth)
      if (!d || err >= limit) continue
      const weight = 1 - err / limit
      sum += d * weight
      support += weight
      const j = 3 * v.id[i],
        a = v.rgb[j],
        l = v.rgb[j + 1],
        c = v.rgb[j + 2]
      if (raw) {
        const contrast = Math.max(
          Math.abs(rgb[3 * i] - a),
          Math.abs(rgb[3 * i + 1] - l),
          Math.abs(rgb[3 * i + 2] - c),
        )
        if (contrast > 65) continue
      }
      total += weight
      r += weight * a
      g += weight * l
      b += weight * c
    }
    if (!support) continue
    if (!raw) {
      if (!total) continue
      output[i] = Math.round(sum / support)
      restored++
    } else {
      output[i] = Math.round((2 * output[i] + sum) / (2 + support))
      merged++
    }
    if (!total) continue
    const own = raw ? 2 : 0
    colors[3 * i] = Math.round((rgb[3 * i] * own + r) / (total + own))
    colors[3 * i + 1] = Math.round((rgb[3 * i + 1] * own + g) / (total + own))
    colors[3 * i + 2] = Math.round((rgb[3 * i + 2] * own + b) / (total + own))
    if (raw) blended++
  }
  return { merged, restored, blended }
}

// Keep fine detail in the current JPEG. Apply only the low-frequency
// difference to the agreed color, feathered across adjacent texels. Never
// interpolate camera pixels through the original mask.
function textureFor(frame, output, colors, image) {
  const { w, h, mm, rgb, texture, base } = frame
  if (!texture && !image) return null
  let original
  if (texture) {
    try {
      original = jpeg.decode(texture, { useTArray: true, maxResolutionInMP: 0.2, maxMemoryUsageInMB: 16 })
    } catch {
      return null
    }
  }
  const src = original || image
  const scale = Math.min(4, Math.floor(src.width / w), Math.floor(src.height / h))
  if (scale < 2) return null
  const width = w * scale,
    height = h * scale
  const data = Buffer.alloc(width * height * 4)
  const diff = new Int16Array(rgb.length)
  for (let i = 0; i < rgb.length; i++) diff[i] = colors[i] - rgb[i]
  for (let y = 0; y < height; y++) {
    const fy = (y + 0.5) / scale - 0.5,
      iy = Math.floor(y / scale)
    const offY = Math.floor(((y + 0.5) * src.height) / height) * src.width
    const qy = iy + (fy > iy ? 1 : -1)
    for (let x = 0; x < width; x++) {
      const fx = (x + 0.5) / scale - 0.5,
        ix = Math.floor(x / scale)
      const j = iy * w + ix,
        offset = (width * y + x) * 4
      data[offset + 3] = 255
      if (!output[j]) continue
      const measured =
        mm[j] &&
        (!base ||
          base.mm[
            Math.floor(((y + 0.5) * base.h) / height) * base.w + Math.floor(((x + 0.5) * base.w) / width)
          ])
      if (!measured) {
        for (let a = 0; a < 3; a++) data[offset + a] = colors[3 * j + a]
        continue
      }
      const from = 4 * (offY + Math.floor(((x + 0.5) * src.width) / width))
      const qx = ix + (fx > ix ? 1 : -1)
      const left = iy * w + qx,
        up = qy * w + ix
      const sx = qx >= 0 && qx < w && Math.abs(mm[left] - mm[j]) < 40 ? Math.abs(fx - ix) * 0.7 : 0
      const sy = qy >= 0 && qy < h && Math.abs(mm[up] - mm[j]) < 40 ? Math.abs(fy - iy) * 0.7 : 0
      for (let a = 0; a < 3; a++) {
        let shift = (1 - sx - sy) * diff[3 * j + a]
        if (sx) shift += sx * diff[left * 3 + a]
        if (sy) shift += sy * diff[up * 3 + a]
        data[offset + a] = Math.max(0, Math.min(255, Math.round(src.data[from + a] + shift)))
      }
    }
  }
  // Reuse the measured texture padding at untouched boundary cells.
  if (original && width === src.width && height === src.height) {
    for (let i = 0; i < output.length; i++)
      if (!output[i]) {
        const x = i % w,
          y = (i / w) | 0
        for (let t = 0; t < scale; t++) {
          const p = ((y * scale + t) * width + x * scale) * 4
          data.set(src.data.subarray(p, p + scale * 4), p)
        }
      }
  }
  const encoded = jpeg.encode({ data, width, height }, 86).data
  if (encoded.length <= maxTexture) return encoded
  const smaller = jpeg.encode({ data, width, height }, 65).data
  return smaller.length <= maxTexture ? smaller : null
}

export function roomFusion() {
  const history = new Map(),
    fine = previewRefiner()
  return {
    clear() {
      history.clear()
      fine.clear()
    },
    refine(cloud, index, image, nativeDepth) {
      history.delete(index)
      const frame = frameFor(cloud, nativeDepth, image)
      if (!frame) return
      const { mm, rgb, w, h, m, k } = frame
      const sources = [...history.values()]
        .map((old) => ({ old, cost: overlap(m, old.m) }))
        .filter((v) => Number.isFinite(v.cost))
        .sort((a, b) => a.cost - b.cost)
        .slice(0, 8)
      const views = sources.map((v) => project(v.old, frame))
      // Do not retain photos, JPEGs or predictions in the fusion index.
      history.set(index, { mm, rgb, w, h, k, m, source: frame.source })
      const original = fine.refine(cloud, index, image)
      const output = mm.slice(),
        colors = rgb.slice(),
        hint = new Uint16Array(mm.length)
      let smoothed = 0,
        small = 0
      if (original && !frame.source) {
        const bytes = Buffer.from(original.delta, 'base64')
        let pos = mm.length
        for (let i = 0; i < mm.length; i++) {
          const value = bytes.readInt8(i)
          if (!value) continue
          if (value === -128) {
            output[i] = bytes.readUInt16LE(pos)
            pos += 2
            let count = 0,
              r = 0,
              g = 0,
              b = 0
            for (let y = -1; y <= 1; y++)
              for (let x = -1; x <= 1; x++) {
                const p = i + y * w + x
                if (!mm[p]) continue
                count++
                r += rgb[p * 3]
                g += rgb[p * 3 + 1]
                b += rgb[p * 3 + 2]
              }
            colors[i * 3] = Math.round(r / count)
            colors[i * 3 + 1] = Math.round(g / count)
            colors[i * 3 + 2] = Math.round(b / count)
            small++
          } else {
            output[i] += value
            smoothed++
          }
        }
      }
      const { merged, restored, blended } = integrate(frame, views, output, colors, hint)
      const inferred = complete(frame, output, colors, hint, image ? samples(image, w, h) : null)
      if (!frame.source && !inferred && !merged && !restored) return original
      const texture = textureFor(frame, output, colors, image)
      let filled = 0
      for (let i = 0; i < mm.length; i++) if (output[i] && !mm[i]) filled++
      const bytes = Buffer.alloc(mm.length * 2)
      for (let i = 0; i < mm.length; i++) bytes.writeUInt16LE(output[i], i * 2)
      const surface = depthGrid({ w, h, k, m, mm: bytes.toString('base64') }, colors, texture, true)
      return { surface, filled, smoothed, merged, restored, blended, inferred, small, native: !!frame.source }
    },
  }
}
