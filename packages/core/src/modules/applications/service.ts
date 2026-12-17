import { randomUUID } from 'node:crypto'
import {
  and,
  asc,
  count,
  desc,
  eq,
  ilike,
  inArray,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { AppDb } from '../../db/types'
import {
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
  recordings,
  resumeSnapshotArtifacts,
  resumeSnapshots,
  type ApplicationStatus,
} from '../../db/schema'
import { AppError } from '../../lib/errors'
import { escapeLikePattern, formatCompositeCursor, parseCompositeCursor } from '../../lib/http'
import type { ActorContext } from '../auth/types'

const DEFAULT_PAGE_LIMIT = 20
const MAX_PAGE_LIMIT = 50
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type CompanyRow = typeof companies.$inferSelect
type ApplicationRow = typeof applications.$inferSelect
type CommunicationRow = typeof communications.$inferSelect
type AssessmentRow = typeof assessments.$inferSelect
type InterviewRow = typeof interviews.$inferSelect
type ResumeSnapshotRow = typeof resumeSnapshots.$inferSelect

type Tx = Parameters<Parameters<AppDb['transaction']>[0]>[0]

export interface PaginatedResult<T> {
  items: T[]
  nextCursor: string | null
  hasMore: boolean
}

export interface ListCompaniesOptions {
  q?: string
  includeArchived?: boolean
  cursor?: string
  limit?: number
}

export interface CreateCompanyInput {
  name: string
  industry?: string | null
  size?: string | null
  city?: string | null
  website?: string | null
  tags?: string[]
  notesMd?: string
}

export interface UpdateCompanyInput {
  expectedVersion: number
  name?: string
  industry?: string | null
  size?: string | null
  city?: string | null
  website?: string | null
  tags?: string[]
  notesMd?: string
}

export interface ListApplicationsOptions {
  companyId?: string
  status?: ApplicationStatus
  q?: string
  includeArchived?: boolean
  cursor?: string
  limit?: number
}

export interface CreateApplicationInput {
  companyId: string
  roleTitle: string
  status?: ApplicationStatus
  channel?: string | null
  salaryRange?: string | null
  appliedAt?: string | Date | null
  jdRawMd?: string
  jdStructuredJson?: Record<string, unknown>
  notesMd?: string
}

export interface UpdateApplicationInput {
  expectedVersion: number
  companyId?: string
  roleTitle?: string
  status?: ApplicationStatus
  statusNote?: string | null
  channel?: string | null
  salaryRange?: string | null
  appliedAt?: string | Date | null
  jdRawMd?: string
  jdStructuredJson?: Record<string, unknown>
  notesMd?: string
}

export interface CreateCommunicationInput {
  occurredAt?: string | Date | null
  channel?: string | null
  contactRole?: string | null
  contactName?: string | null
  summaryMd?: string
  assetIds?: string[]
}

export interface UpdateCommunicationInput {
  expectedVersion: number
  occurredAt?: string | Date | null
  channel?: string | null
  contactRole?: string | null
  contactName?: string | null
  summaryMd?: string
  assetIds?: string[]
}

export interface CreateAssessmentInput {
  kind?: string | null
  platform?: string | null
  takenAt?: string | Date | null
  promptMd?: string
  submissionMd?: string
  repoUrl?: string | null
  reviewMd?: string
  outcome?: string | null
  assetIds?: string[]
}

export interface UpdateAssessmentInput {
  expectedVersion: number
  kind?: string | null
  platform?: string | null
  takenAt?: string | Date | null
  promptMd?: string
  submissionMd?: string
  repoUrl?: string | null
  reviewMd?: string
  outcome?: string | null
  assetIds?: string[]
}

export interface CreateInterviewInput {
  roundNumber?: number
  roundName?: string
  scheduledAt?: string | Date | null
  format?: string | null
  interviewerInfo?: string | null
  notesMd?: string
  qaItemsJson?: unknown[]
  reflectionMd?: string
  rating?: number | null
  outcome?: string | null
}

export interface UpdateInterviewInput {
  expectedVersion: number
  qaItemsJson?: unknown[]
  notesMd?: string
  reflectionMd?: string
  rating?: number | null
  outcome?: string | null
  scheduledAt?: string | Date | null
  format?: string | null
  interviewerInfo?: string | null
  roundName?: string
}

export interface GetApplicationBundleOptions {
  compactForMcp?: boolean
}

type WithCharCounts<T> = T & Record<string, number>

// ============================================================================
// Validation & normalization helpers
// ============================================================================

function assertUuid(value: string, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new AppError(400, 'INVALID_IDENTIFIER', `${field} must be a valid UUID`)
  }
  return value
}

function normalizeLimit(limit?: number | null): number {
  if (limit === undefined || limit === null) {
    return DEFAULT_PAGE_LIMIT
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    throw new AppError(
      400,
      'INVALID_LIMIT',
      `limit must be an integer between 1 and ${MAX_PAGE_LIMIT}`,
    )
  }
  return limit
}

function normalizeQuery(q?: string | null): string | undefined {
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

function requireExpectedVersion(value?: number | null): number {
  if (value === undefined || value === null) {
    throw new AppError(400, 'EXPECTED_VERSION_REQUIRED', 'expectedVersion is required')
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new AppError(400, 'INVALID_EXPECTED_VERSION', 'expectedVersion must be a positive integer')
  }
  return value
}

function requiredText(value: string | null | undefined, field: string, max: number): string {
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} is required`)
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} is required`)
  }
  if (trimmed.length > max) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be at most ${max} characters`)
  }
  return trimmed
}

function optionalText(
  value: string | null | undefined,
  field: string,
  max: number,
): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a string`)
  }
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > max) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be at most ${max} characters`)
  }
  return trimmed
}

function bodyText(value: string | null | undefined, field: string, max: number): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a string`)
  }
  if (value.length > max) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be at most ${max} characters`)
  }
  return value
}

function parseDateInput(
  value: string | Date | null | undefined,
  field: string,
): Date | null {
  if (value === undefined || value === null || value === '') return null
  const parsed = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a valid ISO date`)
  }
  return parsed
}

