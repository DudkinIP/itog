import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { localStore } from './database.js'

function legacy(t) {
  const cwd = process.cwd()
  const dir = mkdtempSync('./migration-test-')
  process.chdir(dir)
  t.after(() => {
    process.chdir(cwd)
    rmSync(dir, { recursive: true })
  })
  const db = new DatabaseSync('.accounts.sqlite')
  try {
    db.exec('CREATE TABLE records(id INTEGER PRIMARY KEY, key TEXT, value TEXT, expires INTEGER)')
    const insert = db.prepare('INSERT INTO records(key,value,expires) VALUES (?,?,?)')
    insert.run('user:a', JSON.stringify({ salt: 'salt', hash: 'hash', version: 'v' }), null)
    insert.run('session:s', JSON.stringify({ id: 'a', name: 'a@example.com', version: 'v' }), Date.now()+60000)
    insert.run('history:a', JSON.stringify({ date: 42, summary: ["Обсудили проект O'Brien"], tasks: [] }), null)
    insert.run('tries:a', '2', Date.now()+60000)
  } finally { db.close() }
}

test('migration preserves account, session, reports and limits', t => {
  legacy(t)
  assert.equal(JSON.parse(localStore('get', 'user:a')).hash, 'hash')
  assert.equal(JSON.parse(localStore('get', 'session:s')).id, 'a')
  assert.deepEqual(localStore('list', 'history:a').map(JSON.parse),
    [{ date: 42, summary: ["Обсудили проект O'Brien"], tasks: [] }])
  assert.equal(localStore('count', 'tries:a', null, 60), 3)
  assert.throws(() => localStore('add', 'history:unknown', JSON.stringify({
    date: 45, summary: ['Тест'], tasks: []
  })), /FOREIGN KEY/)
})

test('failed migration rolls back schema and preserves all records', t => {
  legacy(t)
  const db = new DatabaseSync('.accounts.sqlite')
  try {
    db.exec("UPDATE records SET value='invalid' WHERE key='history:a'")
    assert.throws(() => localStore('get', 'user:a'), SyntaxError)
    assert.equal(db.prepare('SELECT count(*) n FROM records').get().n, 4)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 0)
  } finally { db.close() }
})

test('v1 meeting survives upgrade and can be edited', t => {
  legacy(t)
  const db = new DatabaseSync('.accounts.sqlite')
  try {
    db.exec(`DROP TABLE records;
      CREATE TABLE meetings(id INTEGER PRIMARY KEY,user_id TEXT,created_at INTEGER,summary TEXT,tasks TEXT);
      CREATE TABLE temporary(expires INTEGER);
      CREATE TABLE sessions(expires INTEGER);
      INSERT INTO meetings VALUES(1,'a',42,'["План"]','[]');
      PRAGMA user_version=1;`)
    const [before] = localStore('list', 'history:a')
    const next = JSON.stringify({ title: 'План', ...JSON.parse(before) })
    assert.equal(localStore('edit', 'history:a', { index: 0, before, next }), 1)
    assert.equal(localStore('list', 'history:a')[0], next)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2)
  } finally { db.close() }
})
