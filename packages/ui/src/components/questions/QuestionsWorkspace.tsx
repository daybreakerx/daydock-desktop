'use client'

import { useState } from 'react'
import { parseApiError, safeJson } from '../../lib/api-client'
import { useEscapeKey } from '../../lib/use-escape-key'
import {
  Building2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  HelpCircle,
  Plus,
  Search,
} from 'lucide-react'

export interface QuestionListItemView {
  id: string
  questionMd: string
  answerMd: string
  followUpsMd: string
  category: string
  tags: string[]
  difficulty: 'easy' | 'medium' | 'hard'
  mastery: 'unseen' | 'learning' | 'confident' | 'mastered'
  occurrenceCount: number
  companies: Array<{ id: string; name: string; count: number }>
  version: number
  updatedAt: string
}

const CATEGORY_LABELS: Record<string, string> = {
  algorithm: '算法与数据结构',
  system_design: '系统设计',
  backend: '后端工程',
  frontend: '前端工程',
  database: '数据库',
  network: '计算机网络',
  os: '操作系统',
  ai_llm: 'AI / LLM',
  project: '项目深挖',
  behavioral: '行为面 / 软素质',
  general: '综合通用',
}

const DIFFICULTY_META: Record<
  'easy' | 'medium' | 'hard',
  { label: string; className: string }
