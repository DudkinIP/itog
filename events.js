import { randomUUID } from 'node:crypto'
import { redisCommand, redisConfig, store } from './storage.js'

const key = 'itog:events:v1'
const ttl = 7 * 86400
export const levels = ['trace', 'debug', 'info', 'warn', 'error']
const levelKey = 'itog:log-level'

export async function threshold() {
  const config = redisConfig()
  const value = config ? await redisCommand(config, ['GET', levelKey], 1000) : await store('get', levelKey)
  return levels.includes(value) ? value : 'info'
}

export async function configureLevel(level) {
  if (!levels.includes(level)) throw Error('Invalid level')
  await store('put', levelKey, level, 315360000)
}

const controls = {
  adminLink: 'Админка', theme: 'Смена темы', help: 'Помощь', login: 'Войти', history: 'История',
  logout: 'Выйти', example: 'Вставить пример', upload: 'Загрузить файл', clear: 'Очистить',
  submit: 'Подвести итоги', openTelegram: 'Запросить расшифровки', moreChars: 'Запросить объём',
  botLink: 'Открыть бота', next: 'Следующая шутка', edit: 'Изменить отчёт', pdf: 'Печать / PDF',
  copy: 'Скопировать', close: 'Закрыть', dismiss: 'Закрыть окно', erase: 'Очистить историю',
  cancelAuth: 'Отменить вход', authGo: 'Отправить форму входа', register: 'Регистрация',
  forgot: 'Забыли пароль', backLogin: 'Вернуться ко входу', resend: 'Запросить код повторно',
  saveEdit: 'Сохранить правки', cancelEdit: 'Отменить правки', accept: 'Подтвердить', cancel: 'Отмена',
  historyCopy: 'Копировать из истории', historyOpen: 'Открыть отчёт', historyDelete: 'Удалить отчёт'
}

export function controlLabel(value) {
  return typeof value === 'string' && Object.hasOwn(controls, value) ? controls[value] : null
}
const append = `
redis.call('ZREMRANGEBYSCORE',KEYS[1],'-inf',ARGV[3])
redis.call('ZADD',KEYS[1],ARGV[1],ARGV[2])
redis.call('ZREMRANGEBYRANK',KEYS[1],0,-201)
return redis.call('EXPIRE',KEYS[1],ARGV[4])`

async function events(row) {
  const config = redisConfig()
  const now = Date.now()
  const cutoff = now - ttl * 1000
  if (config) {
    if (row) return redisCommand(config, ['EVAL', append, 1, key, now, row, cutoff, ttl], 1200)
    return redisCommand(config, ['ZREVRANGEBYSCORE', key, '+inf', '(' + cutoff, 'LIMIT', 0, 200])
  }
  const { localStore } = await import('./database.js')
  return localStore(row ? 'event' : 'events', key, row, ttl)
}

export async function recentEvents() {
  return (await events()).map(row => JSON.parse(row))
}

// Only server-defined labels and measurements belong here. Never serialize a request or response.
export function requestLog(res, action, req) {
  const id = randomUUID()
  const start = performance.now()
  res.setHeader('X-Request-Id', id)
  const tab = req?.headers['x-itog-tab']
  const log = { action, tab: typeof tab === 'string' && /^[a-f0-9]{16}$/.test(tab) ? tab : undefined }
  const step = req?.headers['x-itog-step']
  log.write = async (status, persist = true) => {
    const level = status >= 500 ? 'error' : status >= 400 || log.warning ? 'warn' : log.level || 'info'
    const minimum = log.minimum ?? await threshold().catch(() => 'info')
    if (minimum === 'trace') res.setHeader('X-Itog-Trace', '1')
    if (levels.indexOf(level) < levels.indexOf(minimum)) return
    const trace = minimum === 'trace' && log.tab
    const row = JSON.stringify({ id, at: Date.now(), level, action: log.action, status,
      ms: Math.round(performance.now() - start), detail: log.detail, tab: trace || undefined,
      step: trace && /^[1-9]\d{0,6}$/.test(step) ? Number(step) : undefined })
    console[level === 'trace' ? 'debug' : level](row)
    if (!persist) return
    try { await events(row) } catch { console.warn('event_store_unavailable', id) }
  }
  log.json = async (status, data) => {
    if (['Профиль', 'Проверка квоты', 'Статистика', 'Журнал'].includes(log.action)) log.level = 'debug'
    await log.write(status, log.action !== 'Журнал' || status >= 400)
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data))
  }
  return log
}
