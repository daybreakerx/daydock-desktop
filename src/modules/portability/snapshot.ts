import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { unzipSync, zipSync, type Zippable } from 'fflate'
import { z } from 'zod'
import type { AppDb } from '@/db/client'
import {
  aiContextNotes,
  applications,
  applicationStatusEvents,
  companies,
  fileAssets,
  prepMaterials,
  questionBank,
  resumes,
  resumeThemes,
  userProfiles,
} from '@/db/schema'
import { sha256Hex } from '@/lib/crypto'
import { AppError } from '@/lib/errors'
import type { ActorContext } from '@/modules/auth/types'
import { buildPermanentAssetKey, type AssetCategory, type StorageAdapter } from '@/modules/storage'

const SNAPSHOT_FORMAT_VERSION = 1
const MAX_ZIP_ENTRIES = 10_000
const MAX_DATA_JSON_BYTES = 50 * 1024 * 1024
const MAX_TOTAL_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024
const MAX_COMPRESSION_RATIO = 100

const ASSET_CATEGORIES = [
  'recording',
  'resume_pdf',
  'snapshot_pdf',
  'profile_photo',
  'comm_attachment',
  'assessment_attachment',
] as const

const manifestAssetSchema = z.object({
  id: z.string().uuid(),
  category: z.enum(ASSET_CATEGORIES),
  originalName: z.string().min(1).max(260),
  mimeType: z.string().min(1).max(160),
  byteSize: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  archivePath: z.string().min(1).max(300),
})

const manifestSchema = z.object({
  formatVersion: z.number().int().positive(),
  minReaderVersion: z.number().int().positive(),
  appVersion: z.string().min(1),
  sourceUserId: z.string().uuid(),
  exportedAt: z.string().datetime(),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  assets: z.array(manifestAssetSchema),
})

const snapshotDataSchema = z.object({
  userProfiles: z.array(z.record(z.string(), z.unknown())).default([]),
  aiContextNotes: z.array(z.record(z.string(), z.unknown())).default([]),
  resumeThemes: z.array(z.record(z.string(), z.unknown())).default([]),
  resumes: z.array(z.record(z.string(), z.unknown())).default([]),
  companies: z.array(z.record(z.string(), z.unknown())).default([]),
  applications: z.array(z.record(z.string(), z.unknown())).default([]),
  applicationStatusEvents: z.array(z.record(z.string(), z.unknown())).default([]),
  prepMaterials: z.array(z.record(z.string(), z.unknown())).default([]),
  questionBank: z.array(z.record(z.string(), z.unknown())).default([]),
  fileAssets: z.array(z.record(z.string(), z.unknown())).default([]),
})

export type SnapshotManifest = z.infer<typeof manifestSchema>

function assertSafeZipEntryPath(entryPath: string): void {
  if (
    !entryPath ||
    entryPath.startsWith('/') ||
    entryPath.startsWith('\\') ||
    entryPath.includes('..') ||
    entryPath.includes('\\') ||
    entryPath.includes(':') ||
    entryPath.includes('\0')
  ) {
    throw new AppError(400, 'UNSAFE_ARCHIVE_PATH', `Rejected unsafe archive path: ${entryPath}`)
  }
}

function extractExtension(filename: string): string {
  const ext = path.extname(filename).replace(/^\./, '').toLowerCase()
  return /^[a-z0-9]{1,12}$/.test(ext) ? ext : 'bin'
}

