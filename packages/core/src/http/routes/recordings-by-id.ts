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
import {
  archiveRecording,
  getRecording,
  transcriptSegmentSchema,
  updateRecording,
} from '../../modules/recordings/service'


const JSON_BODY_MAX_BYTES = 524_288

const updateRecordingSchema = z.strictObject({
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
  title: z.string().trim().min(1).max(240).optional(),
  interviewId: z.string().uuid().nullable().optional(),
  recordedAt: z.string().datetime({ offset: true }).nullable().optional(),
  durationSec: z.number().int().min(0).max(2_147_483_647).nullable().optional(),
  transcriptSegmentsJson: z.array(transcriptSegmentSchema).nullable().optional(),
  transcriptMd: z.string().optional(),
  clearSegments: z.boolean().optional(),
  aiSummaryMd: z.string().optional(),
  sourceMetaJson: z.record(z.string(), z.unknown()).optional(),
})

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const recording = await getRecording(db, actor, id)
    return jsonNoStore({ recording })
  } catch (error) {
    return toErrorResponse(error)
  }
}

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
    const parsed = updateRecordingSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid recording update parameters')
    }

    const recording = await updateRecording(db, actor, id, parsed.data)
    return jsonNoStore({ recording })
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
    const archived = await archiveRecording(db, actor, id)
    return jsonNoStore({ archived: true, id: archived.id })
  } catch (error) {
    return toErrorResponse(error)
  }
}
