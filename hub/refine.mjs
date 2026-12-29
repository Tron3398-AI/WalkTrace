// Live presentation only. This worker consumes masked grids and emits a
// small sidecar, never a replacement tile or a landmark/depth reference.
import { header } from '../phone/grid.js'
import { depthPatch } from './depth-patch.mjs'
import weights from './depth-weights.json' with { type: 'json' }

function layer(input, matrix, out, final = false) {
  for (let i = 0; i < matrix.length; i++) {
    const row = matrix[i]
    let v = row[input.length]
    for (let j = 0; j < input.length; j++) v += row[j] * input[j]
    out[i] = final ? 1 / (1 + Math.exp(-v)) : Math.max(0, v)
  }
}
const network = weights.map((m) => m.map((row) => Float32Array.from(row)))

export function unpackGrid(cloud) {
  const b = Buffer.from(cloud, 'base64')
  if (b.length < header || b.readInt16LE(0) !== 32767 || b[8] !== 2) return
  const w = b.readUInt16LE(2),
    h = b.readUInt16LE(4),
    n = w * h
  if (w < 5 || h < 5 || n > 8000 || b.length < header + 5 * n) return
  const k = Array.from({ length: 4 }, (_, i) => b.readFloatLE(9 + 4 * i))
  const m = Array.from({ length: 16 }, (_, i) => b.readFloatLE(25 + 4 * i))
  if (!(k[0] > 0 && k[1] > 0) || ![...k, ...m].every(Number.isFinite)) return
  const mm = new Uint16Array(n)
  for (let i = 0; i < n; i++) {
    const d = b.readUInt16LE(header + 2 * i)
    if (d >= 200 && d <= 6000) mm[i] = d
  }
  return { w, h, k, m, mm }
}

// Only consider tiny *enclosed* components. Checking the whole component
// keeps long thin gaps (e.g. a missed rail) and doorway edges open even
// where a plane fits on both sides. No prediction seeds another one.
function pinholes({ w, h, mm }) {
  const state = new Uint8Array(mm.length),
    todo = new Uint16Array(mm.length)
  for (let i = 0; i < mm.length; i++) {
    if (mm[i] || state[i]) continue
    state[i] = 1
    todo[0] = i
    let size = 1,
      inside = true
    let left = w,
      right = 0,
      top = h,
      bottom = 0
    for (let j = 0; j < size; j++) {
      const p = todo[j],
        x = p % w,
        y = (p / w) | 0
      left = Math.min(left, x)
      right = Math.max(right, x)
      top = Math.min(top, y)
      bottom = Math.max(bottom, y)
      if (x < 2 || x >= w - 2 || y < 2 || y >= h - 2) inside = false
      for (const q of [p - 1, p + 1, p - w, p + w]) {
        if (q < 0 || q >= mm.length || mm[q] || state[q]) continue
        if ((x === 0 && q === p - 1) || (x === w - 1 && q === p + 1)) continue
        state[q] = 1
        todo[size++] = q
      }
    }
    if (!inside || size > 5 || right - left > 2 || bottom - top > 2) continue
    for (let j = 0; j < size; j++) {
      const p = todo[j]
      // An uninterrupted diagonal crack is also too long to infer.
      if (
        [w - 1, w + 1].some((s) => {
          let length = 1
          for (const step of [s, -s]) {
            for (let q = p + step; length < 4 && mm[q] === 0; q += step) length++
          }
          return length >= 4
        })
      )
        continue
      state[p] = 2
    }
  }
  return state
}

// Forward-project earlier *measurements* into the new sensor plane.
// A z buffer gives at most one vote per shutter, nearest surface first.
function reproject(old, frame) {
  const { w, h, k, m } = frame,
    a = old.m
  const tx = (a[12] - m[12]) * 1000,
    ty = (a[13] - m[13]) * 1000,
    tz = (a[14] - m[14]) * 1000
  if (tx * tx + ty * ty + tz * tz > 850 ** 2 || a[8] * m[8] + a[9] * m[9] + a[10] * m[10] < 0.7) return
  const z = new Uint16Array(w * h)
  for (let j = 0; j < old.mm.length; j++) {
    const depth = old.mm[j]
    if (!depth) continue
    const u = (((j % old.w) + 0.5 - old.k[2]) * depth) / old.k[0]
    const v = ((old.k[3] - ((j / old.w) | 0) - 0.5) * depth) / old.k[1]
    const x = tx + a[0] * u + a[4] * v - a[8] * depth
    const y = ty + a[1] * u + a[5] * v - a[9] * depth
    const r = tz + a[2] * u + a[6] * v - a[10] * depth
    const d = -(m[8] * x + m[9] * y + m[10] * r)
    if (d < 200 || d > 6000) continue
    const col = Math.floor(k[2] + ((m[0] * x + m[1] * y + m[2] * r) * k[0]) / d)
    const row = Math.floor(k[3] - ((m[4] * x + m[5] * y + m[6] * r) * k[1]) / d)
    if (!(col >= 0 && col < w && row >= 0 && row < h)) continue
    const i = row * w + col
    if (!z[i] || z[i] > d) z[i] = Math.round(d)
  }
  return z
}

