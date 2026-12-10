import { getDb } from '@/db/client'
import { toErrorResponse } from '@/lib/errors'
import { assertSameOriginRequest, jsonNoStore } from '@/lib/http'
import { requireWebActor } from '@/modules/auth/service'
import { getStorageAdapter } from '@/modules/storage'
import { completeAssetUpload } from '@/modules/storage/assets'

export const dynamic = 'force-dynamic'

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
