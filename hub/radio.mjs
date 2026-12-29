import { readFile } from 'node:fs/promises'
// Optional integration point for an authorized local AP collector.
// Require a fresh sample for this specific paired device. No router login.
export function signal(sample, device, now) {
  if (
    !device ||
    sample?.device !== device ||
    !Number.isSafeInteger(sample.at) ||
    sample.at > now + 250 ||
    now - sample.at > 2000 ||
    !Number.isFinite(sample.dbm) ||
    sample.dbm < -110 ||
    sample.dbm >= 0
  )
    return null
  return sample.dbm
}
export async function readSignal(now) {
  const file = process.env.WALKTRACE_RSSI_FILE
  if (!file || !process.env.WALKTRACE_DEVICE) return null
  try {
    return signal(JSON.parse(await readFile(file, 'utf8')), process.env.WALKTRACE_DEVICE, now)
  } catch {
    return null
  }
}