// Match the original masked JPEG's padding rule. Avoid patching a black
// texture cell or importing any camera pixels that lacked valid depth.
function padded(mm, w, i) {
  let low = Infinity,
    high = 0
  for (let y = -1; y <= 1; y++) {
    for (let x = -1; x <= 1; x++) {
      const d = mm[i + y * w + x]
      if (!d) continue
      low = Math.min(low, d)
      high = Math.max(high, d)
    }
  }
  return high - low <= Math.max(90, low * 0.08)
}

// Use the live image only to veto a prediction on a contrasting detail.
// Neither that pixel nor its color is included in the returned preview.
function contrast(image, mm, w, h, x, y) {
  if (!image) return false
  const { data, width, height } = image
  const at = (u, v) =>
    4 * (Math.floor(((v + 0.5) * height) / h) * width + Math.floor(((u + 0.5) * width) / w))
  const p = at(x, y)
  let similar = 0
  for (let j = y - 1; j <= y + 1; j++) {
    for (let i = x - 1; i <= x + 1; i++) {
      if (!mm[j * w + i]) continue
      const q = at(i, j)
      const diff =
        Math.abs(data[p] - data[q]) +
        Math.abs(data[p + 1] - data[q + 1]) +
        Math.abs(data[p + 2] - data[q + 2])
      if (diff < 135) similar++
    }
  }
  return similar < 2
}

export function previewRefiner() {
  let history = []
  return {
    clear() {
      history = []
    },
    refine(cloud, index, image) {
      const frame = unpackGrid(cloud)
      if (!frame) return
      const { w, h, mm } = frame
      const prior = history.filter((old) => old.index !== index)
      const views = prior.map((old) => reproject(old, frame)).filter(Boolean)
      history = [{ ...frame, index }, ...prior.slice(0, 2)]
      const candidates = pinholes(frame)
      const f = new Float32Array(12),
        a = new Float32Array(12),
        lines = new Float32Array(20)
      const b = new Float32Array(8),
        result = new Float32Array(2)
      const patch = Buffer.alloc(3 * mm.length)
      let filled = 0,
        smoothed = 0,
        blended = 0
      for (let y = 2; y < h - 2; y++) {
        for (let x = 2; x < w - 2; x++) {
          const i = y * w + x,
            center = mm[i]
          if (!center && candidates[i] !== 2) continue
          const plane = depthPatch(mm, w, i, f, lines)
          if (!plane || f[8] > 1.35 || f[1] > 1.45) continue
          layer(f, network[0], a)
          layer(a, network[1], b)
          layer(b, network[2], result, true)
          let target = center ? center + result[1] * (plane - center) : plane
          let votes = 0,
            sum = 0,
            conflict = false
          for (const z of views) {
            if (!z[i]) continue
            const error = Math.abs(z[i] - target)
            if (error > 35) conflict = true
            if (error > 16) continue
            votes++
            sum += z[i]
          }
          if (votes && !conflict) {
            // Give this shutter more weight than a reprojected sample,
            // especially on oblique patches and around fine detail.
            const weight = Math.max(0, 1 - f[4]) * (center ? result[1] : 1)
            target = (target * 3 + sum * weight) / (3 + votes * weight)
          }
          if (center) {
            const delta = Math.round(target) - center
            if (!delta || Math.abs(delta) > 20) continue
            patch.writeInt8(delta, i)
            smoothed++
          } else {
            if (
              conflict ||
              result[0] < (votes ? 0.72 : 0.82) ||
              f[1] > 1.12 ||
              f[11] > 1 ||
              !padded(mm, w, i) ||
              contrast(image, mm, w, h, x, y)
            )
              continue
            patch[i] = 128
            patch.writeUInt16LE(Math.round(target), mm.length + 2 * filled++)
          }
          if (votes && !conflict && f[4] < 1) blended++
        }
      }
      if (!filled && !smoothed) return
      return {
        delta: patch.subarray(0, mm.length + 2 * filled).toString('base64'),
        filled,
        smoothed,
        blended,
      }
    },
  }
}
