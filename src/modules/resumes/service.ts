import { randomUUID } from 'node:crypto'
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  inArray,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { AppDb } from '@/db/client'
import {
  applications,
  auditLogs,
  fileAssets,
  resumes,
  resumeSnapshotArtifacts,
  resumeSnapshots,
  resumeThemes,
  userProfiles,
  users,
} from '@/db/schema'
import { AppError } from '@/lib/errors'
import { escapeLikePattern } from '@/lib/http'
import type { ActorContext } from '@/modules/auth/types'
import { getOwnedReadyAsset } from '@/modules/storage/assets'
import type { StorageAdapter } from '@/modules/storage'
import { sanitizeAndScopeCss } from './css-sanitizer'
import {
  extractIntentsFromMarkdown,
  extractPlainTextFromMarkdown,
  type ResumeDocument,
} from './parser'
import { extractPdfResumeText } from './pdf-extract'
import { renderStandaloneResumeHtml } from './renderer'
import {
  BUILTIN_THEME_PRESETS,
  normalizeThemeTokens,
  themeTokensSchema,
  type LayoutVariant,
  type ThemeTokens,
} from './themes'

// ============================================================================
// Shared types & constants
// ============================================================================

type Tx = Parameters<Parameters<AppDb['transaction']>[0]>[0]

type ResumeThemeRow = typeof resumeThemes.$inferSelect
type ResumeRow = typeof resumes.$inferSelect
type ResumeSnapshotRow = typeof resumeSnapshots.$inferSelect
type ResumeSnapshotArtifactRow = typeof resumeSnapshotArtifacts.$inferSelect
type FileAssetRow = typeof fileAssets.$inferSelect

export type ResumeSourceType = 'markdown' | 'uploaded_pdf'
export type ResumeArtifactOrigin =
  | 'actual_submitted_pdf'
  | 'master_uploaded_pdf'
  | 'derived_render_pdf'

export interface ResumeThemeView extends ResumeThemeRow {
  tokens: ThemeTokens
}

export interface ResumeListItem {
  id: string
  title: string
  sourceType: ResumeSourceType
  intents: string[]
  extractionStatus: string | null
  textSource: string | null
  themeId: string | null
  pdfAssetId: string | null
  isArchived: boolean
  version: number
  createdAt: Date
  updatedAt: Date
  markdownCharCount: number
  extractedTextCharCount: number
}

export interface ListResumesOptions {
  sourceType?: ResumeSourceType
  includeArchived?: boolean
  q?: string
  cursor?: string
  limit?: number
}

export interface ResumePdfAssetSummary {
  id: string
  originalName: string
  mimeType: string
  byteSize: number
  sha256: string | null
}

export interface ResumeDetail extends ResumeRow {
  theme: ResumeThemeView | null
  pdfAsset: ResumePdfAssetSummary | null
  aiExtractionWarning: string | null
}

export interface CreateResumeThemeInput {
  name: string
  layoutVariant?: LayoutVariant
  tokensJson?: unknown
  scopedCss?: string | null
}

export interface UpdateResumeThemeInput {
  expectedVersion: number
  name?: string
  tokensJson?: unknown
  scopedCss?: string | null
}

export interface CreateMarkdownResumeInput {
  title: string
  markdownContent: string
  intents?: string[]
  themeId?: string | null
}

export interface CreateUploadedPdfResumeInput {
  title: string
  pdfAssetId: string
  intents?: string[]
  manualTextOverride?: string | null
}

export interface UpdateResumeInput {
  expectedVersion: number
  title?: string
  markdownContent?: string
  intents?: string[]
  themeId?: string | null
  manualTextOverride?: string | null
  resetManualText?: boolean
}

export interface RenderResumeForOutputOptions {
  selectedIntent?: string | null
  embedProfilePhoto?: boolean
}

export interface RenderedResumeOutput {
  html: string
  document: ResumeDocument
  tokens: ThemeTokens
  title: string
}

export interface SnapshotArtifactView extends ResumeSnapshotArtifactRow {
  asset: {
    id: string
    originalName: string
    mimeType: string
    byteSize: number
    sha256: string | null
  } | null
  originalName: string | null
  mimeType: string | null
  byteSize: number | null
}

export interface ResumeSnapshotView extends ResumeSnapshotRow {
  artifacts: SnapshotArtifactView[]
  currentArtifact: SnapshotArtifactView | null
}

export interface BindResumeSnapshotInput {
  sourceResumeId: string
  label?: string
  intentSelected?: string | null
  correctionReason?: string | null
  submittedPdfAssetId?: string | null
  artifactOrigin?: ResumeArtifactOrigin
}

export interface AttachSnapshotArtifactInput {
  assetId: string
  artifactOrigin: ResumeArtifactOrigin
  userVerified?: boolean
  rendererMetaJson?: Record<string, unknown>
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFAULT_LIST_LIMIT = 20
const MAX_LIST_LIMIT = 50
const MAX_RESUME_TITLE_LENGTH = 160
const MAX_MARKDOWN_LENGTH = 300_000
const MAX_THEME_NAME_LENGTH = 80
const MAX_INTENT_LENGTH = 64
const MAX_INTENTS = 20

const ARTIFACT_ORIGINS: readonly ResumeArtifactOrigin[] = [
  'actual_submitted_pdf',
  'master_uploaded_pdf',
  'derived_render_pdf',
] as const

// ============================================================================
// Validation helpers
// ============================================================================

function assertUuid(value: string, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new AppError(400, 'INVALID_IDENTIFIER', `${field} must be a valid UUID`)
  }
  return value
}

function assertUuidOrNotFound(value: string, code: string, message: string): void {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new AppError(404, code, message)
  }
}

function requireExpectedVersion(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new AppError(400, 'INVALID_EXPECTED_VERSION', 'expectedVersion must be a positive integer')
  }
  return value
}

