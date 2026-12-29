import { Worker } from 'node:worker_threads'
import { repairBatch } from '../phone/capacity.js'

// All vision messages are ordered on one worker. Keep only a small revision
// header here so /route, position updates and probes never wait for OpenCV.
export function visionClient() {
  let worker,
    head,
    seq = 0
  const pending = new Map()
  function start() {
    const current = new Worker(new URL('./vision-worker.mjs', import.meta.url))
    function reset() {
      if (worker !== current) return
      worker = head = undefined
      for (const job of pending.values()) job.reject(Error('Vision worker unavailable'))
      pending.clear()
    }
    current.on('error', reset)
    current.on('exit', reset)
    current.on('message', ({ id, value, error, head: next }) => {
      if (current !== worker) return
      if (next !== undefined) head = next
      const job = pending.get(id)
      if (!job) return
      pending.delete(id)
      if (error) return job.reject(Error('Invalid view'))
      job.resolve(value)
    })
    return current
  }
  async function call(action, input) {
    if (pending.size >= 12) throw Error('Vision queue full')
    worker ??= start()
    const id = ++seq
    return new Promise((resolve, reject) => {
      worker.postMessage({ id, action, input })
      pending.set(id, { resolve, reject })
    })
  }
  return {
    accept: (msg) => call('accept', msg),
    touch(session) {
      worker?.postMessage({ action: 'touch', input: session })
    },
    missing(session, count) {
      const slots = head?.session === session ? head.slots : []
      const result = []
      for (let i = 0; i < count && result.length < repairBatch; i++)
        if (!slots[i]) result.push(i)
      return result
    },
    summary(session) {
      if (!head || head.session !== session) return { version: 0, surfaces: 0 }
      return { version: head.version, surfaces: head.surfaces }
    },
    geometry: (session, since, enhanced) => call('geometry', { session, since, enhanced }),
    close: () => worker?.terminate(),
  }
}
