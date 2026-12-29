import base64 from 'base64-js'

// Keep only the calibrated depth of this walk in memory. Each tile is
// tied to its own shutter, even if another view later occupies its slot.
export function grid(frame) {
  const { w, h, mm, k, m } = frame || {}
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 10 || h < 10 || w * h > 8000 ||
      k?.length !== 4 || m?.length !== 16 || !m.every(Number.isFinite) ||
      !k.every(Number.isFinite) || k[0] <= 0 || k[1] <= 0 ||
      typeof mm !== 'string' || mm.length > 22000) return null
  const data = base64.toByteArray(mm)
  if (data.length !== 2 * w * h) return null
  return { w, h, k, m, data }
}
function range(data, i) {
  const mm = data[2 * i] + 256 * data[2 * i + 1]
  return mm >= 200 && mm <= 6000 ? mm : 0
}

// Transform an observed world point into the earlier sensor's coordinates.
// A newly visible background behind a foreground edge counts as new detail.
function measured({ m, k, w, h, data }, x, y, z) {
  x -= m[12]
  y -= m[13]
  z -= m[14]
  const d = -(m[8] * x + m[9] * y + m[10] * z)
  if (d <= 0) return false
  const u = Math.floor(k[2] + (m[0] * x + m[1] * y + m[2] * z) * k[0] / d)
  const v = Math.floor(k[3] - (m[4] * x + m[5] * y + m[6] * z) * k[1] / d)
  if (u < 0 || v < 0 || u >= w || v >= h) return false
  const mm = range(data, v * w + u)
  return !!mm && Math.abs(mm - d * 1000) < 35 + d * 40
}

// Inspect the middle of the actual camera frame. Isolated missing rays
// are common, so require a patch of connected new readings. The result
// selects a real second capture and never manufactures missing pixels.
export function checkGap(current, previous, manual) {
  if (!current || !previous.length) return 'depth'
  const { w, h, k, m, data } = current
  const marginX = Math.floor(w * 0.2), marginY = Math.floor(h * 0.2)
  const fresh = new Uint8Array(w * h)
  // Overlapping 14 x 14 windows keep a patch on a bin boundary together.
  const columns = Math.ceil(w / 7) + 1
  const patches = new Uint8Array(columns * (Math.ceil(h / 7) + 1))
  let center = 0, joined = 0, largest = 0
  for (let v = marginY; v < h - marginY; v++) {
    for (let u = marginX; u < w - marginX; u++) {
      const i = v * w + u
      const mm = range(data, i)
      if (!mm) continue
      if (Math.abs(u + 0.5 - w / 2) < w * 0.09 && Math.abs(v + 0.5 - h / 2) < h * 0.09) center++
      const d = mm / 1000
      const a = (u + 0.5 - k[2]) * d / k[0]
      const b = (k[3] - v - 0.5) * d / k[1]
      const x = m[0] * a + m[4] * b - m[8] * d + m[12]
      const y = m[1] * a + m[5] * b - m[9] * d + m[13]
      const z = m[2] * a + m[6] * b - m[10] * d + m[14]
      let seen = false
      for (let n = 0; n < previous.length; n++)
        if (measured(previous[n], x, y, z)) {
          seen = true
          break
        }
      if (seen) continue
      fresh[i] = 1
      if (fresh[i - 1] && fresh[i - w] && fresh[i - w - 1]) {
        const limit = Math.max(55, mm * 0.05)
        if (Math.abs(mm - range(data, i - 1)) < limit &&
            Math.abs(mm - range(data, i - w)) < limit &&
            Math.abs(mm - range(data, i - w - 1)) < limit) {
          joined++
          const j = Math.floor(v / 7) * columns + Math.floor(u / 7)
          largest = Math.max(largest, ++patches[j], ++patches[j + 1],
            ++patches[j + columns], ++patches[j + columns + 1])
        }
      }
    }
  }
  if (center < Math.max(3, w * h * 0.003)) return 'depth'
  return largest >= 6 && (manual || joined >= 24) ? 'new' : 'covered'
}

export function gapSurvey(s, clock) {
  const grids = new WeakMap()
  let hold, request
  function note(text) {
    s.rescanHint = text
    s.rescanUntil = clock() + 3200
    s.rescanning = false
  }
  function nearby(p) {
    const matches = []
    for (const tile of s.surfaces) {
      const known = grids.get(tile)
      if (!known || tile.zone !== p.zone) continue
      const distance = Math.hypot(p.x - tile.x, p.y - tile.y, p.z - tile.z)
      const angle = Math.cos(p.yaw - tile.yaw) * Math.cos(p.tilt) * Math.cos(tile.tilt) +
        Math.sin(p.tilt) * Math.sin(tile.tilt)
      if (distance < 1.5 && angle > 0.45) matches.push({ known, score: distance + 2 * (1 - angle) })
    }
    return matches.sort((a, b) => a.score - b.score).slice(0, 10).map((v) => v.known)
  }
  const steady = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 0.06 &&
    Math.cos(a.yaw - b.yaw) > 0.998 && Math.abs(a.tilt - b.tilt) < 0.06
  return {
    remember(tile, depth) {
      const sample = grid(depth)
      if (sample) grids.set(tile, sample)
      hold = null
    },
    request() {
      if (s.rescanning || s.lookup || !s.native || !s.ready || !s.nativePose || s.lost || s.naming) return
      request = { pose: { ...s.nativePose }, zone: s.zone, epoch: s.trackingEpoch, at: clock() }
      s.rescanning = true
    },
    cancel() {
      request = hold = null
      s.rescanning = false
      s.rescanUntil = 0
    },
    check(p, duplicate, full) {
      const now = clock()
      if (request && (now - request.at > 2600 || request.epoch !== s.trackingEpoch ||
          request.zone !== p.zone || !steady(request.pose, p) || s.lost || s.naming || full)) {
        request = null
        note(full ? '3D full. Save this walk.' : 'Aim at the gap and hold still. Tap Rescan again.')
      }
      if (full || s.lost || !s.ready || s.naming || !s.depthReady || s.speed > 0.22 || s.angularSpeed > 14) {
        hold = null
        return
      }
      if (request) {
        const target = request
        request = null
        hold = { ...target, checked: true }
        return { ...target, manual: true }
      }
      if (!duplicate) {
        hold = null
        return
      }
      if (!hold || hold.zone !== p.zone || hold.epoch !== s.trackingEpoch || !steady(hold.pose, p)) {
        hold = { pose: { ...p }, zone: p.zone, epoch: s.trackingEpoch, at: now }
        return
      }
      if (!hold.checked && now - hold.at >= 650) {
        hold.checked = true
        return hold
      }
    },
    inspect(probe, pose, depth) {
      if (probe.zone !== pose.zone || !steady(probe.pose, pose)) return 'moved'
      return checkGap(grid(depth), nearby(pose), probe.manual)
    },
    finish(probe, result) {
      if (result === 'added' && !request) note('New surface added. Check the gap in 3D.')
      else if (probe?.manual) note({
        depth: 'No clear depth at the center. Try a side angle and aim at the gap.',
        covered: 'No new detail. Step sideways and aim back at the gap.',
        moved: 'Aim at the gap and hold still. Tap Rescan again.',
        failed: 'Rescan interrupted. Check the Mac connection and try again.',
      }[result])
    },
  }
}
