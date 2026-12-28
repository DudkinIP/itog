const $ = selector => document.querySelector(selector)
let traceTab
let traceStep = 0
async function appFetch(path, options) {
  if (traceTab) options.headers = { ...options.headers, 'X-Itog-Tab': traceTab, 'X-Itog-Step': String(traceStep) }
  const response = await fetch(path, options)
  if (response.headers.get('X-Request-Id')) {
    if (response.headers.get('X-Itog-Trace') === '1') {
      traceTab ??= crypto.randomUUID().replaceAll('-', '').slice(0, 16)
    } else {
      traceTab = undefined
      traceStep = 0
    }
    $('#traceNotice').hidden = !traceTab
    $('#traceNotice').textContent = traceTab ? 'Включена диагностика нажатий кнопок. ID вкладки ' + traceTab : ''
  }
  return response
}
document.addEventListener?.('click', event => {
  if (!traceTab || !event.isTrusted) return
  const button = event.target.closest('button, #adminLink, #botLink')
  const control = button?.dataset.control || button?.id
  if (!control || !/^[a-zA-Z]{2,20}$/.test(control)) return
  traceStep++
  appFetch('/api/account?click', {
    method: 'POST', keepalive: true, headers: { 'X-Itog': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ control })
  }).catch(() => {})
}, true)
const input = $('#text')
const submit = $('#submit')
const example = 'Договорились выпустить первую версию в пятницу. Аня подготовит макет, Борис проверит форму.'
let maxInput = 20000
let maxFileSize = 10_000_000
const inputLimit = () => maxInput.toLocaleString('ru')
let report = ''
let current = null
let guestCache = null

function update() {
  report = ''
  current = null
  $('#notice').textContent = ''
  $('#error').textContent = ''
  $('#count').textContent = input.value.length.toLocaleString('ru') + ' / ' + inputLimit()
  $('#example').hidden = !!input.value.trim()
  $('#clear').hidden = !input.value
  submit.textContent = 'Подвести итоги →'
  $('#copy').textContent = 'Скопировать'
  show('#empty')
}
function show(selector) {
  for (const child of $('section').children) child.hidden = child !== $(selector)
  $('section').classList.toggle('ready', selector === 'article')
}
function replace(value) {
  input.value = value
  update()
  input.focus()
}
input.oninput = update
$('#example').onclick = () => replace(example)
$('#clear').onclick = () => { guestCache = null; replace('') }
$('#help').onclick = () => $('dialog').showModal()
$('#close').onclick = () => $('dialog').close()
update()

function render(data, scroll = true) {
  current = data
  const { summary, tasks } = data
  $('#copy').textContent = 'Скопировать'
  $('#meetingTitle').textContent = data.title || 'Итоги встречи'
  $('#progress').textContent = tasks.length ? tasks.filter(t => t.done).length + ' из ' + tasks.length : ''
  $('#summary').replaceChildren(...summary.map(point => {
    const item = document.createElement('li')
    item.textContent = point
    return item
  }))
  $('#none').hidden = tasks.length > 0
  $('#tasks').replaceChildren()
  const lines = tasks.map(({ action, owner, deadline, quote, done }, index) => {
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.checked = !!done
    check.setAttribute('aria-label', action)
    check.onchange = async () => {
      const next = structuredClone(data)
      next.tasks[index].done = check.checked
      try { await persist(next) } catch (error) {
        check.checked = !!done
        $('#notice').textContent = error.message
      }
    }
    const item = document.createElement('li')
    const body = document.createElement('div')
    const details = document.createElement('small')
    const captionAction = document.createElement('span')
    captionAction.textContent = action
    body.append(captionAction)
    details.textContent = [owner, deadline].filter(Boolean).join(' · ')
    body.append(details)
    if (quote) {
      const source = document.createElement('details')
      const caption = document.createElement('summary')
      caption.textContent = 'Цитата из встречи'
      const block = document.createElement('blockquote')
      block.textContent = quote
      source.append(caption, block)
      body.append(source)
    }
    item.append(check, body)
    $('#tasks').append(item)
    return (done ? '✓ ' : '• ') + [owner, action, deadline].filter(Boolean).join(' — ')
  })
  report = [data.title || '', 'Резюме встречи', ...summary.map(point => '• ' + point), '', 'Задачи', ...lines].join('\n')
  if (!lines.length) report += '\n' + $('#none').textContent
  show('article')
  if (scroll) $('section').scrollIntoView({ block: 'nearest' })
}

$('#copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(report)
    $('#copy').textContent = 'Скопировано'
  } catch {
    $('#copy').textContent = 'Выделите текст вручную'
  }
}

