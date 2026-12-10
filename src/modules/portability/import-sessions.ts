import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray } from 'drizzle-orm'
import type { AppDb } from '@/db/client'
import { fileAssets, importSessions } from '@/db/schema'
import { sha256Hex } from '@/lib/crypto'
import { AppError } from '@/lib/errors'
import { recordAuditLog } from '@/modules/audit/service'
import type { ActorContext } from '@/modules/auth/types'
import {
  buildImportStagingKey,
  buildPermanentAssetKey,
  type PresignPutResult,
  type StorageAdapter,
} from '@/modules/storage'
import { validateDeclaredMime, verifyMagicBytes } from '@/modules/storage/assets'
import {
  assertNoForeignTenantPkCollisions,
  commitSnapshotDataInTransaction,
  detectImportConflicts,
  extractAssetExtension,
  manifestSchema,
  SNAPSHOT_FORMAT_VERSION,
  snapshotDataSchema,
  validateSnapshotIntegrity,
  type ImportConflictItem,
  type ImportConflictPlan,
  type SnapshotData,
  type SnapshotManifest,
} from './snapshot'
import {
  assertSafeZipEntryPath,
  inspectZipViaRange,
  MAX_DATA_JSON_BYTES,
  MAX_MANIFEST_JSON_BYTES,
  MAX_SINGLE_BLOB_BYTES,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  readZipEntryViaRange,
} from './zip-range'

export interface ImportSessionRecord {
  id: string
  status: string
  mode: string
  stagingStorageKey: string
  manifestJson: unknown
  conflictPlanJson: unknown
  progressJson: Record<string, unknown>
  errorMessage: string | null
  createdAt: Date
  updatedAt: Date
}

