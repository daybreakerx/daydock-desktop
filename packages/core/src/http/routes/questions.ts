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
  createQuestion,
  QUESTION_DIFFICULTIES,
  QUESTION_MASTERIES,
  searchQuestions,
} from '../../modules/prep/service'


const JSON_BODY_MAX_BYTES = 524_288

const occurrenceSchema = z.strictObject({
  companyId: z.string().uuid().nullable().optional(),
  interviewId: z.string().uuid().nullable().optional(),
  assessmentId: z.string().uuid().nullable().optional(),
  occurredAt: z.string().datetime({ offset: true }).nullable().optional(),
})

const createQuestionSchema = z.strictObject({
  questionMd: z.string().trim().min(1).max(20_000),
  answerMd: z.string().max(100_000).optional(),
  followUpsMd: z.string().max(50_000).optional(),
  category: z.string().trim().min(1).max(60).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  difficulty: z.enum(QUESTION_DIFFICULTIES).optional(),
  mastery: z.enum(QUESTION_MASTERIES).optional(),
  occurrence: occurrenceSchema.nullable().optional(),
})

function readOptionalParam(
  searchParams: URLSearchParams,
  name: string,
): string | undefined {
  const value = searchParams.get(name)?.trim()
  return value ? value : undefined
}

function parseOptionalBoolean(
  searchParams: URLSearchParams,
  name: string,
): boolean | undefined {
  const value = searchParams.get(name)
  if (value === null || value === '') return undefined
  const normalized = value.toLowerCase()
  if (normalized === 'true' || normalized === '1') return true
  if (normalized === 'false' || normalized === '0') return false
  throw new AppError(400, 'VALIDATION_ERROR', `${name} must be true or false`)
}

function parseLimit(searchParams: URLSearchParams): number | undefined {
  const value = searchParams.get('limit')
  if (value === null || value === '') return undefined
  if (!/^\d+$/.test(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'limit must be an integer between 1 and 50',
    )
  }
  const limit = Number(value)
  if (limit < 1 || limit > 50) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'limit must be an integer between 1 and 50',
    )
  }
  return limit
}

function parseDifficultyParam(value: string | null) {
  if (value === null || value === '') return undefined
  const parsed = z.enum(QUESTION_DIFFICULTIES).safeParse(value)
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'difficulty must be easy, medium, or hard',
    )
  }
  return parsed.data
}

function parseMasteryParam(value: string | null) {
  if (value === null || value === '') return undefined
  const parsed = z.enum(QUESTION_MASTERIES).safeParse(value)
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'mastery must be unseen, learning, confident, or mastered',
    )
  }
  return parsed.data
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)

    const result = await searchQuestions(db, actor, {
      q: readOptionalParam(url.searchParams, 'q'),
      category: readOptionalParam(url.searchParams, 'category'),
      tag: readOptionalParam(url.searchParams, 'tag'),
      difficulty: parseDifficultyParam(url.searchParams.get('difficulty')),
      mastery: parseMasteryParam(url.searchParams.get('mastery')),
      companyId: readOptionalParam(url.searchParams, 'companyId'),
      includeArchived: parseOptionalBoolean(url.searchParams, 'includeArchived'),
      cursor: readOptionalParam(url.searchParams, 'cursor'),
      limit: parseLimit(url.searchParams),
    })
    return jsonNoStore(result)
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const raw = await readBoundedJsonBody(request, JSON_BODY_MAX_BYTES)
    const parsed = createQuestionSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid question parameters')
    }

    const question = await createQuestion(db, actor, parsed.data)
    return jsonNoStore({ question }, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
