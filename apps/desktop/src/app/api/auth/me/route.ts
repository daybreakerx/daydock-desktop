import { getDb } from '@/db/client'
import { toErrorResponse } from '@daydock/core/lib/errors'
import { jsonNoStore } from '@daydock/core/lib/http'
import { resolveLocalOwnerActor } from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await resolveLocalOwnerActor(db)
    return jsonNoStore({
      authenticated: true,
      runtimeMode: 'local',
      authMode: 'local-none',
      user: {
        id: actor.userId,
        email: actor.email,
        displayName: actor.displayName,
        role: actor.role,
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
