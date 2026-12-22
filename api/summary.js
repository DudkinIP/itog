import { saveReport, cachedReport } from '../accounts.js'
import { reserveQuota, quotaStatus } from '../quota.js'

import { ProviderError, checkAvailability, summarize } from '../openai.js'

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
      return send(200, await quotaStatus())
    } catch {
      return send(503, { error: 'Не удалось проверить лимит.' })
    }
  }
  if (req.method !== 'POST') return send(405, { error: 'Используйте POST.' })
  if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
    return send(403, { error: 'Отправьте запрос со страницы приложения.' })
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    return send(415, { error: 'Ожидается JSON.' })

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
  if (text.length > 50000) return send(413, { error: 'Сократите текст до 50 000 символов.' })
  text = text.trim()
  try {
    const cached = await cachedReport(req, text)
    if (cached) return send(200, cached)
  } catch {
    return send(503, { error: 'История недоступна. Повторите позже.' })
  }
  const key = process.env.OPENAI_API_KEY
  if (!key) return send(503, { error: 'Сервис не настроен. Добавьте ключ OpenAI на сервере.' })

  try {
    await checkAvailability()
    const wait = await reserveQuota()
    if (wait) {
      const seconds = Math.ceil(wait / 1000)
      res.setHeader('Retry-After', seconds)
      const delay = seconds < 60 ? seconds + ' сек.' : Math.ceil(seconds / 60) + ' мин.'
      return send(429, { error: 'Общий лимит приложения — 10 запросов за 24 часа с паузой 10 секунд. Повторите через ' + delay })
    }
  } catch (error) {
    if (error instanceof ProviderError) return providerError(error)
    return send(503, { error: 'Не удалось проверить лимит. Запрос к модели не отправлен.' })
  }

  try {
    const report = await summarize(text, key)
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
