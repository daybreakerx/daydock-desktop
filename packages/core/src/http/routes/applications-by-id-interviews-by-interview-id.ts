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
  archiveInterview,
  getInterviewDetail,
  updateInterview,
} from '../../modules/applications/service'


const isoDateTime = z.string().datetime({ offset: true })

const updateInterviewSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  qaItemsJson: z.array(z.unknown()).max(200).optional(),
  notesMd: z.string().max(100_000).optional(),
  reflectionMd: z.string().max(100_000).optional(),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  outcome: z.string().max(80).nullable().optional(),
  scheduledAt: isoDateTime.nullable().optional(),
  format: z.string().max(80).nullable().optional(),
  interviewerInfo: z.string().max(2000).nullable().optional(),
  roundName: z.string().trim().min(1).max(160).optional(),
})

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; interviewId: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id, interviewId } = await context.params
    const detail = await getInterviewDetail(db, actor, id, interviewId)
    return jsonNoStore(detail)
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; interviewId: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const raw = await readBoundedJsonBody(request, 524_288)
    const parsed = updateInterviewSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid interview update payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const { id, interviewId } = await context.params
    const interview = await updateInterview(db, actor, id, interviewId, parsed.data)
    return jsonNoStore(interview)
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; interviewId: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id, interviewId } = await context.params
    const interview = await archiveInterview(db, actor, id, interviewId)
    return jsonNoStore(interview)
  } catch (error) {
    return toErrorResponse(error)
  }
}
