// CI supplies Playwright. No live credentials or provider requests are needed.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { server } from '../server.js'

const browser = await chromium.launch()
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  const signup = await browser.newPage()
  signup.setDefaultTimeout(5000)
  await signup.route('https://challenges.cloudflare.com/**', route => route.fulfill({
    contentType: 'application/javascript', body: `window.turnstile = {
      render(box, options) {
        const field = document.createElement('input')
        field.name = 'cf-turnstile-response'
        field.value = options.action
        box.append(field)
        return 'widget'
      },
      remove() { document.querySelector('#challengeBox').replaceChildren() }
    }`
  }))
  await signup.route('**/api/account*', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { turnstileSiteKey: 'example' } })
    assert.equal(route.request().postDataJSON()['cf-turnstile-response'], 'email_code')
    return route.fulfill({ json: {} })
  })
  await signup.goto(origin)
  await signup.click('#login')
  await signup.click('#register')
  await signup.waitForSelector('#challengeBox input')
  await signup.fill('#credentials input[name=email]', 'test@example.com')
  await signup.click('#authGo')
  await signup.waitForSelector('#codeField')
  assert.equal(await signup.isVisible('#challengeBox'), false)
  await signup.close()
  const tracePage = await browser.newPage()
  tracePage.setDefaultTimeout(5000)
  const traceHeaders = { 'X-Request-Id': 'example', 'X-Itog-Trace': '1' }
  await tracePage.route('**/api/**', route => route.fulfill({ json: {}, headers: traceHeaders }))
  await tracePage.goto(origin)
  await tracePage.waitForSelector('#traceNotice')
  await tracePage.fill('#text', 'Private text')
  const click = tracePage.waitForRequest('**/api/account?click')
  const send = tracePage.waitForRequest(r => r.url().endsWith('/api/summary') && r.method() === 'POST')
  await tracePage.click('#submit')
  const [pressed, submitted] = await Promise.all([click, send])
  assert.deepEqual(pressed.postDataJSON(), { control: 'submit' })
  assert.match(pressed.headers()['x-itog-tab'], /^[a-f0-9]{16}$/)
  assert.equal(pressed.headers()['x-itog-tab'], submitted.headers()['x-itog-tab'])
  assert.equal(submitted.headers()['x-itog-step'], '1')
  await tracePage.close()
  for (const width of [390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } })
    page.setDefaultTimeout(5000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const report = { title: 'Выпуск версии', summary: ['Релиз в пятницу.'],
      tasks: [{ action: 'Проверить форму', owner: 'Борис', quote: 'Борис проверит форму.', done: false }] }
    let attempts = 0
    let extended = false
    await page.route('**/api/summary', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { remaining: 10, limit: 10, personalRemaining: 2, personalLimit: 2,
        maxInput: extended ? 50000 : 20000, canExtend: !extended, extendedUntil: extended ? Date.now() + 86400000 : null } })
      attempts++
      if (attempts === 1) return route.fulfill({ status: 503, json: { error: 'Ошибка сервиса' } })
      return route.fulfill({ json: report })
    })
    await page.goto(origin)
    assert.equal(await page.isVisible('#moreChars'), false)
    let fileDialogs = 0
    page.on('filechooser', () => fileDialogs++)
    const dropTxt = async (target, text) => {
      const dataTransfer = await page.evaluateHandle(content => {
        const drag = new DataTransfer()
        drag.items.add(new File([content], 'встреча.txt', { type: 'text/plain' }))
        return drag
      }, text)
      await page.dispatchEvent(target, 'dragover', { dataTransfer })
      assert.equal(await page.isVisible('#dropHint'), true)
      await page.dispatchEvent(target, 'drop', { dataTransfer })
      await dataTransfer.dispose()
      assert.equal(await page.isVisible('#dropHint'), false)
    }
    await dropTxt('#text', 'Первая встреча')
    await page.waitForFunction(() => document.querySelector('#text').value === 'Первая встреча')
    await dropTxt('h1', 'Вторая встреча')
    await page.click('#question button[value=cancel]')
    assert.equal(await page.inputValue('#text'), 'Первая встреча')
    await dropTxt('h1', 'Вторая встреча')
    await page.click('#accept')
    await page.waitForFunction(() => document.querySelector('#text').value === 'Вторая встреча')
    assert.equal(fileDialogs, 0)
    assert.equal(attempts, 0)
    await page.fill('#text', '   ')
    await page.click('#submit')
    await page.getByText('Введите текст встречи', { exact: false }).waitFor()
    assert.equal(attempts, 0)
    await page.click('#example')
    const original = await page.inputValue('#text')
    await page.click('#submit')
    await page.getByText('Ошибка сервиса').waitFor()
    assert.equal(await page.inputValue('#text'), original)
    await page.click('#submit')
    await page.click('#tasks summary')
    assert.equal(await page.textContent('blockquote'), report.tasks[0].quote)
    await page.click('#tasks input')
    await page.getByText('1 из 1', { exact: true }).waitFor()
    await page.click('#edit')
    await page.fill('#editTitle', 'Релиз')
    await page.click('#saveEdit')
    await page.getByText('Релиз', { exact: true }).waitFor()
    await page.click('#theme')
    assert.equal(await page.getAttribute('#theme', 'aria-pressed'), 'true')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.click('#submit')
    assert.equal(attempts, 2)
    let rows = [{ ...report, revision: 'one', date: Date.now() }]
    await page.route('**/api/account*', route => {
      if (route.request().url().endsWith('?quota&chars')) return route.fulfill({ json: { ticket: 'demo' } })
      if (route.request().method() === 'DELETE') {
        assert.match(route.request().url(), /revision=one/)
        rows = []
        return route.fulfill({ json: {} })
      }
      return route.fulfill({ json: route.request().url().includes('history') ? rows : { name: 'test@example.com', quotaTelegram: 'test_bot' } })
    })
    await page.reload()
    await page.click('#moreChars')
    await page.waitForSelector('#botLink')
    assert.equal(await page.getAttribute('#botLink', 'href'), 'https://t.me/test_bot?start=demo')
    extended = true
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.waitForSelector('#extendedInput')
    assert.equal(await page.isVisible('#moreChars'), false)
    assert.match(await page.textContent('#count'), /50\s000/)
    await page.click('#history')
    await page.fill('#search', 'Нет совпадений')
    await page.getByText('Совпадений нет.', { exact: false }).waitFor()
    await page.fill('#search', 'борис')
    await page.click('#entries summary')
    await page.click('#entries .remove')
    await page.click('#accept')
    await page.getByText('Встреча удалена.').waitFor()
    assert.equal(rows.length, 0)
    assert.deepEqual(errors, [])
    await page.close()
  }
} finally {
  await browser.close()
  server.close()
}