> = {
  easy: { label: '简单', className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' },
  medium: { label: '中等', className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  hard: { label: '困难', className: 'bg-red-500/12 text-red-700 dark:text-red-300' },
}

const MASTERY_META: Record<
  'unseen' | 'learning' | 'confident' | 'mastered',
  { label: string; className: string }
> = {
  unseen: { label: '未复习', className: 'bg-[var(--bg-subtle)] text-[var(--text-muted)]' },
  learning: { label: '学习中', className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  confident: { label: '有把握', className: 'bg-blue-500/12 text-blue-700 dark:text-blue-300' },
  mastered: { label: '已熟练', className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' },
}

export function QuestionsWorkspace({
  initialItems,
  companies,
}: {
  initialItems: QuestionListItemView[]
  companies: Array<{ id: string; name: string }>
}) {
  const [items, setItems] = useState<QuestionListItemView[]>(initialItems)
  const [studyMode, setStudyMode] = useState(true)
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({})
  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [masteryFilter, setMasteryFilter] = useState<string>('all')
  const [companyFilter, setCompanyFilter] = useState<string>('all')
  const [masteryError, setMasteryError] = useState<string | null>(null)
  const [updatingId, setUpdatingId] = useState<string | null>(null)

  // Create modal
  const [showCreate, setShowCreate] = useState(false)
  const [questionMd, setQuestionMd] = useState('')
  const [answerMd, setAnswerMd] = useState('')
  const [followUpsMd, setFollowUpsMd] = useState('')
  const [category, setCategory] = useState('backend')
  const [difficulty, setDifficulty] = useState<'easy' | 'medium' | 'hard'>('medium')
  const [mastery, setMastery] = useState<'unseen' | 'learning' | 'confident' | 'mastered'>(
    'learning',
  )
  const [tagsCsv, setTagsCsv] = useState('')
  const [occurrenceCompanyId, setOccurrenceCompanyId] = useState('')
  const [creating, setCreating] = useState(false)
  useEscapeKey(showCreate && !creating, () => setShowCreate(false))
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const filtered = items.filter((item) => {
    if (categoryFilter !== 'all' && item.category !== categoryFilter) return false
    if (masteryFilter !== 'all' && item.mastery !== masteryFilter) return false
    if (
      companyFilter !== 'all' &&
      !item.companies.some((c) => c.id === companyFilter)
    ) {
      return false
    }
    if (!query.trim()) return true
    const q = query.trim().toLowerCase()
    return (
      item.questionMd.toLowerCase().includes(q) ||
      item.answerMd.toLowerCase().includes(q) ||
      item.tags.some((t) => t.toLowerCase().includes(q)) ||
      item.companies.some((c) => c.name.toLowerCase().includes(q))
    )
  })

  async function handleMasteryChange(
    item: QuestionListItemView,
    nextMastery: QuestionListItemView['mastery'],
  ) {
    if (updatingId === item.id) return
    setUpdatingId(item.id)
    setMasteryError(null)
    try {
      const res = await fetch(`/api/questions/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedVersion: item.version,
          mastery: nextMastery,
        }),
      })
      const data = await safeJson<{
        question?: QuestionListItemView
        error?: { code?: string; message?: string }
      }>(res)
      if (res.ok && data?.question) {
        setItems((prev) =>
          prev.map((q) => (q.id === item.id ? { ...q, ...data.question! } : q)),
        )
      } else {
        setMasteryError(parseApiError(res, data, '更新掌握度失败，请刷新页面后重试').message)
      }
    } catch {
      setMasteryError('网络异常，更新掌握度失败')
    } finally {
      setUpdatingId((curr) => (curr === item.id ? null : curr))
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!questionMd.trim()) return
    setCreating(true)
    setErrorMsg(null)
    try {
      const res = await fetch('/api/questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionMd: questionMd.trim(),
          answerMd: answerMd.trim(),
          followUpsMd: followUpsMd.trim(),
          category,
          difficulty,
          mastery,
          tags: tagsCsv
            .split(/[,，、;；]+/)
            .map((t) => t.trim())
            .filter(Boolean),
          occurrence: occurrenceCompanyId ? { companyId: occurrenceCompanyId } : undefined,
        }),
      })
      const data = (await res.json()) as {
        question?: QuestionListItemView
        error?: { message?: string }
      }
      if (!res.ok || !data.question) {
        setErrorMsg(data.error?.message ?? '新增面试题失败')
        return
      }
      setItems((prev) => [data.question!, ...prev])
      setShowCreate(false)
      setQuestionMd('')
      setAnswerMd('')
      setFollowUpsMd('')
      setTagsCsv('')
      setOccurrenceCompanyId('')
    } catch {
      setErrorMsg('网络异常，保存失败')
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">全局面试题库</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            沉淀跨公司、跨轮次高频考题与追问链；自动按来源去重统计出现频次，支持折叠答案刷题复习。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setStudyMode((v) => !v)
              setRevealedIds({})
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
              studyMode
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
            }`}
          >
            {studyMode ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {studyMode ? '刷题模式：答案已折叠' : '全景模式：展开答案'}
          </button>

          <button
            type="button"
            onClick={() => {
              setErrorMsg(null)
              setShowCreate(true)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            <Plus className="h-3.5 w-3.5" /> 沉淀新题目
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      {masteryError && (
        <div
          role="alert"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs text-[var(--danger)]"
        >
          {masteryError}
        </div>
      )}
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索题干、思路或标签…"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pr-3 pl-8 text-xs outline-none focus:border-[var(--accent)]"
          />
        </div>

        <select
          aria-label="按分类筛选"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
        >
          <option value="all">全部分类</option>
          {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>

        <select
          aria-label="按掌握度筛选"
          value={masteryFilter}
          onChange={(e) => setMasteryFilter(e.target.value)}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
        >
          <option value="all">全部掌握度</option>
          {Object.entries(MASTERY_META).map(([k, meta]) => (
            <option key={k} value={k}>
              {meta.label}
            </option>
          ))}
        </select>

        <select
          aria-label="按溯源公司筛选"
          value={companyFilter}
          onChange={(e) => setCompanyFilter(e.target.value)}
          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
        >
          <option value="all">全部出现公司</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>

      {/* Question List */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-12 text-center">
          <HelpCircle className="mx-auto h-9 w-9 text-[var(--text-muted)]" />
          {items.length > 0 ? (
            <>
              <h2 className="mt-3 text-base font-medium">没有匹配的题目</h2>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                当前筛选或搜索条件下无结果，可一键重置筛选查看全部 {items.length} 道题目。
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  setCategoryFilter('all')
                  setMasteryFilter('all')
                  setCompanyFilter('all')
                }}
                className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
              >
                重置筛选
              </button>
            </>
          ) : (
            <>
              <h2 className="mt-3 text-base font-medium">题库中暂无题目</h2>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                每次面试复盘后，你可以手动录入高频问题，或直接让 AI Agent 阅读录音逐字稿并自动沉淀入库与关联溯源公司。
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((item) => {
            const isRevealed = !studyMode || Boolean(revealedIds[item.id])
            const diffMeta = DIFFICULTY_META[item.difficulty] ?? DIFFICULTY_META.medium
            const masteryMeta = MASTERY_META[item.mastery] ?? MASTERY_META.unseen

            return (
              <div
                key={item.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 font-medium text-[var(--text-secondary)]">
                      {CATEGORY_LABELS[item.category] ?? item.category}
                    </span>
                    <span className={`rounded-full px-2 py-0.5 font-medium ${diffMeta.className}`}>
                      {diffMeta.label}
                    </span>
                    {item.occurrenceCount > 0 && (
                      <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent)] tabular-nums">
                        实考 {item.occurrenceCount} 次
                      </span>
                    )}
                    {item.companies.map((c) => (
                      <span
                        key={c.id}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[var(--text-secondary)]"
                      >
                        <Building2 className="h-3 w-3 text-[var(--text-muted)]" />
                        {c.name}
                        {c.count > 1 ? ` ×${c.count}` : ''}
                      </span>
                    ))}
                  </div>

                  <select
                    aria-label="切换题目掌握度"
                    disabled={updatingId === item.id}
                    value={item.mastery}
                    onChange={(e) =>
                      handleMasteryChange(
                        item,
                        e.target.value as QuestionListItemView['mastery'],
                      )
                    }
                    className={`rounded-full border border-transparent px-2.5 py-0.5 text-[11px] font-medium outline-none focus:border-[var(--accent)] ${masteryMeta.className}`}
                  >
                    {Object.entries(MASTERY_META).map(([k, meta]) => (
                      <option
                        key={k}
                        value={k}
                        className="bg-[var(--bg-surface)] text-[var(--text-primary)]"
                      >
                        {meta.label}
                      </option>
                    ))}
                  </select>
                </div>

                <h3 className="mt-3 whitespace-pre-wrap text-sm font-semibold leading-relaxed text-[var(--text-primary)]">
                  {item.questionMd}
                </h3>

                {item.tags.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {item.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}

                <div className="mt-4 border-t border-[var(--border-subtle)] pt-3">
                  {studyMode && (
                    <button
                      type="button"
                      onClick={() =>
                        setRevealedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                    >
                      {isRevealed ? (
                        <>
                          <ChevronUp className="h-3.5 w-3.5" /> 收起参考答案与追问
                        </>
                      ) : (
                        <>
                          <ChevronDown className="h-3.5 w-3.5" /> 展开参考答案与追问
                        </>
                      )}
                    </button>
                  )}

                  {isRevealed && (
                    <div className="mt-3 space-y-3 rounded-lg bg-[var(--bg-canvas)] p-4 text-xs leading-relaxed">
                      <div>
                        <p className="font-semibold text-[var(--text-primary)]">参考思路 / 答案</p>
                        <p className="mt-1 whitespace-pre-wrap text-[var(--text-secondary)]">
                          {item.answerMd || '（暂未填写参考答案）'}
                        </p>
                      </div>
                      {item.followUpsMd && (
                        <div className="border-t border-[var(--border-subtle)] pt-2.5">
                          <p className="font-semibold text-[var(--text-primary)]">延伸追问</p>
                          <p className="mt-1 whitespace-pre-wrap text-[var(--text-secondary)]">
                            {item.followUpsMd}
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Create Question Modal */}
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
            aria-label="沉淀新面试题"
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xl"
          >
            <h2 className="text-base font-semibold">沉淀新面试题</h2>
            <form onSubmit={handleCreate} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  题干（必填）
                </label>
                <textarea
                  rows={3}
                  required
                  value={questionMd}
                  onChange={(e) => setQuestionMd(e.target.value)}
                  placeholder="例如：PostgreSQL MVCC 与 InnoDB MVCC 在实现机制与长事务影响上有何核心差异？"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-sm outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    分类
                  </label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs outline-none"
                  >
                    {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    难度
                  </label>
                  <select
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as typeof difficulty)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs outline-none"
                  >
                    <option value="easy">简单</option>
                    <option value="medium">中等</option>
                    <option value="hard">困难</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    当前掌握度
                  </label>
                  <select
                    value={mastery}
                    onChange={(e) => setMastery(e.target.value as typeof mastery)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs outline-none"
                  >
                    <option value="unseen">未复习</option>
                    <option value="learning">学习中</option>
                    <option value="confident">有把握</option>
                    <option value="mastered">已熟练</option>
                  </select>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    标签（逗号分隔）
                  </label>
                  <input
                    type="text"
                    value={tagsCsv}
                    onChange={(e) => setTagsCsv(e.target.value)}
                    placeholder="例如：PostgreSQL, MVCC, 事务隔离"
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    首次考察公司（选填，自动计入频次溯源）
                  </label>
                  <select
                    value={occurrenceCompanyId}
                    onChange={(e) => setOccurrenceCompanyId(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none"
                  >
                    <option value="">不关联特定公司</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  参考答案与要点
                </label>
                <textarea
                  rows={5}
                  value={answerMd}
                  onChange={(e) => setAnswerMd(e.target.value)}
                  placeholder="整理结构化应答要点、原理解析与真实项目佐证…"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs leading-relaxed outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  常见延伸追问（选填）
                </label>
                <textarea
                  rows={2}
                  value={followUpsMd}
                  onChange={(e) => setFollowUpsMd(e.target.value)}
                  placeholder="例如：如果发生表膨胀怎么定位与线上无锁治理？"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs leading-relaxed outline-none focus:border-[var(--accent)]"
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
                  {creating ? '保存中…' : '保存入库'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
