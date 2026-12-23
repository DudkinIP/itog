import { store } from './storage.js'
import { identity } from './quota.js'
import { botName, telegram } from './telegram.js'

// Align windows across Vercel instances so Retry-After matches the reset.
const policies = {
  click: [60, 60, 'диагностика кнопок'],
  summary: [15, 60, 'обработка встреч'],
  status: [90, 60, 'проверка квоты'],
  account: [90, 60, 'аккаунт и история'],
  signin: [15, 60, 'вход и подтверждение'],
  mail: [5, 600, 'запрос почтового кода'],
  admin: [60, 60, 'админка']
}

const blocked = new Map()

export async function alertAdmin(reason) {
  if (!botName()) return
  try {
    if (await store('count', 'security:alert', null, 900) !== 1) return
    await telegram('sendMessage', {
      chat_id: process.env.TELEGRAM_ADMIN_ID,
      text: 'Итог · Подозрительная активность. ' + reason +
        ' Проверьте трафик в Vercel. Повторные уведомления приостановлены на 15 минут.'
    })
  } catch { console.warn('Security alert unavailable') }
}

export async function rateLimited(req, res, policy, log) {
  const [max, seconds, label] = policies[policy]
  const now = Date.now()
  const window = Math.floor(now / (seconds * 1000))
  const reset = (window + 1) * seconds * 1000
  const key = 'rate:' + policy + ':' + window + ':' + identity(req)
  function reject(wait) {
    res.setHeader('Retry-After', String(wait))
    res.writeHead(429, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      error: 'Слишком много запросов. Повторите через ' + wait + ' с.'
    }))
    return true
  }
  const until = blocked.get(key)
  if (until > now) return reject(Math.ceil((until - now) / 1000))
  blocked.delete(key)
  const count = await store('count', key, null, seconds)
  if (count <= max) return false
  if (blocked.size >= 2048) blocked.delete(blocked.keys().next().value)
  blocked.set(key, reset)
  if (count === max + 1) {
    if (log) {
      log.action = 'Лимит по IP'
      log.detail = label
      await log.write(429)
    }
    await alertAdmin('Превышен лимит с одного IP (' + label + '), ' + max + ' за ' + seconds + ' с.')
  }
  return reject(Math.max(1, Math.ceil((reset - Date.now()) / 1000)))
}

export async function checkTurnstile(token) {
  const site = process.env.TURNSTILE_SITE_KEY?.trim()
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim()
  if (!site && !secret) return true
  if (!site || !secret) throw Error('Incomplete Turnstile configuration')
  if (typeof token !== 'string' || !token || token.length > 2048) return false
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
    body: new URLSearchParams({ secret, response: token })
  })
  if (!response.ok) throw Error('Turnstile unavailable')
  const result = await response.json()
  return result.success === true && result.action === 'email_code'
}
