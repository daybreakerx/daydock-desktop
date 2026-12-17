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
import { createInterview, listInterviews } from '../../modules/applications/service'


const isoDateTime = z.string().datetime({ offset: true })

const createInterviewSchema = z.strictObject({
  roundNumber: z.number().int().min(1).max(2_147_483_647).optional(),
  roundName: z.string().trim().min(1).max(160).optional(),
  scheduledAt: isoDateTime.nullable().optional(),
  format: z.string().max(80).nullable().optional(),
  interviewerInfo: z.string().max(2000).nullable().optional(),
  notesMd: z.string().max(100_000).optional(),
  qaItemsJson: z.array(z.unknown()).max(200).optional(),
  reflectionMd: z.string().max(100_000).optional(),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  outcome: z.string().max(80).nullable().optional(),
})

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const interviews = await listInterviews(db, actor, id)
    return jsonNoStore({ interviews })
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
    const parsed = createInterviewSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid interview payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const { id } = await context.params
    const interview = await createInterview(db, actor, id, parsed.data)
    return jsonNoStore(interview, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
