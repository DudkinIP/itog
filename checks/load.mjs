// Fixed local integration workload. No configurable host or external credentials.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { once } from 'node:events'

const original = process.cwd()
const dir = mkdtempSync(join(tmpdir(), 'itog-load-'))
const client = globalThis.fetch
const output = console.log
const calls = { model: 0, alerts: 0, unexpected: 0 }
const rows = []
let server
try {
  process.chdir(dir)
  process.env = {
    OPENAI_API_KEY: 'mock', TELEGRAM_BOT_TOKEN: 'mock', TELEGRAM_ADMIN_ID: '123',
    TELEGRAM_BOT_USERNAME: 'example_bot', TELEGRAM_WEBHOOK_SECRET: 't'.repeat(32)
  }
  globalThis.fetch = async (url, options) => {
    if (url === 'https://api.openai.com/v1/chat/completions') {
      calls.model++
      await sleep(100)
      const content = JSON.stringify({ summary: ['Обсудили релиз.'], tasks: [] })
      return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 20 } })
    }
    if (url === 'https://api.telegram.org/botmock/sendMessage') {
      const data = JSON.parse(options.body)
      assert.equal(data.chat_id, '123')
      assert.match(data.text, /Подозрительная активность/)
      calls.alerts++
      return Response.json({ ok: true })
    }
    calls.unexpected++
    throw Error('External call blocked')
  }
  const app = await import('../server.js')
  const { recentEvents } = await import('../events.js')
  const { dashboard } = await import('../quota.js')
  server = app.server
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  console.info = console.warn = () => {}
  // Start at the beginning of a minute to keep the counters in a single window.
  const epoch = Math.floor(Date.now() / 60000) * 60000
  const start = performance.now()
  Date.now = () => epoch + Math.floor(performance.now() - start)
  async function phase(name, parallel, repetitions, paths, expected) {
    const times = []
    const statuses = {}
    const begin = performance.now()
    await Promise.all(Array.from({ length: parallel }, async () => {
      for (let i = 0; i < repetitions; i++) {
        for (const path of paths) {
          const submit = path === 'generate'
          const before = performance.now()
          const res = await client(base + (submit ? '/api/summary' : path), {
            redirect: 'error', signal: AbortSignal.timeout(5000),
            ...(submit && { method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text: 'Обсудили релиз.' }) })
          })
          const body = await res.text()
          times.push(performance.now() - before)
          statuses[res.status] = (statuses[res.status] || 0) + 1
          if (res.status === 429) assert.ok(Number(res.headers.get('retry-after')) > 0)
          if (res.ok && submit) assert.ok(JSON.parse(body).summary.length)
          if (res.ok && path === '/') assert.ok(body.includes('id="submit"'))
          if (res.ok && path === '/api/summary') assert.equal(JSON.parse(body).limit, 10)
          if (res.ok && path === '/api/account') assert.equal(JSON.parse(body).admin, false)
        }
      }
    }))
    const elapsed = performance.now() - begin
    times.sort((a, b) => a - b)
    const ms = p => Number(times[Math.ceil(p * times.length) - 1].toFixed(1))
    rows.push({ name, parallel, requests: times.length, statuses: JSON.stringify(statuses),
      p50_ms: ms(0.5), p95_ms: ms(0.95), max_ms: ms(1), elapsed_ms: Math.round(elapsed) })
    assert.deepEqual(statuses, expected)
  }
  const page = ['/', '/api/account', '/api/summary']
  await phase('warmup', 1, 1, ['/api/health'], { 200: 1 })
  for (const n of [1, 5, 10]) await phase('page', n, 5, page, { 200: n * 15 })
  await phase('quota boundary', 5, 4, ['/api/summary'], { 200: 10, 429: 10 })
  await phase('generation', 5, 4, ['generate'], { 200: 1, 429: 19 })
  await phase('after', 1, 1, ['/api/health', '/api/account'], { 200: 2 })
  const events = await recentEvents()
  const limits = events.filter(e => e.action === 'Лимит по IP')
  const stats = await dashboard()
  output({ calls, limits: limits.length, reservations: stats.daily.requests, completed: stats.meetings })
  assert.deepEqual(calls, { model: 1, alerts: 1, unexpected: 0 })
  assert.equal(limits.length, 2)
  assert.equal(stats.daily.requests, 1)
  assert.equal(stats.meetings, 1)
  assert.equal(stats.daily.reserved, 0)
} finally {
  if (server?.listening) {
    server.close()
    server.closeAllConnections()
    await once(server, 'close')
  }
  process.chdir(original)
  rmSync(dir, { recursive: true, force: true })
  console.table(rows)
}
