import { getCoreDb as getDb } from '../../runtime/context'
import { AppError, toErrorResponse } from '../../lib/errors'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import { getResumeSnapshot } from '../../modules/resumes/service'


const SNAPSHOT_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const snapshot = await getResumeSnapshot(db, actor, id)

    if (!snapshot.htmlSnapshot) {
      throw new AppError(
        404,
        'SNAPSHOT_HTML_NOT_FOUND',
        'This snapshot does not contain a rendered HTML view',
      )
    }

    return new Response(snapshot.htmlSnapshot, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': SNAPSHOT_HTML_CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
