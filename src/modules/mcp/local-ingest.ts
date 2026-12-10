import { constants as fsConstants } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { getLocalDataPaths } from '@/config/data-dir'
import { readAppEnv } from '@/config/env'
import type { AppDb } from '@/db/client'
import { interviews } from '@/db/schema'
import { AppError } from '@/lib/errors'
import { logAuditEvent } from '@/lib/logger'
import type { ActorContext } from '@/modules/auth/types'
import { createRecording } from '@/modules/recordings/service'
import type { AssetCategory, StorageAdapter } from '@/modules/storage'
import { completeAssetUpload, presignAssetUpload } from '@/modules/storage/assets'

export const ALLOWED_LOCAL_INGEST_CATEGORIES = [
  'recording',
  'resume_pdf',
  'snapshot_pdf',
] as const

export type LocalIngestCategory = (typeof ALLOWED_LOCAL_INGEST_CATEGORIES)[number]

const WINDOWS_RESERVED_BASENAMES = new Set([
  'CON',
  'CONIN$',
  'CONOUT$',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
])

const SENSITIVE_SEGMENT_DENYLIST = new Set([
  '.env',
  '.ssh',
  '.aws',
  '.git',
  '.gnupg',
  '.kube',
  '.local',
  '.vercel',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
])

const EXTENSION_MIME_MAP: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
}

function assertSafePathSegments(segments: string[]): void {
  for (const rawSegment of segments) {
    if (rawSegment === '.' || rawSegment === '..') {
      throw new AppError(403, 'UNSAFE_LOCAL_PATH', 'Relative path traversal segments are prohibited')
    }
    // Strip trailing dots/spaces (Win32 silently strips these on path resolution)
    const stripped = rawSegment.replace(/[. ]+$/g, '')
    const lower = stripped.toLowerCase()
    if (!lower || SENSITIVE_SEGMENT_DENYLIST.has(lower) || lower.startsWith('.env.')) {
      throw new AppError(
        403,
        'UNSAFE_LOCAL_PATH',
        `Access to sensitive path segment "${rawSegment}" is strictly prohibited`,
      )
    }

    const baseBeforeDot = stripped.split('.')[0]?.trim().toUpperCase() ?? ''
    if (WINDOWS_RESERVED_BASENAMES.has(baseBeforeDot)) {
      throw new AppError(
        403,
        'UNSAFE_LOCAL_PATH',
        `Windows reserved device name "${rawSegment}" is strictly prohibited`,
      )
    }
  }
}

/**
 * Pure string-level security gate executed strictly BEFORE any fs.* call.
 * Blocks Windows UNC paths, mixed-slash device namespaces, Alternate Data Streams (ADS),
 * reserved DOS device names, control chars, and hardcoded sensitive directories
 * so Windows can never initiate an outbound SMB handshake (NTLMv2 leak).
 */
export function assertSafeLocalIngestPathString(rawPath: string): string {
  if (typeof rawPath !== 'string') {
    throw new AppError(400, 'INVALID_LOCAL_PATH', 'filePath must be a string')
  }

  const trimmed = rawPath.trim()
  if (!trimmed) {
    throw new AppError(400, 'INVALID_LOCAL_PATH', 'filePath is required')
  }

  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new AppError(400, 'UNSAFE_LOCAL_PATH', 'Control characters are forbidden in filePath')
  }

  // Block UNC (\\server, //server, /\server, \/server) and Windows device prefixes (\\?\, \\.\, /?/, /./, /?\, etc.)
  if (/^(?:[\\/]{2}|[\\/][?.][\\/]|[\\/]\?\?[\\/])/.test(trimmed)) {
    throw new AppError(
      403,
      'UNSAFE_LOCAL_PATH',
      'UNC network paths and Windows device paths are strictly prohibited',
    )
  }

  // Block root-relative backslash paths (\foo\bar without drive letter)
  if (trimmed.startsWith('\\')) {
    throw new AppError(
      403,
      'UNSAFE_LOCAL_PATH',
      'Drive-relative or UNC-like backslash paths are prohibited',
    )
  }

  const hasWindowsDrivePrefix = /^[A-Za-z]:[\\/]/.test(trimmed)

  // Block Windows Alternate Data Streams (any colon outside index 1 of C:\ or C:/)
  const remainderAfterDrive = hasWindowsDrivePrefix ? trimmed.slice(2) : trimmed
  if (remainderAfterDrive.includes(':')) {
    throw new AppError(
      403,
      'UNSAFE_LOCAL_PATH',
      'Colon / Windows Alternate Data Stream (ADS) syntax is strictly prohibited',
    )
  }

  // On Windows, strictly require a drive-letter prefix (reject drive-relative "/foo/bar")
  if (process.platform === 'win32') {
    if (!hasWindowsDrivePrefix) {
      throw new AppError(
        400,
        'UNSAFE_LOCAL_PATH',
        'filePath must be an absolute Windows drive path inside LOCAL_INGEST_ALLOWED_DIRS',
      )
    }
  } else if (!hasWindowsDrivePrefix && !trimmed.startsWith('/')) {
    throw new AppError(
      400,
      'UNSAFE_LOCAL_PATH',
      'filePath must be an absolute local path inside LOCAL_INGEST_ALLOWED_DIRS',
    )
  }

  const segments = remainderAfterDrive.split(/[\\/]+/).filter(Boolean)
  if (segments.length === 0) {
    throw new AppError(400, 'UNSAFE_LOCAL_PATH', 'filePath must point to a file')
  }

  assertSafePathSegments(segments)

  return trimmed
}

