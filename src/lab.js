// Controlled experiment: fixed receiver, labeled windows, baseline only for calibration.
export function scoreLab(csv) {
  const rows = csv
    .trim()
    .split(/\r?\n/)
    .filter((r) => r.trim())
    .map((r) => r.split(',').map((c) => c.trim()))
  if (rows.shift()?.join(',') !== 'seconds,trial,label,dbm') throw Error('Expected seconds,trial,label,dbm')
  const windows = new Map()
  let previous = -1,
    last = ''
  for (const fields of rows) {
    const [seconds, trial, label, value] = fields,
      t = Number(seconds),
      dbm = Number(value)
    if (
      fields.length !== 4 ||
      !trial ||
      !seconds ||
      !Number.isFinite(t) ||
      t < 0 ||
      t <= previous ||
      !['baseline', 'still', 'walk'].includes(label) ||
      !Number.isFinite(dbm) ||
      dbm >= 0 ||
      dbm < -110
    )
      throw Error('Check time order, label and dBm values.')
    if (!windows.has(trial)) windows.set(trial, { label, values: [], start: t })
    const row = windows.get(trial)
    if (row.label !== label || (row.values.length && (trial !== last || t - previous > 2)))
      throw Error('Split or mixed trial.')
    row.values.push(dbm)
    row.end = t
    previous = t
    last = trial
  }
  const groups = Array.from(windows.values())
  if (
    groups[0]?.label !== 'baseline' ||
    groups.slice(1).some((g) => g.label === 'baseline') ||
    !groups.some((g) => g.label === 'still') ||
    !groups.some((g) => g.label === 'walk')
  )
    throw Error('Record a baseline, still and walk trials.')
  for (const g of groups) {
    if (g.values.length < 8 || g.end - g.start < 3.5)
      throw Error('Each trial needs at least 8 reads spanning 3.5 seconds.')
    const sorted = [...g.values].sort((a, b) => a - b)
    g.spread = sorted.at(-2) - sorted[1]
  }
  const cutoff = Math.max(3, groups.shift().spread + 2)
  const walks = groups.filter((g) => g.label === 'walk'),
    still = groups.filter((g) => g.label === 'still')
  const count = (gs) => gs.filter((g) => g.spread >= cutoff).length
  return { cutoff, hits: count(walks), walks: walks.length, falseAlarms: count(still), still: still.length }
}
export function lab(dialog, action, $) {
  dialog(
    'Stationary motion trial',
    '<p>Leave one receiver fixed. With everyone’s agreement, compare a volunteer walking across the Wi-Fi path with an empty, still room. No device is carried.</p><p>Paste the CSV from the Mac recorder or try synthetic readings. This measures signal variation only. It cannot establish occupancy or identify a person.</p><textarea rows="5" aria-label="Signal data" id="csv" placeholder="seconds,trial,label,dbm"></textarea><p id="score" role="status"></p>',
    'Score trial',
    () => {
      try {
        const r = scoreLab($('csv').value)
        $('score').textContent =
          r.hits +
          ' / ' +
          r.walks +
          ' walks flagged · ' +
          r.falseAlarms +
          ' / ' +
          r.still +
          ' false alarms · threshold ' +
          r.cutoff +
          ' dB'
      } catch (e) {
        $('score').textContent = e.message
      }
      return false
    },
  )
  action('Use synthetic readings', 'Example', () => {
    const rows = ['seconds,trial,label,dbm']
    for (const [i, label] of ['baseline', 'walk', 'still', 'walk', 'still'].entries())
      for (let j = 0; j < 10; j++)
        rows.push([(10 * i + j) / 2, i, label, -60 + (j % 2) * (i === 1 ? 6 : i === 4 ? 4 : 1)].join(','))
    $('csv').value = rows.join('\n')
    $('score').textContent = 'Synthetic measurements'
  })
}
