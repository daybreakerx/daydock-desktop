'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { useEscapeKey } from '../../lib/use-escape-key'
import {
  ArrowUpRight,
  BookOpen,
  Building2,
  Briefcase,
  Globe,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react'

export interface PrepListItemView {
  id: string
  scope: 'application' | 'company' | 'general'
  applicationId: string | null
  companyId: string | null
  companyName: string | null
  applicationRoleTitle: string | null
  title: string
  kind: string
  contentCharCount: number
  contentPreview: string
  generatedByAgent: boolean
  tags: string[]
  version: number
  updatedAt: string
}

export interface PrepScopeReferenceOption {
  companies: Array<{ id: string; name: string }>
  applications: Array<{ id: string; roleTitle: string; companyId: string; companyName: string }>
}

const SCOPE_LABELS: Record<'application' | 'company' | 'general', string> = {
  application: '岗位专项',
  company: '公司研究',
  general: '通用备考',
}

const KIND_LABELS: Record<string, string> = {
  guide: '综合指南',
  company_research: '公司调研',
  project_deep_dive: '项目深挖',
  system_design: '系统设计',
  behavioral: '行为面 / 宝洁八大问',
  checklist: '考前清单',
  other: '其他资料',
}

export function PrepListWorkspace({
  initialItems,
  references,
}: {
  initialItems: PrepListItemView[]
  references: PrepScopeReferenceOption
}) {
  const router = useRouter()
  const items = initialItems
  const [scopeFilter, setScopeFilter] = useState<'all' | 'application' | 'company' | 'general'>(
    'all',
  )
  const [query, setQuery] = useState('')

  // Create modal state
  const [showCreate, setShowCreate] = useState(false)
  const [scope, setScope] = useState<'application' | 'company' | 'general'>('general')
  const [applicationId, setApplicationId] = useState(references.applications[0]?.id ?? '')
  const [companyId, setCompanyId] = useState(references.companies[0]?.id ?? '')
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState('guide')
  const [tagsCsv, setTagsCsv] = useState('')
  const [contentMd, setContentMd] = useState('')
  const [creating, setCreating] = useState(false)
  useEscapeKey(showCreate && !creating, () => setShowCreate(false))
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const filtered = items.filter((item) => {
    if (scopeFilter !== 'all' && item.scope !== scopeFilter) return false
    if (!query.trim()) return true
    const q = query.trim().toLowerCase()
    return (
      item.title.toLowerCase().includes(q) ||
      item.contentPreview.toLowerCase().includes(q) ||
      (item.companyName?.toLowerCase().includes(q) ?? false) ||
      (item.applicationRoleTitle?.toLowerCase().includes(q) ?? false) ||
      item.tags.some((t) => t.toLowerCase().includes(q))
    )
  })

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!title.trim()) return
    setCreating(true)
    setErrorMsg(null)
    try {
      const payload: Record<string, unknown> = {
        scope,
        title: title.trim(),
        kind,
        contentMd,
        tags: tagsCsv
          .split(/[,，、;；]+/)
          .map((t) => t.trim())
          .filter(Boolean),
      }
      if (scope === 'application') {
        if (!applicationId) {
          setErrorMsg('请先选择一个投递岗位')
          return
        }
        payload.applicationId = applicationId
      } else if (scope === 'company') {
        if (!companyId) {
          setErrorMsg('请先选择一家公司')
          return
        }
        payload.companyId = companyId
      }

      const res = await fetch('/api/prep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = (await res.json()) as {
        material?: { id: string }
        error?: { message?: string }
      }
      if (!res.ok || !data.material?.id) {
        setErrorMsg(data.error?.message ?? '创建备考资料失败')
        return
      }
      setShowCreate(false)
      router.push(`/prep/${data.material.id}`)
      router.refresh()
    } catch {
      setErrorMsg('网络异常，创建失败，请重试')
    } finally {
      setCreating(false)
    }
  }

  function renderScopeBadge(item: PrepListItemView) {
    if (item.scope === 'application') {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
          <Briefcase className="h-3 w-3" />
          {item.companyName ? `${item.companyName} · ` : ''}
          {item.applicationRoleTitle ?? '岗位专项'}
        </span>
      )
    }
    if (item.scope === 'company') {
      return (
        <span className="inline-flex items-center gap-1 rounded-md bg-violet-500/12 px-2 py-0.5 text-[11px] font-medium text-violet-700 dark:text-violet-300">
          <Building2 className="h-3 w-3" />
          {item.companyName ?? '公司研究'}
        </span>
      )
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
        <Globe className="h-3 w-3" /> 通用备考
      </span>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">备考资料</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            沉淀针对具体岗位、目标公司或通用方向的面经、项目深挖与系统设计资料；AI Agent 可通过 MCP 自动生成并追加章节。
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setErrorMsg(null)
            setTitle('')
            setContentMd('')
            setTagsCsv('')
            setShowCreate(true)
          }}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
        >
          <Plus className="h-3.5 w-3.5" /> 新建备考资料
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
          {(
            [
              ['all', `全部 (${items.length})`],
              [
                'application',
                `岗位专项 (${items.filter((i) => i.scope === 'application').length})`,
              ],
              ['company', `公司研究 (${items.filter((i) => i.scope === 'company').length})`],
              ['general', `通用备考 (${items.filter((i) => i.scope === 'general').length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setScopeFilter(key)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                scopeFilter === key
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索标题、公司、岗位或标签…"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 pr-3 pl-8 text-xs outline-none focus:border-[var(--accent)]"
          />
        </div>
      </div>

      {/* Cards */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-12 text-center">
          <BookOpen className="mx-auto h-9 w-9 text-[var(--text-muted)]" />
          {items.length > 0 ? (
            <>
              <h2 className="mt-3 text-base font-medium">没有匹配的备考资料</h2>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                当前搜索或范围筛选无结果，可一键重置筛选查看全部 {items.length} 份备考资料。
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  setScopeFilter('all')
                }}
                className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
              >
                重置筛选
              </button>
            </>
          ) : (
            <>
              <h2 className="mt-3 text-base font-medium">暂无备考资料</h2>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                你可以手动新建备考指南，或在桌面端 / Gemini Web 中让 AI Agent 读取你的简历、个人背景和目标 JD 后自动调用 MCP 生成专属面试备考文档。
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {filtered.map((item) => (
            <Link
              key={item.id}
              href={`/prep/${item.id}`}
              className="group flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 transition-colors hover:border-[var(--border-strong)]"
            >
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {renderScopeBadge(item)}
                    <span className="rounded-md bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                      {KIND_LABELS[item.kind] ?? item.kind}
                    </span>
                    {item.generatedByAgent && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                        <Sparkles className="h-3 w-3" /> AI 生成
                      </span>
                    )}
                  </div>
                  <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
                </div>

                <h3 className="mt-3 text-base font-semibold tracking-tight group-hover:text-[var(--accent)]">
                  {item.title}
                </h3>

                {item.contentPreview && (
                  <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {item.contentPreview}
                  </p>
                )}

                {item.tags.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {item.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)] tabular-nums">
                <span>
                  {SCOPE_LABELS[item.scope]} · {item.contentCharCount} 字 · v{item.version}
                </span>
                <span>{item.updatedAt.slice(0, 10)}</span>
              </div>
            </Link>
          ))}
        </div>
      )}

      {/* Create Modal */}
      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !creating) setShowCreate(false)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="新建备考资料"
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xl"
          >
            <h2 className="text-base font-semibold">新建备考资料</h2>
            <form onSubmit={handleCreate} className="mt-4 space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    资料归属范围
                  </label>
                  <select
                    aria-label="资料归属范围"
                    value={scope}
                    onChange={(e) => setScope(e.target.value as typeof scope)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
                  >
                    <option value="general">通用备考（跨公司复用）</option>
                    <option value="company">公司研究（绑定具体公司）</option>
                    <option value="application">岗位专项（绑定具体投递）</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    资料类型
                  </label>
                  <select
                    aria-label="资料类型"
                    value={kind}
                    onChange={(e) => setKind(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
                  >
                    {Object.entries(KIND_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {scope === 'application' && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    关联投递岗位
                  </label>
                  <select
                    aria-label="关联投递岗位"
                    required
                    value={applicationId}
                    onChange={(e) => setApplicationId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
                  >
                    {references.applications.length === 0 ? (
                      <option value="">（暂无投递，请先创建投递）</option>
                    ) : (
                      references.applications.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.companyName} · {a.roleTitle}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              {scope === 'company' && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    关联目标公司
                  </label>
                  <select
                    aria-label="关联目标公司"
                    required
                    value={companyId}
                    onChange={(e) => setCompanyId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
                  >
                    {references.companies.length === 0 ? (
                      <option value="">（暂无公司，请先创建公司）</option>
                    ) : (
                      references.companies.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  资料标题
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="例如：分布式存储与高并发系统设计冲刺指南"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  标签（逗号分隔，选填）
                </label>
                <input
                  type="text"
                  value={tagsCsv}
                  onChange={(e) => setTagsCsv(e.target.value)}
                  placeholder="例如：系统设计, PostgreSQL, 一面复盘"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  Markdown 正文（使用 ## / ### 自动生成浮动目录）
                </label>
                <textarea
                  rows={10}
                  value={contentMd}
                  onChange={(e) => setContentMd(e.target.value)}
                  placeholder="## 核心考察维度&#10;- 架构权衡与高可用方案&#10;&#10;## 常见追问与应答思路"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-xs leading-relaxed outline-none focus:border-[var(--accent)]"
                />
              </div>

              {errorMsg && <p className="text-xs text-[var(--danger)]">{errorMsg}</p>}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => {
                    if (!creating) setShowCreate(false)
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
                >
                  {creating ? '创建中…' : '创建并进入阅读器'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
