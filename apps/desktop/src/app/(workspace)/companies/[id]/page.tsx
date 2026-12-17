import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, ArrowUpRight, Globe } from 'lucide-react'
import { getDb } from '@/db/client'
import { getStatusLabel } from '@daydock/ui/components/applications/status'
import { sanitizeExternalUrl } from '@daydock/ui/lib/api-client'
import { getCompanyDetail } from '@daydock/core/modules/applications/service'
import { resolvePageActor } from '@/runtime/page-actor'

export const dynamic = 'force-dynamic'

export default async function CompanyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const db = await getDb()
  const actor = await resolvePageActor(db)
  if (!actor) return null

  const { id } = await params
  let detail
  try {
    detail = await getCompanyDetail(db, actor, id)
  } catch {
    notFound()
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
        <Link href="/companies" className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
          <ArrowLeft className="h-3.5 w-3.5" /> 返回公司档案
        </Link>
      </div>

      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{detail.company.name}</h1>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              {[detail.company.industry, detail.company.size, detail.company.city]
                .filter(Boolean)
                .join(' · ') || '基础信息待完善'}
            </p>
          </div>
          {(() => {
            const safeWebsite = sanitizeExternalUrl(detail.company.website)
            if (!safeWebsite) return null
            return (
              <a
                href={safeWebsite}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <Globe className="h-3.5 w-3.5" /> 公司官网
              </a>
            )
          })()}
        </div>

        {detail.company.notesMd && (
          <div className="mt-5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
            <p className="mb-1.5 text-xs font-medium text-[var(--text-muted)]">调研笔记</p>
            <p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--text-secondary)]">
              {detail.company.notesMd}
            </p>
          </div>
        )}
      </div>

      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold">关联投递记录（{detail.applications.length}）</h2>
          <Link
            href="/applications"
            className="text-xs font-medium text-[var(--accent)] hover:underline"
          >
            前往投递追踪
          </Link>
        </div>

        {detail.applications.length === 0 ? (
          <p className="py-4 text-xs text-[var(--text-muted)]">该公司下暂无投递记录。</p>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {detail.applications.map((app) => (
              <Link
                key={app.id}
                href={`/applications/${app.id}`}
                className="flex items-center justify-between gap-3 py-3 text-sm transition-colors hover:text-[var(--accent)]"
              >
                <div>
                  <p className="font-medium">{app.roleTitle}</p>
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                    状态：{getStatusLabel(app.status)} · 更新于 {app.updatedAt.toISOString().slice(0, 10)}
                  </p>
                </div>
                <ArrowUpRight className="h-4 w-4 text-[var(--text-muted)]" />
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
