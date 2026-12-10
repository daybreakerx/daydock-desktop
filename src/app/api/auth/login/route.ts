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
  buildSessionCookieHeader,
  loginAdminWithPassword,
} from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

const loginSchema = z.strictObject({
  email: z.string().email().max(160),
  password: z.string().min(1).max(200),
})

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    const clientIp = extractClientIp(request)
    enforceRateLimit({ key: `auth:login:${clientIp}`, limit: 15, windowMs: 60_000 })
    // Defense-in-depth global single-admin login cap prevents IP/header rotation brute force
    enforceRateLimit({ key: 'auth:login:global', limit: 30, windowMs: 60_000 })
    requireJsonContentType(request)
    const raw = await readBoundedJsonBody(request, 16_384)
    const parsed = loginSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Please provide a valid email and password')
    }

    const db = await getDb()
    const { actor, sessionToken, expiresAt } = await loginAdminWithPassword(db, {
      email: parsed.data.email,
      password: parsed.data.password,
      userAgent: request.headers.get('user-agent'),
      ip: clientIp === 'unknown' ? null : clientIp,
    })

    return jsonNoStore(
      {
        user: {
          id: actor.userId,
          email: actor.email,
          displayName: actor.displayName,
          role: actor.role,
        },
        expiresAt: expiresAt.toISOString(),
      },
      200,
      {
        'Set-Cookie': buildSessionCookieHeader(sessionToken),
      },
    )
  } catch (error) {
    return toErrorResponse(error)
  }
}
