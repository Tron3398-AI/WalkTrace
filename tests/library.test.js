import { test } from 'node:test'
import assert from 'node:assert/strict'
import { library } from '../phone/library.js'

// Reproduce the small subset of Expo File that the map library uses.
// iOS permissions and disk writes still require a real device.
function files() {
  const contents = new Map()
  class File {
    constructor(dir, name) {
      this.name = name
      this.modificationTime = Number(name.match(/\d+/)?.[0] || 0)
    }
    create() {
      if (contents.has(this.name)) throw Error('Already exists')
      contents.set(this.name, '')
    }
    writeSync(text) {
      if (this.name.includes('444')) throw Error('Disk full')
      contents.set(this.name, text)
    }
    text() {
      return Promise.resolve(contents.get(this.name))
    }
    delete() {
      contents.delete(this.name)
    }
  }
  const doc = { list: () => Array.from(contents.keys(), (name) => new File(doc, name)) }
  return { contents, store: library(File, doc) }
}
const map = {
  start: 100,
  path: [{ x: 0, z: 0 }],
  rooms: [],
  names: ['Home'],
  views: [{ zone: 0, x: 0, z: 0, features: 'saved', cloud: 'tile', depth: { w: 4 } }],
  step: 0.7,
  lens: 1.3,
  cells: [{ ms: 23 }],
  zones: [],
  doors: [],
  observations: [],
  latency: [],
  native: true,
}
test('maps reopen with geometry and measurements, without session credentials or raw photos', async () => {
  const { contents, store } = files()
  const saved = store.saveMap({ ...map, session: 'secret', key: 'secret', photo: 'private' })
  const value = await store.readMap(saved.file)
  assert.deepEqual(value, saved)
  assert.equal(value.stride, 0.7)
  assert.doesNotMatch(contents.get(saved.file), /private|secret/)
  assert.deepEqual(value.views[0], map.views[0])
  assert.equal(value.cells[0].ms, 23)
})
test('a partial or failed walk never replaces the latest recognizable map', async () => {
  const { contents, store } = files()
  const saved = store.saveMap(map)
  const route = store.saveMap({ ...map, start: 333, views: [] })
  assert.throws(() => store.saveMap({ ...map, start: 444 }))
  assert.throws(() => store.saveMap(map))
  assert.equal(contents.size, 2)
  const [full, partial] = store.listMaps()
  assert.equal(full.file, saved.file)
  assert.ok(partial.legacy)
  assert.equal(route.file, partial.file)
  store.deleteMap(route.file)
  assert.deepEqual(await store.readMap(full.file), saved)
})
test('an older outline opens without creating saved camera evidence', async () => {
  const { contents, store } = files()
  contents.set('walktrace-last.json', JSON.stringify({ path: map.path, rooms: [] }))
  contents.set('unrelated.json', '{}')
  assert.equal(store.listMaps().length, 1)
  assert.deepEqual((await store.readMap('walktrace-last.json')).views, [])
})
