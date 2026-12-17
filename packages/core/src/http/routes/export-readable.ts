import { getCoreDb as getDb } from '../../runtime/context'
import { toErrorResponse } from '../../lib/errors'
import { jsonNoStore } from '../../lib/http'
import { enforceRateLimit, extractClientIp } from '../../lib/rate-limit'
import { recordAuditLog } from '../../modules/audit/service'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import {
  buildReadableArchivePlan,
  createReadableArchiveStream,
} from '../../modules/portability'
import { getStorageAdapter } from '../../modules/storage/index'


function parseBooleanFlag(value: string | null): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    enforceRateLimit({
      key: `export:readable:${actor.userId}`,
      limit: 15,
      windowMs: 60_000,
    })

    const url = new URL(request.url)
    const mode = url.searchParams.get('mode')
    const includeRecordings = parseBooleanFlag(url.searchParams.get('includeRecordings'))
    const includeSensitiveNotes = parseBooleanFlag(
      url.searchParams.get('includeSensitiveNotes'),
    )
    const storage = getStorageAdapter()
    const ip = extractClientIp(request)

    if (mode === 'plan') {
      const plan = await buildReadableArchivePlan(db, storage, actor, {
        includeRecordings,
        includeSensitiveAiNotes: includeSensitiveNotes,
      })
      await recordAuditLog(db, {
        userId: actor.userId,
        event: 'portability.readable_export_plan_requested',
        actorType: actor.authType,
        ip,
        metaJson: {
          includeRecordings,
          includeSensitiveAiNotes: includeSensitiveNotes,
          summary: plan.summary,
        },
      })
      return jsonNoStore(plan)
    }

    const { stream, filename, summary } = await createReadableArchiveStream(
      db,
      storage,
      actor,
      {
        includeRecordings,
        includeSensitiveAiNotes: includeSensitiveNotes,
      },
    )
    await recordAuditLog(db, {
      userId: actor.userId,
      event: 'portability.readable_exported',
      actorType: actor.authType,
      ip,
      metaJson: {
        includeRecordings,
        includeSensitiveAiNotes: includeSensitiveNotes,
        summary,
      },
    })

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
