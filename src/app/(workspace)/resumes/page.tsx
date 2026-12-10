import { cookies } from 'next/headers'
import { ResumesWorkspace } from '@/components/resumes/ResumesWorkspace'
import { getDb } from '@/db/client'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'
import { listResumes } from '@/modules/resumes/service'

export const dynamic = 'force-dynamic'

export default async function ResumesPage() {
  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )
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
