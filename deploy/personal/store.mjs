import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function openStore(settingsDir, historyDir, secret) {
  const key = Buffer.from(secret, 'hex')
  if (key.length !== 32 || !/^[0-9a-f]{64}$/i.test(secret)) throw Error('invalid_settings_key')
  for (const dir of [settingsDir, historyDir]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const settings = new DatabaseSync(join(settingsDir, 'settings.db'))
  const history = new DatabaseSync(join(historyDir, 'history.db'))
  settings.exec(
    'CREATE TABLE IF NOT EXISTS provider(id INTEGER PRIMARY KEY CHECK(id=1), url TEXT, model TEXT, secret BLOB)',
  )
  history.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS sessions(scene TEXT PRIMARY KEY, session TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, scene TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS scene_messages ON messages(scene,id)`)
  settings.exec(
    'CREATE TABLE IF NOT EXISTS speech_provider(id INTEGER PRIMARY KEY CHECK(id=1), url TEXT, model TEXT, secret BLOB)',
  )
  function table(speech) {
    return speech ? 'speech_provider' : 'provider'
  }
  function get(speech = false) {
    return settings.prepare('SELECT url,model,secret FROM ' + table(speech) + ' WHERE id=1').get()
  }
  function credentials(speech = false) {
    const row = get(speech)
    if (!row) throw Error(speech ? 'speech_not_configured' : 'not_configured')
    const data = Buffer.from(row.secret)
    const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
    cipher.setAuthTag(data.subarray(12, 28))
    return {
      url: row.url,
      model: row.model,
      apiKey: Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString(),
    }
  }
  function candidate(input, speech = false) {
    const url = new URL(input.url)
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !/^[\w.\-/+:]{1,200}$/.test(input.model ?? '') ||
      typeof input.apiKey !== 'string' ||
      input.apiKey.length > 4096
    )
      throw Error('invalid_settings')
    const previous = get(speech)
    // A changed destination must never receive the key entrusted to another origin.
    const normalized = url.href.replace(/\/$/, '')
    const apiKey = input.apiKey || (previous?.url === normalized ? credentials(speech).apiKey : '')
    if (!apiKey) throw Error('key_required')
    return { url: normalized, model: input.model, apiKey }
  }
  return {
    credentials,
    candidate,
    publicSettings(speech = false) {
      const row = get(speech)
      return { url: row?.url ?? '', model: row?.model ?? '', hasKey: Boolean(row) }
    },
    save({ url, model, apiKey }, speech = false) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(apiKey, 'utf8'), cipher.final()])
      settings
        .prepare('INSERT OR REPLACE INTO ' + table(speech) + ' VALUES(1,?,?,?)')
        .run(url, model, Buffer.concat([iv, cipher.getAuthTag(), data]))
    },
    session(scene) {
      return history.prepare('SELECT session FROM sessions WHERE scene=?').get(scene)?.session
    },
    bind(scene, session) {
      history.prepare('INSERT OR REPLACE INTO sessions VALUES(?,?)').run(scene, session)
    },
    messages(scene) {
      return history.prepare('SELECT role,text FROM messages WHERE scene=? ORDER BY id').all(scene)
    },
    add(scene, role, text) {
      return history
        .prepare('INSERT INTO messages(scene,role,text) VALUES(?,?,?)')
        .run(scene, role, text).lastInsertRowid
    },
    update(id, text) {
      history.prepare('UPDATE messages SET text=? WHERE id=?').run(text, id)
    },
    close() {
      settings.close()
      history.close()
    },
  }
}
