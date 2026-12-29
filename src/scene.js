import { canFollow } from './follow.js'
import { spotPlan } from './spots.js'
import { previewGrid } from './preview.js'
import { viewer } from './view.js'
import { wallsFor } from '../phone/spatial.js'
const el = (id) => document.getElementById(id)
let scene,
  last,
  revision = '',
  walking = false,
  following = false
const notice = el('preparing')
let delay = 0
function progress(state, remaining, expected, background) {
  const message = state === 'fusing'
    ? background ? 'Updating solid model…' : 'Building solid model…'
    : remaining && expected > 4
      ? 'Loading surfaces · ' + (expected - remaining) + ' of ' + expected
      : ''
  if (notice.textContent !== message) notice.textContent = message
  // Keep the initial loading counter. Avoid flashing a banner for every
  // single capture or short rebuild when the model is already visible.
  if (message && background && notice.hidden) {
    if (!delay) delay = setTimeout(() => {
      delay = 0
      notice.hidden = false
    }, 650)
    return
  }
  clearTimeout(delay)
  delay = 0
  notice.hidden = !message
}
try {
  scene = viewer(el('scene'), progress)
} catch {
  el('help').textContent = '3D requires WebGL 2. Use Floor plan on this device.'
}
const models = new Map()
let enhanced = true
function surfaces() {
  return Array.from(models.values(), (tile) => enhanced ? tile.preview : tile.cloud)
}
function depthControls() {
  const tiles = [...models.values()]
  const active = tiles.some((t) => t.preview !== t.cloud)
  el('quality').hidden = style === 'layout' || !active
  el('enhanced').setAttribute('aria-pressed', enhanced)
  el('measured').setAttribute('aria-pressed', !enhanced)
  const filled = tiles.reduce((sum, t) => sum + t.filled, 0)
  el('enhanced').textContent = filled ? 'AI · ' + filled.toLocaleString() + ' filled' : 'AI preview'
  el('enhanced').title = 'Mac preview · combined measurements, estimated ranges and edge coverage'
  el('measured').title = 'Show only recorded samples. Track me always uses the originals.'
}
for (const id of ['enhanced', 'measured']) {
  el(id).onclick = () => {
    if (!scene || enhanced === (id === 'enhanced')) return
    enhanced = !enhanced
    depthControls()
    scene.updateTiles(surfaces())
  }
}
let viewIndex = 0
let adjusted = false,
  style = 'color',
  fullHeight = false,
  pathVisible = false
function refreshLayout() {
  // Hidden paths and room walls may be behind the current camera pose.
  // Catch up before exposing them, including collision geometry for Walk.
  if (last && !walking) render({ ...last, reset: false, enter: false, tiles: [] }, true)
}
function applyLayers() {
  depthControls()
  scene?.layers(style, pathVisible, fullHeight)
  el('height').hidden = style === 'layout' || walking || following
  el('height').setAttribute('aria-pressed', fullHeight)
  for (const b of document.querySelectorAll('[data-layer]'))
    b.setAttribute('aria-pressed', b.dataset.layer === style)
  el('path').setAttribute('aria-pressed', pathVisible)
  document.querySelector('[data-layer="layout"]').hidden = following
  el('path').hidden = style === 'layout' || walking || following
  el('fit').hidden = walking || following
  el('spots').hidden = el('next').hidden = !walking || !last?.static || last.views.length < 2
}
for (const b of document.querySelectorAll('[data-layer]'))
  b.onclick = () => {
    style = b.dataset.layer
    if (style === 'layout') refreshLayout()
    applyLayers()
  }
el('path').onclick = () => {
  pathVisible = !pathVisible
  if (pathVisible) refreshLayout()
  applyLayers()
}
el('height').onclick = () => {
  fullHeight = !fullHeight
  applyLayers()
}
el('fit').onclick = () => {
  adjusted = false
  scene?.fit()
}
for (const action of ['pointerdown', 'wheel'])
  el('scene').addEventListener(
    action,
    () => {
      if (!walking && !following) adjusted = true
    },
    { passive: true },
  )
