import { PrepListWorkspace } from '@daydock/ui/components/prep/PrepListWorkspace'
import { getDb } from '@/db/client'
import { listApplications, listCompanies } from '@daydock/core/modules/applications/service'
import { resolvePageActor } from '@/runtime/page-actor'
import { listPrepMaterials } from '@daydock/core/modules/prep/service'

export const dynamic = 'force-dynamic'

export default async function PrepPage() {
  const db = await getDb()
  const actor = await resolvePageActor(db)
  if (!actor) return null

  const [prepPage, companiesPage, appsPage] = await Promise.all([
    listPrepMaterials(db, actor, { includeArchived: false, limit: 50 }),
    listCompanies(db, actor, { includeArchived: false, limit: 50 }),
    listApplications(db, actor, { includeArchived: false, limit: 50 }),
  ])

  return (
    <PrepListWorkspace
      initialItems={prepPage.items.map((item) => ({
        id: item.id,
        scope: item.scope,
        applicationId: item.applicationId,
        companyId: item.companyId,
        companyName: item.companyName,
        applicationRoleTitle: item.applicationRoleTitle,
        title: item.title,
        kind: item.kind,
        contentCharCount: item.contentCharCount,
        contentPreview: item.contentPreview,
        generatedByAgent: item.generatedByAgent,
        tags: item.tags,
        version: item.version,
        updatedAt: item.updatedAt.toISOString(),
      }))}
      references={{
        companies: companiesPage.items.map((c) => ({ id: c.id, name: c.name })),
        applications: appsPage.items.map((a) => ({
          id: a.id,
          roleTitle: a.roleTitle,
          companyId: a.companyId,
          companyName: a.companyName,
        })),
      }}
    />
  )
}
