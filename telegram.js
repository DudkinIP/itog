import { randomBytes } from 'node:crypto'
import { store } from './storage.js'
import { ledger } from './ledger.js'

const day = 86400000

export function botName() {
  const env = process.env
  const name = env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '')
  if (env.TELEGRAM_BOT_TOKEN && /^[1-9]\d{0,15}$/.test(env.TELEGRAM_ADMIN_ID || '') &&
      /^[\w-]{32,256}$/.test(env.TELEGRAM_WEBHOOK_SECRET || '') && /^[a-z]\w{4,31}$/i.test(name || ''))
    return name
}

export async function createTicket(user) {
  const who = 'user:' + user.key.slice('history:'.length)
  if (await store('count', 'bot:links:' + who, null, 600) > 3) return
  const id = randomBytes(24).toString('base64url')
  await store('set', 'bot:' + id, JSON.stringify({ who, email: user.name }), 600)
  return id
}

export async function telegram(method, body) {
  const response = await fetch('https://api.telegram.org/bot' + process.env.TELEGRAM_BOT_TOKEN + '/' + method, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(6000)
  })
  const data = await response.json()
  if (!response.ok || !data.ok) throw Error('Telegram unavailable')
  return data.result
}

function notify(chat_id, text) {
  return telegram('sendMessage', { chat_id, text }).catch(() => console.warn('Telegram notification failed'))
}

function requests(state, now) {
  state.requests = (state.requests || []).filter(r => r.until > now)
  return state.requests
}

async function submit(id, chat) {
  const key = 'bot:' + id
  const raw = await store('get', key)
  if (!raw) return notify(chat, 'Ссылка недействительна. Получите новую на сайте.')
  const { who, email } = JSON.parse(raw)
  const accepted = await ledger(state => {
    const now = Date.now()
    const list = requests(state, now)
    if (list.length >= 100 || list.some(r => r.who === who || r.chat === chat)) return false
    list.push({ id, who, chat, until: now + day })
    return true
  })
  if (!accepted) return notify(chat, 'Лимит заявок исчерпан. Попробуйте через 24 часа.')
  try {
    await telegram('sendMessage', {
      chat_id: process.env.TELEGRAM_ADMIN_ID,
      text: 'Заявка на дополнительные расшифровки\nПочта аккаунта: ' + email,
      reply_markup: { inline_keyboard: [[
        { text: 'Одобрить +5 на 24 ч', callback_data: 'yes:' + id },
        { text: 'Отказать', callback_data: 'no:' + id }
      ]] }
    })
  } catch (error) {
    await ledger(state => {
      state.requests = state.requests.filter(r => r.id !== id || r.decision)
    })
    throw error
  }
  await store('take', key, raw)
  await notify(chat, 'Заявка отправлена. Решение придёт сюда.')
}

async function decide(query) {
  const admin = process.env.TELEGRAM_ADMIN_ID
  if (String(query.from?.id) !== admin || String(query.message?.chat?.id) !== admin) return
  const match = /^(yes|no):([\w-]{32})$/.exec(query.data)
  if (!match) return
  const [, decision, id] = match
  const chat = await ledger(state => {
    const now = Date.now()
    const request = requests(state, now).find(r => r.id === id)
    if (!request || request.decision) return
    request.decision = decision
    if (decision === 'yes') request.until = now + day
    return request.chat
  })
  const result = decision === 'yes' ? 'Одобрено. Личный лимит увеличен на 5 на ближайшие 24 часа. Общий лимит сохраняется.' : 'Заявка отклонена.'
  await Promise.all([
    telegram('answerCallbackQuery', { callback_query_id: query.id, text: chat ? result : 'Заявка закрыта или истекла.' }).catch(() => {}),
    chat && notify(chat, result),
    chat && telegram('editMessageText', { chat_id: admin, message_id: query.message.message_id,
      text: query.message.text + '\n' + result, reply_markup: { inline_keyboard: [] } }).catch(() => {})
  ])
}

export async function handleUpdate(update) {
  if (update?.callback_query) return decide(update.callback_query)
  const msg = update?.message
  if (msg?.chat?.type !== 'private' || msg.chat.id !== msg.from?.id) return
  const match = /^\/start ([\w-]{32})$/.exec(msg.text)
  if (match) return submit(match[1], msg.chat.id)
  if (msg.text === '/start') return notify(msg.chat.id, 'Откройте «Итог», войдите и нажмите «Запросить ещё расшифровки».')
}
