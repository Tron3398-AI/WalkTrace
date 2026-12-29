// Exercise exactly the first automatic closure, not a hand-selected best frame.
import { wallScene } from '../tests/wall-scene.js'
import { roomSweep } from '../phone/rooms.js'
import { area } from '../phone/survey.js'

for (const [name, options] of Object.entries({
  plain: {},
  furnished: { blocked: true },
  doorway: { blocked: true, opening: true },
})) {
  const errors = [],
    deviations = []
  let closed = 0,
    straight = 0
  const trials = 100
  for (let i = 0; i < trials; i++) {
    const { center, corners, area: actual, frames } = wallScene(983 + i * 19381, options)
    const sweep = roomSweep(center)
    for (const frame of frames) {
      const { polygon } = sweep.add(frame)
      if (!polygon) continue
      closed++
      if (polygon.length === 4) straight++
      errors.push(100 * Math.abs(area(polygon) / actual - 1))
      deviations.push(
        100 *
          Math.max(
            ...corners.map(([x, z]) => Math.min(...polygon.map((p) => Math.hypot(p.x - x, p.z - z)))),
          ),
      )
      break
    }
  }
  const report = (values) => {
    values.sort((a, b) => a - b)
    return [0.5, 0.9, 1].map((q) => Number(values[Math.ceil(q * values.length) - 1]?.toFixed(2)))
  }
  console.log(name, {
    trials,
    closed,
    straight,
    areaErrorPercent: report(errors),
    worstCornerCm: report(deviations),
  })
  if (closed !== trials || straight < 90 || report(errors)[1] > 2 || report(deviations)[1] > 10)
    process.exitCode = 1
}
