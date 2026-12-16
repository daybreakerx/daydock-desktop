'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { useEscapeKey } from '@/lib/use-escape-key'
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  FileCode2,
  FileText,
  Plus,
  Search,
  Upload,
} from 'lucide-react'

export interface ResumeListItem {
  id: string
  title: string
  sourceType: 'markdown' | 'uploaded_pdf'
  intents: string[]
  themeId: string | null
  pdfAssetId: string | null
  extractionStatus: string | null
  textSource: string | null
  markdownCharCount: number
  extractedTextCharCount: number
  isArchived: boolean
  version: number
  updatedAt: string
}

const STARTER_MARKDOWN = `---
name: 你的姓名
intent: 后端开发工程师, AI 应用工程师
phone: 138-0000-0000
email: owner@example.com
github: github.com/your-handle
location: 上海
---

## 教育背景

### 示例大学 ｜ 计算机科学与技术（本科） ｜ 2020.09 – 2024.06
- 主修课程：数据结构与算法、操作系统、计算机网络、数据库系统

## 工作与项目经历

### 示例科技 ｜ 后端研发工程师 ｜ 2024.07 – 至今
技术栈：TypeScript、Next.js、PostgreSQL、Redis ｜ [项目文档](https://example.test)
项目背景：负责核心工作台与异步任务编排引擎的设计与性能优化。
- 重构任务调度链路与索引策略，核心查询 P99 延迟降低 **42%**，高峰吞吐提升至 **2500+ QPS**
- 推动多端资产同步机制落地，线上发布故障率下降 **60%**（基于 Node.js v24 与 PG16）

## 专业技能
- 编程语言：TypeScript / Go / SQL，熟悉工程测试与 CI/CD 规范
- 数据存储：熟悉 PostgreSQL 索引调优、事务隔离与对象存储架构
`

function getExtractionBadge(status: string | null, textSource: string | null) {
  if (textSource === 'manual_override') {
    return {
      label: 'AI 文本已人工校对',
      className: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
    }
  }
  switch (status) {
    case 'ok':
      return {
        label: '文本提取正常',
        className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
      }
    case 'low_text_warning':
      return {
        label: '文本偏少 · 建议校对',
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      }
    case 'empty_or_scanned':
      return {
        label: '扫描件 / 无文本层',
        className: 'bg-red-500/12 text-red-700 dark:text-red-300',
      }
    case 'failed':
      return {
        label: '提取失败 · 需补录文本',
        className: 'bg-red-500/12 text-red-700 dark:text-red-300',
      }
    default:
      return null
  }
}

