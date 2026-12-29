import { aggregate } from './metrics.js'
import { recoverGrid } from './grid.js'
export function library(File, document) {
  // Independent files keep an interrupted scan from replacing a good map.
  const legacy = 'walktrace-last.json'
  function listMaps() {
    return document
      .list()
      .filter(
        (f) =>
          f instanceof File && (/^walktrace-(?:map|route)-\d+\.json$/.test(f.name) || f.name === legacy),
      )
      .map((f) => ({
        file: f.name,
        date: f.modificationTime || 0,
        legacy: f.name === legacy || f.name.startsWith('walktrace-route-'),
      }))
      .sort((a, b) => Number(a.legacy) - Number(b.legacy) || b.date - a.date)
  }
  async function readMap(file) {
    const value = JSON.parse(await new File(document, file).text())
    if (!value.path?.length || !Array.isArray(value.rooms)) throw Error('Invalid map')
    return {
      ...value,
      ...(value.observations?.length ? { cells: aggregate(value.observations, value.rooms) } : {}),
      ...(value.surfaces?.length ? { surfaces: value.surfaces.map(t => recoverGrid(t,value.views || [])) } : {}),
      file,
      views: value.views || [],
      names: value.names || [],
      latency: value.latency || [],
    }
  }
  function saveMap({
    path,
    rooms,
    step,
    lens,
    views,
    names,
    latency,
    start,
    observations,
    cells,
    zones,
    doors,
    native,
    surfaces,
    detailRun,
  }) {
    const data = {
      path,
      rooms,
      stride: step,
      lens,
      views,
      names,
      latency,
      date: start,
      observations,
      cells,
      zones,
      doors,
      native: !!native,
      ...(detailRun ? {detailRun} : {}),
      ...(surfaces?.length ? { surfaces } : {}),
    }
    const file = new File(
      document,
      (views.length ? 'walktrace-map-' : 'walktrace-route-') + start + '.json',
    )
    file.create()
    try {
      // Finishing may run on the transition to background. Complete the
      // bounded write before showing the saved state or listing the file.
      file.writeSync(JSON.stringify(data))
    } catch (e) {
      file.delete()
      throw e
    }
    return { ...data, file: file.name }
  }
  function deleteMap(file) {
    new File(document, file).delete()
  }

  return { listMaps, readMap, saveMap, deleteMap }
}
