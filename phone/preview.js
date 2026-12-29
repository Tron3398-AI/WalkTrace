import { rememberPreview } from './surface-preview.js'
import { mapContext } from './places.js'

export function measuredTile(row, index) {
  const { cloud, nativeDepth } = row
  return nativeDepth ? { index, cloud, nativeDepth } : { index, cloud }
}

// Six coarse captures fit a request. Each native grid adds up to 175 KB.
export function batchSize(rows) {
  return rows.some((row) => row.nativeDepth) ? 4 : 6
}

export function surfaceTiles(data) {
  const rows = data.surfaces?.length ? data.surfaces : data.views
  return rows.filter((v) => v.cloud).map(measuredTile)
}

// Only send measured geometry and display metadata for a saved preview.
// Camera capture, recognition descriptors and sensor polling stay off.
export async function sharePreview(data, channel, active, progress, connected) {
  const tiles = surfaceTiles(data)
  const poses = data.surfaces
    ?.filter((p) => p.count >= 3600 && Number.isFinite(p.yaw))
    .map((p) => ({ ...p, zone: p.zone ?? 0 }))
  const context = {
    ...mapContext({ ...data, views: poses?.length ? poses : data.views, nativePose: undefined }),
    preview: true,
    expected: tiles.length,
  }
  const pulse = () => channel.send(null, data.rooms, 0, undefined, context)
  const ready = await channel.view('preview', { count: tiles.length })
  if (!active()) return
  if (!ready.preview) throw Error('Update the Mac hub')
  await pulse()
  if (!active()) return
  connected(pulse)
  progress(0, tiles.length)
  const rows = data.surfaces?.filter((row) => row.cloud) || []
  const size = batchSize(tiles)
  for (let i = 0; i < tiles.length && active(); i += size) {
    const chunk = tiles.slice(i, i + size)
    const reply = await channel.view('tiles', { tiles: chunk, enhance: !!rows.length })
    if (!active()) return
    if (reply.reason) throw Error('Interrupted preview')
    if (Array.isArray(reply.overlays)) {
      for (let j = 0; j < chunk.length; j++) {
        const row = rows[i + j]
        if (row && row.cloud === chunk[j].cloud) rememberPreview(row, reply.overlays[j])
      }
    }
    progress(i + chunk.length, tiles.length)
  }
}
