import { rectangularWalls } from './wall-fit.js'
import { outline } from './tracking.js'
import { contains, updateRoom } from './spatial.js'
import { validOutline } from './edits.js'
import { area } from './survey.js'

const sectors = 36
const turn = 2 * Math.PI
const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)

// Only collect measured returns in the mid-height band of the scan. A bearing
// needs multiple frames. Never invent the far side of a room from one wall.
export function roomSweep(center) {
  const bins = Array.from({ length: sectors }, () => [])
  return {
    add(samples) {
      const frame = Array.from({ length: sectors }, () => [])
      for (const [x, z] of samples) {
        const d = gap({ x, z }, center)
        if (!Number.isFinite(d) || d < 0.35 || d > 8) continue
        const theta = Math.atan2(z - center.z, x - center.x)
        frame[(Math.round((theta * sectors) / turn) + sectors) % sectors].push({ x, z, d })
      }
      frame.forEach((row, i) => {
        if (row.length < 2) return
        const bin = bins[i]
        bin.push(row.sort((a, b) => a.d - b.d)[Math.floor(0.8 * row.length)])
        if (bin.length > 12) bin.shift()
      })
      const points = [],
        runs = []
      let previous = -2
      let missing = 0,
        run = 0
      for (let i = 0; i < 2 * sectors; i++) {
        const bin = bins[i % sectors]
        if (bin.length < 2) {
          missing = Math.max(missing, ++run)
          continue
        }
        run = 0
        if (i >= sectors) continue
        // Keep the bearing of the actual return. Moving it to the middle
        // of a ten-degree sector can displace a four-meter wall by 35 cm.
        const { x, z } = bin.slice().sort((a, b) => a.d - b.d)[Math.floor(bin.length / 2)]
        const p = { x, z }
        points.push(p)
        if (i !== previous + 1) runs.push([])
        runs.at(-1).push(p)
        previous = i
      }
      if (runs.length && bins[0].length >= 2 && bins.at(-1).length >= 2) runs.at(-1).push(points[0])
      const covered = points.length >= 31 && missing <= 3
      const walls = covered && rectangularWalls(points, center)
      // With no four-wall support, wait for the last part of the turn
      // before simplifying. Closing early can cut off an alcove.
      const poly = walls || (points.length >= 35 ? outline(points) : [])
      return {
        percent: Math.round((100 * points.length) / sectors),
        edge: points,
        runs,
        covered: bins.map((_, k) => bins[(k + 27) % sectors].length >= 2),
        polygon: validOutline(poly) && contains(poly, center) ? poly : null,
      }
    },
  }
}

export function roomDraft(s, name = '', manual = false) {
  s.draft = {
    name,
    manual,
    corners: [],
    percent: 0,
    edge: [],
    polygon: null,
  }
  return s.draft
}
export function pinCorner(s, point) {
  const corners = s.draft.corners
  if (!point || ![point.x, point.z].every(Number.isFinite))
    return 'No depth at the crosshair. Move closer or use your position.'
  if (corners.length >= 16) return 'Finish this outline before starting another.'
  if (corners.some((p) => gap(p, point) < 0.14))
    return 'Corner already marked. Use Finish room to close the outline.'
  corners.push({ x: point.x, z: point.z })
  return ''
}
export function finishRoom(s) {
  const d = s.draft
  if (!d || s.rooms.length >= 16) return 'This map is full. Save it before starting a new one.'
  const poly = d.manual ? d.corners : d.polygon
  if (!poly || !validOutline(poly))
    return d.manual
      ? 'Mark at least three corners in order without crossing walls.'
      : 'Keep turning until the outline closes.'
  const name = d.name || 'Room ' + (s.rooms.length + 1)
  const zone = s.names.length
  if (zone >= 40) return 'This map has too many labels.'
  s.names.push(name)
  s.zone = zone
  updateRoom(s, poly.slice(), 'measured-' + s.rooms.length)
  s.lastRoom = { at: Date.now(), name, area: area(poly), method: d.manual ? 'corners' : 'sweep' }
  s.draft = null
  return ''
}

export function measureRoom(s, e) {
  if (!s.arStarted || s.lookup || s.lost) return
  if (s.draft === undefined) roomDraft(s)
  const d = s.draft
  if (!d || d.manual || !e.edges?.length) return
  d.sweep ??= roomSweep({ x: e.x, z: e.z })
  Object.assign(d, d.sweep.add(e.edges))
  if (d.polygon && !s.naming) finishRoom(s)
}

// The sweep samples angles from +X. The screen compass uses a clockwise
// bearing starting at -Z, matching the camera yaw and the floor-plan arrow.
export function sweepHint(draft, yaw) {
  if (!draft?.covered || draft.percent < 35)
    return 'Turn slowly in place to scan the walls, or tap Pin corners.'
  if (draft.covered.every(Boolean)) return 'No clear outline. Use Pin corners to finish this room.'
  const current = ((Math.round((yaw * sectors) / turn) % sectors) + sectors) % sectors
  for (let i = 0; i <= sectors / 2; i++) {
    const right = !draft.covered[(current + i) % sectors]
    const left = !draft.covered[(current - i + sectors) % sectors]
    if (!right && !left) continue
    if (i <= 1) return 'Hold steady on the wall ahead until the amber marks turn green.'
    return 'Turn ' + (right ? 'right' : 'left') + ' toward the amber marks. Keep the phone level.'
  }
}
