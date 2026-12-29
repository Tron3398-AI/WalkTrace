// Estimate missing ranges from bracketing RGB-D rays. Inputs have exactly
// the scaling used by scripts/train-completion.py. No generated depth or
// RGB is ever used for a later prediction.
import weights from './completion-weights.json' with { type: 'json' }

function layer(input, matrix, result, relu = true) {
  for (let i = 0; i < matrix.length; i++) {
    const row = matrix[i]
    let z = row[input.length]
    for (let j = 0; j < input.length; j++) z += input[j] * row[j]
    result[i] = relu ? Math.max(0, z) : z
  }
}

const net = weights.map((m) => m.map((row) => Float32Array.from(row)))
const luminance = (rgb, j) => (77 * rgb[j * 3] + 150 * rgb[j * 3 + 1] + 29 * rgb[j * 3 + 2]) / 256

export function complete(frame, output, colors, projected, live) {
  const { w, h, mm, rgb, k } = frame
  const features = new Float32Array(13),
    hidden = new Float32Array(20)
  const last = new Float32Array(12),
    pred = new Float32Array(2)
  const dx = [1, 0, 1, 1],
    dy = [0, 1, 1, -1]
  let filled = 0
  for (let i = 0; i < mm.length; i++) {
    if (mm[i] || output[i]) continue
    const x = i % w,
      y = (i / w) | 0
    if (!x || !y || x === w - 1 || y === h - 1) continue
    let total = 0,
      d = 0,
      r = 0,
      g = 0,
      b = 0,
      count = 0,
      conflict = false,
      shortest = Infinity
    const hint = projected[i]
    const intensity = live ? luminance(live, i) : 0
    for (let j = 0; j < 4; j++) {
      const u = dx[j],
        v = dy[j],
        step = u + v * w
      const left = Math.min(7, u ? x : 7, v > 0 ? y : v < 0 ? h - 1 - y : 7)
      const right = Math.min(7, u ? w - 1 - x : 7, v > 0 ? h - 1 - y : v < 0 ? y : 7)
      let a = 1,
        beyond = 1
      while (a <= left && !mm[i - a * step]) a++
      while (beyond <= right && !mm[i + beyond * step]) beyond++
      if (a > left || beyond > right) continue
      const p = i - a * step,
        q = i + beyond * step,
        span = a + beyond
      const l = mm[p],
        z = mm[q],
        scale = 15 + 0.012 * Math.min(l, z)
      const meters = (((span - 1) * Math.min(l, z)) / 1000) * Math.hypot(u / k[0], v / k[1])
      if (meters > 0.18 || span > 11 || Math.abs(z - l) > scale * 4.2) continue
      const before = a < left ? mm[p - step] : 0,
        after = beyond < right ? mm[q + step] : 0
      if (!before && !after) continue
      const target = span / (beyond / l + a / z),
        slope = (z - l) / span
      if (hint && Math.abs(hint - target) > scale * 1.7) continue
      const c1 = luminance(rgb, p),
        c2 = luminance(rgb, q)
      features[0] = span / 12
      features[1] = (a - beyond) / span
      features[2] = (z - l) / scale
      features[3] = before ? (l - before - slope) / scale : 0
      features[4] = after ? (after - z - slope) / scale : 0
      features[5] = before ? 1 : 0
      features[6] = after ? 1 : 0
      features[7] = Math.abs(c1 - c2) / 65
      features[8] = live ? Math.abs(c1 - intensity) / 65 : 0
      features[9] = live ? Math.abs(c2 - intensity) / 65 : 0
      features[10] = live ? 1 : 0
      features[11] = hint ? (hint - target) / scale : 0
      features[12] = hint ? 1 : 0
      for (let t = 0; t < features.length; t++) features[t] = Math.min(6, Math.max(-6, features[t]))
      layer(features, net[0], hidden)
      layer(hidden, net[1], last)
      layer(last, net[2], pred, false)
      const confidence = 1 / (1 + Math.exp(-pred[0]))
      if (confidence < (hint ? 0.78 : 0.9)) continue
      const range = target + scale * Math.max(-0.35, Math.min(0.35, pred[1]))
      if (total && Math.abs(d / total - range) > scale) {
        conflict = true
        break
      }
      const weight = confidence / (span * (j > 1 ? 1.41 : 1))
      total += weight
      count++
      shortest = Math.min(shortest, span)
      d += range * weight
      const f = (weight * beyond) / span,
        t = (weight * a) / span
      r += rgb[p * 3] * f + rgb[q * 3] * t
      g += rgb[p * 3 + 1] * f + rgb[q * 3 + 1] * t
      b += rgb[p * 3 + 2] * f + rgb[q * 3 + 2] * t
    }
    // A single line does not support a surface. Leave a long narrow
    // silhouette unresolved unless a different camera saw that ray.
    if (conflict || !total || (!hint && (count < 2 || shortest > 7))) continue
    if (
      !hint &&
      ((mm[i - 1] && mm[i + 1] && !mm[i - w] && !mm[i + w] && !mm[i - 2 * w] && !mm[i + 2 * w]) ||
        (mm[i - w] && mm[i + w] && !mm[i - 1] && !mm[i + 1] && !mm[i - 2] && !mm[i + 2]))
    )
      continue
    const value = Math.round(d / total)
    if (value < 200 || value > 6000) continue
    output[i] = value
    colors[3 * i] = Math.round(r / total)
    colors[3 * i + 1] = Math.round(g / total)
    colors[3 * i + 2] = Math.round(b / total)
    filled++
  }
  return filled
}
