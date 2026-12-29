import { capacityHint, referenceBatch } from '../phone/capacity.js'
import { cellKey, cellValue, spotKey } from '../phone/heat.js'
import { surfaceCues } from '../phone/scan-cues.js'
import { roomAt } from '../phone/polygon.js'

export * from '../phone/heat.js'
export { sceneUpdates } from '../phone/scene-updates.js'
export { wallsFor } from '../phone/passages.js'
export { turnHint } from '../phone/angles.js'

// Show a measured cell only when the current pose falls in that same
// half-meter square on the same side of the measured room boundary.
function reading(cells, point, roomAt) {
  const key = cellKey(point)
  const cell = cells.find((c) => cellKey(c) === key && roomAt(c) === roomAt(point))
  if (!cell) return null
  const values = []
  if (Number.isFinite(cell.dbm)) values.push(cellValue('dbm', cell.dbm))
  if (Number.isFinite(cell.quality)) values.push(cellValue('quality', cell.quality) + ' link')
  if (Number.isFinite(cell.ms)) values.push(cellValue('ms', cell.ms) + ' delay')
  else if (cell.loss === 100) values.push('No reply')
  if (!values.length) return null
  const layer = ['dbm', 'quality', 'ms', 'loss'].find((metric) => Number.isFinite(cell[metric]))
  return { key: spotKey(cell), layer, text: values.join(' · ') }
}

export function scanReadout() {
  let previous, speed, turn
  const clear = () => {
    previous = speed = turn = undefined
  }
  return ({ live, points, rooms = [], context, surfaces }) => {
    const p = points.at(-1)
    if (
      !live ||
      !p ||
      !p.active ||
      !context ||
      context.preview ||
      context.lookup ||
      !['depth', 'camera'].includes(context.model)
    ) {
      clear()
      return null
    }
    if (p.at !== previous?.at) {
      const elapsed = (p.at - previous?.at) / 1000
      if (elapsed >= 0.14 && elapsed < 1.2 && p.seg === previous.seg) {
        speed = Math.hypot(p.x - previous.x, p.z - previous.z) / elapsed
        const delta = p.yaw - previous.yaw
        turn = (Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) * 180) / Math.PI / elapsed
      } else clear()
      previous = p
    }
    const at = (q) => roomAt(rooms, q)
    const room = at(p)
    const area =
      room < 0
        ? rooms.length
          ? 'Outside outlines'
          : 'Mapping room'
        : context.names[context.zones?.[room]] || 'Room ' + (room + 1)
    const views = context.views || []
    const nearby = views.filter((v) => Number.isFinite(v.tilt) && Math.hypot(p.x - v.x, p.z - v.z) < 1.5)
    let guide
    const hint = capacityHint(views.length, surfaces, context.capacity ?? referenceBatch)
    if (speed > 1.55 || turn > 65) guide = 'Slow down for a clearer view'
    else if (hint) guide = hint
    else if (!surfaces) guide = 'Hold still facing a nearby wall'
    else if (!views.length) guide = 'Face a doorway or furniture'
    else if (context.surfaceCue && context.surfaceCue !== 'varied') guide = surfaceCues[context.surfaceCue]
    else if (!context.surfaceCue && nearby.length >= 2 && !nearby.some((v) => v.tilt < -0.17))
      guide = 'Tilt up toward the upper wall'
    else if (!context.surfaceCue && nearby.length >= 2 && !nearby.some((v) => v.tilt > 0.24))
      guide = 'Tilt down toward the floor'
    else if (speed > 0.25 || turn > 8) guide = 'Keep this pace'
    else guide = 'Turn slowly to a new angle'
    return {
      area,
      position: 'X ' + p.x.toFixed(1) + ' m · Z ' + p.z.toFixed(1) + ' m',
      guide,
      cell: reading(context.cells || [], p, at),
    }
  }
}
