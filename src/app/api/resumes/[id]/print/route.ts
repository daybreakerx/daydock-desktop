import { getDb } from '@/db/client'
import { toErrorResponse } from '@/lib/errors'
import { requireWebActor } from '@/modules/auth/service'
import { renderResumeForOutput } from '@/modules/resumes/service'
import { getStorageAdapter } from '@/modules/storage'

export const dynamic = 'force-dynamic'

const PRINT_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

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

    return new Response(output.html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': PRINT_HTML_CSP,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
