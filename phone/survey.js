// iOS Core Motion in portrait. Heading zero is the direction at the start of the walk.
export function sight(rotation, base) {
  const { alpha, beta, gamma } = rotation
  const roll = Math.sin(gamma)
  const ahead = Math.sin(beta) * Math.cos(gamma)
  const down = Math.cos(beta) * Math.cos(gamma)
  return {
    yaw: base - alpha,
    cameraYaw: base - alpha - Math.atan2(roll, ahead),
    tilt: Math.atan2(down, Math.hypot(ahead, roll)),
    level: Math.abs(gamma) < 0.22 && beta > 0,
  }
}
export function corner(center, aim, height) {
  if (!aim?.level || !Number.isFinite(aim.tilt) || aim.tilt < 0.14 || aim.tilt > 1.27) return null
  const distance = height / Math.tan(aim.tilt)
  if (distance < 0.4 || distance > 9) return null
  return {
    x: center.x + distance * Math.sin(aim.cameraYaw),
    z: center.z - distance * Math.cos(aim.cameraYaw),
  }
}
export function area(points) {
  let a = 0
  for (const [i, p] of points.entries()) {
    const q = points[(i + 1) % points.length]
    a += p.x * q.z - q.x * p.z
  }
  return Math.abs(a / 2)
}
export function advance(p, yaw, stride) {
  return { x: p.x + Math.sin(yaw) * stride, z: p.z - Math.cos(yaw) * stride }
}
// iOS can batch several steps. Use recent headings, not just the final direction.
export function move(p, history, steps, now, stride) {
  const poses = []
  for (let i = 0; i < steps; i++) {
    const time = now - (steps - i - 1) * 520
    const sample = history.find((h) => h.at >= time) || history.at(-1)
    if (!sample) break
    p = advance(p, sample.yaw, stride)
    poses.push(p)
  }
  return poses
}
export function parsePair(value) {
  const match = String(value)
    .trim()
    .match(/^(?:exp:\/\/)?(\d{1,3}(?:\.\d{1,3}){3})(?::8082\/--\/join)?\/([a-f0-9]{32})$/)
  if (!match) return null
  const [a, b, ...rest] = match[1].split('.').map(Number)
  if ([a, b, ...rest].some((n) => n > 255) || [a, b, ...rest].join('.') !== match[1]) return null
  if (!(a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31))) return null
  return { host: match[1], secret: match[2] }
}
