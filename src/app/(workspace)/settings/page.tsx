import { Suspense } from 'react'
import { SettingsTabsWorkspace } from '@/components/settings/SettingsTabsWorkspace'
import { getLocalDataPaths } from '@/config/data-dir'
import { readAppEnv } from '@/config/env'
import { getActiveRuntimeBridge, getDb } from '@/db/client'
import { listAuditLogs } from '@/modules/audit/service'
import { resolveLocalOwnerActor } from '@/modules/auth/service'
import { listImportSessions } from '@/modules/portability'

export const dynamic = 'force-dynamic'

export default async function SettingsPage(props: {
  searchParams?: Promise<{ tab?: string }>
}) {
  const env = readAppEnv()
  const db = await getDb()
  const actor = await resolveLocalOwnerActor(db)

  const sp = (await props.searchParams) ?? {}
  const rawTab = sp.tab
  const initialTab =
    rawTab === 'export' || rawTab === 'security' || rawTab === 'mcp' ? rawTab : 'mcp'

  const [importSessionRows, auditPage] = await Promise.all([
    listImportSessions(db, actor, 15),
    listAuditLogs(db, actor, { limit: 30 }),
  ])
  const bridgeActive = Boolean(await getActiveRuntimeBridge())
  const localDataPaths = getLocalDataPaths()

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">工作台设置</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          管理本地 stdio MCP 接入、本地 ↔ 本地无损迁移、个人归档导出及安全审计日志。
        </p>
      </div>

      <Suspense fallback={null}>
        <SettingsTabsWorkspace
          initialTab={initialTab}
          dataDir={localDataPaths.rootDir}
          bridgeActive={bridgeActive}
          localIngestDirs={[...env.LOCAL_INGEST_ALLOWED_DIRS_LIST]}
          initialImportSessions={importSessionRows.map((s) => ({
            ...s,
            createdAt: s.createdAt.toISOString(),
            updatedAt: s.updatedAt.toISOString(),
          }))}
          initialAuditLogs={auditPage.items.map((log) => ({
            ...log,
            createdAt: log.createdAt.toISOString(),
          }))}
          initialAuditNextCursor={auditPage.nextCursor}
        />
      </Suspense>
    </div>
  )
}
