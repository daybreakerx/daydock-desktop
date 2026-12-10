import { readAppEnv } from '@/config/env'
import type { AppDb } from '@/db/client'
import { AppError } from '@/lib/errors'
import { requireScope } from '@/modules/auth/service'
import type { ActorContext } from '@/modules/auth/types'
import { getResume, getResumeSnapshot, listResumes } from '@/modules/resumes/service'
import { getStorageAdapter, type StorageAdapter } from '@/modules/storage'
import { getOwnedReadyAsset } from '@/modules/storage/assets'

export interface McpResourceBlobResult {
  uri: string
  mimeType: string
  blob: string
}

const RESUME_PDF_URI_RE = /^interviewhub:\/\/resumes\/([0-9a-f-]{36})\/pdf$/i
const SNAPSHOT_PDF_URI_RE = /^interviewhub:\/\/snapshots\/([0-9a-f-]{36})\/pdf$/i

// Cap synchronous HTTP/cloud MCP resource blobs to ~3 MB binary (~4 MB base64 JSON)
// to stay safely under Vercel Serverless 4.5 MB synchronous response body limits.
const MAX_CLOUD_MCP_RESOURCE_BYTES = 3_000_000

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
      uri: `interviewhub://resumes/${item.id}/pdf`,
      name: `${item.title} (PDF)`,
      description: `Uploaded master PDF resume (${item.extractionStatus ?? 'unknown'})`,
      mimeType: 'application/pdf',
    }))
}

export async function readRegisteredMcpResource(
  db: AppDb,
  actor: ActorContext,
  uri: string,
  storage: StorageAdapter = getStorageAdapter(),
): Promise<McpResourceBlobResult> {
  requireScope(actor, 'mcp:read')
  const env = readAppEnv()
  const maxResourceBytes =
    env.RUNTIME_MODE === 'cloud'
      ? Math.min(env.MAX_PDF_BYTES, MAX_CLOUD_MCP_RESOURCE_BYTES)
      : env.MAX_PDF_BYTES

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
      uri: `interviewhub://resumes/${resume.id}/pdf`,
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
      uri: `interviewhub://snapshots/${snapshot.id}/pdf`,
      mimeType: 'application/pdf',
      blob,
    }
  }

  throw new AppError(404, 'RESOURCE_NOT_FOUND', `Unknown InterviewHub MCP resource URI: ${uri}`)
}
