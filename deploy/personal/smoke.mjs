// Run with the built MCP package and the pinned opencode binary. Uses only temporary databases.
import { createFixture } from './model-fixture.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createSceneStore } from '@pascal-app/mcp/storage'
import { randomBytes } from 'node:crypto'

const dir = mkdtempSync(join(tmpdir(), 'pascal-integration-'))
const procs = []
const key = randomBytes(24).toString('hex')
const fixture = createFixture(key)
async function port() {
  const s = createServer().listen(0, '127.0.0.1')
  await once(s, 'listening')
  const p = s.address().port
  await new Promise((r) => s.close(r))
  return p
}
const mcpPort = await port(),
  agentPort = await port()
const env = {
  ...process.env,
  PASCAL_DATA_DIR: join(dir, 'scene'),
  PASCAL_PROJECT_MCP: '1',
  PASCAL_INSTANCE_ID: 'smoke',
  ASSISTANT_TOKEN: key,
  SETTINGS_KEY: randomBytes(32).toString('hex'),
  PASCAL_MCP_HTTP_TOKEN: key,
  PASCAL_MCP_URL: 'http://127.0.0.1:' + mcpPort + '/mcp',
  HISTORY_DIR: join(dir, 'history'),
  SETTINGS_DIR: join(dir, 'settings'),
  OPENCODE_HOME: join(dir, 'history'),
  OPENCODE_WORKSPACE: join(dir, 'workspace'),
  OPENCODE_LOOPBACK_PORT: String(await port()),
  PORT: String(agentPort),
  BIND_HOST: '127.0.0.1',
}
mkdirSync(env.OPENCODE_WORKSPACE)
const base = 'http://127.0.0.1:' + agentPort
const auth = { authorization: 'Bearer ' + key, 'content-type': 'application/json' }
const post = async (path, body) =>
  (
    await fetch(base + '/' + path, { method: 'POST', headers: auth, body: JSON.stringify(body) })
  ).text()
async function ready(url) {
  for (let i = 0; i < 150; i++) {
    if (
      await fetch(url, { headers: auth }).then(
        (r) => r.ok,
        () => false,
      )
    )
      return
    await wait(100)
  }
  throw Error('Service failed to start: ' + url)
}
try {
  fixture.listen(0, '127.0.0.1')
  await once(fixture, 'listening')
  const store = await createSceneStore(env)
  const scenes = await Promise.all(
    ['A', 'B'].map((name) => store.save({ name, graph: { nodes: {}, rootNodeIds: [] } })),
  )
  for (const args of [
    ['packages/mcp/dist/bin/pascal-mcp.js', '--http', '--port', String(mcpPort)],
    ['deploy/personal/server.mjs'],
  ]) {
    procs.push(spawn(process.execPath, args, { env, stdio: 'inherit' }))
  }
  await Promise.all([ready(base + '/health'), ready('http://127.0.0.1:' + mcpPort + '/health')])
  const settings = {
    url: 'http://127.0.0.1:' + fixture.address().port + '/v1',
    model: 'fixture',
    apiKey: key,
  }
  assert.match(await post('test', settings), /"done":true/)
  assert.match(await post('settings', settings), /"hasKey":true/)
  assert.equal(
    (await fetch(base + '/settings', { headers: auth }).then((r) => r.text())).includes(key),
    false,
  )
  const chat = await post('chat', {
    scene: scenes[0].id,
    version: scenes[0].version,
    prompt: 'Создай комнату 4 × 5 м и добавь дверь',
    locale: 'ru',
  })
  assert.match(chat, /"done":true/)
  const saved = await store.load(scenes[0].id)
  const nodes = Object.values(saved.graph.nodes)
  const walls = nodes.filter((n) => n.type === 'wall')
  assert.deepEqual(
    walls.map((w) => Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1])).sort(),
    [4, 4, 5, 5],
  )
  assert.equal(nodes.filter((n) => n.type === 'door').length, 1)
  assert.equal((await store.load(scenes[1].id)).version, scenes[1].version)
  assert.match(
    await post('chat', {
      scene: scenes[0].id,
      version: scenes[0].version,
      prompt: 'stale',
      locale: 'en',
    }),
    /scene_changed/,
  )
  assert.match(await post('test', { ...settings, apiKey: 'wrong' }), /invalid_key/)
  if (process.env.PASCAL_BROWSER_SMOKE === '1') {
    const { checkBrowser } = await import('./browser-smoke.mjs')
    await checkBrowser({ settings, env, workerURL: base, port: await port(), ready })
  }
  console.log(
    'PASS: real OpenCode and MCP, probe, 4 × 5 room + door, isolation, version conflict, invalid key.',
  )
} finally {
  for (const proc of procs) proc.kill()
  await Promise.all(procs.map((p) => (p.exitCode !== null ? null : once(p, 'exit'))))
  await new Promise((r) => fixture.close(r))
  rmSync(dir, { recursive: true, force: true })
}
