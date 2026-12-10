'use client'

import { useState } from 'react'
import { CheckCircle2, KeyRound, Loader2, RefreshCw, ShieldCheck } from 'lucide-react'

export interface AuditLogViewItem {
  id: string
  event: string
  actorType: string
  ip: string | null
  metaJson: Record<string, unknown>
  createdAt: string
}

const EVENT_FILTER_OPTIONS = [
  { label: '全部安全事件', prefix: '' },
  { label: '登录与改密 (auth.)', prefix: 'auth.' },
  { label: '导入与导出 (portability.)', prefix: 'portability.' },
  { label: '简历快照 (snapshot.)', prefix: 'snapshot.' },
  { label: '软归档记录 (record.)', prefix: 'record.' },
]

export function SecurityAuditPanel(props: {
  authMode: 'local-none' | 'single-admin'
  initialLogs: AuditLogViewItem[]
  initialNextCursor: string | null
}) {
  // Password change state
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [revokeOthers, setRevokeOthers] = useState(true)
  const [pwBusy, setPwBusy] = useState(false)
  const [pwError, setPwError] = useState<string | null>(null)
  const [pwSuccess, setPwSuccess] = useState<string | null>(null)

  // Audit logs state
  const [logs, setLogs] = useState<AuditLogViewItem[]>(props.initialLogs)
  const [nextCursor, setNextCursor] = useState<string | null>(props.initialNextCursor)
  const [eventPrefix, setEventPrefix] = useState('')
  const [logsBusy, setLogsBusy] = useState(false)

  async function handlePasswordSubmit(e: React.FormEvent) {
    e.preventDefault()
    setPwError(null)
    setPwSuccess(null)

    if (newPassword.length < 10) {
      setPwError('新密码长度至少需要 10 位字符。')
      return
    }
    if (newPassword !== confirmPassword) {
      setPwError('两次输入的新密码不一致。')
      return
    }

    setPwBusy(true)
    try {
      const res = await fetch('/api/settings/security/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          revokeOtherSessions: revokeOthers,
        }),
      })
      const data = (await res.json().catch(() => null)) as {
        revokedOtherSessions?: number
        error?: { message?: string }
      } | null
      if (!res.ok) {
        throw new Error(data?.error?.message ?? '修改密码失败')
      }
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPwSuccess(
        `管理员密码已更新（已注销 ${data?.revokedOtherSessions ?? 0} 个其他设备会话）。若未来重建空数据库，请同步运行 pnpm auth:hash 更新环境变量 ADMIN_PASSWORD_HASH。`,
      )
      await fetchAuditLogs(eventPrefix, null, false)
    } catch (err) {
      setPwError((err as Error)?.message ?? '修改密码失败')
    } finally {
      setPwBusy(false)
    }
  }

  async function fetchAuditLogs(prefix: string, cursor: string | null, append: boolean) {
    setLogsBusy(true)
    try {
      const params = new URLSearchParams({ limit: '30' })
      if (prefix) params.set('eventPrefix', prefix)
      if (cursor) params.set('cursor', cursor)
      const res = await fetch(`/api/settings/security/audit-logs?${params.toString()}`)
      if (!res.ok) return
      const data = (await res.json()) as {
        items: AuditLogViewItem[]
        nextCursor: string | null
      }
      setLogs((prev) => (append ? [...prev, ...data.items] : data.items))
      setNextCursor(data.nextCursor)
    } finally {
      setLogsBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Password Management */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold">管理员登录密码与会话安全</h2>
        </div>

        {props.authMode === 'local-none' ? (
          <div className="mt-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4 text-xs leading-relaxed text-[var(--text-secondary)]">
            当前处于 <strong>本地免密模式（AUTH_MODE=local-none）</strong>，仅限本机访问，无需登录密码。若部署至云端（Vercel + Neon），请配置{' '}
            <code className="font-mono">RUNTIME_MODE=cloud</code>、<code className="font-mono">AUTH_MODE=single-admin</code> 并使用{' '}
            <code className="font-mono">pnpm auth:hash</code> 生成 <code className="font-mono">scrypt</code> 密码哈希。
          </div>
        ) : (
          <form onSubmit={handlePasswordSubmit} className="mt-4 max-w-md space-y-3">
            <div>
              <label htmlFor="current-pw" className="block text-xs font-medium">
                当前密码
              </label>
              <input
                id="current-pw"
                type="password"
                required
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <label htmlFor="new-pw" className="block text-xs font-medium">
                新密码（至少 10 位）
              </label>
              <input
                id="new-pw"
                type="password"
                required
                minLength={10}
                maxLength={128}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>

            <div>
              <label htmlFor="confirm-pw" className="block text-xs font-medium">
                确认新密码
              </label>
              <input
                id="confirm-pw"
                type="password"
                required
                minLength={10}
                maxLength={128}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={revokeOthers}
                onChange={(e) => setRevokeOthers(e.target.checked)}
              />
              <span>修改密码后自动注销其他浏览器的登录会话</span>
            </label>

            {pwError && <p className="text-xs text-[var(--danger)]">{pwError}</p>}
            {pwSuccess && (
              <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-[var(--success)]">
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{pwSuccess}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={pwBusy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {pwBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              更新管理员密码
            </button>
          </form>
        )}
      </section>

      {/* Structured Audit Logs */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
              <h2 className="text-sm font-semibold">结构化安全审计日志</h2>
            </div>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              记录登录验证、密码修改、快照更正、导入提交与导出操作。所有敏感字段（密码、Token、Cookie、简历正文）均已自动脱敏。
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="按事件类别筛选"
              value={eventPrefix}
              onChange={(e) => {
                const next = e.target.value
                setEventPrefix(next)
                void fetchAuditLogs(next, null, false)
              }}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs outline-none focus:border-[var(--accent)]"
            >
              {EVENT_FILTER_OPTIONS.map((opt) => (
                <option key={opt.prefix} value={opt.prefix}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={logsBusy}
              onClick={() => void fetchAuditLogs(eventPrefix, null, false)}
              className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs hover:bg-[var(--bg-subtle)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${logsBusy ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          {logs.length === 0 ? (
            <p className="py-6 text-center text-xs text-[var(--text-muted)]">
              当前筛选条件下暂无审计记录。
            </p>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                  <th className="py-2 pr-3 font-medium">时间</th>
                  <th className="py-2 pr-3 font-medium">事件</th>
                  <th className="py-2 pr-3 font-medium">来源</th>
                  <th className="py-2 pr-3 font-medium">IP</th>
                  <th className="py-2 font-medium">脱敏详情</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {logs.map((log) => (
                  <tr key={log.id} className="align-top">
                    <td className="whitespace-nowrap py-2.5 pr-3 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                      {new Date(log.createdAt).toLocaleString('zh-CN')}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3 font-mono text-[11px] font-medium">
                      {log.event}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3 text-[11px] text-[var(--text-secondary)]">
                      {log.actorType}
                    </td>
                    <td className="whitespace-nowrap py-2.5 pr-3 font-mono text-[11px] text-[var(--text-muted)]">
                      {log.ip ?? '—'}
                    </td>
                    <td className="max-w-md py-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                      <span className="break-all">
                        {Object.keys(log.metaJson).length > 0
                          ? JSON.stringify(log.metaJson)
                          : '—'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {nextCursor && (
          <div className="mt-4 flex justify-center">
            <button
              type="button"
              disabled={logsBusy}
              onClick={() => void fetchAuditLogs(eventPrefix, nextCursor, true)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-1.5 text-xs hover:bg-[var(--bg-subtle)] disabled:opacity-60"
            >
              {logsBusy ? '加载中…' : '加载更早记录'}
            </button>
          </div>
        )}
      </section>
    </div>
  )
}
