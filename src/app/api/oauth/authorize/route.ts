import { getDb } from '@/db/client'
import {
  assertSameOriginRequest,
  readBoundedJsonBody,
  requireJsonContentType,
} from '@/lib/http'
import { requireWebActor } from '@/modules/auth/service'
import {
  issueAuthorizationCode,
  oauthErrorResponse,
  oauthJsonResponse,
  OAuthProtocolError,
  resolveOAuthOrigin,
  validateAuthorizeParams,
  verifyOAuthConsentCsrfToken,
} from '@/modules/oauth/service'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const origin = resolveOAuthOrigin(request)

    const json = (await readBoundedJsonBody(request, 32_768)) as Record<string, unknown>
    const raw: Record<string, string | null> = {}
    for (const [k, v] of Object.entries(json)) {
      raw[k] = typeof v === 'string' ? v : null
    }

    const validated = await validateAuthorizeParams(
      db,
      {
        responseType: raw.response_type ?? 'code',
        clientId: raw.client_id,
        redirectUri: raw.redirect_uri,
        codeChallenge: raw.code_challenge,
        codeChallengeMethod: raw.code_challenge_method ?? 'S256',
        scope: raw.scope,
        resource: raw.resource,
        state: raw.state,
      },
      origin,
    )

    if (
      !verifyOAuthConsentCsrfToken(raw.csrf_token, {
        userId: actor.userId,
        clientId: validated.clientId,
        redirectUri: validated.redirectUri,
        codeChallenge: validated.codeChallenge,
      })
    ) {
      throw new OAuthProtocolError(403, 'invalid_request', 'Invalid or expired consent CSRF token')
    }

    if (raw.decision !== 'approve') {
      const denyUrl = new URL(validated.redirectUri)
      denyUrl.searchParams.set('error', 'access_denied')
      denyUrl.searchParams.set('error_description', 'The user denied the authorization request')
      if (validated.state) {
        denyUrl.searchParams.set('state', validated.state)
      }
      return oauthJsonResponse({ redirectUrl: denyUrl.toString() })
    }

    const issued = await issueAuthorizationCode(db, actor, validated)
    return oauthJsonResponse({ redirectUrl: issued.redirectUrl })
  } catch (error) {
    return oauthErrorResponse(error)
  }
}
