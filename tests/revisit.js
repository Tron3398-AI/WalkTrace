import { depthScene } from './depth-scene.js'
import { features } from '../hub/vision.mjs'

// Portrait return to a room with a changed surface and 52% missing depth.
// A new tracking origin is deliberately far from the recorded position.
const options = { width: 640, noise: 0.055, drop: 0.52 }
export const views = [-0.6, 0, 0.6].map((x, j) => {
  const p = { x, z: 0, y: 1.35, roll: Math.PI / 2, tilt: j === 1 ? -0.12 : 0.07, yaw: -x * 0.18 }
  const scene = depthScene(47, p, { ...options, origin: { ...p, x: x + 12, z: -4 }, light: j + 1 })
  return { ...scene.pose, zone: 3, depth: scene.depth, features: features(scene.photo) }
})
export const target = { x: 0.726424, z: 0.016919, y: 1.454504, yaw: 0.102377, roll: 1.630799, tilt: -0.035926 }
const origin = { ...target, x: -1.266, z: 2.922, y: 1.35, yaw: -0.492 }
export const capture = (light) =>
  depthScene(47, target, { ...options, origin, materials: [99], light })
