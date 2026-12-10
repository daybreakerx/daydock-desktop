import { z } from 'zod'
import { getDb } from '@/db/client'
import { AppError, toErrorResponse } from '@/lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '@/lib/http'
import { requireWebActor } from '@/modules/auth/service'
import {
  createAdminOAuthClient,
  listOAuthClientsAndGrants,
  revokeOAuthFamilyByOwner,
} from '@/modules/oauth/service'

export const dynamic = 'force-dynamic'

const createClientSchema = z.strictObject({
  clientName: z.string().min(1).max(80),
  redirectUris: z.array(z.string().url().max(2048)).min(1).max(10),
  tokenEndpointAuthMethod: z.enum(['none', 'client_secret_post', 'client_secret_basic']).optional(),
})

const revokeFamilySchema = z.strictObject({
  familyId: z.string().uuid(),
})

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const data = await listOAuthClientsAndGrants(db, actor)
    return jsonNoStore(data)
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const raw = await readBoundedJsonBody(request, 16_384)
    const parsed = createClientSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid OAuth client metadata')
    }
    const client = await createAdminOAuthClient(db, actor, parsed.data)
    return jsonNoStore(client, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const raw = await readBoundedJsonBody(request, 8_192)
    const parsed = revokeFamilySchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Valid familyId is required')
    }
    await revokeOAuthFamilyByOwner(db, actor, parsed.data.familyId)
    return jsonNoStore({ revoked: true, familyId: parsed.data.familyId })
  } catch (error) {
    return toErrorResponse(error)
  }
}
