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
import { addQuestionOccurrence } from '@/modules/prep/service'

export const dynamic = 'force-dynamic'

const JSON_BODY_MAX_BYTES = 524_288

const addQuestionOccurrenceSchema = z.strictObject({
  companyId: z.string().uuid().nullable().optional(),
  interviewId: z.string().uuid().nullable().optional(),
  assessmentId: z.string().uuid().nullable().optional(),
  occurredAt: z.string().datetime({ offset: true }).nullable().optional(),
})

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const raw = await readBoundedJsonBody(request, JSON_BODY_MAX_BYTES)
    const parsed = addQuestionOccurrenceSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Invalid question occurrence parameters',
      )
    }

    const result = await addQuestionOccurrence(db, actor, id, parsed.data)
    return jsonNoStore(result, result.created ? 201 : 200)
  } catch (error) {
    return toErrorResponse(error)
  }
}
