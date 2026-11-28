// Run with the built MCP package and the pinned opencode binary. Uses only temporary databases.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createSceneStore } from '@pascal-app/mcp/storage'
import { randomBytes, randomUUID } from 'node:crypto'

const dir = mkdtempSync(join(tmpdir(), 'pascal-integration-'))
const procs = []
const key = randomBytes(24).toString('hex')
const fixture = createServer(async (req, res) => {
  let buf = ''
  for await (const chunk of req) buf += chunk
  if (req.headers.authorization !== 'Bearer ' + key) return res.writeHead(401).end('{"error":{"message":"invalid API key"}}')
  const data = JSON.parse(buf)
  const msgs = data.messages
  const calls = msgs.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || [])
  const last = calls.at(-1)?.function?.name
  const previous = JSON.stringify(msgs.filter(m => m.role === 'tool').at(-1)?.content || '')
  const probe = JSON.stringify(msgs).includes('exactly once')
  let tool, args
  if (data.tools?.length) {
    assert(!data.tools.some(t => ['bash','read','write','edit','pascal_load_scene'].includes(t.function.name)))
    if (!last) { tool = 'pascal_get_scene'; args = {} }
    else if (!probe && last === 'pascal_get_scene') {
      tool = 'pascal_create_room'; args = { levelId: previous.match(/level_[\w-]+/)?.[0], name: 'Smoke room', polygon: [[0,0],[4,0],[4,5],[0,5]] }
    } else if (!probe && last === 'pascal_create_room') {
      tool = 'pascal_add_door'; args = { wallId: previous.match(/wall_[\w-]+/)?.[0], t: 0.5 }
    }
  }
  const delta = tool ? { tool_calls: [{ index: 0, id: 'call_' + randomUUID(), type: 'function', function: { name: tool, arguments: JSON.stringify(args) } }] } : { content: 'OK' }
  const item = (d, reason) => ({ id: 'fixture', created: 123, model: data.model, object: 'chat.completion.chunk', choices: [{ index: 0, delta: d, finish_reason: reason }] })
  if (!data.stream) return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({ ...item({},'stop'), choices:[{index:0,message:{role:'assistant',content:'OK'},finish_reason:'stop'}] }))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const packet of [item({role:'assistant', ...delta},null), item({}, tool ? 'tool_calls' : 'stop')]) res.write('data: ' + JSON.stringify(packet) + '\n\n')
  res.end('data: [DONE]\n\n')
})
async function port() {
  const s = createServer().listen(0,'127.0.0.1'); await once(s,'listening'); const p = s.address().port; await new Promise(r=>s.close(r)); return p
}
const mcpPort = await port(), agentPort = await port()
const env = { ...process.env, PASCAL_DATA_DIR: join(dir,'scene'), PASCAL_PROJECT_MCP: '1', PASCAL_INSTANCE_ID: 'smoke',
  ASSISTANT_TOKEN: key, SETTINGS_KEY: randomBytes(32).toString('hex'), PASCAL_MCP_HTTP_TOKEN: key,
  PASCAL_MCP_URL: 'http://127.0.0.1:' + mcpPort + '/mcp', HISTORY_DIR: join(dir,'history'),
  SETTINGS_DIR: join(dir,'settings'), OPENCODE_HOME: join(dir,'history'), OPENCODE_WORKSPACE: join(dir,'workspace'),
  OPENCODE_LOOPBACK_PORT: String(await port()), PORT: String(agentPort), BIND_HOST: '127.0.0.1' }
mkdirSync(env.OPENCODE_WORKSPACE)
const base = 'http://127.0.0.1:' + agentPort
const auth = { authorization: 'Bearer ' + key, 'content-type':'application/json' }
const post = async (path, body) => (await fetch(base+'/'+path,{method:'POST',headers:auth,body:JSON.stringify(body)})).text()
async function ready(url) {
  for(let i=0;i<150;i++) {
    if(await fetch(url,{headers:auth}).then(r=>r.ok,()=>false)) return
    await wait(100)
  }
  throw Error('Service failed to start: '+url)
}
try {
  fixture.listen(0,'127.0.0.1'); await once(fixture,'listening')
  const store = await createSceneStore(env)
  const scenes = await Promise.all(['A','B'].map(name=>store.save({name,graph:{nodes:{},rootNodeIds:[]}})))
  for(const args of [['packages/mcp/dist/bin/pascal-mcp.js','--http','--port',String(mcpPort)],['deploy/personal/server.mjs']]) {
    procs.push(spawn(process.execPath,args,{env,stdio:'inherit'}))
  }
  await Promise.all([ready(base+'/health'),ready('http://127.0.0.1:'+mcpPort+'/health')])
  const settings = { url:'http://127.0.0.1:'+fixture.address().port+'/v1',model:'fixture',apiKey:key }
  assert.match(await post('test', settings), /"done":true/)
  assert.match(await post('settings', settings), /"hasKey":true/)
  assert.equal((await fetch(base+'/settings',{headers:auth}).then(r=>r.text())).includes(key), false)
  const chat = await post('chat',{scene:scenes[0].id,version:scenes[0].version,prompt:'Создай комнату 4 × 5 м и добавь дверь',locale:'ru'})
  assert.match(chat, /"done":true/)
  const saved = await store.load(scenes[0].id)
  const nodes = Object.values(saved.graph.nodes)
  const walls = nodes.filter(n=>n.type==='wall')
  assert.deepEqual(walls.map(w=>Math.hypot(w.end[0]-w.start[0],w.end[1]-w.start[1])).sort(),[4,4,5,5])
  assert.equal(nodes.filter(n=>n.type==='door').length,1)
  assert.equal((await store.load(scenes[1].id)).version,scenes[1].version)
  assert.match(await post('chat',{scene:scenes[0].id,version:scenes[0].version,prompt:'stale',locale:'en'}),/scene_changed/)
  assert.match(await post('test',{...settings,apiKey:'wrong'}),/invalid_key/)
  console.log('PASS: real OpenCode and MCP, probe, 4 × 5 room + door, isolation, version conflict, invalid key.')
} finally {
  for (const proc of procs) proc.kill()
  await Promise.all(procs.map(p=>p.exitCode!==null?null:once(p,'exit')))
  await new Promise(r=>fixture.close(r))
  rmSync(dir,{recursive:true,force:true})
}
