import { getCoreDb as getDb } from '../../runtime/context'
import { toErrorResponse } from '../../lib/errors'
import { assertSameOriginRequest, jsonNoStore } from '../../lib/http'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import { getStorageAdapter } from '../../modules/storage/index'
import { completeAssetUpload } from '../../modules/storage/assets'


export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const storage = getStorageAdapter()
    const { id } = await context.params

    const asset = await completeAssetUpload(db, storage, actor, id)
    return jsonNoStore({
      id: asset.id,
      category: asset.category,
      originalName: asset.originalName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      sha256: asset.sha256,
      uploadStatus: asset.uploadStatus,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
