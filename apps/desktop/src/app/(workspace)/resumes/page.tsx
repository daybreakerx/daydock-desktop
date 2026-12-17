import { ResumesWorkspace } from '@daydock/ui/components/resumes/ResumesWorkspace'
import { getDb } from '@/db/client'
import { resolvePageActor } from '@/runtime/page-actor'
import { listResumes } from '@daydock/core/modules/resumes/service'

export const dynamic = 'force-dynamic'

export default async function ResumesPage() {
  const db = await getDb()
  const actor = await resolvePageActor(db)
  if (!actor) return null

  const { items } = await listResumes(db, actor, { includeArchived: false, limit: 50 })

  return (
    <ResumesWorkspace
      initialItems={items.map((item) => ({
        id: item.id,
        title: item.title,
        sourceType: item.sourceType,
        intents: item.intents,
        themeId: item.themeId,
        pdfAssetId: item.pdfAssetId,
        extractionStatus: item.extractionStatus,
        textSource: item.textSource,
        markdownCharCount: item.markdownCharCount,
        extractedTextCharCount: item.extractedTextCharCount,
        isArchived: item.isArchived,
        version: item.version,
        updatedAt: item.updatedAt.toISOString(),
      }))}
    />
  )
}
