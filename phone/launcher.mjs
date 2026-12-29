import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'node:net'
import { request } from 'node:http'

const cli = 'node_modules/expo/bin/cli'
const cwd = new URL('./', import.meta.url)
const env = { ...process.env, EXPO_NO_TELEMETRY: '1' }
const headers = { Accept: 'application/expo+json', 'Expo-Platform': 'ios' }
const local = 'http://127.0.0.1:8083/'
export async function signedIn() {
  try {
    await promisify(execFile)(process.execPath, [cli, 'whoami'], { cwd, env, timeout: 12000 })
    return true
  } catch {
    return false
  }
}

// Keep Expo's development server on loopback. Only the launch manifest,
// bundle and status are forwarded. Leave Expo's identity and signatures intact.
export function launcher(address) {
  let stage = 'checking',
    bundlePath,
    metro
  const stop = () => {
    metro?.kill()
  }
  process.once('exit', stop)
  process.once('SIGINT', () => {
    stop()
    process.exit(0)
  })
  process.once('SIGTERM', () => {
    stop()
    process.exit(0)
  })
  async function start() {
    while (!(await signedIn())) {
      stage = 'login'
      await delay(3500)
    }
    stage = 'building'
    const guard = createServer()
    guard.listen(8083, '127.0.0.1')
    await once(guard, 'listening')
    await new Promise((resolve) => guard.close(resolve))
    metro = spawn(
      process.execPath,
      [cli, 'start', '--localhost', '--go', '--no-dev', '--minify', '--port', '8083', '--max-workers', '2'],
      {
        cwd,
        env: { ...env, EXPO_PACKAGER_PROXY_URL: 'http://' + address, CI: '1' },
        stdio: ['ignore', 'ignore', 'inherit'],
      },
    )
    metro.once('exit', () => {
      stage = 'failed'
    })
    for (let i = 0; i < 80; i++) {
      if (metro.exitCode !== null) throw Error('Expo stopped during launch')
      await delay(400)
      const res = await fetch(local, { headers, signal: AbortSignal.timeout(10000) }).catch(() => null)
      if (!res?.ok) continue
      const m = await res.json()
      if (!m.extra?.expoGo?.username)
        throw Error('Expo did not return the signed-in account. Sign in and restart.')
      const url = new URL(m.launchAsset.url)
      if (url.host !== address || url.pathname !== '/index.bundle')
        throw Error('Unexpected Expo bundle address')
      bundlePath = url.pathname + url.search
      const bundle = await fetch(new URL(bundlePath, local))
      if (!bundle.ok) throw Error('Expo bundle failed')
      await bundle.arrayBuffer()
      stage = 'ready'
      console.log('Signed-in iPhone launch ready')
      return
    }
    throw Error('No Expo manifest')
  }
  start().catch((e) => {
    stage = 'failed'
    stop()
    console.error('iPhone launcher failed.', e.message)
  })
  return {
    status: () => stage,
    proxy(req, res, path) {
      if (stage !== 'ready') {
        res.writeHead(503)
        res.end('Open the Mac dashboard to finish Expo sign-in.')
        return
      }
      const forwarded = {}
      for (const name of [
        'accept',
        'expo-platform',
        'expo-protocol-version',
        'expo-sfv-version',
        'expo-expect-signature',
        'expo-runtime-version',
        'expo-sdk-version',
        'user-agent',
      ]) {
        if (req.headers[name]) forwarded[name] = req.headers[name]
      }
      if (!forwarded['expo-platform']) forwarded['expo-platform'] = 'ios'
      const target = path === '/index.bundle' ? bundlePath : path === '/status' ? '/status' : '/'
      const upstream = request(new URL(target, local), { headers: forwarded }, (r) => {
        res.writeHead(r.statusCode, r.headers)
        r.pipe(res)
      })
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502)
        res.end()
      })
      upstream.end()
    },
  }
}
