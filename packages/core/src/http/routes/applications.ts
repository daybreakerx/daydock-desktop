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
import { createApplication, listApplications } from '../../modules/applications/service'


const isoDateTime = z.string().datetime({ offset: true })

const createApplicationSchema = z.strictObject({
  companyId: z.string().uuid(),
  roleTitle: z.string().trim().min(1).max(160),
  status: z.enum(APPLICATION_STATUSES).optional(),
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

function parseLimitParam(value: string | null): number | undefined {
  if (value === null || value === '') return undefined
  return Number(value)
}

function parseStatusParam(value: string | null) {
  if (value === null || value === '') return undefined
  const parsed = z.enum(APPLICATION_STATUSES).safeParse(value)
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_STATUS', `Unsupported application status: ${value}`)
  }
  return parsed.data
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)

    const page = await listApplications(db, actor, {
      companyId: url.searchParams.get('companyId')?.trim() || undefined,
      status: parseStatusParam(url.searchParams.get('status')),
      q: url.searchParams.get('q') ?? undefined,
      includeArchived: parseBooleanParam(url.searchParams.get('includeArchived')),
      cursor: url.searchParams.get('cursor') ?? undefined,
      limit: parseLimitParam(url.searchParams.get('limit')),
    })
    return jsonNoStore(page)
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
    const raw = await readBoundedJsonBody(request, 524_288)
    const parsed = createApplicationSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid application payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const application = await createApplication(db, actor, parsed.data)
    return jsonNoStore(application, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
