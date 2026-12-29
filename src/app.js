import {
  replayPose,
  createWalk,
  step,
  record,
  length,
  roomAt,
  distance,
  addSample,
  locate,
  validate,
} from './core.js'
import { demo } from './demo.js'
import { fileView } from './file-view.js'
import { savedHeat, savedDestinations } from './saved.js'
import { viewer } from './view.js'
import { lab } from './lab.js'
import { pair, share } from './link.js'

const $ = (id) => document.getElementById(id)
const ios = window.webkit?.messageHandlers?.walktrace
const android = window.WalkTrace
function native(type, extra = {}) {
  const data = { type, ...extra }
  if (ios) ios.postMessage(data)
  else if (android) android.command(JSON.stringify(data))
}
const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('')
const ephemeral = document.body.hasAttribute('data-file-view')
const db = ephemeral
  ? null
  : new Promise((resolve, reject) => {
      const req = indexedDB.open('walktrace', 1)
      req.onupgradeneeded = () => req.result.createObjectStore('walks', { keyPath: 'id' })
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
async function store(action, arg) {
  const d = await db
  return new Promise((res, rej) => {
    const tx = d.transaction('walks', action === 'getAll' ? 'readonly' : 'readwrite')
    const req = tx.objectStore('walks')[action](arg)
    tx.oncomplete = () => res(req.result)
    tx.onabort = () => rej(tx.error)
  })
}
let mode = 'map',
  current,
  playing = false,
  idx = 0,
  speed = 1,
  view,
  session = null,
  alertTimer
function notice(msg) {
  $('alert').textContent = msg
  $('alert').hidden = false
  clearTimeout(alertTimer)
  alertTimer = setTimeout(() => ($('alert').hidden = true), 4500)
}
try {
  view = viewer($('scene'))
} catch (e) {
  notice('3D needs WebGL 2. You can still record and save walks.')
  console.error(e)
}
function dialog(title, html, ok, onSubmit) {
  $('subject').textContent = title
  $('fields').innerHTML = html
  $('footer').hidden = !ok
  $('submit').textContent = ok || ''
  $('form').onsubmit = async (e) => {
    e.preventDefault()
    $('submit').disabled = true
    try {
      if ((await onSubmit()) !== false) $('panel').close()
    } catch (e) {
      const out = document.createElement('p')
      out.textContent = e.message
      $('fields').append(out)
    } finally {
      $('submit').disabled = false
    }
  }
  if (!$('panel').open) $('panel').showModal()
}
$('close').onclick = () => $('panel').close()
function row(container, label, info, fn) {
  const button = document.createElement('button'),
    tail = document.createElement('span')
  button.className = 'row'
  button.type = 'button'
  button.append(document.createTextNode(label))
  tail.textContent = info
  button.append(tail)
  button.onclick = fn
  container.append(button)
}
const action = (label, info, fn) => row($('fields'), label, info, fn)
const time = (t) => Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0')
let renderStyle = 'color',
  fullHeight = false,
  pathVisible = false,
  cameraIndex = -1
function applyStyle() {
  view?.layers(renderStyle, pathVisible, fullHeight)
  $('height').hidden = mode === 'walk' || renderStyle === 'layout'
  $('height').setAttribute('aria-pressed', fullHeight)
  for (const b of document.querySelectorAll('[data-style]'))
    b.setAttribute('aria-pressed', b.dataset.style === renderStyle)
  $('showPath').setAttribute('aria-pressed', pathVisible)
  $('showPath').hidden = mode === 'walk' || renderStyle === 'layout'
  $('showPath').textContent = pathVisible ? 'Hide path' : 'Show path'
  $('nextPose').hidden = !current.scan?.views.length
  $('renderStyles').hidden = !current.tiles?.length || mode === 'wifi'
}
for (const b of document.querySelectorAll('[data-style]'))
  b.onclick = () => {
    renderStyle = b.dataset.style
    applyStyle()
  }
$('height').onclick = () => {
  fullHeight = !fullHeight
  applyStyle()
}
$('showPath').onclick = () => {
  pathVisible = !pathVisible
  applyStyle()
}
function cameraView(p) {
  pause()
  cameraIndex = current.scan.views.indexOf(p)
  let closest = 0
  current.points.forEach((q, i) => {
    if (distance(q, p) < distance(current.points[closest], p)) closest = i
  })
  seek(closest)
  setMode('walk')
  view?.setPos({ ...p, y: p.y ?? 1.45 })
  $('where').textContent = 'View ' + (cameraIndex + 1) + ' of ' + current.scan.views.length
}
$('nextPose').onclick = () => cameraView(current.scan.views[(cameraIndex + 1) % current.scan.views.length])
$('layer').onchange = () => setMode('wifi')
function setMode(m) {
  const key = $('layer').value,
    latency = key === 'ms'
  const coverage = m === 'wifi' && current.scan ? savedHeat(current.scan, key) : null
  const measured = coverage
    ? coverage.dots.length
    : latency
      ? current.latency.length
      : current.samples.length
  mode = m
  view?.setMode(m, latency, false, coverage?.dots)
  applyStyle()
  document
    .querySelectorAll('[data-mode]')
    .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)))
  $('layer').hidden = m !== 'wifi' || [...$('layer').options].filter((o) => !o.disabled).length < 2
  $('legend').hidden = m !== 'wifi' || !measured
  $('legend').innerHTML = latency
    ? '<div><i></i> ≤15 <i></i> ≤40 <i></i> ≤100 <i></i> slower</div>Hub round trip · ms'
    : '<div><i></i> −55 or better <i></i> −67 <i></i> −77 <i></i> weaker</div>Strongest observed signal · dBm'
  if (coverage) $('legend').textContent = coverage.legend
  $('pad').hidden = m !== 'walk'
  $('tips').textContent =
    m === 'walk'
      ? ''
      : m === 'wifi'
        ? measured
          ? ''
          : 'No measured signal here'
        : 'Drag to rotate  ·  Pinch or scroll to zoom'
  $('description').textContent =
    m === 'wifi'
      ? latency
        ? 'Median time to the local hub and back, including software delays. Lower is faster.'
        : current.samples.length
          ? 'Each dot shows the median of the strongest signals measured at that spot. Blank areas have no measurements.'
          : 'Signal strength unavailable. Connection changes are shown separately when recorded.'
      : m === 'walk'
        ? 'Drag to look around. Hold the arrows or use WASD to walk. Scrub the route to return to a recorded spot.'
        : current.id === 'sample'
          ? 'A simulated walk through four rooms. Replay the route or choose a room to explore.'
          : current.source === 'camera'
            ? current.frames.some((f) => f.depth)
              ? 'Camera and depth scan. Unseen surfaces may have gaps.'
              : 'Camera path with photos projected onto detected flat surfaces. Objects may look flattened.'
            : current.tiles?.length
              ? 'Reconstructed surfaces. Choose a room or Next view to explore a recorded position.'
              : 'Estimated from steps and heading. Only measured paths and marked rooms are shown.'
  if (coverage) $('description').textContent = coverage.description
}
function seek(i) {
  idx = Math.max(0, Math.min(current.points.length - 1, i))
  const p = current.points[idx]
  if (!p) return
  view?.setPos(p)
  $('scrub').value = idx
  $('clock').textContent = time(p.t) + ' / ' + time(current.points.at(-1).t)
  $('where').textContent = roomAt(current, p, 2) || 'On route'
}
function pause() {
  playing = false
  view?.play(false)
  $('play').textContent = '▶'
  $('play').setAttribute('aria-label', 'Play route')
}
function show(w) {
  pause()
  current = w
  renderStyle = 'color'
  fullHeight = false
  pathVisible = false
  cameraIndex = -1
  const destinations = savedDestinations(w)
  $('name').textContent = w.name
  $('source').textContent =
    w.source === 'sample'
      ? 'Example · simulated data'
      : {
          steps: 'Phone · step estimate',
          camera: 'Phone · camera scan',
          manual: 'Manual · estimated walk',
        }[w.source]
  if (w.scan?.model === 'depth') $('source').textContent = 'Phone · LiDAR scan'
  for (const option of $('layer').options) {
    const key = option.value
    const legacy = key === 'dbm' ? w.samples.length : key === 'ms' ? w.latency.length : 0
    option.hidden = option.disabled = !legacy && !(w.scan && savedHeat(w.scan, key))
  }
  $('layer').value = [...$('layer').options].find((o) => !o.disabled)?.value || 'dbm'
  $('distance').textContent = length(w).toFixed(1) + ' m'
  $('rooms').textContent = w.rooms.length
  $('count').textContent = w.scan?.cells.length
    ? w.scan.cells.reduce((sum, p) => sum + p.n, 0)
    : w.samples.length + w.latency.length
  $('scrub').max = w.points.length - 1
  $('stops').replaceChildren()
  for (const r of w.rooms) {
    let closest = 0
    w.points.forEach((p, i) => {
      if (distance(p, r) < distance(w.points[closest], r)) closest = i
    })
    const pose = destinations.get(r.name)
    row($('stops'), r.name, pose ? 'Saved view  ↗' : time(w.points[closest].t) + '  ↗', () => {
      if (pose) return cameraView(pose)
      pause()
      seek(closest)
      setMode('walk')
    })
  }
  view?.load(w.scan ? { ...w, outlines: w.scan.rooms } : w)
  setMode('map')
  seek(0)
}
$('reset').onclick = () => {
  pause()
  seek(0)
  setMode(mode)
}
for (const b of document.querySelectorAll('[data-mode]')) b.onclick = () => setMode(b.dataset.mode)
for (const b of document.querySelectorAll('[data-key]')) {
  b.onpointerdown = (e) => {
    e.preventDefault()
    pause()
    b.setPointerCapture(e.pointerId)
    view?.key(b.dataset.key, true)
  }
  b.onlostpointercapture = () => view?.key(b.dataset.key, false)
}
$('scrub').oninput = () => {
  pause()
  seek(Number($('scrub').value))
}
$('rate').onclick = () => {
  speed = speed === 4 ? 1 : speed * 2
  $('rate').textContent = speed + '×'
}
let playID = 0
$('play').onclick = () => {
  if (playing) {
    pause()
    return
  }
  if (idx === current.points.length - 1) seek(0)
  const id = ++playID
  playing = true
  view?.play(true)
  $('play').textContent = 'Ⅱ'
  $('play').setAttribute('aria-label', 'Pause route')
  let last = performance.now(),
    t = current.points[idx].t
  function frame(now) {
    if (!playing || id !== playID) return
    t += (speed * (now - last)) / 1000
    last = now
    let n = idx
    while (n < current.points.length - 1 && current.points[n + 1].t <= t) n++
    if (n !== idx) seek(n)
    view?.setPos(replayPose(current.points[n], current.points[n + 1], t))
    if (n === current.points.length - 1) pause()
    else requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
$('library').onclick = async () => {
  dialog('My walks', '<p>Saved on this device. Deleting app data also removes your walks.</p>')
  action('The courtyard flat', 'Example', () => {
    $('panel').close()
    show(demo())
  })
  if (!ios && !android) action('Open a walk file', 'Import', () => $('file').click())
  const file = document.createElement('input')
  file.id = 'file'
  file.type = 'file'
  file.hidden = true
  $('fields').append(file)
  file.onchange = async () => {
    try {
      if (file.files[0].size > 50000000) throw Error('Choose a file under 50 MB.')
      const w = validate(JSON.parse(await file.files[0].text()))
      w.id = uid()
      w.world = false
      await store('put', w)
      $('panel').close()
      show(w)
    } catch (e) {
      $('subject').textContent = 'Cannot open this walk'
    }
  }
  try {
    const list = await store('getAll', undefined)
    for (const w of list.sort((a, b) => b.date - a.date)) {
      action(w.name + (w.draft ? ' · recovered' : ''), new Date(w.date).toLocaleDateString(), () => {
        $('panel').close()
        show(w)
      })
    }
  } catch {
    $('subject').textContent = 'Local storage unavailable'
  }
}
function exportWalk() {
  if (ios || android) {
    native('export', { walk: JSON.stringify(current) })
    return
  }
  const a = document.createElement('a'),
    url = URL.createObjectURL(new Blob([JSON.stringify(current)], { type: 'application/json' }))
  a.href = url
  a.download = 'route.walktrace'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
window.walkExportFailed = () => notice('Could not save a copy. Check free storage.')
$('more').onclick = () => {
  pause()
  dialog('Walk tools', '')
  action('Save a copy', 'Export', () => {
    dialog(
      'Save a walk file?',
      '<p>This unencrypted file contains the full route, room labels, recorded photos and network measurements. Save it somewhere private. Open it on a computer in My walks.</p>',
      'Save a copy',
      exportWalk,
    )
  })
  if (current.frames.length)
    action('View capture frames', String(current.frames.length), () => {
      dialog(
        'Capture frames',
        '<img id="photo" alt="Recorded camera frame"><input type="range" min="0" value="0" id="photos" aria-label="Camera frame">',
      )
      $('photos').max = current.frames.length - 1
      $('photos').oninput = () => ($('photo').src = current.frames[Number($('photos').value)].photo)
      $('photos').oninput()
    })
  if (current.source !== 'sample') {
    action('Label this spot', 'Room', () => labelRoom(current, current.points[idx], true))
    action('Add measured signal', 'At playhead', () => {
      dialog(
        'Add signal reading',
        '<p>Enter an actual reading taken here. Use the same short label for the same radio across stops.</p><label>Radio label<input id="radioLabel" maxlength="30" pattern="[A-Za-z0-9_]+" required></label><label>Signal in dBm<input id="power" type="number" min="-110" max="-1" required></label>',
        'Save reading',
        async () => {
          const p = current.points[idx],
            key = 'manual_' + $('radioLabel').value
          let s = current.samples.find((s) => s.t === p.t)
          if (!s) {
            s = { x: p.x, z: p.z, t: p.t, values: {} }
            current.samples.push(s)
            current.samples.sort((a, b) => a.t - b.t)
          }
          s.values[key] = Number($('power').value)
          await store('put', current)
          show(current)
          setMode('wifi')
        },
      )
    })
    action('Delete walk', 'Remove files', () => {
      dialog(
        'Delete this walk?',
        '<p>Removes its map, camera frames, recorded path and signal data from this device.</p>',
        'Delete walk',
        async () => {
          await store('delete', current.id)
          native('delete', { id: current.id })
          show(demo())
        },
      )
    })
  }
}
function labelRoom(w, p, persist = false) {
  if (!p) return notice('Wait for the first tracked position.')
  dialog(
    'Mark this spot',
    '<label>Room name<input id="roomName" maxlength="32" required placeholder="Kitchen"></label>',
    'Mark room',
    async () => {
      const name = $('roomName').value.trim()
      if (!name) return false
      w.rooms.push({ name, x: p.x, z: p.z })
      if (persist) {
        await store('put', w)
        show(w)
      } else redraw()
    },
  )
}
$('research').onclick = () => lab(dialog, action, $)
const pairing =
  ios || android
    ? '<details><summary>Share with a local hub</summary><label>Optional pairing code<input id="pair" autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" type="password" placeholder="Paste code from computer"></label><p>Run npm run hub on your computer. Entering its code shares your live position during this session. Leave blank to stay offline.</p></details>'
    : ''
async function readPairing() {
  const input = $('pair')
  if (!input?.value.trim()) return null
  const link = await pair(input.value)
  input.value = ''
  return link
}

$('new').onclick = () => {
  pause()
  const capture = ios
    ? 'Camera + LiDAR where available'
    : android
      ? 'Step sensor + compass'
      : 'Manual step tracing'
  dialog(
    'New walk',
    '<p>' +
      capture +
      '</p><label>Walk name<input required maxlength="48" id="walkName" placeholder="Downstairs"></label>' +
      (ios
        ? '<p>Move slowly. Look at corners and both sides of doorways. The camera stays on during this scan. Frames are stored locally.</p><label><input id="depth" type="checkbox" checked>Use LiDAR if available</label>'
        : '<label>Step length in meters<input id="stride" type="number" step=".01" min=".2" max="1.5" value=".72" required></label><p>' +
          (android
            ? 'Hold the phone flat, top edge pointing forward. Allow physical activity to count steps automatically. Use the buttons if sensors are unavailable.'
            : 'Use Step and turn buttons to draw the path. Automatic sensing requires the phone app.') +
          '</p>') +
      (ios || android
        ? '<label><input type="checkbox" id="radio">Include Wi-Fi observations</label><p>Optional. Needs precise location while using the app. ' +
          (ios
            ? 'iPhone can mark connection changes. Signal strength may be unavailable.'
            : 'Android can supply occasional signal readings.') +
          '</p>'
        : ''),
    'Start walk',
    async () => {
      const name = $('walkName').value.trim()
      if (!name) return false
      begin(
        createWalk(uid(), name, ios ? 'camera' : android ? 'steps' : 'manual'),
        false,
        false,
        await readPairing(),
      )
    },
  )
  $('fields').insertAdjacentHTML('beforeend', pairing)
}
function begin(w, tracking, radioOnly = false, link = null) {
  const radio = radioOnly || !!$('radio')?.checked
  session = {
    w,
    tracking,
    radioOnly,
    start: performance.now(),
    yaw: 0,
    stride: Number($('stride')?.value || 0.72),
    token: uid(),
    point: null,
    radio,
    scans: 0,
    ready: false,
    lastSave: 0,
    lastObservation: -1,
  }
  $('rec').hidden = false
  $('desk').hidden = true
  document.querySelector('header').hidden = true
  document.body.classList.toggle('capturing', !!ios && !radioOnly)
  $('mark').hidden = tracking
  $('cancel').hidden = tracking
  $('save').textContent = tracking ? 'Stop' : 'Finish'
  $('advance').hidden = false
  $('tracebuttons').hidden = !!ios || tracking
  $('recordType').textContent = tracking
    ? 'Live location'
    : ios
      ? 'Camera active'
      : android
        ? 'Step tracking'
        : 'Manual route'
  $('status').textContent = tracking ? 'Looking for a match…' : ios ? 'Starting camera…' : 'Recording path'
  $('guide').textContent = radioOnly
    ? 'Waiting for fresh Wi-Fi readings.'
    : tracking
      ? 'Point the camera at a familiar part of your scan.'
      : ios
        ? 'Sweep slowly across the room and around furniture.'
        : 'Mark each room as you arrive.'
  if (!ios && !tracking) record(w, { x: 0, z: 0, y: 1.55, t: 0, yaw: 0 })
  redraw()
  native(tracking ? (radioOnly ? 'radio' : 'locate') : 'start', {
    id: w.id,
    token: session.token,
    radio,
    depth: !!$('depth')?.checked,
    stride: session.stride,
    hub: link?.host || '',
  })
  if (link) session.link = share(link, session, native, $('connection'))
}
function redraw() {
  if (!session) return
  const { w, point, tracking, radioOnly } = session
  const ctx = $('minimap').getContext('2d')
  ctx.clearRect(0, 0, 600, 520)
  let r = 2
  for (const p of w.points) r = Math.max(r, Math.abs(p.x), Math.abs(p.z))
  const coords = (p) => [300 + (218 * p.x) / r, 260 + (218 * p.z) / r]
  ctx.lineWidth = 7
  ctx.lineCap = 'round'
  ctx.strokeStyle = '#0a8b80'
  ctx.beginPath()
  w.points.forEach((p, i) => {
    if (!i || w.points[i - 1].seg !== p.seg) ctx.moveTo(...coords(p))
    else ctx.lineTo(...coords(p))
  })
  ctx.stroke()
  for (const p of w.rooms) {
    const [x, z] = coords(p)
    ctx.fillStyle = '#162e2c'
    ctx.font = 'bold 19px system-ui'
    ctx.textAlign = 'center'
    ctx.fillText(p.name, x, z - 15, 124)
  }
  const p = tracking ? point : ios && !session.ready ? null : w.points.at(-1)
  if (p) {
    ctx.save()
    ctx.translate(...coords(p))
    ctx.rotate(ios ? p.yaw || 0 : session.yaw)
    ctx.fillStyle = '#ee8249'
    ctx.beginPath()
    ctx.moveTo(0, -22)
    ctx.lineTo(15, 15)
    ctx.lineTo(0, 10)
    ctx.lineTo(-15, 15)
    ctx.closePath()
    ctx.fill()
    ctx.restore()
  }
  $('progress').textContent = tracking
    ? point
      ? 'Map position  ' + point.x.toFixed(1) + ' m, ' + point.z.toFixed(1) + ' m'
      : radioOnly
        ? 'No reliable match'
        : 'Waiting for camera alignment'
    : length(w).toFixed(1) +
      ' m · ' +
      w.rooms.length +
      (w.rooms.length === 1 ? ' room · ' : ' rooms · ') +
      (ios ? w.frames.length + ' frames' : w.samples.length + ' readings')
  $('save').disabled = !tracking && !w.points.length
  $('mark').disabled = !!ios && !session.ready
}
function takeStep(t, yaw) {
  if (!session || session.tracking) return
  const w = session.w
  session.yaw = yaw
  record(w, step(w.points.at(-1), yaw, session.stride, t))
  redraw()
}
const elapsed = () => (performance.now() - session.start) / 1000
$('advance').onclick = () => takeStep(elapsed(), session.yaw)
$('left').onclick = () => {
  session.yaw -= Math.PI / 4
  redraw()
}
$('right').onclick = () => {
  session.yaw += Math.PI / 4
  redraw()
}
$('mark').onclick = () => labelRoom(session.w, session.w.points.at(-1))
function checkpoint() {
  if (!session || session.finishing || session.tracking || !session.w.points.length) return
  store('put', { ...session.w, draft: true }).catch(() =>
    notice('Checkpoint failed. Check free storage before leaving.'),
  )
}
setInterval(() => {
  if (session && !session.tracking && elapsed() - session.lastSave >= 5) {
    session.lastSave = elapsed()
    checkpoint()
  }
}, 2000)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pause()
    checkpoint()
  }
})
function exit() {
  session?.link?.close()
  clearTimeout(session?.timeout)
  $('panel').close()
  session = null
  $('rec').hidden = true
  $('desk').hidden = false
  document.querySelector('header').hidden = false
  document.body.classList.remove('capturing')
}
$('cancel').onclick = () =>
  dialog('Discard this walk?', '<p>Its local scan and route will be removed.</p>', 'Discard', async () => {
    const { w } = session
    native('cancel', { id: w.id })
    exit()
    await store('delete', w.id)
  })
