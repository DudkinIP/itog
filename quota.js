import { createHash, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { ledger } from './ledger.js'

const day = 86400000
export const maxExtendedInput = 50000
const pause = 10000
const dollar = 1e9

function setting(name, fallback, max, money = false) {
  const raw = process.env[name]?.trim() || String(fallback)
  const value = Number(raw)
  if (!(money ? /^\d+(\.\d{1,6})?$/ : /^\d+$/).test(raw) || value > max)
    throw Error('Invalid setting ' + name)
  return money ? Math.round(value * dollar) : value
}

export function limits() {
  return {
    guest: setting('GUEST_DAILY_LIMIT', 2, 100),
    user: setting('USER_DAILY_LIMIT', 5, 100),
    global: setting('GLOBAL_DAILY_LIMIT', 10, 100),
    input: setting('MAX_INPUT_CHARS', 20000, maxExtendedInput),
    output: setting('MAX_OUTPUT_TOKENS', 1500, 10000),
    daily: setting('DAILY_BUDGET_USD', 0.50, 10000, true),
    monthly: setting('MONTHLY_BUDGET_USD', 5, 10000, true)
  }
}

export function identity(req, user) {
  if (user) return 'user:' + user.key.slice('history:'.length)
  const forwarded = process.env.VERCEL ? req.headers['x-vercel-forwarded-for']?.split(',')[0].trim() : ''
  const ip = isIP(forwarded || '') ? forwarded : req.socket?.remoteAddress || 'unknown'
  return 'guest:' + createHash('sha256').update(ip).digest('hex')
}

// Prices in billionths of a dollar per token. No floating point accumulation.
export function price(input, output, cached = 0) {
  return (input - cached) * 1750 + cached * 175 + output * 14000
}

function windows(state, now) {
  const date = new Date(now)
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
  state.grants = (state.grants || []).filter(g => g.until > now)
  state.entries = state.entries.filter(e => e.at >= monthStart || e.at > now - day)
  const daily = state.entries.filter(e => e.at > now - day)
  const monthly = state.entries.filter(e => e.at >= monthStart)
  return { daily, monthly }
}

const total = entries => entries.reduce((sum, e) => sum + e.amount, 0)
const sharedBonus = state => total(state.grants.filter(g => g.shared))

export function grantQuota({ id, who, shared, amount }) {
  return ledger(state => {
    const now = Date.now()
    const config = limits()
    windows(state, now)
    const previous = state.grants.find(g => g.id === id)
    if (previous && (previous.who !== who || previous.shared !== shared || previous.amount !== amount))
      return { error: 'Этот запрос уже обработан с другими параметрами.' }
    if (!previous) state.grants.push({ id, who, shared, amount, until: now + day })
    const info = status(state, who || 'global', now, config)
    return { until: previous?.until ?? now + day, remaining: info.remaining,
      personalRemaining: who ? info.personalRemaining : null }
  })
}

function inputGrant(state, who, now) {
  return state.requests?.find(r => r.kind === 'chars' && r.who === who &&
    r.decision === 'yes' && !r.used && r.until > now)
}

function status(state, who, now, config) {
  const { daily, monthly } = windows(state, now)
  const own = daily.filter(e => e.who === who)
  const bonus = state.requests?.some(r => r.kind !== 'chars' && r.who === who && r.decision === 'yes' && r.until > now)
  const extended = config.input > 0 && who.startsWith('user:') && inputGrant(state, who, now)
  const extra = total(state.grants.filter(g => g.who === who))
  const personalLimit = who.startsWith('user:') ? config.user + (bonus ? 5 : 0) + extra : config.guest
  const limit = config.global + sharedBonus(state)
  const remaining = Math.max(0, limit - daily.length)
  const personalRemaining = Math.max(0, personalLimit - own.length)
  return {
    limit, remaining, personalLimit, personalRemaining,
    ...(state.guests === false && who.startsWith('guest:') ? { loginRequired: true } : {}),
    maxInput: extended ? maxExtendedInput : config.input, extendedUntil: extended?.until,
    canExtend: who.startsWith('user:') ? config.input > 0 && config.input < maxExtendedInput && !extended : undefined,
    enabled: state.enabled,
    budgetFull: total(daily) >= config.daily || total(monthly) >= config.monthly,
    cooldownMs: daily.length ? Math.max(0, daily.at(-1).at + pause - now) : 0,
    nextAt: daily.length ? daily[0].at + day : null,
    personalNextAt: own.length ? own[0].at + day : null
  }
}

export function quotaStatus(who) {
  return ledger(state => status(state, who, Date.now(), limits()), true)
}

export function reserveQuota(who, amount, config, length = 0) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw Error('Invalid reservation')
  return ledger(state => {
    const now = Date.now()
    const info = status(state, who, now, config)
    if (info.loginRequired) return { status: 401, error: 'Гостевой доступ приостановлен. Войдите в аккаунт.' }
    if (length > info.maxInput)
      return { status: 413, error: 'Сократите текст до ' + info.maxInput + ' символов.' }
    const { daily, monthly } = windows(state, now)
    if (!info.enabled) return { error: 'Генерация временно отключена владельцем.' }
    if (!info.remaining || !info.personalRemaining) {
      const personal = !info.personalRemaining
      const next = personal ? ownReset(daily.filter(e => e.who === who), info.personalLimit)
        : ownReset(daily, info.limit)
      return { error: personal ? 'Ваш лимит за 24 часа исчерпан.' : 'Общий лимит за 24 часа исчерпан.', wait: next && next - now }
    }
    if (info.cooldownMs) return { error: 'Между запросами нужна пауза.', wait: info.cooldownMs }
    if (total(monthly) + amount > config.monthly) return { error: 'На этот запрос не хватает месячного бюджета.' }
    if (total(daily) + amount > config.daily) return { error: 'На этот запрос не хватает бюджета за 24 часа.' }
    const id = randomUUID()
    if (info.extendedUntil) inputGrant(state, who, now).used = true
    state.entries.push({ id, at: now, who, amount, reserved: true })
    return { id }
  })
}

