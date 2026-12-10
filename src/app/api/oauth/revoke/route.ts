import { getDb } from '@/db/client'
import {
  oauthErrorResponse,
  oauthJsonResponse,
  OAuthProtocolError,
  revokeOAuthToken,
} from '@/modules/oauth/service'

export const dynamic = 'force-dynamic'

const MAX_REVOKE_BYTES = 16_384

export async function POST(request: Request): Promise<Response> {
  try {
    const contentLength = Number(request.headers.get('content-length') ?? '0')
    if (Number.isFinite(contentLength) && contentLength > MAX_REVOKE_BYTES) {
      throw new OAuthProtocolError(413, 'invalid_request', 'Revocation body too large')
    }

    const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
    const rawText = await request.text()
    if (Buffer.byteLength(rawText, 'utf8') > MAX_REVOKE_BYTES) {
      throw new OAuthProtocolError(413, 'invalid_request', 'Revocation body too large')
    }

    let token = ''
    if (contentType.includes('application/json')) {
      try {
        const parsed = JSON.parse(rawText) as { token?: unknown }
        if (typeof parsed.token === 'string') token = parsed.token
      } catch {
        throw new OAuthProtocolError(400, 'invalid_request', 'Invalid JSON body')
      }
    } else {
      token = new URLSearchParams(rawText).get('token') ?? ''
    }

    const db = await getDb()
    await revokeOAuthToken(db, token)
    // Per RFC 7009, always respond 200 OK even if token was unknown
    return oauthJsonResponse({ revoked: true }, 200)
  } catch (error) {
    return oauthErrorResponse(error)
  }
}
