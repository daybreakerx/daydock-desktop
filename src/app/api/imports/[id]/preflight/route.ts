import { z } from 'zod'
import { getDb } from '@/db/client'
import { AppError, toErrorResponse } from '@/lib/errors'
import { assertSameOriginRequest, jsonNoStore } from '@/lib/http'
import { enforceRateLimit } from '@/lib/rate-limit'
import { requireWebActor } from '@/modules/auth/service'
import {
  preflightImportSession,
  type ImportSessionRecord,
} from '@/modules/portability'
import { getStorageAdapter } from '@/modules/storage'

export const dynamic = 'force-dynamic'

const importSessionIdSchema = z.string().uuid()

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

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    enforceRateLimit({
      key: `imports:preflight:${actor.userId}`,
      limit: 20,
      windowMs: 60_000,
    })

    const { id } = await context.params
    const sessionId = parseImportSessionId(id)

    const storage = getStorageAdapter()
    const result = await preflightImportSession(db, storage, actor, sessionId)
    return jsonNoStore({
      session: serializeImportSession(result.session),
      manifest: result.manifest,
      archiveStats: result.archiveStats,
      conflicts: result.conflicts,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
