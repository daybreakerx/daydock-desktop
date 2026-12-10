import { getDb } from '@/db/client'
import { readBoundedJsonBody } from '@/lib/http'
import {
  oauthErrorResponse,
  oauthJsonResponse,
  registerDynamicOAuthClient,
} from '@/modules/oauth/service'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readBoundedJsonBody(request, 32_768)
    const db = await getDb()
    const client = await registerDynamicOAuthClient(db, body)
    return oauthJsonResponse(client, 201)
  } catch (error) {
    return oauthErrorResponse(error)
  }
}
