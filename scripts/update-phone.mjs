// In-place update from an existing local Release build. No uninstall, signing
// changes, remote downloads or project rebuild on a low-space Mac.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { wiredPhone } from '../hub/usb.mjs'

const bundle = 'app.walktrace.companion'
const app = resolve('.local/device-build/Build/Products/Release-iphoneos/WalkTrace.app')
function run(program, args, input, timeout = 15000) {
  return execFileSync(program, args, {
    input,
    timeout,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
  }).trim()
}
function dev(args, sec = 10) {
  return JSON.parse(
    run('xcrun', ['devicectl', ...args, '-q', '-j', '-', '-t', String(sec)], undefined, (sec + 4) * 1000),
  ).result
}
export function buildInfo() {
  run('codesign', ['--verify', '--deep', '--strict', app])
  const profile = run('security', ['cms', '-D', '-i', app + '/embedded.mobileprovision'])
  const info = readFileSync(app + '/Info.plist')
  const read = (data, key, format = 'raw') => run('plutil', ['-extract', key, format, '-o', '-', '-'], data)
  const targets = JSON.parse(read(profile, 'ProvisionedDevices', 'json'))
  const expires = Date.parse(read(profile, 'ExpirationDate'))
  const version = read(info, 'CFBundleShortVersionString'),
    build = read(info, 'CFBundleVersion')
  const config = JSON.parse(readFileSync('phone/app.json', 'utf8')).expo
  if (
    read(info, 'CFBundleIdentifier') !== bundle ||
    version !== config.version ||
    build !== config.ios.buildNumber ||
    !(expires > Date.now()) ||
    !targets.length ||
    !/^\d+$/.test(build)
  )
    throw Error('Build mismatch')
  return { version, build, expires, targets }
}
export function needsUpdate(previous, release) {
  if (
    previous?.bundleIdentifier !== bundle ||
    previous.builtByDeveloper !== true ||
    !/^\d+$/.test(previous.bundleVersion)
  )
    throw Error('Expected the existing development app')
  if (previous.bundleVersion === release.build && previous.version === release.version) return false
  if (Number(previous.bundleVersion) >= Number(release.build)) throw Error('Cannot replace this build')
  return true
}
async function idle() {
  let reply
  try {
    reply = await fetch('http://127.0.0.1:4199/route', {
      signal: AbortSignal.timeout(2500),
      redirect: 'error',
    })
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') return
    throw e
  }
  const hub = await reply.json()
  if (!reply.ok || hub.stage !== 'installed' || hub.live || hub.context) throw Error('Session busy')
}
async function main() {
  let step = 'No current signed build. Use npm run install:ios to build and sign WalkTrace.'
  try {
    const release = buildInfo()
    console.log(
      'Verified WalkTrace ' +
        release.version +
        ' build ' +
        release.build +
        '. Signing expires ' +
        new Date(release.expires).toLocaleString() +
        '.',
    )
    if (process.argv.includes('--check')) return
    step = 'Connect one unlocked, trusted development iPhone by USB.'
    const devices = dev(['list', 'devices']).devices
    const target = wiredPhone(devices.filter((d) => release.targets.includes(d.properties?.hardware?.udid)))
    const onPhone = (args, sec) => dev(['device', ...args, '--device', target], sec)
    if (onPhone(['info', 'lockState']).passcodeRequired !== false) throw Error('Locked')
    step =
      'Check that the installed WalkTrace development app matches this build. No downgrade was attempted.'
    const installed = () =>
      onPhone(['info', 'apps', '--bundle-id', bundle]).apps.find((a) => a.bundleIdentifier === bundle)
    const update = needsUpdate(installed(), release)
    step = 'End any active scan or saved preview. Let the dashboard clear before updating.'
    await idle()
    if (update) {
      step = 'Xcode could not verify the update. Leave the phone unlocked and check its connection.'
      onPhone(['install', 'app', app], 80)
      if (needsUpdate(installed(), release)) throw Error('Verification failed')
    }
    console.log('WalkTrace ' + release.version + ' verified on the phone. Use Scan the Mac QR to connect.')
    step = 'Update verified. Open WalkTrace on the phone and start the native hub.'
    onPhone(['process', 'launch', bundle], 15)
  } catch {
    console.error(step)
    process.exitCode = 1
  }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main()
