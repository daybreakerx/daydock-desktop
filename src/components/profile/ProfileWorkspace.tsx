'use client'

import { useState } from 'react'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useToast } from '@/components/ui/ToastProvider'
import { parseApiError, safeJson } from '@/lib/api-client'
import { Eye, EyeOff, Plus, Save, ShieldAlert, Trash2 } from 'lucide-react'
import type { AiContextNoteDto, UserProfileDto } from '@/modules/profile/service'

const CATEGORY_META: Record<
  string,
  { label: string; sensitive: boolean; desc: string }
> = {
  project_detail: {
    label: '项目深层细节',
    sensitive: false,
    desc: '不写进一页简历但面试常追问的架构演进、权衡取舍与踩坑复盘。',
  },
  metrics: {
    label: '指标真实来源',
    sensitive: false,
    desc: '简历上每个数字的真实口径、基线与实验对照细节。',
  },
  confidentiality: {
    label: '涉密与脱敏口径',
    sensitive: true,
    desc: '不可外泄的业务细节与统一脱敏话术（默认不对 Agent 公开）。',
  },
  preference: {
    label: '薪资底线与偏好',
    sensitive: true,
    desc: '期望薪资区间、职级诉求、城市与团队红线（默认不对 Agent 公开）。',
  },
  other: {
    label: '其他补充背景',
    sensitive: false,
    desc: '个人成长故事、开源经历或通用自我介绍素材。',
  },
}

