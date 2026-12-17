import { z } from 'zod'
import { getCoreDb as getDb } from '../../runtime/context'
import { AppError, toErrorResponse } from '../../lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '../../lib/http'
import { enforceRateLimit, extractClientIp } from '../../lib/rate-limit'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import {
  commitImportSession,
  type ImportSessionRecord,
} from '../../modules/portability'
import { getStorageAdapter } from '../../modules/storage/index'


const JSON_BODY_MAX_BYTES = 524_288

const importSessionIdSchema = z.string().uuid()

const commitSchema = z.strictObject({
  mode: z.enum(['replace', 'merge']),
  confirmReplace: z.boolean().optional(),
  conflictPlan: z
    .strictObject({
      defaultResolution: z.enum(['keep_local', 'use_backup']).optional(),
      overrides: z
        .record(
          z.string().min(1).max(120),
          z.enum(['keep_local', 'use_backup']),
        )
        .optional(),
    })
    .optional(),
})

function serializeImportSession(session: ImportSessionRecord) {
  return {
    ...session,
    createdAt: session.createdAt.toISOString(),
    updatedAt: session.updatedAt.toISOString(),
  }
}

function parseImportSessionId(id: string): string {
  const parsed = importSessionIdSchema.safeParse(id)
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ID', 'Invalid import session id')
  }
  return parsed.data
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
    enforceRateLimit({
      key: `imports:commit:${actor.userId}`,
      limit: 10,
      windowMs: 60_000,
    })

    const { id } = await context.params
    const sessionId = parseImportSessionId(id)

    const raw = await readBoundedJsonBody(request, JSON_BODY_MAX_BYTES)
    const parsed = commitSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid import commit parameters')
    }

    const ip = extractClientIp(request)
    const storage = getStorageAdapter()
    const result = await commitImportSession(db, storage, actor, sessionId, {
      ...parsed.data,
      ip,
    })
    return jsonNoStore({
      session: serializeImportSession(result.session),
      importedCounts: result.importedCounts,
      sourceUserId: result.sourceUserId,
      targetUserId: result.targetUserId,
      reusedAssets: result.reusedAssets,
      stagedAssets: result.stagedAssets,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
