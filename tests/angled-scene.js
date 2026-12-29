// Synthetic camera orbiting a striped panel in front of a sloping wall.
// Both surfaces use world coordinates for color so an exposure change has
// a known neutral reference even after the phone moves.
export function angledScene({
  x = 0,
  yaw = 0,
  gain = 1,
  noise = 0.036,
  drop = 0.14,
  seed = 5,
  offset = 0,
  tint = 0,
} = {}) {
  const w = 96,
    h = 72,
    f = 79
  const c = Math.cos(yaw),
    s = Math.sin(yaw)
  const pose = { x, y: 1.4, z: 0, yaw, tilt: 0 }
  const m = [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, x, pose.y, 0, 1]
  const ray = (u, v) => {
    const a = (u - w / 2) / f,
      b = (h / 2 - v) / f
    const right = c * a + s,
      forward = c - s * a
    const near = 1.65 / forward
    const panel =
      x + right * near > -0.75 &&
      x + right * near < -0.25 &&
      pose.y + b * near > 0.9 &&
      pose.y + b * near < 1.88
    const d = panel ? near : (3 - 0.25 * x - 0.07 * pose.y) / (forward + 0.25 * right + 0.07 * b)
    return { d, x: x + d * right, y: pose.y + d * b, z: -d * forward, panel }
  }
  const rand = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296
  const mm = Buffer.alloc(2 * w * h)
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      if (rand() < drop) continue
      const { d } = ray(i + 0.5, j + 0.5)
      if (d <= 5.9) mm.writeUInt16LE(Math.round(1000 * (d + noise * (rand() - 0.5))), 2 * (j * w + i))
    }
  const width = 640,
    height = 480,
    data = Buffer.alloc(width * height * 4, 255)
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const { x, y, panel } = ray(((i + 0.5) * w) / width, ((j + 0.5) * h) / height)
      const tone =
        115 +
        38 * Math.cos(8 * x + offset) +
        28 * Math.sin(7 * y + offset) +
        (panel ? 18 * Math.cos(21 * x) : 0)
      const index = 4 * (j * width + i)
      data[index] = Math.min(255, Math.round((tone + 14 + tint) * gain))
      data[index + 1] = Math.min(255, Math.round(tone * gain))
      data[index + 2] = Math.max(0, Math.round((tone - 10 - tint) * gain))
    }
  return {
    pose,
    ray,
    depth: { w, h, k: [f, f, w / 2, h / 2], m, mm: mm.toString('base64') },
    image: { data, width, height },
  }
}
