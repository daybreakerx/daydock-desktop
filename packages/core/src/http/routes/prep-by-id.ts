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
  archivePrepMaterial,
  getPrepMaterial,
  PREP_WRITE_MODES,
  updatePrepMaterial,
} from '../../modules/prep/service'


const JSON_BODY_MAX_BYTES = 524_288

const updatePrepMaterialSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  title: z.string().trim().min(1).max(200).optional(),
  kind: z.string().trim().min(1).max(60).optional(),
  contentMd: z.string().max(300_000).optional(),
  writeMode: z.enum(PREP_WRITE_MODES).optional(),
  sectionHeading: z.string().trim().min(1).max(160).optional(),
  generatedByAgent: z.boolean().optional(),
  sourceMetaJson: z.record(z.string(), z.unknown()).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
})

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const material = await getPrepMaterial(db, actor, id)
    return jsonNoStore({ material })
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
    const { id } = await context.params
    const raw = await readBoundedJsonBody(request, JSON_BODY_MAX_BYTES)
    const parsed = updatePrepMaterialSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'Invalid prep material update parameters',
      )
    }

    const material = await updatePrepMaterial(db, actor, id, parsed.data)
    return jsonNoStore({ material })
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
    const archived = await archivePrepMaterial(db, actor, id)
    return jsonNoStore({
      archived: true,
      id: archived.id,
      version: archived.version,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
