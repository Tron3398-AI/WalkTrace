import { footprints } from './footprints.js'
import { motionIndices } from './motion.js'
import { decodeSurface } from './surfaces.js'
import { facingBounds, measureSurface } from './framing.js'
import { fuse, normals } from './fuse.js'

export { motionIndices }

const linear = Array.from({ length: 256 }, (_, i) => {
  const c = i / 255
  return c < 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
})

export function computeMesh(job) {
  if (job.inputs) {
    const merged = fuse(job.inputs)
    merged.normal = normals(merged)
    if (merged.indices.length) measureSurface(merged)
    return merged
  }
  const surface = decodeSurface(job.tile, linear)
  if (!surface) return null
  surface.quick = surface.mesh ? motionIndices(surface) : null
  footprints(surface)
  measureSurface(surface)
  surface.indices = Uint16Array.from(surface.indices)
  return surface
}

// Both detail levels still use sensor-grid indices during simplification.
// Afterward only referenced vertices need to cross the worker boundary.
// Keep positions and fallback colors exact. Normalized UVs are within
// 0.003 pixels of the original sample on a 384-pixel texture.
function packVertices(surface) {
  const { position, color, indices, uv } = surface
  const textured = surface.mesh && surface.texture
  const size = position.length / 3
  let count = size
  let ids
  if (surface.count < size * 0.95) {
    ids = new Uint16Array(size)
    count = 0
    for (let i = 0; i < indices.length; i++) ids[indices[i]] = 1
    const rim = surface.rimStart
    for (let i = 0; i < size; i++) {
      if(i===rim)surface.rimStart=count
      if(ids[i])ids[i]=++count
    }
    for (let i = 0; i < indices.length; i++) indices[i] = ids[indices[i]] - 1
    surface.position = new Float32Array(3 * count)
    surface.color = new Float32Array(3 * count)
  }
  if (textured) surface.uv = new Uint16Array(2 * count)
  else delete surface.uv
  if (!ids && !textured) return
  for (let i = 0; i < size; i++) {
    const j = ids ? ids[i] - 1 : i
    if (j < 0) continue
    if (ids) {
      for (let k = 0; k < 3; k++) {
        surface.position[3 * j + k] = position[3 * i + k]
        surface.color[3 * j + k] = color[3 * i + k]
      }
    }
    if (textured) {
      surface.uv[2 * j] = Math.round(uv[2 * i] * 65535)
      surface.uv[2 * j + 1] = Math.round(uv[2 * i + 1] * 65535)
    }
  }
}

// A single upload and VAO can draw either detail level. Pack on the worker
// so the WebGL thread can switch by offset alone, even for a whole house.
export function displayMesh(job) {
  const surface = computeMesh(job)
  if (surface?.quick) {
    const { indices, quick } = surface
    const packed = new indices.constructor(indices.length + quick.length)
    packed.set(indices)
    packed.set(quick, indices.length)
    surface.indices = packed
    surface.fullCount = indices.length
    delete surface.quick
  }
  if (surface && !job.inputs) {
    packVertices(surface)
    if (surface.mesh) surface.facing = facingBounds(surface)
  }
  return surface
}
