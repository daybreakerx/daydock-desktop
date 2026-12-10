import { getDb } from '@/db/client'
import { toErrorResponse } from '@/lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '@/lib/http'
import { requireWebActor } from '@/modules/auth/service'
import {
  archiveAiContextNote,
  getAiContextNote,
  updateAiContextNote,
} from '@/modules/profile/service'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const note = await getAiContextNote(db, actor, id)
    return jsonNoStore({ note })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const raw = await readBoundedJsonBody(request, 262_144)
    const note = await updateAiContextNote(db, actor, id, raw)
    return jsonNoStore({ note })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    await archiveAiContextNote(db, actor, id)
    return jsonNoStore({ archived: true, id })
  } catch (error) {
    return toErrorResponse(error)
  }
}
