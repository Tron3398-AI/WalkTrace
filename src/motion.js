// Reduce only fully measured, nearly planar patches. The edge vertices on
// neighboring patches must agree, even where the requested detail changes.
// Otherwise motion opens hairline cracks along depth edges and missing pixels.
export function motionIndices({ indices, position: p, width: w, height: h }) {
  if (!w || !h || indices.length < 600) return null
  const start = new Uint32Array(w * h)
  let k = 0
  for (let i = 0; i < w * h; i++) {
    start[i] = k
    while (k < indices.length) {
      const a = indices[k],
        b = indices[k + 1],
        c = indices[k + 2]
      const cell = Math.floor(Math.min(a, b, c) / w) * w + Math.min(a % w, b % w, c % w)
      if (cell !== i) break
      k += 3
    }
  }
  if (k !== indices.length) return null

  // Compare every sample with its position on the two candidate faces.
  // Do not require a perfectly rectangular surface on an oblique wall.
  function flat(a, n) {
    const limit = n === 4 ? 0.007 ** 2 : 0.009 ** 2
    const b = a + n,
      c = a + n * w,
      d = c + n
    for (let y = 0; y <= n; y++) {
      for (let x = 0; x <= n; x++) {
        const at = 3 * (a + y * w + x)
        const upper = x + y <= n
        const corner = upper ? a : d
        const u = upper ? x : n - y
        const v = upper ? y : n - x
        let error = 0
        for (let j = 0; j < 3; j++) {
          const origin = p[3 * corner + j]
          const delta = ((p[3 * b + j] - origin) * u + (p[3 * c + j] - origin) * v) / n
          error += (p[at + j] - origin - delta) ** 2
        }
        if (error > limit) return false
      }
    }
    return true
  }
  const span = new Uint8Array(w * h).fill(1)
  for (const n of [4, 2]) {
    for (let y = 0; y + n < h; y += n) {
      for (let x = 0; x + n < w; x += n) {
        const a = y * w + x
        if (span[a] > 1) continue
        let complete = true
        for (let row = a; row < a + n * w; row += w) {
          if (start[row + n] - start[row] !== 6 * n) {
            complete = false
            break
          }
        }
        if (!complete || !flat(a, n)) continue
        for (let row = a; row < a + n * w; row += w) span.fill(n, row, row + n)
      }
    }
  }
  const out = new Uint16Array(indices.length)
  let used = 0
  function face(a, b, c) {
    out[used++] = a
    out[used++] = b
    out[used++] = c
  }
  // A split edge can meet two smaller neighbors. Reuse its measured
  // midpoint and split just that triangle, keeping the opposite diagonal.
  function half(a, b, c, splitB, splitC) {
    const u = splitB ? (a + b) / 2 : b
    const v = splitC ? (a + c) / 2 : c
    face(a, u, v)
    if (splitB) face(u, b, c)
    if (splitC) face(u, c, v)
  }

  // Visit adjacent cells along one edge in winding order. A real hole or
  // outer boundary keeps every sample. Interior edges use the finer side.
  function side(center, n, from, step, neighbor) {
    let offset = 0
    while (offset < n) {
      const size = neighbor < 0 ? 1 : Math.min(n, span[neighbor + offset * step])
      face(center, from + offset * step, from + (offset + size) * step)
      offset += size
    }
  }
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; ) {
      const a = y * w + x,
        n = span[a]
      x += n
      if (y % n) continue
      if (n === 1) {
        for (let j = start[a]; j < start[a + 1]; j++) out[used++] = indices[j]
        continue
      }
      const b = a + n,
        c = a + n * w,
        d = c + n
      const left = x === n ? -1 : a - 1,
        bottom = y + n === h - 1 ? -1 : c,
        right = x === w - 1 ? -1 : d - w,
        top = y === 0 ? -1 : b - w - 1
      if (n === 2) {
        half(a, c, b, (span[left] ?? 1) < n, (span[top] ?? 1) < n)
        half(d, b, c, (span[right] ?? 1) < n, (span[bottom] ?? 1) < n)
      } else if (span[left] >= n && span[bottom] >= n && span[right] >= n && span[top] >= n) {
        face(a, c, b)
        face(b, c, d)
      } else {
        const center = a + (n / 2) * (w + 1)
        side(center, n, a, w, left)
        side(center, n, c, 1, bottom)
        side(center, n, d, -w, right)
        side(center, n, b, -1, top)
      }
    }
  }
  // Skip the adjacency pass when the larger patches already removed
  // more than three quarters of the faces.
  if (used > indices.length / 4) used = trimInterior(out, used, start, p, w, h)

  return used < indices.length * 0.92 ? out.slice(0, used) : null
}
// Near scattered gaps a complete block is rare. An interior sample may
// still lie on a short straight grid edge. Remove it only if its entire
// fan is measured and every surviving triangle keeps its winding.
function trimInterior(out, used, start, p, w, h) {
  const first = new Int32Array(w * h).fill(-1)
  const next = new Int32Array(used)
  for (let j = 0; j < used; j++) {
    const a = out[j]
    next[j] = first[a]
    first[a] = j
  }
  function collapse(a, toward, opposite) {
    let error = 0
    for (let k = 0; k < 3; k++)
      error += (p[3 * toward + k] + p[3 * opposite + k] - 2 * p[3 * a + k]) ** 2
    if (error > 0.012 ** 2) return false
    // Both halves of the proposed longer edge must already belong to
    // exactly two faces. Check the remaining fan in image coordinates.
    let joins = 0,
      across = 0
    const x = toward % w,
      y = Math.floor(toward / w)
    for (let j = first[a]; j !== -1; j = next[j]) {
      const b = out[j % 3 === 2 ? j - 2 : j + 1],
        c = out[j % 3 === 0 ? j + 2 : j - 1]
      if (b === c) continue
      if (b === opposite || c === opposite) across++
      if (b === toward || c === toward) {
        joins++
        continue
      }
      if (((b % w) - x) * (Math.floor(c / w) - y) >= ((c % w) - x) * (Math.floor(b / w) - y))
        return false
    }
    if (joins !== 2 || across !== 2) return false
    for (let j = first[a]; j !== -1; j = next[j]) out[j] = toward
    return true
  }
  // Targets have even parity, so a removed vertex can never be the
  // destination of another collapse and incidence lists stay valid.
  for (let y = 1; y < h - 1; y++) {
    for (let x = y % 2 ? 2 : 1; x < w - 1; x += 2) {
      const a = y * w + x
      if (
        first[a] < 0 ||
        start[a + 1] - start[a - 1] !== 12 ||
        start[a - w + 1] - start[a - w - 1] !== 12
      )
        continue
      const axis = x % 2 ? 1 : w
      if (collapse(a, a - axis, a + axis) || collapse(a, a + axis, a - axis)) continue
      const other = x % 2 ? w : 1
      if (!collapse(a, a - other, a + other)) collapse(a, a + other, a - other)
    }
  }
  let n = 0
  for (let j = 0; j < used; j += 3) {
    const a = out[j],
      b = out[j + 1],
      c = out[j + 2]
    if (a !== b && b !== c && a !== c) {
      out[n++] = a
      out[n++] = b
      out[n++] = c
    }
  }
  return n
}
