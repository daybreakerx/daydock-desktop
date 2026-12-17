'use client'

import Link from 'next/link'
import { useState } from 'react'
import { ArrowUpRight, Building2, Plus, Search } from 'lucide-react'
import { parseApiError, safeJson } from '../../lib/api-client'

export interface CompanySummaryItem {
  id: string
  name: string
  industry: string | null
  size: string | null
  city: string | null
  website: string | null
  tags: string[]
  notesMd: string
  version: number
  updatedAt: string
}

export function CompaniesWorkspace({
  initialCompanies,
}: {
  initialCompanies: CompanySummaryItem[]
}) {
  const [items, setItems] = useState(initialCompanies)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [name, setName] = useState('')
  const [industry, setIndustry] = useState('')
  const [city, setCity] = useState('')
  const [website, setWebsite] = useState('')
  const [notesMd, setNotesMd] = useState('')
  const [error, setError] = useState<string | null>(null)

  const filtered = items.filter((c) => {
    const q = query.trim().toLowerCase()
    if (!q) return true
    return (
      c.name.toLowerCase().includes(q) ||
      (c.industry ?? '').toLowerCase().includes(q) ||
      (c.city ?? '').toLowerCase().includes(q)
    )
  })

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim() || creating) return
    setCreating(true)
    setError(null)
    try {
      const res = await fetch('/api/companies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          industry: industry.trim() || null,
          city: city.trim() || null,
          website: website.trim() || null,
          notesMd,
        }),
      })
      const data = await safeJson<CompanySummaryItem & { error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !data?.id) {
        setError(parseApiError(res, data, '创建公司失败').message)
      } else {
        setItems((prev) => [data, ...prev])
        setName('')
        setIndustry('')
        setCity('')
        setWebsite('')
        setNotesMd('')
        setShowForm(false)
      }
    } catch {
      setError('网络异常，创建公司失败，请稍后重试')
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-60 flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="按公司名、行业或城市筛选…"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pl-9 pr-3 text-sm outline-none focus:border-[var(--accent)]"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
        >
          <Plus className="h-4 w-4" /> 新建公司档案
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleCreate}
          className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5"
        >
          <h2 className="text-sm font-semibold">新建公司</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="公司名称（必填）"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
            <input
              type="text"
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              placeholder="行业 / 赛道（可选）"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
            <input
              type="text"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="城市（可选）"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
            <input
              type="url"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              placeholder="官网 URL（可选）"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <textarea
            rows={3}
            value={notesMd}
            onChange={(e) => setNotesMd(e.target.value)}
            placeholder="公司调研笔记、业务线、文化印象（支持 Markdown）"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          />
          {error && <p className="text-xs text-[var(--danger)]">{error}</p>}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={creating}
              className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {creating ? '创建中…' : '保存公司'}
            </button>
          </div>
        </form>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-10 text-center">
          <Building2 className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
          {items.length > 0 ? (
            <>
              <p className="mt-3 text-sm font-medium">没有匹配的公司档案</p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                当前搜索条件下无结果，可重置筛选查看全部 {items.length} 家公司。
              </p>
              <button
                type="button"
                onClick={() => setQuery('')}
                className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
              >
                重置筛选
              </button>
            </>
          ) : (
            <>
              <p className="mt-3 text-sm font-medium">暂无公司档案</p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                新建目标公司或在创建投递时同步建档，后续多次投递可复用全部公司调研与面经。
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((company) => (
            <Link
              key={company.id}
              href={`/companies/${company.id}`}
              className="group flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 transition-colors hover:border-[var(--border-strong)]"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-semibold group-hover:text-[var(--accent)]">
                    {company.name}
                  </h3>
                  <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)]">
                  {[company.industry, company.city].filter(Boolean).join(' · ') || '未填写行业/城市'}
                </p>
                {company.notesMd && (
                  <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {company.notesMd}
                  </p>
                )}
              </div>
              <p className="mt-4 text-[11px] text-[var(--text-muted)]">
                更新于 {company.updatedAt.slice(0, 10)}
              </p>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
