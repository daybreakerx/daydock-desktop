import { z } from 'zod'
import { getCoreDb as getDb } from '../../runtime/context'
import { APPLICATION_STATUSES } from '../../db/schema'
import { AppError, toErrorResponse } from '../../lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '../../lib/http'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import {
  archiveApplication,
  getApplicationBundle,
  updateApplication,
} from '../../modules/applications/service'


const isoDateTime = z.string().datetime({ offset: true })

const updateApplicationSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  companyId: z.string().uuid().optional(),
  roleTitle: z.string().trim().min(1).max(160).optional(),
  status: z.enum(APPLICATION_STATUSES).optional(),
  statusNote: z.string().max(2000).nullable().optional(),
  channel: z.string().max(80).nullable().optional(),
  salaryRange: z.string().max(80).nullable().optional(),
  appliedAt: isoDateTime.nullable().optional(),
  jdRawMd: z.string().max(120_000).optional(),
  jdStructuredJson: z.record(z.string(), z.unknown()).optional(),
  notesMd: z.string().max(100_000).optional(),
})

function parseBooleanParam(value: string | null): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)
    const { id } = await context.params
    const compactForMcp =
      parseBooleanParam(url.searchParams.get('compactForMcp')) ||
      parseBooleanParam(url.searchParams.get('compact'))

    const bundle = await getApplicationBundle(db, actor, id, { compactForMcp })
    return jsonNoStore(bundle)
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
    const raw = await readBoundedJsonBody(request, 524_288)
    const parsed = updateApplicationSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid application update payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const { id } = await context.params
    const application = await updateApplication(db, actor, id, parsed.data)
    return jsonNoStore(application)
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
    const application = await archiveApplication(db, actor, id)
    return jsonNoStore(application)
  } catch (error) {
    return toErrorResponse(error)
  }
}
