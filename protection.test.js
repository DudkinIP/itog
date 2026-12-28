import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { server } from './server.js'
import { rateLimited } from './protection.js'

function isolate(t) {
  const cwd = process.cwd()
  const dir = mkdtempSync('./security-test-')
  const env = process.env
  process.chdir(dir)
  process.env = { TELEGRAM_BOT_TOKEN: 'test', TELEGRAM_BOT_USERNAME: 'example_bot',
    TELEGRAM_ADMIN_ID: '123', TELEGRAM_WEBHOOK_SECRET: 't'.repeat(32) }
  t.after(() => {
    process.env = env
    process.chdir(cwd)
    rmSync(dir, { recursive: true })
  })
}

test('IP windows separate clients and endpoints, throttle alerts and reset', async t => {
  isolate(t)
  let now = 1800000000000
  t.mock.method(Date, 'now', () => now)
  const alerts = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    alerts.push(JSON.parse(options.body))
    return Response.json({ ok: true })
  })
  const headers = {}
  const res = { setHeader(k, v) { headers[k] = v }, writeHead(status) { this.status = status; return this }, end() {} }
  const hit = (ip, policy = 'summary') => rateLimited({
    socket: { remoteAddress: ip }, headers: { 'x-forwarded-for': '203.0.113.1' }
  }, res, policy)
  for (const ip of ['192.0.2.1', '192.0.2.2']) {
    for (let i = 0; i < 15; i++) assert.equal(await hit(ip), false)
    assert.equal(await hit(ip), true)
    assert.equal(res.status, 429)
    assert.equal(headers['Retry-After'], '60')
    assert.equal(await hit(ip), true)
    assert.equal(await hit(ip, 'status'), false)
  }
  assert.equal(alerts.length, 1)
  assert.equal(alerts[0].chat_id, '123')
  assert.doesNotMatch(alerts[0].text, /192\.0\.2/)
  now += 60000
  assert.equal(await hit('192.0.2.1'), false)
})

test('Turnstile blocks invalid challenges before Resend, rate limits code requests', async t => {
  isolate(t)
  t.mock.method(Date, 'now', () => 1800000000000)
  Object.assign(process.env, { TURNSTILE_SITE_KEY: 'public', TURNSTILE_SECRET_KEY: 'private',
    RESEND_API_KEY: 'mock', MAIL_FROM: 'test@example.com' })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port + '/api/account'
  const request = fetch
  let sent = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.includes('cloudflare.com')) {
      const token = options.body.get('response')
      return Response.json({ success: token !== 'invalid', action: token === 'wrong' ? 'login' : 'email_code' })
    }
    if (url.includes('resend.com')) sent++
    return Response.json({ ok: true })
  })
  assert.deepEqual(await (await request(base)).json(), { name: null, admin: false, turnstileSiteKey: 'public' })
  const post = token => request(base + '?code', { method: 'POST', headers: { 'X-Itog': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'a@example.com', 'cf-turnstile-response': token }) })
  for (const token of ['', 'invalid', 'wrong']) assert.equal((await post(token)).status, 403)
  assert.equal(sent, 0)
  assert.equal((await post('valid')).status, 200)
  delete process.env.TURNSTILE_SECRET_KEY
  assert.equal((await post('valid')).status, 503)
  assert.equal((await post('valid')).status, 429)
  assert.equal(sent, 1)
})