function normalizeForContainment(filePath: string): string {
  const resolved = path.resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isPathStrictlyInsideDir(candidatePath: string, parentDir: string): boolean {
  const normCandidate = normalizeForContainment(candidatePath)
  const normParent = normalizeForContainment(parentDir)
  const rel = path.relative(normParent, normCandidate)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

async function assertNoSymlinkInRelativeChain(
  rootDir: string,
  targetPath: string,
): Promise<void> {
  const rel = path.relative(rootDir, targetPath)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new AppError(
      403,
      'PATH_OUTSIDE_ALLOWLIST',
      'Target path is outside LOCAL_INGEST_ALLOWED_DIRS',
    )
  }
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  let current = rootDir
  for (const part of parts) {
    current = path.join(current, part)
    const stat = await fs.lstat(current)
    if (stat.isSymbolicLink()) {
      throw new AppError(
        403,
        'SYMLINK_REJECTED',
        'Symbolic links and directory junctions are strictly prohibited for local ingest',
      )
    }
  }
}

async function readBoundedFileFromRealPath(
  targetRealPath: string,
  expectedStat: { dev: number | bigint; ino: number | bigint; size: number },
  maxBytes: number,
): Promise<Buffer> {
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
  let handle: fs.FileHandle
  try {
    handle = await fs.open(targetRealPath, flags)
  } catch (err) {
    const code = (err as { code?: string } | null)?.code
    if (code === 'ELOOP') {
      throw new AppError(
        403,
        'SYMLINK_REJECTED',
        'Symbolic link swap detected while opening local file',
      )
    }
    throw new AppError(404, 'LOCAL_FILE_NOT_FOUND', 'Target local file could not be opened')
  }

  try {
    const fdStat = await handle.stat()
    if (!fdStat.isFile()) {
      throw new AppError(403, 'SYMLINK_REJECTED', 'Opened file descriptor is not a regular file')
    }
    if (fdStat.dev !== expectedStat.dev || fdStat.ino !== expectedStat.ino) {
      throw new AppError(
        409,
        'FILE_CHANGED_DURING_READ',
        'Target file identity changed between validation and open',
      )
    }
    if (fdStat.size <= 0) {
      throw new AppError(400, 'EMPTY_FILE', 'Target file is empty')
    }
    if (fdStat.size > maxBytes) {
      throw new AppError(
        413,
        'FILE_TOO_LARGE',
        `File size ${fdStat.size} exceeds limit of ${maxBytes} bytes`,
      )
    }

    const chunks: Buffer[] = []
    let totalRead = 0
    const chunkSize = Math.min(256 * 1024, maxBytes + 1)
    const scratch = Buffer.allocUnsafe(chunkSize)

    while (true) {
      const { bytesRead } = await handle.read(scratch, 0, chunkSize, null)
      if (bytesRead === 0) break
      totalRead += bytesRead
      if (totalRead > maxBytes) {
        throw new AppError(
          413,
          'FILE_TOO_LARGE',
          `File grew beyond maximum allowed size (${maxBytes} bytes) during read`,
        )
      }
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)))
    }

    if (totalRead !== expectedStat.size) {
      throw new AppError(409, 'FILE_CHANGED_DURING_READ', 'Target file size changed while reading')
    }

    return Buffer.concat(chunks, totalRead)
  } finally {
    await handle.close().catch(() => {})
  }
}

function inferMimeTypeForLocalFile(
  filePath: string,
  category: LocalIngestCategory,
  explicitMimeType?: string,
): string {
  if (explicitMimeType && explicitMimeType.trim()) {
    return explicitMimeType.trim().toLowerCase()
  }
  const ext = path.extname(filePath).toLowerCase()
  const mapped = EXTENSION_MIME_MAP[ext]
  if (mapped) {
    return mapped
  }
  if (category === 'resume_pdf' || category === 'snapshot_pdf') {
    return 'application/pdf'
  }
  throw new AppError(
    400,
    'UNSUPPORTED_FILE_EXTENSION',
    `Cannot infer audio MIME type for extension "${ext || '(none)'}"; pass mimeType explicitly`,
  )
}

