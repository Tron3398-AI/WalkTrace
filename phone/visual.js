import { mapCapacity, referenceBatch, repairBatch } from './capacity.js'
import { depthCoverage, improvesDepth, sameView } from './capture.js'
import { rememberPreview } from './surface-preview.js'
import { gapSurvey } from './gaps.js'
import { nextAngle } from './angles.js'
import { hasNearbyDepth } from './depth-area.js'
import { followFix } from './alignment.js'
import { zoneAt } from './spatial.js'
import { surfaceTiles, measuredTile } from './preview.js'
import { confirm, shouldCapture, saveFrame } from './places.js'

// Single flight for capture and matching. Keep the pose from shutter time,
// even if the person walks on while the Mac computes the descriptors.
export function visualLoop(s, channel, capture, changed, clock = Date.now) {
  let closed = false,
    busy = false,
    next = 0,
    opened = false
  // Only this live walk can upgrade its own photo-only references.
  const pendingDepth = new WeakMap()
  const gaps = gapSurvey(s, clock)
  let retry,
    candidate,
    lastFrame = 0,
    lastStamp = -Infinity,
    epoch = s.trackingEpoch,
    sync = 0,
    restoring = false,
    retryAfter = 0
  function refreshReference(ref, pose, response, depth) {
    // Use the features, calibration and pose of one shutter together.
    Object.assign(ref, pose, { features: response.features, depth, count: response.count })
    pendingDepth.delete(ref)
    s.learnedAt = clock()
  }
  function reset(reason) {
    candidate = null
    s.anchor = s.fix = s.search = null
    s.reason = reason
    changed()
  }
  function surfaceCount() {
    if (closed || (s.lookup ? !opened : !s.native)) return
    return s.surfaces?.length || undefined
  }
  // Each accepted position pulse can request a small batch. Never queue a
  // backlog or hold up the next pose, camera shutter or recognition reply.
  async function repair(missing) {
    const count = surfaceCount()
    if (!count || restoring || !Array.isArray(missing)) return
    if (!missing.length) {
      s.modelError = false
      return
    }
    if (
      clock() < retryAfter ||
      missing.length > repairBatch ||
      missing.some((i) => !Number.isInteger(i) || i < 0 || i >= count || !s.surfaces[i]?.cloud)
    )
      return
    const attempt = ++sync
    restoring = true
    try {
      const tiles = missing.map((index) => measuredTile(s.surfaces[index], index))
      const ack = await channel.view('repair', { tiles })
      if (ack.reason) throw Error('Model unavailable')
      if (!closed && attempt === sync) s.modelError = false
    } catch {
      if (!closed && attempt === sync) {
        s.modelError = true
        retryAfter = clock() + 1500
      }
    } finally {
      if (attempt === sync) restoring = false
    }
  }
  async function tick() {
    if (closed || s.reason === 'upgrade') return
    const now = clock()
    if (s.lookup && epoch !== s.trackingEpoch) {
      epoch = s.trackingEpoch
      reset(s.reason === 'boundary' && !s.lost ? 'boundary' : 'busy')
    }
    if (s.rescanning && (s.lost || s.naming || !s.ready) && !busy) gaps.cancel()
    if (s.lost) {
      if (candidate || s.fix) reset('busy')
      return
    }
    if (s.lookup) followFix(s, now)
    if ((candidate || s.fix) && now - lastFrame >= 3500) reset('busy')
    if (!s.ready || s.naming || busy || now < next) return
    const { yaw, at, aim } = s.tracker.state
    const pose = {
      ...s.path.at(-1),
      yaw,
      y: s.lens ?? 1.35,
      tilt: aim?.tilt ?? 0,
      ...s.nativePose,
      zone: s.zone,
    }
    const collect = !s.lookup && s.native && s.surfaces
    const capacity = s.capacity ?? mapCapacity
    function wantView() {
      return (
        !s.lookup &&
        s.views.length < capacity &&
        shouldCapture(s.views, pose, pose.yaw, pose.zone, pose.tilt)
      )
    }
    function wantSurface() {
      return (
        collect &&
        s.surfaces.length < capacity &&
        !s.surfaces.some(
          (tile) =>
            (tile.zone == null || tile.zone === pose.zone) &&
            Math.hypot(tile.x - pose.x, tile.z - pose.z, (tile.y ?? pose.y) - pose.y) < 0.65 &&
            Math.cos(tile.yaw - pose.yaw) > 0.91 &&
            Math.abs(tile.tilt - pose.tilt) < 0.3,
        )
      )
    }
    if (
      retry &&
      (now > retry.until || retry.epoch !== s.trackingEpoch || !sameView(retry.pose, pose))
    )
      retry = null
    const newSurface = wantSurface() && s.depthReady !== false
    const regular = retry || wantView() || newSurface
    // A plain wall may never produce a visual landmark. Keep its depth
    // eligible even while we are still looking for a Track me view.
    const probe = collect && gaps.check(pose, !retry && !newSurface, s.surfaces.length >= capacity)
    if (!s.lookup && (now - at > 1200 || s.angularSpeed > 65 || s.speed > 1.55 || (!regular && !probe))) {
      if (probe) gaps.finish(probe, 'moved')
      return
    }
    let outcome = 'failed'
    busy = true
    let stage = 'offline'
    let deadline = now + (s.lookup ? 850 : s.native ? 450 : 1000)
    try {
      if (s.lookup && !opened) {
        const refs = s.views.map(({ x, z, zone, features }) => ({ x, z, zone, features }))
        const split = refs.length > referenceBatch
        const first = refs.slice(0, referenceBatch)
        const result = await channel.view('open', {
          refs: first,
          surfaceCount: s.surfaces?.length || undefined,
          ...(split ? { total: refs.length } : {}),
        })
        if (closed) return
        if (result.loaded !== first.length) throw Error('Map unavailable')
        if (split) {
          // A legacy hub may accept the first batch and ignore total. Never
          // try a match until the hub confirms the entire map is present.
          if (result.total !== refs.length || !result.nonce) return reset('upgrade')
          const ack = await channel.view('extend', {
            start: result.nonce,
            refs: refs.slice(first.length),
          })
          if (closed) return
          if (ack.loaded !== refs.length) throw Error('Incomplete map')
        }
        // A depth fit needs reference grids at the very first comparison.
        // Send those before the much larger display textures.
        const depths = s.views.map((v, index) => ({ index, depth: v.depth })).filter((t) => t.depth)
        for (let i = 0; i < depths.length; i += 12) {
          const ack = await channel.view('tiles', { tiles: depths.slice(i, i + 12) })
          if (closed) return
          if (ack.reason) throw Error('Map unavailable')
        }
        opened = true
        const attempt = ++sync
        // Track me needs only the original compact calibration and surfaces.
        const all = surfaceTiles(s).map(({index,cloud}) => ({index,cloud}))
        const tiles = result.missing ? result.missing.map((i) => all[i]) : all
        restoring = true
        async function restore() {
          s.modelError = false
          for (let i = 0; i < tiles.length && !closed && attempt === sync; i += 6) {
            const ack = await channel.view('tiles', { tiles: tiles.slice(i, i + 6) })
            if (ack.reason) throw Error('Model unavailable')
          }
        }
        restore()
          .catch(() => {
            if (!closed && attempt === sync) s.modelError = true
          })
          .finally(() => {
            if (attempt === sync) restoring = false
          })
      }
      const shutterEpoch = s.trackingEpoch
      stage = 'camera'
      const stale = () =>
        closed ||
        s.lost ||
        s.naming ||
        (!collect && pose.zone !== s.zone) ||
        shutterEpoch !== s.trackingEpoch
      const taken = clock()
      const frame = await capture()
      if (!frame) throw Error('No current frame')
      const photo = typeof frame === 'string' ? frame : frame.photo
      if (frame.pose) Object.assign(pose, frame.pose)
      if (stale()) return
      if (s.native && frame.frameTime !== undefined) {
        if (!Number.isFinite(frame.frameTime) || frame.frameTime <= lastStamp) return reset('busy')
        lastStamp = frame.frameTime
      }
      if (!photo || !photo.startsWith('/9j/')) throw Error('Image unavailable')
      // A pose event can trail the camera, or the next room may already
      // be active when encoding finishes. Classify the actual shutter.
      if (collect) pose.zone = zoneAt(s, pose, pose.zone)
      const needsView = wantView()
      let needsSurface = wantSurface()
      if (probe && !needsSurface) {
        outcome = gaps.inspect(probe, pose, frame.depth)
        if (outcome === 'new') {
          needsSurface = true
          outcome = 'failed'
        } else if (!needsView && !retry) return
      }
      if (!s.lookup && !retry && !needsSurface && !needsView) return
      const quality = collect ? depthCoverage(frame.depth) : null
      let replacement
      if (retry && !needsSurface) {
        const prior = retry
        if (--prior.left === 0) retry = null
        if (
          prior.pose.zone === pose.zone &&
          sameView(prior.pose, pose) &&
          improvesDepth(prior.quality, quality)
        )
          replacement = prior
        else if (!needsView) return
      }
      // A zero-return shutter can supply a landmark but no surface.
      // While waiting for depth avoid repeated uploads of the same photo.
      if (collect && !needsView && !quality?.count && Number.isFinite(frame.frameTime)) return
      stage = 'offline'
      const index =
        replacement?.index ?? (collect ? (needsSurface ? s.surfaces.length : null) : s.views.length)
      const response = await channel.view(
        s.lookup ? 'locate' : 'learn',
        s.lookup
          ? { photo, depth: frame.depth }
          : {
              photo, pose, index, depth: frame.depth, gridVersion: collect ? 2 : 0, enhance: !!collect,
              ...(collect && index !== null && frame.nativeDepth ? { nativeDepth: frame.nativeDepth } : {}),
            },
      )
      if (stale()) return
      if (s.lookup) {
        if (response.reason === 'expired') opened = false
        // A stalled network or JS thread can outlast the confirmation
        // window without another tick. Age both shutters when the reply lands.
        const received = clock()
        if (received < taken || received - taken >= 3500) return reset('slow')
        const previous =
          taken > lastFrame && received - lastFrame < 3500 && epoch === shutterEpoch
            ? candidate
            : null
        // The native scanner can deliver a stamped photo before LiDAR
        // starts. Two of those must not pin a user to the saved camera.
        if (
          s.native && Number.isFinite(frame.frameTime) && !frame.depth &&
          !response.adjusted && hasNearbyDepth(s.views, s.views[response.index])
        ) return reset('depth')
        const result = confirm(s.views, previous, response, frame.pose, s)
        // Ask once for an earlier independent confirmation while still.
        // Large maps may have taken seconds to upload before this shutter.
        if (
          !previous &&
          s.native &&
          Number.isFinite(frame.frameTime) &&
          result.candidate?.adjusted?.support >= 12 &&
          result.candidate.otherIndex === undefined &&
          s.speed <= 0.35 &&
          s.angularSpeed <= 25
        )
          deadline = taken + 510
        epoch = shutterEpoch
        lastFrame = taken
        candidate = result.candidate
        s.fix = result.fix ?? null
        s.fixAt = s.fix ? taken : undefined
        s.reason = result.reason || ''
        s.search = s.native ? nextAngle(s.search, frame.pose, s.reason, s.views) : null
        s.anchor = s.fix && frame.pose ? { fix: s.fix, pose: frame.pose, at: taken } : null
        if (s.anchor && s.nativePose) followFix(s, clock())
      } else {
        // The automatic outline can close while the Mac is processing.
        // Reconcile against that outline without changing the live zone.
        if (collect) pose.zone = zoneAt(s, pose, pose.zone)
        s.capacity = response.capacity === mapCapacity ? mapCapacity : referenceBatch
        // Geometry remains useful on a plain wall with too few visual features for Track me.
        if (collect && quality) {
          s.weakUntil = quality.fraction < 0.5 ? clock() + 1700 : 0
        }
        if ((needsSurface || replacement) && response.cloud) {
          s.surfaces[index] = {
            ...pose, cloud: response.cloud, count: response.count,
            ...(frame.nativeDepth ? { nativeDepth: frame.nativeDepth } : {}),
          }
          rememberPreview(s.surfaces[index], response.overlay)
          gaps.remember(s.surfaces[index], frame.depth)
          if (probe) outcome = 'added'
          if (replacement) {
            const ref = replacement.reference
            if (
              ref &&
              ref.zone === pose.zone &&
              response.features?.length >= ref.features.length &&
              s.views.includes(ref)
            ) refreshReference(ref, pose, response, frame.depth)
            retry = null
          } else if (quality && quality.fraction < 0.5) {
            retry = { index, pose, quality, left: 2, until: clock() + 3000, epoch: shutterEpoch }
          }
        }
        if (needsView && response.features) {
          saveFrame(s.views, {
            ...pose,
            features: response.features,
            cloud: collect ? '' : response.cloud || '',
            count: response.count,
            depth: frame.depth,
          })
          const ref = s.views.at(-1)
          if (retry?.pose === pose) retry.reference = ref
          if (collect && !quality?.count) pendingDepth.set(ref, shutterEpoch)
          s.learnedAt = clock()
          s.reason = ''
        } else {
          // A later surface can arrive at an angle that already counted
          // as a view. Replace the whole reference from this one shutter.
          // Never graft depth onto the previous image or its coordinates.
          if (collect && quality?.fraction >= 0.5 && response.features && response.cloud) {
            // Allow a modest change in feature count with lighting.
            const ref = s.views.find(
              (v) =>
                pendingDepth.has(v) && pendingDepth.get(v) === shutterEpoch &&
                v.zone === pose.zone && sameView(v, pose) &&
                response.features.length >= 0.8 * v.features.length,
            )
            if (ref) refreshReference(ref, pose, response, frame.depth)
          }
          s.reason = response.reason || ''
        }
      }
      changed()
    } catch {
      if (!closed) reset(stage)
    } finally {
      if (probe && !closed) {
        gaps.finish(probe, outcome)
        if (probe.manual || outcome === 'added') changed()
      }
      busy = false
      next = Math.max(deadline, clock() + 200)
    }
  }
  return {
    tick,
    rescan: gaps.request,
    surfaceCount,
    repair,
    stop() {
      closed = true
    },
  }
}
