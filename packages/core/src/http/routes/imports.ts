import { z } from 'zod'
import { getCoreDb as getDb } from '../../runtime/context'
import { AppError, toErrorResponse } from '../../lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '../../lib/http'
import { enforceRateLimit } from '../../lib/rate-limit'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import {
  createImportSession,
  listImportSessions,
  type ImportSessionRecord,
} from '../../modules/portability'
import { getStorageAdapter } from '../../modules/storage/index'


const JSON_BODY_MAX_BYTES = 16_384

const createImportSessionSchema = z.strictObject({
  byteSize: z.number().int().positive(),
  mode: z.enum(['replace', 'merge']).optional(),
  filename: z.string().trim().min(1).max(200).optional(),
})

function serializeImportSession(session: ImportSessionRecord) {
  return {
    ...session,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  }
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

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)

    const sessions = await listImportSessions(
      db,
      actor,
      parseLimit(url.searchParams),
    )
    return jsonNoStore({ items: sessions.map(serializeImportSession) })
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
    enforceRateLimit({
      key: `imports:create:${actor.userId}`,
      limit: 20,
      windowMs: 60_000,
    })

    const raw = await readBoundedJsonBody(request, JSON_BODY_MAX_BYTES)
    const parsed = createImportSessionSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid import session parameters')
    }

    const storage = getStorageAdapter()
    const { session, upload } = await createImportSession(
      db,
      storage,
      actor,
      parsed.data,
    )
    return jsonNoStore({ session: serializeImportSession(session), upload }, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