function ownReset(entries, limit) {
  return limit ? entries[entries.length - limit].at + day : null
}

export function settle(id, usage, success) {
  return ledger(state => {
    const entry = state.entries.find(e => e.id === id)
    if (!entry?.reserved) return
    entry.success = success
    const input = usage?.prompt_tokens
    const output = usage?.completion_tokens
    const cached = usage?.prompt_tokens_details?.cached_tokens ?? 0
    if (![input, output, cached].every(n => Number.isSafeInteger(n) && n >= 0) || cached > input) return
    entry.amount = price(input, output, cached)
    entry.tokens = input + output
    entry.reserved = false
  })
}

function dailySeries(entries, now) {
  const today = new Date(now)
  const rows = Array.from({ length: today.getUTCDate() }, (_, index) => ({
    date: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), index + 1)).toISOString().slice(0, 10),
    requests: 0, success: 0, failed: 0, guests: 0, accounts: 0, tokens: 0, cost: 0, reserved: 0
  }))
  for (const entry of entries) {
    const row = rows[new Date(entry.at).getUTCDate() - 1]
    row.requests++
    if (entry.success === true) row.success++
    if (entry.success === false) row.failed++
    if (entry.who?.startsWith('guest:')) row.guests++
    if (entry.who?.startsWith('user:')) row.accounts++
    row.tokens += entry.tokens || 0
    row[entry.reserved ? 'reserved' : 'cost'] += entry.amount
  }
  return rows.map(row => ({ ...row, cost: row.cost / dollar, reserved: row.reserved / dollar }))
}

export function dashboard(enabled, guests) {
  return ledger(state => {
    if (typeof enabled === 'boolean') state.enabled = enabled
    if (typeof guests === 'boolean') state.guests = guests
    const config = limits()
    const now = Date.now()
    const { daily, monthly } = windows(state, now)
    const requests = (state.requests || []).filter(r => r.until > now)
    function stats(rows, cap) {
      const reserved = total(rows.filter(e => e.reserved))
      return { requests: rows.length, cost: (total(rows) - reserved) / dollar,
        reserved: reserved / dollar, budget: cap / dollar, available: Math.max(0, cap - total(rows)) / dollar }
    }
    return {
      enabled: state.enabled, guests: state.guests !== false,
      series: dailySeries(monthly, now),
      daily: stats(daily, config.daily), monthly: stats(monthly, config.monthly),
      pending: requests.filter(r => !r.decision).length,
      bonuses: new Set([...requests.filter(r => r.decision === 'yes' && !r.used), ...state.grants]
        .map(r => r.who).filter(Boolean)).size,
      limit: config.global + sharedBonus(state), meetings: monthly.filter(e => e.success).length,
      users: new Set(monthly.filter(e => e.who?.startsWith('user:')).map(e => e.who)).size,
      tokens: monthly.reduce((sum, e) => sum + (e.tokens || 0), 0)
    }
  }, enabled === undefined && guests === undefined)
}