function toImportSessionRecord(row: typeof importSessions.$inferSelect): ImportSessionRecord {
  return {
    id: row.id,
    status: row.status,
    mode: row.mode,
    stagingStorageKey: row.stagingStorageKey,
    manifestJson: row.manifestJson,
    conflictPlanJson: row.conflictPlanJson,
    progressJson: (row.progressJson as Record<string, unknown>) ?? {},
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function createImportSession(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  input: {
    byteSize: number
    mode?: 'replace' | 'merge'
    filename?: string
  },
): Promise<{
  session: ImportSessionRecord
  upload: PresignPutResult
}> {
  if (!Number.isInteger(input.byteSize) || input.byteSize <= 0) {
    throw new AppError(400, 'INVALID_SIZE', 'Archive byteSize must be a positive integer')
  }
  if (input.byteSize > MAX_TOTAL_UNCOMPRESSED_BYTES) {
    throw new AppError(400, 'ARCHIVE_TOO_LARGE', 'Archive exceeds maximum 2 GB upload limit')
  }

  const mode = input.mode ?? 'merge'
  const importId = randomUUID()
  const stagingStorageKey = buildImportStagingKey(actor.userId, importId)

  const upload = await storage.presignPut(stagingStorageKey, {
    contentLength: input.byteSize,
    contentType: 'application/zip',
    expiresInSeconds: 300,
  })

  const [created] = await db
    .insert(importSessions)
    .values({
      id: importId,
      userId: actor.userId,
      status: 'preflight',
      mode,
      stagingStorageKey,
      progressJson: {
        declaredByteSize: input.byteSize,
        filename: input.filename?.slice(0, 200) ?? 'backup.daydock.zip',
        stagedAssetIds: [],
        stagedAssetKeys: [],
      },
    })
    .returning()

  if (!created) {
    throw new AppError(500, 'IMPORT_SESSION_CREATE_FAILED', 'Failed to create import session')
  }

  return {
    session: toImportSessionRecord(created),
    upload,
  }
}

export async function listImportSessions(
  db: AppDb,
  actor: ActorContext,
  limit = 20,
): Promise<ImportSessionRecord[]> {
  const rows = await db
    .select()
    .from(importSessions)
    .where(eq(importSessions.userId, actor.userId))
    .orderBy(desc(importSessions.createdAt))
    .limit(Math.max(1, Math.min(limit, 50)))

  return rows.map(toImportSessionRecord)
}

export async function getImportSession(
  db: AppDb,
  actor: ActorContext,
  sessionId: string,
): Promise<ImportSessionRecord> {
  const rows = await db
    .select()
    .from(importSessions)
    .where(and(eq(importSessions.id, sessionId), eq(importSessions.userId, actor.userId)))
    .limit(1)
  const row = rows[0]
  if (!row) {
    throw new AppError(404, 'IMPORT_SESSION_NOT_FOUND', 'Import session not found')
  }
  return toImportSessionRecord(row)
}

export async function preflightImportSession(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  sessionId: string,
): Promise<{
  session: ImportSessionRecord
  manifest: SnapshotManifest
  archiveStats: {
    totalArchiveBytes: number
    entryCount: number
    totalDeclaredUncompressedBytes: number
    isZip64: boolean
  }
  conflicts: ImportConflictItem[]
}> {
  const existing = await getImportSession(db, actor, sessionId)
  if (existing.status === 'completed' || existing.status === 'cancelled') {
    throw new AppError(
      409,
      'IMPORT_SESSION_FINALIZED',
      `Import session is already ${existing.status}`,
    )
  }

  // Atomic CAS guard prevents preflight while staging_blobs or committing is in flight
  const [claimed] = await db
    .update(importSessions)
    .set({
      status: 'preflight',
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(importSessions.id, sessionId),
        eq(importSessions.userId, actor.userId),
        inArray(importSessions.status, ['preflight', 'verified', 'failed']),
      ),
    )
    .returning()

  if (!claimed) {
    throw new AppError(
      409,
      'IMPORT_IN_PROGRESS',
      'Import session cannot be preflighted while another operation is in progress',
    )
  }

  const session = toImportSessionRecord(claimed)

  try {
    const zipIndex = await inspectZipViaRange(storage, session.stagingStorageKey)

    const manifestEntry = zipIndex.entries.get('manifest.json')
    const dataEntry = zipIndex.entries.get('data.json')
    if (!manifestEntry || !dataEntry) {
      throw new AppError(
        400,
        'INVALID_SNAPSHOT',
        'Archive must contain both manifest.json and data.json',
      )
    }

    const [manifestBuf, dataBuf] = await Promise.all([
      readZipEntryViaRange(storage, session.stagingStorageKey, manifestEntry, MAX_MANIFEST_JSON_BYTES),
      readZipEntryViaRange(storage, session.stagingStorageKey, dataEntry, MAX_DATA_JSON_BYTES),
    ])

    let manifest: SnapshotManifest
    let data: SnapshotData
    try {
      manifest = manifestSchema.parse(JSON.parse(manifestBuf.toString('utf8')))
      data = snapshotDataSchema.parse(JSON.parse(dataBuf.toString('utf8')))
    } catch {
      throw new AppError(
        400,
        'INVALID_SNAPSHOT',
        'manifest.json or data.json failed schema validation',
      )
    }

    if (manifest.minReaderVersion > SNAPSHOT_FORMAT_VERSION) {
      throw new AppError(
        400,
        'UNSUPPORTED_SNAPSHOT_VERSION',
        `Snapshot requires reader version ${manifest.minReaderVersion}`,
      )
    }

    validateSnapshotIntegrity(manifest, data)
    await assertNoForeignTenantPkCollisions(db, actor.userId, data)

    for (const assetMeta of manifest.assets) {
      assertSafeZipEntryPath(assetMeta.archivePath)
      const entry = zipIndex.entries.get(assetMeta.archivePath)
      if (!entry) {
        throw new AppError(
          400,
          'MISSING_ASSET_BLOB',
          `Archive is missing blob entry: ${assetMeta.archivePath}`,
        )
      }
      if (entry.uncompressedSize !== assetMeta.byteSize) {
        throw new AppError(
          400,
          'ASSET_SIZE_MISMATCH',
          `Declared size mismatch for ${assetMeta.archivePath}`,
        )
      }
    }

    const conflicts = await detectImportConflicts(db, actor.userId, manifest, data)
    const archiveStats = {
      totalArchiveBytes: zipIndex.totalArchiveBytes,
      entryCount: zipIndex.entryCount,
      totalDeclaredUncompressedBytes: zipIndex.totalDeclaredUncompressedBytes,
      isZip64: zipIndex.isZip64,
    }

    const [updated] = await db
      .update(importSessions)
      .set({
        status: 'verified',
        manifestJson: manifest,
        errorMessage: null,
        progressJson: {
          ...session.progressJson,
          archiveStats,
          conflictCount: conflicts.length,
          conflictsPreview: conflicts.slice(0, 200),
          totalAssets: manifest.assets.length,
          stagedAssetIds: Array.isArray(session.progressJson.stagedAssetIds)
            ? session.progressJson.stagedAssetIds
            : [],
          stagedAssetKeys: Array.isArray(session.progressJson.stagedAssetKeys)
            ? session.progressJson.stagedAssetKeys
            : [],
        },
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(importSessions.id, sessionId),
          eq(importSessions.userId, actor.userId),
          eq(importSessions.status, 'preflight'),
        ),
      )
      .returning()

    return {
      session: toImportSessionRecord(updated!),
      manifest,
      archiveStats,
      conflicts,
    }
  } catch (err) {
    const safeMsg = err instanceof AppError ? err.message : 'Preflight validation failed'
    await db
      .update(importSessions)
      .set({
        status: 'failed',
        errorMessage: safeMsg.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(importSessions.id, sessionId),
          eq(importSessions.userId, actor.userId),
          eq(importSessions.status, 'preflight'),
        ),
      )
    throw err
  }
}

export async function commitImportSession(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  sessionId: string,
  options: {
    mode: 'replace' | 'merge'
    conflictPlan?: ImportConflictPlan
    confirmReplace?: boolean
    ip?: string | null
    /** Test-only fault injection hook to verify idempotent resume after partial blob staging. */
    injectFaultAfterBlobIndex?: number
  },
): Promise<{
  session: ImportSessionRecord
  importedCounts: Record<string, number>
  sourceUserId: string
  targetUserId: string
  reusedAssets: number
  stagedAssets: number
}> {
  const existingSession = await getImportSession(db, actor, sessionId)
  if (existingSession.status === 'completed') {
    throw new AppError(409, 'IMPORT_ALREADY_COMPLETED', 'Import session has already completed')
  }
  if (existingSession.status === 'cancelled') {
    throw new AppError(409, 'IMPORT_CANCELLED', 'Import session has been cancelled')
  }
  if (options.mode === 'replace' && options.confirmReplace !== true) {
    throw new AppError(
      400,
      'REPLACE_CONFIRMATION_REQUIRED',
      'Replace mode requires explicit confirmReplace=true confirmation',
    )
  }

  // Atomic Compare-And-Set lock prevents concurrent double-commit & mid-flight cancel/preflight races
  const [claimed] = await db
    .update(importSessions)
    .set({
      status: 'staging_blobs',
      mode: options.mode,
      conflictPlanJson: options.conflictPlan ?? null,
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(importSessions.id, sessionId),
        eq(importSessions.userId, actor.userId),
        inArray(importSessions.status, ['verified', 'failed']),
      ),
    )
    .returning()

  if (!claimed) {
    throw new AppError(
      409,
      'IMPORT_IN_PROGRESS',
      'Import session must be preflight-verified and not currently in progress before commit',
    )
  }

  const session = toImportSessionRecord(claimed)

  try {
    const zipIndex = await inspectZipViaRange(storage, session.stagingStorageKey)
    const manifestEntry = zipIndex.entries.get('manifest.json')
    const dataEntry = zipIndex.entries.get('data.json')
    if (!manifestEntry || !dataEntry) {
      throw new AppError(400, 'INVALID_SNAPSHOT', 'Archive must contain manifest.json and data.json')
    }

    const [manifestBuf, dataBuf] = await Promise.all([
      readZipEntryViaRange(storage, session.stagingStorageKey, manifestEntry, MAX_MANIFEST_JSON_BYTES),
      readZipEntryViaRange(storage, session.stagingStorageKey, dataEntry, MAX_DATA_JSON_BYTES),
    ])

    let manifest: SnapshotManifest
    let data: SnapshotData
    try {
      manifest = manifestSchema.parse(JSON.parse(manifestBuf.toString('utf8')))
      data = snapshotDataSchema.parse(JSON.parse(dataBuf.toString('utf8')))
    } catch {
      throw new AppError(
        400,
        'INVALID_SNAPSHOT',
        'manifest.json or data.json failed schema validation',
      )
    }

    if (manifest.minReaderVersion > SNAPSHOT_FORMAT_VERSION) {
      throw new AppError(
        400,
        'UNSUPPORTED_SNAPSHOT_VERSION',
        `Snapshot requires reader version ${manifest.minReaderVersion}`,
      )
    }

    validateSnapshotIntegrity(manifest, data)
    await assertNoForeignTenantPkCollisions(db, actor.userId, data)

    if (options.mode === 'merge') {
      const conflicts = await detectImportConflicts(db, actor.userId, manifest, data)
      if (conflicts.length > 0) {
        const overrides = options.conflictPlan?.overrides ?? {}
        const hasDefault =
          options.conflictPlan?.defaultResolution === 'keep_local' ||
          options.conflictPlan?.defaultResolution === 'use_backup'
        const unresolved = conflicts.filter((c) => !hasDefault && !overrides[c.key])
        if (unresolved.length > 0) {
          throw new AppError(
            409,
            'UNRESOLVED_CONFLICTS',
            `Merge mode detected ${unresolved.length} unresolved conflict(s); provide conflictPlan`,
            { details: { conflicts: unresolved.slice(0, 100) } },
          )
        }
      }
    }

    const targetUserId = actor.userId
    // Only consider 'ready' assets for reuse / conflict preservation
    const existingReadyAssets = await db
      .select({ id: fileAssets.id, sha256: fileAssets.sha256, storageKey: fileAssets.storageKey })
      .from(fileAssets)
      .where(and(eq(fileAssets.userId, targetUserId), eq(fileAssets.uploadStatus, 'ready')))
    const existingAssetMap = new Map(existingReadyAssets.map((a) => [a.id, a]))

    const previouslyStaged = new Set<string>(
      Array.isArray(session.progressJson.stagedAssetIds)
        ? (session.progressJson.stagedAssetIds as unknown[]).map(String)
        : [],
    )
    const stagedAssetKeys = new Set<string>(
      Array.isArray(session.progressJson.stagedAssetKeys)
        ? (session.progressJson.stagedAssetKeys as unknown[]).map(String)
        : [],
    )

    const remappedStorageKeys = new Map<string, string>()
    let reusedAssets = 0
    let stagedAssets = 0

    for (let idx = 0; idx < manifest.assets.length; idx += 1) {
      const assetMeta = manifest.assets[idx]!
      assertSafeZipEntryPath(assetMeta.archivePath)
      validateDeclaredMime(assetMeta.category, assetMeta.mimeType)

      const ext = extractAssetExtension(assetMeta.originalName, assetMeta.mimeType)
      const targetKey = buildPermanentAssetKey(targetUserId, assetMeta.category, assetMeta.id, ext)

      const existing = existingAssetMap.get(assetMeta.id)
      if (options.mode === 'merge' && existing) {
        if (existing.sha256 && existing.sha256.toLowerCase() === assetMeta.sha256.toLowerCase()) {
          remappedStorageKeys.set(assetMeta.id, existing.storageKey)
          reusedAssets += 1
          continue
        }
        const assetChoice =
          options.conflictPlan?.overrides?.[`fileAssets:${assetMeta.id}`] ??
          options.conflictPlan?.defaultResolution
        if (assetChoice !== 'use_backup') {
          remappedStorageKeys.set(assetMeta.id, existing.storageKey)
          reusedAssets += 1
          continue
        }
      }

      if (previouslyStaged.has(assetMeta.id)) {
        const head = await storage.headObject(targetKey)
        if (head.exists && head.size === assetMeta.byteSize) {
          remappedStorageKeys.set(assetMeta.id, targetKey)
          reusedAssets += 1
          continue
        }
      }

      const zipEntry = zipIndex.entries.get(assetMeta.archivePath)
      if (!zipEntry) {
        throw new AppError(400, 'MISSING_ASSET_BLOB', `Missing blob entry: ${assetMeta.archivePath}`)
      }

      const blobBuf = await readZipEntryViaRange(
        storage,
        session.stagingStorageKey,
        zipEntry,
        MAX_SINGLE_BLOB_BYTES,
      )
      if (blobBuf.byteLength !== assetMeta.byteSize) {
        throw new AppError(
          400,
          'ASSET_SIZE_MISMATCH',
          `Byte size mismatch for asset ${assetMeta.id}`,
        )
      }
      const actualSha = sha256Hex(blobBuf)
      if (actualSha !== assetMeta.sha256.toLowerCase()) {
        throw new AppError(
          400,
          'ASSET_CHECKSUM_MISMATCH',
          `SHA-256 mismatch for asset ${assetMeta.id}`,
        )
      }

      // Enforce identical magic-byte & SVG/HTML/JS blocking as live uploads
      await verifyMagicBytes(assetMeta.category, assetMeta.mimeType, blobBuf.subarray(0, 8192))

      await storage.putBuffer(targetKey, blobBuf, assetMeta.mimeType)
      remappedStorageKeys.set(assetMeta.id, targetKey)
      previouslyStaged.add(assetMeta.id)
      stagedAssetKeys.add(targetKey)
      stagedAssets += 1

      await db
        .update(importSessions)
        .set({
          progressJson: {
            ...session.progressJson,
            totalAssets: manifest.assets.length,
            stagedAssetIds: Array.from(previouslyStaged),
            stagedAssetKeys: Array.from(stagedAssetKeys),
          },
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(importSessions.id, sessionId),
            eq(importSessions.userId, actor.userId),
            eq(importSessions.status, 'staging_blobs'),
          ),
        )

      if (
        options.injectFaultAfterBlobIndex !== undefined &&
        idx === options.injectFaultAfterBlobIndex
      ) {
        throw new AppError(
          500,
          'INJECTED_STAGING_FAULT',
          `Simulated storage interruption after blob #${idx}`,
        )
      }
    }

    await db
      .update(importSessions)
      .set({ status: 'committing', updatedAt: new Date() })
      .where(
        and(
          eq(importSessions.id, sessionId),
          eq(importSessions.userId, actor.userId),
          eq(importSessions.status, 'staging_blobs'),
        ),
      )

    const importedCounts = await commitSnapshotDataInTransaction(
      db,
      targetUserId,
      manifest,
      data,
      remappedStorageKeys,
      new Set(existingAssetMap.keys()),
      {
        mode: options.mode,
        conflictPlan: options.conflictPlan,
      },
    )

    const [completed] = await db
      .update(importSessions)
      .set({
        status: 'completed',
        errorMessage: null,
        progressJson: {
          ...session.progressJson,
          totalAssets: manifest.assets.length,
          stagedAssetIds: Array.from(previouslyStaged),
          stagedAssetKeys: Array.from(stagedAssetKeys),
          importedCounts,
          reusedAssets,
          stagedAssets,
          completedAt: new Date().toISOString(),
        },
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(importSessions.id, sessionId),
          eq(importSessions.userId, actor.userId),
          eq(importSessions.status, 'committing'),
        ),
      )
      .returning()

    await recordAuditLog(db, {
      userId: actor.userId,
      event:
        options.mode === 'replace'
          ? 'portability.import_replace_committed'
          : 'portability.import_merge_committed',
      actorType: actor.authType,
      ip: options.ip ?? null,
      metaJson: {
        sessionId,
        mode: options.mode,
        sourceUserId: manifest.sourceUserId,
        importedCounts,
        reusedAssets,
        stagedAssets,
      },
    })

    // Best-effort cleanup of tmp-imports archive and superseded old assets in replace mode
    await storage.deleteObject(session.stagingStorageKey).catch(() => {})
    if (options.mode === 'replace') {
      const activeKeys = new Set(remappedStorageKeys.values())
      for (const oldAsset of existingReadyAssets) {
        if (!activeKeys.has(oldAsset.storageKey)) {
          await storage.deleteObject(oldAsset.storageKey).catch(() => {})
        }
      }
    }

    return {
      session: toImportSessionRecord(completed!),
      importedCounts,
      sourceUserId: manifest.sourceUserId,
      targetUserId,
      reusedAssets,
      stagedAssets,
    }
  } catch (err) {
    const safeMsg = err instanceof AppError ? err.message : 'Import commit failed'
    // Guard against overwriting an already-completed or cancelled session
    await db
      .update(importSessions)
      .set({
        status: 'failed',
        errorMessage: safeMsg.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(importSessions.id, sessionId),
          eq(importSessions.userId, actor.userId),
          inArray(importSessions.status, ['staging_blobs', 'committing']),
        ),
      )
    throw err
  }
}

export async function cancelImportSession(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  sessionId: string,
  ip?: string | null,
): Promise<ImportSessionRecord> {
  const existing = await getImportSession(db, actor, sessionId)
  if (existing.status === 'completed') {
    throw new AppError(409, 'IMPORT_ALREADY_COMPLETED', 'Completed import session cannot be cancelled')
  }

  // Atomic CAS prevents cancelling while staging_blobs or committing is actively running
  const [updated] = await db
    .update(importSessions)
    .set({
      status: 'cancelled',
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(importSessions.id, sessionId),
        eq(importSessions.userId, actor.userId),
        inArray(importSessions.status, ['preflight', 'verified', 'failed']),
      ),
    )
    .returning()

  if (!updated) {
    throw new AppError(
      409,
      'IMPORT_IN_PROGRESS',
      'Cannot cancel while asset staging or DB commit is in progress',
    )
  }

  // Clean up staged tmp-imports archive
  await storage.deleteObject(existing.stagingStorageKey).catch(() => {})

  // Clean up any orphaned permanent blobs staged during a previously failed attempt
  const stagedKeys = Array.isArray(existing.progressJson.stagedAssetKeys)
    ? (existing.progressJson.stagedAssetKeys as unknown[]).map(String)
    : []
  if (stagedKeys.length > 0) {
    const referencedRows = await db
      .select({ storageKey: fileAssets.storageKey })
      .from(fileAssets)
      .where(
        and(
          eq(fileAssets.userId, actor.userId),
          inArray(fileAssets.storageKey, stagedKeys),
        ),
      )
    const referenced = new Set(referencedRows.map((r) => r.storageKey))
    for (const key of stagedKeys) {
      if (!referenced.has(key)) {
        await storage.deleteObject(key).catch(() => {})
      }
    }
  }

  await recordAuditLog(db, {
    userId: actor.userId,
    event: 'portability.import_cancelled',
    actorType: actor.authType,
    ip: ip ?? null,
    metaJson: { sessionId },
  })

  return toImportSessionRecord(updated)
}
