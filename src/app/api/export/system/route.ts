import { getDb } from '@/db/client'
import { toErrorResponse } from '@/lib/errors'
import { jsonNoStore } from '@/lib/http'
import { enforceRateLimit, extractClientIp } from '@/lib/rate-limit'
import { recordAuditLog } from '@/modules/audit/service'
import { requireWebActor } from '@/modules/auth/service'
import {
  buildClientStreamExportPlan,
  createSystemSnapshotStream,
} from '@/modules/portability'
import { getStorageAdapter } from '@/modules/storage'

export const dynamic = 'force-dynamic'

function parseBooleanFlag(value: string | null): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    enforceRateLimit({
      key: `export:system:${actor.userId}`,
      limit: 15,
      windowMs: 60_000,
    })

    const url = new URL(request.url)
    const mode = url.searchParams.get('mode')
    const metadataOnly = parseBooleanFlag(url.searchParams.get('metadataOnly'))
    const storage = getStorageAdapter()
    const ip = extractClientIp(request)

    if (mode === 'plan') {
      const plan = await buildClientStreamExportPlan(db, storage, actor, { metadataOnly })
      await recordAuditLog(db, {
        userId: actor.userId,
        event: 'portability.system_export_plan_requested',
        actorType: actor.authType,
        ip,
        metaJson: {
          metadataOnly,
          estimatedTotalBytes: plan.estimatedTotalBytes,
          assetCount: plan.manifest.assets.length,
        },
      })
      return jsonNoStore(plan)
    }

    const { stream, manifest, filename } = await createSystemSnapshotStream(
      db,
      storage,
      actor,
      { metadataOnly },
    )
    await recordAuditLog(db, {
      userId: actor.userId,
      event: 'portability.system_exported',
      actorType: actor.authType,
      ip,
      metaJson: {
        metadataOnly,
        counts: manifest.counts,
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
