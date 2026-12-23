import { store } from './storage.js'
import { requestLog, controlLabel } from './events.js'
import { botName, createTicket } from './telegram.js'
import { rateLimited, alertAdmin, checkTurnstile } from './protection.js'
import { randomBytes, createHash, scrypt, randomInt, timingSafeEqual } from 'node:crypto'

import { promisify } from 'node:util'
const derive = promisify(scrypt)
const random = () => randomBytes(32).toString('base64url')
const digest = value => createHash('sha256').update(value).digest('base64url')
const ttl = 7 * 86400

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

export function isAdmin(user) {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase()
  return Boolean(email && user?.name === email && user.key === 'history:' + digest(email))
}

function view(raw) {
  const { fingerprint, ...data } = JSON.parse(raw)
  return { ...data, title: data.title || data.summary[0].slice(0, 120), revision: digest(raw), saved: true }
}

export async function cachedReport(user, text) {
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

export async function registeredIdentity(email) {
  const key = 'user:' + digest(email.trim().toLowerCase())
  return await store('get', key) ? key : null
}

export async function body(req, max = 2048) {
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

async function sendCode(email, code, log) {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST', signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY.trim(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.MAIL_FROM.trim(), to: [email], subject: 'Итог — подтверждение почты',
      text: 'Код для создания аккаунта или смены пароля — ' + code +
        '. Действует 10 минут. Никому не передавайте код. Если вы его не запрашивали, проигнорируйте письмо.' })
  })
  if (response.ok) return null
  const data = await response.json().catch(() => null)
  const reason = String(data?.message || '')
  let codeName = 'unavailable'
  let message = 'Почтовый сервис недоступен. Повторите через минуту.'
  if (/only send testing emails|own email address/i.test(reason)) {
    codeName = 'test_sender'
    message = 'Включён тестовый режим почты. Получить код может только владелец аккаунта Resend.'
  } else if (/domain.*verif|from.*address/i.test(reason)) {
    codeName = 'sender_domain'
    message = 'Адрес отправителя не настроен. Владельцу сервиса нужно проверить домен в Resend.'
  } else if ([401, 403].includes(response.status)) {
    codeName = 'access_denied'
    message = 'Отправка писем недоступна. Владельцу сервиса нужно проверить доступ к Resend.'
  } else if (response.status === 429) {
    codeName = 'rate_limit'
    message = 'Почтовый сервис временно ограничил отправку. Попробуйте позже.'
  }
  // Provider messages may contain the account owner's email address.
  console.warn('resend', codeName, response.status)
  log.detail = 'Resend · ' + codeName + ' · HTTP ' + response.status
  return message
}

function accountInfo(user) {
  const info = { name: user?.name || null, admin: isAdmin(user) }
  if (process.env.TURNSTILE_SITE_KEY?.trim()) info.turnstileSiteKey = process.env.TURNSTILE_SITE_KEY.trim()
  if (user && botName()) info.quotaTelegram = botName()
  return info
}

