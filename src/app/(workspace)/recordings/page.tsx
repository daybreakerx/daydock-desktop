import { cookies } from 'next/headers'
import { and, desc, eq } from 'drizzle-orm'
import { RecordingsWorkspace } from '@/components/recordings/RecordingsWorkspace'
import { getDb } from '@/db/client'
import { applications, companies, interviews } from '@/db/schema'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'
import { listRecordings } from '@/modules/recordings/service'

export const dynamic = 'force-dynamic'

export default async function RecordingsPage() {
  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )
  if (!actor) return null

  const [recordingsPage, interviewRows] = await Promise.all([
    listRecordings(db, actor, { limit: 50 }),
    db
      .select({
        interviewId: interviews.id,
        roundNumber: interviews.roundNumber,
        roundName: interviews.roundName,
        roleTitle: applications.roleTitle,
        companyName: companies.name,
      })
      .from(interviews)
      .innerJoin(
        applications,
        and(eq(interviews.applicationId, applications.id), eq(interviews.userId, applications.userId)),
      )
      .innerJoin(
        companies,
        and(eq(applications.companyId, companies.id), eq(applications.userId, companies.userId)),
      )
      .where(
        and(
          eq(interviews.userId, actor.userId),
          eq(interviews.isArchived, false),
          eq(applications.isArchived, false),
        ),
      )
      .orderBy(desc(interviews.updatedAt))
      .limit(100),
  ])

  const initialItems = recordingsPage.items.map((item) => ({
    id: item.id,
    interviewId: item.interviewId,
    assetId: item.assetId,
    title: item.title,
    durationSec: item.durationSec,
    transcriptRevision: item.transcriptRevision,
    version: item.version,
    updatedAt: item.updatedAt instanceof Date ? item.updatedAt.toISOString() : String(item.updatedAt),
    streamUrl: item.streamUrl,
    companyName: item.companyName,
    applicationId: item.applicationId,
    roleTitle: item.roleTitle,
    roundNumber: item.roundNumber,
    roundName: item.roundName,
    asset: {
      originalName: item.asset.originalName,
      mimeType: item.asset.mimeType,
      byteSize: item.asset.byteSize,
    },
  }))

  const interviewOptions = interviewRows.map((row) => ({
    interviewId: row.interviewId,
    label: `${row.companyName} · ${row.roleTitle} · 第${row.roundNumber}轮 (${row.roundName})`,
  }))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">面试录音</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          直传归档原始面试录音，支持未关联录音箱快速归类与 HTTP Range 206 拖拽回放。
        </p>
      </div>
      <RecordingsWorkspace initialItems={initialItems} interviewOptions={interviewOptions} />
    </div>
  )
}
