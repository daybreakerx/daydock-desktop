import { AppShell } from '@daydock/ui/components/layout/AppShell'
import { getDb } from '@/db/client'
import { resolvePageActor } from '@/runtime/page-actor'

export const dynamic = 'force-dynamic'

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const db = await getDb()
  const actor = await resolvePageActor(db)
  if (!actor) return null

  return (
    <AppShell displayName={actor.displayName} mode="desktop">
      {children}
    </AppShell>
  )
}
