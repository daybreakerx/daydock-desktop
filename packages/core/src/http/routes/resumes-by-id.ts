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
  archiveResume,
  deleteResume,
  getResume,
  reExtractUploadedPdfResume,
  updateResume,
} from '../../modules/resumes/service'
import { getStorageAdapter } from '../../modules/storage/index'


const JSON_BODY_MAX_BYTES = 524_288

const updateResumeSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  title: z.string().trim().min(1).max(160).optional(),
  markdownContent: z.string().min(1).max(300_000).optional(),
  intents: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
  themeId: z.string().uuid().nullable().optional(),
  manualTextOverride: z.string().max(300_000).nullable().optional(),
  resetManualText: z.boolean().optional(),
  reExtractPdf: z.boolean().optional(),
})

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const resume = await getResume(db, actor, id)
    return jsonNoStore({ resume })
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
    const parsed = updateResumeSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid resume update parameters')
    }

    const { reExtractPdf, ...updateInput } = parsed.data
    const resume =
      reExtractPdf === true
        ? await reExtractUploadedPdfResume(
            db,
            actor,
            getStorageAdapter(),
            id,
            parsed.data.expectedVersion,
          )
        : await updateResume(db, actor, id, updateInput)
    return jsonNoStore({ resume })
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
    const url = new URL(request.url)
    const archive = url.searchParams.get('archive')
    const shouldArchive = archive === '1' || archive?.toLowerCase() === 'true'
    const result = shouldArchive
      ? await archiveResume(db, actor, id)
      : await deleteResume(db, actor, id)
    return jsonNoStore(result)
  } catch (error) {
    return toErrorResponse(error)
  }
}
