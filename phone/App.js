import { detailSurvey, outbox } from './detail'
import { randomUUID } from 'expo-crypto'
import { capacityHint, mapCapacity } from './capacity.js'
import React, { useEffect, useRef, useState } from 'react'
import {
  Alert,
  AppState,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { DeviceMotion, Pedometer } from 'expo-sensors'
import { parsePair } from './survey'
import { tracker, sweep } from './tracking'
import { RoomEditor } from './RoomEditor'
import { RoomSheet } from './RoomSheet'
import { roomDraft, pinCorner, finishRoom, sweepHint } from './rooms'
import { MapPanel } from './MapPanel'
import { scanner, instruments, stepMotion } from './instruments'
import { updateRoom, matchLabel } from './spatial'
import { positionText, guidance, recentSignals } from './metrics'
import { connect } from './transport'
import { locateHints, mapContext, markArea } from './places'
import { guidanceAngles, turnHint } from './angles'
import { surfaceCues } from './scan-cues'
import { visualLoop } from './visual'
import { sharePreview } from './preview'
import { listMaps, readMap, saveMap, deleteMap, snapshot } from './storage'

function Button({ title, onPress, light = false, disabled = false }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        light && { backgroundColor: '#e7efea' },
        (pressed || disabled) && { opacity: 0.48 },
      ]}
    >
      <Text
        style={{ fontSize: 16, fontWeight: '600', textAlign: 'center', color: light ? '#15483e' : 'white' }}
      >
        {title}
      </Text>
    </Pressable>
  )
}
function Stat({ name, value }) {
  return (
    <View>
      <Text style={{ fontWeight: '700', fontSize: 28, fontVariant: ['tabular-nums'], color: '#123932' }}>
        {value}
      </Text>
      <Text style={styles.copy}>{name}</Text>
    </View>
  )
}

const blank = { path: [{ x: 0, z: 0 }], rooms: [], names: ['Home'], views: [], stride: 0.72 }
const privacy =
  'Camera and sensor data go encrypted to your paired Mac while scanning or tracking. Saved maps include 3D surfaces, camera textures and visual features. Keep your maps private.'
