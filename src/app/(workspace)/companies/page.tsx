import { cookies } from 'next/headers'
import { CompaniesWorkspace } from '@/components/companies/CompaniesWorkspace'
import { getDb } from '@/db/client'
import { listCompanies } from '@/modules/applications/service'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

export default async function CompaniesPage() {
  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )
  if (!actor) return null

  const { items } = await listCompanies(db, actor, { limit: 50 })

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">公司档案</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          集中沉淀目标公司的背景调研、业务线信息与历次投递记录。
        </p>
      </div>
      <CompaniesWorkspace
        initialCompanies={items.map((c) => ({
          id: c.id,
          name: c.name,
          industry: c.industry,
          size: c.size,
          city: c.city,
          website: c.website,
          tags: c.tags,
          notesMd: c.notesMd,
          version: c.version,
          updatedAt: c.updatedAt.toISOString(),
        }))}
      />
    </div>
  )
}
