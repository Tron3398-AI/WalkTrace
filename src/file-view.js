import { validate } from './core.js'

// The dashboard file reader is intentionally ephemeral. A file can contain
// recognizable images. Browsing it should not create an IndexedDB copy.
export function fileView(show, pause) {
  const el = (id) => document.getElementById(id)
  const picker = el('localFile'),
    landing = el('localOpen'),
    error = el('fileError')
  el('desk').hidden = true
  el('research').hidden = el('more').hidden = el('find').hidden = el('library').hidden = true
  landing.hidden = false
  el('new').textContent = 'Live dashboard'
  el('new').onclick = () => location.assign('/')
  el('library').textContent = 'Open another file'
  el('library').onclick = () => {
    pause()
    picker.click()
  }
  el('chooseFile').onclick = () => picker.click()
  let reading = false
  async function open(file) {
    if (!file || reading) return
    reading = true
    pause()
    el('alert').hidden = true
    error.textContent = 'Reading your scan…'
    el('chooseFile').disabled = el('library').disabled = true
    try {
      if (file.size > 50000000) throw Error('File too large')
      const walk = validate(JSON.parse(await file.text()))
      landing.hidden = true
      el('desk').hidden = false
      el('library').hidden = false
      show(walk)
      el('source').textContent = 'Saved file · Local replay'
      error.textContent = ''
    } catch {
      const message =
        file.size > 50000000
          ? 'Choose a file under 50 MB.'
          : 'Could not open the scan. Choose a valid .walktrace export.'
      if (landing.hidden) {
        el('alert').textContent = message
        el('alert').hidden = false
      } else error.textContent = message
    } finally {
      picker.value = ''
      el('chooseFile').disabled = el('library').disabled = false
      reading = false
    }
  }
  picker.onchange = () => open(picker.files[0])
  window.addEventListener('dragover', (e) => {
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  })
  window.addEventListener('drop', (e) => {
    e.preventDefault()
    open(e.dataTransfer?.files[0])
  })
}
