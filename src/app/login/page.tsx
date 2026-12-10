import { redirect } from 'next/navigation'
import { LoginForm } from '@/components/auth/LoginForm'
import { readAppEnv } from '@/config/env'

export const dynamic = 'force-dynamic'

function sanitizeNextPath(raw: string | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(raw)) {
    return '/dashboard'
  }
  try {
    const resolved = new URL(raw, 'https://daydock.invalid')
    if (resolved.origin !== 'https://daydock.invalid') {
      return '/dashboard'
    }
    return `${resolved.pathname}${resolved.search}${resolved.hash}`
  } catch {
    return '/dashboard'
  }
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>
}) {
  const env = readAppEnv()
  if (env.AUTH_MODE === 'local-none') {
    redirect('/dashboard')
  }

  const sp = await searchParams
  const nextPath = sanitizeNextPath(sp.next)

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] px-4">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-sm">
        <div className="mb-6">
          <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--text-primary)] text-xs font-bold text-[var(--bg-surface)]">
            IH
          </div>
          <h1 className="text-lg font-semibold tracking-tight">登录 DayDock</h1>
          <p className="mt-1 text-xs text-[var(--text-secondary)]">
            个人私有云端工作台，仅限账户所有者访问。
          </p>
        </div>

        <LoginForm nextPath={nextPath} />
      </div>
    </div>
  )
}
