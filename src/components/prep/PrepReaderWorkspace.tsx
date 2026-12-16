'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useToast } from '@/components/ui/ToastProvider'
import { useUnsavedChangesWarning } from '@/lib/use-unsaved-changes-warning'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArrowLeft,
  BookOpen,
  Edit3,
  History,
  List,
  Save,
  Sparkles,
} from 'lucide-react'

export interface PrepDetailView {
  id: string
  scope: 'application' | 'company' | 'general'
  applicationId: string | null
  companyId: string | null
  companyName: string | null
  applicationRoleTitle: string | null
  title: string
  kind: string
  contentMd: string
  generatedByAgent: boolean
  sourceMetaJson: Record<string, unknown>
  tags: string[]
  version: number
  updatedAt: string
}

interface TocHeading {
  id: string
  level: 2 | 3
  text: string
}

type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; id?: string; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'quote'; lines: string[] }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'paragraph'; text: string }

function parseSafePrepMarkdown(raw: string): {
  blocks: MarkdownBlock[]
  headings: TocHeading[]
} {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  const headings: TocHeading[] = []

  let i = 0
  let headingCounter = 0

  while (i < lines.length) {
    const line = lines[i] ?? ''
    const trimmed = line.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim()
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '')
        i += 1
      }
      i += 1
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') })
      continue
    }

    const hMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (hMatch) {
      const level = hMatch[1]!.length as 1 | 2 | 3
      const text = hMatch[2]!.trim()
      let id: string | undefined
      if (level === 2 || level === 3) {
        headingCounter += 1
        id = `prep-sec-${headingCounter}`
        headings.push({ id, level, text })
      }
      blocks.push({ type: 'heading', level, id, text })
      i += 1
      continue
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''))
        i += 1
      }
      blocks.push({ type: 'quote', lines: quoteLines })
      continue
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^\d+\.\s+/, ''))
        i += 1
      }
      blocks.push({ type: 'list', ordered: true, items })
      continue
    }

    if (/^[-*+•]\s+/.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^[-*+•]\s+/.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^[-*+•]\s+/, ''))
        i += 1
      }
      blocks.push({ type: 'list', ordered: false, items })
      continue
    }

    const paraLines: string[] = [trimmed]
    i += 1
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !/^(?:#{1,3}\s|```|>|(?:[-*+•]|\d+\.)\s)/.test((lines[i] ?? '').trim())
    ) {
      paraLines.push((lines[i] ?? '').trim())
      i += 1
    }
    blocks.push({ type: 'paragraph', text: paraLines.join(' ') })
  }

  return { blocks, headings }
}

function renderInlineSegments(text: string) {
  const parts = text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g)
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-[var(--text-primary)]">
          {part.slice(2, -2)}
        </strong>
      )
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[0.86em] text-[var(--text-primary)]"
        >
          {part.slice(1, -1)}
        </code>
      )
    }
    return <span key={idx}>{part}</span>
  })
}