function requireText(value: string, field: string, maxLength: number): string {
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} is required`)
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} is required`)
  }
  if (trimmed.length > maxLength) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${field} must be at most ${maxLength} characters`,
    )
  }
  return trimmed
}

function normalizeMarkdownContent(value: string): string {
  if (typeof value !== 'string' || value.length < 1) {
    throw new AppError(400, 'VALIDATION_ERROR', 'markdownContent must not be empty')
  }
  if (value.length > MAX_MARKDOWN_LENGTH) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `markdownContent must be at most ${MAX_MARKDOWN_LENGTH} characters`,
    )
  }
  return value
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'Expected a string value')
  }
  const trimmed = value.trim()
  return trimmed || null
}

function normalizeIntents(value: string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'intents must be an array of strings')
  }

  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new AppError(400, 'VALIDATION_ERROR', 'intents must be an array of strings')
    }
    const cleaned = item.trim().slice(0, MAX_INTENT_LENGTH)
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    result.push(cleaned)
    if (result.length >= MAX_INTENTS) break
  }
  return result
}

function normalizeLimit(limit?: number): number {
  if (limit === undefined || limit === null || !Number.isFinite(limit)) {
    return DEFAULT_LIST_LIMIT
  }
  return Math.min(MAX_LIST_LIMIT, Math.max(1, Math.trunc(limit)))
}

function normalizeSourceType(value?: ResumeSourceType): ResumeSourceType | undefined {
  if (value === undefined || value === null) return undefined
  if (value !== 'markdown' && value !== 'uploaded_pdf') {
    throw new AppError(400, 'VALIDATION_ERROR', `Unsupported resume sourceType: ${String(value)}`)
  }
  return value
}

function normalizeSearchQuery(q?: string): string | undefined {
  if (q === undefined || q === null) return undefined
  if (typeof q !== 'string') {
    throw new AppError(400, 'INVALID_QUERY', 'q must be a string')
  }
  const trimmed = q.trim()
  if (!trimmed) return undefined
  if (trimmed.length > 120) {
    throw new AppError(400, 'INVALID_QUERY', 'q must be at most 120 characters')
  }
  return trimmed
}

interface ResumeListCursor {
  updatedAt: Date
  id: string | null
}

function parseResumeListCursor(cursor?: string): ResumeListCursor | null {
  if (cursor === undefined || cursor === null || cursor === '') return null
  if (typeof cursor !== 'string') {
    throw new AppError(400, 'INVALID_CURSOR', 'cursor must be an ISO timestamp or pagination cursor')
  }

  const raw = cursor.trim()
  if (!raw) return null

  const separatorIndex = raw.indexOf('|')
  const datePart = separatorIndex === -1 ? raw : raw.slice(0, separatorIndex)
  const idPart = separatorIndex === -1 ? null : raw.slice(separatorIndex + 1)
  const updatedAt = new Date(datePart)
  if (Number.isNaN(updatedAt.getTime())) {
    throw new AppError(400, 'INVALID_CURSOR', 'cursor must be an ISO timestamp or pagination cursor')
  }
  if (idPart !== null && !UUID_RE.test(idPart)) {
    throw new AppError(400, 'INVALID_CURSOR', 'cursor contains an invalid identifier')
  }
  return { updatedAt, id: idPart }
}

function normalizeArtifactOrigin(
  value: ResumeArtifactOrigin | null | undefined,
): ResumeArtifactOrigin | undefined {
  if (value === undefined || value === null) return undefined
  if (!ARTIFACT_ORIGINS.includes(value)) {
    throw new AppError(
      400,
      'INVALID_ARTIFACT_ORIGIN',
      `artifactOrigin must be one of: ${ARTIFACT_ORIGINS.join(', ')}`,
    )
  }
  return value
}

// ============================================================================
// Ownership helpers
// ============================================================================

async function getOwnedThemeRow(
  db: AppDb | Tx,
  actor: ActorContext,
  themeId: string,
): Promise<ResumeThemeRow> {
  assertUuidOrNotFound(themeId, 'THEME_NOT_FOUND', 'Resume theme not found')
  const rows = await db
    .select()
    .from(resumeThemes)
    .where(and(eq(resumeThemes.userId, actor.userId), eq(resumeThemes.id, themeId)))
    .limit(1)
  const theme = rows[0]
  if (!theme) {
    throw new AppError(404, 'THEME_NOT_FOUND', 'Resume theme not found')
  }
  return theme
}

async function getOwnedResumeRow(
  db: AppDb | Tx,
  actor: ActorContext,
  resumeId: string,
): Promise<ResumeRow> {
  assertUuidOrNotFound(resumeId, 'RESUME_NOT_FOUND', 'Resume not found')
  const rows = await db
    .select()
    .from(resumes)
    .where(and(eq(resumes.userId, actor.userId), eq(resumes.id, resumeId)))
    .limit(1)
  const resume = rows[0]
  if (!resume) {
    throw new AppError(404, 'RESUME_NOT_FOUND', 'Resume not found')
  }
  return resume
}

async function getOwnedApplicationRow(
  db: AppDb | Tx,
  actor: ActorContext,
  applicationId: string,
): Promise<{ id: string }> {
  assertUuidOrNotFound(applicationId, 'APPLICATION_NOT_FOUND', 'Application not found')
  const rows = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.userId, actor.userId), eq(applications.id, applicationId)))
    .limit(1)
  const application = rows[0]
  if (!application) {
    throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found')
  }
  return application
}

async function getOwnedSnapshotRow(
  db: AppDb | Tx,
  actor: ActorContext,
  snapshotId: string,
): Promise<ResumeSnapshotRow> {
  assertUuidOrNotFound(snapshotId, 'SNAPSHOT_NOT_FOUND', 'Resume snapshot not found')
  const rows = await db
    .select()
    .from(resumeSnapshots)
    .where(
      and(eq(resumeSnapshots.userId, actor.userId), eq(resumeSnapshots.id, snapshotId)),
    )
    .limit(1)
  const snapshot = rows[0]
  if (!snapshot) {
    throw new AppError(404, 'SNAPSHOT_NOT_FOUND', 'Resume snapshot not found')
  }
  return snapshot
}

// ============================================================================
// Theme mapping & helpers
// ============================================================================

function mapThemeRow(row: ResumeThemeRow): ResumeThemeView {
  return {
    ...row,
    tokens: normalizeThemeTokens(row.tokensJson),
  }
}

function parseThemeTokensStrict(
  rawTokens: unknown,
  layoutVariant?: LayoutVariant,
): ThemeTokens {
  let candidate = rawTokens
  if (
    layoutVariant !== undefined &&
    rawTokens !== null &&
    typeof rawTokens === 'object' &&
    !Array.isArray(rawTokens)
  ) {
    candidate = {
      ...(rawTokens as Record<string, unknown>),
      layoutVariant,
    }
  }

  try {
    return themeTokensSchema.parse(candidate)
  } catch (error) {
    throw new AppError(
      400,
      'INVALID_THEME_TOKENS',
      `Invalid resume theme tokens: ${error instanceof Error ? error.message : 'validation failed'}`,
    )
  }
}

function normalizeScopedCssInput(rawCss: string): string | null {
  if (typeof rawCss !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'scopedCss must be a string or null')
  }
  if (!rawCss.trim()) return null
  const sanitized = sanitizeAndScopeCss(rawCss)
  return sanitized.css.trim() ? sanitized.css : null
}

function isPgErrorCode(error: unknown, code: string): boolean {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { code?: unknown; cause?: { code?: unknown } }
  return candidate.code === code || candidate.cause?.code === code
}

async function readRequiredPdfBuffer(
  storage: StorageAdapter,
  storageKey: string,
): Promise<Buffer> {
  const head = await storage.headObject(storageKey)
  if (!head.exists) {
    throw new AppError(
      404,
      'ASSET_OBJECT_MISSING',
      'PDF file object is missing from storage',
    )
  }
  try {
    return await storage.getBuffer(storageKey)
  } catch {
    throw new AppError(
      404,
      'ASSET_OBJECT_MISSING',
      'PDF file object could not be read from storage',
    )
  }
}

function normalizeManualTextOverride(value: string | null | undefined): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', 'manualTextOverride must be a string or null')
  }
  const trimmed = value.trim()
  if (trimmed.length > MAX_MARKDOWN_LENGTH) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `manualTextOverride must be at most ${MAX_MARKDOWN_LENGTH} characters`,
    )
  }
  return trimmed
}

// ============================================================================
// A. Resume themes
// ============================================================================

export async function ensureBuiltinThemes(
  db: AppDb,
  actor: ActorContext,
): Promise<void> {
  const quickCheck = await db
    .select({ name: resumeThemes.name })
    .from(resumeThemes)
    .where(
      and(eq(resumeThemes.userId, actor.userId), eq(resumeThemes.isBuiltin, true)),
    )

  const quickNames = new Set(quickCheck.map((row) => row.name))
  if (BUILTIN_THEME_PRESETS.every((preset) => quickNames.has(preset.name))) {
    return
  }

  await db.transaction(async (tx) => {
    // Serialize concurrent first-time builtin theme seeding per user
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, actor.userId))
      .for('update')

    const existing = await tx
      .select({ name: resumeThemes.name })
      .from(resumeThemes)
      .where(
        and(eq(resumeThemes.userId, actor.userId), eq(resumeThemes.isBuiltin, true)),
      )

    const existingNames = new Set(existing.map((row) => row.name))
    const missingPresets = BUILTIN_THEME_PRESETS.filter(
      (preset) => !existingNames.has(preset.name),
    )
    if (missingPresets.length === 0) return

    const baseTime = Date.now()
    await tx.insert(resumeThemes).values(
      missingPresets.map((preset, index) => {
        const createdAt = new Date(baseTime + index)
        return {
          id: randomUUID(),
          userId: actor.userId,
          name: preset.name,
          isBuiltin: true,
          layoutVariant: preset.layoutVariant,
          tokensJson: preset.tokens,
          scopedCss: null,
          version: 1,
          createdAt,
          updatedAt: createdAt,
        }
      }),
    )
  })
}

export async function listResumeThemes(
  db: AppDb,
  actor: ActorContext,
): Promise<ResumeThemeView[]> {
  await ensureBuiltinThemes(db, actor)

  const rows = await db
    .select()
    .from(resumeThemes)
    .where(eq(resumeThemes.userId, actor.userId))
    .orderBy(
      desc(resumeThemes.isBuiltin),
      asc(resumeThemes.createdAt),
      asc(resumeThemes.id),
    )

  return rows.map(mapThemeRow)
}

export async function getResumeTheme(
  db: AppDb,
  actor: ActorContext,
  themeId: string,
): Promise<ResumeThemeView> {
  const theme = await getOwnedThemeRow(db, actor, themeId)
  return mapThemeRow(theme)
}

export async function createResumeTheme(
  db: AppDb,
  actor: ActorContext,
  input: CreateResumeThemeInput,
): Promise<ResumeThemeView> {
  const name = requireText(input.name, 'name', MAX_THEME_NAME_LENGTH)
  const tokens = parseThemeTokensStrict(input.tokensJson ?? {}, input.layoutVariant)
  const scopedCss =
    input.scopedCss === undefined || input.scopedCss === null
      ? null
      : normalizeScopedCssInput(input.scopedCss)

  const id = randomUUID()
  const now = new Date()

  await db.insert(resumeThemes).values({
    id,
    userId: actor.userId,
    name,
    isBuiltin: false,
    layoutVariant: tokens.layoutVariant,
    tokensJson: tokens,
    scopedCss,
    version: 1,
    createdAt: now,
    updatedAt: now,
  })

  return getResumeTheme(db, actor, id)
}

export async function updateResumeTheme(
  db: AppDb,
  actor: ActorContext,
  themeId: string,
  input: UpdateResumeThemeInput,
): Promise<ResumeThemeView> {
  const existing = await getOwnedThemeRow(db, actor, themeId)
  if (existing.isBuiltin) {
    throw new AppError(
      403,
      'BUILTIN_THEME_READONLY',
      'Built-in themes cannot be modified directly; create a custom theme instead',
    )
  }

  const expectedVersion = requireExpectedVersion(input.expectedVersion)

  const patch: Omit<Partial<typeof resumeThemes.$inferInsert>, 'version'> & {
    version?: number | SQL
  } = {
    version: sql`${resumeThemes.version} + 1`,
    updatedAt: new Date(),
  }

  if (input.name !== undefined) {
    patch.name = requireText(input.name, 'name', MAX_THEME_NAME_LENGTH)
  }

  if (input.tokensJson !== undefined) {
    const tokens = parseThemeTokensStrict(input.tokensJson)
    patch.tokensJson = tokens
    patch.layoutVariant = tokens.layoutVariant
  }

  if (input.scopedCss !== undefined) {
    patch.scopedCss =
      input.scopedCss === null ? null : normalizeScopedCssInput(input.scopedCss)
  }

  const updatedRows = await db
    .update(resumeThemes)
    .set(patch)
    .where(
      and(
        eq(resumeThemes.userId, actor.userId),
        eq(resumeThemes.id, themeId),
        eq(resumeThemes.version, expectedVersion),
      ),
    )
    .returning({ id: resumeThemes.id })

  if (!updatedRows[0]) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Resume theme was modified by another request; reload and retry',
    )
  }

  return getResumeTheme(db, actor, themeId)
}

export async function deleteResumeTheme(
  db: AppDb,
  actor: ActorContext,
  themeId: string,
): Promise<{ deleted: true; id: string }> {
  const existing = await getOwnedThemeRow(db, actor, themeId)
  if (existing.isBuiltin) {
    throw new AppError(
      403,
      'BUILTIN_THEME_READONLY',
      'Built-in themes cannot be modified directly; create a custom theme instead',
    )
  }

  const referenced = await db
    .select({ id: resumes.id })
    .from(resumes)
    .where(and(eq(resumes.userId, actor.userId), eq(resumes.themeId, themeId)))
    .limit(1)

  if (referenced[0]) {
    throw new AppError(
      409,
      'THEME_IN_USE',
      'Theme is currently referenced by one or more resumes',
    )
  }

  let deletedRows: Array<{ id: string }>
  try {
    deletedRows = await db
      .delete(resumeThemes)
      .where(and(eq(resumeThemes.userId, actor.userId), eq(resumeThemes.id, themeId)))
      .returning({ id: resumeThemes.id })
  } catch (err) {
    if (isPgErrorCode(err, '23503')) {
      throw new AppError(
        409,
        'THEME_IN_USE',
        'Theme is currently referenced by one or more resumes',
      )
    }
    throw err
  }

  if (!deletedRows[0]) {
    throw new AppError(404, 'THEME_NOT_FOUND', 'Resume theme not found')
  }

  return { deleted: true, id: themeId }
}

// ============================================================================
// B. Master resumes
// ============================================================================

async function resolveThemeForResume(
  db: AppDb,
  actor: ActorContext,
  resume: ResumeRow,
): Promise<ResumeThemeView | null> {
  if (resume.themeId) {
    const rows = await db
      .select()
      .from(resumeThemes)
      .where(
        and(eq(resumeThemes.userId, actor.userId), eq(resumeThemes.id, resume.themeId)),
      )
      .limit(1)
    return rows[0] ? mapThemeRow(rows[0]) : null
  }

  if (resume.sourceType !== 'markdown') {
    return null
  }

  await ensureBuiltinThemes(db, actor)
  const rows = await db
    .select()
    .from(resumeThemes)
    .where(
      and(eq(resumeThemes.userId, actor.userId), eq(resumeThemes.isBuiltin, true)),
    )
    .orderBy(asc(resumeThemes.createdAt), asc(resumeThemes.id))
    .limit(1)

  return rows[0] ? mapThemeRow(rows[0]) : null
}

async function requireMarkdownTheme(
  db: AppDb,
  actor: ActorContext,
  resume: ResumeRow,
): Promise<ResumeThemeView> {
  const theme = await resolveThemeForResume(db, actor, resume)
  if (!theme) {
    throw new AppError(
      500,
      'THEME_UNAVAILABLE',
      'No resume theme is available for rendering this markdown resume',
    )
  }
  return theme
}

async function resolveThemeIdForCreate(
  db: AppDb,
  actor: ActorContext,
  themeId: string | null | undefined,
): Promise<string> {
  if (themeId !== undefined && themeId !== null) {
    assertUuid(themeId, 'themeId')
    const theme = await getOwnedThemeRow(db, actor, themeId)
    return theme.id
  }

  await ensureBuiltinThemes(db, actor)
  const rows = await db
    .select({ id: resumeThemes.id })
    .from(resumeThemes)
    .where(
      and(eq(resumeThemes.userId, actor.userId), eq(resumeThemes.isBuiltin, true)),
    )
    .orderBy(asc(resumeThemes.createdAt), asc(resumeThemes.id))
    .limit(1)

  const firstTheme = rows[0]
  if (!firstTheme) {
    throw new AppError(500, 'THEME_UNAVAILABLE', 'No built-in resume theme is available')
  }
  return firstTheme.id
}

function buildAiExtractionWarning(resume: ResumeRow): string | null {
  if (
    resume.sourceType !== 'uploaded_pdf' ||
    !resume.extractionStatus ||
    resume.extractionStatus === 'ok'
  ) {
    return null
  }

  switch (resume.extractionStatus) {
    case 'low_text_warning':
      return 'PDF_TEXT_EXTRACTION_WARNING (low_text_warning): The extracted text quality is low and may be incomplete or garbled. Treat it as a reference, review the original PDF, and use a manual text override if the text is needed for AI analysis.'
    case 'empty_or_scanned':
      return 'PDF_TEXT_EXTRACTION_WARNING (empty_or_scanned): Little or no usable text could be extracted from this PDF, which is likely scanned or image-only. Review the original PDF and provide manual text if AI-readable content is required.'
    case 'failed':
      return 'PDF_TEXT_EXTRACTION_WARNING (failed): PDF text extraction failed for this uploaded file. Review the original PDF and provide manual text if AI-readable content is required.'
    default:
      return `PDF_TEXT_EXTRACTION_WARNING (${resume.extractionStatus}): The uploaded PDF text extraction result may be unreliable. Review the original PDF and use a manual text override before relying on the extracted text.`
  }
}

async function loadProfilePhotoDataUri(
  db: AppDb,
  actor: ActorContext,
  storage: StorageAdapter,
): Promise<string | null> {
  const profileRows = await db
    .select({ photoAssetId: userProfiles.photoAssetId })
    .from(userProfiles)
    .where(eq(userProfiles.userId, actor.userId))
    .limit(1)

  const photoAssetId = profileRows[0]?.photoAssetId
  if (!photoAssetId) return null

  const assetRows = await db
    .select()
    .from(fileAssets)
    .where(
      and(
        eq(fileAssets.userId, actor.userId),
        eq(fileAssets.id, photoAssetId),
        eq(fileAssets.uploadStatus, 'ready'),
      ),
    )
    .limit(1)

  const asset = assetRows[0]
  if (!asset) return null
  if (
    asset.mimeType !== 'image/png' &&
    asset.mimeType !== 'image/jpeg' &&
    asset.mimeType !== 'image/webp'
  ) {
    return null
  }

  try {
    const buffer = await storage.getBuffer(asset.storageKey)
    if (buffer.byteLength === 0) return null
    return `data:${asset.mimeType};base64,${Buffer.from(buffer).toString('base64')}`
  } catch {
    return null
  }
}

export async function listResumes(
  db: AppDb,
  actor: ActorContext,
  options: ListResumesOptions = {},
): Promise<{ items: ResumeListItem[]; nextCursor: string | null; hasMore: boolean }> {
  const conditions = [eq(resumes.userId, actor.userId)]
  const limit = normalizeLimit(options.limit)
  const sourceType = normalizeSourceType(options.sourceType)

  if (!options.includeArchived) {
    conditions.push(eq(resumes.isArchived, false))
  }
  if (sourceType) {
    conditions.push(eq(resumes.sourceType, sourceType))
  }

  const cursor = parseResumeListCursor(options.cursor)
  if (cursor) {
    if (cursor.id) {
      const cursorCondition = or(
        lt(resumes.updatedAt, cursor.updatedAt),
        and(eq(resumes.updatedAt, cursor.updatedAt), lt(resumes.id, cursor.id)),
      )
      if (cursorCondition) {
        conditions.push(cursorCondition)
      }
    } else {
      conditions.push(lt(resumes.updatedAt, cursor.updatedAt))
    }
  }

  const q = normalizeSearchQuery(options.q)
  if (q) {
    const pattern = `%${escapeLikePattern(q)}%`
    const searchCondition = or(
      ilike(resumes.title, pattern),
      ilike(resumes.extractedText, pattern),
    )
    if (searchCondition) {
      conditions.push(searchCondition)
    }
  }

  const rows = await db
    .select({
      id: resumes.id,
      title: resumes.title,
      sourceType: resumes.sourceType,
      intents: resumes.intents,
      extractionStatus: resumes.extractionStatus,
      textSource: resumes.textSource,
      themeId: resumes.themeId,
      pdfAssetId: resumes.pdfAssetId,
      isArchived: resumes.isArchived,
      version: resumes.version,
      createdAt: resumes.createdAt,
      updatedAt: resumes.updatedAt,
      markdownCharCount:
        sql<number>`coalesce(char_length(${resumes.markdownContent}), 0)`.mapWith(Number),
      extractedTextCharCount:
        sql<number>`coalesce(char_length(${resumes.extractedText}), 0)`.mapWith(Number),
    })
    .from(resumes)
    .where(and(...conditions))
    .orderBy(desc(resumes.updatedAt), desc(resumes.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const lastRow = pageRows[pageRows.length - 1]

  const items: ResumeListItem[] = pageRows.map((row) => ({
    id: row.id,
    title: row.title,
    sourceType: row.sourceType as ResumeSourceType,
    intents: row.intents,
    extractionStatus: row.extractionStatus,
    textSource: row.textSource,
    themeId: row.themeId,
    pdfAssetId: row.pdfAssetId,
    isArchived: row.isArchived,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    markdownCharCount: row.markdownCharCount,
    extractedTextCharCount: row.extractedTextCharCount,
  }))

  const nextCursor =
    hasMore && lastRow
      ? `${lastRow.updatedAt.toISOString()}|${lastRow.id}`
      : null

  return { items, nextCursor, hasMore }
}

export async function getResume(
  db: AppDb,
  actor: ActorContext,
  resumeId: string,
): Promise<ResumeDetail> {
  const resume = await getOwnedResumeRow(db, actor, resumeId)

  const [theme, pdfAssetRows] = await Promise.all([
    resolveThemeForResume(db, actor, resume),
    resume.pdfAssetId
      ? db
          .select({
            id: fileAssets.id,
            originalName: fileAssets.originalName,
            mimeType: fileAssets.mimeType,
            byteSize: fileAssets.byteSize,
            sha256: fileAssets.sha256,
          })
          .from(fileAssets)
          .where(
            and(
              eq(fileAssets.userId, actor.userId),
              eq(fileAssets.id, resume.pdfAssetId),
            ),
          )
          .limit(1)
      : Promise.resolve([]),
  ])

  return {
    ...resume,
    theme,
    pdfAsset: pdfAssetRows[0] ?? null,
    aiExtractionWarning: buildAiExtractionWarning(resume),
  }
}

export async function createMarkdownResume(
  db: AppDb,
  actor: ActorContext,
  input: CreateMarkdownResumeInput,
): Promise<ResumeDetail> {
  const title = requireText(input.title, 'title', MAX_RESUME_TITLE_LENGTH)
  const markdownContent = normalizeMarkdownContent(input.markdownContent)
  const themeId = await resolveThemeIdForCreate(db, actor, input.themeId)

  const normalizedIntents = normalizeIntents(input.intents)
  const intents =
    normalizedIntents && normalizedIntents.length > 0
      ? normalizedIntents
      : extractIntentsFromMarkdown(markdownContent)

  const id = randomUUID()
  const now = new Date()

  await db.insert(resumes).values({
    id,
    userId: actor.userId,
    title,
    sourceType: 'markdown',
    markdownContent,
    intents,
    themeId,
    pdfAssetId: null,
    extractedText: extractPlainTextFromMarkdown(markdownContent),
    extractionStatus: 'ok',
    textSource: 'extracted',
    isArchived: false,
    version: 1,
    createdAt: now,
    updatedAt: now,
  })

  return getResume(db, actor, id)
}

function assertResumePdfAsset(asset: FileAssetRow): void {
  if (asset.category !== 'resume_pdf' || asset.mimeType !== 'application/pdf') {
    throw new AppError(
      400,
      'INVALID_ASSET_CATEGORY',
      "Asset must be a ready resume PDF with category 'resume_pdf' and MIME type 'application/pdf'",
    )
  }
}

export async function createUploadedPdfResume(
  db: AppDb,
  actor: ActorContext,
  storage: StorageAdapter,
  input: CreateUploadedPdfResumeInput,
): Promise<ResumeDetail> {
  const title = requireText(input.title, 'title', MAX_RESUME_TITLE_LENGTH)
  const asset = await getOwnedReadyAsset(db, actor, input.pdfAssetId)
  assertResumePdfAsset(asset)

  const manualText = normalizeManualTextOverride(input.manualTextOverride)
  const pdfBuffer = await readRequiredPdfBuffer(storage, asset.storageKey)
  const extracted = await extractPdfResumeText(pdfBuffer)
  const useManualText = manualText.length > 0
  const intents = normalizeIntents(input.intents) ?? []

  const id = randomUUID()
  const now = new Date()

  await db.insert(resumes).values({
    id,
    userId: actor.userId,
    title,
    sourceType: 'uploaded_pdf',
    markdownContent: null,
    intents,
    themeId: null,
    pdfAssetId: asset.id,
    extractedText: useManualText ? manualText : extracted.text,
    extractionStatus: extracted.extractionStatus,
    textSource: useManualText ? 'manual_override' : 'extracted',
    isArchived: false,
    version: 1,
    createdAt: now,
    updatedAt: now,
  })

  return getResume(db, actor, id)
}

export async function updateResume(
  db: AppDb,
  actor: ActorContext,
  resumeId: string,
  input: UpdateResumeInput,
): Promise<ResumeDetail> {
  const existing = await getOwnedResumeRow(db, actor, resumeId)
  const expectedVersion = requireExpectedVersion(input.expectedVersion)

  if (existing.version !== expectedVersion) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Resume was modified by another request; reload and retry',
    )
  }

  const patch: Partial<typeof resumes.$inferInsert> = {
    version: expectedVersion + 1,
    updatedAt: new Date(),
  }

  if (input.title !== undefined) {
    patch.title = requireText(input.title, 'title', MAX_RESUME_TITLE_LENGTH)
  }

  if (existing.sourceType === 'markdown') {
    if (input.markdownContent !== undefined) {
      const markdownContent = normalizeMarkdownContent(input.markdownContent)
      patch.markdownContent = markdownContent
      patch.extractedText = extractPlainTextFromMarkdown(markdownContent)
      patch.extractionStatus = 'ok'
      patch.textSource = 'extracted'
      if (input.intents === undefined) {
        patch.intents = extractIntentsFromMarkdown(markdownContent)
      }
    }

    if (input.intents !== undefined) {
      patch.intents = normalizeIntents(input.intents) ?? []
    }

    if (input.themeId !== undefined) {
      if (input.themeId === null) {
        patch.themeId = null
      } else {
        assertUuid(input.themeId, 'themeId')
        const theme = await getOwnedThemeRow(db, actor, input.themeId)
        patch.themeId = theme.id
      }
    }

    if (input.resetManualText === true) {
      const markdownContent =
        input.markdownContent !== undefined
          ? normalizeMarkdownContent(input.markdownContent)
          : (existing.markdownContent ?? '')
      patch.extractedText = extractPlainTextFromMarkdown(markdownContent)
      patch.extractionStatus = 'ok'
      patch.textSource = 'extracted'
    }
  } else if (existing.sourceType === 'uploaded_pdf') {
    if (input.markdownContent !== undefined) {
      throw new AppError(
        400,
        'INVALID_SOURCE_TYPE_OPERATION',
        'markdownContent cannot be updated for an uploaded PDF resume',
      )
    }

    if (input.intents !== undefined) {
      patch.intents = normalizeIntents(input.intents) ?? []
    }

    const manualText = normalizeManualTextOverride(input.manualTextOverride)
    if (manualText.length > 0) {
      patch.extractedText = manualText
      patch.textSource = 'manual_override'
      // Deliberately keep extractionStatus unchanged to preserve the original
      // PDF extraction quality signal.
    } else if (input.resetManualText === true) {
      patch.extractedText = null
      patch.textSource = 'extracted'
    }
  } else {
    throw new AppError(
      400,
      'INVALID_SOURCE_TYPE_OPERATION',
      `Unsupported resume sourceType: ${existing.sourceType}`,
    )
  }

  const updatedRows = await db
    .update(resumes)
    .set(patch)
    .where(
      and(
        eq(resumes.userId, actor.userId),
        eq(resumes.id, resumeId),
        eq(resumes.version, expectedVersion),
      ),
    )
    .returning({ id: resumes.id })

  if (!updatedRows[0]) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Resume was modified by another request; reload and retry',
    )
  }

  return getResume(db, actor, resumeId)
}

export async function reExtractUploadedPdfResume(
  db: AppDb,
  actor: ActorContext,
  storage: StorageAdapter,
  resumeId: string,
  expectedVersion: number,
): Promise<ResumeDetail> {
  const existing = await getOwnedResumeRow(db, actor, resumeId)
  const version = requireExpectedVersion(expectedVersion)

  if (existing.sourceType !== 'uploaded_pdf') {
    throw new AppError(
      400,
      'INVALID_SOURCE_TYPE_OPERATION',
      'Only uploaded PDF resumes can be re-extracted',
    )
  }
  if (existing.version !== version) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Resume was modified by another request; reload and retry',
    )
  }
  if (!existing.pdfAssetId) {
    throw new AppError(
      400,
      'INVALID_SOURCE_TYPE_OPERATION',
      'Uploaded PDF resume is missing its PDF asset',
    )
  }

  const asset = await getOwnedReadyAsset(db, actor, existing.pdfAssetId)
  assertResumePdfAsset(asset)
  const pdfBuffer = await readRequiredPdfBuffer(storage, asset.storageKey)
  const extracted = await extractPdfResumeText(pdfBuffer)

  const updatedRows = await db
    .update(resumes)
    .set({
      extractedText: extracted.text,
      extractionStatus: extracted.extractionStatus,
      textSource: 'extracted',
      version: version + 1,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(resumes.userId, actor.userId),
        eq(resumes.id, resumeId),
        eq(resumes.version, version),
      ),
    )
    .returning({ id: resumes.id })

  if (!updatedRows[0]) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Resume was modified by another request; reload and retry',
    )
  }

  return getResume(db, actor, resumeId)
}

export async function archiveResume(
  db: AppDb,
  actor: ActorContext,
  resumeId: string,
): Promise<ResumeDetail> {
  assertUuidOrNotFound(resumeId, 'RESUME_NOT_FOUND', 'Resume not found')

  const updatedRows = await db
    .update(resumes)
    .set({
      isArchived: true,
      version: sql`${resumes.version} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(resumes.userId, actor.userId), eq(resumes.id, resumeId)))
    .returning({ id: resumes.id })

  if (!updatedRows[0]) {
    throw new AppError(404, 'RESUME_NOT_FOUND', 'Resume not found')
  }

  return getResume(db, actor, resumeId)
}

