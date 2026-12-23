import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { deflateRawSync } from 'node:zlib'
import { parseResult } from './openai.js'

function page() {
  const elements = new Map()
  function element() {
    return {
      value: '', children: [], classList: { toggle() {}, contains() { return false } },
      append(...items) { this.children.push(...items) },
      replaceChildren(...items) { this.children = items },
      get elements() { return this.children.flatMap(item => item.children) },
      focus() {}, setAttribute() {}, scrollIntoView() {}, showModal() {}, close() {}
    }
  }
  function get(key) {
    if (!elements.has(key)) elements.set(key, element())
    return elements.get(key)
  }
  let requests = 0
  const context = {
    document: { documentElement: element(), querySelector: get, querySelectorAll: () => [], createElement: element },
    window: { addEventListener() {} }, clearTimeout, AbortSignal, structuredClone, TextDecoder, Blob, DecompressionStream,
    fetch: async (_, options) => {
      if (!options.method) return Response.json({ remaining: 10, limit: 10 })
      requests++
      return Response.json({ title: 'План', summary: ['Релиз завтра'],
        tasks: [{ action: 'Проверить', owner: 'Аня', quote: 'Аня проверит', done: false }] })
    }
  }
  runInNewContext(['meeting-ui', 'workspace'].map(name => readFileSync('public/' + name + '.js', 'utf8')).join('\n'), context)
  return { get, context, calls: () => requests }
}

test('dropping a TXT reads it locally, preserves drafts on invalid drops and ignores non-file drags', async () => {
  const { get, context, calls } = page()
  const doc = context.document
  let prevented = 0
  const file = new File(['Первая строка\nВторая строка'], 'встреча.TXT')
  const drag = { dataTransfer: { types: ['Files'], files: [file] }, preventDefault() { prevented++ } }
  doc.ondragover(drag)
  assert.equal(get('#dropHint').hidden, false)
  await doc.ondrop(drag)
  assert.equal(get('#dropHint').hidden, true)
  assert.equal(get('#text').value, 'Первая строка\nВторая строка')
  drag.dataTransfer.files = [file, file]
  await doc.ondrop(drag)
  assert.match(get('#error').textContent, /один файл/)
  drag.dataTransfer.files = []
  await doc.ondrop(drag)
  assert.equal(prevented, 3)
  assert.equal(get('#text').value, 'Первая строка\nВторая строка')
  assert.equal(calls(), 0)
})

test('guest loads TXT, checks a task, edits report and reuses it without calling AI', async () => {
  const { get, context, calls } = page()
  get('#history').hidden = true
  await context.loadMeeting(new File(['Аня проверит'], 'notes.txt'))
  assert.equal(get('#text').value, 'Аня проверит')
  const send = () => get('form').onsubmit({ preventDefault() {} })
  await send()
  const check = get('#tasks').children[0].children[0]
  check.checked = true
  await check.onchange()
  get('#edit').onclick()
  get('#editTitle').value = 'Обновлённый план'
  await get('#editForm').onsubmit({ preventDefault() {} })
  await send()
  assert.equal(calls(), 1)
  assert.equal(get('#meetingTitle').textContent, 'Обновлённый план')
  assert.equal(get('#tasks').children[0].children[0].checked, true)
})

test('quote is retained only when present verbatim', () => {
  const result = parseResult(JSON.stringify({ summary: ['План'], tasks: [
    { action: 'Сделать', quote: 'Дословно' }, { action: 'Проверить', quote: 'Выдумка' }
  ] }), 'Дословно')
  assert.equal(result.tasks[0].quote, 'Дословно')
  assert.equal(result.tasks[1].quote, null)
})

test('DOCX reader extracts compressed document XML and rejects broken files', async () => {
  const { context } = page()
  const name = Buffer.from('word/document.xml')
  const xml = Buffer.from('<document><p><t>Задача</t></p></document>')
  const data = deflateRawSync(xml)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(data.length, 20)
  central.writeUInt32LE(xml.length, 24)
  central.writeUInt16LE(name.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(local.length + name.length + data.length, 16)
  const buffer = await new Blob([local, name, data, central, name, end]).arrayBuffer()
  assert.equal(await context.documentXml(buffer), xml.toString())
  await assert.rejects(context.documentXml(new ArrayBuffer(16)))
})
