import { timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { openStore } from './store.mjs'
import { runOpenCode } from './opencode.mjs'

import { volumeSecret } from './secrets.mjs'
import { audioLimit, transcribe } from './transcription.mjs'
import { scheduleBackups } from './backup.mjs'

const settingsDir = process.env.SETTINGS_DIR || '/settings'
const historyDir = process.env.HISTORY_DIR || '/history'
const token = process.env.ASSISTANT_TOKEN || volumeSecret('/run/assistant-auth/token')
process.env.PASCAL_MCP_HTTP_TOKEN ||= volumeSecret('/run/mcp-auth/token')
if (!token) throw Error('assistant_token_required')
const store = openStore(
  settingsDir,
  historyDir,
  process.env.SETTINGS_KEY || volumeSecret(settingsDir + '/encryption.key'),
)
let active = null
let backingUp = false
scheduleBackups({
  settings: settingsDir,
  history: historyDir,
  busy: () => Boolean(active) || backingUp,
  lock: () => {
    backingUp = true
  },
  unlock: () => {
    backingUp = false
  },
})
const codes = new Set([
  'invalid_key',
  'key_required',
  'invalid_settings',
  'not_configured',
  'speech_not_configured',
  'invalid_recording',
  'transcription_failed',
  'recording_too_large',
  'no_speech',
  'transcription_endpoint',
  'no_tool_call',
  'scene_changed',
  'provider_error',
  'opencode_error',
  'opencode_unavailable',
  'mcp_unavailable',
])
const safeError = (err) => (codes.has(err.message) ? err.message : 'service_error')

const server = createServer(async (req, res) => {
  const json = (status, value) =>
    res
      .writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      .end(JSON.stringify(value))
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname === '/health') return json(200, { ok: true })
  const supplied = Buffer.from(req.headers.authorization || '')
  const expected = Buffer.from('Bearer ' + token)
  if (expected.length !== supplied.length || !timingSafeEqual(supplied, expected))
    return json(401, {})
  try {
    const speechSettings = url.pathname === '/speech'
    if (req.method === 'GET' && (url.pathname === '/settings' || speechSettings))
      return json(200, store.publicSettings(speechSettings))
    if (req.method === 'GET' && url.pathname === '/history') {
      const scene = url.searchParams.get('scene')
      return json(200, { messages: store.messages(scene), busy: active?.scene === scene })
    }
    if (req.method !== 'POST') return json(405, {})
    const audio = url.pathname === '/transcribe'
    const limit = audio ? audioLimit : 32768
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > limit)
        return json(413, { error: audio ? 'recording_too_large' : 'invalid_request' })
      chunks.push(chunk)
    }
    if (audio) {
      const cancel = new AbortController()
      res.on('close', () => {
        if (!res.writableEnded) cancel.abort()
      })
      try {
        const text = await transcribe(
          store.credentials(true),
          Buffer.concat(chunks),
          req.headers['content-type'] || '',
          cancel.signal,
        )
        return json(200, { text })
      } catch (err) {
        const code = err.name === 'TimeoutError' ? 'timeout' : safeError(err)
        return json(400, { error: code })
      }
    }
    let data
    try {
      data = JSON.parse(Buffer.concat(chunks).toString())
    } catch {
      return json(400, {})
    }
    if (!data || typeof data !== 'object') return json(400, {})
    if (url.pathname === '/stop') {
      if (active?.scene === data.scene && active) active.controller.abort()
      return json(200, {})
    }
    if (active || backingUp) return json(409, { error: 'busy' })
    if (url.pathname === '/settings' || speechSettings) {
      store.save(store.candidate(data, speechSettings), speechSettings)
      return json(200, store.publicSettings(speechSettings))
    }
    const probe = url.pathname === '/test'
    if (!probe && url.pathname !== '/chat') return json(404, {})
    if (
      !probe &&
      (typeof data.scene !== 'string' ||
        !data.scene ||
        !Number.isSafeInteger(data.version) ||
        typeof data.prompt !== 'string' ||
        !data.prompt.trim() ||
        data.prompt.length > 16000)
    )
      return json(400, { error: 'invalid_request' })
    const provider = probe ? store.candidate(data) : store.credentials()
    const controller = new AbortController()
    active = { scene: probe ? null : data.scene, controller }
    const deadline = setTimeout(() => controller.abort('timeout'), probe ? 90000 : 300000)
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    let messageId,
      previous = ''
    try {
      res.writeHead(200, {
        'content-type': 'application/x-ndjson',
        'cache-control': 'no-store',
        'x-accel-buffering': 'no',
      })
      res.flushHeaders()
      if (!probe) {
        store.add(data.scene, 'user', data.prompt)
        messageId = store.add(data.scene, 'assistant', '')
      }
      await runOpenCode({
        provider,
        scene: data.scene,
        version: data.version,
        probe,
        locale: data.locale,
        prompt: data.prompt,
        store,
        signal: controller.signal,
        onText(text) {
          if (previous === text || probe) return
          previous = text
          store.update(messageId, text)
          res.write(JSON.stringify({ text }) + '\n')
        },
      })
      res.end('{"done":true}\n')
    } catch (err) {
      const error = controller.signal.aborted
        ? controller.signal.reason === 'timeout'
          ? 'timeout'
          : 'stopped'
        : safeError(err)
      if (messageId) store.add(data.scene, 'status', error)
      res.end(JSON.stringify({ error }) + '\n')
    } finally {
      clearTimeout(deadline)
      active = null
    }
  } catch (err) {
    json(400, { error: err instanceof TypeError ? 'invalid_settings' : safeError(err) })
  }
})
server.listen(Number(process.env.PORT || 4096), process.env.BIND_HOST || '0.0.0.0')
