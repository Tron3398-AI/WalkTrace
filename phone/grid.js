import base64 from 'base64-js'

// Grid v2 stores a depth measurement (mm) and color at each valid pixel,
// plus its camera calibration. No rounding to whole world-space centimeters.
// Length stays a multiple of nine so base64 does not need transport padding.
export const header = 93
export const maxTexture = 80000
export function depthGrid(frame, rgb, texture, display = false) {
  const { w, h, k, m, mm } = frame
  const n = w * h
  if (
    !Number.isInteger(w) ||
    !Number.isInteger(h) ||
    w < 4 ||
    h < 4 ||
    n > (display ? 128 * 96 : 8000) ||
    k?.length !== 4 ||
    m?.length !== 16 ||
    mm?.length > (display ? 32768 : 22000) ||
    rgb.length !== 3 * n
  )
    throw Error('Invalid grid')
  const raw = base64.toByteArray(mm)
  if (raw.length !== 2 * n) throw Error('Invalid depth')
  const length = texture && texture.length <= maxTexture ? texture.length : 0
  const bytes = new Uint8Array(9 * Math.ceil((header + 5 * n + length) / 9))
  const v = new DataView(bytes.buffer)
  v.setInt16(0, 32767, true)
  v.setUint16(2, w, true)
  v.setUint16(4, h, true)
  bytes[8] = display ? 3 : 2
  const calibration = [...k, ...m]
  calibration.forEach((value, i) => v.setFloat32(9 + 4 * i, value, true))
  v.setUint32(89, length, true)
  bytes.set(raw, header)
  bytes.set(rgb, header + 2 * n)
  if (length) bytes.set(texture, header + 5 * n)
  let count = 0
  for (let i = 0; i < n; i++) {
    const d = v.getUint16(header + 2 * i, true)
    if (d >= 200 && d <= 6000) count++
  }
  v.setUint16(6, count, true)
  return base64.fromByteArray(bytes)
}

// Repair only a tile whose original raw frame is still in the map. A nearby
// pose is not enough to align a depth image. Never write back to the source.
export function recoverGrid(tile, views) {
  if (!tile?.cloud || tile.cloud.length > 96000 || !Number.isFinite(tile.yaw)) return tile
  const ref = views.find((v) => v.depth && ['x', 'y', 'z', 'yaw', 'tilt'].every((k) => v[k] === tile[k]))
  if (!ref) return tile
  try {
    const src = base64.toByteArray(tile.cloud)
    const v = new DataView(src.buffer, src.byteOffset, src.byteLength)
    const { w, h } = ref.depth
    if (
      src[8] !== 0 ||
      v.getInt16(0, true) !== 32767 ||
      v.getUint16(2, true) !== w ||
      v.getUint16(4, true) !== h ||
      src.length !== 9 * (w * h + 1)
    )
      return tile
    const rgb = new Uint8Array(w * h * 3)
    for (let i = 0; i < w * h; i++) rgb.set(src.subarray(9 * i + 15, 9 * i + 18), 3 * i)
    return { ...tile, cloud: depthGrid(ref.depth, rgb) }
  } catch {
    return tile
  }
}
