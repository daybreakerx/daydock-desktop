import { readAppEnv } from '@/config/env'
import { getDb } from '@/db/client'
import { toErrorResponse } from '@/lib/errors'
import { jsonNoStore } from '@/lib/http'
import { resolveWebActorFromRequest } from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const env = readAppEnv()
    const db = await getDb()
    const actor = await resolveWebActorFromRequest(db, request)
    return jsonNoStore({
      authenticated: Boolean(actor),
      runtimeMode: env.RUNTIME_MODE,
      authMode: env.AUTH_MODE,
      user: actor
        ? {
            id: actor.userId,
            email: actor.email,
            displayName: actor.displayName,
            role: actor.role,
          }
        : null,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
