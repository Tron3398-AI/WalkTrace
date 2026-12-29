import { header } from '../phone/grid.js'

// Unpack only at the boundary of the WebGL viewer. Deltas use one byte
// per ray. The -128 marker consumes a separate absolute range for a hole.
// Malformed or stale corrections fall back to the whole measured tile.
export function previewGrid(cloud, overlay) {
  // A reconstructed tile can have higher resolution than its measured
  // reference. Bind it to the recorded camera before rendering.
  if (overlay?.surface) {
    const data = overlay.surface
    if (typeof data !== 'string' || data.length > 200000 || data.length % 12) return cloud
    try {
      const raw = atob(cloud.slice(0, 124))
      const next = atob(data.slice(0,124))
      if (raw.length !== header || next.length !== header || raw.charCodeAt(8) !== 2 ||
          next.charCodeAt(8) !== 3 || raw.slice(25,89) !== next.slice(25,89)) return cloud
      return data
    } catch { return cloud }
  }
  if (!overlay || typeof overlay.delta !== 'string' || overlay.delta.length > 32000) return cloud
  try {
    const data = atob(cloud), delta = atob(overlay.delta)
    const bytes = new Uint8Array(data.length)
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i)
    const v = new DataView(bytes.buffer)
    const w = v.getUint16(2, true), h = v.getUint16(4, true), n = w * h
    if (v.getInt16(0, true) !== 32767 || bytes[8] !== 2 || w < 5 || h < 5 ||
        n > 8000 || data.length < header + 5*n || delta.length < n) return cloud
    let pos = n, filled = 0, smoothed = 0
    const rgb = header + 2*n
    for (let i = 0; i < n; i++) {
      const change = delta.charCodeAt(i)
      if (!change) continue
      const off = header + 2*i, raw = v.getUint16(off, true)
      let d
      if (change === 128) {
        const x = i % w
        if ((raw >= 200 && raw <= 6000) || x < 2 || x >= w-2 || i < 2*w ||
            i >= n-2*w || pos + 2 > delta.length) return cloud
        d = delta.charCodeAt(pos++) + 256 * delta.charCodeAt(pos++)
        // The masked JPEG is already padded. For color-only grids match
        // that padding with original neighbors, never other inferred cells.
        let r = 0, g = 0, b = 0, count = 0
        for (let y = -1; y <= 1; y++) {
          for (let x = -1; x <= 1; x++) {
            const j = i + y*w + x
            if (delta.charCodeAt(j) === 128) continue
            const value = v.getUint16(header + 2*j, true)
            if (value < 200 || value > 6000) continue
            r += bytes[rgb + 3*j]
            g += bytes[rgb + 3*j + 1]
            b += bytes[rgb + 3*j + 2]
            count++
          }
        }
        if (count < 5) return cloud
        bytes[rgb + 3*i] = Math.round(r / count)
        bytes[rgb + 3*i + 1] = Math.round(g / count)
        bytes[rgb + 3*i + 2] = Math.round(b / count)
        filled++
      } else {
        const offset = change > 128 ? change - 256 : change
        if (raw < 200 || raw > 6000 || Math.abs(offset) > 20) return cloud
        d = raw + offset
        smoothed++
      }
      if (d < 200 || d > 6000) return cloud
      v.setUint16(off, d, true)
    }
    if (pos !== delta.length || filled !== overlay.filled || smoothed !== overlay.smoothed) return cloud
    v.setUint16(6, v.getUint16(6, true) + filled, true)
    // The image bytes after the grid are unchanged.
    let binary = ''
    for (let i = 0; i < header + 5*n; i += 4096)
      binary += String.fromCharCode(...bytes.subarray(i, Math.min(header + 5*n, i + 4096)))
    return btoa(binary + data.slice(header + 5*n))
  } catch {
    return cloud
  }
}
