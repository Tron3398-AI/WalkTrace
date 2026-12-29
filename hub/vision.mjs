import { mapCapacity, referenceBatch, repairBatch } from '../phone/capacity.js'
// Place recognition on the paired computer. Only compact keypoints are returned.
// The JPEG is decoded in memory and never written to a file.
import { decodeImage, reconstructPixels, depthEvidence, depthReader } from './geometry.mjs'
import { roomFusion } from './fusion.mjs'
import { consistentScene } from './support.mjs'
import { hasNearbyDepth, localRadius } from '../phone/depth-area.js'
import opencv from '@techstark/opencv-js'
const cv = await opencv
const orb = new cv.ORB()
const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false)
const MAX = 320,
  ROW = 36
export function features(photo) {
  return extract(decodeImage(photo))
}
// Keep the saved library at its original scale. A second extraction can
// find other corners without a second photo. At 624 px the next level
// of the ORB pyramid matches the 520 px saved scale.
export function locatePhoto(photo, refs, depth) {
  const image = decodeImage(photo)
  const primary = extract(image)
  const retry =
    depth && Math.max(image.width, image.height) > 520 ? () => extract(image, 624) : null
  return matchScene(primary, refs, depth, retry)
}
function extract({ data, width: w, height: h }, longest = 520) {
  const scale = Math.min(1, longest / Math.max(w, h))
  const width = Math.round(w * scale),
    height = Math.round(h * scale)
  if (Math.min(width, height) < 120) return null
  const gray = new cv.Mat(height, width, cv.CV_8UC1)
  const mask = new cv.Mat(),
    kp = new cv.KeyPointVector(),
    desc = new cv.Mat()
  try {
    const pixels = gray.data
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const j = 4 * (Math.floor(((y + 0.5) * h) / height) * w + Math.floor(((x + 0.5) * w) / width))
        pixels[y * width + x] = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2]) >> 8
      }
    orb.detectAndCompute(gray, mask, kp, desc)
    const rows = [],
      taken = new Set()
    for (let i = 0; i < kp.size(); i++) {
      const { pt } = kp.get(i)
      const cell = Math.floor(pt.x / 7) + 128 * Math.floor(pt.y / 7)
      if (taken.has(cell)) continue
      taken.add(cell)
      rows.push({
        i,
        x: Math.round(((pt.x + 0.5) * 1000) / width),
        y: Math.round(((pt.y + 0.5) * 1000) / height),
      })
      if (rows.length === MAX) break
    }
    if (rows.length < 32) return null
    const encoded = Buffer.alloc(rows.length * ROW)
    const raw = desc.data
    rows.forEach(({ i, x, y }, j) => {
      encoded.writeUInt16LE(x, j * ROW)
      encoded.writeUInt16LE(y, j * ROW + 2)
      encoded.set(raw.subarray(i * 32, i * 32 + 32), j * ROW + 4)
    })
    return encoded.toString('base64')
  } finally {
    gray.delete()
    mask.delete()
    kp.delete()
    desc.delete()
  }
}
function load(encoded) {
  if (typeof encoded !== 'string' || encoded.length > (MAX * ROW * 4) / 3)
    throw Error('Invalid reference')
  const raw = Buffer.from(encoded, 'base64')
  const count = raw.length / ROW
  if (!Number.isInteger(count) || count < 32 || count > MAX) throw Error('Invalid keypoints')
  const xy = [],
    data = new Uint8Array(count * 32)
  for (let i = 0; i < count; i++) {
    const x = raw.readUInt16LE(i * ROW),
      y = raw.readUInt16LE(i * ROW + 2)
    if (x > 1000 || y > 1000) throw Error('Invalid coordinates')
    xy.push({ x, y })
    data.set(raw.subarray(i * ROW + 4, i * ROW + ROW), i * 32)
  }
  return { xy, desc: cv.matFromArray(count, 32, cv.CV_8U, data) }
}
// Four distinct points determine a homography. Size the RANSAC search for
// the weakest support the image test could accept. When only 10 of 11 pairs
// may qualify, most draws already include four genuine matches. The floor
// leaves room for degenerate configurations such as nearly collinear marks.
function fitIterations(count, minimum) {
  let success = 1
  for (let i = 0; i < 4; i++) success *= (minimum - i) / (count - i)
  return Math.max(32, Math.min(400, Math.ceil(Math.log(0.001) / Math.log1p(-success))))
}

