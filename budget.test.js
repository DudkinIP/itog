import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { limits, price, identity, quotaStatus, reserveQuota, settle, dashboard, grantQuota } from './quota.js'
import { prepareRequest } from './openai.js'

function isolated(t, env = {}) {
  const cwd = process.cwd()
  const original = process.env
  const dir = mkdtempSync('./budget-test-')
  process.chdir(dir)
  process.env = env
  let now = Date.UTC(2026, 11, 25)
  t.mock.method(Date, 'now', () => now)
  t.after(() => {
    process.env = original
    process.chdir(cwd)
    rmSync(dir, { recursive: true })
  })
  return ms => { now += ms }
}

test('admin grants stack, expire independently and preserve the spending cap', async t => {
  const advance = isolated(t, { USER_DAILY_LIMIT: '0', GLOBAL_DAILY_LIMIT: '0', DAILY_BUDGET_USD: '0.01' })
  const who = 'user:one'
  const reserve = amount => reserveQuota(who, amount, limits())
  await grantQuota({ id: 'a', who, amount: 2, shared: false })
  assert.ok((await reserve(1)).error)
  advance(10000)
  await grantQuota({ id: 'b', who, amount: 1, shared: true })
  assert.equal((await quotaStatus(who)).personalLimit, 3)
  assert.equal((await quotaStatus('user:two')).personalLimit, 0)
  assert.ok((await reserve(10000001)).error)
  assert.ok((await reserve(10000000)).id)
  assert.equal((await quotaStatus(who)).remaining, 0)
  advance(86400000 - 10000)
  assert.equal((await quotaStatus(who)).personalLimit, 1)
  advance(10000)
  assert.equal((await quotaStatus(who)).personalLimit, 0)
  assert.equal((await dashboard()).limit, 0)
})

test('daily analytics separates guests, accounts, missing usage and UTC month rollover', async t => {
  const advance = isolated(t)
  const first = await reserveQuota('user:private-id', 2000000, limits())
  await settle(first.id, { prompt_tokens: 300, completion_tokens: 50 }, true)
  advance(86400000)
  const second = await reserveQuota('guest:private-ip', 1000000, limits())
  await settle(second.id, undefined, false)
  const stats = await dashboard()
  assert.equal(stats.series.length, 26)
  assert.equal(stats.series[0].requests, 0)
  assert.deepEqual(stats.series[24], { date: '2026-12-25', requests: 1, success: 1, failed: 0, accounts: 1,
    guests: 0, tokens: 350, cost: stats.monthly.cost, reserved: 0 })
  assert.equal(stats.series[25].guests, 1)
  assert.equal(stats.series[25].failed, 1)
  assert.equal(stats.series[25].reserved, 0.001)
  assert.doesNotMatch(JSON.stringify(stats), /private-/)
  advance(6 * 86400000)
  const next = await dashboard()
  assert.equal(next.series.length, 1)
  assert.equal(next.series[0].date, '2027-01-01')
  assert.equal(next.series[0].requests, 0)
})

test('personal limits, IP trust and shared cap', async t => {
  const advance = isolated(t, { GLOBAL_DAILY_LIMIT: '8' })
  const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-vercel-forwarded-for': '10.0.0.1' } }
  const guest = identity(req)
  req.headers['x-vercel-forwarded-for'] = '10.0.0.2'
  assert.equal(identity(req), guest)
  process.env.VERCEL = '1'
  assert.notEqual(identity(req), guest)
  delete process.env.VERCEL
  const reserve = who => reserveQuota(who, 100000, limits())
  for (const [who, count] of [[guest, 2], ['user:a', 5]]) {
    for (let i = 0; i < count; i++) {
      assert.ok((await reserve(who)).id)
      advance(10000)
    }
    assert.ok((await reserve(who)).error)
    assert.equal((await quotaStatus(who)).personalRemaining, 0)
  }
  assert.ok((await reserve('user:b')).id)
  advance(10000)
  assert.ok((await reserve('user:c')).error)
  assert.equal((await dashboard()).users, 2)
})

test('reserve before provider, reconcile cached input, retain unknown charges', async t => {
  const advance = isolated(t, { DAILY_BUDGET_USD: '0.05' })
  const plan = prepareRequest('Текст встречи')
  assert.equal(JSON.parse(plan.body).max_completion_tokens, 1500)
  assert.ok(plan.amount > price(0, 1500))
  const reserve = who => reserveQuota(who, 40000000, limits())
  const one = await reserve('user:a')
  advance(10000)
  assert.ok((await reserve('user:b')).error)
  await settle(one.id, { prompt_tokens: 2000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 1000 } }, true)
  await settle(one.id, { prompt_tokens: 0, completion_tokens: 0 }, false)
  const two = await reserve('user:b')
  assert.ok(two.id)
  await settle(two.id, undefined, false)
  const stats = await dashboard()
  assert.equal(stats.daily.cost, 0.003325)
  assert.equal(stats.daily.reserved, 0.04)
  assert.equal(stats.daily.available, 0.006675)
  assert.equal(stats.tokens, 2100)
  assert.equal(stats.meetings, 1)
  advance(86400000)
  assert.equal((await dashboard()).daily.reserved, 0)
  assert.equal((await dashboard()).monthly.reserved, 0.04)
})

test('month changes independently of rolling day, bad config fails closed', async t => {
  const advance = isolated(t, { MONTHLY_BUDGET_USD: '0.05' })
  const reserve = () => reserveQuota('guest:one', 50000000, limits())
  assert.ok((await reserve()).id)
  advance(6 * 86400000)
  assert.ok((await reserve()).error)
  advance(86400000)
  assert.ok((await reserve()).id)
  process.env.DAILY_BUDGET_USD = 'bad'
  assert.throws(limits)
})

test('simultaneous Redis reservations cannot overwrite one another', async t => {
  isolated(t, { VERCEL: '1', UPSTASH_REDIS_REST_URL: 'https://redis.invalid', UPSTASH_REDIS_REST_TOKEN: 'test' })
  let raw = null
  let conflicts = 0
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const [op, , , , expected, next] = JSON.parse(options.body)
    if (op === 'GET') return Response.json({ result: raw })
    if (op === 'ZRANGEBYSCORE') return Response.json({ result: [] })
    assert.equal(op, 'EVAL')
    if ((raw ?? '') !== expected) {
      conflicts++
      return Response.json({ result: 0 })
    }
    raw = next
    return Response.json({ result: 1 })
  })
  const results = await Promise.all(['guest:one', 'guest:two'].map(who => reserveQuota(who, 100, limits())))
  assert.equal(results.filter(r => r.id).length, 1)
  assert.ok(conflicts)
  assert.equal((await dashboard()).daily.requests, 1)
})
