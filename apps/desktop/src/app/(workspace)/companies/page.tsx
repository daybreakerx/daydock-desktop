import { CompaniesWorkspace } from '@daydock/ui/components/companies/CompaniesWorkspace'
import { getDb } from '@/db/client'
import { listCompanies } from '@daydock/core/modules/applications/service'
import { resolvePageActor } from '@/runtime/page-actor'

export const dynamic = 'force-dynamic'

export default async function CompaniesPage() {
  const db = await getDb()
  const actor = await resolvePageActor(db)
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
