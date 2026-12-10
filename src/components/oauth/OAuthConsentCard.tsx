'use client'

import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'

interface OAuthConsentCardProps {
  clientName: string
  clientId: string
  redirectUri: string
  resource: string
  scopes: string[]
  codeChallenge: string
  state: string | null
  csrfToken: string
}

const SCOPE_LABELS: Record<string, { title: string; desc: string }> = {
  'mcp:read': {
    title: '读取面试与个人工作台资料',
    desc: '允许读取个人资料、对 AI 可见的背景笔记、简历、投递记录、面试备考资料与题库。',
  },
  'mcp:write': {
    title: '写入与归档面试记录',
    desc: '允许创建或更新公司、投递、备考资料、面试记录与题库（禁止硬删除、导出全库或读取密钥）。',
  },
}

export function OAuthConsentCard(props: OAuthConsentCardProps) {
  const [submitting, setSubmitting] = useState<'approve' | 'deny' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function submitDecision(decision: 'approve' | 'deny') {
    setSubmitting(decision)
    setError(null)
    try {
      const res = await fetch('/api/oauth/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          decision,
          response_type: 'code',
          client_id: props.clientId,
          redirect_uri: props.redirectUri,
          resource: props.resource,
          scope: props.scopes.join(' '),
          code_challenge: props.codeChallenge,
          code_challenge_method: 'S256',
          csrf_token: props.csrfToken,
          ...(props.state ? { state: props.state } : {}),
        }),
      })
      const data = (await res.json()) as { redirectUrl?: string; error_description?: string }
      if (!res.ok || !data.redirectUrl) {
        setError(data.error_description ?? '授权处理失败，请重试')
        setSubmitting(null)
        return
      }
      window.location.href = data.redirectUrl
    } catch {
      setError('网络请求异常，请稍后重试')
      setSubmitting(null)
    }
  }

  return (
    <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-sm">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <ShieldCheck className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-base font-semibold">授权外部 AI 客户端接入</h1>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
            应用 <strong className="text-[var(--text-primary)]">{props.clientName}</strong> 请求通过 OAuth 2.1 访问你的 InterviewHub MCP 服务。
          </p>
        </div>
      </div>

      <div className="mt-5 space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-4">
        <p className="text-xs font-medium text-[var(--text-secondary)]">本次申请的权限范围</p>
        {props.scopes.map((scope) => {
          const info = SCOPE_LABELS[scope] ?? { title: scope, desc: '' }
          return (
            <div key={scope} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">{info.title}</span>
                <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]">
                  {scope}
                </code>
              </div>
              {info.desc && (
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  {info.desc}
                </p>
              )}
            </div>
          )
        })}
      </div>

      <div className="mt-4 space-y-1 text-[11px] text-[var(--text-muted)]">
        <p className="truncate">目标资源：{props.resource}</p>
        <p className="truncate">回调地址：{props.redirectUri}</p>
        <p>你可以随时在「设置与 MCP」页面一键吊销该客户端授权。</p>
      </div>

      {error && (
        <p role="alert" className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-[var(--danger)]">
          {error}
        </p>
      )}

      <div className="mt-6 flex items-center gap-3">
        <button
          type="button"
          disabled={submitting !== null}
          onClick={() => submitDecision('deny')}
          className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] disabled:opacity-60"
        >
          拒绝
        </button>
        <button
          type="button"
          disabled={submitting !== null}
          onClick={() => submitDecision('approve')}
          className="flex-1 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
        >
          {submitting === 'approve' ? '正在授权…' : '允许接入'}
        </button>
      </div>
    </div>
  )
}
