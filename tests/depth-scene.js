import jpeg from 'jpeg-js'
import { picture } from './scene.js'

// A synthetic camera looks past two pieces of furniture to a distant wall.
// Render each depth plane by ray intersection so moving sideways changes
// parallax, visibility, and scale. No household images or sensor captures.
const textures = new Map()
function texture(seed) {
  if (!textures.has(seed))
    textures.set(seed, jpeg.decode(Buffer.from(picture(seed), 'base64')).data)
  return textures.get(seed)
}
export function depthScene(
  seed,
  pose,
  {
    light = 0,
    noise = 0,
    drop = 0,
    origin = pose,
    materials = [],
    width = 480,
    depthWidth = 96,
  } = {},
) {
  const { x, z, yaw, y, tilt = 0, roll = 0 } = pose
  const planes = [
    { depth: 1.8, left: -1.55, right: -0.36, top: 2.2, bottom: 0.1 },
    { depth: 2.25, left: 0.42, right: 1.7, top: 1.39, bottom: 0.2 },
    { depth: 3.7, left: -4, right: 4, top: 4, bottom: -1 },
  ].map((p, i) => ({ ...p, pixels: texture((materials[i] ?? seed) * 3 + i) }))
  const height = width * 0.75,
    focal = width * 0.8125,
    w = depthWidth,
    h = depthWidth * 0.75,
    scale = width / w
  const sampleAt = (i) => Math.floor((Math.floor(i / scale) + 0.5) * scale) === i
  const data = Buffer.alloc(4 * width * height, 255),
    mm = Buffer.alloc(2 * w * h)
  const c = Math.cos(yaw),
    s = Math.sin(yaw),
    ct = Math.cos(tilt),
    st = Math.sin(tilt),
    cr = Math.cos(roll),
    sr = Math.sin(roll)
  let state = 200 + light
  const rand = () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 4294967296
  }
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const right = (i + 0.5 - width / 2) / focal,
        up = (height / 2 - j - 0.5) / focal,
        u = right * cr - up * sr,
        v = right * sr + up * cr,
        forward = ct + v * st
      for (const plane of planes) {
        const d = (plane.depth + z) / (c * forward - u * s)
        if (!(d > 0 && d < 6)) continue
        const px = x + d * (u * c + s * forward),
          py = y + d * (v * ct - st)
        if (px < plane.left || px > plane.right || py < plane.bottom || py > plane.top) continue
        const tx = Math.floor((320 * (px - plane.left)) / (plane.right - plane.left))
        const ty = Math.floor((416 * (plane.top - py)) / (plane.top - plane.bottom))
        const index = (j * width + i) * 4,
          sample = (ty * 320 + tx) * 4
        for (let k = 0; k < 3; k++)
          data[index + k] = Math.min(255, Math.max(0, plane.pixels[sample + k] + light))
        if (sampleAt(i) && sampleAt(j) && rand() >= drop) {
          const at = Math.floor(j / scale) * w + Math.floor(i / scale)
          mm.writeUInt16LE(Math.round(1000 * (d + noise * (rand() - 0.5))), at * 2)
        }
        break
      }
    }
  }
  const a = Math.cos(origin.yaw),
    b = Math.sin(origin.yaw)
  return {
    photo: jpeg.encode({ width, height, data }, 86).data.toString('base64'),
    pose: origin,
    depth: {
      w,
      h,
      mm: mm.toString('base64'),
      k: [focal / scale, focal / scale, w / 2, h / 2],
      m: [
        a * cr + b * st * sr,
        ct * sr,
        b * cr - a * st * sr,
        0,
        b * st * cr - a * sr,
        ct * cr,
        -b * sr - a * st * cr,
        0,
        -b * ct,
        st,
        a * ct,
        0,
        origin.x,
        origin.y,
        origin.z,
        1,
      ],
    },
  }
}