export async function exportSystemSnapshot(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
): Promise<{ zipBytes: Uint8Array; manifest: SnapshotManifest }> {
  const snapshotData = await db.transaction(async (tx) => {
    const [
      profileRows,
      contextRows,
      themeRows,
      resumeRows,
      companyRows,
      applicationRows,
      statusEventRows,
      prepRows,
      questionRows,
      assetRows,
    ] = await Promise.all([
      tx.select().from(userProfiles).where(eq(userProfiles.userId, actor.userId)),
      tx.select().from(aiContextNotes).where(eq(aiContextNotes.userId, actor.userId)),
      tx.select().from(resumeThemes).where(eq(resumeThemes.userId, actor.userId)),
      tx.select().from(resumes).where(eq(resumes.userId, actor.userId)),
      tx.select().from(companies).where(eq(companies.userId, actor.userId)),
      tx.select().from(applications).where(eq(applications.userId, actor.userId)),
      tx
        .select()
        .from(applicationStatusEvents)
        .where(eq(applicationStatusEvents.userId, actor.userId)),
      tx.select().from(prepMaterials).where(eq(prepMaterials.userId, actor.userId)),
      tx.select().from(questionBank).where(eq(questionBank.userId, actor.userId)),
      tx
        .select()
        .from(fileAssets)
        .where(and(eq(fileAssets.userId, actor.userId), eq(fileAssets.uploadStatus, 'ready'))),
    ])

    return {
      userProfiles: profileRows,
      aiContextNotes: contextRows,
      resumeThemes: themeRows,
      resumes: resumeRows,
      companies: companyRows,
      applications: applicationRows,
      applicationStatusEvents: statusEventRows,
      prepMaterials: prepRows,
      questionBank: questionRows,
      fileAssets: assetRows,
    }
  })

  const zipFiles: Zippable = {}
  const manifestAssets: SnapshotManifest['assets'] = []

  for (const asset of snapshotData.fileAssets) {
    const buf = await storage.getBuffer(asset.storageKey)
    const computedSha = sha256Hex(buf)
    const ext = extractExtension(asset.originalName)
    const archivePath = `blobs/${asset.id}.${ext}`
    // Binary blobs are stored uncompressed (STORE = level 0)
    zipFiles[archivePath] = [new Uint8Array(buf), { level: 0 }]
    manifestAssets.push({
      id: asset.id,
      category: asset.category as AssetCategory,
      originalName: asset.originalName,
      mimeType: asset.mimeType,
      byteSize: buf.byteLength,
      sha256: computedSha,
      archivePath,
    })
  }

  const manifest: SnapshotManifest = {
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    minReaderVersion: 1,
    appVersion: '0.1.0',
    sourceUserId: actor.userId,
    exportedAt: new Date().toISOString(),
    counts: {
      userProfiles: snapshotData.userProfiles.length,
      aiContextNotes: snapshotData.aiContextNotes.length,
      resumeThemes: snapshotData.resumeThemes.length,
      resumes: snapshotData.resumes.length,
      companies: snapshotData.companies.length,
      applications: snapshotData.applications.length,
      applicationStatusEvents: snapshotData.applicationStatusEvents.length,
      prepMaterials: snapshotData.prepMaterials.length,
      questionBank: snapshotData.questionBank.length,
      fileAssets: manifestAssets.length,
    },
    assets: manifestAssets,
  }

  const encoder = new TextEncoder()
  zipFiles['manifest.json'] = [encoder.encode(JSON.stringify(manifest, null, 2)), { level: 6 }]
  zipFiles['data.json'] = [encoder.encode(JSON.stringify(snapshotData)), { level: 6 }]

  const zipBytes = zipSync(zipFiles)
  return { zipBytes, manifest }
}

function toDate(value: unknown): Date {
  if (value instanceof Date) return value
  return new Date(String(value))
}

function toNullableDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null
  return toDate(value)
}

function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return String(value)
}

