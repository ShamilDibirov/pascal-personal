import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { snapshot } from './backup.mjs'
import { volumeSecret } from './secrets.mjs'
import { openStore } from './store.mjs'

test('restored snapshot opens an active WAL scene, artifact, conversation and encrypted provider', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pascal-restore-'))
  const [source, settings, history, restore] = ['scenes', 'settings', 'history', 'restore'].map(
    (x) => join(root, x),
  )
  await Promise.all([source, settings, history, restore].map((d) => mkdir(d)))
  const apiKey = randomBytes(32).toString('hex')
  const secret = volumeSecret(join(settings, 'encryption.key'))
  const working = openStore(settings, history, secret)
  const db = new DatabaseSync(join(source, 'pascal.db'))
  try {
    db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE scenes(id TEXT, name TEXT); INSERT INTO scenes VALUES('a','Комната')",
    )
    await mkdir(join(source, 'pascal.db.artifacts'))
    await writeFile(join(source, 'pascal.db.artifacts', 'geometry'), 'mesh')
    working.save({ url: 'https://example.org/v1', model: 'test', apiKey })
    working.save({ url: 'https://speech.example/v1', model: 'stt', apiKey: 'voice-' + apiKey }, true)
    working.add('a', 'user', 'Построй стену')
    working.bind('a', 'session-1')
    assert.throws(
      () => working.candidate({ url: 'https://elsewhere.example', model: 'test', apiKey: '' }),
      /key_required/,
    )
    await snapshot(restore, source, settings, history)
    const copy = new DatabaseSync(join(restore, 'data', 'pascal.db'), { readOnly: true })
    assert.equal(copy.prepare('SELECT name FROM scenes').get().name, 'Комната')
    copy.close()
    assert.equal(
      await readFile(join(restore, 'data', 'pascal.db.artifacts', 'geometry'), 'utf8'),
      'mesh',
    )
    assert.equal((await readFile(join(restore, 'settings', 'settings.db'))).includes(apiKey), false)
    const recovered = openStore(
      join(restore, 'settings'),
      join(restore, 'history'),
      volumeSecret(join(restore, 'settings', 'encryption.key')),
    )
    assert.equal(recovered.credentials().apiKey, apiKey)
    assert.equal(recovered.credentials(true).apiKey, 'voice-' + apiKey)
    assert.equal(recovered.session('a'), 'session-1')
    assert.equal(recovered.messages('a')[0].text, 'Построй стену')
    recovered.close()
  } finally {
    working.close()
    db.close()
    await rm(root, { recursive: true, force: true })
  }
})
