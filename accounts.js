import { localStore } from './database.js'
import { randomBytes, createHash, scrypt, randomInt, timingSafeEqual } from 'node:crypto'

import { promisify } from 'node:util'
const derive = promisify(scrypt)
const random = () => randomBytes(32).toString('base64url')
const digest = value => createHash('sha256').update(value).digest('base64url')
const ttl = 7 * 86400

async function store(op, key, value, seconds = ttl) {
  const { VERCEL, UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = process.env
  if (VERCEL || url || token) {
    if (!url || !token) throw Error('Redis not configured')
    const commands = {
      edit: ['EVAL', "if redis.call('LINDEX',KEYS[1],ARGV[1])==ARGV[2] then redis.call('LSET',KEYS[1],ARGV[1],ARGV[3]); return 1 end; return 0",
        1, key, value?.index, value?.before, value?.next],
      set: ['SET', key, value, 'EX', seconds],
      put: ['SET', key, value],
      take: ['EVAL', "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0", 1, key, value],
      count: ['EVAL', "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n", 1, key, seconds],
      get: ['GET', key],
      del: ['DEL', key],
      list: ['LRANGE', key, 0, 19],
      add: ['EVAL', "redis.call('LPUSH',KEYS[1],ARGV[1]); return redis.call('LTRIM',KEYS[1],0,19)", 1, key, value]
    }
    const response = await fetch(url, {
      method: 'POST', signal: AbortSignal.timeout(4000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands[op])
    })
    const data = await response.json()
    if (!response.ok || data.error || !('result' in data)) throw Error('Storage unavailable')
    return data.result
  }

  return localStore(op, key, value, seconds)
}

function cookie(req, name) {
  return req.headers.cookie?.split(/;\s*/).find(pair => pair.startsWith(name + '='))?.slice(name.length + 1)
}

export async function account(req) {
  const sid = cookie(req, 'itog_sid')
  if (!sid) return null
  const session = JSON.parse(await store('get', 'session:' + digest(sid)) || 'null')
  if (!session?.version) return null
  const user = JSON.parse(await store('get', 'user:' + session.id) || 'null')
  return user?.version === session.version ? { key: 'history:' + session.id, name: session.name } : null
}

function view(raw) {
  const { fingerprint, ...data } = JSON.parse(raw)
  return { ...data, title: data.title || data.summary[0].slice(0, 120), revision: digest(raw), saved: true }
}

export async function cachedReport(req, text) {
  const user = await account(req)
  if (!user) return
  const hash = digest(text)
  const raw = (await store('list', user.key)).find(row => JSON.parse(row).fingerprint === hash)
  if (raw) return { ...view(raw), cached: true }
}

export async function saveReport(req, result, text) {
  const user = await account(req)
  if (!user) return
  const raw = JSON.stringify({ title: result.title, fingerprint: text && digest(text),
    date: Date.now(), summary: result.summary, tasks: result.tasks })
  await store('add', user.key, raw)
  return view(raw)
}

function changes(original, input) {
  const valid = (s, max) => typeof s === 'string' && s.trim() && s.length <= max
  if (!valid(input.title, 120) || !Array.isArray(input.summary) || !input.summary.length ||
      input.summary.length > 30 || !input.summary.every(s => valid(s, 3000)) ||
      !Array.isArray(input.tasks) || input.tasks.length !== original.tasks.length) return
  const tasks = []
  for (const [index, task] of input.tasks.entries()) {
    if (!valid(task?.action, 2000) || typeof task.done !== 'boolean' ||
        [task.owner, task.deadline].some(s => s != null && !valid(s, 500))) return
    tasks.push({ action: task.action, owner: task.owner || null, deadline: task.deadline || null,
      done: task.done, quote: original.tasks[index].quote || null })
  }
  return JSON.stringify({ title: input.title, fingerprint: original.fingerprint,
    date: original.date, summary: input.summary, tasks })
}

async function passwordHash(password, salt) {
  return derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })
}

async function body(req, max = 2048) {
  if (req.body !== undefined) return req.body
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > max) throw Error('Too large')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

async function sendCode(email, code) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.MAIL_FROM, to: [email], subject: 'Итог — подтверждение почты',
      text: 'Код для создания аккаунта или смены пароля — ' + code +
        '. Действует 10 минут. Никому не передавайте код. Если вы его не запрашивали, проигнорируйте письмо.' })
  })
  if (!response.ok) throw Error('Mail unavailable')
}

