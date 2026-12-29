// Measure metadata moving across the native WebView boundary. No JPEG
// bytes, browser timing or real captures are included in this comparison.
import assert from 'node:assert/strict'
import { modelStream } from '../phone/model-stream.js'
import { displayPath, doorsFor } from '../phone/passages.js'

const pos = (i) => ({ x: 3 + 2 * Math.cos(i * 0.05), z: 3 + 2 * Math.sin(i * 0.05) })
const views = Array.from({ length: 96 }, (_, i) => ({
  ...pos(i),
  y: 1.36,
  yaw: i * 0.15,
  tilt: 0.11,
  zone: 1,
}))
for (const mode of ['pan', 'walk', 'return']) {
  const data = {
    path: Array.from({ length: 1428 }, (_, i) => pos(i)),
    rooms: [
      [
        { x: 0, z: 0 },
        { x: 6, z: 0 },
        { x: 6, z: 6 },
        { x: 0, z: 6 },
      ],
    ],
    zones: [1],
    names: ['Home', 'Kitchen'],
    views,
    native: true,
  }
  let previous,
    decoded,
    full = 0,
    sent = 0,
    packets = 0
  const stream = modelStream((json, packet) => {
    const { partial, ...changes } = JSON.parse(json)
    if (!partial) decoded = {}
    decoded = { ...decoded, ...changes }
    sent += Buffer.byteLength(json) + Buffer.byteLength(JSON.stringify(packet))
    packets++
  })
  stream.message('ready')
  for (let i = 0; i < 180; i++) {
    if (mode === 'walk' && i % 2 === 0) data.path.push(pos(data.path.length))
    const marker =
      mode === 'return' && i % 10 === 2
        ? null
        : {
            ...(mode === 'pan' ? pos(0) : pos(i)),
            y: 1.35,
            yaw: i * 0.017,
            tilt: 0.12 * Math.cos(i * 0.1),
          }
    const model = {
      path: displayPath(data.path),
      rooms: data.rooms,
      names: data.names,
      zones: data.zones,
      doors: doorsFor(data),
      doorsResolved: true,
      marker,
      static: false,
      views,
    }
    const json = JSON.stringify(model)
    if (previous !== json) full += Buffer.byteLength(json) + Buffer.byteLength('{"reset":false}')
    previous = json
    stream.update(data, marker, false)
    const { preview, expected, ...received } = decoded
    assert.deepEqual(received, model)
  }
  assert.equal(packets, 180)
  console.log(
    mode,
    packets,
    'updates, metadata bytes full / sent',
    full,
    sent,
    'reduction',
    (100 * (1 - sent / full)).toFixed(1) + '%',
  )
  assert.ok(sent < full * (mode === 'walk' ? 0.4 : 0.04))
}
