import { account, isAdmin, body, registeredIdentity } from '../accounts.js'
import { dashboard, grantQuota } from '../quota.js'
import { rateLimited } from '../protection.js'

const page = `<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Админка · Итог</title><link rel="stylesheet" href="/style.css">
<script defer src="/admin.js"></script></head>
<body><main id="panel">
<a href="/">← К встречам</a>
<h1>Бюджет и квоты</h1>
<p>Расходы на OpenAI по запросам «Итога». Месяц начинается в 00:00 UTC первого числа.</p>
<div id="metrics"></div>
<p id="state" role="status">Загружаем статистику…</p>
<button id="toggle" disabled>Управление генерацией</button>
<button id="refresh">Обновить</button>
<h2>Гостевой доступ</h2>
<p id="guestState" role="status"></p>
<button id="guests" disabled>Управление гостевым доступом</button>
<form id="grant" method="post">
<h2>Добавить запросы на 24 часа</h2>
<p>Каждый запрос расходует и личную, и общую квоту. Денежный бюджет не изменится.</p>
<label>Какой лимит увеличить
<select name="scope">
<option value="global">Общий для сайта</option>
<option value="user">Личный для аккаунта</option>
<option value="both">Личный и общий одновременно</option>
</select></label>
<label hidden id="recipient">Почта аккаунта<input name="email" type="email" maxlength="254" disabled></label>
<label>Количество запросов<input name="amount" type="number" min="1" max="100" step="1" required value="5"></label>
<button id="addQuota" disabled>Добавить запросы</button>
<output id="grantResult" role="status"></output>
</form>
<p>Резерв учитывает запросы в работе и ответы без данных о токенах. Сохранённые итоги доступны даже при остановленной генерации.</p>
</main></body></html>`

export default async function admin(req, res) {
  res.setHeader('Cache-Control', 'private, no-store')
  const json = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
  try {
    if (await rateLimited(req, res, 'admin')) return
    const user = await account(req)
    if (!isAdmin(user)) return json(403, { error: 'Доступ только для администратора. Войдите на главной странице.' })
    const params = new URL(req.url, 'https://localhost').searchParams
    if (req.method === 'GET') {
      if (params.has('stats')) return json(200, await dashboard())
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page)
    }
    if (req.method !== 'POST') return json(405, {})
    if (req.headers['x-itog'] !== '1' || req.headers['sec-fetch-site'] !== 'same-origin') return json(403, {})
    const mode = params.get('mode')
    if (mode === 'guests-off' || mode === 'guests-on')
      return json(200, await dashboard(undefined, mode === 'guests-on'))
    if (mode === 'grant') {
      let data
      try { data = await body(req) } catch { return json(400, { error: 'Некорректный запрос.' }) }
      const { id, scope, amount, email } = data || {}
      if (!['global', 'user', 'both'].includes(scope) || !Number.isInteger(amount) || amount < 1 || amount > 100 ||
          typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id))
        return json(400, { error: 'Укажите от 1 до 100 запросов.' })
      let who = null
      if (scope !== 'global') {
        if (typeof email !== 'string' || !email.trim() || email.length > 254)
          return json(400, { error: 'Укажите почту аккаунта.' })
        who = await registeredIdentity(email)
        if (!who) return json(404, { error: 'Аккаунт с такой почтой не найден.' })
      }
      const result = await grantQuota({ id, who, shared: scope !== 'user', amount })
      return json(result.error ? 409 : 200, result)
    }
    if (!['enable', 'disable'].includes(mode)) return json(400, {})
    return json(200, await dashboard(mode === 'enable'))
  } catch {
    return json(503, { error: 'Статистика недоступна. Проверьте хранилище и настройки лимитов.' })
  }
}