export function ResumesWorkspace({
  initialItems,
}: {
  initialItems: ResumeListItem[]
}) {
  const router = useRouter()
  const [items, setItems] = useState<ResumeListItem[]>(initialItems)
  const [filterType, setFilterType] = useState<'all' | 'markdown' | 'uploaded_pdf'>('all')
  const [query, setQuery] = useState('')

  // Create Markdown modal state
  const [showMdModal, setShowMdModal] = useState(false)
  const [mdTitle, setMdTitle] = useState('')
  const [mdContent, setMdContent] = useState(STARTER_MARKDOWN)
  const [creatingMd, setCreatingMd] = useState(false)
  const [mdError, setMdError] = useState<string | null>(null)
  const mdFileInputRef = useRef<HTMLInputElement | null>(null)

  // Upload PDF modal state
  const [showPdfModal, setShowPdfModal] = useState(false)
  const [pdfTitle, setPdfTitle] = useState('')
  const [pdfFile, setPdfFile] = useState<File | null>(null)
  const [uploadingPdf, setUploadingPdf] = useState(false)
  useEscapeKey(showMdModal && !creatingMd, () => setShowMdModal(false))
  useEscapeKey(showPdfModal && !uploadingPdf, () => setShowPdfModal(false))
  const [pdfError, setPdfError] = useState<string | null>(null)

  const filtered = items.filter((item) => {
    if (filterType !== 'all' && item.sourceType !== filterType) return false
    if (!query.trim()) return true
    const q = query.trim().toLowerCase()
    return (
      item.title.toLowerCase().includes(q) ||
      item.intents.some((intent) => intent.toLowerCase().includes(q))
    )
  })

  async function handleImportMdFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const text = await file.text()
      setMdContent(text)
      if (!mdTitle.trim()) {
        setMdTitle(file.name.replace(/\.md$/i, ''))
      }
    } catch {
      setMdError('读取本地 Markdown 文件失败，请重试')
    } finally {
      e.target.value = ''
    }
  }

  async function handleCreateMarkdown(e: React.FormEvent) {
    e.preventDefault()
    if (!mdTitle.trim() || !mdContent.trim()) return
    setCreatingMd(true)
    setMdError(null)
    try {
      const res = await fetch('/api/resumes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'markdown',
          title: mdTitle.trim(),
          markdownContent: mdContent,
        }),
      })
      const data = (await res.json()) as {
        resume?: { id: string }
        error?: { message?: string }
      }
      if (!res.ok || !data.resume?.id) {
        setMdError(data.error?.message ?? '创建 Markdown 简历失败')
        return
      }
      setShowMdModal(false)
      router.push(`/resumes/${data.resume.id}`)
      router.refresh()
    } catch {
      setMdError('网络异常或服务响应错误，请重试')
    } finally {
      setCreatingMd(false)
    }
  }

  async function handleUploadPdfResume(e: React.FormEvent) {
    e.preventDefault()
    if (!pdfFile) {
      setPdfError('请先选择一个 PDF 简历文件')
      return
    }
    const finalTitle = pdfTitle.trim() || pdfFile.name.replace(/\.pdf$/i, '')
    setUploadingPdf(true)
    setPdfError(null)

    try {
      // Step 1: Presign staging upload
      const presignRes = await fetch('/api/assets/presign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: 'resume_pdf',
          originalName: pdfFile.name,
          mimeType: 'application/pdf',
          byteSize: pdfFile.size,
        }),
      })
      const presignData = (await presignRes.json()) as {
        assetId?: string
        upload?: { url: string; headers: Record<string, string> }
        error?: { message?: string }
      }
      if (!presignRes.ok || !presignData.assetId || !presignData.upload) {
        setPdfError(presignData.error?.message ?? '签发上传地址失败')
        return
      }

      // Step 2: Upload bytes directly to local storage staging
      const putRes = await fetch(presignData.upload.url, {
        method: 'PUT',
        headers: presignData.upload.headers,
        body: pdfFile,
      })
      if (!putRes.ok) {
        setPdfError(`文件上传失败（HTTP ${putRes.status}）`)
        return
      }

      // Step 3: Verify magic bytes & promote staging -> assets
      const completeRes = await fetch(`/api/assets/${presignData.assetId}/complete`, {
        method: 'POST',
      })
      const completeData = (await completeRes.json()) as {
        error?: { message?: string }
      }
      if (!completeRes.ok) {
        setPdfError(completeData.error?.message ?? 'PDF 校验失败，请确认文件未损坏')
        return
      }

      // Step 4: Create uploaded_pdf master resume (triggers unpdf text extraction)
      const createRes = await fetch('/api/resumes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: 'uploaded_pdf',
          title: finalTitle,
          pdfAssetId: presignData.assetId,
        }),
      })
      const createData = (await createRes.json()) as {
        resume?: {
          id: string
          title: string
          sourceType: 'uploaded_pdf'
          intents: string[]
          themeId: string | null
          pdfAssetId: string | null
          extractionStatus: string | null
          textSource: string | null
          extractedText: string | null
          isArchived: boolean
          version: number
          updatedAt: string
        }
        error?: { message?: string }
      }
      if (!createRes.ok || !createData.resume?.id) {
        setPdfError(createData.error?.message ?? '创建 PDF 简历母版失败')
        return
      }

      setItems((prev) => [
        {
          id: createData.resume!.id,
          title: createData.resume!.title,
          sourceType: 'uploaded_pdf',
          intents: createData.resume!.intents ?? [],
          themeId: null,
          pdfAssetId: createData.resume!.pdfAssetId,
          extractionStatus: createData.resume!.extractionStatus,
          textSource: createData.resume!.textSource,
          markdownCharCount: 0,
          extractedTextCharCount: createData.resume!.extractedText?.length ?? 0,
          isArchived: false,
          version: createData.resume!.version,
          updatedAt: createData.resume!.updatedAt,
        },
        ...prev,
      ])
      setShowPdfModal(false)
      router.push(`/resumes/${createData.resume.id}`)
      router.refresh()
    } catch {
      setPdfError('上传过程中发生网络异常，请重试')
    } finally {
      setUploadingPdf(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">简历中心</h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            支持在线 Markdown 主题排版导出，或直接上传你的成品 PDF 简历。投递时可一键冻结不可变快照。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setPdfError(null)
              setPdfTitle('')
              setPdfFile(null)
              setShowPdfModal(true)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
          >
            <Upload className="h-3.5 w-3.5" /> 上传成品 PDF 简历
          </button>
          <button
            type="button"
            onClick={() => {
              setMdError(null)
              setMdTitle('')
              setMdContent(STARTER_MARKDOWN)
              setShowMdModal(true)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            <Plus className="h-3.5 w-3.5" /> 新建 Markdown 简历
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
          {[
            { key: 'all', label: `全部 (${items.length})` },
            {
              key: 'markdown',
              label: `Markdown (${items.filter((i) => i.sourceType === 'markdown').length})`,
            },
            {
              key: 'uploaded_pdf',
              label: `成品 PDF (${items.filter((i) => i.sourceType === 'uploaded_pdf').length})`,
            },
          ].map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setFilterType(opt.key as typeof filterType)}
              className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                filterType === opt.key
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索简历标题或求职意向…"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-1.5 pr-3 pl-8 text-xs outline-none focus:border-[var(--accent)]"
          />
        </div>
      </div>

      {/* Resume Grid */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-12 text-center">
          <FileText className="mx-auto h-9 w-9 text-[var(--text-muted)]" />
          {items.length > 0 ? (
            <>
              <h2 className="mt-3 text-base font-medium">没有匹配的简历母版</h2>
              <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
                当前搜索或来源筛选无结果，可重置筛选查看全部 {items.length} 份简历母版。
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  setFilterType('all')
                }}
                className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
              >
                重置筛选
              </button>
            </>
          ) : (
            <>
              <h2 className="mt-3 text-base font-medium">还没有简历母版</h2>
          <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
            你可以直接导入现有的 `.md` 简历使用安全主题引擎实时排版并导出 A4 PDF，也可以零门槛直接上传自己的成品 PDF 简历供 AI Agent 了解背景。
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                setMdError(null)
                setShowMdModal(true)
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              <FileCode2 className="h-3.5 w-3.5" /> 新建 / 导入 Markdown
            </button>
            <button
              type="button"
              onClick={() => {
                setPdfError(null)
                setPdfFile(null)
                setShowPdfModal(true)
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-medium hover:bg-[var(--bg-subtle)]"
            >
              <Upload className="h-3.5 w-3.5" /> 直接上传 PDF
            </button>
          </div>
            </>
          )}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((item) => {
            const extBadge =
              item.sourceType === 'uploaded_pdf'
                ? getExtractionBadge(item.extractionStatus, item.textSource)
                : null
            return (
              <Link
                key={item.id}
                href={`/resumes/${item.id}`}
                className="group flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 transition-colors hover:border-[var(--border-strong)]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${
                        item.sourceType === 'markdown'
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'bg-violet-500/12 text-violet-700 dark:text-violet-300'
                      }`}
                    >
                      {item.sourceType === 'markdown' ? (
                        <>
                          <FileCode2 className="h-3 w-3" /> Markdown 排版
                        </>
                      ) : (
                        <>
                          <FileText className="h-3 w-3" /> 自备 PDF
                        </>
                      )}
                    </span>
                    <ArrowUpRight className="h-4 w-4 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-[var(--accent)]" />
                  </div>

                  <h3 className="mt-3 text-base font-semibold tracking-tight group-hover:text-[var(--accent)]">
                    {item.title}
                  </h3>

                  {item.intents.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {item.intents.map((intent) => (
                        <span
                          key={intent}
                          className="rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                        >
                          {intent}
                        </span>
                      ))}
                    </div>
                  )}

                  {extBadge && (
                    <div className="mt-3">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${extBadge.className}`}
                      >
                        {item.extractionStatus === 'ok' ||
                        item.textSource === 'manual_override' ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        {extBadge.label}
                      </span>
                    </div>
                  )}
                </div>

                <div className="mt-5 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-[11px] text-[var(--text-muted)] tabular-nums">
                  <span>
                    {item.sourceType === 'markdown'
                      ? `${item.markdownCharCount} 字符 · v${item.version}`
                      : `AI 可读 ${item.extractedTextCharCount} 字 · v${item.version}`}
                  </span>
                  <span>{item.updatedAt.slice(0, 10)}</span>
                </div>
              </Link>
            )
          })}
        </div>
      )}

      {/* Create Markdown Modal */}
      {showMdModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !creatingMd) setShowMdModal(false)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="新建 Markdown 简历母版"
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xl"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold">新建 Markdown 简历母版</h2>
              <button
                type="button"
                onClick={() => mdFileInputRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                <Upload className="h-3.5 w-3.5" /> 从本地 .md 导入
              </button>
              <input
                ref={mdFileInputRef}
                type="file"
                accept=".md,text/markdown,text/plain"
                className="hidden"
                onChange={handleImportMdFile}
              />
            </div>

            <form onSubmit={handleCreateMarkdown} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  母版名称
                </label>
                <input
                  type="text"
                  required
                  value={mdTitle}
                  onChange={(e) => setMdTitle(e.target.value)}
                  placeholder="例如：2026 春招软件工程通用母版"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  Markdown 正文（原生支持 Frontmatter 多意向、全角 ｜ 分栏与数字高亮）
                </label>
                <textarea
                  rows={14}
                  required
                  value={mdContent}
                  onChange={(e) => setMdContent(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs leading-relaxed outline-none focus:border-[var(--accent)]"
                />
              </div>

              {mdError && <p className="text-xs text-[var(--danger)]">{mdError}</p>}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={creatingMd}
                  onClick={() => {
                    if (!creatingMd) setShowMdModal(false)
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={creatingMd}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
                >
                  {creatingMd ? '创建中…' : '创建并进入排版画布'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Upload PDF Modal */}
      {showPdfModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !uploadingPdf) setShowPdfModal(false)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="上传成品 PDF 简历"
            className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xl"
          >
            <h2 className="text-base font-semibold">上传成品 PDF 简历</h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              上传后系统会自动校验 PDF 魔数并提取纯文本供 AI Agent 读取；若为扫描件或字体加密，可在详情页直接手动补录 AI 可读文本。
            </p>

            <form onSubmit={handleUploadPdfResume} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  简历标题（选填，默认取文件名）
                </label>
                <input
                  type="text"
                  value={pdfTitle}
                  onChange={(e) => setPdfTitle(e.target.value)}
                  placeholder="例如：后端架构师定制版 PDF"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  选择 PDF 文件
                </label>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  required
                  onChange={(e) => setPdfFile(e.target.files?.[0] ?? null)}
                  className="mt-1 block w-full text-xs text-[var(--text-secondary)] file:mr-3 file:rounded-lg file:border-0 file:bg-[var(--accent-soft)] file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-[var(--accent)]"
                />
              </div>

              {pdfError && <p className="text-xs text-[var(--danger)]">{pdfError}</p>}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={uploadingPdf}
                  onClick={() => {
                    if (!uploadingPdf) setShowPdfModal(false)
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={uploadingPdf}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
                >
                  {uploadingPdf ? '上传并提取文本中…' : '上传并建档'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
