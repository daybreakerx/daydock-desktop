import { PassThrough } from 'node:stream'
import archiver from 'archiver'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { Unzip, UnzipInflate, zipSync, type Zippable } from 'fflate'
import { z } from 'zod'
import { readCoreEnv } from '../../runtime/context'
import type { AppDb } from '../../db/types'
import {
  aiContextNotes,
  APPLICATION_STATUSES,
  applications,
  applicationStatusEvents,
  assessmentAssets,
  assessments,
  communicationAssets,
  communications,
  companies,
  fileAssets,
  interviews,
  prepMaterials,
  questionBank,
  questionOccurrences,
  recordings,
  resumes,
  resumeSnapshotArtifacts,
  resumeSnapshots,
  resumeThemes,
  userProfiles,
} from '../../db/schema'
import { sha256Hex } from '../../lib/crypto'
import { AppError } from '../../lib/errors'
import type { ActorContext } from '../auth/types'
import { sanitizeAndScopeCss } from '../resumes/css-sanitizer'
import { renderStandaloneResumeHtml } from '../resumes/renderer'
import { normalizeThemeTokens } from '../resumes/themes'
import {
  buildPermanentAssetKey,
  type AssetCategory,
  type StorageAdapter,
} from '../storage/index'
import {
  resolveExtension,
  validateDeclaredMime,
  verifyMagicBytes,
} from '../storage/assets'
import {
  assertSafeZipEntryPath,
  MAX_COMPRESSION_RATIO,
  MAX_DATA_JSON_BYTES,
  MAX_SINGLE_BLOB_BYTES,
  MAX_TOTAL_UNCOMPRESSED_BYTES,
  MAX_ZIP_ENTRIES,
} from './zip-range'

export const SNAPSHOT_FORMAT_VERSION = 1

export const ASSET_CATEGORIES = [
  'recording',
  'resume_pdf',
  'snapshot_pdf',
  'profile_photo',
  'comm_attachment',
  'assessment_attachment',
] as const

const AI_NOTE_CATEGORIES = [
  'project_detail',
  'metrics',
  'confidentiality',
  'preference',
  'other',
] as const

const RESUME_SOURCE_TYPES = ['markdown', 'uploaded_pdf'] as const
const EXTRACTION_STATUSES = ['ok', 'low_text_warning', 'empty_or_scanned', 'failed'] as const
const TEXT_SOURCES = ['extracted', 'manual_override'] as const
const ARTIFACT_ORIGINS = [
  'actual_submitted_pdf',
  'master_uploaded_pdf',
  'derived_render_pdf',
] as const
const PREP_SCOPES = ['application', 'company', 'general'] as const
const DIFFICULTIES = ['easy', 'medium', 'hard'] as const
const MASTERIES = ['unseen', 'learning', 'confident', 'mastered'] as const

const uuidSchema = z.string().uuid()
const nullableUuidSchema = z.string().uuid().nullable().optional()
const dateInputSchema = z.union([z.string().min(1), z.date()]).refine(
  (v) => !Number.isNaN((v instanceof Date ? v : new Date(v)).getTime()),
  { message: 'Invalid timestamp' },
)
const nullableDateInputSchema = dateInputSchema.nullable().optional()
const positiveIntSchema = z.coerce.number().int().positive().default(1)

