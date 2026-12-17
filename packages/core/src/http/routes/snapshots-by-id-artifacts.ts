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
  attachSnapshotArtifact,
  setSnapshotArtifactVerification,
} from '../../modules/resumes/service'


const JSON_BODY_MAX_BYTES = 524_288

const ARTIFACT_ORIGINS = [
  'actual_submitted_pdf',
  'master_uploaded_pdf',
  'derived_render_pdf',
] as const

const attachArtifactSchema = z.strictObject({
  assetId: z.string().uuid(),
  artifactOrigin: z.enum(ARTIFACT_ORIGINS),
  userVerified: z.boolean().optional(),
  rendererMetaJson: z.record(z.string(), z.unknown()).optional(),
})

const verifyArtifactSchema = z.strictObject({
  artifactId: z.string().uuid(),
  verified: z.boolean(),
})

export async function POST(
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
    const parsed = attachArtifactSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid snapshot artifact parameters')
    }

    const snapshot = await attachSnapshotArtifact(db, actor, id, parsed.data)
    return jsonNoStore({ snapshot }, 201)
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
    const parsed = verifyArtifactSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid snapshot artifact verification parameters')
    }

    const artifact = await setSnapshotArtifactVerification(
      db,
      actor,
      id,
      parsed.data.artifactId,
      parsed.data.verified,
    )
    return jsonNoStore({ artifact })
  } catch (error) {
    return toErrorResponse(error)
  }
}
