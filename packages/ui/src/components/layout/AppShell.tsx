'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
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
import { ToastProvider } from '../ui/ToastProvider'
import { BrandMark } from './BrandMark'
import { CommandPalette } from './CommandPalette'
import { ThemeToggle } from './ThemeToggle'

interface AppShellProps {
  children: React.ReactNode
  displayName: string
  mode?: 'desktop' | 'cloud'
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

export function AppShell({ children, displayName, mode = 'desktop' }: AppShellProps) {
  const pathname = usePathname()
  const router = useRouter()
  const [mobileOpen, setMobileOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const isCloud = mode === 'cloud'
  const badgeText = isCloud ? 'Cloud' : 'Desktop'
  const accountSubtitle = isCloud ? '私有云端账户' : '本地桌面版 · 数据仅存本机'

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setMobileOpen(false)
        setPaletteOpen((prev) => !prev)
      } else if (e.key === 'Escape' && mobileOpen) {
        setMobileOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen])

  async function handleLogout() {
    if (loggingOut) return
    setLoggingOut(true)
    try {
      const res = await fetch('/api/auth/logout', { method: 'POST' })
      if (!res.ok) {
        setLoggingOut(false)
        return
      }
      router.push('/login')
      router.refresh()
    } catch {
      setLoggingOut(false)
    }
  }

  return (
    <ToastProvider>
      <div className="flex min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        {/* Desktop Sticky Sidebar */}
        <aside className="hidden w-60 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] backdrop-blur-xl lg:sticky lg:top-0 lg:flex lg:h-screen">
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4">
            <Link href="/dashboard" className="flex items-center gap-2 font-semibold tracking-tight">
              <BrandMark size={28} />
              <span className="text-sm">DayDock</span>
            </Link>
            <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
              {badgeText}
            </span>
          </div>

          <nav className="flex-1 space-y-0.5 overflow-y-auto px-2.5 py-3" aria-label="主导航">
            {NAV_ITEMS.map((item) => {
              const active = pathname === item.href || pathname.startsWith(`${item.href}/`)
              const Icon = item.icon
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13.5px] transition-all duration-150 ${
                    active
                      ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </Link>
              )
            })}
          </nav>

          <div className="shrink-0 border-t border-[var(--border-subtle)] p-3">
            <div className="flex items-center justify-between gap-2 px-1">
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-[var(--text-primary)]">{displayName}</p>
                <p className="text-[11px] text-[var(--text-muted)]">{accountSubtitle}</p>
              </div>
              {isCloud && (
                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={handleLogout}
                  className="rounded-md border border-[var(--border-subtle)] px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-60"
                >
                  {loggingOut ? '退出中…' : '退出登录'}
                </button>
              )}
            </div>
          </div>
        </aside>

        {/* Mobile Drawer */}
        {mobileOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <div
              className="fixed inset-0 bg-black/45 backdrop-blur-[2px]"
              onClick={() => setMobileOpen(false)}
              aria-hidden="true"
            />
            <aside
              role="dialog"
              aria-modal="true"
              aria-label="导航菜单"
              className="relative z-10 flex w-64 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] shadow-xl backdrop-blur-xl"
            >
              <div className="flex h-14 items-center justify-between border-b border-[var(--border-subtle)] px-4">
                <span className="flex items-center gap-2 text-sm font-semibold">
                  <BrandMark size={24} />
                  <span>DayDock</span>
                </span>
                <button
                  type="button"
                  onClick={() => setMobileOpen(false)}
                  aria-label="关闭导航"
                  className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <nav className="flex-1 space-y-0.5 overflow-y-auto px-2.5 py-3">
                {NAV_ITEMS.map((item) => {
                  const active = pathname === item.href || pathname.startsWith(`${item.href}/`)
                  const Icon = item.icon
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => setMobileOpen(false)}
                      className={`flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13.5px] transition-all duration-150 ${
                        active
                          ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span>{item.label}</span>
                    </Link>
                  )
                })}
              </nav>
              <div className="border-t border-[var(--border-subtle)] p-3">
                <div className="flex items-center justify-between gap-2 px-1">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-[var(--text-primary)]">{displayName}</p>
                    <p className="text-[11px] text-[var(--text-muted)]">{accountSubtitle}</p>
                  </div>
                  {isCloud && (
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={handleLogout}
                      className="rounded-md border border-[var(--border-subtle)] px-2 py-1 text-xs text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] disabled:opacity-60"
                    >
                      {loggingOut ? '退出中…' : '退出登录'}
                    </button>
                  )}
                </div>
              </div>
            </aside>
          </div>
        )}

        {/* Main Content */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] px-4 backdrop-blur-xl lg:px-8">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                aria-label="打开导航"
                className="rounded-md p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] lg:hidden"
              >
                <Menu className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={() => setPaletteOpen(true)}
                aria-label="打开全局搜索与快速导航"
                className="flex items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 px-3.5 py-1.5 text-xs text-[var(--text-muted)] shadow-xs transition-all hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-secondary)]"
              >
                <Search className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">搜索公司、岗位、备考资料或题库…</span>
                <span className="sm:hidden">搜索…</span>
                <kbd className="hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium sm:inline">
                  ⌘K
                </kbd>
              </button>
            </div>

            <div className="flex items-center gap-2">
              <ThemeToggle />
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

        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      </div>
    </ToastProvider>
  )
}