export async function deleteResume(
  db: AppDb,
  actor: ActorContext,
  resumeId: string,
): Promise<{ deleted: true; id: string }> {
  assertUuidOrNotFound(resumeId, 'RESUME_NOT_FOUND', 'Resume not found')

  // resume_snapshots.source_resume_id uses column-level ON DELETE SET NULL, so
  // deleting the master resume never alters frozen snapshot content. file_assets
  // records are intentionally kept to avoid breaking snapshot artifact references.
  const deletedRows = await db
    .delete(resumes)
    .where(and(eq(resumes.userId, actor.userId), eq(resumes.id, resumeId)))
    .returning({ id: resumes.id })

  if (!deletedRows[0]) {
    throw new AppError(404, 'RESUME_NOT_FOUND', 'Resume not found')
  }

  return { deleted: true, id: resumeId }
}

export async function renderResumeForOutput(
  db: AppDb,
  actor: ActorContext,
  storage: StorageAdapter,
  resumeId: string,
  options: RenderResumeForOutputOptions = {},
): Promise<RenderedResumeOutput> {
  const resume = await getOwnedResumeRow(db, actor, resumeId)
  if (resume.sourceType !== 'markdown') {
    throw new AppError(
      400,
      'NOT_MARKDOWN_RESUME',
      'Only markdown resumes can be rendered to standalone HTML',
    )
  }

  const theme = await requireMarkdownTheme(db, actor, resume)
  const photoDataUri =
    theme.tokens.showPhoto && options.embedProfilePhoto !== false
      ? await loadProfilePhotoDataUri(db, actor, storage)
      : null

  const rendered = renderStandaloneResumeHtml(resume.markdownContent ?? '', {
    tokens: theme.tokens,
    scopedCss: theme.scopedCss,
    selectedIntent: options.selectedIntent ?? null,
    photoDataUri,
    title: resume.title,
  })

  return {
    html: rendered.html,
    document: rendered.document,
    tokens: rendered.tokens,
    title: resume.title,
  }
}

