import { displayMesh } from './mesh-jobs.js'

// Messages from one queue are ordered. Keep exactly one generation of
// measured inputs. Only the newly built output is transferred back.
let previous = []
self.onmessage = ({ data: { id, job } }) => {
  if (job.inputs) {
    previous = job.inputs.map((source) => typeof source === 'number' ? previous[source] : source)
    job.inputs = previous
  }
  try {
    const result = displayMesh(job)
    const transfer = Object.values(result || {})
      .filter(ArrayBuffer.isView)
      .map((array) => array.buffer)
    self.postMessage({ id, result }, transfer)
  } catch {
    self.postMessage({ id, result: null })
  }
}