function Walk() {
  // Expo crops to the visible preview. Match the crop on both screens.
  const { height: screenHeight } = useWindowDimensions()
  const previewHeight = Math.max(116, Math.min(280, Math.round((screenHeight - 474) / 2)))
  const [tab, setTab] = useState('Map')
  const [mode, setMode] = useState('home'),
    [pair, setPair] = useState(null)
  const [height, setHeight] = useState('1.35'),
    [stride, setStride] = useState('0.72')
  const [error, setError] = useState(''),
    [link, setLink] = useState('')
  const [preview, setPreview] = useState('')
  const uploads = useRef(null)
  const [transfer, setTransfer] = useState({count:0})
  useEffect(() => {
    if (!pair || !scanner?.detailPending) return
    const queue = outbox(scanner,pair,setTransfer)
    uploads.current=queue
    queue.check()
    return () => {queue.stop();uploads.current=null}
  },[pair])
  const syncNote = transfer.count > 0 ? (
    <Pressable accessibilityRole="button" style={styles.row} onPress={()=>
      Alert.alert('Send waiting photos?', 'Send all queued scan photos to this paired Mac. Keep WalkTrace open while transferring.',[
        {text:'Cancel',style:'cancel'},{text:'Send to Mac',onPress:()=>uploads.current?.resume().catch(()=>setError('Could not read waiting photos.'))}
      ])}>
      <Text style={styles.small}>{transfer.warning||'Photo transfer'} · {transfer.count} waiting</Text>
      <Text style={styles.badge}>Resume ›</Text>
    </Pressable>
  ) : null
  const previewRef = useRef(null)
  const returnToMap = useRef(false)
  const [settings, setSettings] = useState(false),
    [library, setLibrary] = useState([])
  const [hubStatus, setHubStatus] = useState('Checking Mac…')
  const [map, setMap] = useState(blank)
  const [editing, setEditing] = useState(false)
  const [sheet, setSheet] = useState(null)
  const [permission, requestCamera] = useCameraPermissions()
  const ref = useRef(null),
    lensRef = useRef(null)
  function stopPreview() {
    const job = previewRef.current
    if (!job) return
    previewRef.current = null
    clearInterval(job.timer)
    job.channel?.stop()
    setPreview('')
  }
  async function showOnMac() {
    if (previewRef.current || ref.current || !pair) return
    const job = {}
    previewRef.current = job
    const active = () => previewRef.current === job
    setError('')
    setPreview('Connecting to your Mac…')
    function interrupted() {
      if (!active()) return
      stopPreview()
      setError('Could not share this map. Check Wi-Fi and pair with the current Mac QR from Home.')
    }
    try {
      job.channel = await connect(pair)
      if (!active()) return job.channel.stop(false)
      await sharePreview(
        map,
        job.channel,
        active,
        (n, total) => {
          setPreview(n < total ? 'Sending ' + n + ' of ' + total + ' surfaces…' : 'On Mac · Camera off')
          if (n && n === total) setMap(current => current === map ? { ...current } : current)
        },
        (pulse) => {
          job.timer = setInterval(() => pulse().catch(interrupted), 1200)
        },
      )
    } catch {
      interrupted()
    }
  }
  function reload() {
    try {
      setLibrary(listMaps())
    } catch {
      setError('Could not read maps on this phone.')
    }
  }
  useEffect(() => {
    const parse = (url) => {
      const p = parsePair(url)
      if (p && !ref.current && !previewRef.current) {
        setPair(p)
        setError('')
        setMode('home')
      }
    }
    const launch = parsePair(scanner?.takeLaunchPairing?.())
    if (launch) setPair(launch)
    else
      Linking.getInitialURL()
        .then(parse)
        .catch(() => {})
    const url = Linking.addEventListener('url', (e) => parse(e.url))
    const state = AppState.addEventListener('change', (v) => {
      if (v === 'background') {
        stopPreview()
        if (ref.current) finish(true)
      }
    })
    reload()
    return () => {
      stopPreview()
      url.remove()
      state.remove()
      ref.current?.stop()
      ref.current = null
    }
  }, [])
  useEffect(() => {
    if (!pair || (mode !== 'home' && mode !== 'done') || preview) return
    let closed = false,
      timer,
      channel,
      busy = false
    async function check() {
      if (closed || busy || ref.current) return
      clearTimeout(timer)
      if (AppState.currentState && AppState.currentState !== 'active') return
      busy = true
      let ok = false
      try {
        if (!channel) channel = await connect(pair)
        if (closed) return channel.stop(false)
        await channel.probe(true)
        ok = true
      } catch {
        // The iOS Local Network prompt may interrupt the first request.
      } finally {
        busy = false
        if (!closed) {
          setHubStatus(ok ? 'Mac connected' : 'Mac offline')
          timer = setTimeout(check, ok ? 7500 : 3000)
        }
      }
    }
    setHubStatus('Checking Mac…')
    const state = AppState.addEventListener('change', (v) => {
      if (v === 'active') check()
      else clearTimeout(timer)
    })
    check()
    return () => {
      closed = true
      state.remove()
      clearTimeout(timer)
      channel?.stop(false)
    }
  }, [pair, mode, !!preview])
  function refresh(s) {
    if (ref.current !== s) return
    const { yaw, at, source, iosSteps } = s.tracker.state
    setMap({
      path: s.path,
      rooms: s.rooms,
      views: s.views,
      names: s.names,
      zone: s.zone,
      stride: s.step,
      yaw,
      source,
      iosSteps,
      learnedAt: s.learnedAt,
      zones: s.zones,
      doors: s.doors,
      cells: s.cells,
      guess: s.guess,
      native: s.native,
      nativePose: s.nativePose,
      detail: s.photos ? {...s.photos.state} : null,
      trackingEpoch: s.trackingEpoch,
      lost: s.lost,
      lastProbe: s.lastProbe,
      quality: s.quality,
      modelError: s.modelError,
      canCamera: s.canCamera,
      prompt: !s.lookup ? guidance(s, Date.now()) : '',
      cameraOn: s.cameraOn,
      faces: s.faces,
      draft: s.draft,
      aim: s.aim,
      lastRoom: s.lastRoom,
      depthReady: s.depthReady,
      weakDepth: Date.now() < s.weakUntil,
      rescanning: s.rescanning,
      rescanHint: Date.now() < s.rescanUntil ? s.rescanHint : '',
      surfaces: s.surfaces,
      capacity: s.capacity,
      count: (s.surfaces?.length ? s.surfaces : s.views).reduce(
        (n, v) => n + (v.count ?? (v.cloud?.length || 0) / 12),
        0,
      ),
      active: Date.now() - at < 1200,
      seconds: (Date.now() - s.start) / 1000,
      scan: s.sweep && { ...s.sweep.result(), guide: s.guide },
      reason: s.reason,
      ...guidanceAngles(s),
      ready: s.ready,
      fix: s.fix,
      lookup: s.lookup,
    })
  }
  function finish(keep) {
    const s = ref.current
    if (!s) return
    ref.current = null
    s.stop()
    setSheet(null)
    setError('')
    setTab('Map')
    if (s.lookup) {
      setMap(s.saved)
      setMode('done')
    } else if (keep && (s.photos?.state.total || s.views.length || s.surfaces.length || s.rooms.length || s.path.length > 1)) {
      try {
        setMap(saveMap(s))
        if (s.native && (s.surfaces.length || s.rooms.length)) setTab('3D')
        reload()
        setMode('done')
      } catch {
        setMap({ ...s, stride: s.step })
        setError(
          'Storage full or unavailable. This map is only in memory. Save a copy on the Mac if the dashboard is still open.',
        )
        setMode('done')
      }
    } else {
      setMap(blank)
      setMode('home')
    }
  }
  function saveWalk() {
    const s = ref.current
    if(s?.photos?.state.busy){setError('Wait for the photo to finish.');return}
    if (!s?.native || s.lookup || (!s.draft && s.views.length)) return finish(true)
    const issue = s.draft
      ? 'This room is still open. Turn in place until the outline closes, or use Pin corners. Saving now leaves out this unfinished outline.'
      : 'Track me needs a recognizable view. Face a doorway or bookshelf and pause until the view count increases.'
    Alert.alert(s.draft ? 'Finish this room?' : 'No views for Track me yet', issue, [
      { text: 'Keep scanning', style: 'cancel' },
      {
        text: 'Save anyway',
        onPress: () => {
          if (ref.current === s) finish(true)
        },
      },
    ])
  }
  function cancel() {
    const s = ref.current
    if (!s || (!s.views.length && !s.surfaces.length && !s.rooms.length && s.path.length < 2))
      return finish(false)
    Alert.alert('Discard this scan?', s.detailRun?'This discards the map. Photo files are separate and will remain on your Mac or in the transfer queue.':'Saved maps will stay on this iPhone.', [
      { text: 'Keep scanning', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => finish(false) },
    ])
  }
  async function camera() {
    if (permission?.granted || (await requestCamera()).granted) return true
    setError('Allow camera access for this app in iPhone Settings.')
    return false
  }
  async function load(file, locate = false) {
    try {
      const data = await readMap(file)
      setTab(data.native && (data.surfaces?.length || data.rooms.length) ? '3D' : 'Map')
      setMap(data)
      setError('')
      if (locate) await start(data)
      else setMode('done')
    } catch {
      setError('This map could not be read. Try another saved map.')
    }
  }
  async function start(saved, detail=false) {
    const lookup = !!saved,
      lens = lookup ? saved.lens || 1.35 : Number(height.replace(',', '.')),
      step = lookup ? saved.stride : Number(stride.replace(',', '.'))
    if (!lookup && !(lens >= 0.5 && lens <= 2.3 && step >= 0.25 && step <= 1.4)) {
      setSettings(true)
      setError('Check your camera height and step length in meters.')
      return
    }
    if (ref.current) return
    if (!pair) {
      if (await camera()) setMode('pair')
      return
    }
    setMode('starting')
    setError('')
    setLink('Connecting…')
    let channel, subscription, counter, loop
    const timers = []
    const tracking = tracker(step)
    const s = {
      detailRun: detail && !lookup ? randomUUID().toLowerCase() : undefined,
      tracker: tracking,
      native: false,
      recent: [],
      floorIds: [],
      zones: saved?.zones || [],
      doors: saved?.doors || [],
      cells: saved?.cells || [],
      observations: saved?.observations || [],
      cameraOn: !lookup,
      lookup,
      saved,
      path: saved?.path || tracking.state.path,
      rooms: saved?.rooms || [],
      views: saved?.views || [],
      surfaces: saved?.surfaces || [],
      latency: saved?.latency || [],
      names: saved?.names || ['Home'],
      zone: 0,
      lens,
      step,
      start: Date.now(),
      reason: lookup ? 'busy' : '',
      fix: null,
      ready: false,
      stop() {
        s.photos?.stop()
        loop?.stop()
        s.release?.()
        subscription?.remove()
        counter?.remove()
        timers.forEach(clearInterval)
        channel?.stop()
      },
    }
    ref.current = s
    try {
      s.canCamera = !!(permission?.granted || (await requestCamera()).granted)
      if (!s.canCamera && !lookup) throw Error('Allow Camera in iPhone Settings to map your home.')
      if (!lookup && !scanner) {
        if (!(await DeviceMotion.requestPermissionsAsync()).granted)
          throw Error('Allow Motion & Fitness for this app in iPhone Settings.')
        if (!(await DeviceMotion.isAvailableAsync()))
          throw Error('Motion sensors unavailable. Check Motion & Fitness in Settings.')
      }
      if (s !== ref.current) return
      channel = await connect(pair)
      if (s !== ref.current) {
        channel.stop()
        return
      }
      await instruments(s, channel, () => s === ref.current)
      if (s !== ref.current) return
      if(s.detailRun && !s.native)throw Error('Photo tours require available LiDAR. Try Scan a room instead.')
      if(s.detailRun){
        const job=uploads.current
        s.photos=detailSurvey(s, data=>scanner.detailShot(data),()=>job?.add(s.detailRun))
      }
      if (!lookup && s.native) roomDraft(s)
      if (!lookup && !s.native) {
        if (scanner && !(await DeviceMotion.requestPermissionsAsync()).granted)
          throw Error('Allow Motion & Fitness in Settings for step tracking.')
        DeviceMotion.setUpdateInterval(35)
        subscription = DeviceMotion.addListener((event) => {
          if (s !== ref.current) return
          stepMotion(s, event)
          if (s.sweep && tracking.state.aim) {
            const aim = tracking.state.aim
            const hit = s.sweep.read(s.path.at(-1), aim)
            s.guide = hit.valid
              ? hit.distance.toFixed(1) + ' m  ·  Keep turning'
              : aim.level
                ? 'Tilt down to the floor'
                : 'Hold in portrait, top edge up'
          }
        })
        Pedometer.isAvailableAsync()
          .then((ok) => {
            if (ok && s === ref.current)
              counter = Pedometer.watchStepCount(({ steps }) => {
                if (s === ref.current) tracking.pedometer(steps, Date.now())
              })
          })
          .catch(() => {})
      }
      async function send() {
        if (s !== ref.current) return
        const { yaw, at, samples } = tracking.state
        const pos = lookup ? s.fix : s.nativePose || s.path.at(-1)
        try {
          const ms = await channel.send(
            pos,
            s.rooms,
            s.trackingEpoch || 0,
            lookup
              ? undefined
              : {
                  steps: s.native ? 0 : s.path.length - 1,
                  yaw,
                  active: !!samples && !s.lost && Date.now() - at < 1200,
                  scanning: !!s.sweep,
                },
            { ...mapContext(s, lookup, s.fix, s.reason), surfaceCount: loop?.surfaceCount() },
            loop?.repair,
          )
          if (ms && s === ref.current) {
            setLink('Mac connected')
          }
        } catch (e) {
          if (s === ref.current) setLink(e.message === 'No match' ? 'Pair again' : 'Mac offline')
        }
      }
      s.send = send
      loop = visualLoop(
        s,
        channel,
        () => (s.native ? scanner.sample() : snapshot(lensRef.current)),
        () => {
          refresh(s)
          send()
        },
      )
      s.rescan = loop.rescan
      s.start = Date.now()
      setTab(s.native && !s.lookup ? 'Scan' : 'Map')
      timers.push(
        setInterval(send, s.native ? 300 : 550),
        setInterval(() => {
          if (s.lookup && !s.cameraOn && s.canCamera && Date.now() - s.start > 1800) s.cameraOn = true
          if (s.cameraOn && s.canCamera) loop.tick()
          s.photos?.tick()
          if (s.lookup && s.guess && recentSignals(s, Date.now()).length < 3) s.guess = null
          if (s.lookup && s.lost) {
            s.fix = null
            s.reason = 'busy'
          }
          refresh(s)
        }, 180),
      )
      refresh(s)
      setMode('walk')
      send()
    } catch (e) {
      if (s !== ref.current) return
      s.stop()
      ref.current = null
      setMode('home')
      setError(e.message)
    }
  }
  function beginRoom() {
    const s = ref.current
    if (!s) return
    if (s.native) return openRoom(false)
    s.sweep = sweep(s.lens)
    s.guide = 'Aim at the base of a wall'
    refresh(s)
  }
  function leaveRoom(save) {
    const s = ref.current
    if (!s?.sweep) return
    if (save) {
      const result = s.sweep.result()
      if (!result.ready) return
      updateRoom(s, result.room)
    }
    s.sweep = null
    refresh(s)
    s.send()
  }
  function openRoom(rename) {
    const s = ref.current
    if (!s) return
    const zone = rename ? s.zone || s.zones.at(-1) : 0
    s.naming = true
    setError('')
    setSheet({ zone, suggested: zone ? s.names[zone] : s.draft?.name || 'Room ' + (s.rooms.length + 1) })
  }
  function closeSheet() {
    if (ref.current) ref.current.naming = false
    setSheet(null)
  }
  function chooseRoom(label, method) {
    const s = ref.current
    if (!s || !sheet) return
    const name = label.trim().replace(/\s+/g, ' ').slice(0, 32) || sheet.suggested
    if (method === 'rename') {
      s.names[sheet.zone] = name
      if (s.lastRoom && s.zones.at(-1) === sheet.zone) s.lastRoom.name = name
    } else {
      if (method === 'sweep' && s.draft && !s.draft.manual) s.draft.name = name
      else roomDraft(s, name, method === 'manual')
      s.zone = 0
      setTab('Scan')
    }
    closeSheet()
    refresh(s)
    s.send()
  }
  async function markCorner(here) {
    const s = ref.current,
      draft = s?.draft
    if (!draft?.manual || draft.busy) return
    draft.busy = true
    try {
      const point = here ? s.nativePose : await scanner.corner()
      if (ref.current !== s || draft !== s.draft) return
      setError(pinCorner(s, point))
      refresh(s)
    } catch {
      setError('No depth at that spot. Move to the corner and tap Use my spot.')
    } finally {
      draft.busy = false
    }
  }
  function closeRoom() {
    const s = ref.current
    if (!s?.draft?.manual) return
    const message = finishRoom(s)
    setError(message)
    if (!message) setTab('3D')
    refresh(s)
    s.send()
  }
  function nameRoom() {
    const s = ref.current
    if (!s) return
    s.naming = true
    Alert.prompt(
      'Name this area',
      'Views here and ahead will use this name. Change it when you enter the next room.',
      [
        {
          text: 'Cancel',
          style: 'cancel',
          onPress: () => {
            s.naming = false
          },
        },
        {
          text: 'Use name',
          onPress: (value) => {
            if (s !== ref.current) return
            if (s.zones.includes(s.zone) && value?.trim()) s.names[s.zone] = value.trim().slice(0, 32)
            else markArea(s, value)
            s.naming = false
            refresh(s)
            s.send()
          },
        },
      ],
      'plain-text',
    )
  }
  const { path, rooms, views, names, zone, lookup, scan, fix } = map
  const steps = path.length - 1,
    walking = mode === 'walk'
  const offline = walking && ['Mac offline', 'Pair again'].includes(link)
  const latest = library.find((item) => !item.legacy)
  const meters = path.reduce(
    (v, p, i) =>
      i && (p.seg ?? 0) === (path[i - 1].seg ?? 0)
        ? v + Math.hypot(p.x - path[i - 1].x, p.z - path[i - 1].z)
        : v,
    0,
  )
  const hint = offline
    ? 'Check Wi-Fi. After a hub restart, stop and scan the new QR.'
    : map.lost
      ? 'Tracking paused. Face the last doorway and hold still.'
      : lookup && !map.canCamera
        ? 'Camera off. Only a rough room estimate may be possible.'
        : lookup && !map.cameraOn
          ? 'Checking network and magnetic readings…'
          : !map.ready
            ? 'Starting the camera…'
            : !lookup && !map.active
              ? 'Waiting for motion. Check Motion & Fitness in Settings.'
              : turnHint(map.turn, map.tiltBy) || locateHints[map.reason] || map.prompt || 'Hold still facing a known landmark.'
  const nativeHint = map.draft?.manual
    ? 'Aim at each wall corner in order and tap Pin corner. Finish after at least three.'
    : !map.depthReady
      ? 'Waiting for LiDAR. Point at a nearby wall in good light.'
      : map.aim && map.aim < 0.55
        ? 'Too close. Give the camera more space to see the wall and nearby corners.'
        : map.weakDepth
          ? surfaceCues.sparse
          : map.draft
            ? sweepHint(map.draft, map.yaw)
            : capacityHint(views.length, map.surfaces?.length, map.capacity)
              ? map.prompt
              : map.lastRoom && Date.now() - map.lastRoom.at < 4500
                ? map.lastRoom.name +
                  ' · ' +
                  map.lastRoom.area.toFixed(1) +
                  ' m² approx. Capture high and low before moving on.'
                : !zone
                  ? 'Keep walking through the hall. Tap Next room near the middle of the next space.'
                  : map.prompt
  const tooFast = ref.current?.angularSpeed > 65 || ref.current?.speed > 1.55
  const scanHint =
    lookup || !map.ready || map.lost || offline || ['offline', 'camera'].includes(map.reason)
      ? hint
      : tooFast
        ? 'Slow down so the scanner can keep up.'
        : !map.native
          ? hint
          : !map.draft && map.lastRoom && !views.length
            ? 'Room created. Pause at a doorway or bookshelf for a view that Track me can recognize.'
            : nativeHint
  const matched = fix ? matchLabel(map, fix, fix.index) : null
  const countLabel = map.native ? meters.toFixed(1) + ' m' : steps + ' steps'
  const stats = map.lastProbe
    ? (map.lastProbe.ms == null ? 'Probe missed' : map.lastProbe.ms + ' ms') +
      (map.lastProbe.dbm != null ? ' · ' + map.lastProbe.dbm + ' dBm' : '')
    : 'Testing link…'
  const pairButton = (
    <Button
      light={!!pair}
      title={pair ? 'Pair another Mac' : 'Scan the Mac QR'}
      onPress={async () => {
        if (await camera()) {
          returnToMap.current = mode === 'done'
          setMode('pair')
        }
      }}
    />
  )
  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.row}>
        <Text style={styles.logo}>WalkTrace</Text>
        <Text style={[styles.badge, offline && { color: '#ab451e' }]}>
          {walking ? link : preview || (pair ? hubStatus : 'Pair to begin')}
        </Text>
      </View>
      {mode === 'home' ? (
        <ScrollView contentContainerStyle={styles.stack} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>
            {scanner ? 'Scan your home' : latest ? 'Find your spot' : 'Map your home'}
          </Text>
          <Text style={styles.copy}>
            {!pair
              ? 'Scan the code on your Mac dashboard to connect.'
              : hubStatus === 'Mac offline'
                ? 'Join the same Wi-Fi as your Mac and allow Local Network in iPhone Settings for WalkTrace. If the Mac restarted, scan the new code.'
                : scanner
                  ? 'Start in the middle of one room. The live mesh shows the surfaces you’ve measured.'
                  : latest
                    ? 'Stand still and face a place you mapped. Your iPhone and Mac will show the closest matching spot.'
                    : 'Walk through the rooms you want to recognize. Your camera learns the view as you go.'}
          </Text>
          {pair ? (
            <>
              {hubStatus === 'Mac offline' && !settings && pairButton}
              {scanner?.detailShot && <>
                <Button title="Scan a photo tour" onPress={()=>start(null,true)} />
                <Text style={styles.small}>Start in the center. Follow three rings, then walk to the next spot. Full photos, including areas without LiDAR, transfer privately to this Mac. Keep the app open.</Text>
                {syncNote}
              </>}
              <Button light={!!scanner?.detailShot}
                title={scanner ? 'Scan a room' : latest ? 'Map a new walk' : 'Map my home'}
                onPress={() => start()}
              />
              {latest && <Button light title="Track me" onPress={() => load(latest.file, true)} />}
            </>
          ) : (
            pairButton
          )}
          {(scanner || !latest) && (
            <View style={styles.card}>
              <Text style={styles.label}>1 Scan the walls</Text>
              <Text style={styles.copy}>
                {scanner
                  ? 'Hold upright. Turn slowly. Use Scan for the live mesh and 3D to rotate the model.'
                  : 'Walk slowly and pause at a few landmarks until green dots appear.'}
              </Text>
              <Text style={styles.label}>2 Make rooms</Text>
              <Text style={styles.copy}>
                {scanner
                  ? 'Turn in place to trace the walls, or tap Pin corners. After each doorway tap Next room. Save map when done.'
                  : 'Use Name room as you enter. Use Trace a room for walls. Tap Save map when done.'}
              </Text>
              <Text style={styles.label}>3 Test a different spot</Text>
              <Text style={styles.copy}>
                Return to a previous spot. Tap Track me and face a familiar landmark.
              </Text>
            </View>
          )}
          <Text style={styles.small}>{privacy}</Text>
          {!!library.length && (
            <View style={styles.card}>
              <Text style={styles.label}>On this iPhone</Text>
              {library.map((item) => (
                <Pressable
                  accessibilityRole="button"
                  style={styles.row}
                  key={item.file}
                  onPress={() => load(item.file)}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={styles.label}>
                      {item.legacy
                        ? 'Saved route · no visual matching'
                        : item === latest
                          ? 'Current map'
                          : 'Saved map'}
                    </Text>
                    <Text style={styles.small}>{new Date(item.date).toLocaleString()}</Text>
                  </View>
                  <Text style={styles.badge}>Open ›</Text>
                </Pressable>
              ))}
            </View>
          )}
          <Button
            light
            title={settings ? 'Hide settings' : 'Measurements and pairing'}
            onPress={() => setSettings(!settings)}
          />
          {settings && (
            <View style={styles.card}>
              <Text style={styles.label}>Camera height above floor · meters</Text>
              <TextInput
                style={styles.input}
                accessibilityLabel="Camera height"
                value={height}
                keyboardType="decimal-pad"
                onChangeText={setHeight}
              />
              <Text style={styles.label}>Length of one step · meters</Text>
              <TextInput
                style={styles.input}
                accessibilityLabel="Step length"
                value={stride}
                keyboardType="decimal-pad"
                onChangeText={setStride}
              />
              {pair && pairButton}
            </View>
          )}
        </ScrollView>
      ) : mode === 'pair' ? (
        <View style={styles.stack}>
          <Text style={styles.title}>Scan the Mac code</Text>
          <CameraView
            style={{ height: 320 }}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              const p = parsePair(data)
              if (p) {
                setPair(p)
                setSettings(false)
                setMode(returnToMap.current ? 'done' : 'home')
                setError('')
              }
            }}
          />
          <Button light title="Cancel" onPress={() => setMode(returnToMap.current ? 'done' : 'home')} />
        </View>
      ) : mode === 'starting' ? (
        <Text style={styles.copy}>Connecting to your Mac…</Text>
      ) : walking ? (
        <View style={styles.body}>
          <View style={{ minHeight: 82, gap: 4 }}>
            <Text
              accessibilityLiveRegion="polite"
              adjustsFontSizeToFit
              minimumFontScale={0.68}
              style={[styles.logo, { fontSize: 21 }]}
              numberOfLines={1}
            >
              {lookup
                ? fix
                  ? matched
                  : map.guess
                    ? 'Likely near ' + names[map.guess]
                    : 'Finding your spot…'
                : map.native
                  ? (map.draft?.name ||
                      (map.draft ? 'Room ' + (rooms.length + 1) : names[zone] || 'Home')) +
                    ' · ' +
                    rooms.length +
                    (rooms.length === 1 ? ' room' : ' rooms') +
                    ' · ' +
                    countLabel
                  : scan
                    ? scan.ready
                      ? 'Outline ready'
                      : scan.percent + '% traced · turn slowly'
                    : names[zone] + ' · ' + countLabel + ' · ' + views.length + ' views'}
            </Text>
            <Text style={styles.label} numberOfLines={3}>
              {scan
                ? 'Stand in the center. Turn in place with the ring where each wall meets the floor.'
                : lookup && fix
                  ? positionText(fix) + (fix.aligned ? '  ·  Depth estimate' : '  ·  Closest view')
                  : map.rescanning ? 'Hold still. Checking the center of the camera view…'
                    : (map.detail && !map.draft?.manual && map.detail.guide) || (!map.lost && !offline && map.rescanHint) || scanHint}
            </Text>
          </View>
          {!map.native && map.cameraOn && map.canCamera && (
            <View
              style={[
                styles.camera,
                { height: previewHeight },
                tab !== 'Map' &&
                  !scan && { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0.001 },
              ]}
            >
              <CameraView
                style={StyleSheet.absoluteFill}
                ref={lensRef}
                facing="back"
                pictureSize="640x480"
                animateShutter={false}
                onCameraReady={() => {
                  if (ref.current) ref.current.ready = true
                }}
                onMountError={() => setError('Camera unavailable. Close the scan and retry.')}
              />
              {scan && <View pointerEvents="none" style={styles.cross} />}
              <Text style={styles.range} numberOfLines={1}>
                {scan
                  ? scan.guide
                  : lookup
                    ? fix
                      ? 'View matched'
                      : 'Comparing ' + views.length + ' saved views'
                    : views.length
                      ? views.length >= (map.capacity ?? mapCapacity)
                        ? 'Map full'
                        : Date.now() - map.learnedAt < 950
                          ? '✓  View ' + views.length + ' learned'
                          : 'Move or turn for another view'
                      : 'Looking for detail…'}
              </Text>
            </View>
          )}
          <MapPanel map={map} walking mode={tab} onMode={setTab} />
          {map.detail && !map.draft?.manual && <View style={styles.row}>
            <View style={{flex:1}}>
              <Text style={styles.label} numberOfLines={1}>{map.detail.total} photos{map.detail.width?' · '+map.detail.width+' px':''}</Text>
              <Text style={styles.small} numberOfLines={1}>{transfer.warning || (transfer.count ? transfer.count+' queued · keep open' : map.detail.total?'Sent to Mac':'Full detail')}</Text>
            </View>
            <Button light disabled={map.detail.busy} title={map.detail.active?'Walk':'Start 360°'} onPress={()=>{ref.current?.photos?.toggle();setTab('Scan')}} />
          </View>}
          {!scan && (
            <Text style={styles.small} numberOfLines={1}>
              {map.native && !lookup
                ? views.length + ' views · '
                : map.cameraOn && map.canCamera
                  ? 'Camera on · '
                  : ''}
              {stats}
              {map.quality && map.quality !== 'unknown' ? ' · Link ' + map.quality : ''}
              {map.count ? ' · ' + map.count + ' points' : ''}
              {map.modelError ? ' · Retrying 3D sync' : ''}
            </Text>
          )}
          {lookup ? (
            <Button title="Stop locating" onPress={() => finish(false)} />
          ) : map.native && map.draft?.manual ? (
            <>
              <View style={styles.actions}>
                <View style={{ flex: 1 }}>
                  <Button
                    title="Pin corner"
                    disabled={!map.ready || tab !== 'Scan'}
                    onPress={() => markCorner(false)}
                  />
                </View>
                <Button light title="Use my spot" disabled={!map.ready} onPress={() => markCorner(true)} />
              </View>
              <View style={styles.actions}>
                <Button
                  light
                  title={map.draft.corners.length ? 'Undo' : 'Back'}
                  onPress={() => {
                    const s = ref.current
                    if (!s?.draft) return
                    if (s.draft.corners.length) s.draft.corners.pop()
                    else s.draft = s.draft.automatic || (s.rooms.length ? null : undefined)
                    setError('')
                    refresh(s)
                  }}
                />
                <View style={{ flex: 1 }}>
                  <Button
                    title={'Finish room · ' + map.draft.corners.length}
                    disabled={map.draft.corners.length < 3}
                    onPress={closeRoom}
                  />
                </View>
              </View>
            </>
          ) : scan ? (
            <View style={styles.row}>
              <Button light title="Cancel trace" onPress={() => leaveRoom(false)} />
              <Button title="Save room" disabled={!scan.ready} onPress={() => leaveRoom(true)} />
            </View>
          ) : (
            <>
              <View style={styles.actions}>
                <View style={{ flex: 1 }}>
                  {map.native ? (
                    <Button
                      light={!map.draft}
                      title={map.draft ? 'Create room' : 'Name room'}
                      onPress={() => openRoom(!map.draft)}
                    />
                  ) : (
                    <Button light title="Name room" disabled={names.length >= 40} onPress={nameRoom} />
                  )}
                </View>
                <View style={{ flex: 1 }}>
                  <Button
                    light
                    title={map.native ? (map.draft ? 'Pin corners' : 'Next room') : 'Trace a room'}
                    disabled={(!map.native && (map.lost || !map.active)) || rooms.length >= 16}
                    onPress={() => {
                      const s = ref.current
                      if (s?.native && s.draft) {
                        const automatic = s.draft
                        roomDraft(s, automatic.name, true).automatic = automatic
                        setTab('Scan')
                        refresh(s)
                      } else beginRoom()
                    }}
                  />
                </View>
              </View>
              <View style={styles.actions}>
                <Button light title="Cancel" onPress={cancel} />
                {map.native && (tab === 'Scan' || tab === '3D') && (
                  <Button
                    light
                    title={map.rescanning ? 'Checking…' : 'Rescan'}
                    disabled={!map.ready || map.lost || offline || map.rescanning || !map.depthReady ||
                      !map.surfaces?.length || map.surfaces.length >= (map.capacity ?? mapCapacity)}
                    onPress={() => {
                      const s = ref.current
                      if (!s) return
                      s.rescan?.()
                      refresh(s)
                    }}
                  />
                )}
                <View style={{ flex: 1 }}>
                  <Button
                    title={views.length || rooms.length || map.surfaces?.length ? 'Save map' : 'Save route'}
                    disabled={!!map.detail?.busy || (!views.length && !steps && !rooms.length && !map.surfaces?.length && !map.detail?.total)}
                    onPress={saveWalk}
                  />
                </View>
              </View>
            </>
          )}
        </View>
      ) : (
        <View style={styles.body}>
          <Text style={styles.title}>
            {map.file && (rooms.length || views.length || map.surfaces?.length)
              ? 'Your saved map'
              : map.file
                ? 'Previous walk'
                : 'Map preview'}
          </Text>
          <View style={styles.row}>
            <Stat name="Rooms" value={rooms.length} />
            <Stat name="Distance" value={meters.toFixed(1) + ' m'} />
            <Stat name="Views" value={views.length} />
          </View>
          <MapPanel map={map} mode={tab} onMode={setTab} />
          {syncNote}
          {!!map.detailRun && !transfer.count && <Text style={styles.small}>Open Photo tours on the Mac to inspect this scan.</Text>}
          {preview ? (
            <>
              <Text style={styles.copy}>
                Open the dashboard on your Mac. Keep this screen open to share the saved map and Wi-Fi
                readings.
              </Text>
              <Button title="Stop sharing" onPress={stopPreview} />
            </>
          ) : (
            <>
              <Text style={styles.copy}>
                {map.native && !map.surfaces?.length && !views.some((v) => v.cloud) && !rooms.length
                  ? 'This walk has no 3D surfaces or room outlines. Tap Home, then Scan a room to capture the walls.'
                  : !views.length
                    ? 'No recognizable views were saved. For Track me, start another walk and pause at a doorway until you see a green dot.'
                    : steps < 2
                      ? 'Only a short area is mapped. Try the saved view or walk farther on a new scan.'
                      : 'Return to a mapped spot. Hold still facing a familiar landmark.'}
              </Text>
              <Text style={styles.small}>
                {views.length ? 'Track me uses the camera. ' : ''}View on Mac shares this saved map with the
                camera off.
              </Text>
              {pair ? (
                <View style={styles.actions}>
                  {!!views.length && (
                    <View style={{ flex: 1 }}>
                      <Button title="Track me" onPress={() => start(map)} />
                    </View>
                  )}
                  <View style={{ flex: 1 }}>
                    <Button light={!!views.length} title="View on Mac" onPress={showOnMac} />
                  </View>
                </View>
              ) : (
                pairButton
              )}
              {editing && (
                <RoomEditor
                  map={map}
                  Button={Button}
                  styles={styles}
                  close={() => setEditing(false)}
                  saved={(newMap) => {
                    setMap(newMap)
                    reload()
                    setTab('Map')
                    setEditing(false)
                  }}
                />
              )}
              <View style={styles.row}>
                <Button
                  light
                  title="Home"
                  onPress={() => {
                    setError('')
                    setMap(blank)
                    setMode('home')
                  }}
                />
                {!!map.file && !!(views.length || rooms.length) && !!map.zones && (
                  <Button light title="Edit room" onPress={() => setEditing(true)} />
                )}
                {!!map.file && (
                  <Button
                    light
                    title="Delete"
                    onPress={() =>
                      Alert.alert(
                        'Delete this map?',
                        'This removes this walk and its saved views from the phone.',
                        [
                          { text: 'Keep', style: 'cancel' },
                          {
                            text: 'Delete',
                            style: 'destructive',
                            onPress: () => {
                              try {
                                deleteMap(map.file)
                                setError('')
                                reload()
                                setMap(blank)
                                setMode('home')
                              } catch {
                                setError('Could not remove map.')
                              }
                            },
                          },
                        ],
                      )
                    }
                  />
                )}
              </View>
            </>
          )}
        </View>
      )}
      {sheet && (
        <RoomSheet
          suggested={sheet.suggested}
          rename={!!sheet.zone}
          cancel={closeSheet}
          select={chooseRoom}
          Button={Button}
          styles={styles}
        />
      )}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </SafeAreaView>
  )
}
export default function App() {
  return (
    <SafeAreaProvider>
      <Walk />
    </SafeAreaProvider>
  )
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: '#f7f9f6', paddingHorizontal: 18, paddingBottom: 10, gap: 10 },
  small: { fontSize: 13, lineHeight: 18, color: '#44625c' },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 6,
  },
  logo: { fontSize: 24, fontWeight: '800', letterSpacing: -1, color: '#083d37' },
  badge: { color: '#006759', fontWeight: '600', fontSize: 13 },
  title: { fontSize: 30, lineHeight: 36, fontWeight: '700', letterSpacing: -1, color: '#153935' },
  stack: { gap: 16, paddingBottom: 22 },
  body: { flex: 1, gap: 9 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  copy: { color: '#44625c', fontSize: 16, lineHeight: 23 },
  label: { color: '#284b42', fontSize: 15, fontWeight: '600' },
  input: { backgroundColor: '#f3f7f4', borderRadius: 10, padding: 12, fontSize: 18, color: '#103b35' },
  card: { padding: 18, gap: 12, backgroundColor: 'white', borderRadius: 20 },
  button: { paddingHorizontal: 12, backgroundColor: '#007969', paddingVertical: 15, borderRadius: 15 },
  camera: {
    borderRadius: 20,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#11201e',
  },
  cross: {
    width: 22,
    height: 22,
    borderRadius: 12,
    borderWidth: 3,
    borderColor: 'white',
    backgroundColor: '#008d7899',
  },
  range: {
    position: 'absolute',
    bottom: 10,
    backgroundColor: '#133331cc',
    color: 'white',
    padding: 10,
    borderRadius: 8,
    fontWeight: '600',
    overflow: 'hidden',
  },
  error: { fontSize: 15, lineHeight: 20, color: '#90321f', paddingBottom: 6 },
  map: { flex: 1, backgroundColor: '#fff', borderRadius: 18 },
})