// ============================================================================
// C. Immutable snapshots & artifacts
// ============================================================================

interface SnapshotArtifactRowWithAsset extends ResumeSnapshotArtifactRow {
  assetOriginalName: string
  assetMimeType: string
  assetByteSize: number
  assetSha256: string | null
}

function mapSnapshotArtifactRow(row: SnapshotArtifactRowWithAsset): SnapshotArtifactView {
  return {
    id: row.id,
    userId: row.userId,
    snapshotId: row.snapshotId,
    assetId: row.assetId,
    artifactOrigin: row.artifactOrigin,
    sha256: row.sha256,
    rendererMetaJson: row.rendererMetaJson,
    userVerified: row.userVerified,
    isCurrent: row.isCurrent,
    createdAt: row.createdAt,
    asset: {
      id: row.assetId,
      originalName: row.assetOriginalName,
      mimeType: row.assetMimeType,
      byteSize: row.assetByteSize,
      sha256: row.assetSha256,
    },
    originalName: row.assetOriginalName,
    mimeType: row.assetMimeType,
    byteSize: row.assetByteSize,
  }
}

async function loadSnapshotArtifacts(
  db: AppDb,
  actor: ActorContext,
  snapshotIds: string[],
): Promise<Map<string, SnapshotArtifactView[]>> {
  const grouped = new Map<string, SnapshotArtifactView[]>()
  if (snapshotIds.length === 0) return grouped

  const rows = await db
    .select({
      id: resumeSnapshotArtifacts.id,
      userId: resumeSnapshotArtifacts.userId,
      snapshotId: resumeSnapshotArtifacts.snapshotId,
      assetId: resumeSnapshotArtifacts.assetId,
      artifactOrigin: resumeSnapshotArtifacts.artifactOrigin,
      sha256: resumeSnapshotArtifacts.sha256,
      rendererMetaJson: resumeSnapshotArtifacts.rendererMetaJson,
      userVerified: resumeSnapshotArtifacts.userVerified,
      isCurrent: resumeSnapshotArtifacts.isCurrent,
      createdAt: resumeSnapshotArtifacts.createdAt,
      assetOriginalName: fileAssets.originalName,
      assetMimeType: fileAssets.mimeType,
      assetByteSize: fileAssets.byteSize,
      assetSha256: fileAssets.sha256,
    })
    .from(resumeSnapshotArtifacts)
    .innerJoin(
      fileAssets,
      and(
        eq(fileAssets.userId, actor.userId),
        eq(fileAssets.id, resumeSnapshotArtifacts.assetId),
      ),
    )
    .where(
      and(
        eq(resumeSnapshotArtifacts.userId, actor.userId),
        inArray(resumeSnapshotArtifacts.snapshotId, snapshotIds),
      ),
    )
    .orderBy(
      desc(resumeSnapshotArtifacts.isCurrent),
      desc(resumeSnapshotArtifacts.createdAt),
      desc(resumeSnapshotArtifacts.id),
    )

  for (const row of rows) {
    const artifact = mapSnapshotArtifactRow(row)
    const existing = grouped.get(row.snapshotId)
    if (existing) {
      existing.push(artifact)
    } else {
      grouped.set(row.snapshotId, [artifact])
    }
  }

  return grouped
}

