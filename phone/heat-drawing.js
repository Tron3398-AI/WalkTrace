import { cellColor } from './heat.js'

// Send bounded batches of circles as SVG subpaths, avoiding a native view
// and gesture handler for every sample. Leave the measured positions intact.
export function bandsForMap(cells, key, x, z, scale) {
  const batches = [],
    active = new Map()
  const radius = Math.max(2, scale * 0.3)
  const r = radius.toFixed(2)
  const arc = 'a' + r + ' ' + r + ' 0 1 0 '
  const diameter = (Number(r) * 2).toFixed(2)
  const circle = arc + diameter + ' 0' + arc + '-' + diameter + ' 0Z'
  for (const p of cells) {
    if (!Number.isFinite(p[key])) continue
    const color = cellColor(key, p[key])
    let row = active.get(color)
    if (!row || row.count === 128) {
      row = { count: 0, color, d: '' }
      batches.push(row)
      active.set(color, row)
    }
    row.d += 'M' + (x(p) - radius).toFixed(2) + ' ' + z(p).toFixed(2) + circle
    row.count++
  }
  return batches
}

// React Native reports taps in points. The SVG's centered 320 x 200 viewBox
// can have blank margins on the sides or above and below the map.
export function tappedSpot(cells, layout, tap, x, z, scale) {
  if (!layout?.width || !layout.height) return
  const ratio = Math.min(layout.width / 320, layout.height / 200)
  const u = (tap.locationX - layout.width / 2) / ratio + 160
  const v = (tap.locationY - layout.height / 2) / ratio + 100
  let best = Math.max(10 / ratio, scale * 0.33),
    spot
  for (const p of cells) {
    const d = Math.hypot(x(p) - u, z(p) - v)
    if (d < best) {
      spot = p
      best = d
    }
  }
  return spot
}
