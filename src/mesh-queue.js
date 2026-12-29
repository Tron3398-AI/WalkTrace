import { displayMesh } from './mesh-jobs.js'

// Both WebViews and exported walks are self-contained. Older WebViews can
// deny blob workers, so keep a cooperative one-job-at-a-time fallback.
export function meshQueue() {
  let worker,
    seq = 0,
    timer = 0,
    previous = new WeakMap()
  const pending = new Map()
  function fallback() {
    if (timer || !pending.size) return
    timer = setTimeout(() => {
      timer = 0
      const entry = pending.entries().next().value
      if (!entry) return
      const [id, { job, done }] = entry
      pending.delete(id)
      let result = null
      try {
        result = displayMesh(job)
      } catch {}
      done(result)
      fallback()
    }, 0)
  }
  function stop() {
    worker?.terminate()
    worker = null
    previous = new WeakMap()
    fallback()
  }
  function create() {
    if (worker !== undefined) return
    let url
    try {
      url = URL.createObjectURL(new Blob([__MESH_WORKER__], { type: 'text/javascript' }))
      worker = new Worker(url)
      worker.onmessage = ({ data: { id, result } }) => {
        const entry = pending.get(id)
        pending.delete(id)
        entry?.done(result)
      }
      const target = worker
      worker.onmessageerror = worker.onerror = () => {
        if (worker === target) stop()
      }
    } catch {
      stop()
    } finally {
      if (url) URL.revokeObjectURL(url)
    }
  }
  return {
    run(job, done) {
      create()
      const id = ++seq
      pending.set(id, { job, done })
      if (!worker) return fallback()
      try {
        // A solid update usually adds just one tile. Refer to unchanged
        // immutable inputs by their index in the previous worker message.
        // Keep the complete job in pending for the no-worker fallback.
        if (job.inputs) {
          const next = new WeakMap()
          const inputs = job.inputs.map((source, i) => {
            next.set(source, i)
            return previous.get(source) ?? source
          })
          worker.postMessage({ id, job: { inputs } })
          previous = next
        } else worker.postMessage({ id, job })
      } catch {
        stop()
      }
    },
    clear() {
      pending.clear()
      previous = new WeakMap()
      clearTimeout(timer)
      timer = 0
      if (worker) {
        worker.terminate()
        worker = undefined
      }
    },
  }
}
