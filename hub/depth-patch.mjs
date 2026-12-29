// Fit a plane to the measured ring, leaving the center out even if valid.
// The same code supplies the training inputs and the live Mac worker.
// Distances are millimeters. The inverse range of a plane is affine.
export function depthPatch(mm, w, i, f, lines) {
  let sx = 0,
    sy = 0,
    sz = 0,
    xx = 0,
    yy = 0,
    xy = 0,
    xz = 0,
    yz = 0
  let n = 0,
    near = 0,
    low = Infinity,
    high = 0,
    sides = 0,
    pairs = 0,
    pairSum = 0
  for (let y = -2; y <= 2; y++) {
    for (let x = -2; x <= 2; x++) {
      const offset = y * w + x
      if (!offset) continue
      const d = mm[i + offset]
      if (!d) continue
      const z = 1 / d
      n++
      sx += x
      sy += y
      sz += z
      xx += x * x
      yy += y * y
      xy += x * y
      xz += x * z
      yz += y * z
      low = Math.min(low, d)
      high = Math.max(high, d)
      if (Math.abs(y) < 2 && Math.abs(x) < 2) {
        near++
        sides |= (x < 0 ? 1 : x > 0 ? 2 : 0) | (y < 0 ? 4 : y > 0 ? 8 : 0)
        const other = mm[i - offset]
        if (offset > 0 && other) {
          pairs++
          pairSum += 2 / (z + 1 / other)
        }
      }
    }
  }
  if (n < 13 || sides !== 15 || near < 5 || high - low > Math.max(160, low * 0.18)) return 0
  xx -= (sx * sx) / n
  yy -= (sy * sy) / n
  xy -= (sx * sy) / n
  xz -= (sx * sz) / n
  yz -= (sy * sz) / n
  const det = xx * yy - xy * xy
  if (det < 0.4 * n * n) return 0
  const dx = (xz * yy - yz * xy) / det
  const dy = (yz * xx - xz * xy) / det
  const z = (sz - dx * sx - dy * sy) / n
  const plane = 1 / z
  if (!(plane >= 200 && plane <= 6000)) return 0
  let max = 0,
    sq = 0,
    inner = 0
  lines.fill(0)
  for (let y = -2; y <= 2; y++) {
    for (let x = -2; x <= 2; x++) {
      const off = y * w + x
      const d = mm[i + off]
      if (!off || !d) continue
      const residual = 1 / (z + dx * x + dy * y) - d
      const error = Math.abs(residual)
      lines[x + 2] += residual
      lines[y + 7] += residual
      lines[x + 12]++
      lines[y + 17]++
      if (error > 55) return 0
      max = Math.max(max, error)
      sq += error * error
      if (Math.abs(x) < 2 && Math.abs(y) < 2) inner += error
    }
  }
  const center = mm[i]
  f[0] = Math.sqrt(sq / n) / 12
  f[1] = max / 25
  f[2] = inner / (near * 10)
  f[3] = Math.abs(pairSum / pairs - plane) / 12
  f[4] = (Math.sqrt(dx * dx + dy * dy) * plane * plane) / 30
  f[5] = (high - low) / 120
  f[6] = (24 - n) / 10
  f[7] = (8 - near) / 3
  f[8] = center ? Math.abs(center - plane) / 20 : 0
  f[9] = center ? 0 : 1
  // A shallow step can resemble a slope. Test for a coherent ridge
  // left in the residuals, even when its total squared error is small.
  let ridge = 0,
    jump = 0
  for (let j = 0; j < 10; j++) {
    if (lines[j + 10] < 3) continue
    lines[j] /= lines[j + 10]
    ridge = Math.max(ridge, Math.abs(lines[j]))
    if (j % 5 && lines[j + 9] >= 3) jump = Math.max(jump, Math.abs(lines[j] - lines[j - 1]))
  }
  f[10] = ridge / 12
  f[11] = jump / 20
  return plane
}
