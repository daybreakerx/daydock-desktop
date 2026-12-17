'use client'

import { useEffect, useRef, useState } from 'react'
import { RefreshCw, ShieldCheck } from 'lucide-react'
import { parseApiError, safeJson } from '@daydock/ui/lib/api-client'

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
  { label: '导入与导出 (portability.)', prefix: 'portability.' },
  { label: '简历快照 (snapshot.)', prefix: 'snapshot.' },
  { label: '软归档记录 (record.)', prefix: 'record.' },
]

export function SecurityAuditPanel(props: {
  initialLogs: AuditLogViewItem[]
  initialNextCursor: string | null
}) {
  // Audit logs state
  const [logs, setLogs] = useState<AuditLogViewItem[]>(props.initialLogs)
  const [nextCursor, setNextCursor] = useState<string | null>(props.initialNextCursor)
  const [eventPrefix, setEventPrefix] = useState('')
  const [logsBusy, setLogsBusy] = useState(false)
  const [logsError, setLogsError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  async function fetchAuditLogs(prefix: string, cursor: string | null, append: boolean) {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setLogsBusy(true)
    setLogsError(null)
    try {
      const params = new URLSearchParams({ limit: '30' })
      if (prefix) params.set('eventPrefix', prefix)
      if (cursor) params.set('cursor', cursor)
      const res = await fetch(`/api/settings/security/audit-logs?${params.toString()}`, {
        signal: controller.signal,
      })
      const data = await safeJson<{
        items?: AuditLogViewItem[]
        nextCursor?: string | null
        error?: { code?: string; message?: string }
      }>(res)
      if (!res.ok || !data?.items) {
        setLogsError(parseApiError(res, data, '加载审计日志失败').message)
        return
      }
      setLogs((prev) => (append ? [...prev, ...data.items!] : data.items!))
      setNextCursor(data.nextCursor ?? null)
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return
      setLogsError('网络异常，无法加载审计日志，请稍后重试。')
    } finally {
      if (abortRef.current === controller) {
        setLogsBusy(false)
      }
    }
  }

  return (
    <div className="space-y-6">
      {/* Local Privacy Boundary */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold">本地数据隐私与安全边界</h2>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">
          DayDock
          桌面版为纯单机运行模式，所有数据库记录、简历快照与面试录音均仅保存在本机数据目录，不依赖任何远端账号或云端服务器。如需跨设备同步或使用多用户云端服务，可通过「迁移与导出中心」导出
          .daydock.zip 无损迁移包。
        </p>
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
              记录快照更正、导入提交与导出操作。所有敏感字段（Token、Cookie、简历正文）均已自动脱敏。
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

        {logsError && (
          <p className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-[var(--danger)]">
            {logsError}
          </p>
        )}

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
                    <td suppressHydrationWarning className="whitespace-nowrap py-2.5 pr-3 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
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
