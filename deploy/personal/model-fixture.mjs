import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'

export function createFixture(key) {
  return createServer(async (req, res) => {
  if (req.url === '/speech/v1/audio/transcriptions') {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const data = await new Response(Buffer.concat(chunks), {
      headers: { 'content-type': req.headers['content-type'] },
    }).formData()
    if (
      req.headers.authorization !== 'Bearer speech-' + key ||
      data.get('model') !== 'voice-fixture' ||
      !data.get('file')?.size
    ) {
      return res.writeHead(400).end()
    }
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ text: 'Создай комнату 4 × 5 м и добавь дверь' }))
  }
  let buf = ''
  for await (const chunk of req) buf += chunk
  if (req.headers.authorization !== 'Bearer ' + key)
    return res.writeHead(401).end('{"error":{"message":"invalid API key"}}')
  const data = JSON.parse(buf)
  const msgs = data.messages
  const calls = msgs.filter((m) => m.role === 'assistant').flatMap((m) => m.tool_calls || [])
  const last = calls.at(-1)?.function?.name
  const previous = JSON.stringify(msgs.filter((m) => m.role === 'tool').at(-1)?.content || '')
  const probe = JSON.stringify(msgs).includes('exactly once')
  let tool, args
  if (data.tools?.length) {
    assert(
      !data.tools.some((t) =>
        ['bash', 'read', 'write', 'edit', 'pascal_load_scene'].includes(t.function.name),
      ),
    )
    if (!last) {
      tool = 'pascal_get_scene'
      args = {}
    } else if (!probe && last === 'pascal_get_scene') {
      tool = 'pascal_create_room'
      args = {
        levelId: previous.match(/level_[\w-]+/)?.[0],
        name: 'Smoke room',
        polygon: [
          [0, 0],
          [4, 0],
          [4, 5],
          [0, 5],
        ],
      }
    } else if (!probe && last === 'pascal_create_room') {
      tool = 'pascal_add_door'
      args = { wallId: previous.match(/wall_[\w-]+/)?.[0], t: 0.5 }
    }
  }
  const delta = tool
    ? {
        tool_calls: [
          {
            index: 0,
            id: 'call_' + randomUUID(),
            type: 'function',
            function: { name: tool, arguments: JSON.stringify(args) },
          },
        ],
      }
    : { content: 'OK' }
  const item = (d, reason) => ({
    id: 'fixture',
    created: 123,
    model: data.model,
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta: d, finish_reason: reason }],
  })
  if (!data.stream)
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(
        JSON.stringify({
          ...item({}, 'stop'),
          choices: [
            { index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' },
          ],
        }),
      )
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const packet of [
    item({ role: 'assistant', ...delta }, null),
    item({}, tool ? 'tool_calls' : 'stop'),
  ])
    res.write('data: ' + JSON.stringify(packet) + '\n\n')
  res.end('data: [DONE]\n\n')
})
}