function mapSnapshotWithArtifacts(
  snapshot: ResumeSnapshotRow,
  artifacts: SnapshotArtifactView[],
): ResumeSnapshotView {
  return {
    ...snapshot,
    artifacts,
    currentArtifact: artifacts.find((artifact) => artifact.isCurrent) ?? null,
  }
}

export async function listApplicationSnapshots(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
): Promise<ResumeSnapshotView[]> {
  await getOwnedApplicationRow(db, actor, applicationId)

  const snapshots = await db
    .select()
    .from(resumeSnapshots)
    .where(
      and(
        eq(resumeSnapshots.userId, actor.userId),
        eq(resumeSnapshots.applicationId, applicationId),
      ),
    )
    .orderBy(desc(resumeSnapshots.isActive), desc(resumeSnapshots.createdAt))

  const artifactsBySnapshot = await loadSnapshotArtifacts(
    db,
    actor,
    snapshots.map((snapshot) => snapshot.id),
  )

  return snapshots.map((snapshot) =>
    mapSnapshotWithArtifacts(snapshot, artifactsBySnapshot.get(snapshot.id) ?? []),
  )
}

export async function getResumeSnapshot(
  db: AppDb,
  actor: ActorContext,
  snapshotId: string,
): Promise<ResumeSnapshotView> {
  const snapshot = await getOwnedSnapshotRow(db, actor, snapshotId)
  const artifactsBySnapshot = await loadSnapshotArtifacts(db, actor, [snapshot.id])
  return mapSnapshotWithArtifacts(
    snapshot,
    artifactsBySnapshot.get(snapshot.id) ?? [],
  )
}

