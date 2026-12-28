import { saveReport } from './accounts.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { dashboard, limits, reserveQuota } from './quota.js'
import { server } from './server.js'

test('HTTP API', async t => {
  const cwd = process.cwd()
  const dir = mkdtempSync('./quota-test-')
  const env = process.env
  process.env = { GUEST_DAILY_LIMIT: '10' }
  process.chdir(dir)
  t.after(() => {
    process.env = env
    process.chdir(cwd)
    rmSync(dir, { recursive: true })
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const request = fetch
  const old = process.env.OPENAI_API_KEY
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    if (old === undefined) delete process.env.OPENAI_API_KEY
    else process.env.OPENAI_API_KEY = old
  })
  const base = 'http://127.0.0.1:' + server.address().port
  const post = text => request(base + '/api/summary', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text })
  })
  let reply
  const provider = t.mock.method(globalThis, 'fetch', () => reply)
  for (const path of ['/', '/meeting-ui.js', '/workspace.js', '/account.js', '/style.css'])
    assert.equal((await request(base + path)).status, 200)
  assert.deepEqual(await (await request(base + '/api/health')).json(), { status: 'ok' })
  const page = await request(base)
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  for (const file of ['.env', '.accounts.sqlite', '.quota.sqlite', 'database.js'])
    assert.equal((await request(base + '/' + file)).status, 404)
  assert.equal((await request(base + '/api/summary', {
    method: 'POST', headers: { 'Sec-Fetch-Site': 'cross-site' }
  })).status, 403)
  delete process.env.OPENAI_API_KEY
  assert.equal((await post('встреча')).status, 503)
  process.env.OPENAI_API_KEY = 'test'
  assert.equal((await post('   ')).status, 400)
  assert.equal((await post('a'.repeat(50001))).status, 413)
  assert.equal(provider.mock.callCount(), 0)
  const status = async () => (await request(base + '/api/summary')).json()
  assert.equal((await status()).remaining, 10)
  const success = tasks => Response.json({ usage: { prompt_tokens: 5000, completion_tokens: 1000 }, choices: [{ message: {
    content: JSON.stringify({ summary: ['Итог', ' Итог '], tasks })
  } }] })
  reply = success([])
  assert.deepEqual(await (await post('Привет')).json(), { title: 'Итог', summary: ['Итог'], tasks: [] })
  assert.equal((await dashboard()).daily.cost, 0.02275)
  assert.equal((await dashboard()).daily.reserved, 0)
  assert.equal((await dashboard()).tokens, 6000)
  const blocked = await post('Повтор')
  assert.deepEqual(await status(), { limit: 10, remaining: 9, cooldownMs: 10000, nextAt: now + 86400000,
    personalLimit: 10, personalRemaining: 9, personalNextAt: now + 86400000, maxInput: 20000, maxFileSize: 10_000_000,
    enabled: true, budgetFull: false })
  assert.equal(blocked.status, 429)
  assert.equal(blocked.headers.get('retry-after'), '10')
  assert.equal(provider.mock.callCount(), 1)
  now += 10000
  reply = success([{ action: 'Проверить', owner: 'Аня', deadline: 'завтра', quote: 'Аня проверит' }])
  assert.deepEqual((await (await post('Аня проверит')).json()).tasks,
    [{ action: 'Проверить', owner: 'Аня', deadline: null, quote: 'Аня проверит', done: false }])
  now += 10000
  reply = new Response('', { status: 429 })
  assert.equal((await post('Привет')).status, 429)
  now += 10000
  reply = Response.json({})
  assert.equal((await post('Привет')).status, 502)
  assert.equal((await status()).remaining, 6)
  now += 86400000
  assert.equal((await status()).remaining, 10)
  reply = Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 })
  const exhausted = await post('Оплата')
  assert.equal(exhausted.status, 503)
  assert.equal(exhausted.headers.get('retry-after'), '900')
  now += 10000
  assert.equal((await (await post('Повтор')).json()).code, 'billing')
  assert.equal((await status()).remaining, 9)
  assert.equal(provider.mock.callCount(), 5)
  now += 890000
  reply = success([])
  assert.equal((await post('Восстановление')).status, 200)
  process.env.VERCEL = '1'
  assert.equal((await post('Привет')).status, 503)
  assert.equal(provider.mock.callCount(), 6)
})

