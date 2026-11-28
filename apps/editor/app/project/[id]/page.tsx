import type { SceneGraph } from '@pascal-app/editor'
import Link from 'next/link'
import { AppCard, PRIMARY_PILL } from '@/components/app-shell'
import { SceneLoader, type SceneMeta } from '@/components/scene-loader'
import { getSceneOperations } from '@/lib/scene-store-server'
import { requestLanguage } from '@/lib/personal-server-language'
import { translatePersonal } from '@/lib/personal-language'
import { cn } from '@/lib/utils'

export const dynamic = 'force-dynamic'

interface SceneWithGraph extends SceneMeta {
  graph: SceneGraph
}

async function fetchScene(id: string): Promise<SceneWithGraph | null> {
  const operations = await getSceneOperations()
  return (await operations.loadStoredScene(id)) as SceneWithGraph | null
}

export default async function ScenePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const scene = await fetchScene(id)

  if (!scene) {
    const t = translatePersonal(await requestLanguage())
    return (
      <AppCard>
        <h1 className="mt-6 font-semibold text-lg">{t('Project not found')}</h1>
        <p className="mt-1 text-muted-foreground text-sm">
          <code className="font-mono">{id}</code>
        </p>
        <Link className={cn(PRIMARY_PILL, 'mt-5')} href="/">
          {t('All projects')}
        </Link>
      </AppCard>
    )
  }

  const { graph, ...meta } = scene
  return (
    <SceneLoader
      assistantEnabled={Boolean(process.env.ASSISTANT_URL)}
      initialScene={graph}
      meta={meta}
    />
  )
}
