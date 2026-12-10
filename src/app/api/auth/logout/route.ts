import { getDb } from '@/db/client'
import { toErrorResponse } from '@/lib/errors'
import { assertSameOriginRequest, jsonNoStore } from '@/lib/http'
import {
  buildClearSessionCookieHeader,
  parseCookieHeader,
  revokeSessionToken,
  SESSION_COOKIE_NAME,
} from '@/modules/auth/service'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    const cookies = parseCookieHeader(request.headers.get('cookie'))
    const token = cookies.get(SESSION_COOKIE_NAME) ?? null
    const db = await getDb()
    await revokeSessionToken(db, token)
    return jsonNoStore({ ok: true }, 200, {
      'Set-Cookie': buildClearSessionCookieHeader(),
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
