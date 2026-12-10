import { cookies } from 'next/headers'
import { McpSettingsPanel } from '@/components/settings/McpSettingsPanel'
import { readAppEnv } from '@/config/env'
import { getDb } from '@/db/client'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'
import { listMcpPats } from '@/modules/mcp/tokens'
import { listOAuthClientsAndGrants } from '@/modules/oauth/service'

export const dynamic = 'force-dynamic'

export default async function SettingsPage() {
  const env = readAppEnv()
  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )

  if (!actor) return null

  const [pats, oauth] = await Promise.all([
    listMcpPats(db, actor),
    listOAuthClientsAndGrants(db, actor),
  ])

  const appOrigin = new URL(env.APP_URL).origin

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">设置与 MCP 接入</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          管理外部 AI Agent 的静态密钥与 OAuth 2.1 授权会话。
        </p>
      </div>

      <McpSettingsPanel
        appOrigin={appOrigin}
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
      />
    </div>
  )
}
