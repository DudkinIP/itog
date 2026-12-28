async function persist(next) {
  const previous = current
  setBusy(true)
  $('#edit').disabled = true
  const boxes = document.querySelectorAll('#tasks input')
  boxes.forEach(box => box.disabled = true)
  try {
    const data = next.saved ? await api('?history', 'PATCH', next) : next
    if (guestCache?.data === previous) guestCache.data = data
    render(data, false)
    $('#notice').textContent = data.saved ? 'Изменения сохранены в истории.' : 'Изменения доступны в этой вкладке.'
  } finally {
    setBusy(false)
    $('#edit').disabled = false
    boxes.forEach(box => box.disabled = false)
  }
}

const editor = $('#editor')
$('#edit').onclick = () => {
  $('#editError').textContent = ''
  $('#editTitle').value = current.title
  $('#editPoints').value = current.summary.join('\n')
  $('#editTasks').replaceChildren()
  current.tasks.forEach((task, index) => {
    const group = document.createElement('fieldset')
    const legend = document.createElement('legend')
    legend.textContent = 'Задача ' + (index + 1)
    group.append(legend)
    for (const [field, caption] of Object.entries({ action: 'Поручение', owner: 'Ответственный', deadline: 'Срок' })) {
      const label = document.createElement('label')
      label.textContent = caption
      const control = document.createElement('input')
      control.value = task[field] || ''
      control.required = field === 'action'
      control.maxLength = field === 'action' ? 2000 : 500
      control.name = field
      label.append(control)
      group.append(label)
    }
    $('#editTasks').append(group)
  })
  editor.showModal()
}
$('#cancelEdit').onclick = () => editor.close()
$('#editForm').onsubmit = async event => {
  event.preventDefault()
  const draft = structuredClone(current)
  draft.title = $('#editTitle').value.trim()
  draft.summary = $('#editPoints').value.split('\n').map(s => s.trim()).filter(Boolean)
  const groups = $('#editTasks').children
  draft.tasks.forEach((task, index) => {
    for (const field of groups[index].elements) task[field.name] = field.value.trim() || null
  })
  if (!draft.title || !draft.summary.length || draft.tasks.some(t => !t.action)) {
    $('#editError').textContent = 'Заполните название, резюме и текст каждой задачи.'
    return
  }
  $('#saveEdit').disabled = true
  try {
    await persist(draft)
    editor.close()
  } catch (error) {
    $('#editError').textContent = error.message
  } finally {
    $('#saveEdit').disabled = false
  }
}

$('#pdf').onclick = () => {
  const previous = document.title
  document.title = current.title
  try { window.print() } finally { document.title = previous }
}

function theme(dark) {
  document.documentElement.classList.toggle('dark', dark)
  $('#theme').textContent = dark ? '☀ Светлая тема' : '☾ Тёмная тема'
  $('#theme').setAttribute('aria-pressed', String(dark))
}
try { theme(localStorage.getItem('theme') === 'dark') } catch { theme(false) }
$('#theme').onclick = () => {
  const dark = !document.documentElement.classList.contains('dark')
  theme(dark)
  try { localStorage.setItem('theme', dark ? 'dark' : 'light') } catch {}
}

