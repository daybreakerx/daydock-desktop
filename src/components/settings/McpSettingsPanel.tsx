'use client'

import { useState } from 'react'
import { Check, Copy, KeyRound, Shield, Trash2 } from 'lucide-react'

interface PatItem {
  id: string
  name: string
  tokenPrefix: string
  scopes: string[]
  lastUsedAt: string | null
  revokedAt: string | null
  createdAt: string
}

interface OAuthClientItem {
  id: string
  clientId: string
  clientName: string
  redirectUris: string[]
  registrationSource: string
  revokedAt: string | null
  createdAt: string
}

interface OAuthTokenItem {
  id: string
  clientId: string
  familyId: string
  accessTokenPrefix: string
  scopes: string[]
  accessExpiresAt: string
  revokedAt: string | null
  lastUsedAt: string | null
  createdAt: string
}

export function McpSettingsPanel(props: {
  appOrigin: string
  initialPats: PatItem[]
  initialClients: OAuthClientItem[]
  initialTokens: OAuthTokenItem[]
}) {
  const [pats, setPats] = useState(props.initialPats)
  const [tokens, setTokens] = useState(props.initialTokens)
  const [patName, setPatName] = useState('')
  const [patMode, setPatMode] = useState<'read' | 'readwrite'>('readwrite')
  const [newPlaintextPat, setNewPlaintextPat] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  async function handleCreatePat(e: React.FormEvent) {
    e.preventDefault()
    if (!patName.trim()) return
    setBusy(true)
    try {
      const scopes = patMode === 'read' ? ['mcp:read'] : ['mcp:read', 'mcp:write']
      const res = await fetch('/api/settings/mcp/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: patName.trim(), scopes }),
      })
      if (res.ok) {
        const created = (await res.json()) as {
          id: string
          name: string
          token: string
          tokenPrefix: string
          scopes: string[]
        }
        setNewPlaintextPat(created.token)
        setPatName('')
        setPats((prev) => [
          {
            id: created.id,
            name: created.name,
            tokenPrefix: created.tokenPrefix,
            scopes: created.scopes,
            lastUsedAt: null,
            revokedAt: null,
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ])
      }
    } finally {
      setBusy(false)
    }
  }

  async function handleRevokePat(id: string) {
    const res = await fetch(`/api/settings/mcp/tokens/${id}`, { method: 'DELETE' })
    if (res.ok) {
      setPats((prev) =>
        prev.map((item) =>
          item.id === id ? { ...item, revokedAt: new Date().toISOString() } : item,
        ),
      )
    }
  }

  async function handleRevokeFamily(familyId: string) {
    const res = await fetch('/api/settings/mcp/oauth', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ familyId }),
    })
    if (res.ok) {
      setTokens((prev) =>
        prev.map((t) =>
          t.familyId === familyId ? { ...t, revokedAt: new Date().toISOString() } : t,
        ),
      )
    }
  }

  async function copyText(text: string) {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div className="space-y-6">
      {/* Endpoint Overview */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold">远程 MCP 与 OAuth 2.1 接入端点</h2>
        </div>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          桌面端 Agent 可直接使用静态 Bearer 密钥，Gemini Web 等网页端连接器直接使用下方 MCP 地址自动完成 OAuth 2.1 发现与授权。
        </p>

        <div className="mt-4 grid gap-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <span className="text-[var(--text-muted)]">Remote MCP 端点</span>
            <code className="font-mono text-[var(--text-primary)]">{props.appOrigin}/api/mcp</code>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <span className="text-[var(--text-muted)]">OAuth Protected Resource (RFC 9728)</span>
            <code className="font-mono text-[var(--text-primary)]">
              {props.appOrigin}/.well-known/oauth-protected-resource
            </code>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <span className="text-[var(--text-muted)]">OAuth Authorization Server (RFC 8414)</span>
            <code className="font-mono text-[var(--text-primary)]">
              {props.appOrigin}/.well-known/oauth-authorization-server
            </code>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2">
            <span className="text-[var(--text-muted)]">本地 stdio MCP 启动命令</span>
            <code className="font-mono text-[var(--text-primary)]">pnpm mcp:stdio</code>
          </div>
        </div>
      </section>

      {/* Static Bearer PAT */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-[var(--accent)]" />
          <h2 className="text-sm font-semibold">静态接入密钥（PAT）</h2>
        </div>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          适用于 Cursor、Claude Code、Antigravity 等支持自定义 Header 的客户端。密钥明文仅展示一次。
        </p>

        <form onSubmit={handleCreatePat} className="mt-4 flex flex-wrap gap-2">
          <input
            type="text"
            required
            maxLength={80}
            value={patName}
            onChange={(e) => setPatName(e.target.value)}
            placeholder="例如：Cursor 日常备考"
            className="min-w-52 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
          />
          <select
            aria-label="静态接入密钥权限范围"
            value={patMode}
            onChange={(e) => setPatMode(e.target.value as 'read' | 'readwrite')}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
          >
            <option value="readwrite">读写权限 (mcp:read + mcp:write)</option>
            <option value="read">仅只读 (mcp:read)</option>
          </select>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            生成新密钥
          </button>
        </form>

        {newPlaintextPat && (
          <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
            <p className="text-xs font-medium text-[var(--success)]">
              请立即复制保存，关闭页面后将无法再次查看完整明文：
            </p>
            <div className="mt-2 flex items-center gap-2">
              <code className="flex-1 break-all rounded bg-[var(--bg-surface)] px-2.5 py-1.5 font-mono text-xs">
                {newPlaintextPat}
              </code>
              <button
                type="button"
                onClick={() => copyText(newPlaintextPat)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs hover:bg-[var(--bg-subtle)]"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[var(--success)]" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? '已复制' : '复制'}
              </button>
            </div>
          </div>
        )}

        <div className="mt-4 divide-y divide-[var(--border-subtle)]">
          {pats.length === 0 ? (
            <p className="py-4 text-xs text-[var(--text-muted)]">尚未创建任何静态接入密钥。</p>
          ) : (
            pats.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                <div>
                  <p className="font-medium">
                    {item.name}{' '}
                    {item.revokedAt && (
                      <span className="ml-1 rounded bg-red-500/10 px-1.5 py-0.5 text-[10px] text-[var(--danger)]">
                        已吊销
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                    {item.tokenPrefix}… · {item.scopes.join(', ')}
                  </p>
                </div>
                {!item.revokedAt && (
                  <button
                    type="button"
                    onClick={() => handleRevokePat(item.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-xs text-[var(--danger)] hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> 吊销
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </section>

      {/* OAuth 2.1 Active Grants */}
      <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <h2 className="text-sm font-semibold">OAuth 2.1 已注册客户端与授权会话</h2>
        <p className="mt-1 text-xs text-[var(--text-secondary)]">
          已注册客户端 <span className="tabular-nums font-medium">{props.initialClients.length}</span> 个，令牌记录{' '}
          <span className="tabular-nums font-medium">{tokens.length}</span> 条。
        </p>

        <div className="mt-4 divide-y divide-[var(--border-subtle)]">
          {tokens.length === 0 ? (
            <p className="py-4 text-xs text-[var(--text-muted)]">
              尚无 OAuth 2.1 授权会话。从 Gemini Web 等支持 OAuth 2.1 的客户端连接后将显示在此处。
            </p>
          ) : (
            tokens.map((grant) => (
              <div key={grant.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                <div>
                  <p className="font-mono font-medium">
                    {grant.accessTokenPrefix}…{' '}
                    {grant.revokedAt && (
                      <span className="ml-1 rounded bg-red-500/10 px-1.5 py-0.5 font-sans text-[10px] text-[var(--danger)]">
                        已吊销
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    客户端 {grant.clientId} · {grant.scopes.join(', ')}
                  </p>
                </div>
                {!grant.revokedAt && (
                  <button
                    type="button"
                    onClick={() => handleRevokeFamily(grant.familyId)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-xs text-[var(--danger)] hover:bg-red-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> 吊销会话族
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
