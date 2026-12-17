import { z } from 'zod'
import { getCoreDb as getDb } from '../../runtime/context'
import { AppError, toErrorResponse } from '../../lib/errors'
import { assertSameOriginRequest, jsonNoStore } from '../../lib/http'
import { extractClientIp } from '../../lib/rate-limit'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import {
  cancelImportSession,
  getImportSession,
  type ImportSessionRecord,
} from '../../modules/portability'
import { getStorageAdapter } from '../../modules/storage/index'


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

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params

    const session = await getImportSession(db, actor, parseImportSessionId(id))
    return jsonNoStore({ session: serializeImportSession(session) })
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
    const sessionId = parseImportSessionId(id)
    const ip = extractClientIp(request)

    const storage = getStorageAdapter()
    const session = await cancelImportSession(db, storage, actor, sessionId, ip)
    return jsonNoStore({ session: serializeImportSession(session) })
  } catch (error) {
    return toErrorResponse(error)
  }
}
