const notice = $('#notice')
const archive = $('#archive')
async function api(query = '', method = 'GET', data) {
  const response = await appFetch('/api/account' + query, {
    method, body: JSON.stringify(data), headers: { 'X-Itog': '1', 'Content-Type': 'application/json' }, cache: 'no-store'
  })
  const result = await response.json()
  if (!response.ok) throw Error(result.error || 'Аккаунт недоступен.')
  return result
}

let siteKey, widget
function displayUser({ name, admin, quotaTelegram, turnstileSiteKey }) {
  siteKey = turnstileSiteKey
  const request = $('#requestQuota')
  request.hidden = !name || !quotaTelegram
  const quota = $('#openTelegram')
  const chars = $('#moreChars')
  const link = $('#botLink')
  link.hidden = true
  async function prepare(forChars) {
    quota.disabled = chars.disabled = true
    link.hidden = true
    try {
      const { ticket } = await api(forChars ? '?quota&chars' : '?quota', 'POST')
      link.href = 'https://t.me/' + quotaTelegram + '?start=' + ticket
      link.dataset.kind = forChars ? 'chars' : 'quota'
      link.textContent = forChars ? 'Открыть бота · 50 000 символов ↗' : 'Открыть бота · +5 расшифровок ↗'
      link.hidden = false
      link.focus()
    } catch (error) {
      notice.textContent = error.message
    } finally { quota.disabled = chars.disabled = false }
  }
  quota.onclick = request.hidden ? null : () => prepare(false)
  chars.onclick = request.hidden ? null : () => prepare(true)
  $('#adminLink').hidden = !admin
  $('#login').hidden = !!name
  $('#history').hidden = $('#logout').hidden = !name
  $('#owner').textContent = name ? name + ' · Последние 20 итогов' : ''
}

const auth = $('#auth')
const credentials = $('#credentials')
const fields = credentials.elements
let mode
function challenge() {
  const container = $('#challengeBox')
  if (widget !== undefined) window.turnstile.remove(widget)
  widget = undefined
  container.hidden = mode !== 'code' || !siteKey
  if (container.hidden) return
  const render = () => {
    if (mode !== 'code' || !auth.open || widget !== undefined) return
    widget = window.turnstile.render(container, { sitekey: siteKey, action: 'email_code', size: 'flexible' })
  }
  if (window.turnstile?.render) return render()
  const script = document.createElement('script')
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
  script.onload = render
  script.onerror = () => { $('#authMsg').textContent = 'Не удалось загрузить проверку Cloudflare. Откройте форму ещё раз.' }
  document.head.append(script)
}
function switchMode(next, reset = false) {
  mode = next
  $('#authMsg').textContent = ''
  $('#authTitle').textContent = next === 'login' ? 'Вход' : next === 'confirm' ? 'Проверьте почту' :
    reset ? 'Восстановление пароля' : 'Регистрация'
  $('#authGo').textContent = next === 'login' ? 'Войти' : next === 'confirm' ? 'Сохранить пароль и войти' : 'Получить код'
  fields.email.readOnly = next === 'confirm'
  fields.password.value = fields.code.value = ''
  fields.password.autocomplete = next === 'login' ? 'current-password' : 'new-password'
  $('#passLabel').textContent = next === 'login' ? 'Пароль' : 'Новый пароль · от 12 символов'
  $('#passField').hidden = fields.password.disabled = next === 'code'
  $('#codeField').hidden = $('#resend').hidden = fields.code.disabled = next !== 'confirm'
  fields.code.required = next === 'confirm'
  $('#register').hidden = $('#forgot').hidden = next !== 'login'
  $('#backLogin').hidden = next === 'login'
  challenge()
}
$('#login').onclick = () => { switchMode('login'); auth.showModal() }
$('#cancelAuth').onclick = () => auth.close()
auth.onclose = () => credentials.reset()
$('#register').onclick = () => switchMode('code')
$('#forgot').onclick = () => switchMode('code', true)
$('#backLogin').onclick = () => switchMode('login')
$('#resend').onclick = () => switchMode('code')
credentials.onsubmit = async event => {
  event.preventDefault()
  const data = Object.fromEntries(new FormData(credentials))
  if (mode === 'code' && siteKey && !data['cf-turnstile-response']) {
    $('#authMsg').textContent = 'Дождитесь проверки Cloudflare.'
    return
  }
  const buttons = auth.querySelectorAll('button')
  buttons.forEach(button => button.disabled = true)
  fields.email.readOnly = true
  $('#authMsg').textContent = 'Секунду…'
  try {
    const result = await api('?' + mode, 'POST', data)
    if (mode === 'code') {
      switchMode('confirm')
      fields.code.focus()
    } else {
      displayUser(result)
      refreshQuota()
      auth.close()
      notice.textContent = 'Вы вошли. Новые итоги будут сохраняться в истории.'
    }
  } catch (error) {
    $('#authMsg').textContent = error.message
    if (widget !== undefined) window.turnstile.reset(widget)
  } finally {
    fields.email.readOnly = mode === 'confirm'
    buttons.forEach(button => button.disabled = false)
  }
}
$('#logout').onclick = async () => {
  if (input.value && !await ask('При выходе текущий текст исчезнет. Выйти?')) return
  try {
    await api('?logout', 'POST')
    replace('')
    location.replace('/')
  } catch (error) { notice.textContent = error.message }
}

