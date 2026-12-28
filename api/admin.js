import { account, isAdmin, body, registeredIdentity } from '../accounts.js'
import { dashboard, grantQuota } from '../quota.js'
import { rateLimited } from '../protection.js'
import { requestLog, recentEvents, threshold, configureLevel, levels } from '../events.js'

const page = `<!doctype html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Админка · Итог</title><link rel="stylesheet" href="/style.css">
<script defer src="/admin.js"></script></head>
<body><main id="panel">
<div class="panelHead"><a href="/">← К встречам</a><a href="#controls">Управление</a><a href="#logConfig">Журнал событий</a></div>
<div class="panelHead"><h1>Аналитика <span>Итога</span></h1>
<button id="refresh">Обновить</button></div>
<div id="analytics" hidden>
<div class="panelHead">
<label>Период <select id="period"><option value="31">С начала месяца</option><option value="7">До 7 дней</option><option value="1">Сегодня</option></select></label>
<small id="range"></small><button id="csv">Скачать CSV ↓</button></div>
<div id="kpi"></div>
<div class="charts">
<div class="graph"><div class="panelHead"><h2>По дням</h2>
<select id="measure" aria-label="Показатель графика"><option value="requests">Запросы</option><option value="success">Готовые итоги</option><option value="cost">Расходы, USD</option><option value="tokens">Токены</option></select></div>
<div id="bars"></div><small id="barLabel" role="status"></small></div>
<div class="graph"><h2>Кто отправлял запросы</h2><div id="ring"></div><div id="segments"></div></div>
</div>
<details id="breakdown"><summary>Данные по дням</summary>
<div><table><thead><tr><th>Дата UTC</th><th>Запросы</th><th>Готово</th><th>Ошибки</th><th>Гости</th><th>Аккаунты</th><th>Токены</th><th>Расход $</th><th>Резерв $</th></tr></thead><tbody id="byDay"></tbody></table></div></details>
<small>Только обращения к модели с резервом. Повторы из истории и отказы до резерва исключены. Период ограничен текущим месяцем UTC.</small>
</div>
<h2 id="controls">Бюджет и квоты</h2>
<p>Расходы OpenAI по расчётам приложения. Показатели ниже используют собственные периоды.</p>
<div id="metrics"></div>
<p id="state" role="status">Загружаем статистику…</p>
<button id="toggle" disabled>Управление генерацией</button>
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
<h2>Журнал событий</h2>
<p>Последние 200 событий за семь дней. Время указано по вашему часовому поясу.</p>
<div id="logConfig">
<label for="threshold">Записывать начиная с уровня</label>
<select id="threshold" disabled>
<option value="trace">TRACE · кнопки и запросы</option><option value="debug">DEBUG · диагностика API</option>
<option value="info" selected>INFO · основные события</option><option value="warn">WARN · предупреждения</option>
<option value="error">ERROR · только ошибки</option>
</select>
<button id="saveLevel" disabled>Сохранить</button>
<small id="configStatus" role="status"></small>
</div>
<p>Для TRACE обновите вкладку пользователя. Нажмите на ID вкладки в журнале, чтобы увидеть её события.</p>
<div id="logTools">
<select id="level" aria-label="Уровень события">
<option value="">Все уровни</option><option value="error">Ошибки</option>
<option value="warn">Предупреждения</option><option value="info">Информация</option>
<option value="debug">DEBUG</option><option value="trace">TRACE</option>
</select>
<input type="search" id="logSearch" aria-label="Поиск по журналу" placeholder="Событие, HTTP или ID запроса">
<button id="refreshLog">Обновить журнал</button>
<label><input id="liveLog" type="checkbox"> Каждые 5 секунд</label>
</div>
<p id="logStatus" role="status"></p>
<ol id="events"></ol>
</main></body></html>`

export default async function admin(req, res) {
  res.setHeader('Cache-Control', 'private, no-store')
  const log = requestLog(res, 'Доступ к админке')
  const json = log.json
  try {
    if (await rateLimited(req, res, 'admin', log)) return
    const user = await account(req)
    if (!isAdmin(user)) return json(403, { error: 'Доступ только для администратора. Войдите на главной странице.' })
    const params = new URL(req.url, 'https://localhost').searchParams
    if (req.method === 'GET') {
      if (params.has('logs')) {
        log.action = 'Журнал'
        const [events, level] = await Promise.all([recentEvents(), threshold()])
        log.minimum = level
        return json(200, { events, level })
      }
      if (params.has('stats')) {
        log.action = 'Статистика'
        return json(200, await dashboard())
      }
      await log.write(200)
      return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page)
    }
    if (req.method !== 'POST') return json(405, {})
    if (req.headers['x-itog'] !== '1' || req.headers['sec-fetch-site'] !== 'same-origin') return json(403, {})
    const mode = params.get('mode')
    if (mode === 'logging') {
      log.action = 'Настройка журнала'
      const level = params.get('level')
      if (!levels.includes(level)) return json(400, { error: 'Неизвестный уровень.' })
      await configureLevel(level)
      log.minimum = level
      log.detail = level.toUpperCase()
      return json(200, { level })
    }
    if (mode === 'guests-off' || mode === 'guests-on') {
      log.action = mode === 'guests-on' ? 'Включение гостевого доступа' : 'Отключение гостевого доступа'
      return json(200, await dashboard(undefined, mode === 'guests-on'))
    }
    if (mode === 'grant') {
      log.action = 'Выдача квоты'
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
      log.detail = ({ global: 'Общая', user: 'Личная', both: 'Личная и общая' })[scope] + ' · +' + amount
      return json(result.error ? 409 : 200, result)
    }
    if (!['enable', 'disable'].includes(mode)) return json(400, {})
    log.action = mode === 'enable' ? 'Включение генерации' : 'Отключение генерации'
    return json(200, await dashboard(mode === 'enable'))
  } catch {
    return json(503, { error: 'Статистика недоступна. Проверьте хранилище и настройки лимитов.' })
  }
}
