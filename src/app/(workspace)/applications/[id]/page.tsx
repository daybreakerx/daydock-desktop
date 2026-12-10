import { cookies } from 'next/headers'
import { notFound } from 'next/navigation'
import { ApplicationDetailWorkspace } from '@/components/applications/ApplicationDetailWorkspace'
import { getDb } from '@/db/client'
import { getApplicationBundle } from '@/modules/applications/service'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'
import { listApplicationSnapshots, listResumes } from '@/modules/resumes/service'

export const dynamic = 'force-dynamic'

export default async function ApplicationDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )
  if (!actor) return null

  const { id } = await params
  let bundle
  try {
    bundle = await getApplicationBundle(db, actor, id, { compactForMcp: false })
  } catch {
    notFound()
  }

  const [snapshots, masterResumePage] = await Promise.all([
    listApplicationSnapshots(db, actor, id),
    listResumes(db, actor, { includeArchived: false, limit: 50 }),
  ])

  const serializeArtifact = (a: (typeof snapshots)[number]['artifacts'][number]) => ({
    id: a.id,
    assetId: a.assetId,
    artifactOrigin: a.artifactOrigin as
      | 'actual_submitted_pdf'
      | 'master_uploaded_pdf'
      | 'derived_render_pdf',
    sha256: a.sha256,
    userVerified: a.userVerified,
    isCurrent: a.isCurrent,
    createdAt: a.createdAt.toISOString(),
    originalName: a.originalName ?? undefined,
    byteSize: a.byteSize ?? undefined,
  })

  return (
    <ApplicationDetailWorkspace
      initialSnapshots={snapshots.map((s) => ({
        id: s.id,
        sourceResumeId: s.sourceResumeId,
        supersedesSnapshotId: s.supersedesSnapshotId,
        sourceType: s.sourceType as 'markdown' | 'uploaded_pdf',
        label: s.label,
        intentSelected: s.intentSelected,
        hasHtmlSnapshot: Boolean(s.htmlSnapshot),
        extractionStatus: s.extractionStatus,
        textSource: s.textSource,
        isActive: s.isActive,
        correctionReason: s.correctionReason,
        createdAt: s.createdAt.toISOString(),
        artifacts: s.artifacts.map(serializeArtifact),
        currentArtifact: s.currentArtifact ? serializeArtifact(s.currentArtifact) : null,
      }))}
      masterResumes={masterResumePage.items.map((r) => ({
        id: r.id,
        title: r.title,
        sourceType: r.sourceType,
        intents: r.intents,
      }))}
      initialBundle={{
        application: {
          id: bundle.application.id,
          companyId: bundle.application.companyId,
          roleTitle: bundle.application.roleTitle,
          status: bundle.application.status,
          channel: bundle.application.channel,
          salaryRange: bundle.application.salaryRange,
          appliedAt: bundle.application.appliedAt
            ? bundle.application.appliedAt.toISOString()
            : null,
          jdRawMd: bundle.application.jdRawMd,
          notesMd: bundle.application.notesMd,
          version: bundle.application.version,
          updatedAt: bundle.application.updatedAt.toISOString(),
        },
        company: {
          id: bundle.company.id,
          name: bundle.company.name,
          city: bundle.company.city,
          industry: bundle.company.industry,
        },
        statusEvents: bundle.statusEvents.map((e) => ({
          id: e.id,
          fromStatus: e.fromStatus,
          toStatus: e.toStatus,
          note: e.note,
          occurredAt: e.occurredAt.toISOString(),
        })),
        communications: bundle.communications.map((c) => ({
          id: c.id,
          occurredAt: c.occurredAt.toISOString(),
          channel: c.channel,
          contactRole: c.contactRole,
          contactName: c.contactName,
          summaryMd: 'summaryMd' in c ? c.summaryMd : undefined,
          version: c.version,
        })),
        assessments: bundle.assessments.map((a) => ({
          id: a.id,
          kind: a.kind,
          platform: a.platform,
          takenAt: a.takenAt ? a.takenAt.toISOString() : null,
          promptMd: 'promptMd' in a ? a.promptMd : undefined,
          submissionMd: 'submissionMd' in a ? a.submissionMd : undefined,
          outcome: a.outcome,
          version: a.version,
        })),
        interviews: bundle.interviews.map((i) => ({
          id: i.id,
          roundNumber: i.roundNumber,
          roundName: i.roundName,
          scheduledAt: i.scheduledAt ? i.scheduledAt.toISOString() : null,
          format: i.format,
          outcome: i.outcome,
          rating: i.rating,
          version: i.version,
        })),
        recordings: bundle.recordings.map((r) => ({
          id: r.id,
          interviewId: r.interviewId,
          assetId: r.assetId,
          title: r.title,
          durationSec: r.durationSec,
          transcriptRevision: r.transcriptRevision,
          updatedAt: r.updatedAt.toISOString(),
        })),
      }}
    />
  )
}
