import assert from 'node:assert/strict'
import test from 'node:test'
import { displayMesh } from '../src/mesh-jobs.js'
import { meshQueue } from '../src/mesh-queue.js'

// Run the browser worker handler with structured clones in both directions.
// Detach each response buffer as postMessage would in the browser.
async function setup(t) {
  const workers = []
  globalThis.__MESH_WORKER__ = ''
  globalThis.Worker = class {
    messages = []
    constructor() {
      workers.push(this)
    }
    postMessage(message) {
      if (this.fail) throw Error('Worker unavailable')
      this.messages.push(structuredClone(message))
    }
    deliver() {
      const data = this.messages.shift()
      globalThis.self.postMessage = (response, transfer) => {
        this.onmessage({ data: structuredClone(response, { transfer }) })
      }
      globalThis.self.onmessage({ data })
    }
    terminate() {
      this.closed = true
    }
  }
  globalThis.self = {}
  t.after(() => {
    delete globalThis.self
    delete globalThis.Worker
    delete globalThis.__MESH_WORKER__
  })
  await import('../src/mesh-worker.js?test=' + encodeURIComponent(t.name))
  return { queue: meshQueue(), workers }
}

const tile = (x) => ({
  position: Float32Array.of(x, 1, 0, x, 1, 1, x + 1, 1, 0, x + 1, 1, 1),
  indices: Uint16Array.of(0, 1, 2, 1, 3, 2),
  quick: Uint16Array.of(0, 1, 2),
})

test('solid worker reuses only retained inputs and reproduces a cold weld after appends and swaps', async (t) => {
  const { queue, workers } = await setup(t)
  const a = tile(0), b = tile(1), c = tile(2), d = tile(3)
  const jobs = [[a, b], [a, b, c], [b, c, d], [d, b, a]]
  const replies = []
  for (const inputs of jobs) queue.run({ inputs }, (r) => replies.push(r))
  const first = workers[0]
  assert.deepEqual(first.messages.map((m) => m.job.inputs), [[a, b], [0, 1, c], [1, 2, d], [2, 0, a]])
  for (const inputs of jobs) {
    first.deliver()
    assert.deepEqual(replies.shift(), displayMesh({ inputs }))
  }
  queue.run({ inputs: [a] }, () => assert.fail('Late reply after reset'))
  queue.clear()
  queue.run({ inputs: [a] }, (r) => replies.push(r))
  assert.equal(first.closed, true)
  first.deliver()
  first.onerror()
  assert.equal(workers[1].closed, undefined)
  assert.deepEqual(workers[1].messages[0].job.inputs, [a])
  workers[1].deliver()
  assert.deepEqual(replies, [displayMesh({ inputs: [a] })])
  queue.clear()
})

test('a broken worker retries complete input arrays even after sending compact updates', async (t) => {
  const { queue, workers } = await setup(t)
  const a = tile(1), b = tile(2)
  const send = (inputs) => new Promise((resolve) => queue.run({ inputs }, resolve))
  const jobs = [send([a]), send([a, b])]
  assert.deepEqual(workers[0].messages[1].job.inputs, [0, b])
  workers[0].fail = true
  jobs.push(send([b]))
  assert.equal(workers[0].closed, true)
  assert.deepEqual(await Promise.all(jobs), [[a], [a, b], [b]].map((inputs) => displayMesh({ inputs })))
  queue.clear()
})
