import '@/runtime/init'
import type { AppDb } from '@daydock/core/db/types'
import type { ActorContext } from '@daydock/core/modules/auth/types'
import { resolveLocalOwnerActor } from '@/modules/auth/service'

export async function resolvePageActor(db: AppDb): Promise<ActorContext | null> {
  return resolveLocalOwnerActor(db)
}
