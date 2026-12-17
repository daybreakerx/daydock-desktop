import { notFound } from 'next/navigation'
import { PrepReaderWorkspace } from '@daydock/ui/components/prep/PrepReaderWorkspace'
import { getDb } from '@/db/client'
import { AppError } from '@daydock/core/lib/errors'
import { resolvePageActor } from '@/runtime/page-actor'
import { getPrepMaterial } from '@daydock/core/modules/prep/service'

export const dynamic = 'force-dynamic'

export default async function PrepDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const db = await getDb()
  const actor = await resolvePageActor(db)
  if (!actor) return null

  const { id } = await params
  let material
  try {
    material = await getPrepMaterial(db, actor, id)
  } catch (err) {
    if (err instanceof AppError && (err.status === 404 || err.status === 400)) {
      notFound()
    }
    throw err
  }

  return (
    <PrepReaderWorkspace
      initialMaterial={{
        id: material.id,
        scope: material.scope as 'application' | 'company' | 'general',
        applicationId: material.applicationId,
        companyId: material.companyId,
        companyName: material.companyName,
        applicationRoleTitle: material.applicationRoleTitle,
        title: material.title,
        kind: material.kind,
        contentMd: material.contentMd,
        generatedByAgent: material.generatedByAgent,
        sourceMetaJson: material.sourceMetaJson,
        tags: material.tags,
        version: material.version,
        updatedAt: material.updatedAt.toISOString(),
      }}
    />
  )
}