// Read only the main Word document. Never extract files to disk.
async function documentXml(buffer) {
  const view = new DataView(buffer)
  const u16 = offset => view.getUint16(offset, true)
  const u32 = offset => view.getUint32(offset, true)
  const decoder = new TextDecoder()
  let end = buffer.byteLength - 22
  while (end >= 0 && end >= buffer.byteLength - 65557 && u32(end) !== 0x06054b50) end--
  if (end < 0 || u32(end) !== 0x06054b50) throw Error()
  let offset = u32(end + 16)
  for (let i = 0; i < u16(end + 10); i++) {
    if (u32(offset) !== 0x02014b50) throw Error()
    const length = u16(offset + 28)
    const name = decoder.decode(new Uint8Array(buffer, offset + 46, length))
    if (name === 'word/document.xml') {
      const local = u32(offset + 42)
      const method = u16(offset + 10)
      if (u32(local) !== 0x04034b50 || ![0, 8].includes(method) || u16(offset + 8) & 1) throw Error()
      const start = local + 30 + u16(local + 26) + u16(local + 28)
      const bytes = new Uint8Array(buffer, start, u32(offset + 20))
      let stream = new Blob([bytes]).stream()
      if (method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'))
      const reader = stream.getReader()
      const chunks = []
      let size = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 5_000_000) {
          await reader.cancel()
          throw Error()
        }
        chunks.push(value)
      }
      if (size !== u32(offset + 24)) throw Error()
      return new Blob(chunks).text()
    }
    offset += 46 + length + u16(offset + 30) + u16(offset + 32)
  }
  throw Error()
}

async function wordText(file) {
  const xml = await documentXml(await file.arrayBuffer())
  if (xml.includes('<!DOCTYPE')) throw Error()
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) throw Error()
  const lines = []
  for (const node of doc.getElementsByTagName('*')) {
    if (node.localName === 'p') lines.push('')
    if (!lines.length) continue
    if (node.localName === 't') lines[lines.length - 1] += node.textContent
    if (node.localName === 'tab') lines[lines.length - 1] += '\t'
    if (node.localName === 'br') lines.push('')
  }
  return lines.join('\n')
}

async function loadMeeting(file) {
  if (!file || submit.disabled) return
  const error = $('#error')
  if (!/\.(docx|txt)$/i.test(file.name) || file.size > maxFileSize) {
    error.textContent =
      `Выберите TXT или DOCX до ${maxFileSize / 1_000_000} МБ.`
    return
  }
  if (input.value && !await ask('Заменить текущий текст содержимым файла?')) return
  setBusy(true)
  $('#upload').textContent = 'Читаем…'
  try {
    const text = /\.txt$/i.test(file.name) ? await file.text() : await wordText(file)
    if (!text.trim()) error.textContent = 'Файл не содержит текста.'
    else if (text.length > maxInput) error.textContent = 'В файле больше ' + inputLimit() + ' символов. Сократите его.'
    else replace(text)
  } catch {
    error.textContent = 'Не удалось прочитать файл. Попробуйте сохранить текст в TXT (UTF-8).'
  } finally {
    $('#upload').textContent = '↑ TXT / DOCX'
    setBusy(false)
  }
}

$('#upload').onclick = () => $('#file').click()
$('#file').onchange = event => {
  loadMeeting(event.target.files[0])
  event.target.value = ''
}
const dropHint = $('#dropHint')
const canDrop = () => !submit.disabled && !$('dialog[open]')?.open
function showDropHint(event) {
  if (!event.dataTransfer?.types.includes('Files')) return
  event.preventDefault()
  dropHint.hidden = !canDrop()
  event.dataTransfer.dropEffect = dropHint.hidden ? 'none' : 'copy'
}
document.ondragenter = document.ondragover = showDropHint
document.ondragleave = event => {
  if (!event.relatedTarget) dropHint.hidden = true
}
document.ondragend = () => { dropHint.hidden = true }
document.ondrop = event => {
  dropHint.hidden = true
  const files = event.dataTransfer?.files
  if (!files?.length) return
  event.preventDefault()
  if (!canDrop()) return
  if (files.length !== 1) {
    $('#error').textContent = 'Перетащите один файл за раз.'
    return
  }
  return loadMeeting(files[0])
}

function ask(message, action = 'Продолжить') {
  const dialog = $('#question')
  $('#questionText').textContent = message
  $('#accept').textContent = action
  return new Promise(resolve => {
    // A previous close event may still be queued when the next file is dropped.
    dialog.onsubmit = event => {
      event.preventDefault()
      dialog.close()
      resolve(event.submitter?.value === 'yes')
    }
    dialog.oncancel = () => resolve(false)
    dialog.showModal()
  })
}
