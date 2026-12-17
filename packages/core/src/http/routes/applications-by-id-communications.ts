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
  createCommunication,
  listCommunications,
} from '../../modules/applications/service'


const isoDateTime = z.string().datetime({ offset: true })

const createCommunicationSchema = z.strictObject({
  occurredAt: isoDateTime.nullable().optional(),
  channel: z.string().max(80).nullable().optional(),
  contactRole: z.string().max(120).nullable().optional(),
  contactName: z.string().max(160).nullable().optional(),
  summaryMd: z.string().max(100_000).optional(),
  assetIds: z.array(z.string().uuid()).max(50).optional(),
})

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const communications = await listCommunications(db, actor, id)
    return jsonNoStore({ communications })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const raw = await readBoundedJsonBody(request, 524_288)
    const parsed = createCommunicationSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid communication payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const { id } = await context.params
    const communication = await createCommunication(db, actor, id, parsed.data)
    return jsonNoStore(communication, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
