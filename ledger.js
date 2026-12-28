import { createRequire } from 'node:module'
import { redisCommand, redisConfig } from './storage.js'

const key = 'itog:budget:v1'
const initial = times => ({
  enabled: true,
  entries: times.map(at => ({ at: Number(at), amount: 0, legacy: true }))
})

// Compare the snapshot inside Redis so two functions cannot spend the same balance.
const compareAndSet = `
local current = redis.call('GET', KEYS[1]) or ''
if current ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
return 1`

export async function ledger(change, readOnly = false) {
  const config = redisConfig()
  if (!config) return sqlite(change, readOnly)
  for (let attempt = 0; attempt < 5; attempt++) {
    const raw = await redisCommand(config, ['GET', key])
    const state = raw === null
      ? initial(await redisCommand(config, ['ZRANGEBYSCORE', 'itog:attempts', '-inf', '+inf']))
      : JSON.parse(raw)
    const result = change(state)
    if (readOnly) return result
    const saved = await redisCommand(config, ['EVAL', compareAndSet, 1, key, raw ?? '', JSON.stringify(state)])
    if (saved === 1 || saved === '1') return result
  }
  throw Error('Budget update conflict')
}

function sqlite(change, readOnly) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite')
  const db = new DatabaseSync('.quota.sqlite')
  try {
    db.exec(`PRAGMA busy_timeout=1000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS budget (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS attempts (at INTEGER PRIMARY KEY)`)
    const row = db.prepare('SELECT data FROM budget WHERE id=1').get()
    const state = row ? JSON.parse(row.data) : initial(db.prepare('SELECT at FROM attempts').all().map(row => row.at))
    const result = change(state)
    if (!readOnly) db.prepare('INSERT OR REPLACE INTO budget VALUES (1,?)').run(JSON.stringify(state))
    db.exec('COMMIT')
    return result
  } finally { db.close() }
}
