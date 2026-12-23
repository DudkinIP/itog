import { botName, telegram } from '../telegram.js'

async function setup() {
  if (!process.env.TELEGRAM_BOT_TOKEN) throw Error()
  const bot = await telegram('getMe', {})
  console.log('TELEGRAM_BOT_USERNAME=' + bot.username)
  if (!process.argv[2]) {
    const updates = await telegram('getUpdates', { limit: 100 })
    const owner = updates.map(update => update.message).find(msg =>
      msg?.chat.type === 'private' && msg.from.username?.toLowerCase() === 'ppalychh' && msg.text === '/start')
    if (owner) console.log('TELEGRAM_ADMIN_ID=' + owner.from.id)
    else console.log('Отправьте /start боту с аккаунта @ppalychh и повторите команду.')
    return
  }
  const url = new URL(process.argv[2])
  if (url.protocol !== 'https:' || url.username || url.password || botName()?.toLowerCase() !== bot.username.toLowerCase())
    throw Error()
  await telegram('setWebhook', {
    url: url.origin + '/api/telegram', secret_token: process.env.TELEGRAM_WEBHOOK_SECRET,
    allowed_updates: ['message', 'callback_query']
  })
  console.log('Webhook подключён к ' + url.origin + '/api/telegram')
}

setup().catch(() => {
  console.error('Проверьте настройки Telegram, URL и соединение. Получение ID доступно до установки webhook.')
  process.exitCode = 1
})
