import { getCoreDb as getDb } from '../../runtime/context'
import { toErrorResponse } from '../../lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '../../lib/http'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import { getOrInitProfile, updateProfile } from '../../modules/profile/service'


export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const profile = await getOrInitProfile(db, actor)
    return jsonNoStore({ profile })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function PATCH(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const raw = await readBoundedJsonBody(request, 262_144)
    const profile = await updateProfile(db, actor, raw)
    return jsonNoStore({ profile })
  } catch (error) {
    return toErrorResponse(error)
  }
}
