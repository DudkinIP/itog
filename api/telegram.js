import { timingSafeEqual } from 'node:crypto'
import { botName, handleUpdate } from '../telegram.js'
import { requestLog } from '../events.js'

export default async function webhook(req, res) {
  const log = requestLog(res, 'Telegram')
  const finish = async status => {
    if (status < 500 && status >= 400) return res.writeHead(status).end()
    await log.write(status, status === 503 || (status === 200 && Boolean(log.detail)))
    res.writeHead(status).end()
  }
  if (req.method !== 'POST' || !botName()) return finish(404)
  const secret = Buffer.from(process.env.TELEGRAM_WEBHOOK_SECRET)
  const header = Buffer.from(req.headers['x-telegram-bot-api-secret-token'] || '')
  if (header.length !== secret.length || !timingSafeEqual(secret, header)) return finish(403)
  let update = req.body
  if (update === undefined) {
    try {
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 65536) return finish(413)
      }
      update = JSON.parse(raw)
    } catch { return finish(400) }
  }
  try {
    await handleUpdate(update, log)
    return finish(200)
  } catch { return finish(503) }
}
