import jpeg from 'jpeg-js'
// Generate independent JPEGs of a textured surface at different poses.
// No home images or camera permissions are needed.
export function picture(seed, dx = 0, dy = 0, scale = 1, brightness = 0) {
  const width = 320,
    height = 416,
    data = Buffer.alloc(width * height * 4, 255)
  let n = seed
  const random = () => {
    n = (n * 1664525 + 1013904223) >>> 0
    return n / 4294967296
  }
  for (let i = 0; i < 190 && seed; i++) {
    const x = (random() * 360 - 180) * scale + 160 + dx,
      y = (random() * 460 - 230) * scale + 208 + dy
    const w = (4 + random() * 50) * scale,
      h = (3 + random() * 36) * scale
    const color = Math.min(255, Math.round(random() * 234) + brightness)
    for (let j = Math.max(0, Math.round(y)); j < Math.min(y + h, height); j++)
      for (let k = Math.max(0, Math.round(x)); k < Math.min(x + w, width); k++) {
        const off = 4 * (j * width + k)
        data[off] = color
        data[off + 1] = color
        data[off + 2] = color
      }
  }
  return jpeg.encode({ data, width, height }, dx ? 68 : 75).data.toString('base64')
}