test('client validation, loading, retry and empty list', async () => {
  const nodes = {}
  const get = key => nodes[key] ??= { value: '', children: [], classList: { toggle() {} },
    focus() {}, replaceChildren(...items) { this.children = items }, scrollIntoView() {} }
  let calls = 0, copied
  runInNewContext(readFileSync('public/meeting-ui.js', 'utf8'), {
    window: { addEventListener() {} }, clearTimeout,
    navigator: { clipboard: { writeText(text) { copied = text } } },
    document: { querySelector: get, createElement: () => ({}) }, AbortSignal,
    fetch: async (_, options) => !options.method ? Response.json({ remaining: 10, limit: 10 }) : ++calls === 1 ? Response.error() : Response.json({ summary: ['Выпуск в пятницу.', 'Бюджет согласован.'], tasks: [] })
  })
  const send = () => get('form').onsubmit({ preventDefault() {} })
  get('#text').value = '   '
  await send()
  assert.equal(calls, 0)
  assert.ok(get('#error').textContent)
  get('#example').onclick()
  const original = get('#text').value
  const pending = send()
  assert.equal(get('#submit').disabled, true)
  await pending
  assert.equal(get('#text').value, original)
  assert.equal(get('#submit').textContent, 'Повторить')
  await send()
  assert.equal(get('#none').hidden, false)
  assert.deepEqual(get('#summary').children.map(item => item.textContent), ['Выпуск в пятницу.', 'Бюджет согласован.'])
  await get('#copy').onclick()
  assert.ok(copied.includes('• Выпуск в пятницу.\n• Бюджет согласован.'))
})

test('rolling quota and exact boundaries', async t => {
  const cwd = process.cwd()
  const dir = mkdtempSync('./quota-test-')
  const env = process.env
  process.env = { GUEST_DAILY_LIMIT: '10' }
  process.chdir(dir)
  t.after(() => {
    process.env = env
    process.chdir(cwd)
    rmSync(dir, { recursive: true })
  })
  let now
  t.mock.method(Date, 'now', () => now)
  async function reserve(at) {
    now = at
    return (await reserveQuota('guest:a', 1, limits())).wait || 0
  }
  assert.equal(await reserve(0), 0)
  assert.equal(await reserve(9999), 1)
  for (let i = 1; i < 10; i++) assert.equal(await reserve(i * 10000), 0)
  assert.equal(await reserve(100000), 86300000)
  assert.equal(await reserve(86400000), 0)
  assert.equal(await reserve(86400000), 10000)
})

