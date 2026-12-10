import { cookies } from 'next/headers'
import { ProfileWorkspace } from '@/components/profile/ProfileWorkspace'
import { getDb } from '@/db/client'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'
import { getOrInitProfile, listAiContextNotes } from '@/modules/profile/service'

export const dynamic = 'force-dynamic'

export default async function ProfilePage() {
  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )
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
