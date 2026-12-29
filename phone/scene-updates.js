// Both scene bridges deliver messages in order. Compare serialized fields
// because the native scanner can append points and edit rooms in place.
// Only a complete description can start or replace a viewing session.
export function sceneUpdates() {
  let sent
  return {
    clear() {
      sent = null
    },
    next(data, force = false) {
      const state = {
        path: data.path,
        rooms: data.rooms,
        names: data.names,
        zones: data.zones || [],
        doors: data.doors || [],
        doorsResolved: !!data.doorsResolved,
        views: data.views,
        static: !!data.static,
        preview: !!data.preview,
        expected: data.preview ? data.expected : 0,
        marker: data.marker || null,
      }
      const keys = {}
      const next = {}
      let changed = false
      for (const name of Object.keys(state)) {
        const value = state[name]
        keys[name] = JSON.stringify(value)
        if (!sent || keys[name] !== sent[name]) {
          next[name] = value
          changed = true
        }
      }
      if (!force && !changed) return null
      if (sent) next.partial = true
      sent = keys
      return next
    },
  }
}
