import { getDb } from '@/db/client'
import { AppError, toErrorResponse } from '@/lib/errors'
import { assertSameOriginRequest, jsonNoStore } from '@/lib/http'
import { requireWebActor } from '@/modules/auth/service'
import { revokeMcpPat } from '@/modules/mcp/tokens'

export const dynamic = 'force-dynamic'

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const revoked = await revokeMcpPat(db, actor, id)
    if (!revoked) {
      throw new AppError(404, 'TOKEN_NOT_FOUND', 'Token not found or already revoked')
    }
    return jsonNoStore({ revoked: true, id })
  } catch (error) {
    return toErrorResponse(error)
  }
}
