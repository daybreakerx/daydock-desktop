'use client'

import Link from 'next/link'
import { useState } from 'react'
import { ArrowUpRight, Briefcase, Plus, Search } from 'lucide-react'
import { APPLICATION_STATUSES, type ApplicationStatus } from '@daydock/core/db/schema'
import { parseApiError, safeJson } from '../../lib/api-client'
import { useToast } from '../ui/ToastProvider'
import { getStatusBadgeClass, getStatusLabel, STATUS_META } from './status'

export interface ApplicationListItem {
  id: string
  companyId: string
  companyName: string
  roleTitle: string
  status: string
  channel: string | null
  salaryRange: string | null
  appliedAt: string | null
  jdCharCount: number
  version: number
  updatedAt: string
}

export interface SimpleCompanyOption {
  id: string
  name: string
}

export function ApplicationsWorkspace({
  initialApplications,
  initialCompanies,
}: {
  initialApplications: ApplicationListItem[]
  initialCompanies: SimpleCompanyOption[]
}) {
  const [items, setItems] = useState(initialApplications)
  const [companies, setCompanies] = useState(initialCompanies)
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [query, setQuery] = useState('')
  const toast = useToast()
  const [showCreate, setShowCreate] = useState(false)
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null)

  const [companyMode, setCompanyMode] = useState<'existing' | 'new'>(
    initialCompanies.length > 0 ? 'existing' : 'new',
  )
  const [selectedCompanyId, setSelectedCompanyId] = useState(initialCompanies[0]?.id ?? '')
  const [newCompanyName, setNewCompanyName] = useState('')
  const [roleTitle, setRoleTitle] = useState('')
  const [status, setStatus] = useState<ApplicationStatus>('applied')
  const [channel, setChannel] = useState('')
  const [salaryRange, setSalaryRange] = useState('')
  const [jdRawMd, setJdRawMd] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleQuickStatusChange(app: ApplicationListItem, nextStatus: ApplicationStatus) {
    if (updatingStatusId || nextStatus === app.status) return
    setUpdatingStatusId(app.id)
    try {
      const res = await fetch(`/api/applications/${app.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: nextStatus,
          expectedVersion: app.version,
        }),
      })
      const data = await safeJson<{
        application?: { status: string; version: number; updatedAt: string }
        error?: { code?: string; message?: string }
      }>(res)
      if (!res.ok || !data?.application) {
        toast.error(parseApiError(res, data, '更新投递状态失败').message)
        return
      }
      setItems((prev) =>
        prev.map((item) =>
          item.id === app.id
            ? {
                ...item,
                status: data.application!.status,
                version: data.application!.version,
                updatedAt: data.application!.updatedAt,
              }
            : item,
        ),
      )
      toast.success(`${app.companyName} · 状态已更新为「${getStatusLabel(nextStatus)}」`)
    } catch {
      toast.error('网络异常，状态更新失败')
    } finally {
      setUpdatingStatusId(null)
    }
  }

  const filtered = items.filter((item) => {
    if (statusFilter !== 'all' && item.status !== statusFilter) return false
    const q = query.trim().toLowerCase()
    if (!q) return true
    return (
      item.roleTitle.toLowerCase().includes(q) || item.companyName.toLowerCase().includes(q)
    )
  })

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!roleTitle.trim()) return
    setSubmitting(true)
    setError(null)

    try {
      let companyId = selectedCompanyId
      let companyName = companies.find((c) => c.id === companyId)?.name ?? ''

      if (companyMode === 'new') {
        if (!newCompanyName.trim()) {
          setError('请输入公司名称')
          setSubmitting(false)
          return
        }
        const compRes = await fetch('/api/companies', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: newCompanyName.trim() }),
        })
        const compData = await safeJson<{
          id?: string
          name?: string
          error?: { code?: string; message?: string }
        }>(compRes)
        if (!compRes.ok || !compData?.id) {
          setError(parseApiError(compRes, compData, '创建公司失败').message)
          return
        }
        companyId = compData.id
        companyName = compData.name ?? newCompanyName.trim()
        setCompanies((prev) => [{ id: companyId, name: companyName }, ...prev])
        // Prevent creating duplicate company if the following application creation fails and user retries
        setCompanyMode('existing')
        setSelectedCompanyId(companyId)
      }

      const appRes = await fetch('/api/applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          companyId,
          roleTitle: roleTitle.trim(),
          status,
          channel: channel.trim() || null,
          salaryRange: salaryRange.trim() || null,
          appliedAt: status === 'saved' ? null : new Date().toISOString(),
          jdRawMd,
        }),
      })
      const appData = await safeJson<{
        id?: string
        status?: string
        version?: number
        updatedAt?: string
        appliedAt?: string | null
        error?: { code?: string; message?: string }
      }>(appRes)
      if (!appRes.ok || !appData?.id) {
        setError(parseApiError(appRes, appData, '创建投递失败').message)
        return
      }

      setItems((prev) => [
        {
          id: appData.id!,
          companyId,
          companyName,
          roleTitle: roleTitle.trim(),
          status: appData.status ?? status,
          channel: channel.trim() || null,
          salaryRange: salaryRange.trim() || null,
          appliedAt: appData.appliedAt ?? null,
          jdCharCount: jdRawMd.length,
          version: appData.version ?? 1,
          updatedAt: appData.updatedAt ?? new Date().toISOString(),
        },
        ...prev,
      ])

      setRoleTitle('')
      setNewCompanyName('')
      setChannel('')
      setSalaryRange('')
      setJdRawMd('')
      setShowCreate(false)
    } catch {
      setError('网络异常，创建投递失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-60 flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[var(--text-muted)]" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索公司或岗位名称…"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-2 pl-9 pr-3 text-sm outline-none focus:border-[var(--accent)]"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
        >
          <Plus className="h-4 w-4" /> 新建投递
        </button>
      </div>

      {/* Status Filter Pills */}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
            statusFilter === 'all'
              ? 'bg-[var(--text-primary)] text-[var(--bg-surface)]'
              : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          全部 ({items.length})
        </button>
        {APPLICATION_STATUSES.filter((st) => ['applied', 'screening', 'written_test', 'interviewing', 'offer', 'rejected'].includes(st) || items.some((i) => i.status === st)).map(
          (st) => {
            const cnt = items.filter((i) => i.status === st).length
            return (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                  statusFilter === st
                    ? 'bg-[var(--text-primary)] text-[var(--bg-surface)]'
                    : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {STATUS_META[st].label} ({cnt})
              </button>
            )
          },
        )}
      </div>

      {/* Create Application Panel */}
      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">新建岗位投递</h2>
            {companies.length > 0 && (
              <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setCompanyMode('existing')}
                  className={`rounded-md px-2.5 py-1 ${
                    companyMode === 'existing'
                      ? 'bg-[var(--bg-surface)] font-medium shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  选择已有公司
                </button>
                <button
                  type="button"
                  onClick={() => setCompanyMode('new')}
                  className={`rounded-md px-2.5 py-1 ${
                    companyMode === 'new'
                      ? 'bg-[var(--bg-surface)] font-medium shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  同步新建公司
                </button>
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {companyMode === 'existing' && companies.length > 0 ? (
              <select
                aria-label="选择已有公司"
                value={selectedCompanyId}
                onChange={(e) => setSelectedCompanyId(e.target.value)}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              >
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                required
                value={newCompanyName}
                onChange={(e) => setNewCompanyName(e.target.value)}
                placeholder="公司名称（必填）"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              />
            )}

            <input
              type="text"
              required
              value={roleTitle}
              onChange={(e) => setRoleTitle(e.target.value)}
              placeholder="岗位名称（例如：资深后端工程师）"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />

            <select
              aria-label="投递状态"
              value={status}
              onChange={(e) => setStatus(e.target.value as ApplicationStatus)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            >
              {APPLICATION_STATUSES.map((st) => (
                <option key={st} value={st}>
                  {STATUS_META[st].label}
                </option>
              ))}
            </select>

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
                placeholder="渠道（内推/官网/猎头）"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              />
              <input
                type="text"
                value={salaryRange}
                onChange={(e) => setSalaryRange(e.target.value)}
                placeholder="薪资区间（可选）"
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
          </div>

          <textarea
            rows={5}
            value={jdRawMd}
            onChange={(e) => setJdRawMd(e.target.value)}
            placeholder="贴入完整岗位 JD（支持 Markdown，AI Agent 可通过 MCP 直接读取并生成针对性备考资料）"
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
          />

          {error && <p className="text-xs text-[var(--danger)]">{error}</p>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {submitting ? '保存中…' : '创建投递'}
            </button>
          </div>
        </form>
      )}

      {/* Applications Table */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] p-10 text-center">
          <Briefcase className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
          {items.length > 0 ? (
            <>
              <p className="mt-3 text-sm font-medium">没有匹配的投递记录</p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                当前搜索或状态筛选无结果，可重置筛选查看全部 {items.length} 条投递。
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery('')
                  setStatusFilter('all')
                }}
                className="mt-4 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
              >
                重置筛选
              </button>
            </>
          ) : (
            <>
              <p className="mt-3 text-sm font-medium">暂无投递记录</p>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                点击右上角「新建投递」录入第一份岗位 JD，或直接让 AI Agent 通过 MCP 写入。
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-muted)]">
                  <th className="px-4 py-3">公司 / 岗位</th>
                  <th className="px-4 py-3">状态</th>
                  <th className="px-4 py-3">渠道 / 薪资</th>
                  <th className="px-4 py-3 text-right">更新时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filtered.map((app) => (
                  <tr
                    key={app.id}
                    className="transition-colors hover:bg-[var(--bg-canvas)]/70"
                  >
                    <td className="px-4 py-3.5">
                      <Link
                        href={`/applications/${app.id}`}
                        className="group inline-flex items-center gap-1.5 font-medium hover:text-[var(--accent)]"
                      >
                        <span>{app.companyName}</span>
                        <span className="text-[var(--text-muted)]">·</span>
                        <span>{app.roleTitle}</span>
                        <ArrowUpRight className="h-3.5 w-3.5 text-[var(--text-muted)] group-hover:text-[var(--accent)]" />
                      </Link>
                    </td>
                    <td className="px-4 py-3.5">
                      <select
                        aria-label={`修改 ${app.companyName} ${app.roleTitle} 的投递状态`}
                        value={app.status}
                        disabled={updatingStatusId === app.id}
                        onChange={(e) =>
                          void handleQuickStatusChange(app, e.target.value as ApplicationStatus)
                        }
                        className={`cursor-pointer rounded-full border-0 px-2.5 py-0.5 text-xs font-medium outline-none transition-opacity focus:ring-2 focus:ring-[var(--accent)]/40 disabled:opacity-60 ${getStatusBadgeClass(app.status)}`}
                      >
                        {APPLICATION_STATUSES.map((st) => (
                          <option
                            key={st}
                            value={st}
                            className="bg-[var(--bg-surface)] text-[var(--text-primary)]"
                          >
                            {STATUS_META[st].label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3.5 text-xs text-[var(--text-secondary)]">
                      {[app.channel, app.salaryRange].filter(Boolean).join(' · ') || '—'}
                    </td>
                    <td className="tabular-nums px-4 py-3.5 text-right text-xs text-[var(--text-muted)]">
                      {app.updatedAt.slice(0, 10)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
