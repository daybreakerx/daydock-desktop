'use client'

import Link from 'next/link'
import { useState } from 'react'
import { ArrowLeft, ArrowUpRight, FileText, MessageSquare, Mic, Plus, Save, Terminal } from 'lucide-react'
import { APPLICATION_STATUSES, type ApplicationStatus } from '@daydock/core/db/schema'
import {
  ApplicationSnapshotCard,
  type MasterResumeOption,
  type SnapshotView,
} from '../resumes/ApplicationSnapshotCard'
import { parseApiError, safeJson, safeRandomId } from '../../lib/api-client'
import { getStatusBadgeClass, getStatusLabel, STATUS_META } from './status'

interface ApplicationBundleProps {
  initialSnapshots: SnapshotView[]
  masterResumes: MasterResumeOption[]
  initialBundle: {
    application: {
      id: string
      companyId: string
      roleTitle: string
      status: string
      channel: string | null
      salaryRange: string | null
      appliedAt: string | null
      jdRawMd: string
      notesMd: string
      version: number
      updatedAt: string
    }
    company: {
      id: string
      name: string
      city: string | null
      industry: string | null
    }
    statusEvents: Array<{
      id: string
      fromStatus: string | null
      toStatus: string
      note: string | null
      occurredAt: string
    }>
    communications: Array<{
      id: string
      occurredAt: string
      channel: string
      contactRole: string | null
      contactName: string | null
      summaryMd?: string
      version: number
    }>
    assessments: Array<{
      id: string
      kind: string
      platform: string | null
      takenAt: string | null
      promptMd?: string
      submissionMd?: string
      outcome: string | null
      version: number
    }>
    interviews: Array<{
      id: string
      roundNumber: number
      roundName: string
      scheduledAt: string | null
      format: string | null
      outcome: string | null
      rating: number | null
      version: number
    }>
    recordings: Array<{
      id: string
      interviewId: string | null
      assetId: string
      title: string
      durationSec: number | null
      transcriptRevision: number
      updatedAt: string
    }>
  }
}

