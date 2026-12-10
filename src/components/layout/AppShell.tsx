'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState } from 'react'
import {
  BookOpen,
  Briefcase,
  Building2,
  FileText,
  HelpCircle,
  LayoutDashboard,
  Menu,
  Mic,
  Search,
  Settings,
  User,
  X,
} from 'lucide-react'

interface AppShellProps {
  children: React.ReactNode
  displayName: string
}

const NAV_ITEMS = [
  { href: '/dashboard', label: '工作台', icon: LayoutDashboard },
  { href: '/applications', label: '投递追踪', icon: Briefcase },
  { href: '/companies', label: '公司档案', icon: Building2 },
  { href: '/resumes', label: '简历中心', icon: FileText },
  { href: '/prep', label: '备考资料', icon: BookOpen },
  { href: '/questions', label: '面试题库', icon: HelpCircle },
  { href: '/recordings', label: '面试录音', icon: Mic },
  { href: '/profile', label: '个人与 AI 背景', icon: User },
  { href: '/settings', label: '设置与 MCP', icon: Settings },
] as const

export function AppShell({ children, displayName }: AppShellProps) {
  const pathname = usePathname()
  const [mobileOpen, setMobileOpen] = useState(false)

  return (
    <div className="flex min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Desktop Sidebar */}
      <aside className="hidden w-60 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] lg:flex">
        <div className="flex h-14 items-center justify-between border-b border-[var(--border-subtle)] px-4">
          <Link href="/dashboard" className="flex items-center gap-2 font-semibold tracking-tight">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--text-primary)] text-xs font-bold text-[var(--bg-surface)]">
              DD
            </span>
            <span className="text-sm">DayDock</span>
          </Link>
          <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
            Desktop
          </span>
        </div>

        <nav className="flex-1 space-y-0.5 px-2.5 py-3" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`)
            const Icon = item.icon
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                  active
                    ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            )
          })}
        </nav>

        <div className="border-t border-[var(--border-subtle)] p-3">
          <div className="min-w-0 px-1">
            <p className="truncate text-xs font-medium text-[var(--text-primary)]">{displayName}</p>
            <p className="text-[11px] text-[var(--text-muted)]">本地桌面版 · 数据仅存本机</p>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-10 flex w-64 flex-col bg-[var(--bg-surface)] shadow-xl">
            <div className="flex h-14 items-center justify-between border-b border-[var(--border-subtle)] px-4">
              <span className="text-sm font-semibold">DayDock</span>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="关闭导航"
                className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <nav className="flex-1 space-y-0.5 px-2.5 py-3">
              {NAV_ITEMS.map((item) => {
                const active = pathname === item.href || pathname.startsWith(`${item.href}/`)
                const Icon = item.icon
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm ${
                      active
                        ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </Link>
                )
              })}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-4 backdrop-blur-sm lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              aria-label="打开导航"
              className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs text-[var(--text-muted)]">
              <Search className="h-3.5 w-3.5" />
              <span>搜索公司、岗位、备考资料或题库…</span>
              <kbd className="hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium sm:inline">
                ⌘K
              </kbd>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/settings"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            >
              MCP 连接配置
            </Link>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 lg:px-8 lg:py-8">
          {children}
        </main>
      </div>
    </div>
  )
}
