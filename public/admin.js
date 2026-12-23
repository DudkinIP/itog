const toggle = document.querySelector('#toggle')
const refresh = document.querySelector('#refresh')
const state = document.querySelector('#state')
const metrics = document.querySelector('#metrics')
const usd = value => '$' + value.toFixed(5)
let enabled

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
  toggle.disabled = refresh.disabled = true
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
    state.textContent = enabled ? 'Генерация включена' : 'Новые обращения к модели отключены'
    toggle.textContent = enabled ? 'Отключить генерацию' : 'Включить генерацию'
    toggle.disabled = false
  } catch (error) {
    metrics.replaceChildren()
    state.textContent = error.message
  } finally { refresh.disabled = false }
}
toggle.onclick = () => load(enabled ? 'disable' : 'enable')
refresh.onclick = () => load()
load()