interface PreparedSnapshotArtifact {
  assetId: string
  artifactOrigin: ResumeArtifactOrigin
  sha256: string
  userVerified: boolean
}

function assertSnapshotPdfAsset(asset: FileAssetRow): void {
  if (
    asset.mimeType !== 'application/pdf' ||
    (asset.category !== 'snapshot_pdf' && asset.category !== 'resume_pdf')
  ) {
    throw new AppError(
      400,
      'INVALID_ASSET_CATEGORY',
      "Asset must be a ready PDF with category 'snapshot_pdf' or 'resume_pdf'",
    )
  }
}

async function prepareSnapshotArtifact(
  db: AppDb,
  actor: ActorContext,
  assetId: string,
  artifactOrigin: ResumeArtifactOrigin,
): Promise<PreparedSnapshotArtifact> {
  const asset = await getOwnedReadyAsset(db, actor, assetId)
  assertSnapshotPdfAsset(asset)

  const sha256 = asset.sha256?.trim()
  if (!sha256) {
    throw new AppError(
      400,
      'ASSET_SHA256_MISSING',
      'PDF asset is missing a SHA-256 checksum and cannot be archived as an immutable artifact',
    )
  }

  return {
    assetId: asset.id,
    artifactOrigin,
    sha256,
    userVerified: artifactOrigin !== 'derived_render_pdf',
  }
}