function normalizeTags(tags: string[] | null | undefined): string[] {
  if (tags === undefined || tags === null) return []
  if (!Array.isArray(tags)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'tags must be an array of strings')
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const tag of tags) {
    if (typeof tag !== 'string') {
      throw new AppError(400, 'VALIDATION_ERROR', 'tags must be an array of strings')
    }
    const trimmed = tag.trim()
    if (!trimmed) continue
    if (trimmed.length > 40) {
      throw new AppError(400, 'VALIDATION_ERROR', 'each tag must be at most 40 characters')
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  if (result.length > 20) {
    throw new AppError(400, 'VALIDATION_ERROR', 'at most 20 tags are allowed')
  }
  return result
}

function normalizeAssetIds(assetIds?: string[] | null): string[] | undefined {
  if (assetIds === undefined) return undefined
  if (!Array.isArray(assetIds)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'assetIds must be an array')
  }
  const unique: string[] = []
  const seen = new Set<string>()
  for (const id of assetIds) {
    assertUuid(id, 'assetId')
    if (!seen.has(id)) {
      seen.add(id)
      unique.push(id)
    }
  }
  return unique
}

function assertApplicationStatus(value: string): ApplicationStatus {
  if (!(APPLICATION_STATUSES as readonly string[]).includes(value)) {
    throw new AppError(400, 'INVALID_STATUS', `Unsupported application status: ${value}`)
  }
  return value as ApplicationStatus
}

function normalizeRating(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    throw new AppError(400, 'VALIDATION_ERROR', 'rating must be an integer between 1 and 5')
  }
  return value
}

function normalizeQaItems(value: unknown[] | null | undefined): unknown[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'qaItemsJson must be an array')
  }
  return value
}

function normalizeRoundNumber(value: number | null | undefined): number | undefined {
  if (value === undefined || value === null) return undefined
  if (!Number.isInteger(value) || value < 1) {
    throw new AppError(400, 'VALIDATION_ERROR', 'roundNumber must be a positive integer')
  }
  return value
}

function escapeLikeSearch(input: string): string {
  return `%${escapeLikePattern(input)}%`
}

function isUniqueViolation(error: unknown, constraintName?: string): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 6 && current; depth += 1) {
    const candidate = current as {
      code?: unknown
      constraint?: unknown
      message?: unknown
      cause?: unknown
    }
    if (candidate.code === '23505') {
      if (!constraintName) return true
      const constraint =
        typeof candidate.constraint === 'string' ? candidate.constraint : undefined
      const message = typeof candidate.message === 'string' ? candidate.message : ''
      if (constraint === constraintName || message.includes(constraintName)) {
        return true
      }
    }
    current = candidate.cause
  }

  const rootMessage =
    error instanceof Error ? `${error.message} ${String(error.cause ?? '')}` : String(error)
  if (/duplicate key|unique constraint/i.test(rootMessage)) {
    if (!constraintName) return true
    return rootMessage.includes(constraintName) || !rootMessage.includes('constraint')
  }
  return false
}

function compactTextFields<T extends Record<string, unknown>>(
  record: T,
  fields: readonly string[],
): WithCharCounts<T> {
  const compacted: Record<string, unknown> = { ...record }
  for (const field of fields) {
    const value = compacted[field]
    const charCount = typeof value === 'string' ? value.length : 0
    delete compacted[field]
    compacted[`${field}CharCount`] = charCount
  }
  return compacted as WithCharCounts<T>
}

// ============================================================================
// Ownership helpers
// ============================================================================

async function getOwnedCompany(
  db: AppDb | Tx,
  actor: ActorContext,
  companyId: string,
): Promise<CompanyRow> {
  const rows = await db
    .select()
    .from(companies)
    .where(and(eq(companies.userId, actor.userId), eq(companies.id, companyId)))
    .limit(1)
  const company = rows[0]
  if (!company) {
    throw new AppError(404, 'COMPANY_NOT_FOUND', 'Company not found')
  }
  return company
}

async function getOwnedApplication(
  db: AppDb | Tx,
  actor: ActorContext,
  applicationId: string,
): Promise<ApplicationRow> {
  const rows = await db
    .select()
    .from(applications)
    .where(and(eq(applications.userId, actor.userId), eq(applications.id, applicationId)))
    .limit(1)
  const application = rows[0]
  if (!application) {
    throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found')
  }
  return application
}

async function assertOwnedReadyAssets(
  db: AppDb,
  actor: ActorContext,
  assetIds: string[],
): Promise<string[]> {
  if (assetIds.length === 0) return []
  const rows = await db
    .select({ id: fileAssets.id })
    .from(fileAssets)
    .where(
      and(
        eq(fileAssets.userId, actor.userId),
        eq(fileAssets.uploadStatus, 'ready'),
        inArray(fileAssets.id, assetIds),
      ),
    )
  if (rows.length !== assetIds.length) {
    const found = new Set(rows.map((row) => row.id))
    const missing = assetIds.filter((id) => !found.has(id))
    throw new AppError(404, 'ASSET_NOT_FOUND', 'One or more assets were not found or are not ready', {
      details: { assetIds: missing },
    })
  }
  return assetIds
}

