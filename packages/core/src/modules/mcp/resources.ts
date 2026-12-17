import { getCoreStorage, readCoreEnv } from '../../runtime/context'
import type { AppDb } from '../../db/types'
import { AppError } from '../../lib/errors'
import { requireScope } from '../auth/scopes'
import type { ActorContext } from '../auth/types'
import { getResume, getResumeSnapshot, listResumes } from '../resumes/service'
import type { StorageAdapter } from '../storage/types'
import { getOwnedReadyAsset } from '../storage/assets'

export interface McpResourceBlobResult {
  uri: string
  mimeType: string
  blob: string
}

const RESUME_PDF_URI_RE = /^daydock:\/\/resumes\/([0-9a-f-]{36})\/pdf$/i
const SNAPSHOT_PDF_URI_RE = /^daydock:\/\/snapshots\/([0-9a-f-]{36})\/pdf$/i

async function readPdfAssetAsBase64(
  storage: StorageAdapter,
  storageKey: string,
  expectedMaxBytes: number,
): Promise<string> {
  const head = await storage.headObject(storageKey)
  if (!head.exists || head.size === undefined) {
    throw new AppError(404, 'ASSET_OBJECT_MISSING', 'PDF file object is missing from storage')
  }
  if (head.size > expectedMaxBytes) {
    throw new AppError(
      413,
      'RESOURCE_TOO_LARGE',
      `PDF asset (${head.size} bytes) exceeds maximum MCP resource limit (${expectedMaxBytes} bytes); read extracted text via get_resume/get_resume_snapshot or download via Web UI`,
    )
  }
  const buf = await storage.getBuffer(storageKey)
  if (buf.byteLength > expectedMaxBytes) {
    throw new AppError(
      413,
      'RESOURCE_TOO_LARGE',
      `PDF asset (${buf.byteLength} bytes) exceeds maximum MCP resource limit (${expectedMaxBytes} bytes)`,
    )
  }
  return buf.toString('base64')
}

export async function listResumePdfResources(
  db: AppDb,
  actor: ActorContext,
): Promise<Array<{ uri: string; name: string; description: string; mimeType: string }>> {
  requireScope(actor, 'mcp:read')
  const page = await listResumes(db, actor, {
    sourceType: 'uploaded_pdf',
    includeArchived: false,
    limit: 50,
  })
  return page.items
    .filter((item) => Boolean(item.pdfAssetId))
    .map((item) => ({
      uri: `daydock://resumes/${item.id}/pdf`,
      name: `${item.title} (PDF)`,
      description: `Uploaded master PDF resume (${item.extractionStatus ?? 'unknown'})`,
      mimeType: 'application/pdf',
    }))
}

export async function readRegisteredMcpResource(
  db: AppDb,
  actor: ActorContext,
  uri: string,
  storage: StorageAdapter = getCoreStorage(),
): Promise<McpResourceBlobResult> {
  requireScope(actor, 'mcp:read')
  const env = readCoreEnv()
  const maxResourceBytes = env.MAX_MCP_RESOURCE_BYTES

  const resumeMatch = RESUME_PDF_URI_RE.exec(uri.trim())
  if (resumeMatch) {
    const resumeId = resumeMatch[1]!
    const resume = await getResume(db, actor, resumeId)
    if (!resume.pdfAssetId) {
      throw new AppError(
        404,
        'RESUME_PDF_NOT_FOUND',
        'This master resume does not have an uploaded PDF asset (it is a Markdown resume)',
      )
    }
    const asset = await getOwnedReadyAsset(db, actor, resume.pdfAssetId)
    if (asset.mimeType !== 'application/pdf') {
      throw new AppError(400, 'INVALID_RESOURCE_MIME', 'Associated asset is not a PDF document')
    }
    const blob = await readPdfAssetAsBase64(storage, asset.storageKey, maxResourceBytes)
    return {
      uri: `daydock://resumes/${resume.id}/pdf`,
      mimeType: 'application/pdf',
      blob,
    }
  }

  const snapshotMatch = SNAPSHOT_PDF_URI_RE.exec(uri.trim())
  if (snapshotMatch) {
    const snapshotId = snapshotMatch[1]!
    const snapshot = await getResumeSnapshot(db, actor, snapshotId)
    const currentArtifact = snapshot.currentArtifact
    if (!currentArtifact) {
      throw new AppError(
        404,
        'SNAPSHOT_PDF_NOT_FOUND',
        'This resume snapshot does not have an archived PDF artifact yet',
      )
    }
    const asset = await getOwnedReadyAsset(db, actor, currentArtifact.assetId)
    if (asset.mimeType !== 'application/pdf') {
      throw new AppError(400, 'INVALID_RESOURCE_MIME', 'Associated artifact is not a PDF document')
    }
    const blob = await readPdfAssetAsBase64(storage, asset.storageKey, maxResourceBytes)
    return {
      uri: `daydock://snapshots/${snapshot.id}/pdf`,
      mimeType: 'application/pdf',
      blob,
    }
  }

  throw new AppError(404, 'RESOURCE_NOT_FOUND', `Unknown DayDock MCP resource URI: ${uri}`)
}
