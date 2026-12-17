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
import { createCompany, listCompanies } from '../../modules/applications/service'


const createCompanySchema = z.strictObject({
  name: z.string().trim().min(1).max(160),
  industry: z.string().max(120).nullable().optional(),
  size: z.string().max(80).nullable().optional(),
  city: z.string().max(80).nullable().optional(),
  website: z.string().max(500).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  notesMd: z.string().max(100_000).optional(),
})

function parseBooleanParam(value: string | null): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

function parseLimitParam(value: string | null): number | undefined {
  if (value === null || value === '') return undefined
  return Number(value)
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)

    const page = await listCompanies(db, actor, {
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
    const parsed = createCompanySchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid company payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const company = await createCompany(db, actor, parsed.data)
    return jsonNoStore(company, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
