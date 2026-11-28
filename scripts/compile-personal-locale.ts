// The personal distribution maintains a Russian catalog independently of upstream's reviewed packs.
import { readFileSync, writeFileSync } from 'node:fs'
import { createCompiledCatalog } from '@lingui/cli/api'
import { parsePo } from 'pofile-ts'

const dir = 'packages/editor/src/i18n/locales'
const english = parsePo(readFileSync(dir + '/en/messages.po', 'utf8'))
const russian = parsePo(readFileSync(dir + '/ru/messages.po', 'utf8'))
const strings = Object.fromEntries(russian.items.map((item) => [item.msgid, item.msgstr[0]!]))
for (const item of english.items) {
  if (!strings[item.msgid]) throw Error('Missing Russian translation: ' + item.msgid)
}
const result = createCompiledCatalog('ru', strings, {
  namespace: 'ts',
  outputPrefix: '/*eslint-disable*/',
  strict: true,
})
if (result.errors.length) throw Error(JSON.stringify(result.errors))
writeFileSync(dir + '/ru/messages.ts', result.source)