export async function handleAccount(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  const query = new URL(req.url, 'http://localhost').searchParams
  const log = requestLog(res, 'Аккаунт', req)
  const send = log.json
  const fail = (status, error) => send(status, { error })
  const limited = () => fail(429, 'Слишком много попыток. Попробуйте позже.')
  const secure = process.env.VERCEL || req.socket?.encrypted || req.headers['x-forwarded-proto'] === 'https'
  const setCookie = (sid, age) => res.setHeader('Set-Cookie',
    'itog_sid=' + sid + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + age + (secure ? '; Secure' : ''))
  try {
    if (req.method === 'POST' && query.has('click')) {
      if (req.headers['x-itog'] !== '1' || req.headers['sec-fetch-site'] !== 'same-origin' || !log.tab)
        return res.writeHead(403).end()
      if (await rateLimited(req, res, 'click', log)) return
      let data
      try { data = await body(req, 128) } catch { return res.writeHead(400).end() }
      log.detail = controlLabel(data?.control)
      if (!log.detail) return res.writeHead(400).end()
      log.action = 'Нажатие кнопки'
      log.level = 'trace'
      await log.write(204)
      return res.writeHead(204).end()
    }
    if (await rateLimited(req, res, 'account', log)) return
    if (req.method === 'GET') {
      log.action = query.has('history') ? 'История встреч' : 'Профиль'
      const user = await account(req)
      if (!query.has('history')) return send(200, accountInfo(user))
      if (!user) return fail(401, 'Войдите снова.')
      return send(200, (await store('list', user.key)).map(view))
    }
    if (req.headers['x-itog'] !== '1' || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin'))
      return fail(403, 'Запрос отклонён.')
    if (req.method === 'PATCH' && query.has('history')) {
      log.action = 'Изменение отчёта'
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
      log.action = query.has('revision') ? 'Удаление отчёта' : 'Очистка истории'
      const user = await account(req)
      if (!user) return fail(401, 'Войдите снова.')
      if (query.has('revision')) {
        const revision = query.get('revision')
        const raw = (await store('list', user.key)).find(row => digest(row) === revision)
        if (!raw || !await store('remove', user.key, raw))
          return fail(409, 'Запись изменилась или уже удалена. Откройте историю заново.')
      } else {
        await store('del', user.key)
      }
      return send(200, {})
    }
    if (req.method !== 'POST') return fail(405, 'Используйте POST.')
    if (query.has('quota')) {
      log.action = query.has('chars') ? 'Ссылка на увеличение объёма' : 'Ссылка на квоту'
      const user = await account(req)
      if (!user) return fail(401, 'Войдите снова.')
      if (!botName()) return fail(503, 'Бот пока недоступен.')
      const ticket = await createTicket(user, query.has('chars') ? 'chars' : 'quota')
      if (!ticket) return fail(429, 'Слишком много ссылок. Попробуйте через 10 минут.')
      return send(200, { ticket })
    }
    if (query.has('logout')) {
      log.action = 'Выход'
      const sid = cookie(req, 'itog_sid')
      if (sid) await store('del', 'session:' + digest(sid))
      setCookie('', 0)
      return send(200, {})
    }
    let data
    try { data = await body(req, query.has('code') ? 4096 : 2048) } catch { return fail(400, 'Проверьте данные.') }
    const email = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : ''
    if (email.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email))
      return fail(400, 'Проверьте адрес почты.')
    const id = digest(email)
    if (query.has('code')) {
      log.action = 'Отправка кода'
      if (await rateLimited(req, res, 'mail', log)) return
      log.detail = 'Cloudflare Turnstile'
      try {
        if (!await checkTurnstile(data['cf-turnstile-response']))
          return fail(403, 'Пройдите проверку перед отправкой кода.')
      } catch { return fail(503, 'Проверка Cloudflare недоступна. Попробуйте позже.') }
      log.detail = 'Resend'
      if (!process.env.RESEND_API_KEY?.trim() || !process.env.MAIL_FROM?.trim())
        return fail(503, 'Отправка писем ещё не настроена. Пока доступен гостевой режим.')
      if (await store('count', 'mail:' + id, null, 60) > 1)
        return fail(429, 'Повторный код можно запросить через минуту.')
      const sent = await store('count', 'mail:total', null, 3600)
      if (sent === 21) await alertAdmin('Исчерпан часовой лимит отправки писем.')
      if (sent > 20) return limited()
      const code = String(randomInt(10000000, 100000000))
      try {
        const error = await sendCode(email, code, log)
        if (error) return fail(503, error)
      } catch (error) {
        console.warn('resend', error.name === 'TimeoutError' ? 'timeout' : 'connection_failed')
        return fail(503, 'Нет ответа от почтового сервиса. Попробуйте через минуту.')
      }
      try {
        await store('set', 'challenge:' + id, digest(id + code), 600)
      } catch {
        return fail(503, 'Письмо отправлено, но код не сохранён. Запросите новый через минуту.')
      }
      return send(200, {})
    }
    log.action = query.has('confirm') ? 'Подтверждение почты' : 'Вход'
    if (await rateLimited(req, res, 'signin', log)) return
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
    return send(200, accountInfo({ name: email, key: 'history:' + id }))
  } catch {
    return fail(503, query.has('code') ? 'Не удалось проверить лимит отправки. Письмо не отправлено.' : 'Сервис временно недоступен.')
  }
}
