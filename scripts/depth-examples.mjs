// Synthetic independent patches only. No input photos, saved walks or network.
import { depthPatch } from '../hub/depth-patch.mjs'
let seed = 117239
const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
const signed = () => 2 * rnd() - 1
const rows = 160000
const mm = new Uint16Array(25),
  data = new Float32Array(rows * 15),
  lines = new Float32Array(20)
for (let r = 0; r < rows;) {
  const style = rnd(),
    d = 450 + 4650 * rnd(),
    angle = rnd() * Math.PI
  const a = Math.cos(angle),
    b = Math.sin(angle)
  const sx = signed() * 0.013,
    sy = signed() * 0.013
  const offset = signed() * 1.7,
    size = signed() * 110
  const noise = 1 + rnd() * 24,
    drop = rnd() * 0.25
  let truth,
    relief = 0
  for (let j = 0; j < 25; j++) {
    const x = (j % 5) - 2,
      y = Math.floor(j / 5) - 2
    const t = a * x + b * y + offset
    // Flat and oblique planes, steps, narrow ridges, corners and curved details.
    const delta =
      style < 0.52
        ? 0
        : style < 0.7
          ? t > 0
            ? size
            : 0
          : style < 0.82
            ? Math.abs(t) < 0.65
              ? size
              : 0
            : style < 0.93
              ? Math.max(t, 0) * size * 0.45
              : size * Math.exp(-t * t)
    const ideal = d / (1 + x * sx + y * sy) + delta
    if (j === 12) truth = ideal
    if (Math.abs(x) <= 1 && Math.abs(y) <= 1) relief = Math.max(relief, Math.abs(delta))
    mm[j] = rnd() < (j === 12 ? 0.48 : drop) ? 0 : Math.round(ideal + noise * signed())
  }
  const f = data.subarray(r * 15, r * 15 + 15)
  const plane = depthPatch(mm, 5, 12, f, lines)
  if (!plane || f[8] > 1.6) continue
  f[12] = Math.abs(truth - plane) <= 10 && (relief <= 12 || Math.abs(truth - plane) <= 4) ? 1 : 0
  f[13] = (mm[12] ? mm[12] - truth : 0) / 10
  f[14] = (plane - truth) / 10
  r++
}
process.stdout.write(Buffer.from(data.buffer))
