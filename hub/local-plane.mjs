// For a planar patch in a pinhole camera, inverse depth is affine in
// sensor coordinates. Fit in a small window so a landmark between rays
// can use the surrounding measurements, including on a sloping wall.
// Returns zero on an edge, an open hole or insufficient support.
export function planeRange(read, x, y, measured = 0) {
  // Mesh vertices already have a measured range. Keep the entire patch
  // on that layer, even across a shallow step in an otherwise flat wall.
  const limit = Math.min(0.052, 0.025 + 0.014 * measured)
  const i = Math.floor(x),
    j = Math.floor(y)
  let count = 0,
    near = 0,
    left = false,
    right = false,
    above = false,
    below = false
  let diagonal = 0
  let min = Infinity,
    max = 0
  let sx = 0,
    sy = 0,
    sum = 0,
    xx = 0,
    yy = 0,
    xy = 0,
    xz = 0,
    yz = 0
  for (let b = -2; b <= 2; b++) {
    for (let a = -2; a <= 2; a++) {
      const d = read(i + a, j + b)
      if (!d) continue
      if (measured && Math.abs(d - measured) > limit) return 0
      min = Math.min(min, d)
      max = Math.max(max, d)
      if (max - min > Math.max(0.09, 0.11 * min)) return 0
      if (Math.abs(a) <= 1 && Math.abs(b) <= 1) {
        near++
        if (a < 0) left = true
        if (a > 0) right = true
        if (b < 0) above = true
        if (b > 0) below = true
      }
      // A triangular patch on one side of a diagonal edge can still
      // reach all four axial directions. Check both diagonals as well.
      if (a < b) diagonal |= 1
      if (a > b) diagonal |= 2
      if (a < -b) diagonal |= 4
      if (a > -b) diagonal |= 8
      const z = 1 / d
      count++
      sx += a
      sy += b
      sum += z
      xx += a * a
      yy += b * b
      xy += a * b
      xz += a * z
      yz += b * z
    }
  }
  if (count < 8 || near < 3 || !left || !right || !above || !below || diagonal !== 15) return 0

  // Center the normal equations. A narrow line of samples does not
  // constrain both slopes, even if it has many measurements.
  const mx = sx / count,
    my = sy / count,
    mean = sum / count
  xx -= sx * mx
  yy -= sy * my
  xy -= sx * my
  xz -= sx * mean
  yz -= sy * mean
  const det = xx * yy - xy * xy
  if (det < 0.3 * count * count) return 0
  const dx = (xz * yy - yz * xy) / det,
    dy = (yz * xx - xz * xy) / det
  const origin = mean - dx * mx - dy * my
  // Test residuals in meters. Avoid smoothing a corner or a thin object
  // even when foreground and background pass the initial range check.
  let error = 0
  for (let b = -2; b <= 2; b++) {
    for (let a = -2; a <= 2; a++) {
      const d = read(i + a, j + b)
      if (!d) continue
      const residual = 1 / (origin + dx * a + dy * b) - d
      if (Math.abs(residual) > 0.045) return 0
      error += residual * residual
    }
  }
  if (error > count * 0.022 ** 2) return 0
  const range = 1 / (origin + dx * (x - i - 0.5) + dy * (y - j - 0.5))
  return range >= 0.2 && range <= 6 ? range : 0
}
