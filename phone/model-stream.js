import { surfacePreview } from './surface-preview.js'
import { sceneUpdates } from './scene-updates.js'
import { displayPath, doorsFor } from './passages.js'

// The native WebView copies each injected string across processes. Send one
// bounded set of grids at a time. The scene requests another after decoding
// the previous set and yielding a frame. Pose updates stay independent.
export function modelStream(send) {
  const updates = sceneUpdates()
  let rows = [],
    metadata,
    file,
    ready = false,
    sent = [],
    previews = [],
    serial = 0,
    waiting = null,
    reset = false,
    enter = false,
    hasPose = false
  function pump() {
    if (!ready || !metadata) return
    const tiles = []
    if (waiting === null) {
      // A stronger capture can replace a weak surface in place. Remember
      // what crossed the bridge even if the caller mutates the same array.
      for (let index = 0; index < rows.length && tiles.length < 4; index++) {
        const { cloud } = rows[index]
        const overlay = surfacePreview(rows[index])
        if (!cloud || (sent[index] === cloud && previews[index] === overlay)) continue
        tiles.push(overlay ? { index, cloud, overlay } : { index, cloud })
        sent[index] = cloud
        previews[index] = overlay
      }
    }
    if (reset) updates.clear()
    const description = updates.next(metadata, tiles.length > 0)
    if (!description) return
    const payload = { reset }
    reset = false
    if (tiles.length) {
      waiting = ++serial
      payload.batch = waiting
      payload.tiles = tiles
      payload.total = rows.filter((r) => r.cloud).length
      payload.enter = enter
      enter = false
    }
    send(JSON.stringify(description), payload)
  }
  return {
    update(data, marker, still) {
      const { path, views, names, rooms, zones } = data
      const surfaces = data.surfaces?.length ? data.surfaces : views
      const poses =
        still && data.native ? surfaces.filter((p) => p.count >= 3600 && Number.isFinite(p.yaw)) : []
      if (
        metadata &&
        (file !== data.file ||
          surfaces.length < sent.length ||
          sent.some((cloud, i) => cloud && !surfaces[i]?.cloud))
      ) {
        sent = []
        previews = []
        waiting = null
        reset = true
      }
      file = data.file
      rows = surfaces
      hasPose = !!poses.length
      if (!sent.length) enter = hasPose
      metadata = {
        path: displayPath(path),
        rooms,
        names,
        zones,
        doors: doorsFor(data),
        doorsResolved: true,
        // Tracking can disappear and return between two screen refreshes.
        // Carry the break even if the viewer never saw the empty marker.
        marker: marker && data.trackingEpoch ? { ...marker, seg: data.trackingEpoch } : marker,
        static: still,
        views: (poses.length ? poses : views).map(({ x, y, z, zone, yaw, tilt }) => ({
          x,
          y,
          z,
          zone,
          yaw,
          tilt,
        })),
      }
      pump()
    },
    message(text) {
      if (text === 'ready') {
        ready = true
        waiting = null
        sent = []
        previews = []
        updates.clear()
        enter = hasPose
      } else if (waiting !== null && text === 'decoded:' + waiting) waiting = null
      else return
      pump()
    },
    suspend() {
      ready = false
    },
  }
}
