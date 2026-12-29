import base64 from 'base64-js'

// Angular displacement between camera forward vectors. Include vertical
// sweeps and avoid counting yaw wraps or near-vertical turns as motion blur.
export function sweepSpeed(a, b, milliseconds) {
  if (!(milliseconds > 0)) return 0
  const dot =
    Math.sin(a.tilt) * Math.sin(b.tilt) + Math.cos(a.tilt) * Math.cos(b.tilt) * Math.cos(a.yaw - b.yaw)
  return (Math.acos(Math.max(-1, Math.min(1, dot))) * 180000) / (Math.PI * milliseconds)
}

// Keep this local to the current capture, out of saved maps and messages.
export function depthCoverage(frame) {
  if (!frame?.mm) return null
  const { w, h, mm } = frame
  if (
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    w < 4 ||
    h < 4 ||
    w * h > 8000 ||
    mm.length > 22000
  )
    return null
  const data = base64.toByteArray(mm)
  if (data.length !== w * h * 2) return null
  const regions = Array(12).fill(0)
  let count = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const offset = (y * w + x) * 2,
        d = data[offset] + 256 * data[offset + 1]
      if (d < 200 || d > 6000) continue
      count++
      regions[Math.floor((3 * y) / h) * 4 + Math.floor((4 * x) / w)]++
    }
  return { w, h, count, regions, fraction: count / (w * h) }
}

// Recheck one weak tile while the user holds the same view. Keep the
// original if the next frame would lose an already well-measured region.
export function improvesDepth(old, next) {
  if (!old || !next || old.w !== next.w || old.h !== next.h || next.fraction - old.fraction < 0.12)
    return false
  return old.regions.every((n, i) => next.regions[i] >= 0.65 * n || n < (old.w * old.h) / 60)
}
export function sameView(a, b) {
  return (
    Math.hypot(a.x - b.x, a.z - b.z, a.y - b.y) < 0.18 &&
    Math.cos(a.yaw - b.yaw) > 0.99 &&
    Math.abs(a.tilt - b.tilt) < 0.12
  )
}
