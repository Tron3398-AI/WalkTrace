// Camera decoding, texture projection and descriptor matching are CPU bound.
// Keep the reference library here so it doesn't cross threads on each match.
import { parentPort } from 'node:worker_threads'
import { visualSession } from './vision.mjs'

const vision = visualSession()
// The UI and the next position acknowledgement also need to see an
// eviction that happened between camera requests.
let published
function publish() {
  const head = vision.summary()
  if (head?.version !== published) {
    published = head?.version
    parentPort.postMessage({ head })
  }
}
setInterval(() => {
  vision.expire()
  publish()
}, 5000).unref()
parentPort.on('message', ({ id, action, input }) => {
  try {
    if (action === 'touch') {
      vision.touch(input)
      publish()
      return
    }
    if (action === 'geometry') {
      const value = vision.geometry(input.session, Date.now(), input.since, input.enhanced)
      publish()
      parentPort.postMessage({ id, value })
      return
    }
    const value = vision.accept(input)
    publish()
    parentPort.postMessage({ id, value })
  } catch {
    publish()
    parentPort.postMessage({ id, error: true })
  }
})
