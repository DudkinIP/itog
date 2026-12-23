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

async function load(mode) {
  guests.disabled = toggle.disabled = refresh.disabled = addQuota.disabled = true
  try {
    const response = await fetch('/api/admin?' + (mode ? 'mode=' + mode : 'stats'), {
      method: mode ? 'POST' : 'GET', headers: { 'X-Itog': '1' }, cache: 'no-store'
    })
    const data = await response.json()
    if (!response.ok) throw Error(data.error || 'Доступ закрыт.')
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
