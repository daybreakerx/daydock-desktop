'use client'

import { useState } from 'react'
import { useEscapeKey } from '../../lib/use-escape-key'
import {
  AlertCircle,
  ExternalLink,
  FileCheck2,
  FileText,
  History,
  Lock,
  RefreshCw,
  Upload,
} from 'lucide-react'

export interface SnapshotArtifactView {
  id: string
  assetId: string
  artifactOrigin: 'actual_submitted_pdf' | 'master_uploaded_pdf' | 'derived_render_pdf'
  sha256: string
  userVerified: boolean
  isCurrent: boolean
  createdAt: string
  originalName?: string
  byteSize?: number
}

export interface SnapshotView {
  id: string
  sourceResumeId: string | null
  supersedesSnapshotId: string | null
  sourceType: 'markdown' | 'uploaded_pdf'
  label: string
  intentSelected: string | null
  hasHtmlSnapshot: boolean
  extractionStatus: string | null
  textSource: string | null
  isActive: boolean
  correctionReason: string | null
  createdAt: string
  artifacts: SnapshotArtifactView[]
  currentArtifact: SnapshotArtifactView | null
}

export interface MasterResumeOption {
  id: string
  title: string
  sourceType: 'markdown' | 'uploaded_pdf'
  intents: string[]
}

function renderArtifactBadge(artifact: SnapshotArtifactView | null) {
  if (!artifact) {
    return {
      text: '待补传 PDF',
      tone: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      isPending: true,
    }
  }
  if (
    artifact.artifactOrigin === 'actual_submitted_pdf' ||
    artifact.artifactOrigin === 'master_uploaded_pdf'
  ) {
    return {
      text: '🔒 已归档实际投递 PDF',
      tone: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
      isPending: false,
    }
  }
  return {
    text: artifact.userVerified
      ? '📄 已核验派生 PDF'
      : '📄 已生成派生 PDF（未核验为原发件）',
    tone: 'bg-blue-500/12 text-blue-700 dark:text-blue-300',
    isPending: false,
  }
}

