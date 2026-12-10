import { z } from 'zod'
import { getDb } from '@/db/client'
import { AppError, toErrorResponse } from '@/lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '@/lib/http'
import { enforceRateLimit, extractClientIp } from '@/lib/rate-limit'
import {
  changeAdminPassword,
  parseCookieHeader,
  requireWebActor,
  SESSION_COOKIE_NAME,
} from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

const JSON_BODY_MAX_BYTES = 16_384

const changePasswordSchema = z.strictObject({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(10).max(128),
  revokeOtherSessions: z.boolean().optional(),
})

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    enforceRateLimit({
      key: `auth:password:${actor.userId}`,
      limit: 8,
      windowMs: 60_000,
    })

    const raw = await readBoundedJsonBody(request, JSON_BODY_MAX_BYTES)
    const parsed = changePasswordSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid password change parameters')
    }

    const currentSessionToken =
      parseCookieHeader(request.headers.get('cookie')).get(SESSION_COOKIE_NAME) ?? null
    const ip = extractClientIp(request)

    const result = await changeAdminPassword(db, actor, {
      ...parsed.data,
      currentSessionToken,
      ip,
    })
    return jsonNoStore(result)
  } catch (error) {
    return toErrorResponse(error)
  }
}