export async function importSystemSnapshot(
  db: AppDb,
  storage: StorageAdapter,
  targetActor: ActorContext,
  zipBytes: Uint8Array,
  options: { mode: 'replace' | 'merge' },
): Promise<{ importedCounts: Record<string, number>; sourceUserId: string; targetUserId: string }> {
  // Pre-decompression filter checks path safety, entry count, declared sizes, and compression ratio
  // BEFORE fflate allocates buffers or inflates entries (prevents Zip Bomb OOM).
  let seenEntries = 0
  let declaredTotalUncompressed = 0
  let preflightError: AppError | null = null

  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(zipBytes, {
      filter(file) {
        if (preflightError) return false
        seenEntries += 1
        if (seenEntries > MAX_ZIP_ENTRIES) {
          preflightError = new AppError(
            400,
            'ARCHIVE_TOO_MANY_ENTRIES',
            'Archive exceeds maximum entry count',
          )
          return false
        }

        try {
          assertSafeZipEntryPath(file.name)
        } catch (err) {
          preflightError = err instanceof AppError ? err : new AppError(400, 'UNSAFE_ARCHIVE_PATH', 'Unsafe archive path')
          return false
        }

        const originalSize = file.originalSize ?? 0
        const compressedSize = Math.max(file.size ?? 0, 1)
        declaredTotalUncompressed += originalSize

        if (file.name === 'data.json' && originalSize > MAX_DATA_JSON_BYTES) {
          preflightError = new AppError(
            400,
            'DATA_JSON_TOO_LARGE',
            'data.json exceeds 50 MB safety limit',
          )
          return false
        }

        if (declaredTotalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          preflightError = new AppError(
            400,
            'ARCHIVE_TOO_LARGE',
            'Archive exceeds maximum uncompressed size',
          )
          return false
        }

        if (originalSize > 1_048_576 && originalSize / compressedSize > MAX_COMPRESSION_RATIO) {
          preflightError = new AppError(
            400,
            'ARCHIVE_SUSPICIOUS_RATIO',
            `Rejected archive entry with excessive compression ratio: ${file.name}`,
          )
          return false
        }

        return true
      },
    })
  } catch {
    throw new AppError(400, 'INVALID_ARCHIVE', 'Failed to unpack .ihub.zip archive')
  }

  if (preflightError) {
    throw preflightError
  }

  let actualTotalBytes = 0
  for (const [name, content] of Object.entries(entries)) {
    assertSafeZipEntryPath(name)
    actualTotalBytes += content.byteLength
    if (actualTotalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new AppError(400, 'ARCHIVE_TOO_LARGE', 'Archive exceeds maximum uncompressed size')
    }
  }

  const manifestRaw = entries['manifest.json']
  const dataRaw = entries['data.json']
  if (!manifestRaw || !dataRaw) {
    throw new AppError(400, 'INVALID_SNAPSHOT', 'Archive must contain manifest.json and data.json')
  }
  if (dataRaw.byteLength > MAX_DATA_JSON_BYTES) {
    throw new AppError(400, 'DATA_JSON_TOO_LARGE', 'data.json exceeds 50 MB safety limit')
  }

  const decoder = new TextDecoder()
  let manifest: SnapshotManifest
  let data: z.infer<typeof snapshotDataSchema>
  try {
    manifest = manifestSchema.parse(JSON.parse(decoder.decode(manifestRaw)))
    data = snapshotDataSchema.parse(JSON.parse(decoder.decode(dataRaw)))
  } catch {
    throw new AppError(400, 'INVALID_SNAPSHOT', 'manifest.json or data.json failed schema validation')
  }

  if (manifest.minReaderVersion > SNAPSHOT_FORMAT_VERSION) {
    throw new AppError(
      400,
      'UNSUPPORTED_SNAPSHOT_VERSION',
      `Snapshot requires reader version ${manifest.minReaderVersion}`,
    )
  }

  const targetUserId = targetActor.userId

  // 1. Validate all blobs & check merge conflicts BEFORE mutating permanent storage
  const existingAssets = await db
    .select({ id: fileAssets.id, sha256: fileAssets.sha256, storageKey: fileAssets.storageKey })
    .from(fileAssets)
    .where(eq(fileAssets.userId, targetUserId))
  const existingAssetMap = new Map(existingAssets.map((a) => [a.id, a]))

  const blobsToWrite: Array<{ id: string; key: string; blob: Uint8Array; mimeType: string }> = []
  const remappedStorageKeys = new Map<string, string>()

  for (const assetMeta of manifest.assets) {
    assertSafeZipEntryPath(assetMeta.archivePath)
    const blob = entries[assetMeta.archivePath]
    if (!blob) {
      throw new AppError(400, 'MISSING_ASSET_BLOB', `Missing blob entry: ${assetMeta.archivePath}`)
    }
    if (blob.byteLength !== assetMeta.byteSize) {
      throw new AppError(
        400,
        'ASSET_SIZE_MISMATCH',
        `Byte size mismatch for asset ${assetMeta.id}`,
      )
    }
    const actualSha = sha256Hex(blob)
    if (actualSha !== assetMeta.sha256) {
      throw new AppError(
        400,
        'ASSET_CHECKSUM_MISMATCH',
        `SHA-256 mismatch for asset ${assetMeta.id}`,
      )
    }

    const existing = existingAssetMap.get(assetMeta.id)
    if (options.mode === 'merge' && existing) {
      if (existing.sha256 && existing.sha256 !== actualSha) {
        throw new AppError(
          409,
          'ASSET_CONFLICT',
          `Asset ${assetMeta.id} already exists in target workspace with a different checksum`,
        )
      }
      // Identical asset already exists; reuse without overwriting live storage
      remappedStorageKeys.set(assetMeta.id, existing.storageKey)
      continue
    }

    const ext = extractExtension(assetMeta.originalName)
    const newKey = buildPermanentAssetKey(targetUserId, assetMeta.category, assetMeta.id, ext)
    remappedStorageKeys.set(assetMeta.id, newKey)
    blobsToWrite.push({ id: assetMeta.id, key: newKey, blob, mimeType: assetMeta.mimeType })
  }

  // 2. Write new binary blobs; track written keys for cleanup if DB transaction rolls back
  const newlyWrittenKeys: string[] = []
  try {
    for (const item of blobsToWrite) {
      await storage.putBuffer(item.key, item.blob, item.mimeType)
      newlyWrittenKeys.push(item.key)
    }

    // 3. Atomically commit ALL 10 business tables inside a single DB transaction
    const importedCounts = await db.transaction(async (tx) => {
      if (options.mode === 'replace') {
        await tx.delete(prepMaterials).where(eq(prepMaterials.userId, targetUserId))
        await tx.delete(questionBank).where(eq(questionBank.userId, targetUserId))
        await tx
          .delete(applicationStatusEvents)
          .where(eq(applicationStatusEvents.userId, targetUserId))
        await tx.delete(applications).where(eq(applications.userId, targetUserId))
        await tx.delete(companies).where(eq(companies.userId, targetUserId))
        await tx.delete(resumes).where(eq(resumes.userId, targetUserId))
        await tx.delete(resumeThemes).where(eq(resumeThemes.userId, targetUserId))
        await tx.delete(aiContextNotes).where(eq(aiContextNotes.userId, targetUserId))
        await tx.delete(userProfiles).where(eq(userProfiles.userId, targetUserId))
        await tx.delete(fileAssets).where(eq(fileAssets.userId, targetUserId))
      }

      const counts: Record<string, number> = {
        fileAssets: 0,
        userProfiles: 0,
        aiContextNotes: 0,
        resumeThemes: 0,
        resumes: 0,
        companies: 0,
        applications: 0,
        applicationStatusEvents: 0,
        prepMaterials: 0,
        questionBank: 0,
      }

      const validAssetIds = new Set<string>(existingAssetMap.keys())

      for (const row of data.fileAssets) {
        const id = String(row.id)
        const storageKey = remappedStorageKeys.get(id)
        if (!storageKey) continue
        const inserted = await tx
          .insert(fileAssets)
          .values({
            id,
            userId: targetUserId,
            category: String(row.category),
            storageKey,
            originalName: String(row.originalName),
            mimeType: String(row.mimeType),
            byteSize: Number(row.byteSize),
            sha256: toNullableString(row.sha256),
            uploadStatus: 'ready',
            createdAt: toDate(row.createdAt),
            updatedAt: toDate(row.updatedAt),
          })
          .onConflictDoNothing()
          .returning({ id: fileAssets.id })
        validAssetIds.add(id)
        counts.fileAssets! += inserted.length
      }

      for (const row of data.userProfiles) {
        const photoAssetId = toNullableString(row.photoAssetId)
        const safePhotoAssetId = photoAssetId && validAssetIds.has(photoAssetId) ? photoAssetId : null
        const inserted = await tx
          .insert(userProfiles)
          .values({
            userId: targetUserId,
            fullName: toNullableString(row.fullName),
            phone: toNullableString(row.phone),
            email: toNullableString(row.email),
            githubUrl: toNullableString(row.githubUrl),
            websiteUrl: toNullableString(row.websiteUrl),
            educationSummary: toNullableString(row.educationSummary),
            honorsSummary: toNullableString(row.honorsSummary),
            photoAssetId: safePhotoAssetId,
            timezone: row.timezone ? String(row.timezone) : 'Asia/Shanghai',
            extraJson: (row.extraJson as Record<string, unknown>) ?? {},
            version: Number(row.version ?? 1),
            createdAt: toDate(row.createdAt),
            updatedAt: toDate(row.updatedAt),
          })
          .onConflictDoNothing()
          .returning({ userId: userProfiles.userId })
        counts.userProfiles! += inserted.length
      }

      for (const row of data.aiContextNotes) {
        const inserted = await tx
          .insert(aiContextNotes)
          .values({
            id: String(row.id),
            userId: targetUserId,
            title: String(row.title),
            category: String(row.category),
            contentMd: String(row.contentMd),
            visibleToAgent: Boolean(row.visibleToAgent),
            sortOrder: Number(row.sortOrder ?? 0),
            isArchived: Boolean(row.isArchived),
            version: Number(row.version ?? 1),
            createdAt: toDate(row.createdAt),
            updatedAt: toDate(row.updatedAt),
          })
          .onConflictDoNothing()
          .returning({ id: aiContextNotes.id })
        counts.aiContextNotes! += inserted.length
      }

      for (const row of data.resumeThemes) {
        const inserted = await tx
          .insert(resumeThemes)
          .values({
            id: String(row.id),
            userId: targetUserId,
            name: String(row.name),
            isBuiltin: Boolean(row.isBuiltin),
            layoutVariant: row.layoutVariant ? String(row.layoutVariant) : 'classic-clean',
            tokensJson: (row.tokensJson as Record<string, unknown>) ?? {},
            scopedCss: toNullableString(row.scopedCss),
            version: Number(row.version ?? 1),
            createdAt: toDate(row.createdAt),
            updatedAt: toDate(row.updatedAt),
          })
          .onConflictDoNothing()
          .returning({ id: resumeThemes.id })
        counts.resumeThemes! += inserted.length
      }

      for (const row of data.resumes) {
        const inserted = await tx
          .insert(resumes)
          .values({
            id: String(row.id),
            userId: targetUserId,
            title: String(row.title),
            sourceType: String(row.sourceType),
            markdownContent: toNullableString(row.markdownContent),
            intents: Array.isArray(row.intents) ? row.intents.map(String) : [],
            themeId: toNullableString(row.themeId),
            pdfAssetId: toNullableString(row.pdfAssetId),
            extractedText: toNullableString(row.extractedText),
            extractionStatus: toNullableString(row.extractionStatus),
            textSource: toNullableString(row.textSource),
            isArchived: Boolean(row.isArchived),
            version: Number(row.version ?? 1),
            createdAt: toDate(row.createdAt),
            updatedAt: toDate(row.updatedAt),
          })
          .onConflictDoNothing()
          .returning({ id: resumes.id })
        counts.resumes! += inserted.length
      }

      for (const row of data.companies) {
        const inserted = await tx
          .insert(companies)
          .values({
            id: String(row.id),
            userId: targetUserId,
            name: String(row.name),
            industry: toNullableString(row.industry),
            size: toNullableString(row.size),
            city: toNullableString(row.city),
            website: toNullableString(row.website),
            tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
            notesMd: String(row.notesMd ?? ''),
            isArchived: Boolean(row.isArchived),
            version: Number(row.version ?? 1),
            createdAt: toDate(row.createdAt),
            updatedAt: toDate(row.updatedAt),
          })
          .onConflictDoNothing()
          .returning({ id: companies.id })
        counts.companies! += inserted.length
      }

      for (const row of data.applications) {
        const inserted = await tx
          .insert(applications)
          .values({
            id: String(row.id),
            userId: targetUserId,
            companyId: String(row.companyId),
            roleTitle: String(row.roleTitle),
            status: String(row.status),
            channel: toNullableString(row.channel),
            salaryRange: toNullableString(row.salaryRange),
            appliedAt: toNullableDate(row.appliedAt),
            jdRawMd: String(row.jdRawMd ?? ''),
            jdStructuredJson: (row.jdStructuredJson as Record<string, unknown>) ?? {},
            notesMd: String(row.notesMd ?? ''),
            isArchived: Boolean(row.isArchived),
            version: Number(row.version ?? 1),
            createdAt: toDate(row.createdAt),
            updatedAt: toDate(row.updatedAt),
          })
          .onConflictDoNothing()
          .returning({ id: applications.id })
        counts.applications! += inserted.length
      }

      for (const row of data.applicationStatusEvents) {
        const inserted = await tx
          .insert(applicationStatusEvents)
          .values({
            id: String(row.id),
            userId: targetUserId,
            applicationId: String(row.applicationId),
            fromStatus: toNullableString(row.fromStatus),
            toStatus: String(row.toStatus),
            note: toNullableString(row.note),
            occurredAt: toDate(row.occurredAt),
            createdAt: toDate(row.createdAt),
          })
          .onConflictDoNothing()
          .returning({ id: applicationStatusEvents.id })
        counts.applicationStatusEvents! += inserted.length
      }

      for (const row of data.prepMaterials) {
        const inserted = await tx
          .insert(prepMaterials)
          .values({
            id: String(row.id),
            userId: targetUserId,
            scope: String(row.scope),
            applicationId: toNullableString(row.applicationId),
            companyId: toNullableString(row.companyId),
            title: String(row.title),
            kind: row.kind ? String(row.kind) : 'guide',
            contentMd: String(row.contentMd ?? ''),
            generatedByAgent: Boolean(row.generatedByAgent),
            sourceMetaJson: (row.sourceMetaJson as Record<string, unknown>) ?? {},
            tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
            isArchived: Boolean(row.isArchived),
            version: Number(row.version ?? 1),
            createdAt: toDate(row.createdAt),
            updatedAt: toDate(row.updatedAt),
          })
          .onConflictDoNothing()
          .returning({ id: prepMaterials.id })
        counts.prepMaterials! += inserted.length
      }

      for (const row of data.questionBank) {
        const inserted = await tx
          .insert(questionBank)
          .values({
            id: String(row.id),
            userId: targetUserId,
            questionMd: String(row.questionMd),
            answerMd: String(row.answerMd ?? ''),
            followUpsMd: String(row.followUpsMd ?? ''),
            category: row.category ? String(row.category) : 'general',
            tags: Array.isArray(row.tags) ? row.tags.map(String) : [],
            difficulty: row.difficulty ? String(row.difficulty) : 'medium',
            mastery: row.mastery ? String(row.mastery) : 'learning',
            isArchived: Boolean(row.isArchived),
            version: Number(row.version ?? 1),
            createdAt: toDate(row.createdAt),
            updatedAt: toDate(row.updatedAt),
          })
          .onConflictDoNothing()
          .returning({ id: questionBank.id })
        counts.questionBank! += inserted.length
      }

      return counts
    })

    return {
      importedCounts,
      sourceUserId: manifest.sourceUserId,
      targetUserId,
    }
  } catch (err) {
    // Clean up newly written storage blobs if DB commit failed
    for (const key of newlyWrittenKeys) {
      await storage.deleteObject(key).catch(() => {})
    }
    throw err
  }
}
