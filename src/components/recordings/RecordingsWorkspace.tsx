'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { parseApiError, safeJson } from '@/lib/api-client'
import { ChevronDown, ChevronUp, Download, FileText, Link2, Loader2, Mic, Trash2, Upload } from 'lucide-react'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useToast } from '@/components/ui/ToastProvider'

export interface RecordingLibraryItem {
  id: string
  interviewId: string | null
  assetId: string
  title: string
  durationSec: number | null
  transcriptRevision: number
  version: number
  updatedAt: string
  streamUrl: string
  companyName: string | null
  applicationId: string | null
  roleTitle: string | null
  roundNumber: number | null
  roundName: string | null
  asset: {
    originalName: string
    mimeType: string
    byteSize: number
  }
}

export interface InterviewTargetOption {
  interviewId: string
  label: string
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function RecordingsWorkspace({
  initialItems,
  interviewOptions,
}: {
  initialItems: RecordingLibraryItem[]
  interviewOptions: InterviewTargetOption[]
}) {
  const [items, setItems] = useState(initialItems)
  const [filter, setFilter] = useState<'all' | 'unassigned'>('all')
  const [uploading, setUploading] = useState(false)
  const toast = useToast()
  const [error, setError] = useState<string | null>(null)
  const [pendingArchive, setPendingArchive] = useState<RecordingLibraryItem | null>(null)
  const [archiving, setArchiving] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null)
  const [assigningId, setAssigningId] = useState<string | null>(null)
  const detailAbortRef = useRef<AbortController | null>(null)
  const expandedIdRef = useRef<string | null>(null)

  useEffect(() => {
    expandedIdRef.current = expandedId
  }, [expandedId])

  useEffect(() => {
    return () => {
      detailAbortRef.current?.abort()
    }
  }, [])
  const [detailsMap, setDetailsMap] = useState<
    Record<string, { transcriptMd: string; aiSummaryMd: string }>
  >({})

