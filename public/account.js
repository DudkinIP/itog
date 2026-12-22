const notice = $('#notice')
const archive = $('#archive')
async function api(query = '', method = 'GET', data) {
  const response = await fetch('/api/account' + query, {
    method, body: JSON.stringify(data), headers: { 'X-Itog': '1', 'Content-Type': 'application/json' }, cache: 'no-store'
  })
  const result = await response.json()
  if (!response.ok) throw Error(result.error || 'Аккаунт недоступен.')
  return result
}

function displayUser({ name }) {
  $('#login').hidden = !!name
  $('#history').hidden = $('#logout').hidden = !name
  $('#owner').textContent = name ? name + ' · Последние 20 итогов' : ''
}

const auth = $('#auth')
const credentials = $('#credentials')
const fields = credentials.elements
let mode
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
      auth.close()
      notice.textContent = 'Вы вошли. Новые итоги будут сохраняться в истории.'
    }
  } catch (error) {
    $('#authMsg').textContent = error.message
  } finally {
    fields.email.readOnly = mode === 'confirm'
    buttons.forEach(button => button.disabled = false)
  }
}
$('#logout').onclick = async () => {
  if (input.value && !confirm('При выходе текущий текст исчезнет. Выйти?')) return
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
  copy.textContent = 'Скопировать'
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(text.textContent)
      copy.textContent = 'Скопировано'
    } catch { copy.textContent = 'Выделите текст вручную' }
  }
  const open = document.createElement('button')
  open.textContent = 'Открыть отчёт →'
  open.onclick = () => {
    archive.close()
    render(data)
    notice.textContent = 'Открыто из истории. Текст в поле ввода оставлен без изменений.'
  }
  details.append(title, text, open, copy)
  return details
}

$('#history').onclick = async () => {
  $('#entries').textContent = 'Загружаем…'
  $('#erase').hidden = true
  archive.showModal()
  try {
    const reports = await api('?history')
    if (!archive.open) return
    $('#entries').replaceChildren(...reports.map(entry))
    $('#erase').hidden = !reports.length
    if (!reports.length) $('#entries').textContent = 'Пока нет сохранённых встреч.'
  } catch (error) { $('#entries').textContent = error.message }
}
$('#dismiss').onclick = () => archive.close()
archive.onclose = () => $('#entries').replaceChildren()
$('#erase').onclick = async () => {
  if (!confirm('Удалить все сохранённые итоги без возможности восстановления?')) return
  try {
    await api('?history', 'DELETE')
    $('#entries').textContent = 'История очищена.'
    $('#erase').hidden = true
    if (current?.saved) update()
    notice.textContent = ''
  } catch (error) { $('#entries').textContent = error.message }
}
api().then(displayUser).catch(error => { notice.textContent = error.message })
