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
  archiveQuestion,
  getQuestion,
  QUESTION_DIFFICULTIES,
  QUESTION_MASTERIES,
  updateQuestion,
} from '../../modules/prep/service'


const JSON_BODY_MAX_BYTES = 524_288

const occurrenceSchema = z.strictObject({
  companyId: z.string().uuid().nullable().optional(),
  interviewId: z.string().uuid().nullable().optional(),
  assessmentId: z.string().uuid().nullable().optional(),
  occurredAt: z.string().datetime({ offset: true }).nullable().optional(),
})

const updateQuestionSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  questionMd: z.string().trim().min(1).max(20_000).optional(),
  answerMd: z.string().max(100_000).optional(),
  followUpsMd: z.string().max(50_000).optional(),
  category: z.string().trim().min(1).max(60).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  difficulty: z.enum(QUESTION_DIFFICULTIES).optional(),
  mastery: z.enum(QUESTION_MASTERIES).optional(),
  occurrence: occurrenceSchema.nullable().optional(),
})

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const question = await getQuestion(db, actor, id)
    return jsonNoStore({ question })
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
    const raw = await readBoundedJsonBody(request, JSON_BODY_MAX_BYTES)
    const parsed = updateQuestionSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Invalid question update parameters',
      )
    }

    const question = await updateQuestion(db, actor, id, parsed.data)
    return jsonNoStore({ question })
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
    const archived = await archiveQuestion(db, actor, id)
    return jsonNoStore({
      archived: true,
      id: archived.id,
      version: archived.version,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
