import { QuestionsWorkspace } from '@daydock/ui/components/questions/QuestionsWorkspace'
import { getDb } from '@/db/client'
import { listCompanies } from '@daydock/core/modules/applications/service'
import { resolvePageActor } from '@/runtime/page-actor'
import { searchQuestions } from '@daydock/core/modules/prep/service'

export const dynamic = 'force-dynamic'

export default async function QuestionsPage() {
  const db = await getDb()
  const actor = await resolvePageActor(db)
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
