import { z } from 'zod'
import { getCoreDb as getDb } from '../../runtime/context'
import { AppError, toErrorResponse } from '../../lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '../../lib/http'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import {
  archiveCommunication,
  updateCommunication,
} from '../../modules/applications/service'


const isoDateTime = z.string().datetime({ offset: true })

const updateCommunicationSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  occurredAt: isoDateTime.nullable().optional(),
  channel: z.string().max(80).nullable().optional(),
  contactRole: z.string().max(120).nullable().optional(),
  contactName: z.string().max(160).nullable().optional(),
  summaryMd: z.string().max(100_000).optional(),
  assetIds: z.array(z.string().uuid()).max(50).optional(),
})

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; commId: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const raw = await readBoundedJsonBody(request, 524_288)
    const parsed = updateCommunicationSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid communication update payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const { id, commId } = await context.params
    const communication = await updateCommunication(db, actor, id, commId, parsed.data)
    return jsonNoStore(communication)
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; commId: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id, commId } = await context.params
    const communication = await archiveCommunication(db, actor, id, commId)
    return jsonNoStore(communication)
  } catch (error) {
    return toErrorResponse(error)
  }
}