export function ApplicationDetailWorkspace({
  initialBundle,
  initialSnapshots,
  masterResumes,
}: ApplicationBundleProps) {
  const [app, setApp] = useState(initialBundle.application)
  const [events, setEvents] = useState(initialBundle.statusEvents)
  const [comms, setComms] = useState(initialBundle.communications)
  const [assessments, setAssessments] = useState(initialBundle.assessments)
  const [interviews, setInterviews] = useState(initialBundle.interviews)
  const [tab, setTab] = useState<'jd' | 'interviews' | 'comms' | 'assessments' | 'recordings'>('jd')

  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState<string | null>(null)

  // Quick forms
  const [roundName, setRoundName] = useState('')
  const [commChannel, setCommChannel] = useState('微信 / 飞书')
  const [commContact, setCommContact] = useState('')
  const [commSummary, setCommSummary] = useState('')
  const [assessPlatform, setAssessPlatform] = useState('')
  const [assessPrompt, setAssessPrompt] = useState('')
  const [submittingInterview, setSubmittingInterview] = useState(false)
  const [submittingComm, setSubmittingComm] = useState(false)
  const [submittingAssessment, setSubmittingAssessment] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  async function handleSaveApplication(newStatus?: ApplicationStatus) {
    setSaving(true)
    setSaveMessage(null)
    try {
      const targetStatus = newStatus ?? (app.status as ApplicationStatus)
      const res = await fetch(`/api/applications/${app.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedVersion: app.version,
          roleTitle: app.roleTitle,
          status: targetStatus,
          jdRawMd: app.jdRawMd,
          notesMd: app.notesMd,
        }),
      })
      const updated = await safeJson<typeof app & { error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !updated?.id) {
        setSaveMessage(parseApiError(res, updated, '保存失败，请刷新重试').message)
      } else {
        if (targetStatus !== app.status) {
          setEvents((prev) => [
            ...prev,
            {
              id: safeRandomId('evt'),
              fromStatus: app.status,
              toStatus: targetStatus,
              note: null,
              occurredAt: new Date().toISOString(),
            },
          ])
        }
        setApp(updated)
        setSaveMessage('已保存')
      }
    } catch {
      setSaveMessage('网络异常，保存失败，请稍后重试')
    } finally {
      setSaving(false)
    }
  }

  async function handleCreateInterview(e: React.FormEvent) {
    e.preventDefault()
    if (submittingInterview) return
    setSubmittingInterview(true)
    setActionError(null)
    try {
      const title = roundName.trim() || `第 ${interviews.length + 1} 轮面试`
      const res = await fetch(`/api/applications/${app.id}/interviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roundName: title }),
      })
      const created = await safeJson<(typeof interviews)[number] & { error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !created?.id) {
        setActionError(parseApiError(res, created, '新增面试轮次失败').message)
        return
      }
      setInterviews((prev) => [...prev, created])
      setRoundName('')
    } catch {
      setActionError('网络异常，新增面试轮次失败')
    } finally {
      setSubmittingInterview(false)
    }
  }

  async function handleAddComm(e: React.FormEvent) {
    e.preventDefault()
    if (!commSummary.trim() || submittingComm) return
    setSubmittingComm(true)
    setActionError(null)
    try {
      const res = await fetch(`/api/applications/${app.id}/communications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: commChannel,
          contactName: commContact.trim() || null,
          summaryMd: commSummary.trim(),
        }),
      })
      const created = await safeJson<(typeof comms)[number] & { error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !created?.id) {
        setActionError(parseApiError(res, created, '记录沟通内容失败').message)
        return
      }
      setComms((prev) => [created, ...prev])
      setCommContact('')
      setCommSummary('')
    } catch {
      setActionError('网络异常，记录沟通内容失败')
    } finally {
      setSubmittingComm(false)
    }
  }

  async function handleAddAssessment(e: React.FormEvent) {
    e.preventDefault()
    if (!assessPrompt.trim() || submittingAssessment) return
    setSubmittingAssessment(true)
    setActionError(null)
    try {
      const res = await fetch(`/api/applications/${app.id}/assessments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: assessPlatform.trim() || null,
          promptMd: assessPrompt.trim(),
        }),
      })
      const created = await safeJson<(typeof assessments)[number] & { error?: { code?: string; message?: string } }>(res)
      if (!res.ok || !created?.id) {
        setActionError(parseApiError(res, created, '记录笔试测评失败').message)
        return
      }
      setAssessments((prev) => [created, ...prev])
      setAssessPlatform('')
      setAssessPrompt('')
    } catch {
      setActionError('网络异常，记录笔试测评失败')
    } finally {
      setSubmittingAssessment(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <Link
          href="/applications"
          className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> 返回投递列表
        </Link>
        <span className="text-xs text-[var(--text-muted)]">版本 v{app.version}</span>
      </div>

      {actionError && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-xs text-[var(--danger)]">
          {actionError}
        </div>
      )}

      {/* Header Card */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <Link href={`/companies/${initialBundle.company.id}`} className="hover:text-[var(--accent)]">
                {initialBundle.company.name}
              </Link>
              {initialBundle.company.city && <span>· {initialBundle.company.city}</span>}
              {app.channel && <span>· {app.channel}</span>}
              {app.salaryRange && <span>· {app.salaryRange}</span>}
            </div>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">{app.roleTitle}</h1>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="更新投递状态"
              value={app.status}
              disabled={saving}
              onChange={(e) => handleSaveApplication(e.target.value as ApplicationStatus)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium outline-none focus:border-[var(--accent)] disabled:opacity-60"
            >
              {APPLICATION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {STATUS_META[st].label}
                </option>
              ))}
            </select>
            <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${getStatusBadgeClass(app.status)}`}>
              {getStatusLabel(app.status)}
            </span>
          </div>
        </div>

        {/* Status Timeline */}
        {events.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-4 text-[11px] text-[var(--text-muted)]">
            <span>状态流转：</span>
            {events.map((ev, idx) => (
              <span key={ev.id} className="inline-flex items-center gap-1">
                <span className="rounded bg-[var(--bg-canvas)] px-2 py-0.5 text-[var(--text-secondary)]">
                  {getStatusLabel(ev.toStatus)} ({ev.occurredAt.slice(5, 10)})
                </span>
                {idx < events.length - 1 && <span>→</span>}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Immutable Submitted Resume Snapshot */}
      <ApplicationSnapshotCard
        applicationId={app.id}
        initialSnapshots={initialSnapshots}
        masterResumes={masterResumes}
      />

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-[var(--border-subtle)]">
        {[
          { key: 'jd', label: 'JD 与备注', icon: FileText },
          { key: 'interviews', label: `面试轮次 (${interviews.length})`, icon: Mic },
          { key: 'comms', label: `沟通记录 (${comms.length})`, icon: MessageSquare },
          { key: 'assessments', label: `笔试测评 (${assessments.length})`, icon: Terminal },
          { key: 'recordings', label: `关联录音 (${initialBundle.recordings.length})`, icon: Mic },
        ].map((item) => {
          const Icon = item.icon
          const active = tab === item.key
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key as typeof tab)}
              className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-medium transition-colors ${
                active
                  ? 'border-[var(--accent)] text-[var(--accent)]'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          )
        })}
      </div>

      {/* Tab Content: JD */}
      {tab === 'jd' && (
        <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              岗位描述（JD 原文）
            </label>
            <textarea
              rows={10}
              value={app.jdRawMd}
              onChange={(e) => setApp({ ...app, jdRawMd: e.target.value })}
              placeholder="贴入岗位 JD，AI Agent 可直接读取分析…"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 font-mono text-xs leading-relaxed outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)]">
              个人备注与推进计划
            </label>
            <textarea
              rows={4}
              value={app.notesMd}
              onChange={(e) => setApp({ ...app, notesMd: e.target.value })}
              placeholder="记录内推人、关键关注点或薪资沟通要点…"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs text-[var(--text-secondary)]">{saveMessage ?? ''}</span>
            <button
              type="button"
              disabled={saving}
              onClick={() => handleSaveApplication()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" /> {saving ? '保存中…' : '保存更改'}
            </button>
          </div>
        </div>
      )}

      {/* Tab Content: Interviews */}
      {tab === 'interviews' && (
        <div className="space-y-4">
          <form onSubmit={handleCreateInterview} className="flex flex-wrap gap-2">
            <input
              type="text"
              value={roundName}
              onChange={(e) => setRoundName(e.target.value)}
              placeholder={`输入轮次名称（例如：技术一面 / 系统设计面）`}
              className="min-w-60 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={submittingInterview}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              <Plus className="h-3.5 w-3.5" /> {submittingInterview ? '添加中…' : '新增面试轮次'}
            </button>
          </form>

          {interviews.length === 0 ? (
            <p className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-8 text-center text-xs text-[var(--text-muted)]">
              尚未添加面试轮次。点击上方按钮新建后，可上传原始录音、记录逐字稿与复盘。
            </p>
          ) : (
            <div className="space-y-2.5">
              {interviews.map((round) => (
                <Link
                  key={round.id}
                  href={`/applications/${app.id}/interviews/${round.id}`}
                  className="group flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 transition-colors hover:border-[var(--border-strong)]"
                >
                  <div>
                    <p className="text-sm font-medium group-hover:text-[var(--accent)]">
                      第 {round.roundNumber} 轮 · {round.roundName}
                    </p>
                    <p className="mt-1 text-xs text-[var(--text-muted)]">
                      {[round.format, round.outcome, round.rating ? `自评 ${round.rating}/5` : null]
                        .filter(Boolean)
                        .join(' · ') || '点击进入面试详情、录音与复盘'}
                    </p>
                  </div>
                  <ArrowUpRight className="h-4 w-4 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
                </Link>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab Content: Communications */}
      {tab === 'comms' && (
        <div className="space-y-4">
          <form
            onSubmit={handleAddComm}
            className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
          >
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                value={commChannel}
                onChange={(e) => setCommChannel(e.target.value)}
                placeholder="沟通渠道（微信 / 电话 / 邮件 / Boss）"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
              />
              <input
                type="text"
                value={commContact}
                onChange={(e) => setCommContact(e.target.value)}
                placeholder="联系人（如：张HR / 业务负责人）"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>
            <textarea
              rows={3}
              required
              value={commSummary}
              onChange={(e) => setCommSummary(e.target.value)}
              placeholder="记录沟通要点、约面时间或薪资反馈…"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submittingComm}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" /> {submittingComm ? '添加中…' : '添加沟通记录'}
              </button>
            </div>
          </form>

          <div className="space-y-2.5">
            {comms.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--text-muted)]">暂无沟通记录。</p>
            ) : (
              comms.map((c) => (
                <div
                  key={c.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
                >
                  <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                    <span>
                      {c.channel} {c.contactName ? `· ${c.contactName}` : ''}
                    </span>
                    <span className="tabular-nums">{c.occurredAt.slice(0, 16).replace('T', ' ')}</span>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[var(--text-primary)]">
                    {c.summaryMd}
                  </p>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab Content: Assessments */}
      {tab === 'assessments' && (
        <div className="space-y-4">
          <form
            onSubmit={handleAddAssessment}
            className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
          >
            <input
              type="text"
              value={assessPlatform}
              onChange={(e) => setAssessPlatform(e.target.value)}
              placeholder="平台（例如：牛客 / HackerRank / Take-home Repo）"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
            />
            <textarea
              rows={3}
              required
              value={assessPrompt}
              onChange={(e) => setAssessPrompt(e.target.value)}
              placeholder="记录笔试题干、考察算法或复盘思路…"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={submittingAssessment}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
              >
                <Plus className="h-3.5 w-3.5" /> {submittingAssessment ? '添加中…' : '添加笔试记录'}
              </button>
            </div>
          </form>

          <div className="space-y-2.5">
            {assessments.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--text-muted)]">暂无笔试记录。</p>
            ) : (
              assessments.map((a) => (
                <div
                  key={a.id}
                  className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
                >
                  <p className="text-xs font-medium text-[var(--text-muted)]">
                    {a.kind} {a.platform ? `· ${a.platform}` : ''} {a.outcome ? `· ${a.outcome}` : ''}
                  </p>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{a.promptMd}</p>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab Content: Recordings */}
      {tab === 'recordings' && (
        <div className="space-y-3">
          {initialBundle.recordings.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-8 text-center text-xs text-[var(--text-muted)]">
              该投递下暂无关联录音。可在具体面试轮次页面或「面试录音」页面上传并关联。
            </div>
          ) : (
            initialBundle.recordings.map((rec) => (
              <div
                key={rec.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">{rec.title}</p>
                  <span className="tabular-nums text-xs text-[var(--text-muted)]">
                    逐字稿修订 r{rec.transcriptRevision}
                  </span>
                </div>
                <audio
                  controls
                  preload="metadata"
                  src={`/api/assets/${rec.assetId}/stream`}
                  className="mt-3 w-full"
                />
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}
