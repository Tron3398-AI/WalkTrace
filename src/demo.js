import { createWalk, record, fingerprint } from './core.js'
export function demo() {
  const w = createWalk('sample', 'The courtyard flat', 'sample')
  const wall = (x, z, a, b) =>
    w.walls.push([
      { x, z },
      { x: a, z: b },
    ])
  wall(-5, -3.5, 5, -3.5)
  wall(5, -3.5, 5, 3.5)
  wall(5, 3.5, -5, 3.5)
  wall(-5, 3.5, -5, -3.5)
  wall(-0.6, -3.5, -0.6, -1)
  wall(-0.6, 0.4, -0.6, 3.5)
  wall(1, -3.5, 1, -1.9)
  wall(1, -0.56, 1, 1.12)
  wall(1, 2.32, 1, 3.5)
  wall(1, 0.22, 5, 0.22)
  w.rooms = [
    { x: -3, z: 1, name: 'Living room' },
    { x: 0.2, z: 2, name: 'Hall' },
    { x: 3.1, z: -2, name: 'Bedroom' },
    { x: 3, z: 2.35, name: 'Kitchen' },
  ]
  const stops = [
    [-3.8, 2.25],
    [-2.25, 2.25],
    [-1.43, 1.42],
    [-1.43, -0.3],
    [0.2, -0.3],
    [0.2, -1.27],
    [2.27, -1.27],
    [2.27, -2.38],
    [2.27, -1.27],
    [0.2, -1.27],
    [0.2, 1.73],
    [2.56, 1.73],
    [2.56, 2.56],
    [3.6, 2.56],
  ]
  let t = 0
  for (let i = 1; i < stops.length; i++) {
    const [x, z] = stops[i - 1],
      dx = stops[i][0] - x,
      dz = stops[i][1] - z
    const n = Math.ceil(Math.hypot(dx, dz) * 10)
    for (let j = 0; j < n; j++) {
      const p = { x: x + (dx * j) / n, z: z + (dz * j) / n, y: 1.51, t: t / 10, yaw: Math.atan2(dx, -dz) }
      record(w, p)
      if (t % 6 === 0)
        w.samples.push({
          ...p,
          values: fingerprint({
            a: Math.round(-41 - 6 * Math.hypot(p.x + 3.85, p.z - 1.8)),
            b: Math.round(-58 - 6 * Math.hypot(p.x - 3.5, p.z + 2.7)),
            c: Math.round(-75 - 4 * Math.hypot(p.x - 4, p.z - 2.95)),
          }),
        })
      t++
    }
  }
  return w
}
