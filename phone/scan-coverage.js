import base64 from 'base64-js'
import { header } from './grid.js'

const measurements = new WeakMap()
// The grid header records valid ranges and actual image dimensions.
// Read only nine bytes per new surface. A rescan replaces its tile object.
function density(tile) {
  if (measurements.has(tile)) return measurements.get(tile)
  const cloud = tile.cloud
  if (typeof cloud !== 'string' || cloud.length < 12 || cloud.length % 12) return 0
  const prefix = cloud.slice(0, 12)
  if (!/^[A-Za-z0-9+/]{12}$/.test(prefix)) return 0
  const bytes = base64.toByteArray(prefix)
  if (bytes.length !== 9) return 0
  const info = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (info.getInt16(0, true) !== 32767 || bytes[8] !== 2) return 0
  const w = info.getUint16(2, true),
    h = info.getUint16(4, true),
    count = info.getUint16(6, true)
  if (w < 4 || h < 4 || w * h > 8000 || count > w * h || cloud.length * 0.75 < header + 5 * w * h)
    return 0
  const fraction = count / (w * h)
  measurements.set(tile, fraction)
  return fraction
}

const sector = (yaw) => ((Math.round((yaw * 4) / Math.PI) % 8) + 8) % 8
const band = (tilt) => (tilt < -0.17 ? 0 : tilt > 0.24 ? 2 : 1)
export function viewCoverage({ native, nativePose, surfaces, path, views = [], zone, yaw, lost, active: tracking }) {
  const depth = !!native && Array.isArray(surfaces)
  const p = nativePose || path?.at(-1)
  const near = (v) =>
    !!p && !!v &&
    (zone == null || v.zone == null || v.zone === zone) &&
    Math.hypot(v.x - p.x, v.z - p.z) < 1.5
  const bearing = nativePose?.yaw ?? yaw
  const active = lost || tracking === false || !Number.isFinite(bearing) ? -1 : sector(bearing)
  const row = band(p?.tilt)
  const fractions = Array.from({ length: 8 }, () => [0, 0, 0])
  for (const v of depth ? surfaces : views) {
    if (!near(v) || !Number.isFinite(v.yaw) || (depth && !Number.isFinite(v.tilt))) continue
    const column = fractions[sector(v.yaw)]
    const i = band(v.tilt)
    column[i] = Math.max(column[i], depth ? density(v) : 1)
  }
  const sectors = fractions.map((column) => column.map((n) => n > 0))
  const result = { sectors, fractions, active, row, depth }
  if (!depth || !nativePose || active < 0 || !Number.isFinite(nativePose.tilt)) return result
  const counts = [0, 1, 2].map((i) => sectors.filter((col) => col[i]).length)
  const count = counts[0] + counts[1] + counts[2]
  const facing = fractions[active]?.[row]
  if (!count) result.cue = 'start'
  else if (facing && facing < 0.5) result.cue = 'sparse'
  else if (!views.some(near)) result.cue = 'landmark'
  else if (count >= 2 && !counts[1]) result.cue = 'middle'
  else if (count >= 2 && !counts[0]) result.cue = 'upper'
  else if (count >= 2 && !counts[2]) result.cue = 'lower'
  else result.cue = count < 4 ? 'side' : 'varied'
  return result
}
