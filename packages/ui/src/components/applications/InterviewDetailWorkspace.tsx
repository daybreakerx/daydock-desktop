'use client'

import Link from 'next/link'
import { useState } from 'react'
import { parseApiError, safeJson } from '../../lib/api-client'
import { HelpCircle, Mic, Plus, Save, Upload } from 'lucide-react'

interface InterviewRecordingItem {
  id: string
  assetId: string
  title: string
  durationSec: number | null
  transcriptRevision: number
  transcriptMd?: string
  aiSummaryMd?: string
  version?: number
}

interface InterviewDetailProps {
  applicationId: string
  initialDetail: {
    interview: {
      id: string
      roundNumber: number
      roundName: string
      scheduledAt: string | null
      format: string | null
      interviewerInfo: string | null
      notesMd: string
      reflectionMd: string
      rating: number | null
      outcome: string | null
      version: number
    }
    recordings: InterviewRecordingItem[]
  }
}

export function InterviewDetailWorkspace({
  applicationId,
  initialDetail,
}: InterviewDetailProps) {
  const [interview, setInterview] = useState(initialDetail.interview)
  const [recordings, setRecordings] = useState(initialDetail.recordings)
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [quickQuestion, setQuickQuestion] = useState('')
  const [quickAnswer, setQuickAnswer] = useState('')
  const [quickCategory, setQuickCategory] = useState('backend')
  const [addingQuestion, setAddingQuestion] = useState(false)
  const [questionFeedback, setQuestionFeedback] = useState<string | null>(null)

  async function handleAddQuestionToBank(e: React.FormEvent) {
    e.preventDefault()
    if (!quickQuestion.trim()) return
    setAddingQuestion(true)
    setQuestionFeedback(null)
    try {
      const res = await fetch('/api/questions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionMd: quickQuestion.trim(),
          answerMd: quickAnswer.trim(),
          category: quickCategory,
          difficulty: 'medium',
          mastery: 'learning',
          occurrence: { interviewId: interview.id },
        }),
      })
      const data = (await res.json()) as { error?: { message?: string } }
      if (!res.ok) {
        setQuestionFeedback(data.error?.message ?? '沉淀题库失败')
        return
      }
      setQuickQuestion('')
      setQuickAnswer('')
      setQuestionFeedback('已沉淀至全局面试题库，并自动关联本轮面试与公司溯源')
    } catch {
      setQuestionFeedback('网络异常，沉淀失败')
    } finally {
      setAddingQuestion(false)
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setSaveMsg(null)
    try {
      const res = await fetch(`/api/applications/${applicationId}/interviews/${interview.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedVersion: interview.version,
          roundName: interview.roundName,
          format: interview.format || null,
          interviewerInfo: interview.interviewerInfo || null,
          notesMd: interview.notesMd,
          reflectionMd: interview.reflectionMd,
          rating: interview.rating,
          outcome: interview.outcome || null,
        }),
      })
      const updated = await safeJson<typeof interview & { error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !updated?.id) {
        setSaveMsg(parseApiError(res, updated, '保存失败').message)
      } else {
        setInterview(updated)
        setSaveMsg('面试记录已保存')
      }
    } catch {
      setSaveMsg('网络异常，保存失败，请稍后重试')
    } finally {
      setSaving(false)
    }
  }

  async function handleUploadRecording(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    setUploadError(null)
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
        upload?: { url: string; headers: Record<string, string> }
        error?: { code?: string; message?: string }
      }>(presignRes)
      if (!presignRes.ok || !presignData?.assetId || !presignData?.upload) {
        throw new Error(parseApiError(presignRes, presignData, '获取上传凭证失败').message)
      }

      const putRes = await fetch(presignData.upload.url, {
        method: 'PUT',
        headers: presignData.upload.headers,
        body: file,
      })
      if (!putRes.ok) {
        throw new Error(`上传音频失败 (HTTP ${putRes.status})`)
      }

      const completeRes = await fetch(`/api/assets/${presignData.assetId}/complete`, {
        method: 'POST',
      })
      const completeData = await safeJson<{ error?: { code?: string; message?: string } }>(completeRes)
      if (!completeRes.ok) {
        throw new Error(
          parseApiError(completeRes, completeData, '音频验真失败，请确认文件为真实音频格式').message,
        )
      }

      const createRecRes = await fetch('/api/recordings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: presignData.assetId,
          interviewId: interview.id,
          title: file.name.replace(/\.[^.]+$/, ''),
        }),
      })
      const recData = await safeJson<{
        recording?: InterviewRecordingItem
        error?: { code?: string; message?: string }
      }>(createRecRes)
      if (!createRecRes.ok || !recData?.recording) {
        throw new Error(parseApiError(createRecRes, recData, '关联录音记录失败').message)
      }

      setRecordings((prev) => [recData.recording!, ...prev])
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '上传失败')
    } finally {
      setUploading(false)
      e.target.value = ''
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="面包屑导航" className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]">
          <Link href="/applications" className="hover:text-[var(--text-primary)]">
            投递追踪
          </Link>
          <span aria-hidden="true">/</span>
          <Link
            href={`/applications/${applicationId}`}
            className="hover:text-[var(--text-primary)]"
          >
            投递详情
          </Link>
          <span aria-hidden="true">/</span>
          <span aria-current="page" className="font-medium text-[var(--text-primary)]">
            第 {interview.roundNumber} 轮 · {interview.roundName}
          </span>
        </nav>
        <span className="tabular-nums text-xs text-[var(--text-muted)]">
          v{interview.version}
        </span>
      </div>

      {/* Audio Recordings Card */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Mic className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-base font-semibold">本轮面试原始录音（{recordings.length}）</h2>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]">
            <Upload className="h-3.5 w-3.5" />
            <span>{uploading ? '上传验真中…' : '上传本轮录音'}</span>
            <input
              type="file"
              accept="audio/*"
              disabled={uploading}
              onChange={handleUploadRecording}
              className="hidden"
            />
          </label>
        </div>

        {uploadError && (
          <p role="alert" className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-[var(--danger)]">
            {uploadError}
          </p>
        )}

        <div className="mt-4 space-y-3">
          {recordings.length === 0 ? (
            <p className="py-4 text-xs text-[var(--text-muted)]">
              暂无关联录音。上传支持 MP3 / M4A / WAV / OGG / WebM / FLAC，自动校验魔数并支持拖动进度条回放。
            </p>
          ) : (
            recordings.map((rec) => (
              <div
                key={rec.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">{rec.title}</p>
                  <span className="tabular-nums text-[11px] text-[var(--text-muted)]">
                    逐字稿修订 r{rec.transcriptRevision}
                  </span>
                </div>
                <audio
                  controls
                  preload="metadata"
                  src={`/api/assets/${rec.assetId}/stream`}
                  className="mt-3 w-full"
                />
                {rec.transcriptMd && (
                  <div className="mt-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
                    <p className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">逐字稿</p>
                    <p className="max-h-60 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-secondary)]">
                      {rec.transcriptMd}
                    </p>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </section>

      {/* Notes & Reflection Form */}
      <form
        onSubmit={handleSave}
        className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6"
      >
        <h2 className="text-base font-semibold">面试记录与复盘</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">轮次名称</label>
            <input
              type="text"
              required
              value={interview.roundName}
              onChange={(e) => setInterview({ ...interview, roundName: e.target.value })}
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">面试形式</label>
            <input
              type="text"
              value={interview.format ?? ''}
              onChange={(e) => setInterview({ ...interview, format: e.target.value })}
              placeholder="视频 / 电话 / 现场"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">结果 / 自评 (1-5)</label>
            <div className="mt-1.5 flex gap-2">
              <input
                type="text"
                value={interview.outcome ?? ''}
                onChange={(e) => setInterview({ ...interview, outcome: e.target.value })}
                placeholder="通过 / 待定"
                className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              />
              <select
                aria-label="自评分数"
                value={interview.rating ?? ''}
                onChange={(e) =>
                  setInterview({
                    ...interview,
                    rating: e.target.value ? Number(e.target.value) : null,
                  })
                }
                className="w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-2 text-sm outline-none focus:border-[var(--accent)]"
              >
                <option value="">评分</option>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n} 分
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            面经与问答要点（Markdown）
          </label>
          <textarea
            rows={8}
            value={interview.notesMd}
            onChange={(e) => setInterview({ ...interview, notesMd: e.target.value })}
            placeholder="记录面试官提问、手撕代码题与关键追问…"
            className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-sm leading-relaxed outline-none focus:border-[var(--accent)]"
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-[var(--text-secondary)]">
            个人复盘与改进点
          </label>
          <textarea
            rows={4}
            value={interview.reflectionMd}
            onChange={(e) => setInterview({ ...interview, reflectionMd: e.target.value })}
            placeholder="哪些点答得很好，哪些薄弱环节需要补充到下一轮备考资料…"
            className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-sm leading-relaxed outline-none focus:border-[var(--accent)]"
          />
        </div>

        <div className="flex items-center justify-between">
          <span className="text-xs text-[var(--text-secondary)]">{saveMsg ?? ''}</span>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            <Save className="h-3.5 w-3.5" /> {saving ? '保存中…' : '保存面试复盘'}
          </button>
        </div>
      </form>

      {/* One-Click Save to Global Question Bank */}
      <form
        onSubmit={handleAddQuestionToBank}
        className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HelpCircle className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-base font-semibold">一键沉淀本轮高频考题至全局题库</h2>
          </div>
          <Link href="/questions" className="text-xs text-[var(--accent)] hover:underline">
            前往全局题库 →
          </Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
          <input
            type="text"
            required
            value={quickQuestion}
            onChange={(e) => setQuickQuestion(e.target.value)}
            placeholder="输入本轮被问到的典型考题…"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          />
          <select
            aria-label="选择题目分类"
            value={quickCategory}
            onChange={(e) => setQuickCategory(e.target.value)}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
          >
            <option value="backend">后端工程</option>
            <option value="system_design">系统设计</option>
            <option value="algorithm">算法与数据结构</option>
            <option value="database">数据库</option>
            <option value="ai_llm">AI / LLM</option>
            <option value="project">项目深挖</option>
            <option value="behavioral">行为面</option>
            <option value="general">综合通用</option>
          </select>
        </div>
        <textarea
          rows={2}
          value={quickAnswer}
          onChange={(e) => setQuickAnswer(e.target.value)}
          placeholder="简要记录你的回答要点或理想解法（选填）…"
          className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-[var(--text-secondary)]">{questionFeedback ?? ''}</span>
          <button
            type="submit"
            disabled={addingQuestion}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-60"
          >
            <Plus className="h-3.5 w-3.5" /> {addingQuestion ? '沉淀中…' : '沉淀至题库'}
          </button>
        </div>
      </form>
    </div>
  )
}
