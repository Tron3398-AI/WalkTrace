import { build } from 'esbuild'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
const text = (p) => readFile(p, 'utf8')
const heat = await build({
  entryPoints: ['hub/dashboard.js'],
  bundle: true,
  write: false,
  globalName: 'Heat',
  minify: true,
  target: ['safari16', 'chrome110'],
})
const worker = await build({
  entryPoints: ['src/mesh-worker.js'],
  bundle: true,
  write: false,
  minify: true,
  target: ['safari16', 'chrome110'],
})
const define = { __MESH_WORKER__: JSON.stringify(worker.outputFiles[0].text) }
const result = await build({
  define,
  entryPoints: ['src/app.js'],
  bundle: true,
  write: false,
  minify: true,
  target: ['safari16', 'chrome110'],
  legalComments: 'inline',
})
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
const page = (await text('src/index.html'))
  .replace('/* CSS */', await text('src/style.css'))
  .replace('/* JS */', () => js)
await mkdir('dist', { recursive: true })
const dashboard = (await text('hub/viewer.html')).replace('/* HEAT */', () => heat.outputFiles[0].text)
await writeFile('dist/dashboard.html', dashboard)
await writeFile('dist/index.html', page + '\n<!--\n' + (await text('node_modules/three/LICENSE')) + '\n-->')

const scene = await build({
  define,
  entryPoints: ['src/scene.js'],
  bundle: true,
  write: false,
  minify: true,
  target: ['safari16', 'chrome110'],
  legalComments: 'inline',
})
const model = (await text('src/scene.html')).replace('/* JS */', () =>
  scene.outputFiles[0].text.replace(/<\/script/gi, '<\\/script'),
)
await writeFile('dist/scene.html', model)
await writeFile('phone/model.generated.js', 'export default ' + JSON.stringify(model) + '\n')

await build({
  entryPoints: ['hub/photos.js'],
  bundle: true, minify: true, outfile: 'dist/photos.js',
  target: ['safari16','chrome110'], legalComments: 'inline',
})
