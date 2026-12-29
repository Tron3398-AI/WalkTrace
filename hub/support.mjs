// A single cabinet or poster may supply nearly every reliable match even
// when both images show furniture that disagrees. Check the rest of the
// scene before trusting those matches. This test can reject a candidate,
// never create a fix by itself.
function dominantPlane(pairs) {
  const points = pairs.map(([, p]) => p),
    n = points.length
  let plane,
    count = 0
  // Vertical surfaces project to lines on the horizontal map. Use a bounded
  // set of point pairs so one mismatched keypoint cannot tilt the plane.
  for (let i = 0; i < Math.min(3 * n, 90); i++) {
    const a = points[i % n],
      b = points[(i * 13 + 1 + Math.floor(i / n)) % n]
    const x = b.x - a.x,
      z = b.z - a.z,
      distance = Math.hypot(x, z)
    if (distance < 0.22) continue
    const apart = (p) => Math.abs((p.x - a.x) * z - (p.z - a.z) * x) / distance
    let hits = 0
    for (const p of points) if (apart(p) < 0.07) hits++
    if (hits > count) {
      count = hits
      plane = apart
    }
  }
  // A pair of outliers can come from adjacent pixels on a depth edge.
  // Even then, verify the surrounding features for any dominant surface.
  if (count < n * 0.8) return null
  return plane
}

const bits = new Uint8Array(256)
for (let i = 1; i < bits.length; i++) bits[i] = bits[i >> 1] + (i & 1)

// Candidate direction and gravity have already been checked. Count only
// distinct descriptors at nearby 3D positions. Loose descriptor agreement
// alone is common on repeated edges, so also require spatial agreement.
function independentMatches(current, saved) {
  const used = new Set()
  let available = 0
  for (const a of current) {
    let best = 61,
      target,
      nearby = false
    for (const b of saved) {
      const d = (a.x - b.x) ** 2 + (a.z - b.z) ** 2 + (a.y - b.y) ** 2
      if (d > 0.1 ** 2) continue
      nearby = true
      if (used.has(b)) continue
      let cost = 0
      for (let k = 0; k < a.desc.length && cost < best; k++) cost += bits[a.desc[k] ^ b.desc[k]]
      if (cost < best) {
        best = cost
        target = b
      }
    }
    if (nearby) available++
    if (target) used.add(target)
  }
  // A narrow glimpse around a large cabinet may have only a handful
  // of background features. Still require multiple independent matches.
  const required = Math.min(current.length, saved.length) < 12 ? 2 : 3
  return used.size >= required && used.size >= 0.2 * available
}

export function consistentScene(evidence, query, reference, descriptors) {
  const { inliers, adjusted, original, from, to, origin } = evidence
  const plane = dominantPlane(inliers)
  if (!plane) return true
  // A tilted phone may see only a repeated wall. If the recorded view
  // also contains other objects, wait for a view that can check them.
  // Retain planar-only matching when both images lack context.
  const saved = descriptors(reference, to).filter((p) => plane(p) > 0.32)
  // Both fits use the same landmarks and vertical offset. Reuse the
  // saved view and the expensive depth projection for every query ray.
  const height = inliers.reduce((t, [p, q]) => t + q.y - p.y, 0) / inliers.length
  const observed = descriptors(query, from)
  function agrees(fit) {
    const c = Math.cos(fit.rotation),
      s = Math.sin(fit.rotation)
    const current = []
    for (const p of observed) {
      const at = {
        x: fit.x + c * (p.x - origin.x) - s * (p.z - origin.z),
        z: fit.z + s * (p.x - origin.x) + c * (p.z - origin.z),
        y: p.y + height,
        desc: p.desc,
      }
      if (plane(at) > 0.32) current.push(at)
    }
    if (current.length < 6 && saved.length < 6) return true
    return independentMatches(current, saved)
  }
  return (!original || agrees(original)) && agrees(adjusted)
}