export async function handleAccount(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const query = new URL(req.url, 'http://localhost').searchParams
  const send = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
  const fail = (status, error) => send(status, { error })
  const limited = () => fail(429, 'Слишком много попыток. Попробуйте позже.')
  const secure = process.env.VERCEL || req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https'
  const setCookie = (sid, age) => res.setHeader('Set-Cookie',
    'itog_sid=' + sid + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age + (secure ? '; Secure' : ''))
  try {
    if (req.method === 'GET') {
      const user = await account(req)
      if (!query.has('history')) return send(200, { name: user?.name || null })
      if (!user) return fail(401, 'Войдите снова.')
      return send(200, (await store('list', user.key)).map(view))
    }
    if (req.headers['x-itog'] !== '1' || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin'))
      return fail(403, 'Запрос отклонён.')
    if (req.method === 'PATCH' && query.has('history')) {
      const user = await account(req)
      if (!user) return fail(401, 'Войдите снова.')
      let input
      try { input = await body(req, 150000) } catch { return fail(400, 'Проверьте размер отчёта.') }
      const rows = await store('list', user.key)
      const index = rows.findIndex(raw => digest(raw) === input?.revision)
      const conflict = () => fail(409, 'Отчёт изменился. Откройте его заново из истории.')
      if (index < 0) return conflict()
      const before = rows[index]
      const next = changes(JSON.parse(before), input)
      if (!next || Buffer.byteLength(next) > 150000) return fail(400, 'Проверьте поля и длину отчёта.')
      if (!await store('edit', user.key, { index, before, next })) return conflict()
      return send(200, view(next))
    }
    if (req.method === 'DELETE' && query.has('history')) {
      const user = await account(req)
      if (!user) return fail(401, 'Войдите снова.')
      await store('del', user.key)
      return send(200, {})
    }
    if (req.method !== 'POST') return fail(405, 'Используйте POST.')
    if (query.has('logout')) {
      const sid = cookie(req, 'itog_sid')
      if (sid) await store('del', 'session:' + digest(sid))
      setCookie('', 0)
      return send(200, {})
    }
    let data
    try { data = await body(req) } catch { return fail(400, 'Проверьте данные.') }
    const email = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : ''
    if (email.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email))
      return fail(400, 'Проверьте адрес почты.')
    const id = digest(email)
    if (query.has('code')) {
      if (!process.env.RESEND_API_KEY || !process.env.MAIL_FROM)
        return fail(503, 'Отправка писем ещё не настроена. Пока доступен гостевой режим.')
      if (await store('count', 'mail:' + id, null, 60) > 1)
        return fail(429, 'Повторный код можно запросить через минуту.')
      if (await store('count', 'mail:total', null, 3600) > 20) return limited()
      const code = String(randomInt(10000000, 100000000))
      await store('set', 'challenge:' + id, digest(id + code), 600)
      await sendCode(email, code)
      return send(200, {})
    }
    const { password, code } = data
    if (typeof password !== 'string' || password.length < 12 || password.length > 128)
      return fail(400, 'Пароль должен содержать от 12 до 128 символов.')
    if (await store('count', 'tries:' + id, null, 600) > 8 ||
        await store('count', 'tries:total', null, 60) > 40) return limited()
    let user
    if (query.has('confirm')) {
      if (typeof code !== 'string') return fail(400, 'Введите код из письма.')
      const proof = digest(id + code)
      if (!/^[0-9]{8}$/.test(code) || !await store('take', 'challenge:' + id, proof)) return fail(400, 'Код неверный или устарел.')
      const salt = random()
      user = { salt, hash: (await passwordHash(password, salt)).toString('base64'), version: random() }
      await store('put', 'user:' + id, JSON.stringify(user))
    } else if (query.has('login')) {
      user = JSON.parse(await store('get', 'user:' + id) || 'null')
      const hash = await passwordHash(password, user?.salt || random())
      if (!user || !timingSafeEqual(hash, Buffer.from(user.hash, 'base64')))
        return fail(401, 'Проверьте почту и пароль.')
    } else return fail(400, 'Неизвестная операция.')
    const sid = random()
    await store('set', 'session:' + digest(sid), JSON.stringify({ name: email, id, version: user.version }))
    setCookie(sid, ttl)
    send(200, { name: email })
  } catch {
    fail(503, query.has('code') ? 'Не удалось отправить письмо. Повторите через минуту.' : 'Сервис временно недоступен.')
  }
}
