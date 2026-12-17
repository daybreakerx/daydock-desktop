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
import { createResumeTheme, listResumeThemes } from '../../modules/resumes/service'
import { LAYOUT_VARIANTS } from '../../modules/resumes/themes'


const JSON_BODY_MAX_BYTES = 524_288

const createResumeThemeSchema = z.strictObject({
  name: z.string().min(1).max(80),
  layoutVariant: z.enum(LAYOUT_VARIANTS).optional(),
  tokensJson: z.unknown().optional(),
  scopedCss: z.string().max(16_000).nullable().optional(),
})

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const themes = await listResumeThemes(db, actor)
    return jsonNoStore({ themes })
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
    const raw = await readBoundedJsonBody(request, JSON_BODY_MAX_BYTES)
    const parsed = createResumeThemeSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid resume theme parameters')
    }

    const theme = await createResumeTheme(db, actor, parsed.data)
    return jsonNoStore({ theme }, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
