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
  createRecording,
  listRecordings,
  transcriptSegmentSchema,
} from '../../modules/recordings/service'


const JSON_BODY_MAX_BYTES = 524_288
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const createRecordingSchema = z.strictObject({
  assetId: z.string().uuid(),
  interviewId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(240).optional(),
  recordedAt: z.string().datetime({ offset: true }).nullable().optional(),
  durationSec: z.number().int().min(0).max(2_147_483_647).nullable().optional(),
  transcriptSegmentsJson: z.array(transcriptSegmentSchema).nullable().optional(),
  transcriptMd: z.string().optional(),
  aiSummaryMd: z.string().optional(),
  sourceMetaJson: z.record(z.string(), z.unknown()).optional(),
})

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

function parseListOptions(searchParams: URLSearchParams) {
  const interviewId = searchParams.get('interviewId') || undefined
  if (interviewId && !UUID_RE.test(interviewId)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'interviewId must be a valid UUID')
  }

  const limitValue = searchParams.get('limit')
  let limit: number | undefined
  if (limitValue !== null && limitValue !== '') {
    if (!/^\d+$/.test(limitValue)) {
      throw new AppError(400, 'VALIDATION_ERROR', 'limit must be an integer between 1 and 100')
    }
    limit = Number(limitValue)
    if (limit < 1 || limit > 100) {
      throw new AppError(400, 'VALIDATION_ERROR', 'limit must be an integer between 1 and 100')
    }
  }

  return {
    interviewId,
    unassignedOnly: parseOptionalBoolean(searchParams, 'unassigned'),
    includeArchived: parseOptionalBoolean(searchParams, 'includeArchived'),
    q: searchParams.get('q') || undefined,
    cursor: searchParams.get('cursor') || undefined,
    limit,
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)
    const result = await listRecordings(db, actor, parseListOptions(url.searchParams))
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
    const parsed = createRecordingSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid recording parameters')
    }

    const recording = await createRecording(db, actor, parsed.data)
    return jsonNoStore({ recording }, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
