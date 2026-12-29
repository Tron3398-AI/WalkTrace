import { requireOptionalNativeModule } from 'expo'
import { Magnetometer } from 'expo-sensors'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { sweepSpeed } from './capture'
import { acceptPose, inRoom } from './spatial'
import { measureRoom } from './rooms'
import { likelyArea, magneticField, probeStart, probeFinish } from './metrics'
export const scanner = requireOptionalNativeModule('WalkTraceScanner')

export async function instruments(s, channel, alive) {
  const disposables = []
  s.release = () => {
    disposables.forEach((d) => d.remove())
    if (s.native) scanner.stop().catch(() => {})
    deactivateKeepAwake('WalkTrace').catch(() => {})
  }
  activateKeepAwakeAsync('WalkTrace').catch(() => {})
  Magnetometer.isAvailableAsync()
    .then((ok) => {
      if (!ok || !alive()) return
      Magnetometer.setUpdateInterval(250)
      disposables.push(
        Magnetometer.addListener((e) => {
          s.field = magneticField(e, Date.now())
        }),
      )
    })
    .catch(() => {})
  if (scanner && (!s.lookup || s.saved.native) && s.canCamera) {
    disposables.push(
      scanner.addListener('pose', (e) => {
        if (!alive()) return
        const old = s.lost ? null : s.nativePose
        const epoch = s.trackingEpoch
        const now = Date.now()
        acceptPose(s, e, now)
        if (s.ready && old && epoch === s.trackingEpoch && now > old.at) {
          s.speed = (Math.hypot(e.x - old.x, e.z - old.z) * 1000) / (now - old.at)
          s.angularSpeed = sweepSpeed(old, e, now - old.at)
        }
        s.depthReady = !!e.depthReady
        s.aim = e.aim
        s.faces = e.faces || 0
        if (s.ready) measureRoom(s, e)
        s.quality = e.quality
      }),
    )
    s.native = await scanner.start(!s.lookup, s.lens, !!s.detailRun)
    if (s.native) s.cameraOn = true
    if (!alive()) {
      if (s.native) scanner.stop().catch(() => {})
      return
    }
  }
  let probing = false
  async function probe() {
    if (!alive() || probing) return
    const start = probeStart(s, Date.now())
    if (!start) return
    probing = true
    let measured
    try {
      measured = await channel.probe()
    } catch {
    } finally {
      probing = false
    }
    if (!alive()) return
    const obs = probeFinish(s, start, measured)
    if (!obs) return
    s.lastProbe = obs
    if (s.lookup) s.guess = likelyArea(s, Date.now())
    else if (obs.ms != null) {
      s.latency.push({ x: obs.x, z: obs.z, ms: obs.ms })
      if (s.latency.length > 120) s.latency.shift()
    }
  }
  const timer = setInterval(probe, 560)
  disposables.push({ remove: () => clearInterval(timer) })
  probe()
}
export function stepMotion(s, event) {
  const motion = s.tracker.state,
    old = s.path.at(-1),
    now = Date.now()
  s.tracker.motion(event, now)
  const p = s.path.at(-1)
  if (p !== old) {
    if (s.lastStep)
      s.speed = (Math.hypot(p.x - old.x, p.z - old.z) * 1000) / Math.max(280, now - s.lastStep)
    s.lastStep = now
    inRoom(s, p)
  }
  if (now - (s.lastStep || 0) > 1100) s.speed = 0
  s.angularSpeed = Math.hypot(
    event.rotationRate?.alpha || 0,
    event.rotationRate?.beta || 0,
    event.rotationRate?.gamma || 0,
  )
  return motion
}
