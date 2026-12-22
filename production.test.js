import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('API modules can start without the public folder or local server', t => {
  const dir = mkdtempSync(join(tmpdir(), 'itog-functions-'))
  t.after(() => rmSync(dir, { recursive: true }))
  for (const file of ['package.json', 'api', 'accounts.js', 'storage.js', 'quota.js', 'openai.js']) {
    cpSync(file, join(dir, file), { recursive: true })
  }
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict'
    for (const name of ['account', 'health', 'summary']) {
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
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://redis.invalid')
      const [command] = JSON.parse(options.body)
      commands.push(command)
      return Response.json({ result: command === 'ZRANGEBYSCORE' ? [] : command === 'EVAL' ? '10000' : null })
    }
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const base = 'http://127.0.0.1:' + server.address().port + '/api/'
      assert.equal((await request(base + 'health')).status, 200)
      const quota = await request(base + 'summary', { headers: { 'Sec-Fetch-Site': 'none' } })
      assert.equal((await quota.json()).remaining, 10)
      const user = await request(base + 'account', { headers: { cookie: 'itog_sid=test' } })
      assert.deepEqual(await user.json(), { name: null })
      assert.deepEqual(commands, ['ZRANGEBYSCORE', 'GET'])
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
      assert.equal(result.headers.get('retry-after'), '10')
      assert.deepEqual(commands.slice(2), ['GET', 'EVAL'])
    } finally { server.close() }
  `
  execFileSync(process.execPath, ['--no-experimental-sqlite', '--input-type=module', '-e', script], {
    timeout: 10000
  })
})