function exitFollow() {
  following = false
  el('follow').textContent = 'Follow phone'
  adjusted = false
  scene.setMode('map')
  applyLayers()
}
el('follow').onclick = () => {
  if (!scene || !last) return
  if (following) {
    exitFollow()
    render(last)
  } else if (!last.static && canFollow(last.marker) && models.size) {
    following = true
    el('follow').textContent = 'Overview'
    if (style === 'layout') style = 'color'
    scene.setPos(last.marker)
    scene.setMode('follow')
    applyLayers()
    el('help').textContent = 'Phone view · step sideways for gaps'
  }
}
function render(d, forceLayout = false) {
  if (d?.partial) {
    if (!last || d.reset) return
    // Geometry batches and acknowledgements belong only to the packet
    // that carried them. The next pose may arrive during texture decode.
    const moved = d.marker && !d.tiles?.length && !d.batch && !forceLayout
    d = { ...last, ...d }
    if (moved && following && !d.static && canFollow(d.marker)) {
      last = d
      scene.setPos(d.marker)
      return
    }
  }
  if (!scene || !d?.path?.length) return
  last = { ...d, enter: false, reset: false, tiles: [], batch: null }
  const livePose = !d.static && canFollow(d.marker)
  if (following && (d.reset || !livePose)) exitFollow()
  const preserve = !!revision && !d.reset && (adjusted || models.size > 0 || d.static)
  if (d.reset || (!d.static && walking)) {
    el('jump').close()
    adjusted = false
    if (d.reset) models.clear()
    revision = ''
    walking = false
    el('pad').hidden = true
    el('mode').textContent = 'Walk inside'
    applyLayers()
  }
  for (const { index, cloud, overlay } of d.tiles || []) {
    const preview = previewGrid(cloud, overlay)
    models.set(index, { cloud, preview, filled: preview === cloud ? 0 : overlay.filled, native: !!overlay?.native })
  }
  if (d.tiles?.length || d.reset) {
    depthControls()
    scene.expectTiles(models.size, d.total ?? (d.preview && d.expected ? d.expected : models.size))
  }
  const rev = JSON.stringify([
    d.path.length,
    d.path.at(-1),
    d.rooms,
    d.names,
    d.zones,
    d.views.length,
    d.doors,
    d.doorsResolved,
  ])
  // In Color and Solid the default layer hides the floor plan and path.
  // Rebuilding rounded walls and the entire tube on every step stalls WebGL.
  if (!walking && !following && rev !== revision && (!revision || forceLayout || scene.layoutVisible)) {
    const w = {
      points: d.path.map((p) => ({ ...p, y: 1.45, yaw: 0, seg: p.seg ?? 0 })),
      rooms: [],
      outlines: d.rooms,
      source: 'steps',
      events: [],
      walls: wallsFor(d.rooms, d.path, d.doors, d.doorsResolved),
      frames: [],
      planes: [],
      tiles: surfaces(),
      latency: [],
      samples: [],
    }
    d.names.forEach((name, zone) => {
      if (!zone) return
      const room = d.rooms[d.zones?.indexOf(zone)]
      const p = room?.length
        ? {
            x: room.reduce((sum, p) => sum + p.x, 0) / room.length,
            z: room.reduce((sum, p) => sum + p.z, 0) / room.length,
          }
        : d.views.find((v) => v.zone === zone)
      if (p) w.rooms.push({ ...p, name })
    })
    scene.load(w, preserve)
    revision = rev
  } else if (d.tiles?.length) {
    scene.updateTiles(surfaces())
  }
  if (following) scene.setPos(d.marker)
  else if (!walking) {
    if (d.marker) scene.setPos({ ...d.marker, y: 1.45, yaw: d.marker.yaw || 0 })
    scene.mark(!!d.marker)
    el('help').textContent = models.size
      ? models.size + (models.size === 1 ? ' surface' : ' surfaces') +
        ([...models.values()].some(t => t.native) ? ' · native LiDAR' : ' · drag to rotate')
      : d.rooms.length
        ? 'Room outlines · drag to rotate'
        : d.static
          ? 'No 3D surfaces saved'
          : 'Waiting for surfaces · turn slowly'
  }
  el('tools').hidden = !models.size && !(walking && d.views.length > 1)
  el('mode').hidden = !d.static
  el('follow').hidden = !livePose || !models.size
  if (Number.isSafeInteger(d.batch)) {
    const batch = d.batch
    scene.afterBatch(() => window.ReactNativeWebView?.postMessage('decoded:' + batch))
  }
  if (d.enter && d.static && !walking && models.size) {
    el('mode').click()
  }
}
window.receive = render
window.addEventListener('message', (e) => {
  if (e.source === parent && e.origin === location.origin && e.data?.type === 'walktrace')
    render(e.data.model)
})
function jumpTo(index) {
  if (!walking || !last?.views[index]) return
  el('jump').close()
  viewIndex = index
  const at = last.views[index]
  scene.setPos({ ...at, y: at.y ?? 1.45 })
  const place = spotPlan(last).spots[index].name
  el('help').textContent =
    'View ' + (index + 1) + ' of ' + last.views.length + (place ? ' · ' + place : ' · drag to look')
}
el('next').onclick = () => jumpTo((viewIndex + 1) % last.views.length)
el('dismiss').onclick = () => el('jump').close()
el('spots').onclick = () => {
  const { rooms, runs, walls, spots, destinations } = spotPlan(last)
  const svg = el('floor')
  svg.replaceChildren()
  el('places').replaceChildren()
  function draw(type, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', type)
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
    svg.append(node)
  }
  for (const poly of rooms)
    draw('polygon', { points: poly.join(' '), fill: '#d1e5dd' })
  for (const wall of walls)
    draw('polyline', { points: wall.join(' '), stroke: '#638278', 'stroke-width': 2 })
  for (const run of runs)
    draw('polyline', { points: run.join(' '), fill: 'none', stroke: '#83b4aa', 'stroke-width': 2 })
  for (const {
    xy: [cx, cy],
  } of spots)
    draw('circle', { cx, cy, r: 4.5, fill: '#027363', stroke: 'white' })
  const [cx, cy] = spots[viewIndex].xy
  draw('circle', { cx, cy, r: 7, fill: '#136efa', stroke: 'white', 'stroke-width': 2 })
  svg.onclick = (event) => {
    const tap = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse())
    let best = 23,
      id
    for (const {
      xy: [x, y],
      index,
    } of spots) {
      const d = Math.hypot(tap.x - x, tap.y - y)
      if (d < best) {
        best = d
        id = index
      }
    }
    if (id !== undefined) jumpTo(id)
  }
  for (const { name, index } of destinations.values()) {
    const button = document.createElement('button')
    button.textContent = name
    button.onclick = () => jumpTo(index)
    el('places').append(button)
  }
  el('jump').showModal()
}
el('mode').onclick = () => {
  if (!scene || !last) return
  if (!walking) refreshLayout()
  walking = !walking
  applyLayers()
  el('tools').hidden = !models.size && !(walking && last.views.length > 1)
  el('mode').textContent = walking ? 'Overview' : 'Walk inside'
  el('pad').hidden = !walking
  if (walking) {
    viewIndex = 0
    const at = last.marker || last.views[0] || last.path[0]
    scene.setPos({ ...at, y: at.y ?? 1.45, yaw: at.yaw || 0 })
    scene.setMode('walk')
    el('help').textContent =
      last.views.length > 1
        ? 'View 1 of ' + last.views.length + ' · drag to look'
        : 'Drag to look · hold arrows to walk'
  } else {
    adjusted = false
    scene.setMode('map')
    revision = ''
    render(last)
  }
}
for (const b of document.querySelectorAll('[data-key]')) {
  b.onpointerdown = (e) => {
    e.preventDefault()
    b.setPointerCapture(e.pointerId)
    scene?.key(b.dataset.key, true)
  }
  b.onlostpointercapture = () => scene?.key(b.dataset.key, false)
}
window.ReactNativeWebView?.postMessage('ready')
