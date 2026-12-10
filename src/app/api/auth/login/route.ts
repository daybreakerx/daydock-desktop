import { z } from 'zod'
import { getDb } from '@/db/client'
import { AppError, toErrorResponse } from '@/lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '@/lib/http'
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
      ip: request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? null,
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