async function finish(world = false) {
  if (!session) return
  const { w, tracking } = session
  session.finishing = true
  if (!tracking && !w.points.length) {
    native('delete', { id: w.id })
    exit()
    return
  }
  if (!tracking) {
    w.world = world
    w.draft = false
    try {
      await store('put', w)
    } catch {
      notice('Storage unavailable. Changes will be lost when you close this walk.')
    }
  }
  exit()
  if (!tracking) show(w)
}
$('save').onclick = () => {
  if (!session || session.finishing) return
  if (!session.tracking && ios) {
    session.finishing = true
    $('status').textContent = 'Saving the space…'
    native('save', { id: session.w.id })
    return
  }
  native('stop')
  finish()
}
window.walkEvent = (e) => {
  if (!session || e.token !== session.token) return
  const s = session,
    { w, tracking } = s
  switch (e.kind) {
    case 'ack':
      s.link?.reply(e.packet)
      return
    case 'ended':
      finish()
      return
    case 'auto':
      $('advance').hidden = true
      $('tracebuttons').hidden = e.compass
      $('guide').textContent = e.compass
        ? 'Keep the top of your phone pointing forward.'
        : 'Steps counted automatically. Use the arrows to turn.'
      return
    case 'saved':
      finish(e.world)
      return
    case 'note':
      $('guide').textContent = e.message
      return
    case 'lost':
      if (s.ready && !tracking) w.segment++
      s.ready = false
      s.point = null
      $('status').textContent = e.message
      redraw()
      return
    case 'pose':
      clearTimeout(s.timeout)
      s.timeout = setTimeout(() => {
        if (session === s && !s.finishing)
          window.walkEvent({ token: s.token, kind: 'lost', message: 'Camera position unavailable' })
      }, 2000)
      if (tracking) {
        s.point = e.p
        $('status').textContent = roomAt(w, e.p) || 'Located on map'
      } else {
        if (record(w, e.p)) s.ready = true
        $('status').textContent = e.depth ? 'Scanning in 3D' : 'Tracking camera'
        if (Number.isFinite(e.floor)) w.floor = e.floor
      }
      redraw()
      break
    case 'frame':
      if (!tracking && w.frames.length < 150) {
        w.frames.push(e.frame)
        if (w.frames.length === 150)
          $('guide').textContent = 'Frame limit reached. Finish this scan to save it.'
      }
      break
    case 'planes':
      if (!tracking) w.planes = e.planes
      break
    case 'step':
      takeStep(e.t, e.yaw ?? s.yaw)
      break
    case 'radio':
      if (tracking) {
        if (e.t <= s.lastObservation || e.now - e.t > 2) return
        s.lastObservation = e.t
        const hit = locate(w, e.values)
        s.point = hit.unknown ? null : hit
        $('status').textContent = hit.unknown || hit.room || 'Estimated position'
        $('guide').textContent = 'Signal estimate · expires after 8 seconds'
        clearTimeout(s.timeout)
        s.timeout = setTimeout(() => {
          if (session === s) {
            s.point = null
            $('status').textContent = 'Waiting for a new reading'
            redraw()
          }
        }, 8000)
      } else {
        if (addSample(w, e.values, e.t, e.now))
          $('guide').textContent = 'Wi-Fi sample added · keep moving slowly.'
      }
      redraw()
      break
    case 'link':
      if (!tracking && w.points.length && s.ready) {
        if (s.lastLink && s.lastLink !== e.link)
          w.events.push({ ...w.points.at(-1), from: s.lastLink, to: e.link })
        s.lastLink = e.link
      }
      break
  }
}
$('find').onclick = () => {
  pause()
  const real = current.source !== 'sample'
  dialog(
    'Locate phone',
    '<p>' +
      (real
        ? 'Use this saved map to check your own position. Tests run only while this screen is open.'
        : 'This is a simulation. Try matching a separate signal reading to the example map.') +
      '</p>',
  )
  const startLive = (radioOnly) => async () => {
    try {
      const link = await readPairing()
      $('panel').close()
      begin(current, true, radioOnly, link)
    } catch (e) {
      $('subject').textContent = e.message
    }
  }
  if (
    (ios && current.world) ||
    (android && real && current.samples.some((s) => Object.keys(s.values).length >= 2))
  ) {
    $('fields').insertAdjacentHTML('beforeend', pairing)
    if (ios) action('Use camera', 'Match saved room', startLive(false))
    else action('Use Wi-Fi', 'Start live estimate', startLive(true))
  }
  if (current.samples.length)
    action('Compare a signal reading', 'Estimate', () => {
      const keys = [...new Set(current.samples.flatMap((s) => Object.keys(s.values)))].slice(0, 12)
      dialog(
        'Match Wi-Fi readings',
        '<p>Enter readings in dBm for at least two saved radios. Leave missing readings blank.</p><div id="values"></div><p id="result" role="status"></p>',
        'Estimate position',
        () => {
          const v = {}
          keys.forEach((k, i) => {
            if ($('v' + i).value) v[k] = Number($('v' + i).value)
          })
          const result = locate(current, v)
          if (result.unknown) {
            $('result').textContent = result.unknown
            return false
          }
          setMode('map')
          view?.setPos({ ...result, y: 1.5, yaw: 0 })
          $('where').textContent = 'Estimate'
          notice('Estimated · ' + (result.room || 'See marker on map'))
        },
      )
      keys.forEach((k, i) => {
        const l = document.createElement('label')
        l.textContent = k
        const input = document.createElement('input')
        input.type = 'number'
        input.min = -110
        input.max = -1
        input.id = 'v' + i
        if (!real) input.value = [-76, -64, -98][i]
        l.append(input)
        $('values').append(l)
      })
    })
  if (real && !(ios && current.world) && !current.samples.length) {
    $('fields').append(
      'This walk has no saved camera reference or signal readings yet. Replay it using the timeline.',
    )
  }
}
const incoming = $('hub-walk')
if (ephemeral) fileView(show, pause)
else if (incoming) {
  const snapshot = JSON.parse(incoming.textContent)
  show(validate(snapshot.walk))
  $('source').textContent = 'Phone · 3D replay snapshot'
  if (snapshot.location) {
    const p = snapshot.location
    let index = 0
    current.points.forEach((q, i) => {
      if (distance(p, q) < distance(p, current.points[index])) index = i
    })
    seek(index)
    view?.setPos({ ...p, y: 1.5, yaw: p.yaw ?? current.points[index].yaw })
    $('where').textContent = snapshot.name || 'Matched spot'
  } else $('where').textContent = 'Replay start'
  $('find').textContent = 'Live dashboard'
  $('find').onclick = () => location.assign('/')
} else show(demo())
