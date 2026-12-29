// Select the same percentile as sorted[index], without sorting an entire
// house on the display thread. Reuse the scratch buffer for all four axes.
export function select(values, index) {
  let low = 0,
    high = values.length - 1
  for (let round = 0; low < high; round++) {
    if (round >= 32) {
      values.subarray(low, high + 1).sort()
      break
    }
    const pivot = values[(low + high) >>> 1]
    let i = low,
      j = high
    while (i <= j) {
      while (values[i] < pivot) i++
      while (values[j] > pivot) j--
      if (i <= j) {
        const tmp = values[i]
        values[i++] = values[j]
        values[j--] = tmp
      }
    }
    if (index <= j) high = j
    else if (index >= i) low = i
    else break
  }
  return values[index]
}

// Only indexed vertices have measurements. Unmeasured pixels can be zeroes
// many rooms away from a surface and should never enlarge its culling sphere.
function indexedBox(position, indices, start, end) {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity
  for (let i = start; i < end; i++) {
    const j = indices[i] * 3,
      x = position[j],
      y = position[j + 1],
      z = position[j + 2]
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    minZ = Math.min(minZ, z)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
    maxZ = Math.max(maxZ, z)
  }
  return [minX, minY, minZ, maxX, maxY, maxZ]
}

export function measureSurface(surface) {
  const { position, indices, mesh, sections, quick } = surface
  if (sections) {
    // Use final welded, smoothed coordinates. The motion triangles can
    // reference vertices omitted from the full section by deduplication.
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
    for (const s of sections) {
      const bounds = indexedBox(position, indices, s.start, s.end)
      const moving = quick && indexedBox(position, quick, s.motionStart, s.motionEnd)
      for (let i = 0; i < 3; i++) {
        if (moving) {
          bounds[i] = Math.min(bounds[i], moving[i])
          bounds[i + 3] = Math.max(bounds[i + 3], moving[i + 3])
        }
        box[i] = Math.min(box[i], bounds[i])
        box[i + 3] = Math.max(box[i + 3], bounds[i + 3])
      }
      s.box = bounds
    }
    surface.box = box
  } else surface.box = indexedBox(position, indices, 0, indices.length)
  if (!mesh) return
  const stride = Math.max(1, Math.ceil(indices.length / 350))
  const landmarks = new Float32Array(3 * Math.ceil(indices.length / stride))
  for (let i = 0, j = 0; i < indices.length; i += stride) {
    const at = indices[i] * 3
    landmarks[j++] = position[at]
    landmarks[j++] = position[at + 1]
    landmarks[j++] = position[at + 2]
  }
  surface.landmarks = landmarks
}

// FrontSide meshes only. For every indexed face, a viewer at eye can
// see its front when n·(eye - a) > 0. Bound all those expressions with
// the component ranges of n and the largest offset from a common origin.
// Include the motion triangles as their normals can differ after merging.
export function facingBounds({ position: p, indices, box }) {
  if (!indices.length) return null
  const x = (box[0] + box[3]) / 2,
    y = (box[1] + box[4]) / 2,
    z = (box[2] + box[5]) / 2
  let lx = Infinity, ly = Infinity, lz = Infinity
  let hx = -Infinity, hy = -Infinity, hz = -Infinity, offset = -Infinity
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz)
    if (!(length > 1e-10)) return null
    const dx = nx / length, dy = ny / length, dz = nz / length
    lx = Math.min(lx, dx)
    ly = Math.min(ly, dy)
    lz = Math.min(lz, dz)
    hx = Math.max(hx, dx)
    hy = Math.max(hy, dy)
    hz = Math.max(hz, dz)
    if (lx <= 0 && hx >= 0 && ly <= 0 && hy >= 0 && lz <= 0 && hz >= 0) return null
    offset = Math.max(offset, dx * (x - p[a]) + dy * (y - p[a + 1]) + dz * (z - p[a + 2]))
  }
  return { x, y, z, lx, ly, lz, hx, hy, hz, offset }
}

export function mayFace(b, eye) {
  if (!b) return true
  const x = eye.x - b.x, y = eye.y - b.y, z = eye.z - b.z
  const upper = (x < 0 ? b.lx : b.hx) * x +
    (y < 0 ? b.ly : b.hy) * y +
    (z < 0 ? b.lz : b.hz) * z + b.offset
  return upper >= -0.005
}
