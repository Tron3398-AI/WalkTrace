// The center of the last depth pixel is not the end of the observed
// surface. Add a small continuous rim along open triangle edges in the
// enhanced view only. Never join disconnected components or change the
// original vertices. Use the same outline at both motion detail levels.
export function footprints(surface) {
  const camera = surface.camera
  if (!camera || !surface.mesh) return
  const { width: w, height: h, indices, position, color, uv } = surface
  const { m, k } = camera
  const n = w * h
  // Each directed edge in a camera grid has one of eight offsets.
  // Cancel interior pairs without constructing an object per triangle.
  const mask = new Uint8Array(n),
    use = new Uint8Array(n)
  const offsets = [1, w + 1, w, w - 1, -1, -w - 1, -w, 1 - w]
  const directions = new Uint8Array(w * 2 + 3)
  offsets.forEach((d, i) => (directions[w + 1 + d] = i))
  function add(a, b) {
    const j = directions[w + 1 + b - a],
      rev = 1 << ((j + 4) % 8)
    if (mask[b] & rev) mask[b] ^= rev
    else mask[a] |= 1 << j
    use[a]++
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i],
      b = indices[i + 1],
      c = indices[i + 2]
    add(a, b)
    add(b, c)
    add(c, a)
  }
  const prev = new Int32Array(n).fill(-1),
    next = new Int32Array(n).fill(-1)
  for (let a = 0; a < n; a++)
    if (mask[a]) {
      for (let j = 0; j < 8; j++)
        if (mask[a] & (1 << j)) {
          const b = a + offsets[j]
          prev[b] = prev[b] === -1 ? a : -2
          next[a] = next[a] === -1 ? b : -2
        }
    }
  const ids = new Uint16Array(n)
  let size = n
  for (let i = 0; i < n; i++) if (prev[i] >= 0 && next[i] >= 0 && use[i] >= 2) ids[i] = size++
  const p = new Float32Array(3 * size),
    c = new Float32Array(3 * size),
    t = new Float32Array(2 * size)
  p.set(position)
  c.set(color)
  t.set(uv)
  for (let i = 0; i < n; i++)
    if (ids[i]) {
      const a = prev[i],
        b = next[i],
        to = ids[i]
      const dx = ((a / w) | 0) - ((b / w) | 0),
        dy = (b % w) - (a % w)
      const depth = -(
        m[8] * (p[3 * i] - m[12]) +
        m[9] * (p[3 * i + 1] - m[13]) +
        m[10] * (p[3 * i + 2] - m[14])
      )
      const reach = Math.min(1.35, (0.035 * Math.min(k[0], k[1])) / depth)
      const len = Math.hypot(dx, dy) || 1
      const u = (depth * dx * reach) / (len * k[0]),
        v = (-depth * dy * reach) / (len * k[1])
      for (let j = 0; j < 3; j++) {
        p[3 * to + j] = p[3 * i + j] + m[j] * u + m[j + 4] * v
        c[3 * to + j] = c[3 * i + j]
      }
      t[2 * to] = t[2 * i]
      t[2 * to + 1] = t[2 * i + 1]
    }
  const rim = []
  for (let a = 0; a < n; a++)
    if (next[a] >= 0) {
      const b = next[a]
      if (ids[a]) rim.push(b, a, ids[a])
      if (ids[b]) rim.push(b, ids[a] || a, ids[b])
    }
  surface.position = p
  surface.color = c
  surface.uv = t
  surface.count += size - n
  surface.rimStart = n
  surface.capture = camera.m.slice(12, 15)
  surface.indices = indices.concat(rim)
  if (surface.quick) {
    const joined = new Uint16Array(surface.quick.length + rim.length)
    joined.set(surface.quick)
    joined.set(rim, surface.quick.length)
    surface.quick = joined
  }
  delete surface.camera
}
