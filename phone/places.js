import { mapCapacity } from './capacity.js'
import { viewCoverage } from './scan-coverage.js'
import { guidanceAngles } from './angles.js'
import { blockedTransfer, displayPath, doorsFor, doorwayZones } from './passages.js'
import { roomAt } from './polygon.js'
import { combineFits, sharedHeight } from './alignment.js'

const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
export const angularGap = (x, y) => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y)))
export function shouldCapture(views, p, yaw, zone, tilt = 0) {
  if (views.length >= mapCapacity) return false
  return !views.some(
    (v) =>
      v.zone === zone &&
      distance(v, p) < 1.1 &&
      angularGap(v.yaw, yaw) < 0.56 &&
      Math.abs((v.tilt ?? 0) - tilt) < 0.36,
  )
}
export function saveFrame(views, frame) {
  if (views.length >= mapCapacity) return false
  views.push(frame)
  return true
}
// Two views from one shutter are still a single observation. Even when the
// depth estimates coincide, require another shutter before showing a dot.
function atThreshold(map, a, b, point) {
  if (
    !map?.rooms ||
    !map.zones ||
    !a ||
    !b ||
    a.zone === b.zone ||
    map.zones[roomAt(map.rooms, a)] !== a.zone ||
    map.zones[roomAt(map.rooms, b)] !== b.zone ||
    distance(point, a) > 1.25 ||
    distance(point, b) > 1.25
  )
    return false
  const zones = doorwayZones(map, point)
  return zones.size === 2 && zones.has(a.zone) && zones.has(b.zone)
}

function thresholdView(views, map, pose, matches) {
  if (!pose || matches?.length !== 2) return
  const [a, b] = matches
  const left = a?.adjusted,
    right = b?.adjusted
  if (
    !(left?.support >= 16 && right?.support >= 16) ||
    ![pose.x, pose.z, pose.yaw, left.x, left.z, right.x, right.z, left.rotation, right.rotation].every(
      Number.isFinite,
    ) ||
    angularGap(left.rotation, right.rotation) > 0.08 ||
    distance(left, right) > 0.12
  )
    return
  const x = (left.x + right.x) / 2,
    z = (left.z + right.z) / 2
  if (!atThreshold(map, views[a.index], views[b.index], { x, z })) return
  const y = sharedHeight(left, right)
  if (y === null) return
  return { ...a, otherIndex: b.index, adjusted: { ...left, x, y, z } }
}

