import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { fileTypeFromBuffer } from 'file-type'
import { readCoreEnv } from '../../runtime/context'
import type { AppDb } from '../../db/types'
import { fileAssets } from '../../db/schema'
import { sha256Hex } from '../../lib/crypto'
import { AppError } from '../../lib/errors'
import { logAuditEvent } from '../../lib/logger'
import type { ActorContext } from '../auth/types'
import {
  buildPermanentAssetKey,
  buildStagingAssetKey,
  type AssetCategory,
  type PresignPutResult,
  type StorageAdapter,
} from './index'

export const ALLOWED_ASSET_CATEGORIES: readonly AssetCategory[] = [
  'recording',
  'resume_pdf',
  'snapshot_pdf',
  'profile_photo',
  'comm_attachment',
  'assessment_attachment',
] as const

const BLOCKED_MIME_TYPES = new Set([
  'image/svg+xml',
  'text/html',
  'application/xhtml+xml',
  'application/javascript',
  'text/javascript',
])

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/ogg',
  'audio/webm',
  'audio/flac',
  'audio/x-flac',
  'audio/amr',
  'video/mp4',
  'video/webm',
])

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const ALLOWED_PDF_MIMES = new Set(['application/pdf'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function maxBytesForCategory(category: AssetCategory): number {
  const env = readCoreEnv()
  switch (category) {
    case 'recording':
      return env.MAX_RECORDING_BYTES
    case 'resume_pdf':
    case 'snapshot_pdf':
      return env.MAX_PDF_BYTES
    case 'profile_photo':
      return env.MAX_IMAGE_BYTES
    case 'comm_attachment':
    case 'assessment_attachment':
      return Math.max(env.MAX_PDF_BYTES, env.MAX_IMAGE_BYTES)
  }
}

export function validateDeclaredMime(category: AssetCategory, mimeType: string): void {
  const normalized = mimeType.trim().toLowerCase()
  if (BLOCKED_MIME_TYPES.has(normalized)) {
    throw new AppError(400, 'DISALLOWED_MIME_TYPE', `MIME type is forbidden for security reasons: ${normalized}`)
  }

  if (category === 'recording') {
    if (!ALLOWED_AUDIO_MIMES.has(normalized)) {
      throw new AppError(400, 'INVALID_MIME_TYPE', `Unsupported audio MIME type: ${normalized}`)
    }
    return
  }

  if (category === 'resume_pdf' || category === 'snapshot_pdf') {
    if (!ALLOWED_PDF_MIMES.has(normalized)) {
      throw new AppError(400, 'INVALID_MIME_TYPE', 'Only application/pdf is allowed for resume PDFs')
    }
    return
  }

  if (category === 'profile_photo') {
    if (!ALLOWED_IMAGE_MIMES.has(normalized)) {
      throw new AppError(400, 'INVALID_MIME_TYPE', 'Profile photo must be PNG, JPEG, or WebP (SVG disallowed)')
    }
    return
  }

  // Attachments allow PDF, PNG/JPEG/WebP, or plain text/markdown
  if (
    !ALLOWED_PDF_MIMES.has(normalized) &&
    !ALLOWED_IMAGE_MIMES.has(normalized) &&
    normalized !== 'text/plain' &&
    normalized !== 'text/markdown'
  ) {
    throw new AppError(400, 'INVALID_MIME_TYPE', `Unsupported attachment MIME type: ${normalized}`)
  }
}

export function resolveExtension(originalName: string, mimeType: string): string {
  const fromName = path.extname(originalName).replace(/^\./, '').toLowerCase()
  if (/^[a-z0-9]{1,10}$/.test(fromName) && fromName !== 'svg' && fromName !== 'html' && fromName !== 'htm') {
    return fromName
  }
  const map: Record<string, string> = {
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/m4a': 'm4a',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/ogg': 'ogg',
    'audio/webm': 'webm',
    'audio/flac': 'flac',
    'audio/aac': 'aac',
    'application/pdf': 'pdf',
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'text/plain': 'txt',
    'text/markdown': 'md',
  }
  return map[mimeType.toLowerCase()] ?? 'bin'
}

function looksLikeSvgOrHtml(head: Uint8Array): boolean {
  const snippet = Buffer.from(head.subarray(0, 512)).toString('utf8').trimStart().toLowerCase()
  return (
    snippet.startsWith('<svg') ||
    snippet.startsWith('<!doctype html') ||
    snippet.startsWith('<html') ||
    snippet.includes('<script') ||
    snippet.includes('<svg')
  )
}

export async function verifyMagicBytes(
  category: AssetCategory,
  declaredMime: string,
  headBytes: Uint8Array,
): Promise<string> {
  if (headBytes.byteLength === 0) {
    throw new AppError(400, 'EMPTY_FILE', 'Uploaded file is empty')
  }

  if (looksLikeSvgOrHtml(headBytes)) {
    throw new AppError(400, 'MAGIC_BYTES_REJECTED', 'SVG/HTML content is strictly prohibited')
  }

  const detected = await fileTypeFromBuffer(headBytes)
  const normalizedDeclared = declaredMime.trim().toLowerCase()

  if (category === 'resume_pdf' || category === 'snapshot_pdf') {
    const isPdfHeader = Buffer.from(headBytes.subarray(0, 5)).toString('ascii') === '%PDF-'
    if (detected?.mime !== 'application/pdf' && !isPdfHeader) {
      throw new AppError(400, 'MAGIC_BYTES_MISMATCH', 'File content is not a valid PDF document')
    }
    return 'application/pdf'
  }

  if (category === 'profile_photo') {
    if (!detected || !ALLOWED_IMAGE_MIMES.has(detected.mime)) {
      throw new AppError(400, 'MAGIC_BYTES_MISMATCH', 'Profile photo must be a valid PNG, JPEG, or WebP image')
    }
    return detected.mime
  }

  if (category === 'recording') {
    if (!detected) {
      // Allow raw MP3 frames starting with sync word (0xFF 0xE0..0xFF) or ID3 header
      const isId3 = Buffer.from(headBytes.subarray(0, 3)).toString('ascii') === 'ID3'
      const isMp3Frame =
        headBytes.byteLength >= 2 && headBytes[0] === 0xff && ((headBytes[1] ?? 0) & 0xe0) === 0xe0
      if (isId3 || isMp3Frame) {
        return 'audio/mpeg'
      }
      throw new AppError(400, 'MAGIC_BYTES_MISMATCH', 'File header does not match any supported audio format')
    }

    const isAudioContainer =
      detected.mime.startsWith('audio/') ||
      detected.mime === 'video/mp4' ||
      detected.mime === 'video/webm' ||
      detected.mime === 'application/ogg'
    if (!isAudioContainer) {
      throw new AppError(
        400,
        'MAGIC_BYTES_MISMATCH',
        `Detected non-audio file type (${detected.mime}) for recording upload`,
      )
    }
    return detected.mime === 'application/ogg' ? 'audio/ogg' : detected.mime
  }

  // Attachments
  if (normalizedDeclared === 'text/plain' || normalizedDeclared === 'text/markdown') {
    if (detected && !detected.mime.startsWith('text/')) {
      throw new AppError(400, 'MAGIC_BYTES_MISMATCH', `Binary file (${detected.mime}) disguised as text`)
    }
    return normalizedDeclared
  }

  const isPdfHeader = Buffer.from(headBytes.subarray(0, 5)).toString('ascii') === '%PDF-'
  if (normalizedDeclared === 'application/pdf' && isPdfHeader) {
    return 'application/pdf'
  }

  if (detected && (ALLOWED_PDF_MIMES.has(detected.mime) || ALLOWED_IMAGE_MIMES.has(detected.mime))) {
    return detected.mime
  }

  throw new AppError(400, 'MAGIC_BYTES_MISMATCH', 'Attachment content does not match an allowed file format')
}

export async function presignAssetUpload(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  input: {
    category: AssetCategory
    originalName: string
    mimeType: string
    byteSize: number
  },
): Promise<{
  assetId: string
  storageKey: string
  upload: PresignPutResult
}> {
  const maxBytes = maxBytesForCategory(input.category)
  if (!Number.isInteger(input.byteSize) || input.byteSize <= 0) {
    throw new AppError(400, 'INVALID_BYTE_SIZE', 'byteSize must be a positive integer')
  }
  if (input.byteSize > maxBytes) {
    throw new AppError(
      413,
      'FILE_TOO_LARGE',
      `File size ${input.byteSize} exceeds limit of ${maxBytes} bytes for ${input.category}`,
    )
  }

  validateDeclaredMime(input.category, input.mimeType)

  const assetId = randomUUID()
  const stagingKey = buildStagingAssetKey(actor.userId, assetId)
  const sanitizedName = input.originalName.replace(/[\r\n\0]/g, '').trim().slice(0, 240) || 'upload.bin'

  await db.insert(fileAssets).values({
    id: assetId,
    userId: actor.userId,
    category: input.category,
    storageKey: stagingKey,
    originalName: sanitizedName,
    mimeType: input.mimeType.trim().toLowerCase(),
    byteSize: input.byteSize,
    sha256: null,
    uploadStatus: 'pending',
  })

  const upload = await storage.presignPut(stagingKey, {
    contentLength: input.byteSize,
    contentType: input.mimeType.trim().toLowerCase(),
    expiresInSeconds: 300,
  })

  return { assetId, storageKey: stagingKey, upload }
}

export async function completeAssetUpload(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  assetId: string,
) {
  if (!UUID_RE.test(assetId)) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Asset record not found')
  }

  const rows = await db
    .select()
    .from(fileAssets)
    .where(and(eq(fileAssets.userId, actor.userId), eq(fileAssets.id, assetId)))
    .limit(1)

  const asset = rows[0]
  if (!asset) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Asset record not found')
  }

  // Idempotent return if already promoted
  if (asset.uploadStatus === 'ready') {
    return asset
  }
  if (asset.uploadStatus === 'rejected') {
    throw new AppError(409, 'ASSET_REJECTED', 'Asset upload was rejected and cannot be promoted')
  }

  const stagingKey = asset.storageKey
  const head = await storage.headObject(stagingKey)
  if (!head.exists || head.size === undefined) {
    // Handle concurrent completeAssetUpload race: check if another call already promoted it
    const refreshed = await db
      .select()
      .from(fileAssets)
      .where(and(eq(fileAssets.userId, actor.userId), eq(fileAssets.id, assetId)))
      .limit(1)
    if (refreshed[0]?.uploadStatus === 'ready') {
      return refreshed[0]
    }
    throw new AppError(400, 'STAGING_OBJECT_MISSING', 'Uploaded file not found in staging storage')
  }

  if (head.size !== asset.byteSize) {
    await storage.deleteObject(stagingKey).catch(() => {})
    await db
      .update(fileAssets)
      .set({ uploadStatus: 'rejected', updatedAt: new Date() })
      .where(and(eq(fileAssets.userId, actor.userId), eq(fileAssets.id, asset.id)))
    logAuditEvent(
      'asset.promote_rejected',
      { userId: actor.userId, assetId: asset.id, reason: 'size_mismatch', expected: asset.byteSize, actual: head.size },
      'warn',
    )
    throw new AppError(
      400,
      'ASSET_SIZE_MISMATCH',
      `Uploaded byte size (${head.size}) does not match declared size (${asset.byteSize})`,
    )
  }

  const headEnd = Math.min(8191, head.size - 1)
  const range = await storage.getRange(stagingKey, 0, headEnd)

  let verifiedMime: string
  try {
    verifiedMime = await verifyMagicBytes(
      asset.category as AssetCategory,
      asset.mimeType,
      range.body,
    )
  } catch (err) {
    await storage.deleteObject(stagingKey).catch(() => {})
    await db
      .update(fileAssets)
      .set({ uploadStatus: 'rejected', updatedAt: new Date() })
      .where(and(eq(fileAssets.userId, actor.userId), eq(fileAssets.id, asset.id)))
    logAuditEvent(
      'asset.promote_rejected',
      { userId: actor.userId, assetId: asset.id, reason: 'magic_bytes_mismatch' },
      'warn',
    )
    throw err
  }

  // Compute full SHA-256 before promotion
  const fullBuffer = await storage.getBuffer(stagingKey)
  if (fullBuffer.byteLength !== asset.byteSize) {
    await storage.deleteObject(stagingKey).catch(() => {})
    await db
      .update(fileAssets)
      .set({ uploadStatus: 'rejected', updatedAt: new Date() })
      .where(and(eq(fileAssets.userId, actor.userId), eq(fileAssets.id, asset.id)))
    throw new AppError(400, 'ASSET_SIZE_MISMATCH', 'Uploaded content changed during verification')
  }
  const sha256 = sha256Hex(fullBuffer)

  const ext = resolveExtension(asset.originalName, verifiedMime)
  const permanentKey = buildPermanentAssetKey(
    actor.userId,
    asset.category as AssetCategory,
    asset.id,
    ext,
  )

  await storage.promoteStagingObject(stagingKey, permanentKey, {
    expectedEtag: head.etag,
    contentType: verifiedMime,
  })

  try {
    const updatedRows = await db
      .update(fileAssets)
      .set({
        storageKey: permanentKey,
        mimeType: verifiedMime,
        sha256,
        uploadStatus: 'ready',
        updatedAt: new Date(),
      })
      .where(and(eq(fileAssets.userId, actor.userId), eq(fileAssets.id, asset.id)))
      .returning()

    if (!updatedRows[0]) {
      throw new AppError(404, 'ASSET_NOT_FOUND', 'Asset record disappeared during completion')
    }
    return updatedRows[0]
  } catch (err) {
    await storage.deleteObject(permanentKey).catch(() => {})
    throw err
  }
}

export async function getOwnedReadyAsset(db: AppDb, actor: ActorContext, assetId: string) {
  if (!UUID_RE.test(assetId)) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Ready asset not found')
  }

  const rows = await db
    .select()
    .from(fileAssets)
    .where(
      and(
        eq(fileAssets.userId, actor.userId),
        eq(fileAssets.id, assetId),
        eq(fileAssets.uploadStatus, 'ready'),
      ),
    )
    .limit(1)

  const asset = rows[0]
  if (!asset) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Ready asset not found')
  }
  return asset
}
