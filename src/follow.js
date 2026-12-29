// Track the latest measured camera transform in display space. Do not
// extrapolate, accumulate steps or animate across large relocation jumps.
export function canFollow(p) {
  return (
    !!p &&
    [p.x, p.y, p.z, p.yaw, p.tilt].every(Number.isFinite) &&
    Math.abs(p.tilt) <= 1.571 &&
    Math.abs(p.y) < 100
  )
}

const rotation = (a, b) => Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw))
const distance = (a, b) => Math.hypot(b.x - a.x, b.z - a.z, b.y - a.y)

// Compare with the last accepted target, so deliberate sub-threshold
// steps accumulate. This only affects the viewer's perspective camera.
export function steadyCamera(a, b) {
  return (
    canFollow(a) &&
    canFollow(b) &&
    (a.seg ?? 0) === (b.seg ?? 0) &&
    distance(a, b) < 0.002 &&
    Math.hypot(rotation(a, b), b.tilt - a.tilt) < 0.0015
  )
}

export function cameraMotion(from, to, milliseconds) {
  if (
    !canFollow(from) ||
    !canFollow(to) ||
    (from.seg ?? 0) !== (to.seg ?? 0) ||
    milliseconds <= 0 ||
    milliseconds > 1100
  )
    return null
  const turn = rotation(from, to)
  const travel = distance(from, to)
  if (Math.abs(turn) > Math.PI / 2 || travel > 1.6) return null
  // Draw small corrections directly at full resolution. Repeatedly
  // animating them would keep a stationary scan in the motion mesh.
  if (travel < 0.006 && Math.hypot(turn, to.tilt - from.tilt) < 0.004) return null
  const duration = Math.min(380, Math.max(90, milliseconds))
  return (elapsed) => {
    if (elapsed >= duration) return to
    const t = Math.max(0, elapsed / duration)
    return {
      ...(to.seg ? { seg: to.seg } : {}),
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      z: from.z + (to.z - from.z) * t,
      tilt: from.tilt + (to.tilt - from.tilt) * t,
      yaw: from.yaw + turn * t,
    }
  }
}
