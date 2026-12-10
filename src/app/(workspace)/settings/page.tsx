import { Suspense } from 'react'
import { cookies } from 'next/headers'
import { SettingsTabsWorkspace } from '@/components/settings/SettingsTabsWorkspace'
import { readAppEnv } from '@/config/env'
import { getDb } from '@/db/client'
import { listAuditLogs } from '@/modules/audit/service'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'
import { listMcpPats } from '@/modules/mcp/tokens'
import { listOAuthClientsAndGrants } from '@/modules/oauth/service'
import { listImportSessions } from '@/modules/portability'

export const dynamic = 'force-dynamic'

export default async function SettingsPage(props: {
  searchParams?: Promise<{ tab?: string }>
}) {
  const env = readAppEnv()
  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )

  if (!actor) return null

  const sp = (await props.searchParams) ?? {}
  const rawTab = sp.tab
  const initialTab =
    rawTab === 'export' || rawTab === 'security' || rawTab === 'mcp' ? rawTab : 'mcp'

  const [pats, oauth, importSessionRows, auditPage] = await Promise.all([
    listMcpPats(db, actor),
    listOAuthClientsAndGrants(db, actor),
    listImportSessions(db, actor, 15),
    listAuditLogs(db, actor, { limit: 30 }),
  ])

  const appOrigin = new URL(env.APP_URL).origin

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">工作台设置</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          管理 MCP / OAuth 2.1 接入凭证、本地 ↔ 云端无损迁移、个人归档导出及安全审计日志。
        </p>
      </div>

      <Suspense fallback={null}>
        <SettingsTabsWorkspace
          initialTab={initialTab}
          appOrigin={appOrigin}
          authMode={env.AUTH_MODE}
          storageDriver={env.STORAGE_DRIVER}
          exportThresholdMb={env.EXPORT_CLIENT_STREAM_THRESHOLD_MB}
          initialPats={pats.map((p) => ({
            ...p,
            lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
            revokedAt: p.revokedAt?.toISOString() ?? null,
            createdAt: p.createdAt.toISOString(),
          }))}
          initialClients={oauth.clients.map((c) => ({
            ...c,
            revokedAt: c.revokedAt?.toISOString() ?? null,
            createdAt: c.createdAt.toISOString(),
          }))}
          initialTokens={oauth.tokens.map((t) => ({
            ...t,
            accessExpiresAt: t.accessExpiresAt.toISOString(),
            revokedAt: t.revokedAt?.toISOString() ?? null,
            lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
            createdAt: t.createdAt.toISOString(),
          }))}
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