export function ProfileWorkspace({
  initialProfile,
  initialNotes,
}: {
  initialProfile: UserProfileDto
  initialNotes: AiContextNoteDto[]
}) {
  const [profile, setProfile] = useState(initialProfile)
  const [notes, setNotes] = useState(initialNotes)
  const [savingProfile, setSavingProfile] = useState(false)
  const [profileMsg, setProfileMsg] = useState<string | null>(null)

  const [newTitle, setNewTitle] = useState('')
  const [newCategory, setNewCategory] = useState<string>('project_detail')
  const [newContent, setNewContent] = useState('')
  const [newVisible, setNewVisible] = useState(true)
  const [creatingNote, setCreatingNote] = useState(false)
  const [noteError, setNoteError] = useState<string | null>(null)
  const toast = useToast()
  const [busyNoteId, setBusyNoteId] = useState<string | null>(null)
  const [pendingArchiveNote, setPendingArchiveNote] = useState<{ id: string; title: string } | null>(null)

  function handleCategoryChange(cat: string) {
    setNewCategory(cat)
    setNewVisible(!CATEGORY_META[cat]?.sensitive)
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault()
    setSavingProfile(true)
    setProfileMsg(null)
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: profile.fullName || null,
          phone: profile.phone || null,
          email: profile.email || null,
          githubUrl: profile.githubUrl || null,
          websiteUrl: profile.websiteUrl || null,
          educationSummary: profile.educationSummary || null,
          honorsSummary: profile.honorsSummary || null,
          timezone: profile.timezone || 'Asia/Shanghai',
          expectedVersion: profile.version,
        }),
      })
      const data = await safeJson<{ profile?: UserProfileDto; error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !data?.profile) {
        setProfileMsg(parseApiError(res, data, '保存失败，请刷新后重试').message)
      } else {
        setProfile(data.profile)
        setProfileMsg('个人资料已保存')
      }
    } catch {
      setProfileMsg('网络异常，保存失败，请稍后重试')
    } finally {
      setSavingProfile(false)
    }
  }

  async function handleCreateNote(e: React.FormEvent) {
    e.preventDefault()
    if (!newTitle.trim()) return
    setCreatingNote(true)
    setNoteError(null)
    try {
      const res = await fetch('/api/profile/context-notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: newTitle.trim(),
          category: newCategory,
          contentMd: newContent,
          visibleToAgent: newVisible,
        }),
      })
      const data = await safeJson<{ note?: AiContextNoteDto; error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !data?.note) {
        setNoteError(parseApiError(res, data, '创建失败').message)
      } else {
        setNotes((prev) => [data.note!, ...prev])
        setNewTitle('')
        setNewContent('')
      }
    } catch {
      setNoteError('网络异常，创建失败，请稍后重试')
    } finally {
      setCreatingNote(false)
    }
  }

  async function handleToggleVisibility(note: AiContextNoteDto) {
    if (busyNoteId === note.id) return
    setBusyNoteId(note.id)
    setNoteError(null)
    try {
      const res = await fetch(`/api/profile/context-notes/${note.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          visibleToAgent: !note.visibleToAgent,
          expectedVersion: note.version,
        }),
      })
      const data = await safeJson<{ note?: AiContextNoteDto; error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !data?.note) {
        setNoteError(parseApiError(res, data, '更新可见性失败').message)
        return
      }
      setNotes((prev) => prev.map((n) => (n.id === note.id ? data.note! : n)))
    } catch {
      setNoteError('网络异常，更新可见性失败')
    } finally {
      setBusyNoteId((curr) => (curr === note.id ? null : curr))
    }
  }

  async function handleArchiveNote(id: string) {
    if (busyNoteId === id) return
    setBusyNoteId(id)
    setNoteError(null)
    try {
      const res = await fetch(`/api/profile/context-notes/${id}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await safeJson(res)
        setNoteError(parseApiError(res, data, '归档背景笔记失败').message)
        return
      }
      setNotes((prev) => prev.filter((n) => n.id !== id))
      toast.success('已归档背景笔记')
    } catch {
      setNoteError('网络异常，归档背景笔记失败')
    } finally {
      setBusyNoteId((curr) => (curr === id ? null : curr))
      setPendingArchiveNote(null)
    }
  }

  return (
    <div className="space-y-8">
      {/* Structured Profile (All Optional) */}
      <ConfirmDialog
        open={Boolean(pendingArchiveNote)}
        title="归档背景笔记"
        description={`确认归档笔记「${pendingArchiveNote?.title ?? ''}」？归档后将不再向 AI Agent 暴露。`}
        confirmLabel="确认归档"
        tone="danger"
        busy={Boolean(pendingArchiveNote && busyNoteId === pendingArchiveNote.id)}
        onConfirm={() => {
          if (pendingArchiveNote) return handleArchiveNote(pendingArchiveNote.id)
        }}
        onCancel={() => setPendingArchiveNote(null)}
      />
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">基础个人资料</h2>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              所有字段均完全可选。若你习惯直接使用自己的 PDF / Markdown 简历，这里可全部留空。
            </p>
          </div>
          <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-0.5 text-[11px] text-[var(--text-muted)]">
            版本 v{profile.version}
          </span>
        </div>

        <form onSubmit={handleSaveProfile} className="mt-5 grid gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">姓名 / 称呼</label>
            <input
              type="text"
              value={profile.fullName ?? ''}
              onChange={(e) => setProfile({ ...profile, fullName: e.target.value })}
              placeholder="可选"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">常用邮箱</label>
            <input
              type="email"
              value={profile.email ?? ''}
              onChange={(e) => setProfile({ ...profile, email: e.target.value })}
              placeholder="owner@example.com"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">联系电话</label>
            <input
              type="text"
              value={profile.phone ?? ''}
              onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
              placeholder="可选"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">GitHub / 个人主页</label>
            <input
              type="url"
              value={profile.githubUrl ?? ''}
              onChange={(e) => setProfile({ ...profile, githubUrl: e.target.value })}
              placeholder="https://github.com/..."
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">教育背景摘要</label>
            <textarea
              rows={2}
              value={profile.educationSummary ?? ''}
              onChange={(e) => setProfile({ ...profile, educationSummary: e.target.value })}
              placeholder="可选，例如：学校、专业、毕业年份与研究方向"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-[var(--text-secondary)]">荣誉与关键亮点</label>
            <textarea
              rows={2}
              value={profile.honorsSummary ?? ''}
              onChange={(e) => setProfile({ ...profile, honorsSummary: e.target.value })}
              placeholder="可选，例如：奖项、专利、开源影响力"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="flex items-center justify-between gap-3 sm:col-span-2">
            <span className="text-xs text-[var(--text-secondary)]">{profileMsg ?? ''}</span>
            <button
              type="submit"
              disabled={savingProfile}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              {savingProfile ? '保存中…' : '保存基础资料'}
            </button>
          </div>
        </form>
      </section>

      {/* AI Private Context Notes */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">AI 专属背景库</h2>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              存放不写进简历、但希望 AI 在帮你定制面试备考资料时了解的深层素材。敏感分类默认关闭 Agent 可见性。
            </p>
          </div>
          <span className="tabular-nums text-xs text-[var(--text-muted)]">
            共 {notes.length} 条 · 对 Agent 可见 {notes.filter((n) => n.visibleToAgent).length} 条
          </span>
        </div>

        <form onSubmit={handleCreateNote} className="mt-5 space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              type="text"
              required
              maxLength={160}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="标题，例如：核心推理引擎 P99 延迟优化全过程"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)] sm:col-span-2"
            />
            <select
              aria-label="背景笔记分类"
              value={newCategory}
              onChange={(e) => handleCategoryChange(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            >
              {Object.entries(CATEGORY_META).map(([key, info]) => (
                <option key={key} value={key}>
                  {info.label}
                </option>
              ))}
            </select>
          </div>

          <textarea
            rows={4}
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder={CATEGORY_META[newCategory]?.desc ?? '支持 Markdown 编写背景细节…'}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={newVisible}
                onChange={(e) => setNewVisible(e.target.checked)}
                className="rounded border-[var(--border-strong)]"
              />
              <span>允许通过 MCP 对 AI Agent 公开此条背景</span>
              {CATEGORY_META[newCategory]?.sensitive && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] text-[var(--warning)]">
                  <ShieldAlert className="h-3 w-3" /> 敏感类别默认关闭
                </span>
              )}
            </label>

            <button
              type="submit"
              disabled={creatingNote}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              <Plus className="h-3.5 w-3.5" />
              {creatingNote ? '添加中…' : '新增背景笔记'}
            </button>
          </div>

          {noteError && <p className="text-xs text-[var(--danger)]">{noteError}</p>}
        </form>

        <div className="mt-5 space-y-3">
          {notes.length === 0 ? (
            <p className="py-6 text-center text-xs text-[var(--text-muted)]">
              还没有添加 AI 专属背景笔记。你可以从最常被深挖的项目细节开始记录。
            </p>
          ) : (
            notes.map((note) => {
              const catInfo = CATEGORY_META[note.category] ?? { label: note.category, sensitive: false }
              return (
                <article
                  key={note.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-medium">{note.title}</h3>
                      <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                        {catInfo.label}
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                          note.visibleToAgent
                            ? 'bg-emerald-500/10 text-[var(--success)]'
                            : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                        }`}
                      >
                        {note.visibleToAgent ? 'Agent 可见' : '仅自己可见'}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyNoteId === note.id}
                        onClick={() => handleToggleVisibility(note)}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-60"
                      >
                        {note.visibleToAgent ? (
                          <>
                            <EyeOff className="h-3.5 w-3.5" /> 隐藏
                          </>
                        ) : (
                          <>
                            <Eye className="h-3.5 w-3.5" /> 开放给 AI
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={busyNoteId === note.id}
                        onClick={() => setPendingArchiveNote(note)}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--danger)] hover:bg-red-500/10 disabled:opacity-60"
                        aria-label="归档此笔记"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  {note.contentMd && (
                    <p className="mt-2.5 whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-secondary)]">
                      {note.contentMd}
                    </p>
                  )}
                </article>
              )
            })
          )}
        </div>
      </section>
    </div>
  )
}
