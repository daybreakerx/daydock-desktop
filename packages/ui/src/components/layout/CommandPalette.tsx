'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  ArrowRight,
  BookOpen,
  Briefcase,
  Building2,
  FileText,
  HelpCircle,
  LayoutDashboard,
  Loader2,
  Mic,
  Search,
  Settings,
  User,
  X,
} from 'lucide-react'
import { safeJson } from '../../lib/api-client'
import type { GlobalSearchItem } from '@daydock/core/lib/search-types'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
}

interface PaletteEntry {
  id: string
  group: string
  title: string
  subtitle: string
  href: string
  badge?: string
  icon: typeof Search
}

const QUICK_NAV: PaletteEntry[] = [
  { id: 'nav:/dashboard', group: '快速导航', title: '工作台', subtitle: '总览投递进度与待办', href: '/dashboard', icon: LayoutDashboard },
  { id: 'nav:/applications', group: '快速导航', title: '投递追踪', subtitle: '管理岗位进度、面试与沟通记录', href: '/applications', icon: Briefcase },
  { id: 'nav:/companies', group: '快速导航', title: '公司档案', subtitle: '查看公司信息与关联投递', href: '/companies', icon: Building2 },
  { id: 'nav:/resumes', group: '快速导航', title: '简历中心', subtitle: '编辑 Markdown 简历与导出 PDF', href: '/resumes', icon: FileText },
  { id: 'nav:/prep', group: '快速导航', title: '备考资料', subtitle: '阅读与整理面试准备笔记', href: '/prep', icon: BookOpen },
  { id: 'nav:/questions', group: '快速导航', title: '面试题库', subtitle: '按掌握度刷题与复盘', href: '/questions', icon: HelpCircle },
  { id: 'nav:/recordings', group: '快速导航', title: '面试录音', subtitle: '回听录音与查看逐字稿', href: '/recordings', icon: Mic },
  { id: 'nav:/profile', group: '快速导航', title: '个人与 AI 背景', subtitle: '维护个人档案与 Agent 上下文', href: '/profile', icon: User },
  { id: 'nav:/settings', group: '快速导航', title: '设置与 MCP', subtitle: '数据导入导出、审计与 MCP 配置', href: '/settings', icon: Settings },
]

const TYPE_META: Record<
  GlobalSearchItem['type'],
  { label: string; icon: typeof Search }
> = {
  application: { label: '投递追踪', icon: Briefcase },
  company: { label: '公司档案', icon: Building2 },
  resume: { label: '简历中心', icon: FileText },
  prep: { label: '备考资料', icon: BookOpen },
  question: { label: '面试题库', icon: HelpCircle },
}

