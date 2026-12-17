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
  createPrepMaterial,
  listPrepMaterials,
  PREP_SCOPES,
} from '../../modules/prep/service'


const JSON_BODY_MAX_BYTES = 524_288

const createPrepMaterialSchema = z.strictObject({
  scope: z.enum(PREP_SCOPES),
  applicationId: z.string().uuid().nullable().optional(),
  companyId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(200),
  kind: z.string().trim().min(1).max(60).optional(),
  contentMd: z.string().max(300_000).optional(),
  generatedByAgent: z.boolean().optional(),
  sourceMetaJson: z.record(z.string(), z.unknown()).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
})

function readOptionalParam(
  searchParams: URLSearchParams,
  name: string,
): string | undefined {
  const value = searchParams.get(name)?.trim()
  return value ? value : undefined
}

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

function parseScopeParam(value: string | null) {
  if (value === null || value === '') return undefined
  const parsed = z.enum(PREP_SCOPES).safeParse(value)
  if (!parsed.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'scope must be application, company, or general',
    )
  }
  return parsed.data
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)

    const result = await listPrepMaterials(db, actor, {
      scope: parseScopeParam(url.searchParams.get('scope')),
      applicationId: readOptionalParam(url.searchParams, 'applicationId'),
      companyId: readOptionalParam(url.searchParams, 'companyId'),
      kind: readOptionalParam(url.searchParams, 'kind'),
      tag: readOptionalParam(url.searchParams, 'tag'),
      q: readOptionalParam(url.searchParams, 'q'),
      includeArchived: parseOptionalBoolean(url.searchParams, 'includeArchived'),
      cursor: readOptionalParam(url.searchParams, 'cursor'),
      limit: parseLimit(url.searchParams),
    })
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
    const parsed = createPrepMaterialSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid prep material parameters')
    }

    const material = await createPrepMaterial(db, actor, parsed.data)
    return jsonNoStore({ material }, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