export async function bindResumeSnapshotToApplication(
  db: AppDb,
  actor: ActorContext,
  storage: StorageAdapter,
  applicationId: string,
  input: BindResumeSnapshotInput,
): Promise<ResumeSnapshotView> {
  assertUuid(applicationId, 'applicationId')
  assertUuid(input.sourceResumeId, 'sourceResumeId')

  const application = await getOwnedApplicationRow(db, actor, applicationId)
  const sourceResume = await getOwnedResumeRow(db, actor, input.sourceResumeId)
  if (
    sourceResume.sourceType !== 'markdown' &&
    sourceResume.sourceType !== 'uploaded_pdf'
  ) {
    throw new AppError(
      400,
      'INVALID_SOURCE_TYPE_OPERATION',
      `Unsupported resume sourceType: ${sourceResume.sourceType}`,
    )
  }

  const activeRows = await db
    .select()
    .from(resumeSnapshots)
    .where(
      and(
        eq(resumeSnapshots.userId, actor.userId),
        eq(resumeSnapshots.applicationId, applicationId),
        eq(resumeSnapshots.isActive, true),
      ),
    )
    .limit(1)
  const existingActive = activeRows[0] ?? null

  const correctionReason = normalizeOptionalText(input.correctionReason)
  if (existingActive && !correctionReason) {
    throw new AppError(
      409,
      'CORRECTION_REASON_REQUIRED',
      'An active resume snapshot already exists; provide a correctionReason to append a superseding snapshot',
    )
  }

  const declaredArtifactOrigin = normalizeArtifactOrigin(input.artifactOrigin)
  const providedPdfAssetId = input.submittedPdfAssetId ?? null
  if (
    input.submittedPdfAssetId !== undefined &&
    input.submittedPdfAssetId !== null &&
    typeof input.submittedPdfAssetId !== 'string'
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'submittedPdfAssetId must be a string or null')
  }

  const label = normalizeOptionalText(input.label) ?? sourceResume.title
  const intentSelected = normalizeOptionalText(input.intentSelected)

  let markdownSnapshot: string | null = null
  let themeSnapshotJson: Record<string, unknown> | null = null
  let htmlSnapshot: string | null = null
  let extractedTextSnapshot = ''
  let extractionStatus: string | null = null
  let textSource: string | null = null
  let initialArtifact: PreparedSnapshotArtifact | null = null

  if (sourceResume.sourceType === 'markdown') {
    const markdownContent = sourceResume.markdownContent ?? ''
    const theme = await requireMarkdownTheme(db, actor, sourceResume)
    const photoDataUri = theme.tokens.showPhoto
      ? await loadProfilePhotoDataUri(db, actor, storage)
      : null
    const rendered = renderStandaloneResumeHtml(markdownContent, {
      tokens: theme.tokens,
      scopedCss: theme.scopedCss,
      selectedIntent: intentSelected,
      photoDataUri,
      title: sourceResume.title,
    })

    markdownSnapshot = markdownContent
    htmlSnapshot = rendered.html
    themeSnapshotJson = {
      themeId: theme.id,
      name: theme.name,
      layoutVariant: rendered.tokens.layoutVariant,
      tokens: rendered.tokens,
      scopedCss: theme.scopedCss,
    }
    extractedTextSnapshot = extractPlainTextFromMarkdown(markdownContent)
    extractionStatus = 'ok'
    textSource = 'extracted'

    if (providedPdfAssetId !== null) {
      initialArtifact = await prepareSnapshotArtifact(
        db,
        actor,
        providedPdfAssetId,
        declaredArtifactOrigin ?? 'actual_submitted_pdf',
      )
    }
  } else {
    extractedTextSnapshot = sourceResume.extractedText ?? ''
    extractionStatus = sourceResume.extractionStatus
    textSource = sourceResume.textSource

    if (providedPdfAssetId !== null) {
      initialArtifact = await prepareSnapshotArtifact(
        db,
        actor,
        providedPdfAssetId,
        declaredArtifactOrigin ?? 'actual_submitted_pdf',
      )
    } else if (sourceResume.pdfAssetId) {
      initialArtifact = await prepareSnapshotArtifact(
        db,
        actor,
        sourceResume.pdfAssetId,
        'master_uploaded_pdf',
      )
    }
  }

  const snapshotId = randomUUID()
  const now = new Date()

  try {
    await db.transaction(async (tx) => {
      // Lock the parent application row so concurrent snapshot binds/supersedes serialize cleanly
      await tx
        .select({ id: applications.id })
        .from(applications)
        .where(
          and(
            eq(applications.userId, actor.userId),
            eq(applications.id, application.id),
          ),
        )
        .for('update')

      const currentActiveRows = await tx
        .select()
        .from(resumeSnapshots)
        .where(
          and(
            eq(resumeSnapshots.userId, actor.userId),
            eq(resumeSnapshots.applicationId, application.id),
            eq(resumeSnapshots.isActive, true),
          ),
        )
        .limit(1)
      const currentActive = currentActiveRows[0] ?? null

      if (currentActive && !correctionReason) {
        throw new AppError(
          409,
          'CORRECTION_REASON_REQUIRED',
          'An active resume snapshot already exists; provide a correctionReason to append a superseding snapshot',
        )
      }

      if (currentActive) {
        // Only the active flag is flipped; every frozen content column stays untouched.
        await tx
          .update(resumeSnapshots)
          .set({ isActive: false })
          .where(
            and(
              eq(resumeSnapshots.userId, actor.userId),
              eq(resumeSnapshots.applicationId, application.id),
              eq(resumeSnapshots.isActive, true),
            ),
          )
      }

      await tx.insert(resumeSnapshots).values({
        id: snapshotId,
        userId: actor.userId,
        applicationId: application.id,
        sourceResumeId: sourceResume.id,
        supersedesSnapshotId: currentActive?.id ?? null,
        sourceType: sourceResume.sourceType,
        label,
        intentSelected,
        markdownSnapshot,
        themeSnapshotJson,
        htmlSnapshot,
        extractedTextSnapshot,
        extractionStatus,
        textSource,
        isActive: true,
        correctionReason: currentActive ? correctionReason : null,
        createdAt: now,
      })

      if (initialArtifact) {
        await tx.insert(resumeSnapshotArtifacts).values({
          id: randomUUID(),
          userId: actor.userId,
          snapshotId,
          assetId: initialArtifact.assetId,
          artifactOrigin: initialArtifact.artifactOrigin,
          sha256: initialArtifact.sha256,
          rendererMetaJson: {},
          userVerified: initialArtifact.userVerified,
          isCurrent: true,
          createdAt: now,
        })
      }

      await tx.insert(auditLogs).values({
        id: randomUUID(),
        userId: actor.userId,
        event: currentActive ? 'snapshot.superseded' : 'snapshot.created',
        actorType: actor.authType,
        ip: null,
        metaJson: {
          applicationId: application.id,
          snapshotId,
          supersedesSnapshotId: currentActive?.id ?? null,
          sourceType: sourceResume.sourceType,
        },
        createdAt: now,
      })
    })
  } catch (err) {
    if (isPgErrorCode(err, '23505')) {
      throw new AppError(
        409,
        'SNAPSHOT_CONFLICT',
        'A concurrent snapshot update occurred for this application; please retry',
      )
    }
    throw err
  }

  return getResumeSnapshot(db, actor, snapshotId)
}

