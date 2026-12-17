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
import { createAssessment, listAssessments } from '../../modules/applications/service'


const isoDateTime = z.string().datetime({ offset: true })

const createAssessmentSchema = z.strictObject({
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

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const assessments = await listAssessments(db, actor, id)
    return jsonNoStore({ assessments })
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
    const parsed = createAssessmentSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid assessment payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const { id } = await context.params
    const assessment = await createAssessment(db, actor, id, parsed.data)
    return jsonNoStore(assessment, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
