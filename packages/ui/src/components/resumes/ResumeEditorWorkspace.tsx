'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useToast } from '../ui/ToastProvider'
import { parseApiError, safeJson } from '../../lib/api-client'
import { useEscapeKey } from '../../lib/use-escape-key'
import { useUnsavedChangesWarning } from '../../lib/use-unsaved-changes-warning'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  ExternalLink,
  Palette,
  Printer,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { extractIntentsFromMarkdown } from '@daydock/core/modules/resumes/parser'
import {
  BULLET_STYLES,
  FONT_FAMILIES,
  LAYOUT_VARIANTS,
  normalizeThemeTokens,
  SECTION_HEADING_STYLES,
  type ThemeTokens,
} from '@daydock/core/modules/resumes/themes'
import { ResumePaperPreview } from './ResumePaperPreview'

export interface ResumeThemeView {
  id: string
  name: string
  isBuiltin: boolean
  layoutVariant: string
  tokens: ThemeTokens
  scopedCss: string | null
  version: number
}

export interface ResumeDetailView {
  id: string
  title: string
  sourceType: 'markdown' | 'uploaded_pdf'
  markdownContent: string | null
  intents: string[]
  themeId: string | null
  pdfAssetId: string | null
  extractedText: string | null
  extractionStatus: string | null
  textSource: string | null
  aiExtractionWarning: string | null
  version: number
  updatedAt: string
  theme: ResumeThemeView | null
  pdfAsset: {
    id: string
    originalName: string
    mimeType: string
    byteSize: number
  } | null
}

function getStatusDescription(status: string | null): {
  label: string
  hint: string
  tone: string
} {
  switch (status) {
    case 'ok':
      return {
        label: '原始提取：正常',
        hint: 'PDF 文本层完整，AI Agent 可直接读取全文。',
        tone: 'text-[var(--success)]',
      }
    case 'low_text_warning':
      return {
        label: '原始提取：文本偏少（建议核对）',
        hint: '部分页面可能包含图片或特殊字体，建议核对下方文本并在必要时手动修订。',
        tone: 'text-[var(--warning)]',
      }
    case 'empty_or_scanned':
      return {
        label: '原始提取：扫描件或无文本层',
        hint: '未检测到有效文字层，请在下方手动粘贴简历正文，以便 AI Agent 理解你的背景。',
        tone: 'text-[var(--danger)]',
      }
    case 'failed':
      return {
        label: '原始提取：解析失败',
        hint: '该 PDF 使用了非标准编码或加密限制，请在下方粘贴纯文本以供 AI 使用。',
        tone: 'text-[var(--danger)]',
      }
    default:
      return {
        label: '尚未提取',
        hint: '',
        tone: 'text-[var(--text-muted)]',
      }
  }
}

