import { Suspense } from 'react'
import { listAuditLogs } from '@daydock/core/modules/audit/service'
import { listImportSessions } from '@daydock/core/modules/portability'
import { SettingsTabsWorkspace } from '@daydock/ui/components/settings/SettingsTabsWorkspace'
import { McpSettingsPanel } from '@/components/settings/McpSettingsPanel'
import { PortabilitySettingsPanel } from '@/components/settings/PortabilitySettingsPanel'
import { SecurityAuditPanel } from '@/components/settings/SecurityAuditPanel'
import { getLocalDataPaths } from '@/config/data-dir'
import { readAppEnv } from '@/config/env'
import { getActiveRuntimeBridge, getDb } from '@/db/client'
import { resolvePageActor } from '@/runtime/page-actor'

export const dynamic = 'force-dynamic'

export default async function SettingsPage(props: {
  searchParams?: Promise<{ tab?: string }>
}) {
  const env = readAppEnv()
  const db = await getDb()
  const actor = await resolvePageActor(db)
  if (!actor) return null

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
          mcpTabLabel="本地 MCP 接入"
          mcpPanel={
            <McpSettingsPanel
              dataDir={localDataPaths.rootDir}
              bridgeActive={bridgeActive}
              localIngestDirs={[...env.LOCAL_INGEST_ALLOWED_DIRS_LIST]}
            />
          }
          exportPanel={
            <PortabilitySettingsPanel
              initialSessions={importSessionRows.map((s) => ({
                ...s,
                createdAt: s.createdAt.toISOString(),
                updatedAt: s.updatedAt.toISOString(),
              }))}
            />
          }
          securityPanel={
            <SecurityAuditPanel
              initialLogs={auditPage.items.map((log) => ({
                ...log,
                createdAt: log.createdAt.toISOString(),
              }))}
              initialNextCursor={auditPage.nextCursor}
            />
          }
        />
      </Suspense>
    </div>
  )
}
