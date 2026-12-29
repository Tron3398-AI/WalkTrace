import { roomAt } from './polygon.js'

// Display the same thresholds and units on the iPhone and Mac. Use only
// measured cells. Lower is better for delay, variation and missed probes.
export const layers = {
  ms: 'Delay',
  jitter: 'Variation',
  loss: 'Missed',
  quality: 'Link',
  dbm: 'Signal',
}
const ranges = { ms: [15, 60], jitter: [5, 25], loss: [0, 12], dbm: [-67, -55], quality: [0, 2] }
export const legends = {
  ms: 'Delay to hub · green ≤15 ms, red >60 ms',
  jitter: 'Variation · green ≤5 ms, red >25 ms',
  loss: 'Missed probes · green 0%, red >12%',
  quality: 'Wi-Fi link · green good, amber moderate, red minimal',
  dbm: 'Measured power · green ≥−55, red <−67 dBm',
}
export const missing = {
  dbm: 'Signal unavailable. No access-point readings for this phone.',
  quality: 'No link ratings reported by iOS.',
  jitter: 'Pause in one spot for two or more successful probes.',
}
const stronger = (key) => key === 'quality' || key === 'dbm'
export function cellColor(key, value) {
  const [low, high] = ranges[key]
  const good = stronger(key) ? value >= high : value <= low
  const bad = key === 'quality' ? value === 0 : key === 'dbm' ? value < low : value > high
  return good ? '#16996d' : bad ? '#df492f' : '#eda527'
}
export function cellKey(p) {
  return Math.round(p.x * 2) + ',' + Math.round(p.z * 2)
}
// Two points on opposite sides of a wall can round to the same grid
// square. Use the actual sample position for taps and the live readout.
export function spotKey(p) {
  return '@' + p.x + ',' + p.z
}
export function cellValue(key, v) {
  if (key === 'quality') return ['Minimal', 'Moderate', 'Good'][v]
  const value = Math.round(v * 10) / 10
  return value + (key === 'dbm' ? ' dBm' : key === 'loss' ? '%' : ' ms')
}
export function inspectHeat(cells, key, selected) {
  const values = cells.filter((c) => Number.isFinite(c[key]) && (key !== 'jitter' || c.n !== 1))
  let best, worst, choice
  const score = (p) => (stronger(key) ? 1 : -1) * p[key]
  for (const p of values) {
    if (!best || score(p) > score(best) || (score(p) === score(best) && p.n > best.n)) best = p
    if (!worst || score(p) < score(worst) || (score(p) === score(worst) && p.n > worst.n)) worst = p
    if (selected === spotKey(p) || selected === cellKey(p)) choice = p
  }
  const point = selected === 'best' ? best : selected === 'worst' ? worst : choice
  return { values, best, worst, point, varies: best?.[key] !== worst?.[key] }
}
export function describeCell(p, key, { rooms = [], names = [], zones = [] }) {
  const inside = roomAt(rooms, p)
  const room = inside >= 0 ? (names[zones[inside]] || 'Room ' + (inside + 1)) + ' · ' : ''
  const count = p.n ? ' · ' + p.n + (p.n === 1 ? ' probe' : ' probes') : ''
  return (
    room + cellValue(key, p[key]) + count + ' · X ' + p.x.toFixed(1) + ' m · Z ' + p.z.toFixed(1) + ' m'
  )
}

// Weight each measured spot once. Standing at the doorway longer should not
// outvote the rest of a room. Missing observations are never counted as weak.
export function roomHeat({ rooms = [], names = [], zones = [], cells = [] }, key) {
  const rows = rooms.map((_, i) => ({
    name: names[zones[i]] || 'Room ' + (i + 1),
    points: [],
  }))
  const outside = { name: 'Outside room outlines', points: [] }
  for (const p of cells) {
    const i = roomAt(rooms, p)
    const row = rows[i] || outside
    row.points.push(p)
  }
  if (outside.points.length) rows.push(outside)
  return rows.map(({ name, points }) => {
    const { values, worst } = inspectHeat(points, key)
    const bands = [
      { label: 'green', color: '#16996d', count: 0 },
      { label: 'amber', color: '#eda527', count: 0 },
      { label: 'red', color: '#df492f', count: 0 },
      { label: 'missing', color: '#dce5e1', count: points.length - values.length },
    ]
    for (const p of values) bands.find((b) => b.color === cellColor(key, p[key])).count++
    const counts = bands.filter((b) => b.count)
    return {
      name,
      counts,
      detail: counts.length
        ? counts.map((b) => b.count + ' ' + b.label).join(' · ')
        : 'No probes here yet',
      label: worst ? 'Worst · ' + cellValue(key, worst[key]) : 'No reading',
      target: worst ? spotKey(worst) : null,
    }
  })
}
