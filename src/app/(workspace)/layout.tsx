import { AppShell } from '@/components/layout/AppShell'
import { getDb } from '@/db/client'
import { resolveLocalOwnerActor } from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

export default async function WorkspaceLayout({ children }: { children: React.ReactNode }) {
  const db = await getDb()
  const actor = await resolveLocalOwnerActor(db)

  return <AppShell displayName={actor.displayName}>{children}</AppShell>
}
