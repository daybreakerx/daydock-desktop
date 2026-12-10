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
import { createMcpPat, listMcpPats } from '@/modules/mcp/tokens'

export const dynamic = 'force-dynamic'

const createPatSchema = z.strictObject({
  name: z.string().min(1).max(80),
  scopes: z.array(z.enum(['mcp:read', 'mcp:write'])).min(1).max(2),
})

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const tokens = await listMcpPats(db, actor)
    return jsonNoStore({ tokens })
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
    const parsed = createPatSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid token parameters')
    }
    const created = await createMcpPat(db, actor, parsed.data)
    return jsonNoStore(created, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
