import { createRequire } from 'node:module'

const day = 86_400_000
const pause = 10_000
const limit = 10

// Keep the read and reservation in one transaction, even across local processes.
export function localQuota(file) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE IF NOT EXISTS attempts (at INTEGER PRIMARY KEY)')
  function reserve(now) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('DELETE FROM attempts WHERE at <= ?').run(now - day)
      const { first, last, count } = db.prepare(
        'SELECT min(at) first, max(at) last, count(*) count FROM attempts'
      ).get()
      const wait = Math.max(0, count >= limit ? first + day - now : 0,
        count ? last + pause - now : 0)
      if (!wait) db.prepare('INSERT INTO attempts VALUES (?)').run(now)
      db.exec('COMMIT')
      return wait
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  reserve.status = now => db.prepare('SELECT at FROM attempts WHERE at > ? ORDER BY at')
    .all(now - day).map(row => row.at)
  reserve.close = () => db.close()
  return reserve
}

// Vercel instances share one sorted set. Redis executes the script atomically.
const script = `
local key = KEYS[1]
local now, day, pause, limit = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4])
redis.call('ZREMRANGEBYSCORE', key, '-inf', now-day)
local times = redis.call('ZRANGE', key, 0, -1)
local wait = 0
if #times > 0 then wait = math.max(0, tonumber(times[#times])+pause-now) end
if #times >= limit then wait = math.max(wait, tonumber(times[1])+day-now) end
if wait == 0 then
  redis.call('ZADD', key, now, ARGV[1])
  redis.call('PEXPIRE', key, day)
end
return wait`

export async function quotaStatus() {
  const now = Date.now()
  const times = await accessQuota(now, true)
  if (!Array.isArray(times) || !times.every(t => Number.isSafeInteger(Number(t)))) throw Error('Invalid quota')
  return { limit, remaining: Math.max(0, limit - times.length),
    cooldownMs: times.length ? Math.max(0, Number(times.at(-1)) + pause - now) : 0,
    nextAt: times.length ? Number(times[0]) + day : null }
}

export function reserveQuota() {
  return accessQuota(Date.now(), false)
}

async function accessQuota(now, readOnly) {
  const { VERCEL, UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: token } = process.env
  if (!VERCEL && !url && !token) {
    const local = localQuota('.quota.sqlite')
    try {
      return readOnly ? local.status(now) : local(now)
    } finally {
      local.close()
    }
  }
  if (!url || !token) throw Error('Missing Redis configuration')
  const response = await fetch(url, {
    method: 'POST', signal: AbortSignal.timeout(3000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(readOnly
      ? ['ZRANGEBYSCORE', 'itog:attempts', '(' + (now - day), '+inf']
      : ['EVAL', script, 1, 'itog:attempts', now, day, pause, limit])
  })
  if (!response.ok) throw Error('Redis unavailable')
  const { result } = await response.json()
  if (readOnly) return result
  if (!Number.isSafeInteger(result) || result < 0) throw Error('Invalid quota response')
  return result
}
