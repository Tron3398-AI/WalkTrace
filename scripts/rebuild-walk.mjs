// Offline replay of a saved iPhone walk. Geometry and the path are
// sensitive. Write only a new owner-readable file, never the source.
import { readFileSync, writeFileSync } from 'node:fs'
import { roomFusion } from '../hub/fusion.mjs'
import { mapCapacity } from '../phone/capacity.js'
import { displayPath, doorsFor } from '../phone/passages.js'

const [input, output] = process.argv.slice(2)
if (!input || !output?.endsWith('.html')) throw Error('Expected a phone map JSON and a new HTML path')
const walk = JSON.parse(readFileSync(input, 'utf8'))
const rows = walk.surfaces
if (!Array.isArray(rows) || !rows.length || rows.length > mapCapacity || !walk.path?.length)
  throw Error('Select a calibrated iPhone walk')
const fusion = roomFusion()
let filled = 0, merged = 0, blended = 0
const tiles = rows.map(({ cloud, nativeDepth }, index) => {
  if (typeof cloud !== 'string' || !cloud.length || cloud.length > 161000 || cloud.length % 12)
    throw Error('Invalid source surface')
  const overlay = fusion.refine(cloud, index, undefined, nativeDepth)
  filled += overlay?.filled || 0
  merged += overlay?.merged || 0
  blended += overlay?.blended || 0
  return { index, cloud, overlay }
})
const model = {
  tiles,
  path: displayPath(walk.path),
  rooms: walk.rooms || [],
  names: walk.names || [],
  zones: walk.zones || [],
  doors: doorsFor(walk),
  doorsResolved: true,
  static: true,
  views: rows.map(({ x, y, z, yaw, tilt, zone }) => ({ x, y, z, yaw, tilt, zone })),
}
const scene = readFileSync(new URL('../dist/scene.html', import.meta.url), 'utf8')
const json = JSON.stringify(model).replaceAll('<', '\\u003c')
const page = scene.replace('</html>', () => '<script>window.receive(' + json + ')</script></html>')
writeFileSync(output, page, { flag: 'wx', mode: 0o600 })
console.log({ surfaces: rows.length, filled, merged, blended })
