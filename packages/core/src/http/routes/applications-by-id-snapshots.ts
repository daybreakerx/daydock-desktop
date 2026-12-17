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
  bindResumeSnapshotToApplication,
  listApplicationSnapshots,
  type ResumeSnapshotView,
} from '../../modules/resumes/service'
import { getStorageAdapter } from '../../modules/storage/index'


const JSON_BODY_MAX_BYTES = 524_288

const ARTIFACT_ORIGINS = [
  'actual_submitted_pdf',
  'master_uploaded_pdf',
  'derived_render_pdf',
] as const

const bindSnapshotSchema = z.strictObject({
  sourceResumeId: z.string().uuid(),
  label: z.string().max(160).optional(),
  intentSelected: z.string().max(80).nullable().optional(),
  correctionReason: z.string().max(500).nullable().optional(),
  submittedPdfAssetId: z.string().uuid().nullable().optional(),
  artifactOrigin: z.enum(ARTIFACT_ORIGINS).optional(),
})

function toSnapshotSummary(snapshot: ResumeSnapshotView) {
  return {
    id: snapshot.id,
    sourceResumeId: snapshot.sourceResumeId,
    supersedesSnapshotId: snapshot.supersedesSnapshotId,
    sourceType: snapshot.sourceType,
    label: snapshot.label,
    intentSelected: snapshot.intentSelected,
    hasHtmlSnapshot: Boolean(snapshot.htmlSnapshot),
    extractionStatus: snapshot.extractionStatus,
    textSource: snapshot.textSource,
    isActive: snapshot.isActive,
    correctionReason: snapshot.correctionReason,
    createdAt: snapshot.createdAt,
    artifacts: snapshot.artifacts,
    currentArtifact: snapshot.currentArtifact,
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const snapshots = await listApplicationSnapshots(db, actor, id)
    return jsonNoStore({ snapshots: snapshots.map(toSnapshotSummary) })
  } catch (error) {
    return toErrorResponse(error)
  }
}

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
    const parsed = bindSnapshotSchema.safeParse(raw)
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Invalid resume snapshot parameters')
    }

    const snapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      getStorageAdapter(),
      id,
      parsed.data,
    )
    return jsonNoStore({ snapshot }, 201)
  } catch (error) {
    return toErrorResponse(error)
  }
}