export interface IngestLocalFileInput {
  filePath: string
  category: LocalIngestCategory
  mimeType?: string
  createRecordingRecord?: boolean
  interviewId?: string | null
  title?: string
}

export async function ingestLocalFileForLocalMcp(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  input: IngestLocalFileInput,
): Promise<{
  assetId: string
  category: LocalIngestCategory
  originalName: string
  mimeType: string
  byteSize: number
  sha256: string
  recordingId?: string
}> {
  const env = readAppEnv()

  if (env.RUNTIME_MODE !== 'local' || env.AUTH_MODE !== 'local-none') {
    throw new AppError(
      403,
      'LOCAL_INGEST_DISABLED',
      'ingest_local_file is only available in local runtime mode',
    )
  }

  if (env.LOCAL_INGEST_ALLOWED_DIRS_LIST.length === 0) {
    throw new AppError(
      403,
      'LOCAL_INGEST_DISABLED',
      'ingest_local_file is disabled; configure LOCAL_INGEST_ALLOWED_DIRS to enable it',
    )
  }

  if (!ALLOWED_LOCAL_INGEST_CATEGORIES.includes(input.category)) {
    throw new AppError(
      400,
      'INVALID_CATEGORY',
      `category must be one of: ${ALLOWED_LOCAL_INGEST_CATEGORIES.join(', ')}`,
    )
  }

  // Pre-validate interviewId BEFORE touching storage so invalid IDs never leave orphaned permanent assets
  if (
    input.category === 'recording' &&
    input.createRecordingRecord !== false &&
    input.interviewId
  ) {
    const roundRows = await db
      .select({ id: interviews.id, isArchived: interviews.isArchived })
      .from(interviews)
      .where(
        and(eq(interviews.userId, actor.userId), eq(interviews.id, input.interviewId)),
      )
      .limit(1)
    const round = roundRows[0]
    if (!round) {
      throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Referenced interview round not found')
    }
    if (round.isArchived) {
      throw new AppError(
        409,
        'INTERVIEW_ARCHIVED',
        'Cannot link ingested recording to an archived interview round',
      )
    }
  }

  // 1. Pre-fs string-only security barrier (prevents Windows UNC/SMB/ADS/device leaks)
  const safeInputPath = assertSafeLocalIngestPathString(input.filePath)

  // 2. Resolve absolute allowed directories (storing both configuredAbs & realDir for symlinked parent roots like /tmp -> /private/tmp)
  const allowedEntries: Array<{ configuredAbs: string; realDir: string }> = []
  for (const dir of env.LOCAL_INGEST_ALLOWED_DIRS_LIST) {
    if (!path.isAbsolute(dir)) continue
    try {
      const configuredAbs = path.resolve(dir)
      const realDir = await fs.realpath(configuredAbs)
      // Refuse filesystem root (/ or C:\) as an allowlist entry
      if (path.dirname(realDir) === realDir) continue
      allowedEntries.push({ configuredAbs, realDir })
    } catch {
      // Ignore non-existent configured allowlist dirs
    }
  }
  if (allowedEntries.length === 0) {
    throw new AppError(
      403,
      'LOCAL_INGEST_DISABLED',
      'None of the absolute directories configured in LOCAL_INGEST_ALLOWED_DIRS currently exist',
    )
  }

  const forbiddenDirs: string[] = []
  try {
    forbiddenDirs.push(await fs.realpath(getLocalDataPaths().rootDir))
  } catch {
    forbiddenDirs.push(path.resolve(getLocalDataPaths().rootDir))
  }
  forbiddenDirs.push(path.resolve(process.cwd(), '.local'))

  // 3. lstat target before reading; reject symlinks & non-regular files
  let targetStat
  try {
    targetStat = await fs.lstat(safeInputPath)
  } catch {
    throw new AppError(404, 'LOCAL_FILE_NOT_FOUND', 'Target local file not found')
  }

  if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
    throw new AppError(
      403,
      'SYMLINK_REJECTED',
      'Target must be a regular file (symlinks, junctions, and directories are rejected)',
    )
  }

  // 4. Verify realpath containment, re-check sensitive segments after 8.3/realpath expansion, and block inner symlinks
  const targetRealPath = await fs.realpath(safeInputPath)
  const realRemainder = /^[A-Za-z]:[\\/]/.test(targetRealPath)
    ? targetRealPath.slice(2)
    : targetRealPath
  assertSafePathSegments(realRemainder.split(/[\\/]+/).filter(Boolean))

  const matchedEntry = allowedEntries.find((entry) =>
    isPathStrictlyInsideDir(targetRealPath, entry.realDir),
  )
  if (!matchedEntry) {
    throw new AppError(
      403,
      'PATH_OUTSIDE_ALLOWLIST',
      'Target file is outside LOCAL_INGEST_ALLOWED_DIRS',
    )
  }

  for (const forbidden of forbiddenDirs) {
    if (
      normalizeForContainment(targetRealPath) === normalizeForContainment(forbidden) ||
      isPathStrictlyInsideDir(targetRealPath, forbidden)
    ) {
      throw new AppError(
        403,
        'UNSAFE_LOCAL_PATH',
        'Access to InterviewHub internal data directory is strictly prohibited',
      )
    }
  }

  const resolvedInput = path.resolve(safeInputPath)
  if (isPathStrictlyInsideDir(resolvedInput, matchedEntry.realDir)) {
    await assertNoSymlinkInRelativeChain(matchedEntry.realDir, resolvedInput)
  } else if (isPathStrictlyInsideDir(resolvedInput, matchedEntry.configuredAbs)) {
    await assertNoSymlinkInRelativeChain(matchedEntry.configuredAbs, resolvedInput)
  } else {
    throw new AppError(
      403,
      'SYMLINK_REJECTED',
      'Target path resolved across a symlink outside LOCAL_INGEST_ALLOWED_DIRS',
    )
  }

  // 5. Enforce size limit and read bounded bytes via O_NOFOLLOW FD with dev/ino identity verification
  const maxBytes =
    input.category === 'recording' ? env.MAX_RECORDING_BYTES : env.MAX_PDF_BYTES
  if (targetStat.size <= 0 || targetStat.size > maxBytes) {
    throw new AppError(
      targetStat.size <= 0 ? 400 : 413,
      targetStat.size <= 0 ? 'EMPTY_FILE' : 'FILE_TOO_LARGE',
      targetStat.size <= 0
        ? 'Target file is empty'
        : `File size ${targetStat.size} exceeds limit of ${maxBytes} bytes`,
    )
  }

  const originalName = path.basename(targetRealPath)
  const declaredMime = inferMimeTypeForLocalFile(
    targetRealPath,
    input.category,
    input.mimeType,
  )

  const fileBytes = await readBoundedFileFromRealPath(targetRealPath, targetStat, maxBytes)

  // 6. Reuse the exact same staging -> magic-byte -> SHA-256 -> promote pipeline
  const presigned = await presignAssetUpload(db, storage, actor, {
    category: input.category as AssetCategory,
    originalName,
    mimeType: declaredMime,
    byteSize: fileBytes.byteLength,
  })

  await storage.putBuffer(presigned.storageKey, fileBytes, declaredMime)
  const promoted = await completeAssetUpload(db, storage, actor, presigned.assetId)

  let recordingId: string | undefined
  if (input.category === 'recording' && input.createRecordingRecord !== false) {
    const rec = await createRecording(db, actor, {
      assetId: promoted.id,
      interviewId: input.interviewId ?? null,
      title: input.title?.trim() || originalName.replace(/\.[^.]+$/, '') || originalName,
      sourceMetaJson: { ingestedVia: 'local_mcp_ingest' },
    })
    recordingId = rec.id
  }

  logAuditEvent('mcp.local_file_ingested', {
    userId: actor.userId,
    assetId: promoted.id,
    category: input.category,
    byteSize: promoted.byteSize,
    recordingId: recordingId ?? null,
  })

  return {
    assetId: promoted.id,
    category: input.category,
    originalName: promoted.originalName,
    mimeType: promoted.mimeType,
    byteSize: promoted.byteSize,
    sha256: promoted.sha256 ?? '',
    ...(recordingId ? { recordingId } : {}),
  }
}

export const ingestLocalFileToolInput = z.strictObject({
  filePath: z.string().min(1).max(1024),
  category: z.enum(ALLOWED_LOCAL_INGEST_CATEGORIES),
  mimeType: z.string().min(1).max(120).optional(),
  createRecordingRecord: z.boolean().optional(),
  interviewId: z.string().uuid().nullable().optional(),
  title: z.string().min(1).max(240).optional(),
})

export const LOCAL_INGEST_TOOL_META = {
  name: 'ingest_local_file',
  title: 'Ingest Local File (Local MCP Only)',
  description:
    'Local-only tool (requires LOCAL_INGEST_ALLOWED_DIRS). Safely validates and ingests a local audio recording or PDF resume into InterviewHub storage after UNC/ADS/symlink and magic-byte verification.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: false as const,
  },
  inputSchema: ingestLocalFileToolInput,
} as const
