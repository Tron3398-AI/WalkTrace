import { mapCapacity } from '../phone/capacity.js'
import { spotPlan } from './spots.js'
import { cellColor, cellValue, inspectHeat, legends } from '../phone/heat.js'

// This optional display extension keeps v1 walks readable by existing viewers.
// Only include display data. Recognition and tracking state stay out of exports.
export function savedScan(context, rooms) {
  return {
    model: context.model,
    rooms,
    names: context.names,
    zones: context.zones,
    views: context.views
      .filter((p) => Number.isFinite(p.yaw))
      .map(({ x, z, y, yaw, tilt, zone }) => ({ x, z, y, yaw, tilt, zone })),
    cells: context.cells,
  }
}

export function validScan(scan) {
  const position = (p) => [p?.x, p?.z].every((n) => Number.isFinite(n) && Math.abs(n) < 10000)
  const list = (a, cap, valid) => Array.isArray(a) && a.length <= cap && a.every(valid)
  const zone = (i) => Number.isInteger(i) && i >= 0 && i < scan.names.length
  const metric = (v) => v === null || (Number.isFinite(v) && v >= 0 && v <= 60000)
  return (
    !!scan &&
    ['depth', 'camera', 'motion'].includes(scan.model) &&
    list(scan.names, 40, (name) => typeof name === 'string' && name.length <= 36) &&
    list(scan.zones, 16, zone) &&
    list(scan.rooms, 16, (r) => list(r, 16, position) && r.length >= 3) &&
    list(
      scan.views,
      mapCapacity,
      (p) =>
        position(p) &&
        zone(p.zone) &&
        Number.isFinite(p.yaw) &&
        [p.y, p.tilt].every((n) => n === undefined || (Number.isFinite(n) && Math.abs(n) < 100)),
    ) &&
    list(
      scan.cells,
      8000,
      (p) =>
        position(p) &&
        metric(p.ms) &&
        metric(p.jitter) &&
        Number.isSafeInteger(p.n) &&
        p.n > 0 &&
        Number.isFinite(p.loss) &&
        p.loss >= 0 &&
        p.loss <= 100 &&
        (p.dbm === null || (Number.isFinite(p.dbm) && p.dbm >= -110 && p.dbm < 0)) &&
        (p.quality == null || [0, 1, 2].includes(p.quality)),
    )
  )
}

export function savedDestinations(walk) {
  if (!walk.scan?.views.length) return new Map()
  const { destinations } = spotPlan({ ...walk.scan, path: walk.points })
  return new Map([...destinations].map(([name, { index }]) => [name, walk.scan.views[index]]))
}

export function savedHeat(scan, key) {
  const { values, best, worst, varies } = inspectHeat(scan.cells, key)
  if (!values.length) return null
  const range = varies
    ? 'Best ' + cellValue(key, best[key]) + ' · Worst ' + cellValue(key, worst[key])
    : 'All spots · ' + cellValue(key, best[key])
  return {
    dots: values.map((p) => ({ x: p.x, z: p.z, color: cellColor(key, p[key]) })),
    legend: legends[key],
    description:
      range +
      '. Based on ' +
      values.length +
      (values.length === 1 ? ' measured spot.' : ' measured spots.'),
  }
}
