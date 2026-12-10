import { cookies } from 'next/headers'
import { ApplicationsWorkspace } from '@/components/applications/ApplicationsWorkspace'
import { getDb } from '@/db/client'
import { listApplications, listCompanies } from '@/modules/applications/service'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

export default async function ApplicationsPage() {
  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )
  if (!actor) return null

  const [appsPage, companiesPage] = await Promise.all([
    listApplications(db, actor, { limit: 50 }),
    listCompanies(db, actor, { limit: 50 }),
  ])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">投递追踪</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          管理所有岗位投递、JD、沟通日志、笔试记录、面试轮次与原始录音。
        </p>
      </div>
      <ApplicationsWorkspace
        initialApplications={appsPage.items.map((a) => ({
          id: a.id,
          companyId: a.companyId,
          companyName: a.companyName,
          roleTitle: a.roleTitle,
          status: a.status,
          channel: a.channel,
          salaryRange: a.salaryRange,
          appliedAt: a.appliedAt ? a.appliedAt.toISOString() : null,
          jdCharCount: a.jdRawMd.length,
          version: a.version,
          updatedAt: a.updatedAt.toISOString(),
        }))}
        initialCompanies={companiesPage.items.map((c) => ({ id: c.id, name: c.name }))}
      />
    </div>
  )
}
