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
