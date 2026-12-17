import { getCoreDb as getDb } from '../../runtime/context'
import { toErrorResponse } from '../../lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '../../lib/http'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import {
  createAiContextNote,
  listAiContextNotes,
} from '../../modules/profile/service'


function parseBooleanParam(value: string | null): boolean {
  const normalized = value?.trim().toLowerCase()
  return normalized === 'true' || normalized === '1'
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)
    const category = url.searchParams.get('category')?.trim() || undefined
    const q = url.searchParams.get('q')?.trim() || undefined
    const includeArchived = parseBooleanParam(url.searchParams.get('includeArchived'))
    const visibleToAgentOnly = parseBooleanParam(
      url.searchParams.get('visibleToAgentOnly'),
    )

    const items = await listAiContextNotes(db, actor, {
      category,
      q,
      includeArchived,
      visibleToAgentOnly,
    })
    return jsonNoStore({ items })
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
    const raw = await readBoundedJsonBody(request, 262_144)
    const note = await createAiContextNote(db, actor, raw)
    return jsonNoStore({ note }, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