// Check descriptor uniqueness and require a common geometric transform.
// A small logo or a repetitive strip of trim is insufficient evidence.
function compare(q, ref, { raw = false, collect, extra } = {}) {
  const pairs = new cv.DMatchVectorVector()
  const unique = new Map()
  const tentative = extra && new Map()
  try {
    matcher.knnMatch(q.desc, ref.desc, pairs, 2)
    for (let i = 0; i < pairs.size(); i++) {
      const neighbors = pairs.get(i)
      try {
        if (neighbors.size() < 2) continue
        const best = neighbors.get(0)
        if (best.distance > 64) continue
        const second = neighbors.get(1).distance
        let pool = unique
        if (best.distance >= 0.79 * second) {
          // A similar runner-up rules out an image vote. Keep a close
          // descriptor only for a later two-way check with paired depth.
          if (!tentative || best.distance > 48 || best.distance >= 0.9 * second) continue
          pool = tentative
        }
        if ((pool.get(best.trainIdx)?.distance ?? Infinity) > best.distance)
          pool.set(best.trainIdx, best)
      } finally {
        neighbors.delete()
      }
    }
  } finally {
    pairs.delete()
  }
  if (raw || (collect && unique.size >= 10)) {
    const coordinates = (hit) => {
      const a = q.xy[hit.queryIdx],
        b = ref.xy[hit.trainIdx]
      return [a.x / 1000, a.y / 1000, b.x / 1000, b.y / 1000]
    }
    const matches = [...unique.values()].map(coordinates)
    if (tentative)
      for (const [id, hit] of tentative) if (!unique.has(id)) extra.push(coordinates(hit))
    if (raw) return matches
    collect(matches)
  }
  const minimum = Math.max(10, Math.ceil(0.43 * unique.size))
  if (unique.size < minimum) return null
  const src = [],
    dest = []
  for (const hit of unique.values()) {
    const a = q.xy[hit.queryIdx],
      b = ref.xy[hit.trainIdx]
    src.push(a.x, a.y)
    dest.push(b.x, b.y)
  }
  const a = cv.matFromArray(unique.size, 1, cv.CV_32FC2, src)
  const b = cv.matFromArray(unique.size, 1, cv.CV_32FC2, dest)
  const mask = new cv.Mat()
  let h
  try {
    h = cv.findHomography(a, b, cv.RANSAC, 24, mask, fitIterations(unique.size, minimum), 0.995)
    if (h.empty()) return null
    const m = h.data64F
    // Check image center and local scale so a far-away detail cannot dominate.
    const d = m[6] * 500 + m[7] * 500 + m[8]
    const u = (m[0] * 500 + m[1] * 500 + m[2]) / d,
      v = (m[3] * 500 + m[4] * 500 + m[5]) / d
    const ratio =
      ((m[0] - u * m[6]) * (m[4] - v * m[7]) - (m[1] - u * m[7]) * (m[3] - v * m[6])) / (d * d)
    if (!(ratio > 0.34 && ratio < 2.95 && u > 60 && u < 940 && v > 60 && v < 940)) return null
    const xs = [],
      ys = [],
      tiles = new Set()
    let n = 0
    for (let i = 0; i < unique.size; i++)
      if (mask.data[i]) {
        const x = src[2 * i],
          y = src[2 * i + 1]
        tiles.add(Math.floor(x / 250) + 4 * Math.floor(y / 250))
        xs.push(x)
        ys.push(y)
        n++
      }
    if (
      n < minimum ||
      tiles.size < 3 ||
      Math.max(...xs) - Math.min(...xs) < 210 ||
      Math.max(...ys) - Math.min(...ys) < 150
    )
      return null
    return { inliers: n, score: n * (0.65 + (0.35 * n) / unique.size) * Math.min(1, tiles.size / 6) }
  } finally {
    a.delete()
    b.delete()
    mask.delete()
    h?.delete()
  }
}
function correspondences(a, b, extra) {
  const q = load(a),
    ref = load(b)
  try {
    return compare(q, ref, { raw: true, extra })
  } finally {
    q.desc.delete()
    ref.desc.delete()
  }
}
// A saved corner can be distinctive in today's image even when two
// saved corners look too similar for the forward ratio test. Use the
// reverse search only for shortlisted depth fits, never to promote an
// image candidate. Neither shutter may vote twice for the same point.
function supplement(forward, saved, current, extra) {
  const seen = new Set(forward.map(([u, v]) => u * 1024 + v))
  const targets = new Set(forward.map(([, , x, y]) => x * 1024 + y))
  const pairs = forward.slice()
  function add(u, v, x, y) {
    const key = u * 1024 + v,
      target = x * 1024 + y
    if (seen.has(key) || targets.has(target)) return
    seen.add(key)
    targets.add(target)
    pairs.push([u, v, x, y])
  }
  const reverse = extra.length ? [] : null
  for (const [x, y, u, v] of correspondences(saved, current, reverse)) add(u, v, x, y)
  const strong = pairs.length
  if (reverse?.length) {
    // Both searches must select the exact same pair. Reuse the neighbors
    // already examined in each direction. Never displace a stronger vote.
    const agreed = new Map(reverse.map(([x, y, u, v]) => [x * 1024 + y, u * 1024 + v]))
    for (const [u, v, x, y] of extra)
      if (agreed.get(x * 1024 + y) === u * 1024 + v) add(u, v, x, y)
  }
  // Try the original reverse matches first. Additional corners should
  // not move an already well-supported estimate.
  return { reverse: strong === pairs.length ? pairs : pairs.slice(0, strong), all: pairs }
}

