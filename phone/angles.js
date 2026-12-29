// A missed view can be caused by occlusion. Try either side of the original
// bearing while the user stays in place. This is guidance only. It never
// supplies a room, a map bearing or coordinates to the position estimator.
const angles = [0, 20, -20]
const degrees = (r) => (Math.atan2(Math.sin(r), Math.cos(r)) * 180) / Math.PI
const complete = (p) => p && [p.x, p.z, p.yaw].every(Number.isFinite)
const moved = (a, b) => Math.hypot(a.x - b.x, a.z - b.z) > 0.45
const delta = (guide, p) => angles[guide.stage] - degrees(p.yaw - guide.origin.yaw)
const retry = (reason) => ['low-detail', 'ambiguous', 'unfamiliar', 'checking'].includes(reason)

// A LiDAR scan can contain deliberate sweeps of the floor and ceiling.
// Aim toward common room views, ignoring those extreme tilts. ARKit's
// positive camera tilt points down. The prompt is relative to gravity.
function recordedTilt(views) {
  const values = views
    .filter((v) => v.depth && Number.isFinite(v.tilt) && Math.abs(v.tilt) <= 0.52)
    .map((v) => v.tilt)
  if (values.length < 2) return
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  if (values.some((a) => Math.abs(a - mean) < 0.14)) return mean
}
const tiltGap = (target, pose) => degrees(target - pose.tilt)
const far = (a, b) => Math.abs(degrees(a.yaw - b.yaw)) > 55 || moved(a, b)

export function nextAngle(guide, pose, reason, views = []) {
  if (!complete(pose) || !retry(reason)) return null
  if (!guide || far(pose, guide.origin)) guide = { origin: pose, stage: 0, attempts: 0 }
  if (guide.stage === angles.length) return guide
  if (guide.target !== undefined) {
    // Respect a possible match immediately. A user who keeps the
    // current pitch can still try the horizontal sweep after four looks.
    if (
      reason === 'checking' ||
      !Number.isFinite(pose.tilt) ||
      Math.abs(Math.round(tiltGap(guide.target, pose))) <= 5
    )
      return { origin: pose, stage: 0, attempts: 1, leveled: true }
    if (guide.attempts < 3) return { ...guide, attempts: guide.attempts + 1 }
    return { origin: pose, stage: 1, attempts: 0, leveled: true }
  }
  if (Math.abs(delta(guide, pose)) > 6) {
    // A user may already be turning before the first instruction.
    if (!guide.stage) return { ...guide, origin: pose, attempts: 1 }
    return { ...guide, attempts: 0 }
  }
  if (reason === 'checking') return { ...guide, attempts: 1 }
  if (guide.attempts === 0) return { ...guide, attempts: 1 }
  if (!guide.stage && !guide.leveled && Number.isFinite(pose.tilt)) {
    const target = recordedTilt(views)
    if (target !== undefined && Math.abs(tiltGap(target, pose)) > 12)
      return { ...guide, target, attempts: 0 }
  }
  return { ...guide, attempts: 0, stage: guide.stage + 1 }
}

export function guidanceAngles({ lookup, native, lost, fix, search, reason, nativePose: p }) {
  if (!lookup || !native || lost || fix || !search || !complete(p) || !retry(reason) || far(search.origin, p))
    return {}
  if (reason === 'checking') return { turn: 0 }
  if (search.target !== undefined) {
    if (!Number.isFinite(p.tilt) || Math.abs(p.tilt) > 1.571) return {}
    const tiltBy = Math.round(tiltGap(search.target, p))
    return Math.abs(tiltBy) <= 5 ? { turn: 0 } : { tiltBy }
  }
  if (!search.stage) return { turn: 0 }
  if (search.stage === angles.length) return {}
  const turn = delta(search, p)
  return { turn: Math.abs(turn) <= 6 ? 0 : Math.round(turn) }
}

export function turnRemaining(state) {
  return guidanceAngles(state).turn
}

export function turnHint(turn, tiltBy) {
  if (Number.isInteger(tiltBy) && tiltBy)
    return 'Stay in place. Tilt the phone ' + Math.abs(tiltBy) + '° ' + (tiltBy > 0 ? 'down' : 'up') + ' slowly.'
  if (!Number.isInteger(turn)) return ''
  if (!turn) return 'Hold still while we check this angle.'
  return (
    'Stay in place. Turn the phone ' + Math.abs(turn) + '° ' + (turn > 0 ? 'right' : 'left') + ' slowly.'
  )
}