export function PrepReaderWorkspace({
  initialMaterial,
}: {
  initialMaterial: PrepDetailView
}) {
  const router = useRouter()
  const [material, setMaterial] = useState<PrepDetailView>(initialMaterial)
  const [mode, setMode] = useState<'read' | 'edit'>('read')
  const [title, setTitle] = useState(initialMaterial.title)
  const [contentMd, setContentMd] = useState(initialMaterial.contentMd)
  const [tagsCsv, setTagsCsv] = useState(initialMaterial.tags.join(', '))
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const [confirmArchiveOpen, setConfirmArchiveOpen] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [showRevisions, setShowRevisions] = useState(false)

  const { blocks, headings } = useMemo(
    () => parseSafePrepMarkdown(material.contentMd),
    [material.contentMd],
  )

  const revisionHistory = useMemo(() => {
    const raw = material.sourceMetaJson?.revisionHistory
    if (!Array.isArray(raw)) return []
    return raw.filter(
      (item): item is { version: number; savedAt: string; charCount: number; excerpt: string } =>
        Boolean(
          item &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).version === 'number' &&
            typeof (item as Record<string, unknown>).charCount === 'number' &&
            typeof (item as Record<string, unknown>).excerpt === 'string' &&
            typeof (item as Record<string, unknown>).savedAt === 'string',
        ),
    )
  }, [material.sourceMetaJson])

  async function handleSave() {
    setSaving(true)
    setFeedback(null)
    setErrorMsg(null)
    try {
      const res = await fetch(`/api/prep/${material.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedVersion: material.version,
          title: title.trim() || material.title,
          contentMd,
          writeMode: 'replace',
          tags: tagsCsv
            .split(/[,，、;；]+/)
            .map((t) => t.trim())
            .filter(Boolean),
        }),
      })
      const data = (await res.json()) as {
        material?: PrepDetailView
        error?: { message?: string }
      }
      if (!res.ok || !data.material) {
        setErrorMsg(data.error?.message ?? '保存失败，可能存在版本冲突，请刷新重试')
        return
      }
      setMaterial(data.material)
      setTitle(data.material.title)
      setContentMd(data.material.contentMd)
      setTagsCsv(data.material.tags.join(', '))
      setFeedback(`已保存（v${data.material.version}）`)
      toast.success(`已保存备考资料（v${data.material.version}）`)
      setMode('read')
    } catch {
      setErrorMsg('网络异常，保存失败')
    } finally {
      setSaving(false)
    }
  }

  const isDirty =
    title !== material.title ||
    contentMd !== material.contentMd ||
    tagsCsv !== material.tags.join(', ')

  useUnsavedChangesWarning(isDirty)

  const saveRef = useRef(handleSave)
  useEffect(() => {
    saveRef.current = handleSave
  })

  useEffect(() => {
    if (mode !== 'edit') return
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!saving) {
          void saveRef.current()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode, saving])

  async function handleConfirmArchive() {
    if (archiving) return
    setArchiving(true)
    try {
      const res = await fetch(`/api/prep/${material.id}`, { method: 'DELETE' })
      if (res.ok) {
        toast.success('已归档备考资料')
        router.push('/prep')
        router.refresh()
      } else {
        setErrorMsg('归档失败，请重试')
        setConfirmArchiveOpen(false)
      }
    } catch {
      setErrorMsg('网络异常，归档失败，请重试')
      setConfirmArchiveOpen(false)
    } finally {
      setArchiving(false)
    }
  }

  return (
    <div className="space-y-5">
      <ConfirmDialog
        open={confirmArchiveOpen}
        title="归档备考资料"
        description="确认软归档这份备考资料？归档后不会物理删除，仍会保留在历史记录中。"
        confirmLabel="确认归档"
        tone="danger"
        busy={archiving}
        onConfirm={handleConfirmArchive}
        onCancel={() => setConfirmArchiveOpen(false)}
      />
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
          <Link href="/prep" className="inline-flex items-center gap-1 hover:text-[var(--text-primary)]">
            <ArrowLeft className="h-3.5 w-3.5" /> 备考资料
          </Link>
          <span>/</span>
          {material.applicationId && (
            <Link
              href={`/applications/${material.applicationId}`}
              className="text-[var(--accent)] hover:underline"
            >
              {material.companyName ? `${material.companyName} · ` : ''}
              {material.applicationRoleTitle ?? '关联投递'}
            </Link>
          )}
          {!material.applicationId && material.companyId && (
            <Link
              href={`/companies/${material.companyId}`}
              className="text-[var(--accent)] hover:underline"
            >
              {material.companyName ?? '关联公司'}
            </Link>
          )}
          {material.scope === 'general' && <span>通用备考</span>}
          <span className="tabular-nums">· v{material.version}</span>
          <span className="tabular-nums">· 更新于 {material.updatedAt.slice(0, 16).replace('T', ' ')}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {revisionHistory.length > 0 && (
            <button
              type="button"
              onClick={() => setShowRevisions((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              <History className="h-3.5 w-3.5" /> 修订留痕 ({revisionHistory.length})
            </button>
          )}

          <div className="flex items-center gap-1 rounded-lg bg-[var(--bg-subtle)] p-0.5">
            <button
              type="button"
              onClick={() => setMode('read')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                mode === 'read'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" /> 沉浸阅读
            </button>
            <button
              type="button"
              onClick={() => setMode('edit')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ${
                mode === 'edit'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              <Edit3 className="h-3.5 w-3.5" /> 编辑 Markdown
            </button>
          </div>

          <button
            type="button"
            aria-label="归档备考资料"
            onClick={() => setConfirmArchiveOpen(true)}
            title="软归档此备考资料"
            className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:border-[var(--danger)] hover:text-[var(--danger)]"
          >
            <Archive className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {(feedback || errorMsg) && (
        <div
          className={`rounded-lg px-3.5 py-2 text-xs ${
            errorMsg
              ? 'border border-red-500/30 bg-red-500/10 text-[var(--danger)]'
              : 'border border-emerald-500/30 bg-emerald-500/10 text-[var(--success)]'
          }`}
        >
          {errorMsg ?? feedback}
        </div>
      )}

      {/* Agent Provenance & Revision History Panel */}
      {showRevisions && revisionHistory.length > 0 && (
        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
          <p className="font-semibold">历史覆写留痕（最近 10 次）</p>
          {revisionHistory.map((rev, idx) => (
            <div
              key={`${rev.version}-${idx}`}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3"
            >
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] tabular-nums">
                <span>旧版本 v{rev.version}</span>
                <span>
                  {rev.charCount} 字 · {String(rev.savedAt ?? '').slice(0, 16).replace('T', ' ')}
                </span>
              </div>
              <p className="mt-1 line-clamp-2 font-mono text-[11px] text-[var(--text-secondary)]">
                {rev.excerpt}
              </p>
            </div>
          ))}
        </div>
      )}

      {mode === 'edit' ? (
        <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                标题
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                标签（逗号分隔）
              </label>
              <input
                type="text"
                value={tagsCsv}
                onChange={(e) => setTagsCsv(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              Markdown 正文
            </label>
            <textarea
              rows={22}
              value={contentMd}
              onChange={(e) => setContentMd(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 font-mono text-xs leading-relaxed outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setTitle(material.title)
                setContentMd(material.contentMd)
                setTagsCsv(material.tags.join(', '))
                setMode('read')
              }}
              className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" /> {saving ? '保存中…' : isDirty ? '保存更改 *' : '保存更改'}
            </button>
          </div>
        </div>
      ) : (
        /* Immersive TOC Reader */
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_240px]">
          <article className="mx-auto w-full max-w-3xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-8 sm:px-10">
            <header className="border-b border-[var(--border-subtle)] pb-5">
              <div className="flex flex-wrap items-center gap-2">
                {material.generatedByAgent && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                    <Sparkles className="h-3 w-3" /> 由 AI Agent 通过 MCP 生成 / 维护
                  </span>
                )}
                {material.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                  >
                    #{tag}
                  </span>
                ))}
              </div>
              <h1 className="mt-3 text-2xl font-semibold tracking-tight">{material.title}</h1>
            </header>

            <div className="mt-6 space-y-4 text-[15px] leading-7 text-[var(--text-secondary)]">
              {blocks.length === 0 ? (
                <p className="text-sm text-[var(--text-muted)]">
                  正文尚为空，点击右上角「编辑 Markdown」开始撰写，或让 AI Agent 通过 MCP 写入内容。
                </p>
              ) : (
                blocks.map((block, idx) => {
                  switch (block.type) {
                    case 'heading':
                      if (block.level === 1) {
                        return (
                          <h2
                            key={idx}
                            className="pt-4 text-xl font-semibold text-[var(--text-primary)]"
                          >
                            {block.text}
                          </h2>
                        )
                      }
                      if (block.level === 2) {
                        return (
                          <h2
                            key={idx}
                            id={block.id}
                            className="scroll-mt-20 border-b border-[var(--border-subtle)] pt-5 pb-1.5 text-lg font-semibold text-[var(--text-primary)]"
                          >
                            {block.text}
                          </h2>
                        )
                      }
                      return (
                        <h3
                          key={idx}
                          id={block.id}
                          className="scroll-mt-20 pt-3 text-base font-semibold text-[var(--text-primary)]"
                        >
                          {block.text}
                        </h3>
                      )
                    case 'code':
                      return (
                        <pre
                          key={idx}
                          className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 font-mono text-xs leading-relaxed text-[var(--text-primary)]"
                        >
                          <code>{block.code}</code>
                        </pre>
                      )
                    case 'quote':
                      return (
                        <blockquote
                          key={idx}
                          className="border-l-2 border-[var(--accent)] bg-[var(--bg-canvas)] py-2 pr-4 pl-4 text-sm italic text-[var(--text-secondary)]"
                        >
                          {block.lines.map((l, lIdx) => (
                            <p key={lIdx}>{renderInlineSegments(l)}</p>
                          ))}
                        </blockquote>
                      )
                    case 'list': {
                      const ListTag = block.ordered ? 'ol' : 'ul'
                      return (
                        <ListTag
                          key={idx}
                          className={`${block.ordered ? 'list-decimal' : 'list-disc'} space-y-1.5 pl-5`}
                        >
                          {block.items.map((item, iIdx) => (
                            <li key={iIdx}>{renderInlineSegments(item)}</li>
                          ))}
                        </ListTag>
                      )
                    }
                    case 'paragraph':
                      return <p key={idx}>{renderInlineSegments(block.text)}</p>
                  }
                })
              )}
            </div>
          </article>

          {/* Sticky Floating TOC */}
          <aside className="sticky top-20 hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 lg:block">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <List className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>文档目录</span>
            </div>
            {headings.length === 0 ? (
              <p className="mt-2 text-[11px] text-[var(--text-muted)]">
                在正文中使用 <code>##</code> 标题即可自动生成目录导航。
              </p>
            ) : (
              <nav aria-label="文档目录" className="mt-3 space-y-1.5 text-xs">
                {headings.map((h) => (
                  <a
                    key={h.id}
                    href={`#${h.id}`}
                    className={`block truncate text-[var(--text-secondary)] transition-colors hover:text-[var(--accent)] ${
                      h.level === 3 ? 'pl-3 text-[11px]' : 'font-medium'
                    }`}
                  >
                    {h.text}
                  </a>
                ))}
              </nav>
            )}
          </aside>
        </div>
      )}
    </div>
  )
}
