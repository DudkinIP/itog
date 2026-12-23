import admin from './api/admin.js'
import telegram from './api/telegram.js'
import health from './api/health.js'
import config from './vercel.json' with { type: 'json' }
import account from './api/account.js'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import handler from './api/summary.js'

const pages = new Map([
  ['/', 'text/html'],
  ['/icon.svg', 'image/svg+xml'],
  ['/meeting-ui.js', 'text/javascript'],
  ['/workspace.js', 'text/javascript'],
  ['/admin.js', 'text/javascript'],
  ['/account.js', 'text/javascript'],
  ['/style.css', 'text/css']
])
export const server = createServer(async (req, res) => {
  for (const { key, value } of config.headers[0].headers) res.setHeader(key, value)
  const path = req.url.split('?')[0]
  if (path === '/admin' || path === '/api/admin') return admin(req, res)
  if (path === '/api/health') return health(req, res)
  if (path === '/api/account') return account(req, res)
  if (path === '/api/telegram') return telegram(req, res)
  if (path === '/api/summary') return handler(req, res)
  if (!pages.has(path)) return res.writeHead(404).end()
  const file = path === '/' ? '/index.html' : path
  const data = await readFile(new URL('./public' + file, import.meta.url))
  res.writeHead(200, { 'Content-Type': pages.get(path) + '; charset=utf-8' }).end(data)
})
if (!process.env.NODE_TEST_CONTEXT && process.argv[1]?.endsWith('server.js')) {
  const port = process.env.PORT || 3000
  server.listen(port, process.env.HOST || '127.0.0.1', () => console.log('http://localhost:' + port))
}
