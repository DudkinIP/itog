import { timingSafeEqual } from 'node:crypto'
import { botName, handleUpdate } from '../telegram.js'

export default async function webhook(req, res) {
  if (req.method !== 'POST' || !botName()) return res.writeHead(404).end()
  const secret = Buffer.from(process.env.TELEGRAM_WEBHOOK_SECRET)
  const header = Buffer.from(req.headers['x-telegram-bot-api-secret-token'] || '')
  if (header.length !== secret.length || !timingSafeEqual(secret, header)) return res.writeHead(403).end()
  let update = req.body
  if (update === undefined) {
    try {
      let raw = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        raw += chunk
        if (raw.length > 65536) return res.writeHead(413).end()
      }
      update = JSON.parse(raw)
    } catch { return res.writeHead(400).end() }
  }
  try {
    await handleUpdate(update)
    res.writeHead(200).end()
  } catch { res.writeHead(503).end() }
}
