import { advance, area, corner, move, sight } from './survey.js'

const gap = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))

// Core Motion reports m/s². Project user acceleration onto the gravity axis
// so that turning the phone in place does not count as a step.
export function vertical({ acceleration: a, accelerationIncludingGravity: g }) {
  if (!a || !g) return null
  const x = g.x - a.x,
    y = g.y - a.y,
    z = g.z - a.z
  const size = Math.hypot(x, y, z)
  if (!(size > 7 && size < 12)) return null
  const result = -(x * a.x + y * a.y + z * a.z) / size
  return Number.isFinite(result) ? result : null
}

export function tracker(stride = 0.72) {
  const path = [{ x: 0, z: 0 }],
    history = []
  let base,
    filtered = 0,
    trough = -Infinity,
    lastStep = -Infinity,
    applied = 0,
    iosSteps = 0
  const state = {
    path,
    yaw: 0,
    aim: null,
    signal: 0,
    at: 0,
    source: 'Waiting for motion',
    samples: 0,
    iosSteps: 0,
  }
  function reconcile(now) {
    if (!history.length) return
    // At startup the pedometer may deliver multiple steps at once. Only fill
    // missing steps. Never add the two sensors' totals together.
    const delta = iosSteps - applied
    if (delta > 0) {
      path.push(...move(path.at(-1), history, delta, now, stride))
      applied = path.length - 1
      lastStep = now
      state.source = 'iPhone pedometer'
    }
  }
  return {
    state,
    pedometer(total, now) {
      if (!Number.isSafeInteger(total) || total < iosSteps || total - iosSteps > 120) return
      state.iosSteps = iosSteps = total
      reconcile(now)
    },
    motion(event, now) {
      const r = event.rotation
      if (!r || ![r.alpha, r.beta, r.gamma].every(Number.isFinite)) return
      base ??= r.alpha
      const aim = sight(r, base)
      // Use camera bearing near vertical, since iOS yaw can jump by π at that pitch.
      const yaw = wrap(r.beta > 0.65 ? aim.cameraYaw : aim.yaw)
      state.yaw = yaw
      state.aim = aim
      state.at = now
      state.samples++
      history.push({ yaw, at: now })
      while (history.length && history[0].at < now - 15000) history.shift()
      reconcile(now)
      const up = vertical(event)
      if (up === null) return
      filtered = 0.4 * filtered + 0.6 * up
      state.signal = Math.max(Math.abs(filtered), state.signal * 0.88)
      if (filtered < -0.48) trough = now
      if (filtered > 0.62 && now - trough < 580 && now - lastStep >= 310) {
        lastStep = now
        trough = -Infinity
        path.push(advance(path.at(-1), yaw, stride))
        applied++
        state.source = 'Motion estimate'
      }
    },
  }
}

// Keep a bounded number of meaningful turns in a measured outline.
export function outline(points) {
  if (points.length < 3) return []
  const out = points.filter((p, i) => !i || gap(p, points[i - 1]) > 0.06)
  if (out.length > 3 && gap(out[0], out.at(-1)) < 0.35) out.pop()
  while (out.length > 3) {
    let cost = Infinity,
      index = 0
    out.forEach((p, i) => {
      const a = out[(i + out.length - 1) % out.length],
        b = out[(i + 1) % out.length]
      const loss = area([a, p, b])
      if (loss < cost) {
        cost = loss
        index = i
      }
    })
    if (out.length <= 16 && cost > 0.09) break
    out.splice(index, 1)
  }
  return area(out) >= 0.8 ? out : []
}

// Aim the lens where the wall meets the floor and turn in place. One
// median distance per 10-degree sector rejects brief changes in pitch.
export function sweep(height = 1.35) {
  const bins = new Map()
  return {
    read(position, aim) {
      const p = corner(position, aim, height)
      if (!p) return { valid: false }
      const k = ((Math.round((aim.cameraYaw * 18) / Math.PI) % 36) + 36) % 36
      const bin = bins.get(k) || []
      bin.push(p)
      if (bin.length > 11) bin.shift()
      bins.set(k, bin)
      return { valid: true, distance: gap(p, position) }
    },
    result() {
      const sectors = [...bins.entries()].filter(([, p]) => p.length >= 2).sort(([a], [b]) => a - b)
      let largest = 0,
        split = 0
      sectors.forEach(([k], i) => {
        const next = (i + 1) % sectors.length
        const gap = (sectors[next][0] - k + 36) % 36
        if (gap > largest) {
          largest = gap
          split = next
        }
      })
      const ordered = sectors.slice(split).concat(sectors.slice(0, split))
      const points = ordered.map(([, ps]) => {
        const median = (k) => ps.map((p) => p[k]).sort((a, b) => a - b)[Math.floor(ps.length / 2)]
        return { x: median('x'), z: median('z') }
      })
      const room = outline(points)
      return {
        points,
        room,
        percent: Math.round((points.length * 100) / 36),
        ready: points.length >= 30 && largest <= 4 && room.length >= 3,
      }
    },
  }
}
