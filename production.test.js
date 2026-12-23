import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('API modules can start without the public folder or local server', t => {
  const dir = mkdtempSync(join(tmpdir(), 'itog-functions-'))
  t.after(() => rmSync(dir, { recursive: true }))
  for (const file of ['package.json', 'api', 'accounts.js', 'events.js', 'protection.js', 'telegram.js', 'storage.js', 'quota.js', 'ledger.js', 'openai.js']) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    for (const name of ['account', 'admin', 'health', 'summary', 'telegram']) {
      const handler = await import('./api/' + name + '.js')
      assert.equal(typeof handler.default, 'function')
    }
  `], { cwd: dir, timeout: 10000 })
})

test('Vercel handlers start and read Redis without loading SQLite', () => {
  const script = `
    import assert from 'node:assert/strict'
    import { server } from './server.js'
    const request = fetch
    process.env.VERCEL = '1'
    process.env.UPSTASH_REDIS_REST_URL = 'https://redis.invalid'
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test'
    const commands = []
    let data = null
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://redis.invalid')
      const [command, key, , , before, after] = JSON.parse(options.body)
      if (command === 'GET' && key === 'itog:log-level') return Response.json({ result: null })
      commands.push(command)
      if (command === 'EVAL' && key.includes('ZADD')) return Response.json({ result: 1 })
      if (command === 'EVAL' && key.includes('INCR')) return Response.json({ result: 1 })
      if (command === 'EVAL') {
        assert.equal(before, data ?? '')
        data = after
        return Response.json({ result: 1 })
      }
      return Response.json({ result: command === 'ZRANGEBYSCORE' ? [String(Date.now())] : key === 'itog:budget:v1' ? data : null })
    }
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const base = 'http://127.0.0.1:' + server.address().port + '/api/'
      assert.equal((await request(base + 'health')).status, 200)
      const quota = await request(base + 'summary', { headers: { 'Sec-Fetch-Site': 'none' } })
      assert.equal((await quota.json()).remaining, 9)
      const user = await request(base + 'account', { headers: { cookie: 'itog_sid=test' } })
      assert.deepEqual(await user.json(), { name: null, admin: false })
      assert.deepEqual(commands, ['EVAL', 'GET', 'ZRANGEBYSCORE', 'EVAL', 'GET'])
      process.env.KV_REST_API_URL = ' https://redis.invalid '
      process.env.KV_REST_API_TOKEN = 'test'
      delete process.env.UPSTASH_REDIS_REST_URL
      delete process.env.UPSTASH_REDIS_REST_TOKEN
      process.env.OPENAI_API_KEY = 'test'
      const result = await request(base + 'summary', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
        body: JSON.stringify({ text: 'Example' })
      })
      assert.equal(result.status, 429)
      assert.ok(Number(result.headers.get('retry-after')) > 0)
      assert.deepEqual(commands.slice(5), ['EVAL', 'GET', 'GET', 'ZRANGEBYSCORE', 'EVAL', 'EVAL'])
    } finally { server.close() }
  `
  execFileSync(process.execPath, ['--no-experimental-sqlite', '--input-type=module', '-e', script], {
    timeout: 10000
  })
})
