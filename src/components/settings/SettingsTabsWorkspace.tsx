'use client'

import { useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ArrowLeftRight, KeyRound, ShieldCheck } from 'lucide-react'
import { McpSettingsPanel } from './McpSettingsPanel'
import {
  PortabilitySettingsPanel,
  type ImportSessionItem,
} from './PortabilitySettingsPanel'
import {
  SecurityAuditPanel,
  type AuditLogViewItem,
} from './SecurityAuditPanel'

type SettingsTab = 'mcp' | 'export' | 'security'

const TABS: Array<{ id: SettingsTab; label: string; icon: typeof KeyRound }> = [
  { id: 'mcp', label: 'MCP 与 OAuth 接入', icon: KeyRound },
  { id: 'export', label: '迁移与导出中心', icon: ArrowLeftRight },
  { id: 'security', label: '安全与审计日志', icon: ShieldCheck },
]

export function SettingsTabsWorkspace(props: {
  initialTab: SettingsTab
  appOrigin: string
  authMode: 'local-none' | 'single-admin'
  storageDriver: 'local' | 'r2'
  exportThresholdMb: number
  initialPats: Parameters<typeof McpSettingsPanel>[0]['initialPats']
  initialClients: Parameters<typeof McpSettingsPanel>[0]['initialClients']
  initialTokens: Parameters<typeof McpSettingsPanel>[0]['initialTokens']
  initialImportSessions: ImportSessionItem[]
  initialAuditLogs: AuditLogViewItem[]
  initialAuditNextCursor: string | null
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [activeTab, setActiveTab] = useState<SettingsTab>(props.initialTab)

  function switchTab(tab: SettingsTab) {
    setActiveTab(tab)
    const next = new URLSearchParams(searchParams.toString())
    next.set('tab', tab)
    router.replace(`/settings?${next.toString()}`, { scroll: false })
  }

  return (
    <div className="space-y-6">
      <div
        role="tablist"
        aria-label="设置分类"
        className="inline-flex flex-wrap gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1"
      >
        {TABS.map((tab) => {
          const Icon = tab.icon
          const selected = activeTab === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => switchTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium transition-colors ${
                selected
                  ? 'bg-[var(--accent)] text-white'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          )
        })}
      </div>

      {activeTab === 'mcp' && (
        <McpSettingsPanel
          appOrigin={props.appOrigin}
          initialPats={props.initialPats}
          initialClients={props.initialClients}
          initialTokens={props.initialTokens}
        />
      )}

      {activeTab === 'export' && (
        <PortabilitySettingsPanel
          storageDriver={props.storageDriver}
          exportThresholdMb={props.exportThresholdMb}
          initialSessions={props.initialImportSessions}
        />
      )}

      {activeTab === 'security' && (
        <SecurityAuditPanel
          authMode={props.authMode}
          initialLogs={props.initialAuditLogs}
          initialNextCursor={props.initialAuditNextCursor}
        />
      )}
    </div>
  )
}
