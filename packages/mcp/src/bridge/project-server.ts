import { randomUUID } from 'node:crypto'
import { captureRegistryVersions, effectIds, openDetachedScene } from '@pascal-app/core/runtime'
import type { IncomingMessage } from 'node:http'
import { createPascalMcpServer } from '../server'
import type { SceneStore } from '../storage/types'
import { SceneBridge } from './scene-bridge'

// Scene lifecycle and arbitrary code tools must never be selectable by the model.
const projectTools = new Set([
  'design_brief',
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
])

export async function createProjectServer(store: SceneStore, request: IncomingMessage) {
  const id = request.headers['x-pascal-scene']
  const probe = request.headers['x-pascal-probe'] === '1'
  const runtime = openDetachedScene(
    { nodes: {}, rootNodeIds: [], collections: {}, materials: {}, installedPlugins: [] },
    {
      base: { kind: 'authority', seq: 0 },
      context: {
        activeLevelId: null,
        selection: [],
        units: 'metric',
        catalogVersion: 'local',
        registryVersions: captureRegistryVersions(),
      },
      ids: effectIds(randomUUID()),
    },
  )
  const bridge = new SceneBridge({ runtime })
  if (probe) {
    bridge.loadDefault()
  } else {
    if (typeof id !== 'string' || !id) throw new Error('scene_required')
    const saved = await store.load(id)
    if (!saved || String(saved.version) !== request.headers['x-pascal-version']) {
      throw new Error('scene_version_conflict')
    }
    if (Object.keys(saved.graph.nodes).length) bridge.loadJSON(saved.graph)
    else bridge.loadDefault()
    bridge.setActiveScene(saved)
  }
  bridge.clearHistory()
  return createPascalMcpServer({
    bridge,
    store: probe ? undefined : store,
    executeTool: async ({ name, execute }) => {
      if (!(probe ? name === 'get_scene' : projectTools.has(name))) {
        throw new Error('tool_not_permitted')
      }
      return execute()
    },
  })
}
