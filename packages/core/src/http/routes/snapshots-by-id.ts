import { getCoreDb as getDb } from '../../runtime/context'
import { toErrorResponse } from '../../lib/errors'
import { jsonNoStore } from '../../lib/http'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import { getResumeSnapshot } from '../../modules/resumes/service'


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
