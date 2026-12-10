import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { AppShell } from '@/components/layout/AppShell'
import { readAppEnv } from '@/config/env'
import { getDb } from '@/db/client'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const env = readAppEnv()
  const db = await getDb()
  const cookieStore = await cookies()
  const sessionToken = cookieStore.get(SESSION_COOKIE_NAME)?.value
  const actor = await resolveWebActorFromSessionToken(db, sessionToken)

  if (!actor) {
    redirect('/login')
  }

  return (
    <AppShell
      runtimeMode={env.RUNTIME_MODE}
      displayName={actor.displayName}
      authMode={env.AUTH_MODE}
    >
      {children}
    </AppShell>
  )
}
