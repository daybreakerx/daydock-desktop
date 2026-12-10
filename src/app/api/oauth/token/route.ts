import { getDb } from '@/db/client'
import {
  exchangeOAuthToken,
  oauthErrorResponse,
  oauthJsonResponse,
  OAuthProtocolError,
} from '@/modules/oauth/service'

export const dynamic = 'force-dynamic'

async function readTokenParams(request: Request): Promise<URLSearchParams> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
  const rawText = await request.text()
  if (rawText.length > 32_768) {
    throw new OAuthProtocolError(413, 'invalid_request', 'Token request body too large')
  }

  if (contentType.includes('application/json')) {
    try {
      const parsed = JSON.parse(rawText) as Record<string, unknown>
      const params = new URLSearchParams()
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string') params.set(k, v)
      }
      return params
    } catch {
      throw new OAuthProtocolError(400, 'invalid_request', 'Invalid JSON body')
    }
  }

  return new URLSearchParams(rawText)
}

export async function POST(request: Request): Promise<Response> {
  try {
    const params = await readTokenParams(request)
    const db = await getDb()
    const payload = await exchangeOAuthToken(db, params, request)
    return oauthJsonResponse(payload, 200)
  } catch (error) {
    return oauthErrorResponse(error)
  }
}