export const manifestAssetSchema = z.object({
  id: uuidSchema,
  category: z.enum(ASSET_CATEGORIES),
  originalName: z.string().min(1).max(260),
  mimeType: z.string().min(1).max(160),
  byteSize: z.number().int().nonnegative().max(MAX_SINGLE_BLOB_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  archivePath: z.string().min(1).max(300),
})

export const manifestSchema = z.object({
  formatVersion: z.number().int().positive(),
  minReaderVersion: z.number().int().positive(),
  appVersion: z.string().min(1),
  sourceUserId: uuidSchema,
  exportedAt: z.string().datetime(),
  metadataOnly: z.boolean().optional(),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  assets: z.array(manifestAssetSchema),
})

const fileAssetRowSchema = z.object({
  id: uuidSchema,
  category: z.enum(ASSET_CATEGORIES),
  originalName: z.string().min(1).max(260),
  mimeType: z.string().min(1).max(160),
  byteSize: z.coerce.number().int().nonnegative(),
  sha256: z.string().nullable().optional(),
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const userProfileRowSchema = z.object({
  fullName: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  githubUrl: z.string().nullable().optional(),
  websiteUrl: z.string().nullable().optional(),
  educationSummary: z.string().nullable().optional(),
  honorsSummary: z.string().nullable().optional(),
  photoAssetId: nullableUuidSchema,
  timezone: z.string().optional(),
  extraJson: z.record(z.string(), z.unknown()).optional(),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const aiContextNoteRowSchema = z.object({
  id: uuidSchema,
  title: z.string().min(1),
  category: z.enum(AI_NOTE_CATEGORIES).default('other'),
  contentMd: z.string(),
  visibleToAgent: z.boolean().default(false),
  sortOrder: z.coerce.number().int().default(0),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const resumeThemeRowSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1),
  isBuiltin: z.boolean().default(false),
  layoutVariant: z.string().default('classic-clean'),
  tokensJson: z.record(z.string(), z.unknown()).optional(),
  scopedCss: z.string().nullable().optional(),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const resumeRowSchema = z.object({
  id: uuidSchema,
  title: z.string().min(1),
  sourceType: z.enum(RESUME_SOURCE_TYPES),
  markdownContent: z.string().nullable().optional(),
  intents: z.array(z.string()).default([]),
  themeId: nullableUuidSchema,
  pdfAssetId: nullableUuidSchema,
  extractedText: z.string().nullable().optional(),
  extractionStatus: z.enum(EXTRACTION_STATUSES).nullable().optional(),
  textSource: z.enum(TEXT_SOURCES).nullable().optional(),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const companyRowSchema = z.object({
  id: uuidSchema,
  name: z.string().min(1),
  industry: z.string().nullable().optional(),
  size: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
  tags: z.array(z.string()).default([]),
  notesMd: z.string().default(''),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const applicationRowSchema = z.object({
  id: uuidSchema,
  companyId: uuidSchema,
  roleTitle: z.string().min(1),
  status: z.enum(APPLICATION_STATUSES).default('saved'),
  channel: z.string().nullable().optional(),
  salaryRange: z.string().nullable().optional(),
  appliedAt: nullableDateInputSchema,
  jdRawMd: z.string().default(''),
  jdStructuredJson: z.record(z.string(), z.unknown()).default({}),
  notesMd: z.string().default(''),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const applicationStatusEventRowSchema = z.object({
  id: uuidSchema,
  applicationId: uuidSchema,
  fromStatus: z.enum(APPLICATION_STATUSES).nullable().optional(),
  toStatus: z.enum(APPLICATION_STATUSES),
  note: z.string().nullable().optional(),
  occurredAt: dateInputSchema,
  createdAt: dateInputSchema,
})

const resumeSnapshotRowSchema = z.object({
  id: uuidSchema,
  applicationId: uuidSchema,
  sourceResumeId: nullableUuidSchema,
  supersedesSnapshotId: nullableUuidSchema,
  sourceType: z.enum(RESUME_SOURCE_TYPES),
  label: z.string().min(1),
  intentSelected: z.string().nullable().optional(),
  markdownSnapshot: z.string().nullable().optional(),
  themeSnapshotJson: z.record(z.string(), z.unknown()).nullable().optional(),
  htmlSnapshot: z.string().nullable().optional(),
  extractedTextSnapshot: z.string().nullable().optional(),
  extractionStatus: z.enum(EXTRACTION_STATUSES).nullable().optional(),
  textSource: z.enum(TEXT_SOURCES).nullable().optional(),
  isActive: z.boolean().default(true),
  correctionReason: z.string().nullable().optional(),
  createdAt: dateInputSchema,
})

const resumeSnapshotArtifactRowSchema = z.object({
  id: uuidSchema,
  snapshotId: uuidSchema,
  assetId: uuidSchema,
  artifactOrigin: z.enum(ARTIFACT_ORIGINS),
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  rendererMetaJson: z.record(z.string(), z.unknown()).default({}),
  userVerified: z.boolean().default(false),
  isCurrent: z.boolean().default(true),
  createdAt: dateInputSchema,
})

const communicationRowSchema = z.object({
  id: uuidSchema,
  applicationId: uuidSchema,
  occurredAt: dateInputSchema,
  channel: z.string().default('other'),
  contactRole: z.string().nullable().optional(),
  contactName: z.string().nullable().optional(),
  summaryMd: z.string().default(''),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const communicationAssetRowSchema = z.object({
  communicationId: uuidSchema,
  assetId: uuidSchema,
  createdAt: dateInputSchema,
})

const assessmentRowSchema = z.object({
  id: uuidSchema,
  applicationId: uuidSchema,
  kind: z.string().default('online_test'),
  platform: z.string().nullable().optional(),
  takenAt: nullableDateInputSchema,
  promptMd: z.string().default(''),
  submissionMd: z.string().default(''),
  repoUrl: z.string().nullable().optional(),
  reviewMd: z.string().default(''),
  outcome: z.string().nullable().optional(),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const assessmentAssetRowSchema = z.object({
  assessmentId: uuidSchema,
  assetId: uuidSchema,
  createdAt: dateInputSchema,
})

const interviewRowSchema = z.object({
  id: uuidSchema,
  applicationId: uuidSchema,
  roundNumber: z.coerce.number().int().min(1),
  roundName: z.string().min(1),
  scheduledAt: nullableDateInputSchema,
  format: z.string().nullable().optional(),
  interviewerInfo: z.string().nullable().optional(),
  notesMd: z.string().default(''),
  qaItemsJson: z.array(z.unknown()).default([]),
  reflectionMd: z.string().default(''),
  rating: z.coerce.number().int().min(1).max(5).nullable().optional(),
  outcome: z.string().nullable().optional(),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const recordingRowSchema = z.object({
  id: uuidSchema,
  interviewId: nullableUuidSchema,
  assetId: uuidSchema,
  title: z.string().min(1),
  recordedAt: nullableDateInputSchema,
  durationSec: z.coerce.number().int().nonnegative().nullable().optional(),
  transcriptSegmentsJson: z.unknown().nullable().optional(),
  transcriptMd: z.string().default(''),
  transcriptRevision: z.coerce.number().int().nonnegative().default(0),
  aiSummaryMd: z.string().default(''),
  sourceMetaJson: z.record(z.string(), z.unknown()).default({}),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const prepMaterialRowSchema = z.object({
  id: uuidSchema,
  scope: z.enum(PREP_SCOPES),
  applicationId: nullableUuidSchema,
  companyId: nullableUuidSchema,
  title: z.string().min(1),
  kind: z.string().default('guide'),
  contentMd: z.string().default(''),
  generatedByAgent: z.boolean().default(false),
  sourceMetaJson: z.record(z.string(), z.unknown()).default({}),
  tags: z.array(z.string()).default([]),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const questionBankRowSchema = z.object({
  id: uuidSchema,
  questionMd: z.string().min(1),
  answerMd: z.string().default(''),
  followUpsMd: z.string().default(''),
  category: z.string().default('general'),
  tags: z.array(z.string()).default([]),
  difficulty: z.enum(DIFFICULTIES).default('medium'),
  mastery: z.enum(MASTERIES).default('learning'),
  isArchived: z.boolean().default(false),
  version: positiveIntSchema,
  createdAt: dateInputSchema,
  updatedAt: dateInputSchema,
})

const questionOccurrenceRowSchema = z.object({
  id: uuidSchema,
  questionId: uuidSchema,
  companyId: nullableUuidSchema,
  interviewId: nullableUuidSchema,
  assessmentId: nullableUuidSchema,
  occurredAt: dateInputSchema,
  createdAt: dateInputSchema,
})

export const snapshotDataSchema = z.object({
  userProfiles: z.array(userProfileRowSchema).default([]),
  aiContextNotes: z.array(aiContextNoteRowSchema).default([]),
  resumeThemes: z.array(resumeThemeRowSchema).default([]),
  resumes: z.array(resumeRowSchema).default([]),
  companies: z.array(companyRowSchema).default([]),
  applications: z.array(applicationRowSchema).default([]),
  applicationStatusEvents: z.array(applicationStatusEventRowSchema).default([]),
  resumeSnapshots: z.array(resumeSnapshotRowSchema).default([]),
  resumeSnapshotArtifacts: z.array(resumeSnapshotArtifactRowSchema).default([]),
  communications: z.array(communicationRowSchema).default([]),
  communicationAssets: z.array(communicationAssetRowSchema).default([]),
  assessments: z.array(assessmentRowSchema).default([]),
  assessmentAssets: z.array(assessmentAssetRowSchema).default([]),
  interviews: z.array(interviewRowSchema).default([]),
  recordings: z.array(recordingRowSchema).default([]),
  prepMaterials: z.array(prepMaterialRowSchema).default([]),
  questionBank: z.array(questionBankRowSchema).default([]),
  questionOccurrences: z.array(questionOccurrenceRowSchema).default([]),
  fileAssets: z.array(fileAssetRowSchema).default([]),
})

export type SnapshotManifest = z.infer<typeof manifestSchema>
export type SnapshotData = z.infer<typeof snapshotDataSchema>

export type ConflictResolution = 'keep_local' | 'use_backup'

export interface ImportConflictItem {
  key: string
  entity: string
  id: string
  label: string
  localUpdatedAt: string | null
  backupUpdatedAt: string | null
  detail?: string
}

export interface ImportConflictPlan {
  defaultResolution?: ConflictResolution
  overrides?: Record<string, ConflictResolution>
}

export function extractAssetExtension(filename: string, mimeType = 'application/octet-stream'): string {
  return resolveExtension(filename, mimeType)
}

export function toDate(value: unknown): Date {
  if (value instanceof Date) return value
  const d = new Date(String(value))
  if (Number.isNaN(d.getTime())) {
    throw new AppError(400, 'INVALID_SNAPSHOT', `Invalid timestamp value in snapshot: ${String(value)}`)
  }
  return d
}

export function toNullableDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null
  return toDate(value)
}

export function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return String(value)
}

function resolveConflictChoice(
  key: string,
  plan?: ImportConflictPlan,
): ConflictResolution {
  if (plan?.overrides && plan.overrides[key]) {
    return plan.overrides[key]
  }
  return plan?.defaultResolution ?? 'keep_local'
}

/**
 * Validates referential & CHECK-constraint integrity inside `manifest` + `data`
 * during preflight so corrupt/malicious snapshots fail cleanly with 400 INVALID_SNAPSHOT
 * rather than throwing 500 at DB commit time.
 */
export function validateSnapshotIntegrity(
  manifest: SnapshotManifest,
  data: SnapshotData,
): void {
  if (manifest.metadataOnly) {
    throw new AppError(
      400,
      'METADATA_ONLY_NOT_RESTORABLE',
      'Metadata-only backups cannot be imported directly; export a full .daydock.zip package to restore.',
    )
  }

  const manifestAssetIds = new Set<string>()
  for (const a of manifest.assets) {
    assertSafeZipEntryPath(a.archivePath)
    validateDeclaredMime(a.category, a.mimeType)
    if (manifestAssetIds.has(a.id)) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Duplicate asset ID in manifest: ${a.id}`)
    }
    manifestAssetIds.add(a.id)
  }

  for (const fa of data.fileAssets) {
    if (!manifestAssetIds.has(fa.id)) {
      throw new AppError(
        400,
        'INVALID_SNAPSHOT',
        `fileAssets row ${fa.id} is missing from manifest.assets`,
      )
    }
  }

  const themeIds = new Set(data.resumeThemes.map((t) => t.id))
  for (const theme of data.resumeThemes) {
    if (theme.scopedCss && theme.scopedCss.trim().length > 0) {
      sanitizeAndScopeCss(theme.scopedCss)
    }
    normalizeThemeTokens(theme.tokensJson)
  }

  for (const r of data.resumes) {
    if (r.sourceType === 'markdown' && !r.markdownContent) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Markdown resume ${r.id} is missing markdownContent`)
    }
    if (r.sourceType === 'uploaded_pdf' && !r.pdfAssetId) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Uploaded PDF resume ${r.id} is missing pdfAssetId`)
    }
    if (r.themeId && !themeIds.has(r.themeId)) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Resume ${r.id} references unknown themeId ${r.themeId}`)
    }
    if (r.pdfAssetId && !manifestAssetIds.has(r.pdfAssetId)) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Resume ${r.id} references missing pdfAssetId ${r.pdfAssetId}`)
    }
  }

  const companyIds = new Set(data.companies.map((c) => c.id))
  const appIds = new Set(data.applications.map((a) => a.id))
  for (const app of data.applications) {
    if (!companyIds.has(app.companyId)) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Application ${app.id} references missing companyId ${app.companyId}`)
    }
  }

  // Enforce at most one active snapshot per application inside backup
  const activeSnapByApp = new Set<string>()
  for (const snap of data.resumeSnapshots) {
    if (!appIds.has(snap.applicationId)) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Snapshot ${snap.id} references missing applicationId`)
    }
    if (snap.isActive) {
      if (activeSnapByApp.has(snap.applicationId)) {
        throw new AppError(
          400,
          'INVALID_SNAPSHOT',
          `Backup contains multiple active resumeSnapshots for application ${snap.applicationId}`,
        )
      }
      activeSnapByApp.add(snap.applicationId)
    }
  }
  sortResumeSnapshotsTopologically(data.resumeSnapshots)

  const snapIds = new Set(data.resumeSnapshots.map((s) => s.id))
  const currentArtBySnap = new Set<string>()
  for (const art of data.resumeSnapshotArtifacts) {
    if (!snapIds.has(art.snapshotId) || !manifestAssetIds.has(art.assetId)) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Snapshot artifact ${art.id} has dangling FK reference`)
    }
    if (art.isCurrent) {
      if (currentArtBySnap.has(art.snapshotId)) {
        throw new AppError(
          400,
          'INVALID_SNAPSHOT',
          `Backup contains multiple current artifacts for snapshot ${art.snapshotId}`,
        )
      }
      currentArtBySnap.add(art.snapshotId)
    }
  }

  // Enforce active interview (applicationId, roundNumber) uniqueness inside backup
  const activeRoundKeys = new Set<string>()
  for (const iv of data.interviews) {
    if (!appIds.has(iv.applicationId)) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Interview ${iv.id} references missing applicationId`)
    }
    if (!iv.isArchived) {
      const k = `${iv.applicationId}:${iv.roundNumber}`
      if (activeRoundKeys.has(k)) {
        throw new AppError(
          400,
          'INVALID_SNAPSHOT',
          `Backup contains duplicate active interview round ${iv.roundNumber} for application ${iv.applicationId}`,
        )
      }
      activeRoundKeys.add(k)
    }
  }

  for (const prep of data.prepMaterials) {
    const valid =
      (prep.scope === 'application' && Boolean(prep.applicationId)) ||
      (prep.scope === 'company' && Boolean(prep.companyId) && !prep.applicationId) ||
      (prep.scope === 'general' && !prep.applicationId && !prep.companyId)
    if (!valid) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Prep material ${prep.id} violates scope constraint`)
    }
  }

  for (const occ of data.questionOccurrences) {
    const valid =
      (Boolean(occ.interviewId) && !occ.assessmentId) ||
      (Boolean(occ.assessmentId) && !occ.interviewId) ||
      (Boolean(occ.companyId) && !occ.interviewId && !occ.assessmentId)
    if (!valid) {
      throw new AppError(400, 'INVALID_SNAPSHOT', `Question occurrence ${occ.id} violates source constraint`)
    }
  }
}

/**
 * Ensures NO UUID in `data` collides with a primary key owned by another tenant.
 * Prevents silent drops, composite FK 500 crashes, and orphaned blobs in multi-account deployments.
 */
export async function assertNoForeignTenantPkCollisions(
  db: AppDb,
  targetUserId: string,
  data: SnapshotData,
): Promise<void> {
  const checks: Array<{
    name: string
    ids: string[]
    query: (ids: string[]) => Promise<Array<{ id: string }>>
  }> = [
    {
      name: 'fileAssets',
      ids: data.fileAssets.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: fileAssets.id })
          .from(fileAssets)
          .where(and(inArray(fileAssets.id, ids), ne(fileAssets.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'aiContextNotes',
      ids: data.aiContextNotes.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: aiContextNotes.id })
          .from(aiContextNotes)
          .where(and(inArray(aiContextNotes.id, ids), ne(aiContextNotes.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'resumeThemes',
      ids: data.resumeThemes.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: resumeThemes.id })
          .from(resumeThemes)
          .where(and(inArray(resumeThemes.id, ids), ne(resumeThemes.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'resumes',
      ids: data.resumes.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: resumes.id })
          .from(resumes)
          .where(and(inArray(resumes.id, ids), ne(resumes.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'companies',
      ids: data.companies.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: companies.id })
          .from(companies)
          .where(and(inArray(companies.id, ids), ne(companies.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'applications',
      ids: data.applications.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: applications.id })
          .from(applications)
          .where(and(inArray(applications.id, ids), ne(applications.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'applicationStatusEvents',
      ids: data.applicationStatusEvents.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: applicationStatusEvents.id })
          .from(applicationStatusEvents)
          .where(
            and(
              inArray(applicationStatusEvents.id, ids),
              ne(applicationStatusEvents.userId, targetUserId),
            ),
          )
          .limit(1),
    },
    {
      name: 'resumeSnapshots',
      ids: data.resumeSnapshots.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: resumeSnapshots.id })
          .from(resumeSnapshots)
          .where(and(inArray(resumeSnapshots.id, ids), ne(resumeSnapshots.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'resumeSnapshotArtifacts',
      ids: data.resumeSnapshotArtifacts.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: resumeSnapshotArtifacts.id })
          .from(resumeSnapshotArtifacts)
          .where(
            and(
              inArray(resumeSnapshotArtifacts.id, ids),
              ne(resumeSnapshotArtifacts.userId, targetUserId),
            ),
          )
          .limit(1),
    },
    {
      name: 'communications',
      ids: data.communications.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: communications.id })
          .from(communications)
          .where(and(inArray(communications.id, ids), ne(communications.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'assessments',
      ids: data.assessments.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: assessments.id })
          .from(assessments)
          .where(and(inArray(assessments.id, ids), ne(assessments.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'interviews',
      ids: data.interviews.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: interviews.id })
          .from(interviews)
          .where(and(inArray(interviews.id, ids), ne(interviews.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'recordings',
      ids: data.recordings.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: recordings.id })
          .from(recordings)
          .where(and(inArray(recordings.id, ids), ne(recordings.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'prepMaterials',
      ids: data.prepMaterials.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: prepMaterials.id })
          .from(prepMaterials)
          .where(and(inArray(prepMaterials.id, ids), ne(prepMaterials.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'questionBank',
      ids: data.questionBank.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: questionBank.id })
          .from(questionBank)
          .where(and(inArray(questionBank.id, ids), ne(questionBank.userId, targetUserId)))
          .limit(1),
    },
    {
      name: 'questionOccurrences',
      ids: data.questionOccurrences.map((r) => r.id),
      query: (ids) =>
        db
          .select({ id: questionOccurrences.id })
          .from(questionOccurrences)
          .where(
            and(
              inArray(questionOccurrences.id, ids),
              ne(questionOccurrences.userId, targetUserId),
            ),
          )
          .limit(1),
    },
  ]

  for (const check of checks) {
    if (check.ids.length === 0) continue
    // Chunk IN queries to stay safely below PG parameter limits
    for (let i = 0; i < check.ids.length; i += 500) {
      const slice = check.ids.slice(i, i + 500)
      const hit = await check.query(slice)
      if (hit.length > 0) {
        throw new AppError(
          409,
          'CROSS_TENANT_ID_CONFLICT',
          `Record ID collision detected in ${check.name} with another workspace account`,
        )
      }
    }
  }
}

function sortResumeSnapshotsTopologically(
  rows: SnapshotData['resumeSnapshots'],
): SnapshotData['resumeSnapshots'] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const state = new Map<string, 'visiting' | 'visited'>()
  const sorted: SnapshotData['resumeSnapshots'] = []

  const visit = (id: string) => {
    const cur = state.get(id)
    if (cur === 'visited') return
    if (cur === 'visiting') {
      throw new AppError(
        400,
        'INVALID_SNAPSHOT',
        'Cyclic supersedesSnapshotId reference detected in resumeSnapshots',
      )
    }
    const row = byId.get(id)
    if (!row) return
    state.set(id, 'visiting')
    const parentId = toNullableString(row.supersedesSnapshotId)
    if (parentId && byId.has(parentId)) {
      visit(parentId)
    }
    state.set(id, 'visited')
    sorted.push(row)
  }

  for (const row of rows) {
    visit(row.id)
  }

  return sorted
}

export function renderSafeSnapshotHtml(row: SnapshotData['resumeSnapshots'][number]): string | null {
  if (row.sourceType !== 'markdown' || !row.markdownSnapshot) {
    return null
  }
  const themeJson = row.themeSnapshotJson ?? {}
  const rawTokens =
    themeJson && typeof themeJson === 'object' && 'tokens' in themeJson
      ? (themeJson as { tokens?: unknown }).tokens
      : themeJson
  let safeCss = ''
  if (themeJson && typeof themeJson === 'object' && typeof themeJson.scopedCss === 'string' && themeJson.scopedCss.trim()) {
    try {
      safeCss = sanitizeAndScopeCss(themeJson.scopedCss).css
    } catch {
      safeCss = ''
    }
  }
  return renderStandaloneResumeHtml(row.markdownSnapshot, {
    title: row.label,
    tokens: normalizeThemeTokens(rawTokens),
    scopedCss: safeCss,
    selectedIntent: row.intentSelected ?? null,
  }).html
}

/**
 * Reads all 19 business tables inside a single REPEATABLE READ READ ONLY transaction
 * so metadata and referenced file assets are point-in-time consistent.
 * Auth/session/token/oauth/idempotency/audit/import tables are strictly excluded.
 */
export async function readExportSnapshotData(db: AppDb, actor: ActorContext) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`)

    const [
      profileRows,
      contextRows,
      themeRows,
      resumeRows,
      companyRows,
      applicationRows,
      statusEventRows,
      snapshotRows,
      snapshotArtifactRows,
      commRows,
      commAssetRows,
      assessmentRows,
      assessmentAssetRows,
      interviewRows,
      recordingRows,
      prepRows,
      questionRows,
      questionOccurrenceRows,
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
      tx.select().from(resumeSnapshots).where(eq(resumeSnapshots.userId, actor.userId)),
      tx
        .select()
        .from(resumeSnapshotArtifacts)
        .where(eq(resumeSnapshotArtifacts.userId, actor.userId)),
      tx.select().from(communications).where(eq(communications.userId, actor.userId)),
      tx.select().from(communicationAssets).where(eq(communicationAssets.userId, actor.userId)),
      tx.select().from(assessments).where(eq(assessments.userId, actor.userId)),
      tx.select().from(assessmentAssets).where(eq(assessmentAssets.userId, actor.userId)),
      tx.select().from(interviews).where(eq(interviews.userId, actor.userId)),
      tx.select().from(recordings).where(eq(recordings.userId, actor.userId)),
      tx.select().from(prepMaterials).where(eq(prepMaterials.userId, actor.userId)),
      tx.select().from(questionBank).where(eq(questionBank.userId, actor.userId)),
      tx.select().from(questionOccurrences).where(eq(questionOccurrences.userId, actor.userId)),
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
      resumeSnapshots: snapshotRows,
      resumeSnapshotArtifacts: snapshotArtifactRows,
      communications: commRows,
      communicationAssets: commAssetRows,
      assessments: assessmentRows,
      assessmentAssets: assessmentAssetRows,
      interviews: interviewRows,
      recordings: recordingRows,
      prepMaterials: prepRows,
      questionBank: questionRows,
      questionOccurrences: questionOccurrenceRows,
      fileAssets: assetRows,
    }
  })
}

export type ExportSnapshotRawData = Awaited<ReturnType<typeof readExportSnapshotData>>

function buildCounts(data: ExportSnapshotRawData, assetCount: number): Record<string, number> {
  return {
    userProfiles: data.userProfiles.length,
    aiContextNotes: data.aiContextNotes.length,
    resumeThemes: data.resumeThemes.length,
    resumes: data.resumes.length,
    companies: data.companies.length,
    applications: data.applications.length,
    applicationStatusEvents: data.applicationStatusEvents.length,
    resumeSnapshots: data.resumeSnapshots.length,
    resumeSnapshotArtifacts: data.resumeSnapshotArtifacts.length,
    communications: data.communications.length,
    communicationAssets: data.communicationAssets.length,
    assessments: data.assessments.length,
    assessmentAssets: data.assessmentAssets.length,
    interviews: data.interviews.length,
    recordings: data.recordings.length,
    prepMaterials: data.prepMaterials.length,
    questionBank: data.questionBank.length,
    questionOccurrences: data.questionOccurrences.length,
    fileAssets: assetCount,
  }
}

export async function buildClientStreamExportPlan(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  options: { metadataOnly?: boolean } = {},
) {
  const env = readCoreEnv()
  const snapshotData = await readExportSnapshotData(db, actor)
  const manifestAssets: SnapshotManifest['assets'] = []
  const assetDownloads: Array<{
    id: string
    archivePath: string
    byteSize: number
    sha256: string
    downloadUrl: string
  }> = []

  let totalAssetBytes = 0

  for (const asset of snapshotData.fileAssets) {
    const ext = extractAssetExtension(asset.originalName, asset.mimeType)
    const archivePath = `blobs/${asset.id}.${ext}`
    const sha =
      asset.sha256 && /^[0-9a-f]{64}$/i.test(asset.sha256)
        ? asset.sha256
        : sha256Hex(await storage.getBuffer(asset.storageKey))

    manifestAssets.push({
      id: asset.id,
      category: asset.category as AssetCategory,
      originalName: asset.originalName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      sha256: sha,
      archivePath,
    })

    if (!options.metadataOnly) {
      totalAssetBytes += asset.byteSize
      const downloadUrl =
        storage.driver === 'r2'
          ? await storage.presignGet(asset.storageKey, {
              expiresInSeconds: 900,
              disposition: 'attachment',
              filename: `${asset.id}.${ext}`,
            })
          : `/api/assets/${asset.id}/stream?download=1`

      assetDownloads.push({
        id: asset.id,
        archivePath,
        byteSize: asset.byteSize,
        sha256: sha,
        downloadUrl,
      })
    }
  }

  const manifest: SnapshotManifest = {
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    minReaderVersion: 1,
    appVersion: '0.1.0',
    sourceUserId: actor.userId,
    exportedAt: new Date().toISOString(),
    ...(options.metadataOnly ? { metadataOnly: true } : {}),
    counts: buildCounts(snapshotData, manifestAssets.length),
    assets: manifestAssets,
  }

  const dataJsonText = JSON.stringify(snapshotData)
  const estimatedTotalBytes = Buffer.byteLength(dataJsonText, 'utf8') + totalAssetBytes
  const thresholdBytes = env.EXPORT_CLIENT_STREAM_THRESHOLD_MB * 1024 * 1024
  const cloudSyncCapBytes = 3_500_000
  const recommendClientStreaming =
    storage.driver === 'r2'
      ? estimatedTotalBytes > cloudSyncCapBytes || estimatedTotalBytes > thresholdBytes
      : estimatedTotalBytes > thresholdBytes

  return {
    manifest,
    data: snapshotData,
    assetDownloads,
    estimatedTotalBytes,
    thresholdBytes,
    storageDriver: storage.driver,
    recommendClientStreaming,
  }
}

export async function exportSystemSnapshot(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
): Promise<{ zipBytes: Uint8Array; manifest: SnapshotManifest }> {
  const snapshotData = await readExportSnapshotData(db, actor)

  const zipFiles: Zippable = {}
  const manifestAssets: SnapshotManifest['assets'] = []

  for (const asset of snapshotData.fileAssets) {
    const buf = await storage.getBuffer(asset.storageKey)
    const computedSha = sha256Hex(buf)
    const ext = extractAssetExtension(asset.originalName, asset.mimeType)
    const archivePath = `blobs/${asset.id}.${ext}`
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
    counts: buildCounts(snapshotData, manifestAssets.length),
    assets: manifestAssets,
  }

  const encoder = new TextEncoder()
  zipFiles['manifest.json'] = [encoder.encode(JSON.stringify(manifest, null, 2)), { level: 6 }]
  zipFiles['data.json'] = [encoder.encode(JSON.stringify(snapshotData)), { level: 6 }]

  const zipBytes = zipSync(zipFiles)
  return { zipBytes, manifest }
}

/**
 * Streaming `.daydock.zip` archive generator for HTTP downloads.
 * Reads binary assets sequentially one-by-one into `archiver` (never pre-buffering all blobs in RAM).
 */
export async function createSystemSnapshotStream(
  db: AppDb,
  storage: StorageAdapter,
  actor: ActorContext,
  options: { metadataOnly?: boolean } = {},
): Promise<{
  stream: ReadableStream<Uint8Array>
  manifest: SnapshotManifest
  filename: string
}> {
  const snapshotData = await readExportSnapshotData(db, actor)
  const manifestAssets: SnapshotManifest['assets'] = []
  const assetsToStream: Array<{ storageKey: string; archivePath: string }> = []
  let estimatedBytes = Buffer.byteLength(JSON.stringify(snapshotData), 'utf8')

  for (const asset of snapshotData.fileAssets) {
    const ext = extractAssetExtension(asset.originalName, asset.mimeType)
    const archivePath = `blobs/${asset.id}.${ext}`
    const sha =
      asset.sha256 && /^[0-9a-f]{64}$/i.test(asset.sha256) ? asset.sha256 : '0'.repeat(64)
    manifestAssets.push({
      id: asset.id,
      category: asset.category as AssetCategory,
      originalName: asset.originalName,
      mimeType: asset.mimeType,
      byteSize: asset.byteSize,
      sha256: sha,
      archivePath,
    })
    if (!options.metadataOnly) {
      estimatedBytes += asset.byteSize
      assetsToStream.push({ storageKey: asset.storageKey, archivePath })
    }
  }

  if (storage.driver === 'r2' && estimatedBytes > 4_000_000) {
    throw new AppError(
      413,
      'USE_CLIENT_STREAMING',
      'Archive exceeds cloud synchronous response limit; use ?mode=plan with browser streaming.',
    )
  }

  const manifest: SnapshotManifest = {
    formatVersion: SNAPSHOT_FORMAT_VERSION,
    minReaderVersion: 1,
    appVersion: '0.1.0',
    sourceUserId: actor.userId,
    exportedAt: new Date().toISOString(),
    ...(options.metadataOnly ? { metadataOnly: true } : {}),
    counts: buildCounts(snapshotData, manifestAssets.length),
    assets: manifestAssets,
  }

  let closed = false
  const passThrough = new PassThrough()
  const archive = archiver('zip', { zlib: { level: 6 } })
  archive.on('error', (err) => {
    if (!closed) {
      passThrough.destroy(err)
    }
  })
  archive.pipe(passThrough)
  const webStream = new ReadableStream<Uint8Array>({
    start(controller) {
      passThrough.on('data', (chunk: Buffer) => {
        if (!closed) {
          controller.enqueue(new Uint8Array(chunk))
        }
      })
      passThrough.on('end', () => {
        if (!closed) {
          closed = true
          controller.close()
        }
      })
      passThrough.on('error', (err) => {
        if (!closed) {
          closed = true
          controller.error(err)
        }
      })
    },
    cancel() {
      closed = true
      passThrough.removeAllListeners()
      passThrough.on('error', () => {})
      archive.abort()
      passThrough.destroy()
    },
  })

  // Pump entries sequentially so at most ONE blob is in memory at any instant
  void (async () => {
    try {
      if (closed) return
      archive.append(JSON.stringify(manifest, null, 2), { name: 'manifest.json' })
      archive.append(JSON.stringify(snapshotData), { name: 'data.json' })
      for (const item of assetsToStream) {
        if (closed) return
        const buf = await storage.getBuffer(item.storageKey)
        if (closed) return
        archive.append(buf, { name: item.archivePath, store: true })
      }
      if (!closed) {
        await archive.finalize()
      }
    } catch (err) {
      if (!closed) {
        passThrough.destroy(err as Error)
      }
    }
  })()

  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '')
  const suffix = options.metadataOnly ? 'metadata-only.daydock.zip' : 'daydock.zip'
  return {
    stream: webStream,
    manifest,
    filename: `DayDock-Backup-${dateTag}.${suffix}`,
  }
}

export function profileHasUserData(profile: typeof userProfiles.$inferSelect | undefined): boolean {
  if (!profile) return false
  return Boolean(
    profile.fullName ||
      profile.phone ||
      profile.email ||
      profile.githubUrl ||
      profile.websiteUrl ||
      profile.educationSummary ||
      profile.honorsSummary ||
      profile.photoAssetId,
  )
}

/**
 * Inspects target DB and detects all record ID, profile, active-interview-round,
 * active-snapshot, and ready-asset-checksum conflicts (never silent overwrite).
 */
export async function detectImportConflicts(
  db: AppDb,
  targetUserId: string,
  manifest: SnapshotManifest,
  data: SnapshotData,
): Promise<ImportConflictItem[]> {
  const conflicts: ImportConflictItem[] = []
  const seenKeys = new Set<string>()
  const addConflict = (item: ImportConflictItem) => {
    if (seenKeys.has(item.key)) return
    seenKeys.add(item.key)
    conflicts.push(item)
  }

  const [
    localProfiles,
    localNotes,
    localThemes,
    localResumes,
    localCompanies,
    localApps,
    localSnapshots,
    localComms,
    localAssessments,
    localInterviews,
    localRecordings,
    localPreps,
    localQuestions,
    localAssets,
  ] = await Promise.all([
    db.select().from(userProfiles).where(eq(userProfiles.userId, targetUserId)),
    db
      .select({ id: aiContextNotes.id, title: aiContextNotes.title, updatedAt: aiContextNotes.updatedAt })
      .from(aiContextNotes)
      .where(eq(aiContextNotes.userId, targetUserId)),
    db
      .select({ id: resumeThemes.id, name: resumeThemes.name, updatedAt: resumeThemes.updatedAt })
      .from(resumeThemes)
      .where(eq(resumeThemes.userId, targetUserId)),
    db
      .select({ id: resumes.id, title: resumes.title, updatedAt: resumes.updatedAt })
      .from(resumes)
      .where(eq(resumes.userId, targetUserId)),
    db
      .select({ id: companies.id, name: companies.name, updatedAt: companies.updatedAt })
      .from(companies)
      .where(eq(companies.userId, targetUserId)),
    db
      .select({ id: applications.id, roleTitle: applications.roleTitle, updatedAt: applications.updatedAt })
      .from(applications)
      .where(eq(applications.userId, targetUserId)),
    db
      .select({
        id: resumeSnapshots.id,
        applicationId: resumeSnapshots.applicationId,
        label: resumeSnapshots.label,
        isActive: resumeSnapshots.isActive,
        createdAt: resumeSnapshots.createdAt,
      })
      .from(resumeSnapshots)
      .where(eq(resumeSnapshots.userId, targetUserId)),
    db
      .select({ id: communications.id, channel: communications.channel, updatedAt: communications.updatedAt })
      .from(communications)
      .where(eq(communications.userId, targetUserId)),
    db
      .select({ id: assessments.id, kind: assessments.kind, updatedAt: assessments.updatedAt })
      .from(assessments)
      .where(eq(assessments.userId, targetUserId)),
    db
      .select({
        id: interviews.id,
        applicationId: interviews.applicationId,
        roundNumber: interviews.roundNumber,
        roundName: interviews.roundName,
        isArchived: interviews.isArchived,
        updatedAt: interviews.updatedAt,
      })
      .from(interviews)
      .where(eq(interviews.userId, targetUserId)),
    db
      .select({ id: recordings.id, title: recordings.title, updatedAt: recordings.updatedAt })
      .from(recordings)
      .where(eq(recordings.userId, targetUserId)),
    db
      .select({ id: prepMaterials.id, title: prepMaterials.title, updatedAt: prepMaterials.updatedAt })
      .from(prepMaterials)
      .where(eq(prepMaterials.userId, targetUserId)),
    db
      .select({ id: questionBank.id, questionMd: questionBank.questionMd, updatedAt: questionBank.updatedAt })
      .from(questionBank)
      .where(eq(questionBank.userId, targetUserId)),
    db
      .select({
        id: fileAssets.id,
        originalName: fileAssets.originalName,
        sha256: fileAssets.sha256,
        updatedAt: fileAssets.updatedAt,
      })
      .from(fileAssets)
      .where(and(eq(fileAssets.userId, targetUserId), eq(fileAssets.uploadStatus, 'ready'))),
  ])

  const localProfile = localProfiles[0]
  const backupProfile = data.userProfiles[0]
  if (localProfile && backupProfile && profileHasUserData(localProfile)) {
    addConflict({
      key: 'userProfiles:profile',
      entity: 'userProfiles',
      id: 'profile',
      label: `个人资料 (${localProfile.fullName ?? '已填写'})`,
      localUpdatedAt: localProfile.updatedAt.toISOString(),
      backupUpdatedAt: String(backupProfile.updatedAt),
    })
  }

  const checkMap = <T extends { id: string; updatedAt: Date }, B extends { id: string; updatedAt: Date | string }>(
    entity: string,
    localRows: T[],
    backupRows: B[],
    labelFn: (local: T, backup: B) => string,
  ) => {
    const map = new Map(localRows.map((r) => [r.id, r]))
    for (const backup of backupRows) {
      const local = map.get(backup.id)
      if (local) {
        addConflict({
          key: `${entity}:${backup.id}`,
          entity,
          id: backup.id,
          label: labelFn(local, backup),
          localUpdatedAt: local.updatedAt.toISOString(),
          backupUpdatedAt: String(backup.updatedAt),
        })
      }
    }
  }

  checkMap('aiContextNotes', localNotes, data.aiContextNotes, (l) => `AI 背景笔记：${l.title}`)
  checkMap('resumeThemes', localThemes, data.resumeThemes, (l) => `简历主题：${l.name}`)
  checkMap('resumes', localResumes, data.resumes, (l) => `简历母版：${l.title}`)
  checkMap('companies', localCompanies, data.companies, (l) => `公司：${l.name}`)
  checkMap('applications', localApps, data.applications, (l) => `投递岗位：${l.roleTitle}`)
  checkMap('communications', localComms, data.communications, (l) => `沟通记录 (${l.channel})`)
  checkMap('assessments', localAssessments, data.assessments, (l) => `笔试/测评 (${l.kind})`)
  checkMap('interviews', localInterviews, data.interviews, (l) => `面试轮次：第 ${l.roundNumber} 轮 ${l.roundName}`)
  checkMap('recordings', localRecordings, data.recordings, (l) => `录音：${l.title}`)
  checkMap('prepMaterials', localPreps, data.prepMaterials, (l) => `备考资料：${l.title}`)
  checkMap('questionBank', localQuestions, data.questionBank, (l) => `面试题：${l.questionMd.slice(0, 48)}`)

  // Detect active interview (applicationId, roundNumber) unique-index collisions
  const localActiveRoundMap = new Map(
    localInterviews
      .filter((iv) => !iv.isArchived)
      .map((iv) => [`${iv.applicationId}:${iv.roundNumber}`, iv]),
  )
  for (const backupIv of data.interviews) {
    if (backupIv.isArchived) continue
    const colliding = localActiveRoundMap.get(`${backupIv.applicationId}:${backupIv.roundNumber}`)
    if (colliding && colliding.id !== backupIv.id) {
      addConflict({
        key: `interviews:${backupIv.id}`,
        entity: 'interviews',
        id: backupIv.id,
        label: `面试轮次编号冲突：第 ${backupIv.roundNumber} 轮 (${backupIv.roundName})`,
        localUpdatedAt: colliding.updatedAt.toISOString(),
        backupUpdatedAt: String(backupIv.updatedAt),
        detail: `当前工作区已存在同岗位的第 ${backupIv.roundNumber} 轮面试（${colliding.roundName}）`,
      })
    }
  }

  // Detect active resume_snapshot per-application conflicts
  const localActiveSnapByApp = new Map(
    localSnapshots.filter((s) => s.isActive).map((s) => [s.applicationId, s]),
  )
  for (const backupSnap of data.resumeSnapshots) {
    if (!backupSnap.isActive) continue
    const existingActive = localActiveSnapByApp.get(backupSnap.applicationId)
    if (existingActive && existingActive.id !== backupSnap.id) {
      addConflict({
        key: `resumeSnapshots:${backupSnap.id}`,
        entity: 'resumeSnapshots',
        id: backupSnap.id,
        label: `投递生效简历快照：${backupSnap.label}`,
        localUpdatedAt: existingActive.createdAt.toISOString(),
        backupUpdatedAt: String(backupSnap.createdAt),
        detail: `该投递当前已绑定生效快照「${existingActive.label}」`,
      })
    }
  }

  // Check ready asset SHA-256 mismatch
  const localAssetMap = new Map(localAssets.map((a) => [a.id, a]))
  for (const assetMeta of manifest.assets) {
    const existing = localAssetMap.get(assetMeta.id)
    if (existing && existing.sha256 && existing.sha256.toLowerCase() !== assetMeta.sha256.toLowerCase()) {
      addConflict({
        key: `fileAssets:${assetMeta.id}`,
        entity: 'fileAssets',
        id: assetMeta.id,
        label: `二进制文件：${existing.originalName}`,
        localUpdatedAt: existing.updatedAt.toISOString(),
        backupUpdatedAt: manifest.exportedAt,
        detail: '同名文件 ID 的 SHA-256 校验和与当前工作区不一致',
      })
    }
  }

  return conflicts
}

/**
 * Atomically commits ALL 19 business tables inside a single DB transaction.
 * Callers must have validated manifest/data integrity, checked foreign-tenant PK collisions,
 * and staged & verified all required blobs into permanent storage.
 */
export async function commitSnapshotDataInTransaction(
  db: AppDb,
  targetUserId: string,
  manifest: SnapshotManifest,
  data: SnapshotData,
  remappedStorageKeys: Map<string, string>,
  existingReadyAssetIds: Set<string>,
  options: {
    mode: 'replace' | 'merge'
    conflictPlan?: ImportConflictPlan
  },
): Promise<Record<string, number>> {
  const sortedSnapshots = sortResumeSnapshotsTopologically(data.resumeSnapshots)
  const manifestAssetMap = new Map(manifest.assets.map((a) => [a.id, a]))

  return db.transaction(async (tx) => {
    if (options.mode === 'replace') {
      await tx.delete(questionOccurrences).where(eq(questionOccurrences.userId, targetUserId))
      await tx.delete(questionBank).where(eq(questionBank.userId, targetUserId))
      await tx.delete(prepMaterials).where(eq(prepMaterials.userId, targetUserId))
      await tx.delete(recordings).where(eq(recordings.userId, targetUserId))
      await tx.delete(interviews).where(eq(interviews.userId, targetUserId))
      await tx.delete(assessmentAssets).where(eq(assessmentAssets.userId, targetUserId))
      await tx.delete(assessments).where(eq(assessments.userId, targetUserId))
      await tx.delete(communicationAssets).where(eq(communicationAssets.userId, targetUserId))
      await tx.delete(communications).where(eq(communications.userId, targetUserId))
      await tx
        .delete(resumeSnapshotArtifacts)
        .where(eq(resumeSnapshotArtifacts.userId, targetUserId))
      await tx
        .update(resumeSnapshots)
        .set({ supersedesSnapshotId: null })
        .where(eq(resumeSnapshots.userId, targetUserId))
      await tx.delete(resumeSnapshots).where(eq(resumeSnapshots.userId, targetUserId))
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
      resumeSnapshots: 0,
      resumeSnapshotArtifacts: 0,
      communications: 0,
      communicationAssets: 0,
      assessments: 0,
      assessmentAssets: 0,
      interviews: 0,
      recordings: 0,
      prepMaterials: 0,
      questionBank: 0,
      questionOccurrences: 0,
    }

    const validAssetIds = new Set<string>(
      options.mode === 'replace' ? [] : existingReadyAssetIds,
    )

    // 1. file_assets (derived authoritatively from verified manifest.assets)
    for (const row of data.fileAssets) {
      const id = row.id
      const verifiedMeta = manifestAssetMap.get(id)
      const storageKey = remappedStorageKeys.get(id)
      if (!verifiedMeta || !storageKey) continue

      const choice = resolveConflictChoice(`fileAssets:${id}`, options.conflictPlan)
      const isNonReadyLocal = options.mode === 'merge' && !existingReadyAssetIds.has(id)
      const values = {
        id,
        userId: targetUserId,
        category: verifiedMeta.category,
        storageKey,
        originalName: verifiedMeta.originalName,
        mimeType: verifiedMeta.mimeType,
        byteSize: verifiedMeta.byteSize,
        sha256: verifiedMeta.sha256.toLowerCase(),
        uploadStatus: 'ready',
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }

      const shouldUpdate =
        options.mode === 'merge' && (choice === 'use_backup' || isNonReadyLocal)
      const res = shouldUpdate
        ? await tx
            .insert(fileAssets)
            .values(values)
            .onConflictDoUpdate({
              target: fileAssets.id,
              set: {
                category: values.category,
                storageKey: values.storageKey,
                originalName: values.originalName,
                mimeType: values.mimeType,
                byteSize: values.byteSize,
                sha256: values.sha256,
                uploadStatus: 'ready',
                updatedAt: values.updatedAt,
              },
              where: eq(fileAssets.userId, targetUserId),
            })
            .returning({ id: fileAssets.id })
        : await tx
            .insert(fileAssets)
            .values(values)
            .onConflictDoNothing()
            .returning({ id: fileAssets.id })

      if (res.length > 0 || existingReadyAssetIds.has(id)) {
        validAssetIds.add(id)
      }
      counts.fileAssets! += res.length
    }

    // 2. user_profiles (if fresh workspace pre-created an empty row, update it in merge mode!)
    const existingProfileRow =
      options.mode === 'merge'
        ? (
            await tx
              .select()
              .from(userProfiles)
              .where(eq(userProfiles.userId, targetUserId))
              .limit(1)
          )[0]
        : undefined
    const existingProfileIsEmpty = existingProfileRow && !profileHasUserData(existingProfileRow)

    for (const row of data.userProfiles) {
      const photoAssetId = toNullableString(row.photoAssetId)
      const safePhotoAssetId = photoAssetId && validAssetIds.has(photoAssetId) ? photoAssetId : null
      const choice = resolveConflictChoice('userProfiles:profile', options.conflictPlan)
      const values = {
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
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && (choice === 'use_backup' || existingProfileIsEmpty)
          ? await tx
              .insert(userProfiles)
              .values(values)
              .onConflictDoUpdate({
                target: userProfiles.userId,
                set: {
                  fullName: values.fullName,
                  phone: values.phone,
                  email: values.email,
                  githubUrl: values.githubUrl,
                  websiteUrl: values.websiteUrl,
                  educationSummary: values.educationSummary,
                  honorsSummary: values.honorsSummary,
                  photoAssetId: values.photoAssetId,
                  timezone: values.timezone,
                  extraJson: values.extraJson,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
              })
              .returning({ userId: userProfiles.userId })
          : await tx
              .insert(userProfiles)
              .values(values)
              .onConflictDoNothing()
              .returning({ userId: userProfiles.userId })
      counts.userProfiles! += res.length
    }

    // 3. ai_context_notes
    for (const row of data.aiContextNotes) {
      const choice = resolveConflictChoice(`aiContextNotes:${row.id}`, options.conflictPlan)
      const values = {
        id: row.id,
        userId: targetUserId,
        title: row.title,
        category: row.category,
        contentMd: row.contentMd,
        visibleToAgent: row.visibleToAgent,
        sortOrder: row.sortOrder,
        isArchived: row.isArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(aiContextNotes)
              .values(values)
              .onConflictDoUpdate({
                target: aiContextNotes.id,
                set: {
                  title: values.title,
                  category: values.category,
                  contentMd: values.contentMd,
                  visibleToAgent: values.visibleToAgent,
                  sortOrder: values.sortOrder,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(aiContextNotes.userId, targetUserId),
              })
              .returning({ id: aiContextNotes.id })
          : await tx
              .insert(aiContextNotes)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: aiContextNotes.id })
      counts.aiContextNotes! += res.length
    }

    // 4. resume_themes (re-sanitize scopedCss & normalize tokensJson)
    for (const row of data.resumeThemes) {
      const choice = resolveConflictChoice(`resumeThemes:${row.id}`, options.conflictPlan)
      const safeScopedCss =
        row.scopedCss && row.scopedCss.trim().length > 0
          ? sanitizeAndScopeCss(row.scopedCss).css
          : null
      const safeTokens = normalizeThemeTokens(row.tokensJson)
      const values = {
        id: row.id,
        userId: targetUserId,
        name: row.name,
        isBuiltin: row.isBuiltin,
        layoutVariant: row.layoutVariant,
        tokensJson: safeTokens as unknown as Record<string, unknown>,
        scopedCss: safeScopedCss,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(resumeThemes)
              .values(values)
              .onConflictDoUpdate({
                target: resumeThemes.id,
                set: {
                  name: values.name,
                  isBuiltin: values.isBuiltin,
                  layoutVariant: values.layoutVariant,
                  tokensJson: values.tokensJson,
                  scopedCss: values.scopedCss,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(resumeThemes.userId, targetUserId),
              })
              .returning({ id: resumeThemes.id })
          : await tx
              .insert(resumeThemes)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: resumeThemes.id })
      counts.resumeThemes! += res.length
    }

    // 5. resumes
    for (const row of data.resumes) {
      const choice = resolveConflictChoice(`resumes:${row.id}`, options.conflictPlan)
      const values = {
        id: row.id,
        userId: targetUserId,
        title: row.title,
        sourceType: row.sourceType,
        markdownContent: toNullableString(row.markdownContent),
        intents: row.intents,
        themeId: toNullableString(row.themeId),
        pdfAssetId: toNullableString(row.pdfAssetId),
        extractedText: toNullableString(row.extractedText),
        extractionStatus: toNullableString(row.extractionStatus),
        textSource: toNullableString(row.textSource),
        isArchived: row.isArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(resumes)
              .values(values)
              .onConflictDoUpdate({
                target: resumes.id,
                set: {
                  title: values.title,
                  sourceType: values.sourceType,
                  markdownContent: values.markdownContent,
                  intents: values.intents,
                  themeId: values.themeId,
                  pdfAssetId: values.pdfAssetId,
                  extractedText: values.extractedText,
                  extractionStatus: values.extractionStatus,
                  textSource: values.textSource,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(resumes.userId, targetUserId),
              })
              .returning({ id: resumes.id })
          : await tx
              .insert(resumes)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: resumes.id })
      counts.resumes! += res.length
    }

    // 6. companies
    for (const row of data.companies) {
      const choice = resolveConflictChoice(`companies:${row.id}`, options.conflictPlan)
      const values = {
        id: row.id,
        userId: targetUserId,
        name: row.name,
        industry: toNullableString(row.industry),
        size: toNullableString(row.size),
        city: toNullableString(row.city),
        website: toNullableString(row.website),
        tags: row.tags,
        notesMd: row.notesMd,
        isArchived: row.isArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(companies)
              .values(values)
              .onConflictDoUpdate({
                target: companies.id,
                set: {
                  name: values.name,
                  industry: values.industry,
                  size: values.size,
                  city: values.city,
                  website: values.website,
                  tags: values.tags,
                  notesMd: values.notesMd,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(companies.userId, targetUserId),
              })
              .returning({ id: companies.id })
          : await tx
              .insert(companies)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: companies.id })
      counts.companies! += res.length
    }

    // 7. applications
    for (const row of data.applications) {
      const choice = resolveConflictChoice(`applications:${row.id}`, options.conflictPlan)
      const values = {
        id: row.id,
        userId: targetUserId,
        companyId: row.companyId,
        roleTitle: row.roleTitle,
        status: row.status,
        channel: toNullableString(row.channel),
        salaryRange: toNullableString(row.salaryRange),
        appliedAt: toNullableDate(row.appliedAt),
        jdRawMd: row.jdRawMd,
        jdStructuredJson: row.jdStructuredJson,
        notesMd: row.notesMd,
        isArchived: row.isArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(applications)
              .values(values)
              .onConflictDoUpdate({
                target: applications.id,
                set: {
                  companyId: values.companyId,
                  roleTitle: values.roleTitle,
                  status: values.status,
                  channel: values.channel,
                  salaryRange: values.salaryRange,
                  appliedAt: values.appliedAt,
                  jdRawMd: values.jdRawMd,
                  jdStructuredJson: values.jdStructuredJson,
                  notesMd: values.notesMd,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(applications.userId, targetUserId),
              })
              .returning({ id: applications.id })
          : await tx
              .insert(applications)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: applications.id })
      counts.applications! += res.length
    }

    // 8. application_status_events
    for (const row of data.applicationStatusEvents) {
      const res = await tx
        .insert(applicationStatusEvents)
        .values({
          id: row.id,
          userId: targetUserId,
          applicationId: row.applicationId,
          fromStatus: toNullableString(row.fromStatus),
          toStatus: row.toStatus,
          note: toNullableString(row.note),
          occurredAt: toDate(row.occurredAt),
          createdAt: toDate(row.createdAt),
        })
        .onConflictDoNothing()
        .returning({ id: applicationStatusEvents.id })
      counts.applicationStatusEvents! += res.length
    }

    // 9. resume_snapshots (re-render safe htmlSnapshot; never wipe existing active snapshot!)
    const existingResumeIds = new Set(
      (
        await tx
          .select({ id: resumes.id })
          .from(resumes)
          .where(eq(resumes.userId, targetUserId))
      ).map((r) => r.id),
    )

    for (const row of sortedSnapshots) {
      const safeSourceResumeId =
        row.sourceResumeId && existingResumeIds.has(row.sourceResumeId)
          ? row.sourceResumeId
          : null
      let isActive = row.isActive

      if (options.mode === 'merge') {
        const existingSame = await tx
          .select({ id: resumeSnapshots.id, isActive: resumeSnapshots.isActive })
          .from(resumeSnapshots)
          .where(and(eq(resumeSnapshots.userId, targetUserId), eq(resumeSnapshots.id, row.id)))
          .limit(1)

        if (existingSame[0]) {
          // Immutable row already exists locally; only activate if explicitly chosen AND another snapshot is active
          if (isActive && !existingSame[0].isActive) {
            const snapChoice =
              options.conflictPlan?.overrides?.[`resumeSnapshots:${row.id}`] ??
              options.conflictPlan?.overrides?.[`applications:${row.applicationId}`] ??
              options.conflictPlan?.defaultResolution ??
              'keep_local'
            if (snapChoice === 'use_backup') {
              await tx
                .update(resumeSnapshots)
                .set({ isActive: false })
                .where(
                  and(
                    eq(resumeSnapshots.userId, targetUserId),
                    eq(resumeSnapshots.applicationId, row.applicationId),
                    eq(resumeSnapshots.isActive, true),
                  ),
                )
              await tx
                .update(resumeSnapshots)
                .set({ isActive: true })
                .where(
                  and(eq(resumeSnapshots.userId, targetUserId), eq(resumeSnapshots.id, row.id)),
                )
            }
          }
          continue
        }

        if (isActive) {
          const existingActive = await tx
            .select({ id: resumeSnapshots.id })
            .from(resumeSnapshots)
            .where(
              and(
                eq(resumeSnapshots.userId, targetUserId),
                eq(resumeSnapshots.applicationId, row.applicationId),
                eq(resumeSnapshots.isActive, true),
              ),
            )
            .limit(1)
          if (existingActive[0] && existingActive[0].id !== row.id) {
            const snapChoice =
              options.conflictPlan?.overrides?.[`resumeSnapshots:${row.id}`] ??
              options.conflictPlan?.overrides?.[`applications:${row.applicationId}`] ??
              options.conflictPlan?.defaultResolution ??
              'keep_local'
            if (snapChoice === 'use_backup') {
              await tx
                .update(resumeSnapshots)
                .set({ isActive: false })
                .where(
                  and(
                    eq(resumeSnapshots.userId, targetUserId),
                    eq(resumeSnapshots.id, existingActive[0].id),
                  ),
                )
            } else {
              isActive = false
            }
          }
        }
      }

      const safeHtmlSnapshot = renderSafeSnapshotHtml(row)
      const res = await tx
        .insert(resumeSnapshots)
        .values({
          id: row.id,
          userId: targetUserId,
          applicationId: row.applicationId,
          sourceResumeId: safeSourceResumeId,
          supersedesSnapshotId: toNullableString(row.supersedesSnapshotId),
          sourceType: row.sourceType,
          label: row.label,
          intentSelected: toNullableString(row.intentSelected),
          markdownSnapshot: toNullableString(row.markdownSnapshot),
          themeSnapshotJson: row.themeSnapshotJson ?? null,
          htmlSnapshot: safeHtmlSnapshot,
          extractedTextSnapshot: toNullableString(row.extractedTextSnapshot),
          extractionStatus: toNullableString(row.extractionStatus),
          textSource: toNullableString(row.textSource),
          isActive,
          correctionReason: toNullableString(row.correctionReason),
          createdAt: toDate(row.createdAt),
        })
        .onConflictDoNothing()
        .returning({ id: resumeSnapshots.id })
      counts.resumeSnapshots! += res.length
    }

    // 10. resume_snapshot_artifacts
    for (const row of data.resumeSnapshotArtifacts) {
      let isCurrent = row.isCurrent
      if (options.mode === 'merge' && isCurrent) {
        const existingCurrent = await tx
          .select({ id: resumeSnapshotArtifacts.id })
          .from(resumeSnapshotArtifacts)
          .where(
            and(
              eq(resumeSnapshotArtifacts.userId, targetUserId),
              eq(resumeSnapshotArtifacts.snapshotId, row.snapshotId),
              eq(resumeSnapshotArtifacts.isCurrent, true),
            ),
          )
          .limit(1)
        if (existingCurrent[0] && existingCurrent[0].id !== row.id) {
          isCurrent = false
        }
      }

      const res = await tx
        .insert(resumeSnapshotArtifacts)
        .values({
          id: row.id,
          userId: targetUserId,
          snapshotId: row.snapshotId,
          assetId: row.assetId,
          artifactOrigin: row.artifactOrigin,
          sha256: row.sha256,
          rendererMetaJson: row.rendererMetaJson,
          userVerified: row.userVerified,
          isCurrent,
          createdAt: toDate(row.createdAt),
        })
        .onConflictDoNothing()
        .returning({ id: resumeSnapshotArtifacts.id })
      counts.resumeSnapshotArtifacts! += res.length
    }

    // 11. communications
    for (const row of data.communications) {
      const choice = resolveConflictChoice(`communications:${row.id}`, options.conflictPlan)
      const values = {
        id: row.id,
        userId: targetUserId,
        applicationId: row.applicationId,
        occurredAt: toDate(row.occurredAt),
        channel: row.channel,
        contactRole: toNullableString(row.contactRole),
        contactName: toNullableString(row.contactName),
        summaryMd: row.summaryMd,
        isArchived: row.isArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(communications)
              .values(values)
              .onConflictDoUpdate({
                target: communications.id,
                set: {
                  occurredAt: values.occurredAt,
                  channel: values.channel,
                  contactRole: values.contactRole,
                  contactName: values.contactName,
                  summaryMd: values.summaryMd,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(communications.userId, targetUserId),
              })
              .returning({ id: communications.id })
          : await tx
              .insert(communications)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: communications.id })
      counts.communications! += res.length
    }

    // 12. communication_assets
    for (const row of data.communicationAssets) {
      const res = await tx
        .insert(communicationAssets)
        .values({
          userId: targetUserId,
          communicationId: row.communicationId,
          assetId: row.assetId,
          createdAt: toDate(row.createdAt),
        })
        .onConflictDoNothing()
        .returning({ assetId: communicationAssets.assetId })
      counts.communicationAssets! += res.length
    }

    // 13. assessments
    for (const row of data.assessments) {
      const choice = resolveConflictChoice(`assessments:${row.id}`, options.conflictPlan)
      const values = {
        id: row.id,
        userId: targetUserId,
        applicationId: row.applicationId,
        kind: row.kind,
        platform: toNullableString(row.platform),
        takenAt: toNullableDate(row.takenAt),
        promptMd: row.promptMd,
        submissionMd: row.submissionMd,
        repoUrl: toNullableString(row.repoUrl),
        reviewMd: row.reviewMd,
        outcome: toNullableString(row.outcome),
        isArchived: row.isArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(assessments)
              .values(values)
              .onConflictDoUpdate({
                target: assessments.id,
                set: {
                  kind: values.kind,
                  platform: values.platform,
                  takenAt: values.takenAt,
                  promptMd: values.promptMd,
                  submissionMd: values.submissionMd,
                  repoUrl: values.repoUrl,
                  reviewMd: values.reviewMd,
                  outcome: values.outcome,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(assessments.userId, targetUserId),
              })
              .returning({ id: assessments.id })
          : await tx
              .insert(assessments)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: assessments.id })
      counts.assessments! += res.length
    }

    // 14. assessment_assets
    for (const row of data.assessmentAssets) {
      const res = await tx
        .insert(assessmentAssets)
        .values({
          userId: targetUserId,
          assessmentId: row.assessmentId,
          assetId: row.assetId,
          createdAt: toDate(row.createdAt),
        })
        .onConflictDoNothing()
        .returning({ assetId: assessmentAssets.assetId })
      counts.assessmentAssets! += res.length
    }

    // 15. interviews (handle partial unique index interviews_active_round_uidx cleanly in merge mode)
    for (const row of data.interviews) {
      const choice = resolveConflictChoice(`interviews:${row.id}`, options.conflictPlan)
      let effectiveArchived = row.isArchived

      if (options.mode === 'merge' && !effectiveArchived) {
        const colliding = await tx
          .select({ id: interviews.id })
          .from(interviews)
          .where(
            and(
              eq(interviews.userId, targetUserId),
              eq(interviews.applicationId, row.applicationId),
              eq(interviews.roundNumber, row.roundNumber),
              eq(interviews.isArchived, false),
              ne(interviews.id, row.id),
            ),
          )
          .limit(1)
        if (colliding[0]) {
          if (choice === 'use_backup') {
            await tx
              .update(interviews)
              .set({ isArchived: true, updatedAt: new Date() })
              .where(
                and(eq(interviews.userId, targetUserId), eq(interviews.id, colliding[0].id)),
              )
          } else {
            // Keep local active round; preserve backup round archived so dependent recordings/occurrences stay intact
            effectiveArchived = true
          }
        }
      }

      const values = {
        id: row.id,
        userId: targetUserId,
        applicationId: row.applicationId,
        roundNumber: row.roundNumber,
        roundName: row.roundName,
        scheduledAt: toNullableDate(row.scheduledAt),
        format: toNullableString(row.format),
        interviewerInfo: toNullableString(row.interviewerInfo),
        notesMd: row.notesMd,
        qaItemsJson: row.qaItemsJson,
        reflectionMd: row.reflectionMd,
        rating: row.rating ?? null,
        outcome: toNullableString(row.outcome),
        isArchived: effectiveArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(interviews)
              .values(values)
              .onConflictDoUpdate({
                target: interviews.id,
                set: {
                  roundNumber: values.roundNumber,
                  roundName: values.roundName,
                  scheduledAt: values.scheduledAt,
                  format: values.format,
                  interviewerInfo: values.interviewerInfo,
                  notesMd: values.notesMd,
                  qaItemsJson: values.qaItemsJson,
                  reflectionMd: values.reflectionMd,
                  rating: values.rating,
                  outcome: values.outcome,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(interviews.userId, targetUserId),
              })
              .returning({ id: interviews.id })
          : await tx
              .insert(interviews)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: interviews.id })
      counts.interviews! += res.length
    }

    // 16. recordings
    for (const row of data.recordings) {
      const choice = resolveConflictChoice(`recordings:${row.id}`, options.conflictPlan)
      const values = {
        id: row.id,
        userId: targetUserId,
        interviewId: toNullableString(row.interviewId),
        assetId: row.assetId,
        title: row.title,
        recordedAt: toNullableDate(row.recordedAt),
        durationSec: row.durationSec ?? null,
        transcriptSegmentsJson: row.transcriptSegmentsJson ?? null,
        transcriptMd: row.transcriptMd,
        transcriptRevision: row.transcriptRevision,
        aiSummaryMd: row.aiSummaryMd,
        sourceMetaJson: row.sourceMetaJson,
        isArchived: row.isArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(recordings)
              .values(values)
              .onConflictDoUpdate({
                target: recordings.id,
                set: {
                  interviewId: values.interviewId,
                  assetId: values.assetId,
                  title: values.title,
                  recordedAt: values.recordedAt,
                  durationSec: values.durationSec,
                  transcriptSegmentsJson: values.transcriptSegmentsJson,
                  transcriptMd: values.transcriptMd,
                  transcriptRevision: values.transcriptRevision,
                  aiSummaryMd: values.aiSummaryMd,
                  sourceMetaJson: values.sourceMetaJson,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(recordings.userId, targetUserId),
              })
              .returning({ id: recordings.id })
          : await tx
              .insert(recordings)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: recordings.id })
      counts.recordings! += res.length
    }

    // 17. prep_materials
    for (const row of data.prepMaterials) {
      const choice = resolveConflictChoice(`prepMaterials:${row.id}`, options.conflictPlan)
      const values = {
        id: row.id,
        userId: targetUserId,
        scope: row.scope,
        applicationId: toNullableString(row.applicationId),
        companyId: toNullableString(row.companyId),
        title: row.title,
        kind: row.kind,
        contentMd: row.contentMd,
        generatedByAgent: row.generatedByAgent,
        sourceMetaJson: row.sourceMetaJson,
        tags: row.tags,
        isArchived: row.isArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(prepMaterials)
              .values(values)
              .onConflictDoUpdate({
                target: prepMaterials.id,
                set: {
                  scope: values.scope,
                  applicationId: values.applicationId,
                  companyId: values.companyId,
                  title: values.title,
                  kind: values.kind,
                  contentMd: values.contentMd,
                  generatedByAgent: values.generatedByAgent,
                  sourceMetaJson: values.sourceMetaJson,
                  tags: values.tags,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(prepMaterials.userId, targetUserId),
              })
              .returning({ id: prepMaterials.id })
          : await tx
              .insert(prepMaterials)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: prepMaterials.id })
      counts.prepMaterials! += res.length
    }

    // 18. question_bank
    for (const row of data.questionBank) {
      const choice = resolveConflictChoice(`questionBank:${row.id}`, options.conflictPlan)
      const values = {
        id: row.id,
        userId: targetUserId,
        questionMd: row.questionMd,
        answerMd: row.answerMd,
        followUpsMd: row.followUpsMd,
        category: row.category,
        tags: row.tags,
        difficulty: row.difficulty,
        mastery: row.mastery,
        isArchived: row.isArchived,
        version: row.version,
        createdAt: toDate(row.createdAt),
        updatedAt: toDate(row.updatedAt),
      }
      const res =
        options.mode === 'merge' && choice === 'use_backup'
          ? await tx
              .insert(questionBank)
              .values(values)
              .onConflictDoUpdate({
                target: questionBank.id,
                set: {
                  questionMd: values.questionMd,
                  answerMd: values.answerMd,
                  followUpsMd: values.followUpsMd,
                  category: values.category,
                  tags: values.tags,
                  difficulty: values.difficulty,
                  mastery: values.mastery,
                  isArchived: values.isArchived,
                  version: values.version,
                  updatedAt: values.updatedAt,
                },
                where: eq(questionBank.userId, targetUserId),
              })
              .returning({ id: questionBank.id })
          : await tx
              .insert(questionBank)
              .values(values)
              .onConflictDoNothing()
              .returning({ id: questionBank.id })
      counts.questionBank! += res.length
    }

    // 19. question_occurrences
    for (const row of data.questionOccurrences) {
      const res = await tx
        .insert(questionOccurrences)
        .values({
          id: row.id,
          userId: targetUserId,
          questionId: row.questionId,
          companyId: toNullableString(row.companyId),
          interviewId: toNullableString(row.interviewId),
          assessmentId: toNullableString(row.assessmentId),
          occurredAt: toDate(row.occurredAt),
          createdAt: toDate(row.createdAt),
        })
        .onConflictDoNothing()
        .returning({ id: questionOccurrences.id })
      counts.questionOccurrences! += res.length
    }

    return counts
  })
}

/**
 * Streaming ZIP unpacker with live per-entry & cumulative decompressed byte guards
 * (prevents falsified-originalSize Zip Bombs from expanding unboundedly in RAM).
 */
function safeUnpackZipBytes(zipBytes: Uint8Array): Record<string, Uint8Array> {
  const entries: Record<string, Uint8Array> = {}
  let seenEntries = 0
  let actualTotalBytes = 0
  let unpackError: AppError | null = null

  const unzipper = new Unzip((file) => {
    if (unpackError) return
    seenEntries += 1
    if (seenEntries > MAX_ZIP_ENTRIES) {
      unpackError = new AppError(
        400,
        'ARCHIVE_TOO_MANY_ENTRIES',
        'Archive exceeds maximum entry count',
      )
      return
    }
    try {
      assertSafeZipEntryPath(file.name)
    } catch (err) {
      unpackError =
        err instanceof AppError
          ? err
          : new AppError(400, 'UNSAFE_ARCHIVE_PATH', 'Unsafe archive path')
      return
    }
    if (entries[file.name]) {
      unpackError = new AppError(
        400,
        'DUPLICATE_ARCHIVE_ENTRY',
        `Duplicate archive entry: ${file.name}`,
      )
      return
    }

    const declaredOriginal = file.originalSize ?? 0
    const declaredCompressed = Math.max(file.size ?? 0, 1)
    if (declaredOriginal > 1_048_576 && declaredOriginal / declaredCompressed > MAX_COMPRESSION_RATIO) {
      unpackError = new AppError(
        400,
        'ARCHIVE_SUSPICIOUS_RATIO',
        `Rejected archive entry with excessive compression ratio: ${file.name}`,
      )
      return
    }

    const entryLimit =
      file.name === 'data.json'
        ? MAX_DATA_JSON_BYTES
        : MAX_SINGLE_BLOB_BYTES

    const chunks: Uint8Array[] = []
    let entryBytes = 0

    file.ondata = (err, data, final) => {
      if (unpackError) return
      if (err) {
        unpackError = new AppError(400, 'INVALID_ARCHIVE', `Failed to decompress entry: ${file.name}`)
        return
      }
      entryBytes += data.byteLength
      actualTotalBytes += data.byteLength
      if (entryBytes > entryLimit) {
        unpackError = new AppError(
          400,
          file.name === 'data.json' ? 'DATA_JSON_TOO_LARGE' : 'ARCHIVE_ENTRY_TOO_LARGE',
          `Entry ${file.name} exceeds safety byte limit`,
        )
        file.terminate()
        return
      }
      if (actualTotalBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        unpackError = new AppError(
          400,
          'ARCHIVE_TOO_LARGE',
          'Archive exceeds maximum uncompressed size',
        )
        file.terminate()
        return
      }
      if (data.byteLength > 0) {
        chunks.push(data)
      }
      if (final) {
        const merged = new Uint8Array(entryBytes)
        let offset = 0
        for (const c of chunks) {
          merged.set(c, offset)
          offset += c.byteLength
        }
        entries[file.name] = merged
      }
    }

    file.start()
  })

  unzipper.register(UnzipInflate)
  try {
    unzipper.push(zipBytes, true)
  } catch {
    if (!unpackError) {
      throw new AppError(400, 'INVALID_ARCHIVE', 'Failed to unpack .daydock.zip archive')
    }
  }

  if (unpackError) {
    throw unpackError
  }
  return entries
}

export async function importSystemSnapshot(
  db: AppDb,
  storage: StorageAdapter,
  targetActor: ActorContext,
  zipBytes: Uint8Array,
  options: { mode: 'replace' | 'merge'; conflictPlan?: ImportConflictPlan },
): Promise<{ importedCounts: Record<string, number>; sourceUserId: string; targetUserId: string }> {
  const entries = safeUnpackZipBytes(zipBytes)

  const manifestRaw = entries['manifest.json']
  const dataRaw = entries['data.json']
  if (!manifestRaw || !dataRaw) {
    throw new AppError(400, 'INVALID_SNAPSHOT', 'Archive must contain manifest.json and data.json')
  }

  const decoder = new TextDecoder()
  let manifest: SnapshotManifest
  let data: SnapshotData
  try {
    manifest = manifestSchema.parse(JSON.parse(decoder.decode(manifestRaw)))
    data = snapshotDataSchema.parse(JSON.parse(decoder.decode(dataRaw)))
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

  const targetUserId = targetActor.userId
  await assertNoForeignTenantPkCollisions(db, targetUserId, data)

  const existingReadyAssets = await db
    .select({ id: fileAssets.id, sha256: fileAssets.sha256, storageKey: fileAssets.storageKey })
    .from(fileAssets)
    .where(and(eq(fileAssets.userId, targetUserId), eq(fileAssets.uploadStatus, 'ready')))
  const existingAssetMap = new Map(existingReadyAssets.map((a) => [a.id, a]))

  const blobsToWrite: Array<{ id: string; key: string; blob: Uint8Array; mimeType: string }> = []
  const remappedStorageKeys = new Map<string, string>()

  for (const assetMeta of manifest.assets) {
    assertSafeZipEntryPath(assetMeta.archivePath)
    validateDeclaredMime(assetMeta.category, assetMeta.mimeType)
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
    if (actualSha !== assetMeta.sha256.toLowerCase()) {
      throw new AppError(
        400,
        'ASSET_CHECKSUM_MISMATCH',
        `SHA-256 mismatch for asset ${assetMeta.id}`,
      )
    }
    await verifyMagicBytes(assetMeta.category, assetMeta.mimeType, blob.subarray(0, 8192))

    const existing = existingAssetMap.get(assetMeta.id)
    if (options.mode === 'merge' && existing) {
      if (existing.sha256 && existing.sha256.toLowerCase() !== actualSha) {
        const choice = resolveConflictChoice(`fileAssets:${assetMeta.id}`, options.conflictPlan)
        if (choice !== 'use_backup') {
          throw new AppError(
            409,
            'ASSET_CONFLICT',
            `Asset ${assetMeta.id} already exists in target workspace with a different checksum`,
          )
        }
      } else {
        remappedStorageKeys.set(assetMeta.id, existing.storageKey)
        continue
      }
    }

    const ext = extractAssetExtension(assetMeta.originalName, assetMeta.mimeType)
    const newKey = buildPermanentAssetKey(targetUserId, assetMeta.category, assetMeta.id, ext)
    remappedStorageKeys.set(assetMeta.id, newKey)
    blobsToWrite.push({ id: assetMeta.id, key: newKey, blob, mimeType: assetMeta.mimeType })
  }

  const newlyWrittenKeys: string[] = []
  try {
    for (const item of blobsToWrite) {
      await storage.putBuffer(item.key, item.blob, item.mimeType)
      newlyWrittenKeys.push(item.key)
    }

    const importedCounts = await commitSnapshotDataInTransaction(
      db,
      targetUserId,
      manifest,
      data,
      remappedStorageKeys,
      new Set(existingAssetMap.keys()),
      options,
    )

    if (options.mode === 'replace') {
      const keptKeys = new Set(remappedStorageKeys.values())
      for (const oldAsset of existingReadyAssets) {
        if (!keptKeys.has(oldAsset.storageKey)) {
          await storage.deleteObject(oldAsset.storageKey).catch(() => {})
        }
      }
    }

    return {
      importedCounts,
      sourceUserId: manifest.sourceUserId,
      targetUserId,
    }
  } catch (err) {
    for (const key of newlyWrittenKeys) {
      await storage.deleteObject(key).catch(() => {})
    }
    throw err
  }
}
