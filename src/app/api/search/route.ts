import { getDb } from '@/db/client'
import { toErrorResponse } from '@/lib/errors'
import { jsonNoStore } from '@/lib/http'
import { getStatusLabel } from '@/components/applications/status'
import { listApplications, listCompanies } from '@/modules/applications/service'
import { requireWebActor } from '@/modules/auth/service'
import { listPrepMaterials, searchQuestions } from '@/modules/prep/service'
import { listResumes } from '@/modules/resumes/service'

export const dynamic = 'force-dynamic'

export interface GlobalSearchItem {
  id: string
  type: 'application' | 'company' | 'resume' | 'prep' | 'question'
  title: string
  subtitle: string
  href: string
  badge?: string
}

function cleanSnippet(md: string | null | undefined, maxLen = 72): string {
  if (!md) return ''
  const plain = md
    .replace(/^#+\s+/gm, '')
    .replace(/[*_`~>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return plain.length > maxLen ? `${plain.slice(0, maxLen)}…` : plain
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)
    const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80)

    if (!q) {
      return jsonNoStore({ query: '', items: [] as GlobalSearchItem[] })
    }

    const [apps, comps, resumes, preps, questions] = await Promise.all([
      listApplications(db, actor, { q, limit: 5 }),
      listCompanies(db, actor, { q, limit: 5 }),
      listResumes(db, actor, { q, limit: 5 }),
      listPrepMaterials(db, actor, { q, limit: 5 }),
      searchQuestions(db, actor, { q, limit: 5 }),
    ])

    const items: GlobalSearchItem[] = [
      ...apps.items.map((a) => ({
        id: `app:${a.id}`,
        type: 'application' as const,
        title: `${a.companyName} · ${a.roleTitle}`,
        subtitle: [a.channel, a.salaryRange].filter(Boolean).join(' · ') || '投递记录',
        href: `/applications/${a.id}`,
        badge: getStatusLabel(a.status),
      })),
      ...comps.items.map((c) => ({
        id: `company:${c.id}`,
        type: 'company' as const,
        title: c.name,
        subtitle: [c.industry, c.city, c.size].filter(Boolean).join(' · ') || '公司档案',
        href: `/companies/${c.id}`,
      })),
      ...resumes.items.map((r) => ({
        id: `resume:${r.id}`,
        type: 'resume' as const,
        title: r.title,
        subtitle:
          r.intents.length > 0
            ? `方向：${r.intents.slice(0, 3).join(' / ')}`
            : r.sourceType === 'markdown'
              ? 'Markdown 简历'
              : 'PDF 简历',
        href: `/resumes/${r.id}`,
        badge: r.sourceType === 'markdown' ? 'MD' : 'PDF',
      })),
      ...preps.items.map((p) => ({
        id: `prep:${p.id}`,
        type: 'prep' as const,
        title: p.title,
        subtitle: [p.kind, p.tags.slice(0, 3).join(' · ')].filter(Boolean).join(' · ') || '备考资料',
        href: `/prep/${p.id}`,
      })),
      ...questions.items.map((item) => ({
        id: `question:${item.id}`,
        type: 'question' as const,
        title: cleanSnippet(item.questionMd, 68) || '面试题',
        subtitle: [item.category, item.tags.slice(0, 3).join(' · ')].filter(Boolean).join(' · ') || '面试题库',
        href: `/questions?q=${encodeURIComponent(q)}`,
      })),
    ]

    return jsonNoStore({ query: q, items })
  } catch (error) {
    return toErrorResponse(error)
  }
}
