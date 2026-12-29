// A slot holds the index of the original vertex or triangle plus one. Probe
// collisions by comparing the actual coordinates or indices, never just a hash.
function table(size) {
  let capacity = 4
  while (capacity < size * 1.5) capacity *= 2
  return new Uint32Array(capacity)
}

// Weld overlapping measurements into a shared indexed mesh. Keep only faces
// supported by a source frame. Never bridge empty space.
export function fuse(sources, cell = 0.016) {
  let maxVertices = 0,
    maxIndices = 0,
    motionSize = 0
  for (const { position, indices, quick } of sources) {
    maxVertices += position.length / 3
    maxIndices += indices.length
    motionSize += (quick || indices).length
  }
  const sections = []
  const buckets = table(maxVertices),
    seen = table(maxIndices / 3),
    coordinates = new Int32Array(3 * maxVertices),
    positions = new Float64Array(maxVertices * 3),
    weights = new Uint32Array(maxVertices),
    faces = new Uint32Array(maxIndices),
    motion = motionSize < maxIndices * 0.9 ? new Uint32Array(motionSize) : null
  let vertices = 0,
    used = 0,
    written = 0
  for (const { position, indices, quick } of sources) {
    const ids = new Int32Array(position.length / 3).fill(-1)
    function merge(i) {
      if (ids[i] >= 0) return ids[i]
      const x = position[3 * i],
        y = position[3 * i + 1],
        z = position[3 * i + 2]
      const u = Math.round(x / cell),
        v = Math.round(y / cell),
        w = Math.round(z / cell)
      const mask = buckets.length - 1
      let slot = (Math.imul(u, 73856093) ^ Math.imul(v, 19349663) ^ Math.imul(w, 83492791)) & mask
      while (buckets[slot]) {
        const offset = (buckets[slot] - 1) * 3
        if (coordinates[offset] === u && coordinates[offset + 1] === v && coordinates[offset + 2] === w)
          break
        slot = (slot + 1) & mask
      }
      let id = buckets[slot] - 1
      if (id < 0) {
        id = vertices++
        buckets[slot] = id + 1
        coordinates[3 * id] = u
        coordinates[3 * id + 1] = v
        coordinates[3 * id + 2] = w
        positions[3 * id] = x
        positions[3 * id + 1] = y
        positions[3 * id + 2] = z
        weights[id] = 1
      } else {
        const n = ++weights[id]
        for (let j = 0; j < 3; j++)
          positions[3 * id + j] += (position[3 * i + j] - positions[3 * id + j]) / n
      }
      return (ids[i] = id)
    }
    const start = used, motionStart = written
    for (let i = 0; i < indices.length; i += 3) {
      const a = merge(indices[i]),
        b = merge(indices[i + 1]),
        c = merge(indices[i + 2])
      if (a === b || b === c || a === c) continue
      // Ignore winding for duplicates but preserve the original winding for lighting.
      const lo = Math.min(a, b, c),
        hi = Math.max(a, b, c),
        mid = a + b + c - lo - hi,
        mask = seen.length - 1
      let slot = (Math.imul(lo, 73856093) ^ Math.imul(mid, 19349663) ^ Math.imul(hi, 83492791)) & mask
      while (seen[slot]) {
        const j = seen[slot] - 1,
          p = faces[j],
          q = faces[j + 1],
          r = faces[j + 2]
        if (Math.min(p, q, r) === lo && Math.max(p, q, r) === hi && p + q + r === a + b + c) break
        slot = (slot + 1) & mask
      }
      if (seen[slot]) continue
      seen[slot] = used + 1
      faces[used++] = a
      faces[used++] = b
      faces[used++] = c
    }
    // Reuse the original grid's edge and hole checks. Only remap measured
    // vertices through the weld. Never simplify across different captures.
    if (motion && used > start) {
      if (!quick) {
        motion.set(faces.subarray(start, used), written)
        written += used - start
      } else {
        for (let j = 0; j < quick.length; j += 3) {
          const a = ids[quick[j]],
            b = ids[quick[j + 1]],
            c = ids[quick[j + 2]]
          if (a < 0 || b < 0 || c < 0 || a === b || b === c || a === c) continue
          motion[written++] = a
          motion[written++] = b
          motion[written++] = c
        }
      }
    }
    // Preserve contiguous index spans while the original source is
    // known. A duplicate capture may contribute no triangles at all.
    if (used > start) sections.push({ start, end: used, motionStart, motionEnd: written })
  }
  // A conservative Laplacian pass evens sampling density along the surface.
  const sum = new Float32Array(vertices * 3),
    valence = new Uint32Array(vertices)
  for (let i = 0; i < used; i += 3)
    for (let j = 0; j < 3; j++) {
      const a = faces[i + j],
        b = faces[i + ((j + 1) % 3)]
      valence[a]++
      valence[b]++
      for (let k = 0; k < 3; k++) {
        sum[3 * a + k] += positions[3 * b + k]
        sum[3 * b + k] += positions[3 * a + k]
      }
    }
  const position = new Float32Array(vertices * 3)
  for (let i = 0; i < position.length; i++) {
    const n = valence[(i / 3) | 0]
    position[i] = n ? positions[i] + 0.35 * (sum[i] / n - positions[i]) : positions[i]
  }
  const result = { position, indices: faces.slice(0, used) }
  if (written && written < used * 0.9) result.quick = motion.slice(0, written)
  if (sections.length > 1 && used >= 30000) result.sections = sections
  return result
}

// Match the area-weighted vertex normals used by Three.js. Compute them in
// the mesh worker, so adding a large Solid model does not block camera input.
export function normals({ position: p, indices }) {
  const out = new Float32Array(p.length)
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i],
      b = 3 * indices[i + 1],
      c = 3 * indices[i + 2]
    const ux = p[c] - p[b],
      uy = p[c + 1] - p[b + 1],
      uz = p[c + 2] - p[b + 2]
    const vx = p[a] - p[b],
      vy = p[a + 1] - p[b + 1],
      vz = p[a + 2] - p[b + 2]
    const x = uy * vz - uz * vy,
      y = uz * vx - ux * vz,
      z = ux * vy - uy * vx
    for (let j = i; j < i + 3; j++) {
      const at = 3 * indices[j]
      out[at] += x
      out[at + 1] += y
      out[at + 2] += z
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const length = Math.sqrt(out[i] ** 2 + out[i + 1] ** 2 + out[i + 2] ** 2)
    if (!length) continue
    const inv = 1 / length
    out[i] *= inv
    out[i + 1] *= inv
    out[i + 2] *= inv
  }
  return out
}
