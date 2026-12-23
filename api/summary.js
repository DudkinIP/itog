import { account, saveReport, cachedReport } from '../accounts.js'
import { rateLimited } from '../protection.js'
import { identity, limits, reserveQuota, quotaStatus, settle, maxExtendedInput } from '../quota.js'

import { ProviderError, checkAvailability, prepareRequest, summarize } from '../openai.js'

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  function send(status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify(data))
  }
  function providerError(error) {
    if (error.retry) res.setHeader('Retry-After', error.retry)
    console.warn('summary:', error.code, error.status)
    return send(error.status, { code: error.code, error: error.message })
  }
  if (req.method === 'GET') {
    try {
      if (await rateLimited(req, res, 'status')) return
      return send(200, await quotaStatus(identity(req, await account(req))))
    } catch {
      return send(503, { error: 'Не удалось проверить лимит.' })
    }
  }
  if (req.method !== 'POST') return send(405, { error: 'Используйте POST.' })
  if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
    return send(403, { error: 'Отправьте запрос со страницы приложения.' })
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    return send(415, { error: 'Ожидается JSON.' })
  try {
    if (await rateLimited(req, res, 'summary')) return
  } catch { return send(503, { error: 'Не удалось проверить лимит.' }) }

  let text
  try {
    let body = req.body
    if (body === undefined) {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 300000) return send(413, { error: 'Сократите текст встречи.' })
        chunks.push(chunk)
      }
      body = JSON.parse(Buffer.concat(chunks).toString())
    }
    text = body.text
  } catch {
    return send(400, { error: 'Не удалось прочитать запрос.' })
  }
  if (!nonempty(text)) return send(400, { error: 'Введите текст встречи.' })
  let config, user
  try { config = limits() } catch { return send(503, { error: 'Проверьте настройки лимитов.' }) }
  const length = text.length
  if (length > maxExtendedInput) return send(413, { error: 'Максимум ' + maxExtendedInput + ' символов.' })
  text = text.trim()
  try {
    user = await account(req)
    if (length > config.input && (!user || length > (await quotaStatus(identity(req, user))).maxInput))
      return send(413, { error: 'Сократите текст до ' + config.input + ' символов.' })
    const cached = await cachedReport(user, text)
    if (cached) return send(200, cached)
  } catch {
    return send(503, { error: 'История недоступна. Повторите позже.' })
  }
  const key = process.env.OPENAI_API_KEY
  if (!key) return send(503, { error: 'Сервис не настроен. Добавьте ключ OpenAI на сервере.' })

  let request, reservation
  try {
    await checkAvailability()
    request = prepareRequest(text, config)
    reservation = await reserveQuota(identity(req, user), request.amount, config, length)
    if (reservation.error) {
      const seconds = Math.ceil(reservation.wait / 1000)
      if (seconds > 0) res.setHeader('Retry-After', seconds)
      return send(reservation.status || 429, { error: reservation.error })
    }
  } catch (error) {
    if (error instanceof ProviderError) return providerError(error)
    return send(503, { error: 'Не удалось проверить лимит. Запрос к модели не отправлен.' })
  }

  const meter = {}
  try {
    let report
    try {
      report = await summarize(request, key, meter)
    } finally {
      try { await settle(reservation.id, meter.usage, Boolean(report)) }
      catch { console.warn('budget: reservation retained') }
    }
    try {
      const saved = await saveReport(req, report, text)
      if (saved) return send(200, saved)
    } catch {
      report.saved = false
    }
    send(200, report)
  } catch (error) {
    if (error instanceof ProviderError) return providerError(error)
    console.warn('summary:', error.name === 'TimeoutError' ? 'timeout' : 'invalid_response')
    send(502, { error: error.name === 'TimeoutError'
      ? 'Ответ занял слишком много времени. Попробуйте сократить текст.'
      : 'Не удалось получить итоги встречи. Попробуйте ещё раз.' })
  }
}