function CommandPaletteModal({ onClose }: { onClose: () => void }) {
  const router = useRouter()
  const inputRef = useRef<HTMLInputElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const abortRef = useRef<AbortController | null>(null)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [results, setResults] = useState<GlobalSearchItem[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)

  useEffect(() => {
    const previousActive = document.activeElement as HTMLElement | null
    const raf = requestAnimationFrame(() => inputRef.current?.focus())
    return () => {
      cancelAnimationFrame(raf)
      abortRef.current?.abort()
      if (previousActive?.isConnected) previousActive.focus()
    }
  }, [])

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) {
      abortRef.current?.abort()
      return
    }

    const timer = setTimeout(async () => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
          signal: controller.signal,
        })
        const data = await safeJson<{ items?: GlobalSearchItem[] }>(res)
        if (!controller.signal.aborted) {
          setResults(res.ok && Array.isArray(data?.items) ? data.items : [])
          setSelectedIndex(0)
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError') {
          setResults([])
        }
      } finally {
        if (abortRef.current === controller) {
          setLoading(false)
        }
      }
    }, 180)

    return () => clearTimeout(timer)
  }, [query])

  function handleQueryChange(nextValue: string) {
    setQuery(nextValue)
    setSelectedIndex(0)
    if (!nextValue.trim()) {
      abortRef.current?.abort()
      setResults([])
      setLoading(false)
    } else {
      setLoading(true)
    }
  }

  const entries: PaletteEntry[] = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) return QUICK_NAV

    const remoteEntries: PaletteEntry[] = results.map((item) => {
      const meta = TYPE_META[item.type]
      return {
        id: item.id,
        group: meta.label,
        title: item.title,
        subtitle: item.subtitle,
        href: item.href,
        badge: item.badge,
        icon: meta.icon,
      }
    })

    const matchedNav = QUICK_NAV.filter(
      (n) =>
        n.title.toLowerCase().includes(trimmed) ||
        n.subtitle.toLowerCase().includes(trimmed),
    )

    return [...remoteEntries, ...matchedNav]
  }, [query, results])

  const safeSelectedIndex = entries.length === 0 ? 0 : Math.min(selectedIndex, entries.length - 1)

  const handleSelect = useCallback(
    (entry: PaletteEntry) => {
      onClose()
      router.push(entry.href)
    },
    [onClose, router],
  )

  useEffect(() => {
    optionRefs.current[safeSelectedIndex]?.scrollIntoView({ block: 'nearest' })
  }, [safeSelectedIndex])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedIndex((prev) => (entries.length === 0 ? 0 : (prev + 1) % entries.length))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSelectedIndex((prev) =>
          entries.length === 0 ? 0 : (prev - 1 + entries.length) % entries.length,
        )
        return
      }
      if (e.key === 'Enter' && entries[safeSelectedIndex]) {
        e.preventDefault()
        handleSelect(entries[safeSelectedIndex])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [entries, safeSelectedIndex, handleSelect, onClose])

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12vh]">
      <div
        className="fixed inset-0 bg-black/45 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索与快速导航"
        className="relative z-10 w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
          {loading ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder="搜索公司、投递岗位、简历、备考资料或题库…"
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] outline-none placeholder:text-[var(--text-muted)]"
          />
          {query && (
            <button
              type="button"
              onClick={() => handleQueryChange('')}
              aria-label="清空搜索词"
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
          <kbd className="rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2">
          {entries.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-[var(--text-muted)]">
              {loading ? '正在检索工作台数据…' : `未找到与“${query.trim()}”匹配的内容`}
            </div>
          ) : (
            <ul role="listbox" className="space-y-0.5">
              {entries.map((entry, idx) => {
                const Icon = entry.icon
                const active = idx === safeSelectedIndex
                const showGroupHeader = idx === 0 || entries[idx - 1]?.group !== entry.group
                return (
                  <li key={entry.id}>
                    {showGroupHeader && (
                      <div className="px-3 pt-2 pb-1 text-[11px] font-medium text-[var(--text-muted)]">
                        {entry.group}
                      </div>
                    )}
                    <button
                      ref={(el) => {
                        optionRefs.current[idx] = el
                      }}
                      type="button"
                      role="option"
                      aria-selected={active}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => handleSelect(entry)}
                      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                        active
                          ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${
                          active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-[var(--text-primary)]">
                            {entry.title}
                          </span>
                          {entry.badge && (
                            <span className="shrink-0 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                              {entry.badge}
                            </span>
                          )}
                        </div>
                        <p className="truncate text-xs text-[var(--text-muted)]">{entry.subtitle}</p>
                      </div>
                      <ArrowRight
                        className={`h-3.5 w-3.5 shrink-0 transition-opacity ${
                          active ? 'text-[var(--accent)] opacity-100' : 'opacity-0'
                        }`}
                      />
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-4 py-2 text-[11px] text-[var(--text-muted)]">
          <span>↑↓ 选择 · Enter 打开</span>
          <span>⌘K / Ctrl+K 快速唤起</span>
        </div>
      </div>
    </div>
  )
}

export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  if (!open) return null
  return <CommandPaletteModal onClose={onClose} />
}
