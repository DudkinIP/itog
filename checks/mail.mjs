import { redisCommand, redisConfig } from '../storage.js'

// No recipients, codes, credentials or provider response bodies in console output.
const fail = message => {
  process.exitCode = 1
  console.error(message)
}

async function checkRedis() {
  const config = redisConfig()
  if (!config) return console.log('Локально используется SQLite. Настройки Redis на Vercel проверяются отдельно.')
  try {
    if (await redisCommand(config, ['PING']) !== 'PONG') return fail('Redis — нет ответа PONG.')
    await redisCommand(config, ['EVAL', 'return 1', 0])
    console.log('Redis — подключение и запуск скриптов доступны. Запись не проверялась.')
  } catch {
    fail('Redis — проверьте причину выше. Регистрация зависит от доступа к базе.')
  }
}

async function checkResend() {
  const key = process.env.RESEND_API_KEY?.trim()
  const from = process.env.MAIL_FROM?.trim()
  if (!from) fail('MAIL_FROM отсутствует.')
  else if (/@resend\.dev>?$/i.test(from)) console.log('Resend — тестовый отправитель, доступна только почта владельца.')
  if (!key?.startsWith('re_')) return fail('Проверьте RESEND_API_KEY.')
  const response = await fetch('https://api.resend.com/domains?limit=1', {
    headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(6000), redirect: 'error'
  })
  if (response.ok) return console.log('Resend — ключ принят, список доменов доступен.')
  const data = await response.json().catch(() => null)
  if (data?.name === 'restricted_api_key') {
    console.log('Resend — ключ ограничен отправкой. Проверка доменов для него недоступна.')
    return
  }
  fail('Resend — ошибка проверки доступа, HTTP ' + response.status)
}

async function checkSite() {
  const response = await fetch('https://itog-meeting.vercel.app/api/summary', {
    signal: AbortSignal.timeout(6000), redirect: 'error'
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !Number.isInteger(data?.remaining))
    return fail('Vercel — счётчик недоступен, HTTP ' + response.status + '. Проверьте Logs.')
  console.log('Vercel — чтение общей квоты доступно.')
}

console.log('Проверка без отправки писем. Для Redis и Resend используются локальные переменные.')
await Promise.all([checkRedis(), checkResend().catch(() => fail('Resend — нет соединения.')),
  checkSite().catch(() => fail('Vercel — нет соединения.'))])
