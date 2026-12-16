import { z } from 'zod'
import { getDb } from '@/db/client'
import { AppError, toErrorResponse } from '@/lib/errors'
import {
  assertSameOriginRequest,
  jsonNoStore,
  readBoundedJsonBody,
  requireJsonContentType,
} from '@/lib/http'
import { requireWebActor } from '@/modules/auth/service'
import { deleteResumeTheme, updateResumeTheme } from '@/modules/resumes/service'

export const dynamic = 'force-dynamic'

const JSON_BODY_MAX_BYTES = 524_288

const updateResumeThemeSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  name: z.string().min(1).max(80).optional(),
  tokensJson: z.unknown().optional(),
  scopedCss: z.string().max(16_000).nullable().optional(),
})

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    requireJsonContentType(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const raw = await readBoundedJsonBody(request, JSON_BODY_MAX_BYTES)
    const parsed = updateResumeThemeSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid resume theme update parameters')
    }

    const theme = await updateResumeTheme(db, actor, id, parsed.data)
    return jsonNoStore({ theme })
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    assertSameOriginRequest(request)

    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const result = await deleteResumeTheme(db, actor, id)
    return jsonNoStore(result)
  } catch (error) {
    return toErrorResponse(error)
  }
}
