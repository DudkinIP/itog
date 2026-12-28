const toggle = document.querySelector('#toggle')
const refresh = document.querySelector('#refresh')
const state = document.querySelector('#state')
const metrics = document.querySelector('#metrics')
const grant = document.querySelector('#grant')
const addQuota = document.querySelector('#addQuota')
const result = document.querySelector('#grantResult')
const { scope, email, amount } = grant.elements
const usd = value => '$' + value.toFixed(5)
let enabled
const guests = document.querySelector('#guests')
const guestState = document.querySelector('#guestState')
let allowGuests

function card(label, value, note) {
  const box = document.createElement('div')
  const figure = document.createElement('b')
  const caption = document.createElement('small')
  figure.textContent = value
  caption.textContent = note
  box.append(label, figure, caption)
  return box
}

function spending(label, stats) {
  const box = card(label, usd(stats.cost), 'Резерв ' + usd(stats.reserved) + ' · Лимит ' + usd(stats.budget))
  const bar = document.createElement('progress')
  bar.max = stats.budget || 1
  bar.value = stats.budget - stats.available
  bar.setAttribute('aria-label', 'Расход с резервом · ' + label)
  box.append(bar, 'Доступно ' + usd(stats.available))
  return box
}

const analytics = document.querySelector('#analytics')
const period = document.querySelector('#period')
const measure = document.querySelector('#measure')
const columns = ['date', 'requests', 'success', 'failed', 'guests', 'accounts', 'tokens', 'cost', 'reserved']
const count = n => n.toLocaleString('ru-RU')
let series = []
const selectedDays = () => series.slice(-Number(period.value))

function renderAnalytics() {
  const rows = selectedDays()
  analytics.hidden = !rows.length
  if (!rows.length) return
  const sum = key => rows.reduce((n, row) => n + row[key], 0)
  const day = row => row.date.slice(5).split('-').reverse().join('.')
  const range = day(rows[0]) + (rows.length === 1 ? '' : ' — ' + day(rows.at(-1)))
  document.querySelector('#range').textContent = range + ' · UTC'
  const total = sum('requests')
  const done = sum('success')
  const failed = sum('failed')
  document.querySelector('#kpi').replaceChildren(
    card('Запросы', count(total), 'Без результата ' + (total - done - failed)),
    card('Готовые итоги', count(done), 'Ошибки ' + failed),
    card('Расходы', usd(sum('cost')), 'Резерв ' + usd(sum('reserved'))),
    card('Токены', count(sum('tokens')), 'По данным модели')
  )
  const metric = measure.value
  const max = Math.max(...rows.map(r => r[metric]))
  const label = document.querySelector('#barLabel')
  const bars = document.querySelector('#bars')
  const value = n => metric === 'cost' ? usd(n) : count(n)
  const peak = rows.find(row => row[metric] === max)
  label.textContent = max ? 'Максимум ' + value(max) + ' за ' + day(peak) : 'За период — ' + value(0)
  bars.replaceChildren(...rows.map((row, i) => {
    const column = document.createElement('button')
    const bar = document.createElement('span')
    const axis = document.createElement('small')
    const description = day(row) + ' · ' + measure.selectedOptions[0].textContent + ' — ' + value(row[metric])
    column.title = description
    column.setAttribute('aria-label', description)
    column.onfocus = column.onmouseenter = column.onclick = () => { label.textContent = description }
    bar.style.height = (max ? row[metric] / max * 100 : 0) + '%'
    if (!row[metric]) bar.hidden = true
    if (row[metric] && row[metric] === max) bar.className = 'peak'
    if (i % Math.ceil(rows.length / 8) === 0) axis.textContent = row.date.slice(-2)
    column.append(bar, axis)
    return column
  }))
  const account = sum('accounts')
  const guest = sum('guests')
  const ring = document.querySelector('#ring')
  const percent = n => total ? n / total * 100 : 0
  ring.style.background = 'conic-gradient(#7650ce ' + percent(account) + '%, #ffad65 0 ' +
    percent(account + guest) + '%, #e8e4ed 0)'
  const center = document.createElement('b')
  center.textContent = total ? Math.round(percent(account)) + '%' : '—'
  ring.replaceChildren(center)
  const parts = [['Аккаунты', account], ['Гости', guest]]
  if (account + guest < total) parts.push(['Нет данных', total - account - guest])
  document.querySelector('#segments').replaceChildren(...parts.map(([name, n]) => {
    const line = document.createElement('div')
    line.textContent = name + ' · ' + count(n) + ' (' + Math.round(percent(n)) + '%)'
    return line
  }))
  document.querySelector('#byDay').replaceChildren(...rows.slice().reverse().map(row => {
    const line = document.createElement('tr')
    for (const key of columns) {
      const cell = document.createElement('td')
      cell.textContent = ['cost', 'reserved'].includes(key) ? row[key].toFixed(6) : row[key]
      line.append(cell)
    }
    return line
  }))
}

