import { ProfileWorkspace } from '@daydock/ui/components/profile/ProfileWorkspace'
import { getDb } from '@/db/client'
import { resolvePageActor } from '@/runtime/page-actor'
import { getOrInitProfile, listAiContextNotes } from '@daydock/core/modules/profile/service'

export const dynamic = 'force-dynamic'

export default async function ProfilePage() {
  const db = await getDb()
  const actor = await resolvePageActor(db)
  if (!actor) return null

  const [profile, notes] = await Promise.all([
    getOrInitProfile(db, actor),
    listAiContextNotes(db, actor),
  ])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">个人资料与 AI 背景库</h1>
        <p className="mt-1 text-sm text-[var(--text-secondary)]">
          基础资料全字段可选；高敏感背景笔记默认不对外部 Agent 开放，确保最小披露。
        </p>
      </div>
      <ProfileWorkspace initialProfile={profile} initialNotes={notes} />
    </div>
  )
}
