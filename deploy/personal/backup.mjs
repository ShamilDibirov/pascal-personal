import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { backup, DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'

const run = promisify(execFile)
export async function copyTree(source, target, skip = []) {
  await mkdir(target, { recursive: true, mode: 0o700 })
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (skip.includes(entry.name)) continue
    const from = join(source, entry.name),
      to = join(target, entry.name)
    if (entry.isDirectory()) await copyTree(from, to)
    else if (entry.isFile() && entry.name.endsWith('.db')) {
      const database = new DatabaseSync(from, { readOnly: true })
      try {
        await backup(database, to)
      } finally {
        database.close()
      }
    } else if (entry.isFile() && !/\.db-(wal|shm|journal)$/.test(entry.name)) {
      await cp(from, to)
    }
  }
}

// Take the SQLite snapshot before copying the immutable geometry blobs it references.
export async function snapshot(stage, dataDir, settingsDir, historyDir) {
  const target = join(stage, 'data')
  await mkdir(target)
  const db = new DatabaseSync(join(dataDir, 'pascal.db'), { readOnly: true })
  try {
    await backup(db, join(target, 'pascal.db'))
  } finally {
    db.close()
  }
  for (const entry of await readdir(dataDir, { withFileTypes: true })) {
    if (entry.name.startsWith('pascal.db-') || entry.name === 'pascal.db') continue
    if (entry.isDirectory()) await copyTree(join(dataDir, entry.name), join(target, entry.name))
    else if (entry.isFile()) await cp(join(dataDir, entry.name), join(target, entry.name))
  }
  await copyTree(settingsDir, join(stage, 'settings'))
  await copyTree(historyDir, join(stage, 'history'), ['.cache'])
}

export function scheduleBackups({ busy, lock, unlock, settings, history }) {
  if (!process.env.RESTIC_REPOSITORY) return
  const stamp = join(settings, 'last-backup')
  let checking = false
  const tick = async () => {
    if (checking || busy()) return
    checking = true
    let dir,
      locked = false
    try {
      const last = Number(await readFile(stamp, 'utf8').catch(() => 0))
      if (Date.now() - last < 86400000 || busy()) return
      lock()
      locked = true
      dir = await mkdtemp(join(tmpdir(), 'pascal-snapshot-'))
      await snapshot(dir, '/backup-source', settings, history)
      unlock()
      locked = false
      // The repository must already exist. Its password stays with the operator.
      await run(
        'restic',
        [
          'backup',
          '--host',
          'pascal-personal',
          '--tag',
          'pascal-personal',
          'data',
          'settings',
          'history',
        ],
        { cwd: dir },
      )
      await writeFile(stamp, String(Date.now()), { mode: 0o600 })
      console.info('Pascal backup completed')
    } catch {
      console.error(
        'Pascal backup failed; check the restic destination, password and free disk space',
      )
    } finally {
      if (locked) unlock()
      try {
        if (dir) await rm(dir, { recursive: true, force: true })
      } finally {
        checking = false
      }
    }
  }
  setInterval(tick, 5 * 60000).unref()
}