$('form').onsubmit = async event => {
  event.preventDefault()
  if (submit.disabled) return
  const text = input.value.trim()
  const error = $('#error')
  if (!text || input.value.length > maxInput) {
    error.textContent = text ? 'Сократите текст до ' + inputLimit() + ' символов.' : 'Введите текст встречи или вставьте пример.'
    input.focus()
    return
  }
  error.textContent = ''
  if ($('#history').hidden && guestCache?.text === text) {
    render(guestCache.data)
    $('#notice').textContent = 'Открыт предыдущий результат. Лимит не потрачен.'
    return
  }
  setBusy(true)
  submit.textContent = 'Обрабатываем…'
  show('#loading')
  let message = 'Не удалось получить ответ. Проверьте соединение и повторите запрос.'
  try {
    const response = await appFetch('/api/summary', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }), signal: AbortSignal.timeout(55000)
    })
    const data = await response.json()
    if (!response.ok) {
      const retry = Number(response.headers.get('Retry-After'))
      if (retry > 0 && retry <= 900) countdown(retry * 1000)
      message = data.error || message
      throw Error()
    }
    if (data.saved === undefined && $('#history').hidden) guestCache = { text, data }
    render(data)
    if (data.cached) $('#notice').textContent = 'Нашли встречу в истории. Лимит не потрачен.'
    else if (data.saved === false || (!data.saved && $('#history').hidden === false))
      $('#notice').textContent = 'Итоги готовы, но не сохранены. Скопируйте их и проверьте вход.'
    else $('#notice').textContent = data.saved ? 'Итоги сохранены в истории.' : ''
    submit.textContent = 'Подвести итоги →'
  } catch {
    show('#empty')
    error.textContent = message
    submit.textContent = 'Повторить'
  } finally {
    setBusy(false)
    refreshQuota()
  }
}

const memes = [
  ['«Давайте на пять минут»', 'Спустя 47 минут…'],
  ['«У меня один вопрос»', 'Открывает презентацию на 86 слайдов'],
  ['«Кто запишет итоги?»', 'Все резко стали котиками'],
  ['«Давайте без созвона»', 'Назначили встречу, чтобы обсудить'],
  ['«Всем всё понятно?»', 'Я, который весь созвон был на мьюте'],
  ['«Ну, тогда расходимся»', 'А можно ещё маленькое уточнение?']
]
let memeIndex = 0
$('#next').onclick = () => {
  memeIndex = (memeIndex + 1) % memes.length
  const [setup, punchline] = memes[memeIndex]
  $('#joke').textContent = setup
  $('#punch').textContent = punchline
}

function setBusy(busy) {
  $('#example').disabled = busy
  input.readOnly = busy
  for (const button of [submit, $('#upload'), $('#clear'), $('#history'), $('#login'), $('#logout')]) button.disabled = busy
}

let countdownTimer
let blockedUntil = 0
function countdown(delay) {
  blockedUntil = Math.max(blockedUntil, Date.now() + delay)
  clearTimeout(countdownTimer)
  function tick() {
    const seconds = Math.ceil((blockedUntil - Date.now()) / 1000)
    const hint = $('#cooldown')
    hint.hidden = seconds <= 0
    if (hint.hidden) return
    hint.textContent = 'Новый запрос через ' + (seconds >= 60
      ? Math.floor(seconds / 60) + ' мин ' + seconds % 60 : seconds) + ' сек.'
    countdownTimer = setTimeout(tick, 1000)
  }
  tick()
}

let quotaTimer
let quotaRequest = 0
async function refreshQuota() {
  const request = ++quotaRequest
  clearTimeout(quotaTimer)
  const output = $('#quota')
  try {
    const response = await appFetch('/api/summary', { cache: 'no-store', signal: AbortSignal.timeout(6000) })
    if (!response.ok) throw Error()
    const { remaining, limit, nextAt, cooldownMs, maxInput: cap, maxFileSize: fileCap, personalRemaining, personalLimit,
      personalNextAt, budgetFull, enabled, extendedUntil, canExtend, loginRequired } = await response.json()
    if (request !== quotaRequest) return
    if (cooldownMs && remaining) countdown(cooldownMs)
    if (cap != null) maxInput = cap
    if (fileCap != null) maxFileSize = fileCap
    $('#moreChars').hidden = !canExtend
    $('#extendedInput').hidden = !extendedUntil
    if (extendedUntil) {
      $('#extendedInput').textContent = 'Разрешено до ' + inputLimit() + ' символов на одну следующую генерацию до ' +
        new Date(extendedUntil).toLocaleString('ru-RU') + '. Даже короткий текст использует разрешение.'
      if ($('#botLink').dataset.kind === 'chars') $('#botLink').hidden = true
    }
    $('#count').textContent = input.value.length.toLocaleString('ru') + ' / ' + inputLimit()
    const unavailable = enabled === false || budgetFull || loginRequired
    output.classList.toggle('exhausted', unavailable || remaining === 0 || personalRemaining === 0)
    output.textContent = loginRequired ? 'Гостевой доступ приостановлен. Войдите в аккаунт.' :
      enabled === false ? 'Генерация отключена владельцем' : budgetFull ? 'Бюджет исчерпан' :
      'Ваша квота: ' + personalRemaining + ' из ' + personalLimit + ' · Общая: ' + remaining + ' из ' + limit
    if (nextAt) {
      const note = document.createElement('small')
      const date = new Date(nextAt)
      note.textContent = '+1 к общей квоте — ' + date.toLocaleString('ru-RU', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit'
      })
      output.append(note)
      if (personalNextAt) {
        const personal = document.createElement('small')
        personal.textContent = '+1 к вашей квоте — ' + new Date(personalNextAt).toLocaleString('ru-RU')
        output.append(personal)
      }
    }
    if (nextAt || extendedUntil) {
      const next = Math.min(nextAt || Infinity, extendedUntil || Infinity)
      quotaTimer = setTimeout(refreshQuota, Math.max(10000, next - Date.now() + 500))
    }
  } catch {
    if (request === quotaRequest) output.textContent = 'Остаток расшифровок временно недоступен'
  }
}
window.addEventListener('focus', refreshQuota)
refreshQuota()