  const unassignedCount = items.filter((r) => !r.interviewId).length
  const visibleItems = filter === 'unassigned' ? items.filter((r) => !r.interviewId) : items

  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    setError(null)
    try {
      const mimeType = file.type || 'audio/mpeg'
      const presignRes = await fetch('/api/assets/presign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: 'recording',
          originalName: file.name,
          mimeType,
          byteSize: file.size,
        }),
      })
      const presignData = await safeJson<{
        assetId?: string
        upload?: { url: string; headers?: Record<string, string> }
        error?: { code?: string; message?: string }
      }>(presignRes)
      if (!presignRes.ok || !presignData?.assetId || !presignData.upload) {
        throw new Error(parseApiError(presignRes, presignData, '获取上传凭证失败').message)
      }

      const putRes = await fetch(presignData.upload.url, {
        method: 'PUT',
        headers: presignData.upload.headers ?? { 'Content-Type': mimeType },
        body: file,
      })
      if (!putRes.ok) {
        throw new Error(`上传音频失败 (HTTP ${putRes.status})`)
      }

      const completeRes = await fetch(`/api/assets/${presignData.assetId}/complete`, {
        method: 'POST',
      })
      const completeData = (await completeRes.json()) as { error?: { message?: string } }
      if (!completeRes.ok) {
        throw new Error(completeData.error?.message ?? '文件魔数校验失败')
      }

      const createRes = await fetch('/api/recordings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: presignData.assetId,
          title: file.name.replace(/\.[^.]+$/, ''),
        }),
      })
      const createdData = (await createRes.json()) as {
        recording?: RecordingLibraryItem
        error?: { message?: string }
      }
      if (!createRes.ok || !createdData.recording) {
        throw new Error(createdData.error?.message ?? '保存录音记录失败')
      }

      setItems((prev) => [createdData.recording!, ...prev])
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传失败')
    } finally {
      setUploading(false)
      e.target.value = ''
    }
  }

  async function handleAssignInterview(recording: RecordingLibraryItem, interviewId: string) {
    if (assigningId === recording.id) return
    setAssigningId(recording.id)
    setError(null)
    try {
      const res = await fetch(`/api/recordings/${recording.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedVersion: recording.version,
          interviewId: interviewId || null,
        }),
      })
      const data = await safeJson<{ recording?: RecordingLibraryItem; error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !data?.recording) {
        setError(parseApiError(res, data, '更新录音关联失败').message)
        return
      }
      setItems((prev) => prev.map((item) => (item.id === recording.id ? data.recording! : item)))
    } catch {
      setError('网络异常，更新录音关联失败')
    } finally {
      setAssigningId((cur) => (cur === recording.id ? null : cur))
    }
  }

  async function handleConfirmArchive() {
    if (!pendingArchive || archiving) return
    setArchiving(true)
    setError(null)
    try {
      const res = await fetch(`/api/recordings/${pendingArchive.id}`, { method: 'DELETE' })
      if (!res.ok) {
        const data = await safeJson(res)
        setError(parseApiError(res, data, '归档录音失败').message)
        setPendingArchive(null)
        return
      }
      setItems((prev) => prev.filter((item) => item.id !== pendingArchive.id))
      toast.success(`已归档录音「${pendingArchive.title}」`)
      setPendingArchive(null)
    } catch {
      setError('网络异常，归档录音失败')
      setPendingArchive(null)
    } finally {
      setArchiving(false)
    }
  }

  async function handleToggleTranscript(recId: string) {
    if (expandedId === recId) {
      detailAbortRef.current?.abort()
      setExpandedId(null)
      return
    }
    detailAbortRef.current?.abort()
    setExpandedId(recId)
    if (detailsMap[recId]) return
    const controller = new AbortController()
    detailAbortRef.current = controller
    setLoadingDetailId(recId)
    try {
      const res = await fetch(`/api/recordings/${recId}`, { signal: controller.signal })
      const data = await safeJson<{
        recording?: { transcriptMd?: string; aiSummaryMd?: string }
      }>(res)
      if (controller.signal.aborted) return
      if (res.ok && data?.recording) {
        setDetailsMap((prev) => ({
          ...prev,
          [recId]: {
            transcriptMd: data.recording?.transcriptMd ?? '',
            aiSummaryMd: data.recording?.aiSummaryMd ?? '',
          },
        }))
      } else if (expandedIdRef.current === recId) {
        toast.error('读取逐字稿失败，请稍后重试')
        setExpandedId(null)
      }
    } catch {
      if (controller.signal.aborted) return
      if (expandedIdRef.current === recId) {
        toast.error('网络异常，读取逐字稿失败')
        setExpandedId(null)
      }
    } finally {
      setLoadingDetailId((cur) => (cur === recId ? null : cur))
    }
  }

  return (
    <div className="space-y-5">
      <ConfirmDialog
        open={Boolean(pendingArchive)}
        title="归档面试录音"
        description={`确认归档录音「${pendingArchive?.title ?? ''}」？归档后不会物理删除原始音频资产。`}
        confirmLabel="确认归档"
        tone="danger"
        busy={archiving}
        onConfirm={handleConfirmArchive}
        onCancel={() => setPendingArchive(null)}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`rounded-md px-3 py-1.5 font-medium ${
              filter === 'all' ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
            }`}
          >
            全部录音 ({items.length})
          </button>
          <button
            type="button"
            onClick={() => setFilter('unassigned')}
            className={`rounded-md px-3 py-1.5 font-medium ${
              filter === 'unassigned'
                ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)]'
                : 'text-[var(--text-muted)]'
            }`}
          >
            未关联录音箱 ({unassignedCount})
          </button>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]">
          <Upload className="h-3.5 w-3.5" />
          <span>{uploading ? '上传并验真中…' : '上传原始录音'}</span>
          <input
            type="file"
            accept="audio/*"
            disabled={uploading}
            onChange={handleUpload}
            className="hidden"
          />
        </label>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-[var(--danger)]">
          {error}
        </p>
      )}

      {visibleItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-10 text-center">
          <Mic className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
          <p className="mt-3 text-sm font-medium">
            {filter === 'unassigned' ? '未关联录音箱已清空' : '暂无面试录音'}
          </p>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            上传原始音频文件后自动进行精确大小与魔数验真，支持随时关联到具体面试轮次与拖拽回放。
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {visibleItems.map((rec) => (
            <div
              key={rec.id}
              className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold">{rec.title}</h3>
                  <p className="tabular-nums mt-1 text-xs text-[var(--text-muted)]">
                    {rec.asset.originalName} · {formatBytes(rec.asset.byteSize)} · 逐字稿 r{rec.transcriptRevision}
                  </p>
                  {rec.companyName && rec.applicationId && rec.interviewId ? (
                    <Link
                      href={`/applications/${rec.applicationId}/interviews/${rec.interviewId}`}
                      className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
                    >
                      <Link2 className="h-3.5 w-3.5" />
                      {rec.companyName} · {rec.roleTitle} · 第 {rec.roundNumber} 轮（{rec.roundName}）
                    </Link>
                  ) : (
                    <span className="mt-1.5 inline-flex rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-[var(--warning)]">
                      待关联面试轮次
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {interviewOptions.length > 0 && (
                    <select
                      aria-label="关联到面试轮次"
                      disabled={assigningId === rec.id}
                      value={rec.interviewId ?? ''}
                      onChange={(e) => handleAssignInterview(rec, e.target.value)}
                      className="max-w-60 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
                    >
                      <option value="">未关联（保留在录音箱）</option>
                      {interviewOptions.map((opt) => (
                        <option key={opt.interviewId} value={opt.interviewId}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  )}

                  <a
                    href={`${rec.streamUrl}?download=1`}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] px-2.5 py-1.5 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <Download className="h-3.5 w-3.5" /> 下载
                  </a>

                  <button
                    type="button"
                    onClick={() => setPendingArchive(rec)}
                    aria-label="归档录音"
                    className="rounded-lg border border-[var(--border-subtle)] p-1.5 text-[var(--danger)] hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <audio controls preload="metadata" src={rec.streamUrl} className="mt-4 w-full" />

              <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
                <button
                  type="button"
                  onClick={() => void handleToggleTranscript(rec.id)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>{expandedId === rec.id ? '收起逐字稿与 AI 总结' : '查看逐字稿与 AI 总结'}</span>
                  {expandedId === rec.id ? (
                    <ChevronUp className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>

                {expandedId === rec.id && (
                  <div className="mt-3 space-y-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs">
                    {loadingDetailId === rec.id ? (
                      <div className="flex items-center gap-2 text-[var(--text-muted)]">
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>正在读取逐字稿内容…</span>
                      </div>
                    ) : (
                      <>
                        {detailsMap[rec.id]?.aiSummaryMd && (
                          <div>
                            <p className="font-medium text-[var(--text-primary)]">AI 复盘总结</p>
                            <p className="mt-1 whitespace-pre-wrap leading-relaxed text-[var(--text-secondary)]">
                              {detailsMap[rec.id]?.aiSummaryMd}
                            </p>
                          </div>
                        )}
                        <div>
                          <p className="font-medium text-[var(--text-primary)]">逐字稿</p>
                          {detailsMap[rec.id]?.transcriptMd ? (
                            <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap leading-relaxed text-[var(--text-secondary)]">
                              {detailsMap[rec.id]?.transcriptMd}
                            </p>
                          ) : (
                            <p className="mt-1 text-[var(--text-muted)]">
                              尚未写入逐字稿。可在关联的面试轮次详情页或通过 MCP 写入逐字稿与复盘。
                            </p>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
