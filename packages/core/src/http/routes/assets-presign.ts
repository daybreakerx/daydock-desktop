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
import { getStorageAdapter } from '../../modules/storage/index'
import { presignAssetUpload } from '../../modules/storage/assets'


const presignSchema = z.strictObject({
  category: z.enum([
    'recording',
    'resume_pdf',
    'snapshot_pdf',
    'profile_photo',
    'comm_attachment',
    'assessment_attachment',
  ]),
  originalName: z.string().min(1).max(240),
  mimeType: z.string().min(1).max(160),
  byteSize: z.number().int().positive(),
})

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const raw = await readBoundedJsonBody(request, 16_384)
    const parsed = presignSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid asset presign request')
    }

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const storage = getStorageAdapter()
    const result = await presignAssetUpload(db, storage, actor, parsed.data)

    return jsonNoStore(result, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
