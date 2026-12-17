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
  archiveAssessment,
  updateAssessment,
} from '../../modules/applications/service'


const isoDateTime = z.string().datetime({ offset: true })

const updateAssessmentSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  kind: z.string().max(80).nullable().optional(),
  platform: z.string().max(120).nullable().optional(),
  takenAt: isoDateTime.nullable().optional(),
  promptMd: z.string().max(120_000).optional(),
  submissionMd: z.string().max(120_000).optional(),
  repoUrl: z.string().max(1000).nullable().optional(),
  reviewMd: z.string().max(120_000).optional(),
  outcome: z.string().max(80).nullable().optional(),
  assetIds: z.array(z.string().uuid()).max(50).optional(),
})

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; assessmentId: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const raw = await readBoundedJsonBody(request, 524_288)
    const parsed = updateAssessmentSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid assessment update payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const { id, assessmentId } = await context.params
    const assessment = await updateAssessment(db, actor, id, assessmentId, parsed.data)
    return jsonNoStore(assessment)
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; assessmentId: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id, assessmentId } = await context.params
    const assessment = await archiveAssessment(db, actor, id, assessmentId)
    return jsonNoStore(assessment)
  } catch (error) {
    return toErrorResponse(error)
  }
}
