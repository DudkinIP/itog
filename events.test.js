import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { recentEvents, requestLog, configureLevel } from './events.js'

test('journal limits retention, applies thresholds and tolerates a failed write', async t => {
  const cwd = process.cwd()
  const dir = mkdtempSync('./journal-test-')
  const env = process.env
  process.chdir(dir)
  process.env = {}
  t.after(() => {
    process.env = env
    process.chdir(cwd)
    rmSync(dir, { recursive: true })
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  for (const level of ['info', 'warn', 'error']) t.mock.method(console, level, () => {})
  const res = { setHeader() {} }
  for (let i = 0; i < 201; i++) {
    const log = requestLog(res, 'test')
    log.minimum = 'info'
    log.detail = String(i)
    await log.write(200)
  }
  const entries = await recentEvents()
  assert.equal(entries.length, 200)
  assert.equal(entries[0].detail, '200')
  assert.equal(entries.at(-1).detail, '1')
  now += 7 * 86400000
  assert.deepEqual(await recentEvents(), [])
  await configureLevel('warn')
  for (const status of [200, 403, 503]) await requestLog(res, 'test').write(status)
  assert.deepEqual((await recentEvents()).map(e => e.level), ['error', 'warn'])
  process.env.VERCEL = '1'
  await requestLog(res, 'test').write(500)
  assert.ok(console.warn.mock.calls.some(c => c.arguments[0] === 'event_store_unavailable'))
})
