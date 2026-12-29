import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
export function wiredPhone(devices, target) {
  const phones = devices.map((d) => d.properties).filter((p) =>
    p?.hardware?.reality === 'physical' && p.hardware.productType?.startsWith('iPhone') &&
    p.hardware.udid && (!target || p.hardware.udid === target) &&
    p.connection?.pairingState === 'paired' && p.connection.transportType === 'wired' &&
    p.connection.state === 'connected' &&
    (p.state?.developerModeStatus === 'enabled' || p.state?.developerModeStatus?.enabled != null)
  )
  if (phones.length !== 1) throw Error('Connect one unlocked development iPhone over USB.')
  return phones[0].hardware.udid
}

// Give only this development launch the in-memory pairing code. No URL handler,
// command-line secret, clipboard entry or saved credential is needed.
export async function pairUSB(code, waitWhile) {
  const { stdout } = await run('xcrun', ['devicectl', 'list', 'devices', '-q', '-j', '-'], { timeout: 12000 })
  const target = wiredPhone(JSON.parse(stdout).result.devices, process.env.WALKTRACE_USB_TARGET)
  if (waitWhile) {
    // The phone may have locked while the build finished. Never launch
    // over another active walk, or against a different device.
    const deadline = Date.now() + 15 * 60 * 1000
    while (waitWhile()) {
      const info = await run('xcrun', [
        'devicectl', 'device', 'info', 'lockState', '--device', target, '-q', '-j', '-', '-t', '6',
      ], { timeout: 9000 })
      if (JSON.parse(info.stdout).result.passcodeRequired === false) break
      if (Date.now() >= deadline) throw Error('Unlock the iPhone to pair')
      await new Promise(resolve => setTimeout(resolve, 5000))
    }
    if (!waitWhile()) throw Error('Hub already in use')
  }
  await run('xcrun', [
    'devicectl', 'device', 'process', 'launch', '--device', target, '--timeout', '15',
    'app.walktrace.companion',
  ], { timeout: 20000, env: { ...process.env, DEVICECTL_CHILD_WALKTRACE_PAIRING: code } })
}
