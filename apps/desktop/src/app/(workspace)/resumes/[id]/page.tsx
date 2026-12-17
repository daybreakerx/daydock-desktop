import { notFound } from 'next/navigation'
import { ResumeEditorWorkspace } from '@daydock/ui/components/resumes/ResumeEditorWorkspace'
import { getDb } from '@/db/client'
import { resolvePageActor } from '@/runtime/page-actor'
import { getOrInitProfile } from '@daydock/core/modules/profile/service'
import { getResume, listResumeThemes } from '@daydock/core/modules/resumes/service'

export const dynamic = 'force-dynamic'

export default async function ResumeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const db = await getDb()
  const actor = await resolvePageActor(db)
  if (!actor) return null

  const { id } = await params
  let resume
  try {
    resume = await getResume(db, actor, id)
  } catch {
    notFound()
  }

  const [themes, profile] = await Promise.all([
    listResumeThemes(db, actor),
    getOrInitProfile(db, actor),
  ])

  return (
    <ResumeEditorWorkspace
      initialResume={{
        id: resume.id,
        title: resume.title,
        sourceType: resume.sourceType as 'markdown' | 'uploaded_pdf',
        markdownContent: resume.markdownContent,
        intents: resume.intents,
        themeId: resume.themeId,
        pdfAssetId: resume.pdfAssetId,
        extractedText: resume.extractedText,
        extractionStatus: resume.extractionStatus,
        textSource: resume.textSource,
        aiExtractionWarning: resume.aiExtractionWarning,
        version: resume.version,
        updatedAt: resume.updatedAt.toISOString(),
        theme: resume.theme
          ? {
              id: resume.theme.id,
              name: resume.theme.name,
              isBuiltin: resume.theme.isBuiltin,
              layoutVariant: resume.theme.layoutVariant,
              tokens: resume.theme.tokens,
              scopedCss: resume.theme.scopedCss,
              version: resume.theme.version,
            }
          : null,
        pdfAsset: resume.pdfAsset
          ? {
              id: resume.pdfAsset.id,
              originalName: resume.pdfAsset.originalName,
              mimeType: resume.pdfAsset.mimeType,
              byteSize: resume.pdfAsset.byteSize,
            }
          : null,
      }}
      initialThemes={themes.map((t) => ({
        id: t.id,
        name: t.name,
        isBuiltin: t.isBuiltin,
        layoutVariant: t.layoutVariant,
        tokens: t.tokens,
        scopedCss: t.scopedCss,
        version: t.version,
      }))}
      profilePhotoUrl={
        profile.photoAssetId ? `/api/assets/${profile.photoAssetId}/stream` : null
      }
    />
  )
}