export async function attachSnapshotArtifact(
  db: AppDb,
  actor: ActorContext,
  snapshotId: string,
  input: AttachSnapshotArtifactInput,
): Promise<ResumeSnapshotView> {
  const snapshot = await getOwnedSnapshotRow(db, actor, snapshotId)

  if (!ARTIFACT_ORIGINS.includes(input.artifactOrigin)) {
    throw new AppError(
      400,
      'INVALID_ARTIFACT_ORIGIN',
      `artifactOrigin must be one of: ${ARTIFACT_ORIGINS.join(', ')}`,
    )
  }
  if (
    input.userVerified !== undefined &&
    typeof input.userVerified !== 'boolean'
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'userVerified must be a boolean')
  }

  const asset = await getOwnedReadyAsset(db, actor, input.assetId)
  assertSnapshotPdfAsset(asset)

  const sha256 = asset.sha256?.trim()
  if (!sha256) {
    throw new AppError(
      400,
      'ASSET_SHA256_MISSING',
      'PDF asset is missing a SHA-256 checksum and cannot be archived as an immutable artifact',
    )
  }

  const now = new Date()
  try {
    await db.transaction(async (tx) => {
      // Lock the parent snapshot row so concurrent artifact attachments serialize cleanly
      await tx
        .select({ id: resumeSnapshots.id })
        .from(resumeSnapshots)
        .where(
          and(
            eq(resumeSnapshots.userId, actor.userId),
            eq(resumeSnapshots.id, snapshot.id),
          ),
        )
        .for('update')

      await tx
        .update(resumeSnapshotArtifacts)
        .set({ isCurrent: false })
        .where(
          and(
            eq(resumeSnapshotArtifacts.userId, actor.userId),
            eq(resumeSnapshotArtifacts.snapshotId, snapshot.id),
            eq(resumeSnapshotArtifacts.isCurrent, true),
          ),
        )

      await tx.insert(resumeSnapshotArtifacts).values({
        id: randomUUID(),
        userId: actor.userId,
        snapshotId: snapshot.id,
        assetId: asset.id,
        artifactOrigin: input.artifactOrigin,
        sha256,
        rendererMetaJson: input.rendererMetaJson ?? {},
        userVerified:
          input.userVerified ?? input.artifactOrigin !== 'derived_render_pdf',
        isCurrent: true,
        createdAt: now,
      })

      // resume_snapshots is intentionally never updated by artifact operations.
      await tx.insert(auditLogs).values({
        id: randomUUID(),
        userId: actor.userId,
        event: 'snapshot.artifact_attached',
        actorType: actor.authType,
        ip: null,
        metaJson: {
          applicationId: snapshot.applicationId,
          snapshotId: snapshot.id,
          assetId: asset.id,
          artifactOrigin: input.artifactOrigin,
        },
        createdAt: now,
      })
    })
  } catch (err) {
    if (isPgErrorCode(err, '23505')) {
      throw new AppError(
        409,
        'ARTIFACT_CONFLICT',
        'A concurrent PDF artifact attachment occurred for this snapshot; please retry',
      )
    }
    throw err
  }

  return getResumeSnapshot(db, actor, snapshot.id)
}

export async function setSnapshotArtifactVerification(
  db: AppDb,
  actor: ActorContext,
  snapshotId: string,
  artifactId: string,
  verified: boolean,
): Promise<ResumeSnapshotArtifactRow> {
  await getOwnedSnapshotRow(db, actor, snapshotId)
  assertUuidOrNotFound(artifactId, 'ARTIFACT_NOT_FOUND', 'Snapshot artifact not found')

  if (typeof verified !== 'boolean') {
    throw new AppError(400, 'VALIDATION_ERROR', 'verified must be a boolean')
  }

  const updatedRows = await db
    .update(resumeSnapshotArtifacts)
    .set({ userVerified: verified })
    .where(
      and(
        eq(resumeSnapshotArtifacts.userId, actor.userId),
        eq(resumeSnapshotArtifacts.snapshotId, snapshotId),
        eq(resumeSnapshotArtifacts.id, artifactId),
      ),
    )
    .returning()

  const updated = updatedRows[0]
  if (!updated) {
    throw new AppError(404, 'ARTIFACT_NOT_FOUND', 'Snapshot artifact not found')
  }

  return updated
}
