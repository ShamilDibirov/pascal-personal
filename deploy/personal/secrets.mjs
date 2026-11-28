import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// A named volume survives a container replacement. link() publishes a complete secret exclusively.
export function volumeSecret(file) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  if (!existsSync(file)) {
    const tmp = file + '.' + randomUUID()
    writeFileSync(tmp, randomBytes(32).toString('hex'), { mode: 0o600 })
    try {
      linkSync(tmp, file)
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
    } finally {
      unlinkSync(tmp)
    }
  }
  const value = readFileSync(file, 'utf8').trim()
  if (!/^[0-9a-f]{64}$/i.test(value)) throw Error('invalid_service_secret')
  return value
}
