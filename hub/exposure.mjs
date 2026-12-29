// Compare brightness only at surfaces seen by both shutters. The incoming
// point is in world space. Invert the earlier camera pose (an orthonormal
// transform) to project it into that sensor's original depth coordinates.
function project(p, previous) {
  const { m, w, h, k, mm } = previous
  const x = p.x - m[12],
    y = p.y - m[13],
    z = p.z - m[14]
  const d = -(x * m[8] + y * m[9] + z * m[10])
  if (!(d > 0)) return -1
  const i = Math.floor(k[2] + (k[0] * (x * m[0] + y * m[1] + z * m[2])) / d)
  const j = Math.floor(k[3] - (k[1] * (x * m[4] + y * m[5] + z * m[6])) / d)
  if (!(i >= 0 && i < w && j >= 0 && j < h)) return -1
  const index = i + j * w
  const measured = mm.readUInt16LE(2 * index) / 1000
  if (measured < 0.2 || measured > 6 || Math.abs(measured - d) > 0.04 + 0.01 * d) return -1
  return 3 * index
}

function brightness(rgb, i) {
  return (77 * rgb[i] + 150 * rgb[i + 1] + 29 * rgb[i + 2]) / 256
}

// A narrow overlap or a moving foreground object must not recolor the
// whole room. Require variation, spatial coverage and a consistent change.
function compare(frame, points, rgb, previous) {
  const { w, h, m } = frame
  const old = previous.m
  if (
    Math.hypot(m[12] - old[12], m[13] - old[13], m[14] - old[14]) > 1.6 ||
    m[8] * old[8] + m[9] * old[9] + m[10] * old[10] < 0.65
  )
    return null
  const zones = new Set()
  const ratios = []
  let sameColor = 0
  let sx = 0,
    sy = 0,
    xx = 0,
    yy = 0,
    xy = 0
  for (let t = 0; t < points.length; t += 3) {
    const p = points[t]
    const j = project(p, previous)
    if (j < 0) continue
    const i = 3 * (Math.floor(p.u * w) + Math.floor(p.v * h) * w)
    const x = brightness(rgb, i),
      y = brightness(previous.rgb, j)
    if (x < 32 || x > 210 || y < 32 || y > 210) continue
    const ratio = y / x
    // Reject a change of material or strong colored lighting even if
    // the brightness pattern happens to line up.
    if (
      Math.abs(rgb[i] * ratio - previous.rgb[j]) < 18 &&
      Math.abs(rgb[i + 2] * ratio - previous.rgb[j + 2]) < 18
    )
      sameColor++
    ratios.push(ratio)
    sx += x
    sy += y
    xx += x * x
    yy += y * y
    xy += x * y
    zones.add(Math.floor(p.u * 4) + 4 * Math.floor(p.v * 4))
  }
  const n = ratios.length
  if (n < 160 || zones.size < 6 || sameColor < 0.8 * n) return null
  const vx = xx / n - (sx / n) ** 2,
    vy = yy / n - (sy / n) ** 2
  if (Math.min(vx, vy) < 14 ** 2 || xy / n - (sx / n) * (sy / n) < 0.75 * Math.sqrt(vx * vy)) return null
  ratios.sort((a, b) => a - b)
  const gain = ratios[Math.floor(n / 2)]
  if (gain < 0.84 || gain > 1.18) return null
  let agree = 0
  for (const ratio of ratios) if (Math.abs(ratio - gain) < 0.065) agree++
  return agree >= n * 0.65 ? { gain, agree } : null
}

// Keep highlights and black mask pixels fixed. Apply the same correction
// to all channels, to the coarse colors and to both JPEG sizes.
export function adjustTexture(data, lut) {
  if (!lut) return
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]]
    data[i + 1] = lut[data[i + 1]]
    data[i + 2] = lut[data[i + 2]]
  }
}

export function balanceExposure(history, frame, points, rgb) {
  let best
  for (const previous of history) {
    const hit = compare(frame, points, rgb, previous)
    if (hit && (!best || hit.agree > best.agree)) best = hit
  }
  let lut
  if (best && Math.abs(best.gain - 1) > 0.018) {
    const change = Math.max(-0.12, Math.min(0.12, best.gain - 1))
    lut = Uint8Array.from({ length: 256 }, (_, k) =>
      Math.round(k * (1 + change * Math.min(1, (255 - k) / 55))),
    )
    for (let i = 0; i < rgb.length; i++) rgb[i] = lut[rgb[i]]
  }
  // Hold only the small masked colors and registered depths for the last
  // three accepted tiles. Neither the JPEG nor the camera frame is needed.
  const { w, h, k, m, mm } = frame
  history.push({ w, h, k, m, mm: Buffer.from(mm, 'base64'), rgb })
  if (history.length > 3) history.shift()
  return lut
}