function depthDescriptors(encoded, read) {
  // load() has already validated the row count and image coordinates.
  const raw = Buffer.from(encoded, 'base64')
  const points = []
  for (let i = 0; i < raw.length; i += ROW) {
    const p = read(raw.readUInt16LE(i) / 1000, raw.readUInt16LE(i + 2) / 1000)
    if (p) points.push({ ...p, desc: raw.subarray(i + 4, i + ROW) })
  }
  return points
}
export function identify(encoded, refs, depth) {
  return matchScene(encoded, refs, depth, null)
}

function matchScene(encoded, refs, depth, retry) {
  if (!encoded) return { reason: 'low-detail' }
  if (!Array.isArray(refs) || !refs.length || refs.length > mapCapacity) throw Error('Invalid map size')
  const q = load(encoded)
  const results = [],
    pairs = new Map(),
    tentative = new Map()
  try {
    refs.forEach((r, index) => {
      if (![r.x, r.z].every((v) => Number.isFinite(v) && Math.abs(v) < 10000))
        throw Error('Invalid location')
      const ref = load(r.features)
      try {
        const extra = depth && r.depth ? [] : undefined
        const collect = extra
          ? (matches) => {
              pairs.set(index, matches)
              tentative.set(index, extra)
            }
          : undefined
        const hit = compare(q, ref, { collect, extra })
        if (hit) results.push({ ...hit, index })
      } finally {
        ref.desc.delete()
      }
    })
  } finally {
    q.desc.delete()
  }
  results.sort((a, b) => b.score - a.score)
  const best = results[0]
  let conflict = false
  const expanded = new Map()
  function estimate(index, strict) {
    const saved = refs[index]
    if (!pairs.has(index)) return null
    const primary = pairs.get(index)
    let evidence = depthEvidence(depth, saved.depth, primary, strict)
    const enough = (fit, votes) => fit?.adjusted && (!strict || fit.adjusted.support >= 0.55 * votes.length)
    // Only retry insufficient fits. A stronger visual overlap must not
    // erase disagreement with the rest of the room or displace a good fix.
    if (!enough(evidence, primary)) {
      if (!expanded.has(index))
        expanded.set(index, supplement(primary, saved.features, encoded, tentative.get(index)))
      const { reverse, all } = expanded.get(index)
      if (reverse.length > primary.length)
        evidence = depthEvidence(depth, saved.depth, reverse, strict)
      if (!enough(evidence, reverse)) {
        if (all === reverse) return { conflict: true }
        evidence = depthEvidence(depth, saved.depth, all, strict)
        if (!enough(evidence, all)) return { conflict: true }
      }
    }
    // Both shutters supplied LiDAR. With too few shared 3D points, the
    // image alone might just identify a cabinet in another room.
    const { adjusted: fit, original } = evidence
    // Tightening the estimate must never turn a rejected scene into a
    // positive match. Both fits have to agree with the rest of the room.
    if (
      Math.hypot(original.x - saved.x, original.z - saved.z) >= 2.5 ||
      Math.hypot(fit.x - saved.x, fit.z - saved.z) >= 2.5 ||
      !consistentScene(evidence, encoded, saved.features, depthDescriptors)
    ) {
      conflict = true
      return { conflict: true }
    }
    return { adjusted: fit }
  }
  function consensus(near) {
    // Parallax can break a single image homography even when a rigid 3D
    // alignment is well supported. Never override an ambiguous image match.
    const candidates = [...pairs.keys()].filter((i) => pairs.get(i).length >= 16)
    if (candidates.length > 8) return { reason: 'ambiguous' }
    const fits = []
    for (const index of candidates) {
      const adjusted = estimate(index, true)?.adjusted
      if (adjusted) fits.push({ index, adjusted, inliers: adjusted.support })
    }
    if (!fits.length) {
      // A second feature scale can rescue insufficient support. It cannot
      // overrule inconsistent scene geometry or an ambiguous pair of rooms.
      // Search the whole library again so distant aliases remain visible.
      if (retry && !conflict && candidates.length) {
        const extra = retry()
        if (extra && extra !== encoded) {
          const hit = identify(extra, refs, depth)
          const view = refs[hit.index]
          if (
            hit.adjusted &&
            candidates.includes(hit.index) &&
            (!near ||
              (view.zone === near.zone &&
                Math.hypot(view.x - near.x, view.z - near.z) <= localRadius &&
                Math.hypot(hit.adjusted.x - near.x, hit.adjusted.z - near.z) <= localRadius))
          )
            return hit
        }
      }
      return { reason: near ? 'ambiguous' : 'unfamiliar' }
    }
    // A second angle may confirm the same area, never a different room.
    if (
      near &&
      fits.some(
        (f) =>
          refs[f.index].zone !== near.zone ||
          Math.hypot(f.adjusted.x - near.x, f.adjusted.z - near.z) > localRadius,
      )
    )
      return { reason: 'ambiguous' }
    fits.sort((a, b) => b.inliers - a.inliers)
    const winner = fits[0]
    for (const other of fits.slice(1)) {
      if (
        refs[winner.index].zone !== refs[other.index].zone ||
        Math.hypot(winner.adjusted.x - other.adjusted.x, winner.adjusted.z - other.adjusted.z) > 0.55
      )
        return { reason: 'ambiguous' }
    }
    return winner
  }
  if (!best || best.score < 8) return consensus()
  const first = refs[best.index]
  const rivals = results.slice(1).filter((hit) => hit.score >= best.score * 0.73)
  for (const hit of rivals) {
    const other = refs[hit.index]
    const gap = Math.hypot(first.x - other.x, first.z - other.z)
    if (gap > localRadius) return { reason: 'ambiguous' }
    if (first.zone === other.zone) continue
    // Keep the ambiguous verdict. Only the phone has the original walk
    // and can check both independent depth fits against a real crossing.
    if (
      rivals.length === 1 && first.zone && other.zone && gap >= 0.2 &&
      depth && first.depth && other.depth
    ) {
      const a = estimate(best.index, true)?.adjusted
      const b = a && estimate(hit.index, true)?.adjusted
      if (
        b &&
        Math.hypot(a.x - b.x, a.z - b.z) <= 0.12 &&
        Math.cos(a.rotation - b.rotation) >= Math.cos(0.08)
      )
        return {
          reason: 'ambiguous',
          threshold: [
            { index: best.index, adjusted: a, inliers: best.inliers },
            { index: hit.index, adjusted: b, inliers: hit.inliers },
          ],
        }
    }
    return { reason: 'ambiguous' }
  }
  // A camera-only picture can win on visual overlap even when another
  // angle measures the current 3D position. Check all depth candidates
  // after the image ambiguity checks and keep only a local consensus.
  if (depth && !first.depth && hasNearbyDepth(refs, first)) return consensus(first)
  const check = estimate(best.index, false)
  // Keep closest-view support for camera-only captures. With paired
  // depth grids, require a fit here or an independent rigid consensus.
  if (check?.conflict) return consensus(first)
  return { index: best.index, inliers: best.inliers, ...check }
}

