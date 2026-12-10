import { getDb } from '@/db/client'
import { toErrorResponse } from '@/lib/errors'
import { jsonNoStore } from '@/lib/http'
import { requireWebActor } from '@/modules/auth/service'
import { getResumeSnapshot } from '@/modules/resumes/service'

export const dynamic = 'force-dynamic'

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const snapshot = await getResumeSnapshot(db, actor, id)
    return jsonNoStore({ snapshot })
  } catch (error) {
    return toErrorResponse(error)
  }
}
