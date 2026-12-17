import { notFound } from 'next/navigation'
import { InterviewDetailWorkspace } from '@daydock/ui/components/applications/InterviewDetailWorkspace'
import { getDb } from '@/db/client'
import { getInterviewDetail } from '@daydock/core/modules/applications/service'
import { resolvePageActor } from '@/runtime/page-actor'

export const dynamic = 'force-dynamic'

export default async function InterviewDetailPage({
  params,
}: {
  params: Promise<{ id: string; roundId: string }>
}) {
  const db = await getDb()
  const actor = await resolvePageActor(db)
  if (!actor) return null

  const { id, roundId } = await params
  let detail
  try {
    detail = await getInterviewDetail(db, actor, id, roundId)
  } catch {
    notFound()
  }

  return (
    <InterviewDetailWorkspace
      applicationId={id}
      initialDetail={{
        interview: {
          id: detail.interview.id,
          roundNumber: detail.interview.roundNumber,
          roundName: detail.interview.roundName,
          scheduledAt: detail.interview.scheduledAt
            ? detail.interview.scheduledAt.toISOString()
            : null,
          format: detail.interview.format,
          interviewerInfo: detail.interview.interviewerInfo,
          notesMd: detail.interview.notesMd,
          reflectionMd: detail.interview.reflectionMd,
          rating: detail.interview.rating,
          outcome: detail.interview.outcome,
          version: detail.interview.version,
        },
        recordings: detail.recordings.map((r) => ({
          id: r.id,
          assetId: r.assetId,
          title: r.title,
          durationSec: r.durationSec,
          transcriptRevision: r.transcriptRevision,
          transcriptMd: r.transcriptMd,
          aiSummaryMd: r.aiSummaryMd,
          version: r.version,
        })),
      }}
    />
  )
}
