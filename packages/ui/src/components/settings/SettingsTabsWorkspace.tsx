'use client'

import { useState, type ReactNode } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ArrowLeftRight, KeyRound, ShieldCheck } from 'lucide-react'

export type SettingsTab = 'mcp' | 'export' | 'security'

export function SettingsTabsWorkspace(props: {
  initialTab: SettingsTab
  mcpTabLabel: string
  mcpPanel: ReactNode
  exportPanel: ReactNode
  securityPanel: ReactNode
}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [activeTab, setActiveTab] = useState<SettingsTab>(props.initialTab)

  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof KeyRound }> = [
    { id: 'mcp', label: props.mcpTabLabel, icon: KeyRound },
    { id: 'export', label: '迁移与导出中心', icon: ArrowLeftRight },
    { id: 'security', label: '安全与审计日志', icon: ShieldCheck },
  ]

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
        {tabs.map((tab) => {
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

      {activeTab === 'mcp' && props.mcpPanel}
      {activeTab === 'export' && props.exportPanel}
      {activeTab === 'security' && props.securityPanel}
    </div>
  )
}