export function ResumeEditorWorkspace({
  initialResume,
  initialThemes,
  profilePhotoUrl,
}: {
  initialResume: ResumeDetailView
  initialThemes: ResumeThemeView[]
  profilePhotoUrl: string | null
}) {
  const router = useRouter()
  const [resume, setResume] = useState<ResumeDetailView>(initialResume)
  const [themes, setThemes] = useState<ResumeThemeView[]>(initialThemes)

  // Shared state
  const [title, setTitle] = useState(initialResume.title)
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const [viewMode, setViewMode] = useState<'split' | 'edit' | 'preview'>('split')
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // Markdown mode state
  const [markdown, setMarkdown] = useState(initialResume.markdownContent ?? '')
  const [activeThemeId, setActiveThemeId] = useState<string>(
    initialResume.theme?.id ?? initialThemes[0]?.id ?? '',
  )
  const currentTheme = useMemo(
    () => themes.find((t) => t.id === activeThemeId) ?? initialResume.theme ?? themes[0] ?? null,
    [themes, activeThemeId, initialResume.theme],
  )
  const [draftTokens, setDraftTokens] = useState<ThemeTokens>(() =>
    normalizeThemeTokens(currentTheme?.tokens),
  )
  const [draftScopedCss, setDraftScopedCss] = useState<string>(currentTheme?.scopedCss ?? '')
  const [showThemeDrawer, setShowThemeDrawer] = useState(false)
  const [customThemeName, setCustomThemeName] = useState('')
  const [savingTheme, setSavingTheme] = useState(false)
  useEscapeKey(showThemeDrawer && resume.sourceType === 'markdown' && !savingTheme, () => setShowThemeDrawer(false))
  const [themeFeedback, setThemeFeedback] = useState<string | null>(null)

  const detectedIntents = useMemo(
    () => (resume.sourceType === 'markdown' ? extractIntentsFromMarkdown(markdown) : resume.intents),
    [resume.sourceType, markdown, resume.intents],
  )
  const [selectedIntent, setSelectedIntent] = useState<string>(
    detectedIntents[0] ?? resume.intents[0] ?? '',
  )
  const effectiveIntent = useMemo(() => {
    if (selectedIntent && detectedIntents.includes(selectedIntent)) {
      return selectedIntent
    }
    return detectedIntents[0] ?? selectedIntent
  }, [detectedIntents, selectedIntent])

  // Uploaded PDF mode state
  const [manualText, setManualText] = useState(initialResume.extractedText ?? '')
  const [intentsCsv, setIntentsCsv] = useState(initialResume.intents.join(', '))
  const [reExtracting, setReExtracting] = useState(false)

  function handleSelectTheme(themeId: string) {
    setActiveThemeId(themeId)
    const found = themes.find((t) => t.id === themeId)
    if (found) {
      setDraftTokens(normalizeThemeTokens(found.tokens))
      setDraftScopedCss(found.scopedCss ?? '')
    }
    setThemeFeedback(null)
  }

  async function handleSaveResume() {
    setSaving(true)
    setMessage(null)
    setErrorMsg(null)
    try {
      const manualTextDirty = manualText !== (resume.extractedText ?? '')
      const payload =
        resume.sourceType === 'markdown'
          ? {
              expectedVersion: resume.version,
              title: title.trim() || resume.title,
              markdownContent: markdown,
              themeId: activeThemeId || null,
            }
          : {
              expectedVersion: resume.version,
              title: title.trim() || resume.title,
              intents: intentsCsv
                .split(/[,，、;；]+/)
                .map((s) => s.trim())
                .filter(Boolean),
              ...(manualTextDirty
                ? manualText.trim().length > 0
                  ? { manualTextOverride: manualText }
                  : { resetManualText: true }
                : {}),
            }

      const res = await fetch(`/api/resumes/${resume.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await safeJson<{
        resume?: ResumeDetailView
        error?: { code?: string; message?: string }
      }>(res)
      if (!res.ok || !data?.resume) {
        setErrorMsg(parseApiError(res, data, '保存失败，可能存在版本冲突，请刷新重试').message)
        return
      }
      setResume(data.resume)
      setTitle(data.resume.title)
      if (data.resume.sourceType === 'markdown') {
        setMarkdown(data.resume.markdownContent ?? '')
        setActiveThemeId(data.resume.theme?.id ?? '')
      } else {
        setManualText(data.resume.extractedText ?? '')
        setIntentsCsv(data.resume.intents.join(', '))
      }
      setMessage(`已保存（v${data.resume.version}）`)
      toast.success(`简历已保存（v${data.resume.version}）`)
    } catch {
      setErrorMsg('网络异常或服务器响应解析失败，请稍后重试')
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveThemeChanges(asNew: boolean) {
    setSavingTheme(true)
    setThemeFeedback(null)
    try {
      const target = currentTheme
      const createNew = asNew || !target || target.isBuiltin
      if (createNew) {
        const name =
          customThemeName.trim() ||
          `${target?.name.replace(/（.*）/, '') ?? '自定义'} · 定制主题`
        const res = await fetch('/api/resume-themes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name,
            layoutVariant: draftTokens.layoutVariant,
            tokensJson: draftTokens,
            scopedCss: draftScopedCss.trim() || null,
          }),
        })
        const data = (await res.json()) as {
          theme?: ResumeThemeView
          error?: { message?: string }
        }
        if (!res.ok || !data.theme) {
          setThemeFeedback(data.error?.message ?? '创建自定义主题失败（请检查 CSS 规则）')
          return
        }
        setThemes((prev) => [...prev, data.theme!])
        setActiveThemeId(data.theme.id)
        setDraftScopedCss(data.theme.scopedCss ?? '')
        setCustomThemeName('')
        setThemeFeedback(`已另存为「${data.theme.name}」，点击顶部「保存母版」即可绑定生效`)
      } else {
        const res = await fetch(`/api/resume-themes/${target.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedVersion: target.version,
            name: customThemeName.trim() || target.name,
            tokensJson: draftTokens,
            scopedCss: draftScopedCss.trim() || null,
          }),
        })
        const data = (await res.json()) as {
          theme?: ResumeThemeView
          error?: { message?: string }
        }
        if (!res.ok || !data.theme) {
          setThemeFeedback(data.error?.message ?? '更新主题失败（请检查 CSS 规则）')
          return
        }
        setThemes((prev) => prev.map((t) => (t.id === data.theme!.id ? data.theme! : t)))
        setDraftScopedCss(data.theme.scopedCss ?? '')
        setThemeFeedback(`已更新主题「${data.theme.name}」`)
      }
    } catch {
      setThemeFeedback('网络异常，保存主题失败，请稍后重试')
    } finally {
      setSavingTheme(false)
    }
  }

  async function handleReExtractPdf() {
    setReExtracting(true)
    setErrorMsg(null)
    setMessage(null)
    try {
      const res = await fetch(`/api/resumes/${resume.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedVersion: resume.version,
          reExtractPdf: true,
        }),
      })
      const data = (await res.json()) as {
        resume?: ResumeDetailView
        error?: { message?: string }
      }
      if (!res.ok || !data.resume) {
        setErrorMsg(data.error?.message ?? '重新提取失败')
        return
      }
      setResume(data.resume)
      setManualText(data.resume.extractedText ?? '')
      setMessage('已重新从 PDF 资产提取纯文本')
    } catch {
      setErrorMsg('网络异常，重新提取失败，请稍后重试')
    } finally {
      setReExtracting(false)
    }
  }

  const isDirty =
    resume.sourceType === 'markdown'
      ? title !== resume.title ||
        markdown !== (resume.markdownContent ?? '') ||
        activeThemeId !== (resume.theme?.id ?? '')
      : title !== resume.title ||
        manualText !== (resume.extractedText ?? '') ||
        intentsCsv !== resume.intents.join(', ')

  useUnsavedChangesWarning(isDirty)

  const saveResumeRef = useRef(handleSaveResume)
  useEffect(() => {
    saveResumeRef.current = handleSaveResume
  })

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!saving) {
          void saveResumeRef.current()
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [saving])

  async function handleConfirmDeleteMaster() {
    if (deleting) return
    setDeleting(true)
    try {
      const res = await fetch(`/api/resumes/${resume.id}`, { method: 'DELETE' })
      if (res.ok) {
        toast.success('已删除简历母版')
        router.push('/resumes')
        router.refresh()
      } else {
        setErrorMsg('删除失败，请重试')
        setConfirmDeleteOpen(false)
      }
    } catch {
      setErrorMsg('网络异常，删除失败，请重试')
      setConfirmDeleteOpen(false)
    } finally {
      setDeleting(false)
    }
  }

  const intentQuery = effectiveIntent ? `?intent=${encodeURIComponent(effectiveIntent)}` : ''
  const pdfStatusMeta = getStatusDescription(resume.extractionStatus)

  return (
    <div className="space-y-4">
      <ConfirmDialog
        open={confirmDeleteOpen}
        title="删除简历母版"
        description="确认删除此简历母版？已冻结绑定到具体岗位的历史投递快照不会被影响。"
        confirmLabel="确认删除"
        tone="danger"
        busy={deleting}
        onConfirm={handleConfirmDeleteMaster}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Link
            href="/resumes"
            className="inline-flex shrink-0 items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 简历中心
          </Link>
          <span className="text-[var(--border-strong)]">/</span>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label="简历母版名称"
            className="min-w-44 flex-1 rounded-md border border-transparent bg-transparent px-2 py-1 text-sm font-semibold outline-none hover:border-[var(--border-subtle)] focus:border-[var(--accent)] focus:bg-[var(--bg-canvas)]"
          />
          <span className="hidden text-xs text-[var(--text-muted)] tabular-nums sm:inline">
            v{resume.version}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {resume.sourceType === 'markdown' && (
            <>
              {detectedIntents.length > 0 && (
                <select
                  aria-label="切换预览求职意向"
                  value={effectiveIntent}
                  onChange={(e) => setSelectedIntent(e.target.value)}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
                >
                  {detectedIntents.map((intent) => (
                    <option key={intent} value={intent}>
                      意向：{intent}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => setShowThemeDrawer(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)]"
              >
                <Palette className="h-3.5 w-3.5" /> 主题排版
              </button>

              <a
                href={`/api/resumes/${resume.id}/export-html${intentQuery}`}
                title={isDirty ? '当前有未保存修改，导出前建议先保存母版' : undefined}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <Download className="h-3.5 w-3.5" /> 导出离线 HTML
              </a>

              <a
                href={`/api/resumes/${resume.id}/print${intentQuery}`}
                target="_blank"
                rel="noopener noreferrer"
                title={isDirty ? '当前有未保存修改，打印前建议先保存母版' : undefined}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <Printer className="h-3.5 w-3.5" /> 打印 / 导出 PDF
              </a>
            </>
          )}

          <button
            type="button"
            disabled={saving}
            onClick={handleSaveResume}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            <Save className="h-3.5 w-3.5" /> {saving ? '保存中…' : '保存母版'}
          </button>

          <button
            type="button"
            aria-label="删除简历母版"
            onClick={() => setConfirmDeleteOpen(true)}
            title="删除此母版（不影响已投递快照）"
            className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--text-muted)] hover:border-[var(--danger)] hover:text-[var(--danger)]"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {(message || errorMsg) && (
        <div
          className={`rounded-lg px-3.5 py-2 text-xs ${
            errorMsg
              ? 'border border-red-500/30 bg-red-500/10 text-[var(--danger)]'
              : 'border border-emerald-500/30 bg-emerald-500/10 text-[var(--success)]'
          }`}
        >
          {errorMsg ?? message}
        </div>
      )}

      {/* Markdown Split Workspace */}
      {resume.sourceType === 'markdown' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
              {([
                ['split', '双栏对照'],
                ['edit', '专注编辑'],
                ['preview', '全宽预览'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setViewMode(key)}
                  className={`rounded-md px-2.5 py-1 text-xs transition-colors ${
                    viewMode === key
                      ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
              {isDirty && (
                <span className="rounded-full bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-300">
                  有未保存更改
                </span>
              )}
              <span>⌘S / Ctrl+S 快速保存</span>
            </div>
          </div>

          <div
            className={`grid gap-4 ${viewMode === 'split' ? 'lg:grid-cols-2' : 'grid-cols-1'}`}
            style={{ minHeight: '76vh' }}
          >
            {/* Left: Markdown Editor */}
            {viewMode !== 'preview' && (
            <div className="flex flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5 text-xs text-[var(--text-muted)]">
              <span>Markdown 正文编辑器（零脚本执行安全解析）</span>
              <span className="tabular-nums">{markdown.length} 字符</span>
            </div>
            <textarea
              value={markdown}
              onChange={(e) => setMarkdown(e.target.value)}
              spellCheck={false}
              aria-label="Markdown 简历正文"
              className="min-h-[560px] flex-1 resize-none bg-transparent p-4 font-mono text-xs leading-relaxed text-[var(--text-primary)] outline-none"
            />
          </div>

            )}

            {/* Right: Live A4 Paper Preview */}
            {viewMode !== 'edit' && (
            <ResumePaperPreview
              markdown={markdown}
              tokens={draftTokens}
              scopedCss={draftScopedCss}
              selectedIntent={effectiveIntent}
              photoUrl={profilePhotoUrl}
              title={title}
            />
            )}
          </div>
        </div>
      ) : (
        /* Uploaded PDF Workspace */
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Left: Native PDF Preview */}
          <div className="flex flex-col rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">原始 PDF 预览</h2>
                <p className="text-[11px] text-[var(--text-muted)]">
                  {resume.pdfAsset?.originalName ?? 'PDF 简历'} ·{' '}
                  {resume.pdfAsset
                    ? `${Math.round(resume.pdfAsset.byteSize / 1024)} KB`
                    : ''}
                </p>
              </div>
              {resume.pdfAssetId && (
                <a
                  href={`/api/assets/${resume.pdfAssetId}/stream`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> 新窗口打开 PDF
                </a>
              )}
            </div>

            {resume.pdfAssetId ? (
              <object
                data={`/api/assets/${resume.pdfAssetId}/stream`}
                type="application/pdf"
                className="min-h-[640px] w-full flex-1 rounded-lg border border-[var(--border-subtle)] bg-white"
              >
                <div className="p-8 text-center text-xs text-[var(--text-muted)]">
                  当前浏览器未内嵌 PDF 查看器，请点击右上角「新窗口打开 PDF」预览。
                </div>
              </object>
            ) : null}
          </div>

          {/* Right: Extraction Quality & AI-Readable Manual Text Override */}
          <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                  <h2 className="text-sm font-semibold">AI Agent 可读纯文本与校对</h2>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                  通过 MCP 了解你的简历背景时，系统会发送下方纯文本（并附带原始提取状态标识）。手动修订不会抹去原始提取质量状态。
                </p>
              </div>
              <button
                type="button"
                disabled={reExtracting}
                onClick={handleReExtractPdf}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${reExtracting ? 'animate-spin' : ''}`} />
                重新提取
              </button>
            </div>

            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className={`inline-flex items-center gap-1 font-semibold ${pdfStatusMeta.tone}`}>
                  {resume.extractionStatus === 'ok' ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5" />
                  )}
                  {pdfStatusMeta.label}
                </span>
                <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
                  当前文本来源：
                  {resume.textSource === 'manual_override' ? '人工校对覆写' : 'PDF 自动提取'}
                </span>
              </div>
              {pdfStatusMeta.hint && (
                <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">{pdfStatusMeta.hint}</p>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                求职意向标签（逗号分隔，用于归类与检索）
              </label>
              <input
                type="text"
                value={intentsCsv}
                onChange={(e) => setIntentsCsv(e.target.value)}
                placeholder="例如：后端开发, AI 平台工程"
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-[var(--text-secondary)]">
                  供 AI 读取的纯文本内容（支持人工修订）
                </label>
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                  {manualText.length} 字符
                </span>
              </div>
              <textarea
                rows={18}
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder="若 PDF 为扫描件或排版乱序，请在此粘贴清晰文本并点击右上角「保存母版」…"
                className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-xs leading-relaxed outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>
        </div>
      )}

      {/* Slide-Over Theme Preset & Scoped CSS Drawer */}
      {showThemeDrawer && resume.sourceType === 'markdown' && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingTheme) setShowThemeDrawer(false)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="主题预设与声明式排版"
            className="flex h-full w-full max-w-md flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
              <div>
                <h2 className="text-sm font-semibold">主题预设与声明式排版</h2>
                <p className="text-[11px] text-[var(--text-muted)]">
                  实时生效预览，内置主题只读，可随时另存为自定义主题
                </p>
              </div>
              <button
                type="button"
                aria-label="关闭主题抽屉"
                disabled={savingTheme}
                onClick={() => {
                  if (!savingTheme) setShowThemeDrawer(false)
                }}
                className="rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] disabled:opacity-60"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
              <div>
                <label className="block font-medium text-[var(--text-secondary)]">
                  选择基础主题
                </label>
                <select
                  value={activeThemeId}
                  onChange={(e) => handleSelectTheme(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
                >
                  {themes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} {t.isBuiltin ? '（内置）' : '（自定义）'}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[var(--text-secondary)]">
                    版式风格
                  </label>
                  <select
                    value={draftTokens.layoutVariant}
                    onChange={(e) =>
                      setDraftTokens({
                        ...draftTokens,
                        layoutVariant: e.target.value as ThemeTokens['layoutVariant'],
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
                  >
                    {LAYOUT_VARIANTS.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-[var(--text-secondary)]">
                    字体风格
                  </label>
                  <select
                    value={draftTokens.fontFamily}
                    onChange={(e) =>
                      setDraftTokens({
                        ...draftTokens,
                        fontFamily: e.target.value as ThemeTokens['fontFamily'],
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
                  >
                    {FONT_FAMILIES.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-[var(--text-secondary)]">
                    章节标题样式
                  </label>
                  <select
                    value={draftTokens.sectionHeadingStyle}
                    onChange={(e) =>
                      setDraftTokens({
                        ...draftTokens,
                        sectionHeadingStyle: e.target
                          .value as ThemeTokens['sectionHeadingStyle'],
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
                  >
                    {SECTION_HEADING_STYLES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-[var(--text-secondary)]">
                    列表符号
                  </label>
                  <select
                    value={draftTokens.bulletStyle}
                    onChange={(e) =>
                      setDraftTokens({
                        ...draftTokens,
                        bulletStyle: e.target.value as ThemeTokens['bulletStyle'],
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
                  >
                    {BULLET_STYLES.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Numeric Sliders */}
              <div className="space-y-3">
                <div>
                  <div className="flex justify-between">
                    <span className="text-[var(--text-secondary)]">页边距 (mm)</span>
                    <span className="tabular-nums font-medium">{draftTokens.pageMarginMm} mm</span>
                  </div>
                  <input
                    type="range"
                    min={8}
                    max={22}
                    step={0.5}
                    value={draftTokens.pageMarginMm}
                    onChange={(e) =>
                      setDraftTokens({ ...draftTokens, pageMarginMm: Number(e.target.value) })
                    }
                    className="mt-1 w-full"
                  />
                </div>

                <div>
                  <div className="flex justify-between">
                    <span className="text-[var(--text-secondary)]">正文字号 (px)</span>
                    <span className="tabular-nums font-medium">
                      {draftTokens.baseFontSizePx} px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={10.5}
                    max={15.5}
                    step={0.2}
                    value={draftTokens.baseFontSizePx}
                    onChange={(e) =>
                      setDraftTokens({ ...draftTokens, baseFontSizePx: Number(e.target.value) })
                    }
                    className="mt-1 w-full"
                  />
                </div>

                <div>
                  <div className="flex justify-between">
                    <span className="text-[var(--text-secondary)]">行距 (line-height)</span>
                    <span className="tabular-nums font-medium">{draftTokens.lineHeight}</span>
                  </div>
                  <input
                    type="range"
                    min={1.2}
                    max={1.8}
                    step={0.02}
                    value={draftTokens.lineHeight}
                    onChange={(e) =>
                      setDraftTokens({ ...draftTokens, lineHeight: Number(e.target.value) })
                    }
                    className="mt-1 w-full"
                  />
                </div>
              </div>

              {/* Colors */}
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    ['primaryColor', '主标题色'],
                    ['accentColor', '强调 / 指标色'],
                    ['bodyTextColor', '正文色'],
                    ['mutedTextColor', '辅助灰字色'],
                  ] as const
                ).map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                  >
                    <span className="text-[var(--text-secondary)]">{label}</span>
                    <input
                      type="color"
                      value={draftTokens[key]}
                      onChange={(e) =>
                        setDraftTokens({ ...draftTokens, [key]: e.target.value })
                      }
                      className="h-5 w-7 cursor-pointer border-0 bg-transparent p-0"
                    />
                  </label>
                ))}
              </div>

              {/* Toggles */}
              <div className="space-y-2">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draftTokens.highlightNumbers}
                    onChange={(e) =>
                      setDraftTokens({ ...draftTokens, highlightNumbers: e.target.checked })
                    }
                  />
                  <span>高亮量化指标（自动排除 v2.0 版本号与 4 位年份）</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={draftTokens.showPhoto}
                    onChange={(e) =>
                      setDraftTokens({ ...draftTokens, showPhoto: e.target.checked })
                    }
                  />
                  <span>在页眉显示个人资料中的证件照</span>
                </label>
              </div>

              {/* Advanced Scoped CSS */}
              <div>
                <label className="block font-medium text-[var(--text-secondary)]">
                  高级受限 Scoped CSS（可选，经 css-tree AST 校验）
                </label>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  自动限定在 <code>.resume-page</code> 内，禁止 <code>url()</code>、
                  <code>@import</code> 与 <code>@font-face</code>。
                </p>
                <textarea
                  rows={5}
                  value={draftScopedCss}
                  onChange={(e) => setDraftScopedCss(e.target.value)}
                  placeholder=".resume-section { margin-top: 10px; }"
                  className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block font-medium text-[var(--text-secondary)]">
                  自定义主题名称（另存为新主题时填写）
                </label>
                <input
                  type="text"
                  value={customThemeName}
                  onChange={(e) => setCustomThemeName(e.target.value)}
                  placeholder="例如：我的 1 页紧凑蓝主题"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 outline-none focus:border-[var(--accent)]"
                />
              </div>

              {themeFeedback && (
                <p className="rounded-lg bg-[var(--bg-subtle)] px-3 py-2 text-[11px] text-[var(--text-primary)]">
                  {themeFeedback}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
              {currentTheme && !currentTheme.isBuiltin && (
                <button
                  type="button"
                  disabled={savingTheme}
                  onClick={() => handleSaveThemeChanges(false)}
                  className="rounded-lg border border-[var(--border-strong)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                >
                  更新当前主题
                </button>
              )}
              <button
                type="button"
                disabled={savingTheme}
                onClick={() => handleSaveThemeChanges(true)}
                className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {savingTheme ? '校验保存中…' : '另存为新主题'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
