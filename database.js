import { DatabaseSync } from 'node:sqlite'

const schema = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY NOT NULL,
    salt TEXT NOT NULL, password_hash TEXT NOT NULL, version TEXT NOT NULL
  ) STRICT;
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL, version TEXT NOT NULL, expires INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX session_owner ON sessions(user_id);
  CREATE INDEX session_expiry ON sessions(expires);
  CREATE TABLE meetings (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL, meta TEXT NOT NULL DEFAULT '{}',
    summary TEXT NOT NULL CHECK(json_type(summary)='array'),
    tasks TEXT NOT NULL CHECK(json_type(tasks)='array')
  ) STRICT;
  CREATE INDEX meeting_owner ON meetings(user_id, id DESC);
  CREATE TABLE temporary (
    key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL, expires INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX temporary_expiry ON temporary(expires);
`

function executeOperation(db, op, key, value, expires) {
  if (op === 'event') {
    db.prepare('INSERT INTO temporary VALUES (?,?,?)').run('event:' + JSON.parse(value).id, value, expires)
    db.exec("DELETE FROM temporary WHERE rowid IN (SELECT rowid FROM temporary WHERE key GLOB 'event:*' ORDER BY rowid DESC LIMIT -1 OFFSET 200)")
    return
  }
  if (op === 'events')
    return db.prepare("SELECT value FROM temporary WHERE key GLOB 'event:*' ORDER BY rowid DESC LIMIT 200").all().map(row => row.value)
  const id = key.slice(key.indexOf(':') + 1)
  if (key.startsWith('user:')) {
    if (op === 'get') {
      const row = db.prepare('SELECT salt, password_hash AS hash, version FROM users WHERE id=?').get(id)
      return row && JSON.stringify(row)
    }
    const user = JSON.parse(value)
    db.prepare(`INSERT INTO users VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      salt=excluded.salt, password_hash=excluded.password_hash, version=excluded.version`)
      .run(id, user.salt, user.hash, user.version)
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(id)
    return
  }
  if (key.startsWith('session:')) {
    if (op === 'del') return db.prepare('DELETE FROM sessions WHERE token_hash=?').run(id)
    if (op === 'get') {
      const row = db.prepare('SELECT email AS name, user_id AS id, version FROM sessions WHERE token_hash=?').get(id)
      return row && JSON.stringify(row)
    }
    const session = JSON.parse(value)
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)').run(id, session.id, session.name, session.version, expires)
    return
  }
  if (key.startsWith('history:')) {
    if (op === 'del') return db.prepare('DELETE FROM meetings WHERE user_id=?').run(id)
    const rows = () => db.prepare('SELECT * FROM meetings WHERE user_id=? ORDER BY id DESC LIMIT 20').all(id)
    const serialize = row => JSON.stringify({ ...JSON.parse(row.meta), date: row.created_at,
      summary: JSON.parse(row.summary), tasks: JSON.parse(row.tasks) })
    if (op === 'list') return rows().map(serialize)
    if (op === 'remove') {
      const row = rows().find(record => serialize(record) === value)
      if (!row) return 0
      return db.prepare('DELETE FROM meetings WHERE user_id=? AND id=?').run(id, row.id).changes
    }
    const { date, summary, tasks, ...meta } = JSON.parse(op === 'edit' ? value.next : value)
    const fields = [JSON.stringify(summary), JSON.stringify(tasks), JSON.stringify(meta)]
    if (op === 'edit') {
      const row = rows()[value.index]
      if (!row || serialize(row) !== value.before) return 0
      return db.prepare('UPDATE meetings SET summary=?,tasks=?,meta=? WHERE user_id=? AND id=?')
        .run(...fields, id, row.id).changes
    }
    db.prepare('INSERT INTO meetings(user_id,created_at,summary,tasks,meta) VALUES (?,?,?,?,?)')
      .run(id, date, ...fields)
    db.prepare(`DELETE FROM meetings WHERE user_id=? AND id NOT IN
      (SELECT id FROM meetings WHERE user_id=? ORDER BY id DESC LIMIT 20)`).run(id, id)
    return
  }
  if (op === 'get') return db.prepare('SELECT value FROM temporary WHERE key=?').get(key)?.value
  if (op === 'take') return db.prepare('DELETE FROM temporary WHERE key=? AND value=?').run(key, value).changes
  if (op === 'count') {
    const row = db.prepare(`INSERT INTO temporary VALUES (?, '1', ?) ON CONFLICT(key)
      DO UPDATE SET value=value+1 RETURNING value`).get(key, expires)
    return Number(row.value)
  }
  db.prepare('INSERT OR REPLACE INTO temporary VALUES (?,?,?)').run(key, value, expires)
}

// The caller holds a transaction. Import users before rows with foreign keys.
function migrate(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (version === 2) return
  if (version === 1) {
    db.exec("ALTER TABLE meetings ADD COLUMN meta TEXT NOT NULL DEFAULT '{}'; PRAGMA user_version=2")
    return
  }
  if (version !== 0) throw Error('Unsupported database version')
  db.exec(schema)
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='records'").get()) {
    const rows = db.prepare(`SELECT key,value,expires FROM records
      WHERE expires IS NULL OR expires>? ORDER BY (key LIKE 'user:%') DESC, id`).all(Date.now())
    for (const row of rows) executeOperation(db, 'import', row.key, row.value, row.expires)
    db.exec('DROP TABLE records')
  }
  db.exec('PRAGMA user_version=2')
}

export function localStore(op, key, value, seconds) {
  const db = new DatabaseSync('.accounts.sqlite')
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; BEGIN IMMEDIATE')
    migrate(db)
    const now = Date.now()
    db.prepare('DELETE FROM temporary WHERE expires<=?').run(now)
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(now)
    const result = executeOperation(db, op, key, value, now + seconds * 1000)
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  } finally {
    db.close()
  }
}
