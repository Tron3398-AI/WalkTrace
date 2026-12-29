import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
const server = createServer((req, res) => {
  if (req.url !== '/') {
    res.writeHead(404)
    res.end()
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(readFileSync('dist/index.html'))
})
server.listen(Number(process.env.WALKTRACE_PORT || 4198), '127.0.0.1', () =>
  console.log('WalkTrace on http://127.0.0.1:' + server.address().port + '/'),
)
