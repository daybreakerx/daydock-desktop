import { getCoreDb as getDb } from '../../runtime/context'
import { toErrorResponse } from '../../lib/errors'
import { sanitizeExportSegment } from '../../lib/http'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import { renderResumeForOutput } from '../../modules/resumes/service'
import { getStorageAdapter } from '../../modules/storage/index'


const EXPORT_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function buildAttachmentDisposition(filename: string): string {
  const asciiSafe = filename
    .replace(/["\\\r\n\u0000-\u001f\u007f]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_')
    .slice(0, 120)
  const utf8Encoded = encodeURIComponent(
    filename.replace(/[\r\n\u0000-\u001f\u007f]/g, '_').slice(0, 120),
  )
  return `attachment; filename="${asciiSafe}"; filename*=UTF-8''${utf8Encoded}`
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const url = new URL(request.url)
    const rawIntent = url.searchParams.get('intent')
    const intent = rawIntent ? rawIntent.trim().slice(0, 80) : null

    const output = await renderResumeForOutput(
      db,
      actor,
      getStorageAdapter(),
      id,
      { selectedIntent: intent, embedProfilePhoto: true },
    )

    const filename = `${sanitizeExportSegment(output.title, 'resume')}.html`

    return new Response(output.html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Disposition': buildAttachmentDisposition(filename),
        'Content-Security-Policy': EXPORT_HTML_CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
