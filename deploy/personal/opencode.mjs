import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

const tools = [
  'get_scene',
  'get_node',
  'query_scene',
  'create_room',
  'add_wall',
  'add_door',
  'add_window',
  'measure',
  'check_collisions',
  'set_zone',
  'place_items',
  'search_assets',
  'furnish_room',
  'paint',
  'undo',
  'redo',
  'design_brief',
]

export async function runOpenCode({
  provider,
  scene,
  version,
  probe,
  locale,
  prompt,
  store,
  signal,
  onText,
}) {
  const permissions = { '*': 'deny' }
  for (const tool of probe ? ['get_scene'] : tools) permissions['pascal_' + tool] = 'allow'
  const config = {
    enabled_providers: ['personal'],
    model: 'personal/' + provider.model,
    small_model: 'personal/' + provider.model,
    share: 'disabled',
    snapshot: false,
    provider: {
      personal: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Personal',
        options: { baseURL: provider.url, apiKey: '{env:PASCAL_PROVIDER_KEY}' },
        models: { [provider.model]: { name: provider.model, tool_call: true } },
      },
    },
    permission: permissions,
    agent: {
      architect: {
        mode: 'primary',
        permission: permissions,
        steps: probe ? 3 : 24,
        prompt:
          'Edit the bound Pascal scene using its tools. Inspect get_scene for level IDs. Dimensions are in metres. Report only verified changes. On a version conflict stop immediately. Answer in ' +
          (locale === 'en' ? 'English.' : 'Russian.'),
      },
    },
    mcp: {
      pascal: {
        type: 'remote',
        url: process.env.PASCAL_MCP_URL,
        oauth: false,
        headers: {
          Authorization: 'Bearer {env:PASCAL_MCP_HTTP_TOKEN}',
          ...(probe
            ? { 'x-pascal-probe': '1' }
            : { 'x-pascal-scene': scene, 'x-pascal-version': String(version) }),
        },
      },
    },
  }
  const port = Number(process.env.OPENCODE_LOOPBACK_PORT || 4097)
  const base = 'http://127.0.0.1:' + port
  const child = spawn(
    process.env.OPENCODE_BIN || 'opencode',
    ['serve', '--hostname', '127.0.0.1', '--port', String(port)],
    {
      cwd: process.env.OPENCODE_WORKSPACE || '/workspace',
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        ...(process.env.OPENCODE_CONFIG_ROOT ? { XDG_CONFIG_HOME: process.env.OPENCODE_CONFIG_ROOT } : {}),
        HOME: process.env.OPENCODE_HOME || '/history',
        OPENCODE_CONFIG_CONTENT: JSON.stringify(config),
        OPENCODE_DISABLE_AUTOUPDATE: 'true',
        OPENCODE_DISABLE_SHARE: 'true',
        OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
        OPENCODE_DISABLE_EXTERNAL_SKILLS: 'true',
        OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
        OPENCODE_DISABLE_LSP_DOWNLOAD: 'true',
        OPENCODE_DISABLE_MODELS_FETCH: 'true',
        PASCAL_PROVIDER_KEY: provider.apiKey,
        PASCAL_MCP_HTTP_TOKEN: process.env.PASCAL_MCP_HTTP_TOKEN,
      },
    },
  )
  const exited = once(child, 'exit').catch(() => {})
  const kill = () => child.kill('SIGTERM')
  signal.addEventListener('abort', kill, { once: true })
  const api = async (path, body) => {
    const res = await fetch(base + path, {
      signal,
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw Error('opencode_error')
    return res.json()
  }
  try {
    for (let i = 0; ; i++) {
      signal.throwIfAborted()
      if (child.exitCode !== null || child.signalCode || i === 200)
        throw Error('opencode_unavailable')
      try {
        if ((await api('/global/health')).healthy) break
      } catch {
        /* still booting */
      }
      await delay(125, undefined, { signal })
    }
    const status = await api('/mcp')
    if (status.pascal?.status !== 'connected')
      throw Error(probe ? 'mcp_unavailable' : 'scene_changed')
    let session = probe ? null : store.session(scene)
    if (!session) {
      session = (await api('/session', { title: probe ? 'Connection test' : scene })).id
      if (!session) throw Error('opencode_error')
      if (!probe) store.bind(scene, session)
    }
    const path = '/session/' + encodeURIComponent(session) + '/message'
    const snapshot = await api(path)
    const existing = new Set(snapshot.map((x) => x.info.id))
    let result,
      failure,
      finished = false
    const messages = []
    const receive = (entries) => {
      const current = entries.filter((x) => x.info.role === 'assistant' && !existing.has(x.info.id))
      messages.splice(0, messages.length, ...current)
      const output = current
        .flatMap((x) => x.parts.filter((p) => p.type === 'text').map((p) => p.text))
        .join('\n')
      if (output) onText(output)
    }
    const request = api(path, {
      agent: 'architect',
      model: { providerID: 'personal', modelID: provider.model },
      parts: [
        {
          type: 'text',
          text: probe ? 'Call pascal_get_scene exactly once. Then answer OK.' : prompt,
        },
      ],
    })
      .then(
        (value) => {
          result = value
        },
        (err) => {
          failure = err
        },
      )
      .finally(() => {
        finished = true
      })
    while (!finished) {
      await Promise.race([request, delay(350, undefined, { signal })])
      if (!finished) receive(await api(path))
    }
    if (failure) throw failure
    receive(await api(path))
    const err = result?.info?.error || messages.find((x) => x.info.error)?.info.error
    if (err) {
      const detail = JSON.stringify(err)
      throw Error(
        /401|403|api.?key|authentication/i.test(detail) ? 'invalid_key' : 'provider_error',
      )
    }
    const called = messages.flatMap((x) => x.parts).filter((p) => p.type === 'tool')
    if (called.some((p) => /live_sync_version_conflict/.test(JSON.stringify(p.state))))
      throw Error('scene_changed')
    if (
      probe &&
      !called.some(
        (p) =>
          p.tool === 'pascal_get_scene' &&
          p.state?.status === 'completed' &&
          /rootNodeIds/.test(JSON.stringify(p.state.output)),
      )
    )
      throw Error('no_tool_call')
    if (!result?.info || (!probe && !messages.length)) throw Error('provider_error')
  } finally {
    signal.removeEventListener('abort', kill)
    kill()
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000)
    await exited
    clearTimeout(timer)
  }
}
