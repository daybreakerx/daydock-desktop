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
  createMarkdownResume,
  createUploadedPdfResume,
  listResumes,
} from '../../modules/resumes/service'
import { getStorageAdapter } from '../../modules/storage/index'


const JSON_BODY_MAX_BYTES = 524_288

const intentsSchema = z.array(z.string().trim().min(1).max(64)).max(20)

const createResumeSchema = z.discriminatedUnion('sourceType', [
  z.strictObject({
    sourceType: z.literal('markdown'),
    title: z.string().trim().min(1).max(160),
    markdownContent: z.string().min(1).max(300_000),
    intents: intentsSchema.optional(),
    themeId: z.string().uuid().nullable().optional(),
  }),
  z.strictObject({
    sourceType: z.literal('uploaded_pdf'),
    title: z.string().trim().min(1).max(160),
    pdfAssetId: z.string().uuid(),
    intents: intentsSchema.optional(),
    manualTextOverride: z.string().max(300_000).nullable().optional(),
  }),
])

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

function parseSourceType(searchParams: URLSearchParams) {
  const value = searchParams.get('sourceType')
  if (value === null || value === '') return undefined
  if (value === 'markdown' || value === 'uploaded_pdf') return value
  throw new AppError(
    400,
    'VALIDATION_ERROR',
    'sourceType must be markdown or uploaded_pdf',
  )
}

function parseLimit(searchParams: URLSearchParams) {
  const value = searchParams.get('limit')
  if (value === null || value === '') return undefined
  if (!/^\d+$/.test(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'limit must be an integer between 1 and 50')
  }
  const limit = Number(value)
  if (limit < 1 || limit > 50) {
    throw new AppError(400, 'VALIDATION_ERROR', 'limit must be an integer between 1 and 50')
  }
  return limit
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)

    const result = await listResumes(db, actor, {
      sourceType: parseSourceType(url.searchParams),
      includeArchived: parseOptionalBoolean(url.searchParams, 'includeArchived'),
      q: url.searchParams.get('q') || undefined,
      cursor: url.searchParams.get('cursor') || undefined,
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
    const parsed = createResumeSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid resume parameters')
    }

    if (parsed.data.sourceType === 'markdown') {
      const resume = await createMarkdownResume(db, actor, parsed.data)
      return jsonNoStore({ resume }, 201)
    }

    const resume = await createUploadedPdfResume(
      db,
      actor,
      getStorageAdapter(),
      parsed.data,
    )
    return jsonNoStore({ resume }, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
