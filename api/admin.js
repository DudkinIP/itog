import { account, isAdmin } from '../accounts.js'
import { dashboard } from '../quota.js'

const page = `<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Бюджет · Итог</title><link rel="stylesheet" href="/style.css">
<script defer src="/admin.js"></script></head>
<body><main id="panel">
<a href="/">← К встречам</a>
<h1>Бюджет <span>Итога</span></h1>
<p>Только запросы этого приложения. Месяц начинается в 00:00 UTC первого числа.</p>
<div id="metrics"></div>
<p id="state" role="status">Загружаем статистику…</p>
<button id="toggle" disabled>Управление генерацией</button>
<button id="refresh">Обновить</button>
<p>Резерв учитывает запросы в работе и ответы без данных о токенах. Сохранённые итоги доступны даже при остановленной генерации.</p>
</main></body></html>`

export default async function admin(req, res) {
  res.setHeader('Cache-Control', 'private, no-store')
  const json = (status, data) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
  try {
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
    if (!['enable', 'disable'].includes(mode)) return json(400, {})
    return json(200, await dashboard(mode === 'enable'))
  } catch {
    return json(503, { error: 'Статистика недоступна. Проверьте хранилище и настройки лимитов.' })
  }
}