function entry(data) {
  const { date, summary, tasks } = data
  const details = document.createElement('details')
  const title = document.createElement('summary')
  title.textContent = new Date(date).toLocaleString('ru') + ' · ' + data.title
  const text = document.createElement('p')
  const actions = tasks.map(t => (t.done ? '✓ ' : '') + [t.owner, t.action, t.deadline].filter(Boolean).join(' — '))
  text.textContent = [data.title, 'Резюме встречи', ...summary.map(s => '• ' + s), '', 'Задачи',
    ...(actions.length ? actions.map(s => '• ' + s) : ['На встрече задачи не обсуждали.'])].join('\n')
  const copy = document.createElement('button')
  copy.dataset.control = 'historyCopy'
  copy.textContent = 'Скопировать'
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text.textContent)
      copy.textContent = 'Скопировано'
    } catch { copy.textContent = 'Выделите текст вручную' }
  }
  const open = document.createElement('button')
  open.dataset.control = 'historyOpen'
  open.textContent = 'Открыть отчёт →'
  open.onclick = () => {
    archive.close()
    render(data)
    notice.textContent = 'Открыто из истории. Текст в поле ввода оставлен без изменений.'
  }
  const remove = document.createElement('button')
  remove.dataset.control = 'historyDelete'
  remove.textContent = 'Удалить'
  remove.className = 'remove'
  remove.onclick = async () => {
    if (!await ask('Удалить встречу «' + data.title + '» из истории?', 'Удалить')) return
    remove.disabled = true
    try {
      await api('?history&revision=' + encodeURIComponent(data.revision), 'DELETE')
      reports = reports.filter(item => item.revision !== data.revision)
      if (current?.revision === data.revision) update()
      filterHistory()
      $('#archiveStatus').textContent = 'Встреча удалена.'
    } catch (error) {
      $('#archiveStatus').textContent = error.message
      remove.disabled = false
    }
  }
  details.append(title, text, open, copy, remove)
  return details
}

let reports = []
function matchesMeeting(data, term) {
  const values = [data.title, ...data.summary, ...data.tasks.flatMap(t => [t.action, t.owner, t.deadline, t.quote])]
  return values.some(value => value?.toLowerCase().includes(term))
}
function filterHistory() {
  const term = $('#search').value.trim().toLowerCase()
  const matches = reports.filter(data => matchesMeeting(data, term))
  $('#entries').replaceChildren(...matches.map(entry))
  $('#erase').hidden = !reports.length
  $('#archiveStatus').textContent = !reports.length ? 'Пока нет сохранённых встреч.' :
    matches.length ? 'Найдено встреч — ' + matches.length : 'Совпадений нет. Измените запрос.'
}
$('#search').oninput = filterHistory
$('#history').onclick = async () => {
  $('#search').value = ''
  $('#search').disabled = true
  $('#archiveStatus').textContent = ''
  $('#entries').textContent = 'Загружаем…'
  $('#erase').hidden = true
  archive.showModal()
  try {
    const rows = await api('?history')
    if (!archive.open) return
    reports = rows
    $('#search').disabled = false
    filterHistory()
  } catch (error) { $('#entries').textContent = error.message }
}
$('#dismiss').onclick = () => archive.close()
archive.onclose = () => {
  reports = []
  $('#entries').replaceChildren()
}
$('#erase').onclick = async () => {
  if (!await ask('Удалить все встречи, включая скрытые фильтром? Восстановить их будет нельзя.', 'Удалить всё')) return
  try {
    await api('?history', 'DELETE')
    reports = []
    filterHistory()
    $('#archiveStatus').textContent = 'История очищена.'
    $('#erase').hidden = true
    if (current?.saved) update()
    notice.textContent = ''
  } catch (error) { $('#entries').textContent = error.message }
}
api().then(displayUser).catch(error => { notice.textContent = error.message })