period.onchange = measure.onchange = renderAnalytics
document.querySelector('#csv').onclick = () => {
  const rows = selectedDays()
  if (!rows.length) return
  const data = [columns.join(','), ...rows.map(row => columns.map(key => row[key]).join(','))]
  const url = URL.createObjectURL(new Blob([data.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'itog-' + rows[0].date + '-' + rows.at(-1).date + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function load(mode) {
  guests.disabled = toggle.disabled = refresh.disabled = addQuota.disabled = true
  try {
    const response = await fetch('/api/admin?' + (mode ? 'mode=' + mode : 'stats'), {
      method: mode ? 'POST' : 'GET', headers: { 'X-Itog': '1' }, cache: 'no-store'
    })
    const data = await response.json()
    if (!response.ok) throw Error(data.error || 'Доступ закрыт.')
    series = data.series || []
    renderAnalytics()
    metrics.replaceChildren(
      spending('За 24 часа', data.daily), spending('За месяц', data.monthly),
      card('Запросы', data.daily.requests + ' из ' + data.limit, 'За последние 24 часа'),
      card('Встречи', data.meetings, 'Успешные обработки за месяц'),
      card('Пользователи', data.users, 'Аккаунты с запросами за месяц'),
      card('Токены', data.tokens.toLocaleString('ru'), 'По ответам модели за месяц'),
      card('Заявки из Telegram', data.pending, 'Ждут решения в боте'),
      card('Активные прибавки', data.bonuses, 'Аккаунты с повышенным лимитом'),
      card('Осталось запросов', Math.max(0, data.limit - data.daily.requests), 'Общая квота за 24 часа без учёта бюджета')
    )
    enabled = data.enabled
    allowGuests = data.guests
    guestState.textContent = allowGuests ? 'Гости могут обрабатывать встречи.' : 'Обработка встреч доступна только после входа.'
    guests.textContent = allowGuests ? 'Отключить гостевой доступ' : 'Разрешить гостевой доступ'
    guests.disabled = false
    state.textContent = enabled ? 'Генерация включена' : 'Новые обращения к модели отключены'
    toggle.textContent = enabled ? 'Отключить генерацию' : 'Включить генерацию'
    toggle.disabled = addQuota.disabled = false
  } catch (error) {
    series = []
    analytics.hidden = true
    metrics.replaceChildren()
    guestState.textContent = ''
    state.textContent = error.message
  } finally { refresh.disabled = false }
}
toggle.onclick = () => load(enabled ? 'disable' : 'enable')
guests.onclick = () => load(allowGuests ? 'guests-off' : 'guests-on')
refresh.onclick = () => load()
scope.onchange = () => {
  email.required = scope.value !== 'global'
  document.querySelector('#recipient').hidden = email.disabled = !email.required
}
scope.onchange()
let pending
grant.onsubmit = async event => {
  event.preventDefault()
  if (addQuota.disabled) return
  const data = { scope: scope.value, amount: amount.valueAsNumber, email: email.disabled ? '' : email.value.trim() }
  const key = JSON.stringify(data)
  if (pending?.key !== key) pending = { key, id: crypto.randomUUID() }
  guests.disabled = toggle.disabled = refresh.disabled = addQuota.disabled = true
  result.textContent = 'Сохраняем…'
  try {
    const response = await fetch('/api/admin?mode=grant', {
      method: 'POST', headers: { 'X-Itog': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, id: pending.id })
    })
    const info = await response.json()
    if (!response.ok) throw Error(info.error || 'Не удалось изменить квоту.')
    pending = null
    const personal = data.email ? ' Личный остаток для ' + data.email + ' — ' + info.personalRemaining + '.' : ''
    result.textContent = 'Добавлено ' + data.amount + ' до ' + new Date(info.until).toLocaleString('ru-RU') +
      '.' + personal + ' Общий остаток — ' + info.remaining + '.'
    await load()
  } catch (error) {
    result.textContent = error.message
    guests.disabled = toggle.disabled = refresh.disabled = addQuota.disabled = false
  }
}
load()

const journal = document.querySelector('#events')
const level = document.querySelector('#level')
const search = document.querySelector('#logSearch')
const minimum = document.querySelector('#threshold')
const saveLevel = document.querySelector('#saveLevel')
const configStatus = document.querySelector('#configStatus')
const logStatus = document.querySelector('#logStatus')
const refreshLog = document.querySelector('#refreshLog')
const liveLog = document.querySelector('#liveLog')
let entries = []

function showEvents() {
  const query = search.value.trim().toLowerCase()
  const rows = entries.filter(e => (!level.value || level.value === e.level) &&
    [e.action, e.id, e.detail, e.tab, e.status].join(' ').toLowerCase().includes(query))
  logStatus.textContent = entries.length ? 'Показано ' + rows.length + ' из ' + entries.length : 'Пока нет событий.'
  journal.replaceChildren(...rows.map(e => {
    const row = document.createElement('li')
    const badge = document.createElement('b')
    badge.className = e.level
    badge.textContent = e.level.toUpperCase()
    const info = document.createElement('div')
    const meta = document.createElement('small')
    meta.textContent = new Date(e.at).toLocaleString('ru-RU') + ' · HTTP ' + e.status + ' · ' + e.ms + ' мс'
    const id = document.createElement('code')
    id.textContent = e.id
    info.append(e.action, e.detail ? ' · ' + e.detail : '', meta, id)
    if (e.tab) {
      const filter = document.createElement('button')
      filter.textContent = 'Вкладка ' + e.tab + (e.step ? ' · шаг ' + e.step : '')
      filter.onclick = () => { search.value = e.tab; level.value = ''; showEvents() }
      info.append(filter)
    }
    row.append(badge, info)
    return row
  }))
}

async function updateJournal(save = false) {
  minimum.disabled = saveLevel.disabled = refreshLog.disabled = true
  try {
    const response = await fetch('/api/admin?' + (save ? 'mode=logging&level=' + minimum.value : 'logs'), {
      method: save ? 'POST' : 'GET', headers: { 'X-Itog': '1' }, cache: 'no-store'
    })
    const data = await response.json()
    if (!response.ok) throw Error(data.error || 'Журнал недоступен.')
    if (save || !minimum.dataset.active || minimum.value === minimum.dataset.active) minimum.value = data.level
    minimum.dataset.active = data.level
    configStatus.textContent = 'Текущий уровень — ' + data.level.toUpperCase()
    if (save) return await updateJournal()
    entries = data.events
    showEvents()
    minimum.disabled = saveLevel.disabled = false
  } catch (error) {
    entries = []
    journal.replaceChildren()
    logStatus.textContent = error.message
    liveLog.checked = false
  } finally { refreshLog.disabled = false }
}
level.onchange = search.oninput = showEvents
refreshLog.onclick = () => updateJournal()
saveLevel.onclick = () => updateJournal(true)
setInterval(() => {
  if (liveLog.checked && !document.hidden && !refreshLog.disabled && document.activeElement !== minimum)
    updateJournal()
}, 5000)
updateJournal()