async function loadCommunicationAssetIds(
  db: AppDb | Tx,
  actor: ActorContext,
  communicationIds: string[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>()
  if (communicationIds.length === 0) return result
  const rows = await db
    .select({
      communicationId: communicationAssets.communicationId,
      assetId: communicationAssets.assetId,
    })
    .from(communicationAssets)
    .where(
      and(
        eq(communicationAssets.userId, actor.userId),
        inArray(communicationAssets.communicationId, communicationIds),
      ),
    )
    .orderBy(asc(communicationAssets.createdAt))
  for (const row of rows) {
    const existing = result.get(row.communicationId)
    if (existing) {
      existing.push(row.assetId)
    } else {
      result.set(row.communicationId, [row.assetId])
    }
  }
  return result
}

async function loadAssessmentAssetIds(
  db: AppDb | Tx,
  actor: ActorContext,
  assessmentIds: string[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>()
  if (assessmentIds.length === 0) return result
  const rows = await db
    .select({
      assessmentId: assessmentAssets.assessmentId,
      assetId: assessmentAssets.assetId,
    })
    .from(assessmentAssets)
    .where(
      and(
        eq(assessmentAssets.userId, actor.userId),
        inArray(assessmentAssets.assessmentId, assessmentIds),
      ),
    )
    .orderBy(asc(assessmentAssets.createdAt))
  for (const row of rows) {
    const existing = result.get(row.assessmentId)
    if (existing) {
      existing.push(row.assetId)
    } else {
      result.set(row.assessmentId, [row.assetId])
    }
  }
  return result
}

function selectRecordingWithAsset() {
  return {
    id: recordings.id,
    userId: recordings.userId,
    interviewId: recordings.interviewId,
    assetId: recordings.assetId,
    title: recordings.title,
    recordedAt: recordings.recordedAt,
    durationSec: recordings.durationSec,
    transcriptSegmentsJson: recordings.transcriptSegmentsJson,
    transcriptMd: recordings.transcriptMd,
    transcriptRevision: recordings.transcriptRevision,
    aiSummaryMd: recordings.aiSummaryMd,
    sourceMetaJson: recordings.sourceMetaJson,
    isArchived: recordings.isArchived,
    version: recordings.version,
    createdAt: recordings.createdAt,
    updatedAt: recordings.updatedAt,
    asset: {
      id: fileAssets.id,
      category: fileAssets.category,
      originalName: fileAssets.originalName,
      mimeType: fileAssets.mimeType,
      byteSize: fileAssets.byteSize,
      sha256: fileAssets.sha256,
      uploadStatus: fileAssets.uploadStatus,
      createdAt: fileAssets.createdAt,
    },
  }
}

async function loadRecordingsWithAssets(
  db: AppDb,
  actor: ActorContext,
  interviewIds: string[],
) {
  if (interviewIds.length === 0) return []
  return db
    .select(selectRecordingWithAsset())
    .from(recordings)
    .innerJoin(
      fileAssets,
      and(
        eq(fileAssets.userId, actor.userId),
        eq(fileAssets.id, recordings.assetId),
      ),
    )
    .where(
      and(
        eq(recordings.userId, actor.userId),
        eq(recordings.isArchived, false),
        inArray(recordings.interviewId, interviewIds),
      ),
    )
    .orderBy(asc(recordings.recordedAt), asc(recordings.createdAt))
}

// ============================================================================
// Companies
// ============================================================================

export async function listCompanies(
  db: AppDb,
  actor: ActorContext,
  options: ListCompaniesOptions = {},
): Promise<PaginatedResult<CompanyRow>> {
  const limit = normalizeLimit(options.limit)
  const cursor = parseCompositeCursor(options.cursor)
  const q = normalizeQuery(options.q)

  const conditions: SQL[] = [eq(companies.userId, actor.userId)]
  if (!options.includeArchived) {
    conditions.push(eq(companies.isArchived, false))
  }
  if (cursor) {
    if (cursor.id) {
      const cursorCond = or(
        lt(companies.updatedAt, cursor.updatedAt),
        and(eq(companies.updatedAt, cursor.updatedAt), lt(companies.id, cursor.id)),
      )
      if (cursorCond) conditions.push(cursorCond)
    } else {
      conditions.push(lt(companies.updatedAt, cursor.updatedAt))
    }
  }
  if (q) {
    const pattern = escapeLikeSearch(q)
    const search = or(
      ilike(companies.name, pattern),
      ilike(companies.industry, pattern),
      ilike(companies.city, pattern),
    )
    if (search) conditions.push(search)
  }

  const rows = await db
    .select()
    .from(companies)
    .where(and(...conditions))
    .orderBy(desc(companies.updatedAt), desc(companies.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const items = hasMore ? rows.slice(0, limit) : rows
  const last = items[items.length - 1]
  return {
    items,
    nextCursor: hasMore && last ? formatCompositeCursor(last.updatedAt, last.id) : null,
    hasMore,
  }
}

export async function getCompanyDetail(
  db: AppDb,
  actor: ActorContext,
  companyId: string,
): Promise<{ company: CompanyRow; applications: ApplicationRow[] }> {
  assertUuid(companyId, 'companyId')
  const company = await getOwnedCompany(db, actor, companyId)
  const applicationRows = await db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.userId, actor.userId),
        eq(applications.companyId, companyId),
        eq(applications.isArchived, false),
      ),
    )
    .orderBy(desc(applications.updatedAt), desc(applications.id))

  return { company, applications: applicationRows }
}

export async function createCompany(
  db: AppDb,
  actor: ActorContext,
  input: CreateCompanyInput,
): Promise<CompanyRow> {
  const now = new Date()
  const id = randomUUID()
  const rows = await db
    .insert(companies)
    .values({
      id,
      userId: actor.userId,
      name: requiredText(input.name, 'name', 160),
      industry: optionalText(input.industry, 'industry', 120),
      size: optionalText(input.size, 'size', 80),
      city: optionalText(input.city, 'city', 80),
      website: optionalText(input.website, 'website', 500),
      tags: normalizeTags(input.tags),
      notesMd: bodyText(input.notesMd, 'notesMd', 100_000),
      isArchived: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  const company = rows[0]
  if (!company) {
    throw new AppError(500, 'COMPANY_CREATE_FAILED', 'Failed to create company')
  }
  return company
}

export async function updateCompany(
  db: AppDb,
  actor: ActorContext,
  companyId: string,
  input: UpdateCompanyInput,
): Promise<CompanyRow> {
  assertUuid(companyId, 'companyId')
  const expectedVersion = requireExpectedVersion(input.expectedVersion)

  const changes: Partial<typeof companies.$inferInsert> = {
    version: expectedVersion + 1,
    updatedAt: new Date(),
  }
  if (input.name !== undefined) changes.name = requiredText(input.name, 'name', 160)
  if (input.industry !== undefined) {
    changes.industry = optionalText(input.industry, 'industry', 120)
  }
  if (input.size !== undefined) changes.size = optionalText(input.size, 'size', 80)
  if (input.city !== undefined) changes.city = optionalText(input.city, 'city', 80)
  if (input.website !== undefined) changes.website = optionalText(input.website, 'website', 500)
  if (input.tags !== undefined) changes.tags = normalizeTags(input.tags)
  if (input.notesMd !== undefined) changes.notesMd = bodyText(input.notesMd, 'notesMd', 100_000)

  const rows = await db
    .update(companies)
    .set(changes)
    .where(
      and(
        eq(companies.userId, actor.userId),
        eq(companies.id, companyId),
        eq(companies.version, expectedVersion),
      ),
    )
    .returning()

  const company = rows[0]
  if (!company) {
    const existing = await db
      .select({ id: companies.id })
      .from(companies)
      .where(and(eq(companies.userId, actor.userId), eq(companies.id, companyId)))
      .limit(1)
    if (!existing[0]) {
      throw new AppError(404, 'COMPANY_NOT_FOUND', 'Company not found')
    }
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Company was modified by another request; refresh and retry',
      { details: { expectedVersion } },
    )
  }
  return company
}

export async function archiveCompany(
  db: AppDb,
  actor: ActorContext,
  companyId: string,
): Promise<CompanyRow> {
  assertUuid(companyId, 'companyId')
  const rows = await db
    .update(companies)
    .set({
      isArchived: true,
      version: sql`${companies.version} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(companies.userId, actor.userId), eq(companies.id, companyId)))
    .returning()

  const company = rows[0]
  if (!company) {
    throw new AppError(404, 'COMPANY_NOT_FOUND', 'Company not found')
  }
  return company
}

// ============================================================================
// Applications
// ============================================================================

export async function listApplications(
  db: AppDb,
  actor: ActorContext,
  options: ListApplicationsOptions = {},
): Promise<PaginatedResult<ApplicationRow & { companyName: string }>> {
  const limit = normalizeLimit(options.limit)
  const cursor = parseCompositeCursor(options.cursor)
  const q = normalizeQuery(options.q)

  if (options.companyId !== undefined) {
    assertUuid(options.companyId, 'companyId')
  }

  const conditions: SQL[] = [eq(applications.userId, actor.userId)]
  if (!options.includeArchived) {
    conditions.push(eq(applications.isArchived, false))
  }
  if (options.companyId) {
    conditions.push(eq(applications.companyId, options.companyId))
  }
  if (options.status !== undefined) {
    conditions.push(eq(applications.status, assertApplicationStatus(options.status)))
  }
  if (cursor) {
    if (cursor.id) {
      const cursorCond = or(
        lt(applications.updatedAt, cursor.updatedAt),
        and(eq(applications.updatedAt, cursor.updatedAt), lt(applications.id, cursor.id)),
      )
      if (cursorCond) conditions.push(cursorCond)
    } else {
      conditions.push(lt(applications.updatedAt, cursor.updatedAt))
    }
  }
  if (q) {
    const pattern = escapeLikeSearch(q)
    const search = or(
      ilike(applications.roleTitle, pattern),
      ilike(companies.name, pattern),
    )
    if (search) conditions.push(search)
  }

  const rows = await db
    .select({
      id: applications.id,
      userId: applications.userId,
      companyId: applications.companyId,
      companyName: companies.name,
      roleTitle: applications.roleTitle,
      status: applications.status,
      channel: applications.channel,
      salaryRange: applications.salaryRange,
      appliedAt: applications.appliedAt,
      jdRawMd: applications.jdRawMd,
      jdStructuredJson: applications.jdStructuredJson,
      notesMd: applications.notesMd,
      isArchived: applications.isArchived,
      version: applications.version,
      createdAt: applications.createdAt,
      updatedAt: applications.updatedAt,
    })
    .from(applications)
    .innerJoin(
      companies,
      and(
        eq(companies.userId, actor.userId),
        eq(companies.id, applications.companyId),
      ),
    )
    .where(and(...conditions))
    .orderBy(desc(applications.updatedAt), desc(applications.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const items = hasMore ? rows.slice(0, limit) : rows
  const last = items[items.length - 1]
  return {
    items,
    nextCursor: hasMore && last ? formatCompositeCursor(last.updatedAt, last.id) : null,
    hasMore,
  }
}

export async function getApplicationBundle(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  options: GetApplicationBundleOptions = {},
) {
  assertUuid(applicationId, 'applicationId')
  const application = await getOwnedApplication(db, actor, applicationId)

  const [company, statusEventRows, communicationRows, assessmentRows, interviewRows] =
    await Promise.all([
      getOwnedCompany(db, actor, application.companyId),
      db
        .select()
        .from(applicationStatusEvents)
        .where(
          and(
            eq(applicationStatusEvents.userId, actor.userId),
            eq(applicationStatusEvents.applicationId, applicationId),
          ),
        )
        .orderBy(
          asc(applicationStatusEvents.occurredAt),
          asc(applicationStatusEvents.createdAt),
        ),
      db
        .select()
        .from(communications)
        .where(
          and(
            eq(communications.userId, actor.userId),
            eq(communications.applicationId, applicationId),
            eq(communications.isArchived, false),
          ),
        )
        .orderBy(desc(communications.occurredAt), desc(communications.createdAt)),
      db
        .select()
        .from(assessments)
        .where(
          and(
            eq(assessments.userId, actor.userId),
            eq(assessments.applicationId, applicationId),
            eq(assessments.isArchived, false),
          ),
        )
        .orderBy(desc(assessments.createdAt)),
      db
        .select()
        .from(interviews)
        .where(
          and(
            eq(interviews.userId, actor.userId),
            eq(interviews.applicationId, applicationId),
            eq(interviews.isArchived, false),
          ),
        )
        .orderBy(asc(interviews.roundNumber)),
    ])

  const communicationIds = communicationRows.map((row) => row.id)
  const assessmentIds = assessmentRows.map((row) => row.id)
  const interviewIds = interviewRows.map((row) => row.id)

  const [communicationAssetIds, assessmentAssetIds, recordingRows, snapshotRows] =
    await Promise.all([
      loadCommunicationAssetIds(db, actor, communicationIds),
      loadAssessmentAssetIds(db, actor, assessmentIds),
      loadRecordingsWithAssets(db, actor, interviewIds),
      db
        .select()
        .from(resumeSnapshots)
        .where(
          and(
            eq(resumeSnapshots.userId, actor.userId),
            eq(resumeSnapshots.applicationId, applicationId),
            eq(resumeSnapshots.isActive, true),
          ),
        )
        .limit(1),
    ])

  let activeSnapshot:
    | (ResumeSnapshotRow & {
        artifactCount: number
        currentArtifactCount: number
        totalArtifactCount: number
      })
    | null = null
  const snapshot = snapshotRows[0]
  if (snapshot) {
    const [artifactCountRows, currentArtifactCountRows] = await Promise.all([
      db
        .select({ value: count() })
        .from(resumeSnapshotArtifacts)
        .where(
          and(
            eq(resumeSnapshotArtifacts.userId, actor.userId),
            eq(resumeSnapshotArtifacts.snapshotId, snapshot.id),
          ),
        ),
      db
        .select({ value: count() })
        .from(resumeSnapshotArtifacts)
        .where(
          and(
            eq(resumeSnapshotArtifacts.userId, actor.userId),
            eq(resumeSnapshotArtifacts.snapshotId, snapshot.id),
            eq(resumeSnapshotArtifacts.isCurrent, true),
          ),
        ),
    ])
    const totalArtifactCount = artifactCountRows[0]?.value ?? 0
    const currentArtifactCount = currentArtifactCountRows[0]?.value ?? 0
    activeSnapshot = {
      ...snapshot,
      artifactCount: currentArtifactCount,
      currentArtifactCount,
      totalArtifactCount,
    }
  }

  const communicationsWithAssets = communicationRows.map((row) => ({
    ...row,
    assetIds: communicationAssetIds.get(row.id) ?? [],
  }))
  const assessmentsWithAssets = assessmentRows.map((row) => ({
    ...row,
    assetIds: assessmentAssetIds.get(row.id) ?? [],
  }))

  if (!options.compactForMcp) {
    return {
      application,
      company,
      statusEvents: statusEventRows,
      communications: communicationsWithAssets,
      assessments: assessmentsWithAssets,
      interviews: interviewRows,
      recordings: recordingRows,
      activeSnapshot,
    }
  }

  return {
    application: compactTextFields(application, ['notesMd']),
    company: compactTextFields(company, ['notesMd']),
    statusEvents: statusEventRows,
    communications: communicationsWithAssets,
    assessments: assessmentsWithAssets.map((row) =>
      compactTextFields(row, ['promptMd', 'submissionMd']),
    ),
    interviews: interviewRows.map((row) => compactTextFields(row, ['notesMd'])),
    recordings: recordingRows.map((row) => {
      const { transcriptSegmentsJson, aiSummaryMd, ...rest } = compactTextFields(row, [
        'transcriptMd',
      ])
      return {
        ...rest,
        transcriptSegmentCount: Array.isArray(transcriptSegmentsJson)
          ? transcriptSegmentsJson.length
          : 0,
        aiSummaryCharCount: aiSummaryMd.length,
      }
    }),
    activeSnapshot: activeSnapshot
      ? {
          id: activeSnapshot.id,
          sourceType: activeSnapshot.sourceType,
          label: activeSnapshot.label,
          intentSelected: activeSnapshot.intentSelected,
          extractionStatus: activeSnapshot.extractionStatus,
          textSource: activeSnapshot.textSource,
          isActive: activeSnapshot.isActive,
          artifactCount: activeSnapshot.artifactCount,
          currentArtifactCount: activeSnapshot.currentArtifactCount,
          totalArtifactCount: activeSnapshot.totalArtifactCount,
          markdownCharCount: activeSnapshot.markdownSnapshot?.length ?? 0,
          extractedTextCharCount: activeSnapshot.extractedTextSnapshot?.length ?? 0,
          createdAt: activeSnapshot.createdAt,
        }
      : null,
  }
}

export async function createApplication(
  db: AppDb,
  actor: ActorContext,
  input: CreateApplicationInput,
): Promise<ApplicationRow> {
  assertUuid(input.companyId, 'companyId')
  const company = await getOwnedCompany(db, actor, input.companyId)
  const status = input.status ? assertApplicationStatus(input.status) : 'saved'
  const now = new Date()
  const id = randomUUID()

  return db.transaction(async (tx) => {
    const rows = await tx
      .insert(applications)
      .values({
        id,
        userId: actor.userId,
        companyId: company.id,
        roleTitle: requiredText(input.roleTitle, 'roleTitle', 160),
        status,
        channel: optionalText(input.channel, 'channel', 80),
        salaryRange: optionalText(input.salaryRange, 'salaryRange', 80),
        appliedAt: parseDateInput(input.appliedAt, 'appliedAt'),
        jdRawMd: bodyText(input.jdRawMd, 'jdRawMd', 120_000),
        jdStructuredJson: input.jdStructuredJson ?? {},
        notesMd: bodyText(input.notesMd, 'notesMd', 100_000),
        isArchived: false,
        version: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    const application = rows[0]
    if (!application) {
      throw new AppError(500, 'APPLICATION_CREATE_FAILED', 'Failed to create application')
    }

    await tx.insert(applicationStatusEvents).values({
      id: randomUUID(),
      userId: actor.userId,
      applicationId: application.id,
      fromStatus: null,
      toStatus: status,
      note: null,
      occurredAt: now,
      createdAt: now,
    })

    return application
  })
}

export async function updateApplication(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  input: UpdateApplicationInput,
): Promise<ApplicationRow> {
  assertUuid(applicationId, 'applicationId')
  const expectedVersion = requireExpectedVersion(input.expectedVersion)

  if (input.companyId !== undefined) {
    assertUuid(input.companyId, 'companyId')
    await getOwnedCompany(db, actor, input.companyId)
  }

  return db.transaction(async (tx) => {
    const current = await getOwnedApplication(tx, actor, applicationId)
    const now = new Date()
    const changes: Partial<typeof applications.$inferInsert> = {
      version: expectedVersion + 1,
      updatedAt: now,
    }
    if (input.companyId !== undefined) changes.companyId = input.companyId
    if (input.roleTitle !== undefined) {
      changes.roleTitle = requiredText(input.roleTitle, 'roleTitle', 160)
    }
    let nextStatus: ApplicationStatus | undefined
    if (input.status !== undefined) {
      nextStatus = assertApplicationStatus(input.status)
      changes.status = nextStatus
    }
    if (input.channel !== undefined) {
      changes.channel = optionalText(input.channel, 'channel', 80)
    }
    if (input.salaryRange !== undefined) {
      changes.salaryRange = optionalText(input.salaryRange, 'salaryRange', 80)
    }
    if (input.appliedAt !== undefined) {
      changes.appliedAt = parseDateInput(input.appliedAt, 'appliedAt')
    }
    if (input.jdRawMd !== undefined) {
      changes.jdRawMd = bodyText(input.jdRawMd, 'jdRawMd', 120_000)
    }
    if (input.jdStructuredJson !== undefined) {
      changes.jdStructuredJson = input.jdStructuredJson
    }
    if (input.notesMd !== undefined) {
      changes.notesMd = bodyText(input.notesMd, 'notesMd', 100_000)
    }

    const rows = await tx
      .update(applications)
      .set(changes)
      .where(
        and(
          eq(applications.userId, actor.userId),
          eq(applications.id, applicationId),
          eq(applications.version, expectedVersion),
        ),
      )
      .returning()

    const application = rows[0]
    if (!application) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Application was modified by another request; refresh and retry',
        { details: { expectedVersion } },
      )
    }

    if (nextStatus !== undefined && nextStatus !== current.status) {
      await tx.insert(applicationStatusEvents).values({
        id: randomUUID(),
        userId: actor.userId,
        applicationId,
        fromStatus: current.status,
        toStatus: nextStatus,
        note:
          input.statusNote === undefined
            ? null
            : input.statusNote === null
              ? null
              : bodyText(input.statusNote, 'statusNote', 2000),
        occurredAt: now,
        createdAt: now,
      })
    }

    return application
  })
}

export async function archiveApplication(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
): Promise<ApplicationRow> {
  assertUuid(applicationId, 'applicationId')
  const rows = await db
    .update(applications)
    .set({
      isArchived: true,
      version: sql`${applications.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(applications.userId, actor.userId), eq(applications.id, applicationId)),
    )
    .returning()

  const application = rows[0]
  if (!application) {
    throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found')
  }
  return application
}

// ============================================================================
// Communications
// ============================================================================

export async function listCommunications(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
): Promise<Array<CommunicationRow & { assetIds: string[] }>> {
  assertUuid(applicationId, 'applicationId')
  await getOwnedApplication(db, actor, applicationId)

  const rows = await db
    .select()
    .from(communications)
    .where(
      and(
        eq(communications.userId, actor.userId),
        eq(communications.applicationId, applicationId),
        eq(communications.isArchived, false),
      ),
    )
    .orderBy(desc(communications.occurredAt), desc(communications.createdAt))

  const assetIds = await loadCommunicationAssetIds(
    db,
    actor,
    rows.map((row) => row.id),
  )
  return rows.map((row) => ({ ...row, assetIds: assetIds.get(row.id) ?? [] }))
}

export async function createCommunication(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  input: CreateCommunicationInput,
): Promise<CommunicationRow & { assetIds: string[] }> {
  assertUuid(applicationId, 'applicationId')
  await getOwnedApplication(db, actor, applicationId)
  const assetIds = normalizeAssetIds(input.assetIds) ?? []
  await assertOwnedReadyAssets(db, actor, assetIds)

  const now = new Date()
  const id = randomUUID()

  return db.transaction(async (tx) => {
    const rows = await tx
      .insert(communications)
      .values({
        id,
        userId: actor.userId,
        applicationId,
        occurredAt: parseDateInput(input.occurredAt, 'occurredAt') ?? now,
        channel: optionalText(input.channel, 'channel', 80) ?? 'other',
        contactRole: optionalText(input.contactRole, 'contactRole', 120),
        contactName: optionalText(input.contactName, 'contactName', 160),
        summaryMd: bodyText(input.summaryMd, 'summaryMd', 100_000),
        isArchived: false,
        version: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    const communication = rows[0]
    if (!communication) {
      throw new AppError(
        500,
        'COMMUNICATION_CREATE_FAILED',
        'Failed to create communication',
      )
    }

    if (assetIds.length > 0) {
      await tx.insert(communicationAssets).values(
        assetIds.map((assetId) => ({
          userId: actor.userId,
          communicationId: communication.id,
          assetId,
        })),
      )
    }

    return { ...communication, assetIds }
  })
}

export async function updateCommunication(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  commId: string,
  input: UpdateCommunicationInput,
): Promise<CommunicationRow & { assetIds: string[] }> {
  assertUuid(applicationId, 'applicationId')
  assertUuid(commId, 'commId')
  const expectedVersion = requireExpectedVersion(input.expectedVersion)
  await getOwnedApplication(db, actor, applicationId)
  const nextAssetIds = normalizeAssetIds(input.assetIds)
  if (nextAssetIds !== undefined) {
    await assertOwnedReadyAssets(db, actor, nextAssetIds)
  }

  return db.transaction(async (tx) => {
    const now = new Date()
    const changes: Partial<typeof communications.$inferInsert> = {
      version: expectedVersion + 1,
      updatedAt: now,
    }
    if (input.occurredAt !== undefined) {
      const occurredAt = parseDateInput(input.occurredAt, 'occurredAt')
      if (occurredAt) changes.occurredAt = occurredAt
    }
    if (input.channel !== undefined) {
      changes.channel = optionalText(input.channel, 'channel', 80) ?? 'other'
    }
    if (input.contactRole !== undefined) {
      changes.contactRole = optionalText(input.contactRole, 'contactRole', 120)
    }
    if (input.contactName !== undefined) {
      changes.contactName = optionalText(input.contactName, 'contactName', 160)
    }
    if (input.summaryMd !== undefined) {
      changes.summaryMd = bodyText(input.summaryMd, 'summaryMd', 100_000)
    }

    const rows = await tx
      .update(communications)
      .set(changes)
      .where(
        and(
          eq(communications.userId, actor.userId),
          eq(communications.id, commId),
          eq(communications.applicationId, applicationId),
          eq(communications.version, expectedVersion),
        ),
      )
      .returning()

    const communication = rows[0]
    if (!communication) {
      const existing = await tx
        .select({ id: communications.id })
        .from(communications)
        .where(
          and(
            eq(communications.userId, actor.userId),
            eq(communications.id, commId),
            eq(communications.applicationId, applicationId),
          ),
        )
        .limit(1)
      if (!existing[0]) {
        throw new AppError(404, 'COMMUNICATION_NOT_FOUND', 'Communication not found')
      }
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Communication was modified by another request; refresh and retry',
        { details: { expectedVersion } },
      )
    }

    if (nextAssetIds !== undefined) {
      await tx
        .delete(communicationAssets)
        .where(
          and(
            eq(communicationAssets.userId, actor.userId),
            eq(communicationAssets.communicationId, commId),
          ),
        )
      if (nextAssetIds.length > 0) {
        await tx.insert(communicationAssets).values(
          nextAssetIds.map((assetId) => ({
            userId: actor.userId,
            communicationId: commId,
            assetId,
          })),
        )
      }
    }

    const assetRows = await tx
      .select({ assetId: communicationAssets.assetId })
      .from(communicationAssets)
      .where(
        and(
          eq(communicationAssets.userId, actor.userId),
          eq(communicationAssets.communicationId, commId),
        ),
      )
      .orderBy(asc(communicationAssets.createdAt))

    return { ...communication, assetIds: assetRows.map((row) => row.assetId) }
  })
}

export async function archiveCommunication(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  commId: string,
): Promise<CommunicationRow> {
  assertUuid(applicationId, 'applicationId')
  assertUuid(commId, 'commId')
  await getOwnedApplication(db, actor, applicationId)

  const rows = await db
    .update(communications)
    .set({
      isArchived: true,
      version: sql`${communications.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(communications.userId, actor.userId),
        eq(communications.id, commId),
        eq(communications.applicationId, applicationId),
      ),
    )
    .returning()

  const communication = rows[0]
  if (!communication) {
    throw new AppError(404, 'COMMUNICATION_NOT_FOUND', 'Communication not found')
  }
  return communication
}

// ============================================================================
// Assessments
// ============================================================================

export async function listAssessments(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
): Promise<Array<AssessmentRow & { assetIds: string[] }>> {
  assertUuid(applicationId, 'applicationId')
  await getOwnedApplication(db, actor, applicationId)

  const rows = await db
    .select()
    .from(assessments)
    .where(
      and(
        eq(assessments.userId, actor.userId),
        eq(assessments.applicationId, applicationId),
        eq(assessments.isArchived, false),
      ),
    )
    .orderBy(desc(assessments.createdAt))

  const assetIds = await loadAssessmentAssetIds(
    db,
    actor,
    rows.map((row) => row.id),
  )
  return rows.map((row) => ({ ...row, assetIds: assetIds.get(row.id) ?? [] }))
}

export async function createAssessment(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  input: CreateAssessmentInput,
): Promise<AssessmentRow & { assetIds: string[] }> {
  assertUuid(applicationId, 'applicationId')
  await getOwnedApplication(db, actor, applicationId)
  const assetIds = normalizeAssetIds(input.assetIds) ?? []
  await assertOwnedReadyAssets(db, actor, assetIds)

  const now = new Date()
  const id = randomUUID()

  return db.transaction(async (tx) => {
    const rows = await tx
      .insert(assessments)
      .values({
        id,
        userId: actor.userId,
        applicationId,
        kind: optionalText(input.kind, 'kind', 80) ?? 'online_test',
        platform: optionalText(input.platform, 'platform', 120),
        takenAt: parseDateInput(input.takenAt, 'takenAt'),
        promptMd: bodyText(input.promptMd, 'promptMd', 120_000),
        submissionMd: bodyText(input.submissionMd, 'submissionMd', 120_000),
        repoUrl: optionalText(input.repoUrl, 'repoUrl', 1000),
        reviewMd: bodyText(input.reviewMd, 'reviewMd', 120_000),
        outcome: optionalText(input.outcome, 'outcome', 80),
        isArchived: false,
        version: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    const assessment = rows[0]
    if (!assessment) {
      throw new AppError(500, 'ASSESSMENT_CREATE_FAILED', 'Failed to create assessment')
    }

    if (assetIds.length > 0) {
      await tx.insert(assessmentAssets).values(
        assetIds.map((assetId) => ({
          userId: actor.userId,
          assessmentId: assessment.id,
          assetId,
        })),
      )
    }

    return { ...assessment, assetIds }
  })
}

export async function updateAssessment(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  assessmentId: string,
  input: UpdateAssessmentInput,
): Promise<AssessmentRow & { assetIds: string[] }> {
  assertUuid(applicationId, 'applicationId')
  assertUuid(assessmentId, 'assessmentId')
  const expectedVersion = requireExpectedVersion(input.expectedVersion)
  await getOwnedApplication(db, actor, applicationId)
  const nextAssetIds = normalizeAssetIds(input.assetIds)
  if (nextAssetIds !== undefined) {
    await assertOwnedReadyAssets(db, actor, nextAssetIds)
  }

  return db.transaction(async (tx) => {
    const now = new Date()
    const changes: Partial<typeof assessments.$inferInsert> = {
      version: expectedVersion + 1,
      updatedAt: now,
    }
    if (input.kind !== undefined) {
      changes.kind = optionalText(input.kind, 'kind', 80) ?? 'online_test'
    }
    if (input.platform !== undefined) {
      changes.platform = optionalText(input.platform, 'platform', 120)
    }
    if (input.takenAt !== undefined) {
      changes.takenAt = parseDateInput(input.takenAt, 'takenAt')
    }
    if (input.promptMd !== undefined) {
      changes.promptMd = bodyText(input.promptMd, 'promptMd', 120_000)
    }
    if (input.submissionMd !== undefined) {
      changes.submissionMd = bodyText(input.submissionMd, 'submissionMd', 120_000)
    }
    if (input.repoUrl !== undefined) {
      changes.repoUrl = optionalText(input.repoUrl, 'repoUrl', 1000)
    }
    if (input.reviewMd !== undefined) {
      changes.reviewMd = bodyText(input.reviewMd, 'reviewMd', 120_000)
    }
    if (input.outcome !== undefined) {
      changes.outcome = optionalText(input.outcome, 'outcome', 80)
    }

    const rows = await tx
      .update(assessments)
      .set(changes)
      .where(
        and(
          eq(assessments.userId, actor.userId),
          eq(assessments.id, assessmentId),
          eq(assessments.applicationId, applicationId),
          eq(assessments.version, expectedVersion),
        ),
      )
      .returning()

    const assessment = rows[0]
    if (!assessment) {
      const existing = await tx
        .select({ id: assessments.id })
        .from(assessments)
        .where(
          and(
            eq(assessments.userId, actor.userId),
            eq(assessments.id, assessmentId),
            eq(assessments.applicationId, applicationId),
          ),
        )
        .limit(1)
      if (!existing[0]) {
        throw new AppError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment not found')
      }
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Assessment was modified by another request; refresh and retry',
        { details: { expectedVersion } },
      )
    }

    if (nextAssetIds !== undefined) {
      await tx
        .delete(assessmentAssets)
        .where(
          and(
            eq(assessmentAssets.userId, actor.userId),
            eq(assessmentAssets.assessmentId, assessmentId),
          ),
        )
      if (nextAssetIds.length > 0) {
        await tx.insert(assessmentAssets).values(
          nextAssetIds.map((assetId) => ({
            userId: actor.userId,
            assessmentId,
            assetId,
          })),
        )
      }
    }

    const assetRows = await tx
      .select({ assetId: assessmentAssets.assetId })
      .from(assessmentAssets)
      .where(
        and(
          eq(assessmentAssets.userId, actor.userId),
          eq(assessmentAssets.assessmentId, assessmentId),
        ),
      )
      .orderBy(asc(assessmentAssets.createdAt))

    return { ...assessment, assetIds: assetRows.map((row) => row.assetId) }
  })
}

export async function archiveAssessment(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  assessmentId: string,
): Promise<AssessmentRow> {
  assertUuid(applicationId, 'applicationId')
  assertUuid(assessmentId, 'assessmentId')
  await getOwnedApplication(db, actor, applicationId)

  const rows = await db
    .update(assessments)
    .set({
      isArchived: true,
      version: sql`${assessments.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(assessments.userId, actor.userId),
        eq(assessments.id, assessmentId),
        eq(assessments.applicationId, applicationId),
      ),
    )
    .returning()

  const assessment = rows[0]
  if (!assessment) {
    throw new AppError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment not found')
  }
  return assessment
}

// ============================================================================
// Interviews
// ============================================================================

export async function listInterviews(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
): Promise<InterviewRow[]> {
  assertUuid(applicationId, 'applicationId')
  await getOwnedApplication(db, actor, applicationId)

  return db
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.userId, actor.userId),
        eq(interviews.applicationId, applicationId),
        eq(interviews.isArchived, false),
      ),
    )
    .orderBy(asc(interviews.roundNumber))
}

export async function getInterviewDetail(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  interviewId: string,
) {
  assertUuid(applicationId, 'applicationId')
  assertUuid(interviewId, 'interviewId')
  await getOwnedApplication(db, actor, applicationId)

  const rows = await db
    .select()
    .from(interviews)
    .where(
      and(
        eq(interviews.userId, actor.userId),
        eq(interviews.id, interviewId),
        eq(interviews.applicationId, applicationId),
      ),
    )
    .limit(1)

  const interview = rows[0]
  if (!interview) {
    throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found')
  }

  const recordingRows = await loadRecordingsWithAssets(db, actor, [interview.id])
  return { interview, recordings: recordingRows }
}

export async function createInterview(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  input: CreateInterviewInput,
): Promise<InterviewRow> {
  assertUuid(applicationId, 'applicationId')
  await getOwnedApplication(db, actor, applicationId)

  let roundNumber = normalizeRoundNumber(input.roundNumber)
  if (roundNumber === undefined) {
    const lastRows = await db
      .select({ roundNumber: interviews.roundNumber })
      .from(interviews)
      .where(
        and(
          eq(interviews.userId, actor.userId),
          eq(interviews.applicationId, applicationId),
        ),
      )
      .orderBy(desc(interviews.roundNumber))
      .limit(1)
    roundNumber = (lastRows[0]?.roundNumber ?? 0) + 1
  }

  const now = new Date()
  const id = randomUUID()
  const roundName = requiredText(
    input.roundName ?? `Round ${roundNumber}`,
    'roundName',
    160,
  )

  try {
    const rows = await db
      .insert(interviews)
      .values({
        id,
        userId: actor.userId,
        applicationId,
        roundNumber,
        roundName,
        scheduledAt: parseDateInput(input.scheduledAt, 'scheduledAt'),
        format: optionalText(input.format, 'format', 80),
        interviewerInfo: optionalText(input.interviewerInfo, 'interviewerInfo', 2000),
        notesMd: bodyText(input.notesMd, 'notesMd', 100_000),
        qaItemsJson: normalizeQaItems(input.qaItemsJson),
        reflectionMd: bodyText(input.reflectionMd, 'reflectionMd', 100_000),
        rating: normalizeRating(input.rating),
        outcome: optionalText(input.outcome, 'outcome', 80),
        isArchived: false,
        version: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning()

    const interview = rows[0]
    if (!interview) {
      throw new AppError(500, 'INTERVIEW_CREATE_FAILED', 'Failed to create interview')
    }
    return interview
  } catch (error) {
    if (isUniqueViolation(error, 'interviews_active_round_uidx')) {
      throw new AppError(
        409,
        'ROUND_NUMBER_CONFLICT',
        `An active interview already exists for round ${roundNumber}`,
        { details: { roundNumber } },
      )
    }
    if (isUniqueViolation(error)) {
      const existing = await db
        .select({ id: interviews.id })
        .from(interviews)
        .where(
          and(
            eq(interviews.userId, actor.userId),
            eq(interviews.applicationId, applicationId),
            eq(interviews.roundNumber, roundNumber),
            eq(interviews.isArchived, false),
          ),
        )
        .limit(1)
      if (existing[0]) {
        throw new AppError(
          409,
          'ROUND_NUMBER_CONFLICT',
          `An active interview already exists for round ${roundNumber}`,
          { details: { roundNumber } },
        )
      }
    }
    throw error
  }
}

export async function updateInterview(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  interviewId: string,
  input: UpdateInterviewInput,
): Promise<InterviewRow> {
  assertUuid(applicationId, 'applicationId')
  assertUuid(interviewId, 'interviewId')
  const expectedVersion = requireExpectedVersion(input.expectedVersion)
  await getOwnedApplication(db, actor, applicationId)

  const changes: Partial<typeof interviews.$inferInsert> = {
    version: expectedVersion + 1,
    updatedAt: new Date(),
  }
  if (input.qaItemsJson !== undefined) {
    changes.qaItemsJson = normalizeQaItems(input.qaItemsJson)
  }
  if (input.notesMd !== undefined) changes.notesMd = bodyText(input.notesMd, 'notesMd', 100_000)
  if (input.reflectionMd !== undefined) {
    changes.reflectionMd = bodyText(input.reflectionMd, 'reflectionMd', 100_000)
  }
  if (input.rating !== undefined) changes.rating = normalizeRating(input.rating)
  if (input.outcome !== undefined) {
    changes.outcome = optionalText(input.outcome, 'outcome', 80)
  }
  if (input.scheduledAt !== undefined) {
    changes.scheduledAt = parseDateInput(input.scheduledAt, 'scheduledAt')
  }
  if (input.format !== undefined) {
    changes.format = optionalText(input.format, 'format', 80)
  }
  if (input.interviewerInfo !== undefined) {
    changes.interviewerInfo = optionalText(input.interviewerInfo, 'interviewerInfo', 2000)
  }
  if (input.roundName !== undefined) {
    changes.roundName = requiredText(input.roundName, 'roundName', 160)
  }

  const rows = await db
    .update(interviews)
    .set(changes)
    .where(
      and(
        eq(interviews.userId, actor.userId),
        eq(interviews.id, interviewId),
        eq(interviews.applicationId, applicationId),
        eq(interviews.version, expectedVersion),
      ),
    )
    .returning()

  const interview = rows[0]
  if (!interview) {
    const existing = await db
      .select({ id: interviews.id })
      .from(interviews)
      .where(
        and(
          eq(interviews.userId, actor.userId),
          eq(interviews.id, interviewId),
          eq(interviews.applicationId, applicationId),
        ),
      )
      .limit(1)
    if (!existing[0]) {
      throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found')
    }
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Interview was modified by another request; refresh and retry',
      { details: { expectedVersion } },
    )
  }
  return interview
}

export async function archiveInterview(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  interviewId: string,
): Promise<InterviewRow> {
  assertUuid(applicationId, 'applicationId')
  assertUuid(interviewId, 'interviewId')
  await getOwnedApplication(db, actor, applicationId)

  const rows = await db
    .update(interviews)
    .set({
      isArchived: true,
      version: sql`${interviews.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(interviews.userId, actor.userId),
        eq(interviews.id, interviewId),
        eq(interviews.applicationId, applicationId),
      ),
    )
    .returning()

  const interview = rows[0]
  if (!interview) {
    throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found')
  }
  return interview
}