// One paired iPhone. Keep the reference index only while a lookup is in progress.
// Mapping calls return descriptors directly without adding them to this cache.
export function visualSession() {
  let session = null,
    library = [],
    pending = null,
    expires = 0
  const seen = new Map()
  const preview = roomFusion()
  const overlays = []
  function clearTiles() {
    tiles = []
    overlays.length = 0
    preview.clear()
  }
  let owner = null,
    tiles = [],
    history = [],
    recent = [],
    tileExpiry = 0,
    version = 0,
    epoch = 0,
    revisions = [],
    closed = false,
    previewCount = null
  function init(id, now) {
    if (owner !== id) {
      owner = id
      clearTiles()
      history = []
      recent.length = 0
      epoch = ++version
      revisions = []
      previewCount = null
      library = []
      pending = null
      session = null
    }
    closed = false
    tileExpiry = now + 60000
  }
  function checkTile(index, cloud) {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= mapCapacity ||
      typeof cloud !== 'string' ||
      !cloud.length ||
      cloud.length > 161000 ||
      !/^[a-zA-Z0-9+/]*$/.test(cloud) ||
      cloud.length % 12 !== 0
    )
      throw Error('Invalid tile')
  }
  function put(index, cloud, refine = true, image, nativeDepth) {
    checkTile(index, cloud)
    tiles[index] = cloud
    revisions[index] = ++version
    overlays[index] = undefined
    if (!refine) return
    // A preview failure must never block the measured capture or a rescan.
    try {
      overlays[index] = preview.refine(cloud, index, image, nativeDepth)
    } catch {
      preview.clear()
    }
  }
  function expire(now = Date.now()) {
    if (now > tileExpiry) {
      clearTiles()
      history = []
      recent.length = 0
      owner = null
      previewCount = null
      session = null
      library = []
      pending = null
    }
    if (now > expires) {
      library = []
      pending = null
      session = null
    }
    for (const [id, until] of seen) if (until < now) seen.delete(id)
  }
  function accept(msg, now = Date.now()) {
    expire(now)
    const { session: id, nonce, at, action } = msg
    if (
      !/^[0-9a-f]{32}$/.test(id) ||
      !/^[0-9a-f]{32}$/.test(nonce) ||
      !Number.isSafeInteger(at) ||
      Math.abs(now - at) > 15000 ||
      seen.has(nonce) ||
      seen.size > 200
    )
      throw Error('Invalid request')
    seen.set(nonce, now + 32000)
    const reply = { type: 'view-result', nonce }
    if (action === 'preview') {
      if (!Number.isInteger(msg.count) || msg.count < 0 || msg.count > mapCapacity || id === owner)
        throw Error('Invalid preview')
      init(id, now)
      previewCount = msg.count
      session = id
      expires = now + 30000
      return { ...reply, preview: true }
    }
    if (id === owner && previewCount !== null && !['tiles', 'close'].includes(action))
      throw Error('Preview cannot locate')
    if (action === 'repair') {
      // A delayed batch can only fill holes. It must never evict another
      // scan, undo a sharper rescan, or change the recognition library.
      if (owner && (id !== owner || closed)) return { ...reply, reason: 'expired' }
      if (!Array.isArray(msg.tiles) || !msg.tiles.length || msg.tiles.length > repairBatch)
        throw Error('Invalid recovery batch')
      for (const t of msg.tiles) {
        if (t.depth !== undefined) throw Error('Unexpected depth')
        checkTile(t.index, t.cloud)
      }
      if (!owner) {
        init(id, now)
        tileExpiry = now + 30000
      }
      for (const { index, cloud, nativeDepth } of msg.tiles) if (!tiles[index]) put(index, cloud, true, undefined, nativeDepth)
      return reply
    }
    if (action === 'learn') {
      const image = decodeImage(msg.photo)
      const descriptor = extract(image)
      init(id, now)
      // A null slot means the phone only needs a landmark at an already
      // measured angle. Do not encode and return another copy of the tile.
      // Publish the exposure history only after the hub accepts the tile.
      const nextRecent = recent.slice()
      const cloud =
        msg.gridVersion === 2 && msg.index === null
          ? ''
          : reconstructPixels(
              image,
              msg.depth,
              msg.pose,
              history,
              descriptor,
              correspondences,
              msg.gridVersion,
              nextRecent,
            )
      if (cloud && Number.isInteger(msg.index)) {
        put(msg.index, cloud, msg.gridVersion === 2, image, msg.nativeDepth)
        recent = nextRecent
      }
      const header = Buffer.from(cloud.slice(0, 12), 'base64')
      const count =
        header.length === 9 && header.readInt16LE(0) === 32767
          ? header.readUInt16LE(6)
          : cloud.length / 12
      return {
        ...reply,
        cloud,
        ...(cloud && msg.enhance === true && overlays[msg.index]
          ? { overlay: overlays[msg.index] } : {}),
        capacity: mapCapacity,
        count,
        features: descriptor,
        reason: descriptor ? undefined : 'low-detail',
      }
    }
    if (action === 'open' || action === 'extend') {
      if (
        !Array.isArray(msg.refs) ||
        !msg.refs.length ||
        msg.refs.length > referenceBatch ||
        msg.refs.some(
          (r) =>
            typeof r?.features !== 'string' ||
            r.features.length > 15360 ||
            !Number.isInteger(r.zone) ||
            ![r.x, r.z].every((v) => Number.isFinite(v) && Math.abs(v) < 10000),
        )
      )
        throw Error('Invalid map')
      const refs = msg.refs.map(({ x, z, zone, features }) => ({ x, z, zone, features }))
      if (action === 'open') {
        const total = msg.total === undefined ? refs.length : msg.total
        if (
          !Number.isInteger(total) ||
          total < refs.length ||
          total > mapCapacity ||
          (total > refs.length && refs.length !== referenceBatch)
        )
          throw Error('Invalid map size')
        init(id, now)
        library = refs
        pending = total > refs.length ? { start: nonce, total } : null
        session = id
      } else {
        // Bind the second batch to the exact opening request. A delayed
        // upload from a previous attempt cannot complete a newer map.
        if (
          session !== id ||
          !pending ||
          msg.start !== pending.start ||
          library.length + refs.length !== pending.total
        )
          throw Error('Unexpected batch')
        library.push(...refs)
        pending = null
      }
      expires = now + 60000
      const count = msg.surfaceCount
      const missing =
        action === 'open' && Number.isInteger(count) && count > 0 && count <= mapCapacity
          ? Array.from({ length: count }, (_, i) => i).filter((i) => !tiles[i])
          : undefined
      return {
        ...reply,
        loaded: library.length,
        ...(missing ? { missing } : {}),
        ...(pending ? { total: pending.total } : {}),
      }
    }
    if (action === 'close' && id === owner) {
      closed = true
      session = null
      library = []
      pending = null
      history = []
      recent.length = 0
      preview.clear()
      if (previewCount !== null) {
        clearTiles()
        owner = null
        previewCount = null
      }
      tileExpiry = now + 30000
      return reply
    }
    if (session !== id) return { ...reply, reason: 'expired' }
    if (pending) return { ...reply, reason: 'incomplete' }
    if (action === 'tiles') {
      if (!Array.isArray(msg.tiles) || msg.tiles.length > 12) throw Error('Invalid chunks')
      for (const t of msg.tiles) {
        if (previewCount !== null && (t.index >= previewCount || t.depth || !t.cloud))
          throw Error('Invalid preview surface')
        if (t.depth) {
          if (!Number.isInteger(t.index) || !library[t.index]) throw Error('Unknown reference')
          depthReader(t.depth)
          const { w, h, k, m, mm } = t.depth
          library[t.index].depth = { w, h, k, m, mm }
        }
        if (t.cloud !== undefined) put(t.index, t.cloud, previewCount !== null, undefined, t.nativeDepth)
        else if (!t.depth) throw Error('Empty geometry')
      }
      if (previewCount !== null && msg.enhance === true)
        return { ...reply, overlays: msg.tiles.map(t => overlays[t.index]) }
      return reply
    }
    if (action !== 'locate') throw Error('Unknown action')
    expires = now + 60000
    const hit = locatePhoto(msg.photo, library, msg.depth)
    return { ...reply, ...hit }
  }
  return {
    accept,
    expire,
    touch(id, now = Date.now()) {
      expire(now)
      if (owner === id) {
        tileExpiry = now + 30000
        if (previewCount !== null) expires = tileExpiry
      }
    },
    summary(id = owner) {
      if (id !== owner || !owner) return null
      const slots = tiles.map(Boolean)
      return { session: id, surfaces: slots.filter(Boolean).length, version, slots }
    },
    geometry(id, now = Date.now(), since, enhanced = false) {
      expire(now)
      if (id !== owner || !owner) return { version: 0, tiles: [] }
      if (since !== undefined && since >= epoch && since <= version) {
        const changes = []
        revisions.forEach((rev, index) => {
          if (rev > since) changes.push({
            index, cloud: tiles[index],
            ...(enhanced && overlays[index] ? { overlay: overlays[index] } : {}),
          })
        })
        return { version, changes }
      }
      return { version, tiles, ...(enhanced ? { overlays: overlays.slice() } : {}) }
    },
  }
}