export function ApplicationSnapshotCard({
  applicationId,
  initialSnapshots,
  masterResumes,
}: {
  applicationId: string
  initialSnapshots: SnapshotView[]
  masterResumes: MasterResumeOption[]
}) {
  const [snapshots, setSnapshots] = useState<SnapshotView[]>(initialSnapshots)
  const [showBindModal, setShowBindModal] = useState(false)
  const [showAttachModal, setShowAttachModal] = useState(false)
  const [showHistory, setShowHistory] = useState(false)

  // Bind / Supersede form state
  const [selectedResumeId, setSelectedResumeId] = useState<string>(
    masterResumes[0]?.id ?? '',
  )
  const [selectedIntent, setSelectedIntent] = useState<string>('')
  const [label, setLabel] = useState<string>('')
  const [correctionReason, setCorrectionReason] = useState<string>('')
  const [bindPdfFile, setBindPdfFile] = useState<File | null>(null)
  const [bindOrigin, setBindOrigin] = useState<
    'actual_submitted_pdf' | 'derived_render_pdf'
  >('actual_submitted_pdf')
  const [binding, setBinding] = useState(false)
  const [bindError, setBindError] = useState<string | null>(null)

  // Attach artifact modal state
  const [attachFile, setAttachFile] = useState<File | null>(null)
  const [attachOrigin, setAttachOrigin] = useState<
    'actual_submitted_pdf' | 'derived_render_pdf'
  >('actual_submitted_pdf')
  const [attaching, setAttaching] = useState(false)
  useEscapeKey(showBindModal && !binding, () => setShowBindModal(false))
  useEscapeKey(showAttachModal && !attaching, () => setShowAttachModal(false))
  const [attachError, setAttachError] = useState<string | null>(null)

  const activeSnapshot = snapshots.find((s) => s.isActive) ?? null
  const historySnapshots = snapshots.filter((s) => !s.isActive)
  const selectedMaster = masterResumes.find((r) => r.id === selectedResumeId) ?? null
  const badge = activeSnapshot ? renderArtifactBadge(activeSnapshot.currentArtifact) : null

  async function uploadSnapshotPdfAsset(file: File): Promise<string> {
    const presignRes = await fetch('/api/assets/presign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        category: 'snapshot_pdf',
        originalName: file.name,
        mimeType: 'application/pdf',
        byteSize: file.size,
      }),
    })
    const presignData = (await presignRes.json()) as {
      assetId?: string
      upload?: { url: string; headers: Record<string, string> }
      error?: { message?: string }
    }
    if (!presignRes.ok || !presignData.assetId || !presignData.upload) {
      throw new Error(presignData.error?.message ?? '签发 PDF 上传链接失败')
    }
    const putRes = await fetch(presignData.upload.url, {
      method: 'PUT',
      headers: presignData.upload.headers,
      body: file,
    })
    if (!putRes.ok) {
      throw new Error(`上传 PDF 失败（HTTP ${putRes.status}）`)
    }
    const completeRes = await fetch(`/api/assets/${presignData.assetId}/complete`, {
      method: 'POST',
    })
    const completeData = (await completeRes.json()) as { error?: { message?: string } }
    if (!completeRes.ok) {
      throw new Error(completeData.error?.message ?? 'PDF 校验转正失败')
    }
    return presignData.assetId
  }

  async function refreshSnapshots() {
    const res = await fetch(`/api/applications/${applicationId}/snapshots`)
    if (!res.ok) return
    const data = (await res.json()) as { snapshots?: SnapshotView[] }
    if (Array.isArray(data.snapshots)) {
      setSnapshots(data.snapshots)
    }
  }

  async function handleBindSnapshot(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedResumeId) {
      setBindError('请先在「简历中心」创建或上传至少一份简历母版')
      return
    }
    if (activeSnapshot && !correctionReason.trim()) {
      setBindError('替换已生效投递快照时必须填写更正原因，系统将追加新版本并保留历史留痕')
      return
    }
    setBinding(true)
    setBindError(null)
    try {
      let submittedPdfAssetId: string | undefined
      if (bindPdfFile) {
        submittedPdfAssetId = await uploadSnapshotPdfAsset(bindPdfFile)
      }

      const res = await fetch(`/api/applications/${applicationId}/snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceResumeId: selectedResumeId,
          label: label.trim() || undefined,
          intentSelected: selectedIntent.trim() || undefined,
          correctionReason: activeSnapshot ? correctionReason.trim() : undefined,
          submittedPdfAssetId,
          artifactOrigin: submittedPdfAssetId ? bindOrigin : undefined,
        }),
      })
      const data = (await res.json()) as { error?: { message?: string } }
      if (!res.ok) {
        setBindError(data.error?.message ?? '冻结快照失败')
        return
      }
      await refreshSnapshots()
      setShowBindModal(false)
      setCorrectionReason('')
      setLabel('')
      setBindPdfFile(null)
    } catch (err) {
      setBindError(err instanceof Error ? err.message : '操作失败')
    } finally {
      setBinding(false)
    }
  }

  async function handleAttachArtifact(e: React.FormEvent) {
    e.preventDefault()
    if (!activeSnapshot || !attachFile) {
      setAttachError('请选择要补传的 PDF 文件')
      return
    }
    setAttaching(true)
    setAttachError(null)
    try {
      const assetId = await uploadSnapshotPdfAsset(attachFile)
      const res = await fetch(`/api/snapshots/${activeSnapshot.id}/artifacts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId,
          artifactOrigin: attachOrigin,
        }),
      })
      const data = (await res.json()) as { error?: { message?: string } }
      if (!res.ok) {
        setAttachError(data.error?.message ?? '关联 PDF 产物失败')
        return
      }
      await refreshSnapshots()
      setShowAttachModal(false)
      setAttachFile(null)
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : '补传失败')
    } finally {
      setAttaching(false)
    }
  }

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold">已投递简历快照（不可变留档）</h2>
            {badge && (
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.tone}`}
              >
                {badge.text}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            冻结后与简历母版完全解耦，后续修改或删除母版绝不影响该岗位的历史投递记录。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeSnapshot && (
            <button
              type="button"
              onClick={() => {
                setAttachError(null)
                setAttachFile(null)
                setAttachOrigin('actual_submitted_pdf')
                setShowAttachModal(true)
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)]"
            >
              <Upload className="h-3.5 w-3.5" />
              {activeSnapshot.currentArtifact ? '补传 / 替换 PDF 成稿' : '立即补传 PDF'}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setBindError(null)
              setSelectedResumeId(masterResumes[0]?.id ?? '')
              setSelectedIntent(masterResumes[0]?.intents[0] ?? '')
              setLabel('')
              setCorrectionReason('')
              setBindPdfFile(null)
              setShowBindModal(true)
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
          >
            {activeSnapshot ? (
              <>
                <RefreshCw className="h-3.5 w-3.5" /> 更正已绑版本
              </>
            ) : (
              <>
                <FileCheck2 className="h-3.5 w-3.5" /> 冻结绑定投递简历
              </>
            )}
          </button>
        </div>
      </div>

      {!activeSnapshot ? (
        <div className="mt-4 flex items-center gap-2 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-4 py-3 text-xs text-[var(--text-secondary)]">
          <AlertCircle className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <span>
            尚未绑定投递简历快照。点击右上角「冻结绑定投递简历」，即可永久保留本次投递给面试官的简历版本。
          </span>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                <FileText className="h-4 w-4 text-[var(--text-muted)]" />
                <span>{activeSnapshot.label}</span>
                {activeSnapshot.intentSelected && (
                  <span className="rounded bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                    意向：{activeSnapshot.intentSelected}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                冻结时间：{activeSnapshot.createdAt.slice(0, 16).replace('T', ' ')} · 来源：
                {activeSnapshot.sourceType === 'markdown' ? 'Markdown 母版' : '自备 PDF 母版'}
                {activeSnapshot.correctionReason
                  ? ` · 更正说明：${activeSnapshot.correctionReason}`
                  : ''}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeSnapshot.hasHtmlSnapshot && (
                <a
                  href={`/api/snapshots/${activeSnapshot.id}/html`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> 查看冻结 HTML
                </a>
              )}
              {activeSnapshot.currentArtifact && (
                <a
                  href={`/api/assets/${activeSnapshot.currentArtifact.assetId}/stream`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                >
                  <ExternalLink className="h-3.5 w-3.5" /> 打开已归档 PDF
                </a>
              )}
            </div>
          </div>

          {historySnapshots.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowHistory((v) => !v)}
                className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <History className="h-3.5 w-3.5" />
                {showHistory ? '收起' : '查看'}历史更正记录（{historySnapshots.length} 条）
              </button>
              {showHistory && (
                <div className="mt-2 space-y-1.5">
                  {historySnapshots.map((old) => (
                    <div
                      key={old.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)]"
                    >
                      <span>
                        已取代 · {old.label}
                        {old.intentSelected ? `（${old.intentSelected}）` : ''}
                      </span>
                      <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                        {old.createdAt.slice(0, 16).replace('T', ' ')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Bind / Supersede Modal */}
      {showBindModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !binding) setShowBindModal(false)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="绑定投递简历快照"
            className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xl"
          >
            <h3 className="text-base font-semibold">
              {activeSnapshot ? '更正已绑定的投递简历' : '冻结并绑定投递简历'}
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              {activeSnapshot
                ? '原冻结内容不会被原地篡改；系统将把旧版本置为历史记录，并追加一条新的不可变快照。'
                : '将立即冻结所选母版当时的 Markdown / 主题 / HTML 或 PDF 文本内容作为本岗位投递真源。'}
            </p>

            <form onSubmit={handleBindSnapshot} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  选择简历母版
                </label>
                <select
                  required
                  value={selectedResumeId}
                  onChange={(e) => {
                    const nextId = e.target.value
                    setSelectedResumeId(nextId)
                    const nextMaster = masterResumes.find((r) => r.id === nextId)
                    setSelectedIntent(nextMaster?.intents[0] ?? '')
                  }}
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                >
                  {masterResumes.length === 0 ? (
                    <option value="">（暂无母版，请先前往简历中心创建）</option>
                  ) : (
                    masterResumes.map((r) => (
                      <option key={r.id} value={r.id}>
                        [{r.sourceType === 'markdown' ? 'MD' : 'PDF'}] {r.title}
                      </option>
                    ))
                  )}
                </select>
              </div>

              {selectedMaster && selectedMaster.intents.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    本次投递选用的求职意向
                  </label>
                  <select
                    value={selectedIntent}
                    onChange={(e) => setSelectedIntent(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                  >
                    {selectedMaster.intents.map((intent) => (
                      <option key={intent} value={intent}>
                        {intent}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                  快照标签（选填，默认沿用母版名）
                </label>
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="例如：投递后端岗定稿 v2"
                  className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                />
              </div>

              {activeSnapshot && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    更正原因（必填，记入审计链）
                  </label>
                  <input
                    type="text"
                    required
                    value={correctionReason}
                    onChange={(e) => setCorrectionReason(e.target.value)}
                    placeholder="例如：之前误绑成旧版，实际发给 HR 的是最新修订版"
                    className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                  />
                </div>
              )}

              {selectedMaster?.sourceType === 'markdown' && (
                <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3">
                  <label className="block text-xs font-medium text-[var(--text-secondary)]">
                    同时归档本次发出的 PDF 成稿（可选，亦可稍后补传）
                  </label>
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    onChange={(e) => setBindPdfFile(e.target.files?.[0] ?? null)}
                    className="block w-full text-xs text-[var(--text-secondary)]"
                  />
                  {bindPdfFile && (
                    <div className="flex gap-3 pt-1 text-xs">
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="radio"
                          name="bindOrigin"
                          checked={bindOrigin === 'actual_submitted_pdf'}
                          onChange={() => setBindOrigin('actual_submitted_pdf')}
                        />
                        实际发给面试官的原件 PDF
                      </label>
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="radio"
                          name="bindOrigin"
                          checked={bindOrigin === 'derived_render_pdf'}
                          onChange={() => setBindOrigin('derived_render_pdf')}
                        />
                        事后重新导出的派生 PDF
                      </label>
                    </div>
                  )}
                </div>
              )}

              {bindError && <p className="text-xs text-[var(--danger)]">{bindError}</p>}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={binding}
                  onClick={() => {
                    if (!binding) setShowBindModal(false)
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={binding || masterResumes.length === 0}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
                >
                  {binding ? '冻结中…' : '确认冻结快照'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Attach PDF Artifact Modal */}
      {showAttachModal && activeSnapshot && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          onClick={(e) => {
            if (e.target === e.currentTarget && !attaching) setShowAttachModal(false)
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="补传快照 PDF 产物"
            className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xl"
          >
            <h3 className="text-base font-semibold">补传快照 PDF 产物</h3>
            <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
              补传仅向产物层追加一条 PDF 关联，不会篡改已冻结的 Markdown / HTML 快照正文。请如实选择 PDF 来源：
            </p>

            <form onSubmit={handleAttachArtifact} className="mt-4 space-y-4">
              <div className="space-y-2 text-xs">
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--border-subtle)] p-3">
                  <input
                    type="radio"
                    name="attachOrigin"
                    checked={attachOrigin === 'actual_submitted_pdf'}
                    onChange={() => setAttachOrigin('actual_submitted_pdf')}
                    className="mt-0.5"
                  />
                  <span>
                    <strong className="block font-medium text-[var(--text-primary)]">
                      🔒 实际投递原件 PDF
                    </strong>
                    <span className="text-[var(--text-muted)]">
                      确认为当时直接发给 HR / 面试官的同一份 PDF 文件。
                    </span>
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--border-subtle)] p-3">
                  <input
                    type="radio"
                    name="attachOrigin"
                    checked={attachOrigin === 'derived_render_pdf'}
                    onChange={() => setAttachOrigin('derived_render_pdf')}
                    className="mt-0.5"
                  />
                  <span>
                    <strong className="block font-medium text-[var(--text-primary)]">
                      📄 重新导出的派生 PDF
                    </strong>
                    <span className="text-[var(--text-muted)]">
                      事后由浏览器重新打印生成，将明确标注为「派生件」避免冒充原发件。
                    </span>
                  </span>
                </label>
              </div>

              <div>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  required
                  onChange={(e) => setAttachFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-[var(--text-secondary)]"
                />
              </div>

              {attachError && <p className="text-xs text-[var(--danger)]">{attachError}</p>}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  disabled={attaching}
                  onClick={() => {
                    if (!attaching) setShowAttachModal(false)
                  }}
                  className="rounded-lg border border-[var(--border-subtle)] px-4 py-2 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] disabled:opacity-60"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={attaching}
                  className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
                >
                  {attaching ? '上传校验中…' : '确认补传'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