test('Email verification, password reset, private history, deletion and logout', async t => {
  const request = fetch
  const cwd = process.cwd()
  const dir = mkdtempSync('./quota-test-')
  const env = process.env
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const base = origin + '/api/account'
  process.env = { RESEND_API_KEY: 'test', MAIL_FROM: 'test@example.com',
    TELEGRAM_BOT_TOKEN: 'test', TELEGRAM_BOT_USERNAME: '@itog_meeting_app',
    TELEGRAM_ADMIN_ID: '123', TELEGRAM_WEBHOOK_SECRET: 's'.repeat(32) }
  process.chdir(dir)
  t.after(() => {
    server.close()
    process.env = env
    process.chdir(cwd)
    rmSync(dir, { recursive: true })
  })
  let code
  let now = Date.now()
  const messages = []
  let modelCalls = 0
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://api.openai.com/v1/chat/completions') {
      modelCalls++
      return Response.json({ usage: { prompt_tokens: 100, completion_tokens: 50 }, choices: [{ message: {
        content: JSON.stringify({ summary: ['Итог встречи'], tasks: [] })
      } }] })
    }
    if (url.startsWith('https://api.telegram.org/bottest/')) {
      messages.push(JSON.parse(options.body))
      return Response.json({ ok: true })
    }
    assert.equal(url, 'https://api.resend.com/emails')
    if (JSON.parse(options.body).to[0] === 'blocked@example.com') {
      return Response.json({ message: 'You can only send testing emails to your own email address (private@example.com).' }, { status: 403 })
    }
    code = JSON.parse(options.body).text.match(/[0-9]{8}/)[0]
    return Response.json({ id: 'test' })
  })
  const post = (action, email, password, code) => request(base + '?' + action, {
    method: 'POST', headers: { 'x-itog': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, code })
  })
  async function register(email, password) {
    assert.equal((await post('code', email)).status, 200)
    assert.equal((await post('code', email)).status, 429)
    const result = await post('confirm', email, password, code)
    assert.equal(result.status, 200)
    assert.equal((await result.json()).quotaTelegram, 'itog_meeting_app')
    assert.equal((await post('confirm', email, password, code)).status, 400)
    return result.headers.get('set-cookie').split(';')[0]
  }
  const denied = await post('code', 'blocked@example.com')
  assert.equal(denied.status, 503)
  const denial = await denied.json()
  assert.match(denial.error, /тестовый режим/)
  assert.doesNotMatch(denial.error, /private@example/)
  const email = 'alice@example.com'
  const first = await register(email, 'test-password-1')
  const profile = async cookie => (await request(base, { headers: { cookie } })).json()
  assert.equal((await profile('')).quotaTelegram, undefined)
  assert.equal((await profile(first)).quotaTelegram, 'itog_meeting_app')
  const link = cookie => request(base + '?quota', { method: 'POST', headers: { cookie, 'x-itog': '1' } })
  assert.equal((await link('')).status, 401)
  const { ticket } = await (await link(first)).json()
  assert.match(ticket, /^[\w-]{32}$/)
  const webhook = (update, secret = process.env.TELEGRAM_WEBHOOK_SECRET) => request(origin + '/api/telegram', {
    method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify(update)
  })
  const start = { message: { from: { id: 45 }, chat: { id: 45, type: 'private' }, text: '/start ' + ticket } }
  assert.equal((await webhook(start, 'wrong')).status, 403)
  assert.equal((await webhook(start)).status, 200)
  assert.equal(messages[0].chat_id, '123')
  assert.equal((await dashboard()).pending, 1)
  assert.ok(messages[0].text.includes(email))
  await webhook(start)
  assert.equal(messages.filter(m => m.chat_id === '123').length, 1)
  const click = (id, message = messages[0]) => webhook({ callback_query: { id: 'query', from: { id },
    message: { chat: { id: 123 }, text: 'request', message_id: 1 },
    data: message.reply_markup.inline_keyboard[0][0].callback_data } })
  const quota = async () => (await (await request(origin + '/api/summary', { headers: { cookie: first } })).json()).personalLimit
  await click(45)
  assert.equal(await quota(), 5)
  await click(123)
  await click(123)
  assert.equal(await quota(), 10)
  assert.equal((await dashboard()).bonuses, 1)
  assert.equal((await dashboard()).pending, 0)
  assert.equal(messages.filter(m => m.chat_id === 45 && m.text.startsWith('Одобрено')).length, 1)
  const longText = (size, cookie = first) => request(origin + '/api/summary', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'я'.repeat(size) })
  })
  const charLimit = async () => (await (await request(origin + '/api/summary', { headers: { cookie: first } })).json()).maxInput
  const chars = await request(base + '?quota&chars', { method: 'POST', headers: { cookie: first, 'x-itog': '1' } })
  await webhook({ message: { ...start.message, text: '/start ' + (await chars.json()).ticket } })
  const approval = messages.find(m => m.reply_markup && m.text.includes('50000'))
  assert.ok(approval)
  assert.equal((await longText(20001)).status, 413)
  await click(123, approval)
  assert.equal(await charLimit(), 50000)
  assert.equal(await quota(), 10)
  assert.equal((await longText(50001)).status, 413)
  assert.equal((await longText(50000, '')).status, 413)
  await saveReport({ headers: { cookie: first } }, { summary: ['Кеш'], tasks: [] }, 'я'.repeat(10))
  assert.equal((await (await longText(10)).json()).cached, true)
  assert.equal(await charLimit(), 50000)
  process.env.OPENAI_API_KEY = 'test'
  process.env.DAILY_BUDGET_USD = '0'
  assert.equal((await longText(50000)).status, 429)
  delete process.env.DAILY_BUDGET_USD
  assert.equal(await charLimit(), 50000)
  assert.equal((await longText(50000)).status, 200)
  await click(123, approval)
  assert.equal(await charLimit(), 20000)
  assert.equal((await longText(20001)).status, 413)
  assert.equal(modelCalls, 1)
  now += 86400001
  assert.equal(await quota(), 5)
  assert.equal((await dashboard()).bonuses, 0)
  const bob = await register('bob@example.com', 'test-password-2')
  now += 61000
  await register(email, 'changed-password')
  assert.equal((await profile(first)).quotaTelegram, undefined)
  assert.equal((await post('login', email, 'test-password-1')).status, 401)
  const login = await post('login', email, 'changed-password')
  assert.equal(login.status, 200)
  const alice = login.headers.get('set-cookie').split(';')[0]
  const panel = origin + '/api/admin'
  const control = (cookie, mode) => request(panel + '?mode=' + mode, {
    method: 'POST', headers: { cookie, 'x-itog': '1', 'sec-fetch-site': 'same-origin' }
  })
  assert.equal((await control(alice, 'disable')).status, 403)
  process.env.ADMIN_EMAIL = '  ' + email.toUpperCase() + '  '
  assert.equal((await profile(alice)).admin, true)
  assert.equal((await profile(bob)).admin, false)
  assert.equal((await request(panel + '?stats', { headers: { cookie: first } })).status, 403)
  assert.equal((await request(origin + '/admin', { headers: { cookie: bob } })).status, 403)
  assert.equal((await request(panel + '?mode=disable', { method: 'POST', headers: {
    cookie: alice, 'x-itog': '1', 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await request(origin + '/admin')).status, 403)
  assert.equal((await request(origin + '/admin', { headers: { cookie: alice } })).status, 200)
  assert.equal((await request(panel + '?stats', { headers: { cookie: bob } })).status, 403)
  const adminStats = await request(panel + '?stats', { headers: { cookie: alice } })
  assert.equal((await adminStats.json()).monthly.budget, 5)
  const logs = async () => (await request(panel + '?logs', { headers: { cookie: alice } })).json()
  assert.equal((await request(panel + '?logs', { headers: { cookie: bob } })).status, 403)
  assert.equal((await control(bob, 'logging&level=trace')).status, 403)
  assert.equal((await control(alice, 'logging&level=other')).status, 400)
  assert.equal((await logs()).level, 'info')
  assert.equal((await control(alice, 'logging&level=trace')).status, 200)
  const trace = { 'x-itog': '1', 'sec-fetch-site': 'same-origin', 'x-itog-tab': 'abcdef1234567890',
    'x-itog-step': '2', 'content-type': 'application/json' }
  const button = control => request(base + '?click', { method: 'POST', headers: trace, body: JSON.stringify({ control }) })
  assert.equal((await button('a@example.com')).status, 400)
  const press = await button('submit')
  assert.equal(press.status, 204)
  assert.equal(press.headers.get('x-itog-trace'), '1')
  await request(base, { headers: trace })
  const events = (await logs()).events
  const action = events.find(e => e.id === press.headers.get('x-request-id'))
  assert.equal(action.detail, 'Подвести итоги')
  assert.equal(action.level, 'trace')
  assert.equal(action.step, 2)
  assert.ok(events.some(e => e.level === 'debug' && e.tab === action.tab))
  assert.doesNotMatch(JSON.stringify(events), /@example|test-password|itog_sid|changed-password|private@example/)
  assert.equal((await control(alice, 'logging&level=error')).status, 200)
  const before = (await logs()).events.length
  assert.equal((await button('help')).headers.get('x-itog-trace'), null)
  await profile(bob)
  assert.equal((await logs()).events.length, before)
  assert.equal((await control(alice, 'logging&level=info')).status, 200)
  const grant = (cookie, scope, amount, email, id = crypto.randomUUID()) => request(panel + '?mode=grant', {
    method: 'POST', headers: { cookie, 'x-itog': '1', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
    body: JSON.stringify({ scope, amount, email, id })
  })
  assert.equal((await grant(bob, 'global', 5)).status, 403)
  assert.equal((await grant(alice, 'user', 5, 'missing@example.com')).status, 404)
  for (const n of [0, -1, 101, 2.5, '3']) assert.equal((await grant(alice, 'global', n)).status, 400)
  const id = crypto.randomUUID()
  for (let i = 0; i < 2; i++) {
    const change = await grant(alice, 'both', 7, 'Bob@Example.com', id)
    assert.equal(change.status, 200)
    assert.equal((await change.json()).personalRemaining, 12)
  }
  assert.equal((await grant(alice, 'both', 6, 'bob@example.com', id)).status, 409)
  assert.equal((await dashboard()).limit, 17)
  assert.equal((await (await grant(alice, 'global', 2)).json()).remaining, 19)
  assert.equal((await (await grant(alice, 'user', 3, email)).json()).personalRemaining, 8)
  const updatedQuota = await (await request(origin + '/api/summary', { headers: { cookie: bob } })).json()
  assert.equal(updatedQuota.personalLimit, 12)
  assert.equal(updatedQuota.limit, 19)
  assert.equal((await control(bob, 'disable')).status, 403)
  assert.equal((await (await control(alice, 'disable')).json()).enabled, false)
  assert.equal((await reserveQuota('guest:a', 1, limits())).id, undefined)
  assert.equal((await (await control(alice, 'enable')).json()).enabled, true)
  assert.equal((await control(bob, 'guests-off')).status, 403)
  assert.equal((await (await control(alice, 'guests-off')).json()).guests, false)
  assert.equal((await (await request(origin + '/api/summary')).json()).loginRequired, true)
  assert.equal((await longText(15, '')).status, 401)
  assert.equal((await longText(15, bob)).status, 200)
  assert.equal((await (await control(alice, 'guests-on')).json()).guests, true)
  assert.equal((await (await request(origin + '/api/summary')).json()).loginRequired, undefined)
  await request(base + '?history', { method: 'DELETE', headers: { cookie: bob, 'x-itog': '1' } })
  const list = cookie => request(base + '?history', { headers: { cookie } })
  assert.equal((await list(first)).status, 401)
  for (let i = 0; i < 21; i++) await saveReport({ headers: { cookie: alice } }, { summary: [String(i)], tasks: [] })
  const items = await (await list(alice)).json()
  assert.equal(items.length, 20)
  assert.deepEqual(items[0].summary, ['20'])
  assert.deepEqual(await (await list(bob)).json(), [])
  const headers = { origin, cookie: alice, 'x-itog': '1', 'Content-Type': 'application/json' }
  const task = { action: 'Проверить', done: false, quote: 'Аня проверит' }
  const saved = await saveReport({ headers }, { title: 'План', summary: ['Итог'], tasks: [task] }, 'Аня проверит')
  const draft = { ...saved, title: 'Новый план', tasks: [{ ...task, done: true, quote: 'Подмена' }] }
  const change = cookie => request(base + '?history', { method: 'PATCH', headers: { ...headers, cookie },
    body: JSON.stringify(draft) })
  assert.equal((await change(bob)).status, 409)
  const updated = await (await change(alice)).json()
  assert.equal(updated.title, 'Новый план')
  assert.equal(updated.tasks[0].quote, task.quote)
  assert.equal(updated.tasks[0].done, true)
  assert.equal((await change(alice)).status, 409)
  const duplicate = await request(origin + '/api/summary', { method: 'POST', headers,
    body: JSON.stringify({ text: 'Аня проверит' }) })
  assert.deepEqual(await duplicate.json(), { ...updated, cached: true })
  assert.deepEqual((await (await list(alice)).json())[0], updated)
  assert.equal((await request(base + '?history', { method: 'DELETE', headers: { cookie: alice } })).status, 403)
  const remove = (cookie, revision) => request(base + '?history&revision=' + revision, {
    method: 'DELETE', headers: { ...headers, cookie }
  })
  assert.equal((await remove(bob, updated.revision)).status, 409)
  assert.equal((await remove(alice, saved.revision)).status, 409)
  assert.equal((await remove(alice, updated.revision)).status, 200)
  assert.equal((await (await list(alice)).json()).length, 19)
  await request(base + '?history', { method: 'DELETE', headers })
  assert.deepEqual(await (await list(alice)).json(), [])
  await request(base + '?logout', { method: 'POST', headers })
  assert.equal((await list(alice)).status, 401)
})
