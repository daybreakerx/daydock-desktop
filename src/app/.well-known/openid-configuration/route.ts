import {
  buildAuthorizationServerMetadata,
  oauthJsonResponse,
  resolveOAuthOrigin,
} from '@/modules/oauth/service'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  const origin = resolveOAuthOrigin(request)
  return oauthJsonResponse(buildAuthorizationServerMetadata(origin))
}