// Two independent captures must agree spatially. A miss immediately clears
// the estimate. A previous walk endpoint is never a fallback.
export function confirm(views, previous, match, pose, map) {
  if (match.reason === 'ambiguous' && match.threshold)
    match = thresholdView(views, map, pose, match.threshold) || match
  const ref = views[match.index]
  if (!ref || match.reason) return { reason: match.reason || 'unfamiliar' }
  const candidate = { index: match.index, inliers: match.inliers, adjusted: match.adjusted, pose }
  if (match.otherIndex !== undefined) candidate.otherIndex = match.otherIndex
  const first = previous && views[previous.index]
  if (!first || distance(first, ref) > 1.75) return { candidate, reason: 'checking' }
  const index = previous.inliers > match.inliers ? previous.index : match.index
  const best = views[index]
  if (previous.adjusted && candidate.adjusted) {
    const across =
      first.zone !== ref.zone || previous.otherIndex !== undefined || candidate.otherIndex !== undefined
    const aligned = combineFits(previous, candidate, across)
    if (!aligned || distance(aligned, best) >= 2.5) return { candidate, reason: 'checking' }
    if (across) {
      if (
        !Number.isFinite(aligned.rotation) ||
        !(previous.adjusted.support >= 12 && candidate.adjusted.support >= 12) ||
        (first.zone !== ref.zone && !atThreshold(map, first, ref, aligned)) ||
        (previous.otherIndex !== undefined &&
          !atThreshold(map, first, views[previous.otherIndex], aligned)) ||
        (candidate.otherIndex !== undefined &&
          !atThreshold(map, ref, views[candidate.otherIndex], aligned))
      )
        return { candidate, reason: 'checking' }
    }
    // Agreement on the same saved landmark does not by itself show the
    // user can see it across the partition into the neighboring room.
    if (!across && blockedTransfer(map, first, aligned) && blockedTransfer(map, ref, aligned))
      return { reason: 'boundary' }
    const zone =
      map?.zones?.[roomAt(map.rooms || [], aligned)] ?? (map?.zones?.includes(best.zone) ? 0 : best.zone)
    return { candidate, fix: { yaw: best.yaw, ...aligned, index, zone, aligned: true } }
  }
  // One image-only match must not snap a measured fix back to the
  // reference camera. Wait for a second result of the same kind.
  if (ref.zone !== first.zone || previous.adjusted || candidate.adjusted)
    return { candidate, reason: 'checking' }
  if (previous.pose && pose && distance(previous.pose, pose) > 0.45)
    return { candidate, reason: 'checking' }
  return { candidate, fix: { x: best.x, z: best.z, yaw: best.yaw, index, zone: best.zone } }
}
export const locateHints = {
  'low-detail': 'Aim at a doorway, shelves or furniture in good light.',
  unfamiliar: 'No match yet. Slowly turn toward a view you mapped.',
  ambiguous: 'Include a doorway and nearby furniture in the same view.',
  boundary: 'The estimate crosses a mapped wall. Face a nearby doorway or another landmark.',
  checking: 'Possible match. Hold still for a second view.',
  upgrade: 'Update the Mac hub to use this larger map.',
  expired: 'Refreshing the map on your Mac…',
  offline: 'Mac unavailable. Check Wi-Fi and the latest pairing QR.',
  busy: 'Hold the phone still and face across the room.',
  slow: 'The Mac took too long. Stay still while we retry.',
  depth: 'Waiting for LiDAR. Hold still facing nearby furniture.',
  camera: 'Could not read the camera. Hold still or close and reopen the scan.',
}
export function markArea(s, label) {
  const name = label?.trim().replace(/\s+/g, ' ').slice(0, 32)
  if (!name) return
  let zone = s.names.findIndex((n) => n.toLowerCase() === name.toLowerCase())
  if (zone === -1) {
    if (s.names.length >= 40) return
    zone = s.names.push(name) - 1
  }
  const p = s.path.at(-1)
  for (const view of s.views) if (distance(view, p) < 0.85) view.zone = zone
  for (const obs of s.observations || []) if (distance(obs, p) < 0.85) obs.zone = zone
  s.zone = zone
}
// A closest-view result has no reliable current viewing direction.
export function liveLens(data, lookup, fix) {
  const p = data.nativePose
  if (
    !data.native ||
    data.lost ||
    !p ||
    ![p.y, p.tilt].every(Number.isFinite) ||
    (lookup && !(fix?.aligned && Number.isFinite(fix.rotation) && Number.isFinite(fix.yaw)))
  )
    return
  const y = lookup ? (fix.y ?? p.y) : p.y
  if (!Number.isFinite(y) || Math.abs(y) >= 100) return
  return { y, tilt: p.tilt }
}
export function mapContext(data, lookup = false, fix = null, reason = '') {
  const pos = (p) => ({ x: +p.x.toFixed(2), z: +p.z.toFixed(2) })
  return {
    lookup,
    reason,
    match: fix?.index ?? -1,
    ...(lookup && fix && Number.isSafeInteger(data.fixAt) ? { fixAt: data.fixAt } : {}),
    lens: liveLens(data, lookup, fix),
    ...(!lookup && data.native && data.nativePose && !data.lost
      ? { surfaceCue: viewCoverage(data).cue }
      : {}),
    ...(lookup && !fix ? guidanceAngles(data) : {}),
    aligned: !!fix?.aligned,
    ...(Number.isFinite(fix?.rotation) && Number.isFinite(fix?.yaw) ? { heading: fix.yaw } : {}),
    names: data.names || [],
    guess: lookup && !fix ? (data.guess ?? null) : null,
    zones: data.zones || [],
    doors: doorsFor(data),
    doorsResolved: true,
    cells: data.cells || [],
    capacity: data.capacity ?? mapCapacity,
    model: data.native ? (data.depthReady || data.surfaces?.length ? 'depth' : 'camera') : 'motion',
    faces: data.faces || 0,
    progress: data.draft?.percent || 0,
    corners: data.draft?.corners.length || 0,
    views: data.views.map(({ x, z, zone, y, yaw, tilt }) => ({
      ...pos({ x, z }),
      zone,
      ...(Number.isFinite(yaw) ? { y, yaw, tilt } : {}),
    })),
    path: displayPath(data.path).map((p) => ({ ...pos(p), ...(p.seg ? { seg: p.seg } : {}) })),
    latency: (data.latency || []).slice(-120).map((p) => ({ ...pos(p), ms: p.ms })),
  }
}
