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
  archiveCompany,
  getCompanyDetail,
  updateCompany,
} from '../../modules/applications/service'


const updateCompanySchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  name: z.string().trim().min(1).max(160).optional(),
  industry: z.string().max(120).nullable().optional(),
  size: z.string().max(80).nullable().optional(),
  city: z.string().max(80).nullable().optional(),
  website: z.string().max(500).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  notesMd: z.string().max(100_000).optional(),
})

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const detail = await getCompanyDetail(db, actor, id)
    return jsonNoStore(detail)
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
    const parsed = updateCompanySchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid company update payload', {
        details: { issues: parsed.error.issues },
      })
    }

    const { id } = await context.params
    const company = await updateCompany(db, actor, id, parsed.data)
    return jsonNoStore(company)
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
    const company = await archiveCompany(db, actor, id)
    return jsonNoStore(company)
  } catch (error) {
    return toErrorResponse(error)
  }
}
