import { cookies } from 'next/headers'
import { QuestionsWorkspace } from '@/components/questions/QuestionsWorkspace'
import { getDb } from '@/db/client'
import { listCompanies } from '@/modules/applications/service'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'
import { searchQuestions } from '@/modules/prep/service'

export const dynamic = 'force-dynamic'

export default async function QuestionsPage() {
  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )
  if (!actor) return null

  const [questionsPage, companiesPage] = await Promise.all([
    searchQuestions(db, actor, { includeArchived: false, limit: 50 }),
    listCompanies(db, actor, { includeArchived: false, limit: 50 }),
  ])

  return (
    <QuestionsWorkspace
      initialItems={questionsPage.items.map((item) => ({
        id: item.id,
        questionMd: item.questionMd,
        answerMd: item.answerMd,
        followUpsMd: item.followUpsMd,
        category: item.category,
        tags: item.tags,
        difficulty: item.difficulty as 'easy' | 'medium' | 'hard',
        mastery: item.mastery as 'unseen' | 'learning' | 'confident' | 'mastered',
        occurrenceCount: item.occurrenceCount,
        companies: item.companies,
        version: item.version,
        updatedAt: item.updatedAt.toISOString(),
      }))}
      companies={companiesPage.items.map((c) => ({ id: c.id, name: c.name }))}
    />
  )
}
