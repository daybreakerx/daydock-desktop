import { randomUUID } from 'node:crypto'
import {
  and,
  count,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { AppDb } from '../../db/types'
import {
  aiContextNotes,
  applications,
  assessments,
  auditLogs,
  communications,
  companies,
  interviews,
  prepMaterials,
  questionBank,
  questionOccurrences,
  recordings,
  resumes,
} from '../../db/schema'
import { AppError } from '../../lib/errors'
import { escapeLikePattern } from '../../lib/http'
import type { ActorContext } from '../auth/types'

// ============================================================================
// Shared types, constants & row aliases
// ============================================================================

type Tx = Parameters<Parameters<AppDb['transaction']>[0]>[0]

type PrepMaterialRow = typeof prepMaterials.$inferSelect
type QuestionRow = typeof questionBank.$inferSelect
type QuestionOccurrenceRow = typeof questionOccurrences.$inferSelect

export const PREP_SCOPES = ['application', 'company', 'general'] as const
export type PrepScope = (typeof PREP_SCOPES)[number]

export const PREP_KINDS = [
  'guide',
  'company_research',
  'project_deep_dive',
  'system_design',
  'behavioral',
  'checklist',
  'other',
] as const
export type PrepKind = (typeof PREP_KINDS)[number]

export const PREP_WRITE_MODES = ['replace', 'append_section'] as const
export type PrepWriteMode = (typeof PREP_WRITE_MODES)[number]

export const QUESTION_DIFFICULTIES = ['easy', 'medium', 'hard'] as const
export type QuestionDifficulty = (typeof QUESTION_DIFFICULTIES)[number]

export const QUESTION_MASTERIES = ['unseen', 'learning', 'confident', 'mastered'] as const
export type QuestionMastery = (typeof QUESTION_MASTERIES)[number]

export const QUESTION_CATEGORIES = [
  'algorithm',
  'system_design',
  'backend',
  'frontend',
  'database',
  'network',
  'os',
  'ai_llm',
  'project',
  'behavioral',
  'general',
] as const
export type QuestionCategory = (typeof QUESTION_CATEGORIES)[number]

export const ARCHIVABLE_ENTITY_TYPES = [
  'company',
  'application',
  'communication',
  'assessment',
  'interview',
  'recording',
  'resume',
  'ai_context_note',
  'prep_material',
  'question',
] as const
export type ArchivableEntityType = (typeof ARCHIVABLE_ENTITY_TYPES)[number]

export interface PrepMaterialListItem {
  id: string
  scope: PrepScope
  applicationId: string | null
  companyId: string | null
  companyName: string | null
  applicationRoleTitle: string | null
  title: string
  kind: string
  generatedByAgent: boolean
  sourceMetaJson: Record<string, unknown>
  tags: string[]
  isArchived: boolean
  version: number
  createdAt: Date
  updatedAt: Date
  contentCharCount: number
  contentPreview: string
}

export interface PrepMaterialDetail extends Omit<PrepMaterialRow, 'sourceMetaJson'> {
  sourceMetaJson: Record<string, unknown>
  companyName: string | null
  applicationRoleTitle: string | null
}

export interface ListPrepMaterialsOptions {
  scope?: PrepScope
  applicationId?: string
  companyId?: string
  kind?: string
  tag?: string
  q?: string
  includeArchived?: boolean
  cursor?: string
  limit?: number
}

export interface PrepMaterialListResult {
  items: PrepMaterialListItem[]
  nextCursor: string | null
  hasMore: boolean
}

export interface CreatePrepMaterialInput {
  scope: PrepScope
  applicationId?: string | null
  companyId?: string | null
  title: string
  kind?: string
  contentMd?: string
  generatedByAgent?: boolean
  sourceMetaJson?: Record<string, unknown>
  tags?: string[]
}

export interface UpdatePrepMaterialInput {
  expectedVersion: number
  title?: string
  kind?: string
  contentMd?: string
  writeMode?: PrepWriteMode
  sectionHeading?: string
  generatedByAgent?: boolean
  sourceMetaJson?: Record<string, unknown>
  tags?: string[]
}

export interface QuestionCompanySummary {
  id: string
  name: string
  count: number
}

export interface QuestionListItem extends QuestionRow {
  occurrenceCount: number
  companies: QuestionCompanySummary[]
}

export interface SearchQuestionsOptions {
  q?: string
  category?: string
  tag?: string
  difficulty?: QuestionDifficulty
  mastery?: QuestionMastery
  companyId?: string
  includeArchived?: boolean
  cursor?: string
  limit?: number
}

export interface SearchQuestionsResult {
  items: QuestionListItem[]
  nextCursor: string | null
  hasMore: boolean
}

export interface QuestionOccurrenceInput {
  companyId?: string | null
  interviewId?: string | null
  assessmentId?: string | null
  occurredAt?: string | Date | null
}

export interface QuestionOccurrenceView extends QuestionOccurrenceRow {
  companyName: string | null
  roundNumber: number | null
  roundName: string | null
  applicationId: string | null
  assessmentKind: string | null
  assessmentPlatform: string | null
  interview: {
    roundNumber: number
    roundName: string
    applicationId: string
  } | null
  assessment: {
    kind: string
    platform: string | null
  } | null
}

export interface QuestionDetail extends QuestionRow {
  occurrences: QuestionOccurrenceView[]
  occurrenceCount: number
  companies: QuestionCompanySummary[]
}

export interface CreateQuestionInput {
  questionMd: string
  answerMd?: string
  followUpsMd?: string
  category?: string
  tags?: string[]
  difficulty?: QuestionDifficulty
  mastery?: QuestionMastery
  occurrence?: QuestionOccurrenceInput | null
}

export interface UpdateQuestionInput {
  expectedVersion: number
  questionMd?: string
  answerMd?: string
  followUpsMd?: string
  category?: string
  tags?: string[]
  difficulty?: QuestionDifficulty
  mastery?: QuestionMastery
  occurrence?: QuestionOccurrenceInput | null
}

export interface ArchiveRecordResult {
  entityType: ArchivableEntityType
  id: string
  archived: true
  version: number
}

interface ResolvedQuestionOccurrence {
  companyId: string | null
  interviewId: string | null
  assessmentId: string | null
  occurredAt: Date
}

interface RevisionHistoryEntry {
  version: number
  savedAt: string
  charCount: number
  excerpt: string
}

// ============================================================================
// Validation & normalization helpers
// ============================================================================

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFAULT_LIST_LIMIT = 20
const MAX_LIST_LIMIT = 50
const MAX_PREP_TITLE_LENGTH = 200
const MAX_PREP_KIND_LENGTH = 60
const MAX_PREP_CONTENT_LENGTH = 300_000
const MAX_TAG_LENGTH = 40
const MAX_TAGS = 20
const MAX_SEARCH_QUERY_LENGTH = 120
const MAX_QUESTION_LENGTH = 20_000
const MAX_ANSWER_LENGTH = 100_000
const MAX_FOLLOW_UPS_LENGTH = 50_000
const MAX_REVISION_HISTORY_ENTRIES = 10
const CONTENT_PREVIEW_LENGTH = 180
const REVISION_EXCERPT_LENGTH = 240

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

function normalizeOptionalUuid(
  value: string | null | undefined,
  field: string,
): string | null {
  if (value === undefined || value === null) return null
  return assertUuid(value, field)
}

function requireExpectedVersion(value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new AppError(
      400,
      'INVALID_EXPECTED_VERSION',
      'expectedVersion must be a positive integer',
    )
  }
  return value
}

function requiredText(
  value: string | null | undefined,
  field: string,
  maxLength: number,
): string {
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

function optionalText(
  value: string | null | undefined,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a string`)
  }
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > maxLength) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${field} must be at most ${maxLength} characters`,
    )
  }
  return trimmed
}

function bodyText(
  value: string | null | undefined,
  field: string,
  maxLength: number,
): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a string`)
  }
  if (value.length > maxLength) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `${field} must be at most ${maxLength} characters`,
    )
  }
  return value
}

function optionalBoolean(
  value: boolean | null | undefined,
  field: string,
): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a boolean`)
  }
  return value
}

function normalizeTags(value: string[] | null | undefined): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'tags must be an array of strings')
  }

  const result: string[] = []
  const seen = new Set<string>()
  for (const tag of value) {
    if (typeof tag !== 'string') {
      throw new AppError(400, 'VALIDATION_ERROR', 'tags must be an array of strings')
    }
    const trimmed = tag.trim()
    if (!trimmed) continue
    if (trimmed.length > MAX_TAG_LENGTH) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `each tag must be at most ${MAX_TAG_LENGTH} characters`,
      )
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  if (result.length > MAX_TAGS) {
    throw new AppError(400, 'VALIDATION_ERROR', `at most ${MAX_TAGS} tags are allowed`)
  }
  return result
}

function normalizeFilterText(
  value: string | null | undefined,
  field: string,
): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a string`)
  }
  const trimmed = value.trim()
  return trimmed || undefined
}

function normalizeLimit(limit?: number | null): number {
  if (limit === undefined || limit === null || !Number.isFinite(limit)) {
    return DEFAULT_LIST_LIMIT
  }
  return Math.min(MAX_LIST_LIMIT, Math.max(1, Math.trunc(limit)))
}

function normalizeSearchQuery(q?: string | null): string | undefined {
  if (q === undefined || q === null) return undefined
  if (typeof q !== 'string') {
    throw new AppError(400, 'INVALID_QUERY', 'q must be a string')
  }
  const trimmed = q.trim()
  if (!trimmed) return undefined
  if (trimmed.length > MAX_SEARCH_QUERY_LENGTH) {
    throw new AppError(
      400,
      'INVALID_QUERY',
      `q must be at most ${MAX_SEARCH_QUERY_LENGTH} characters`,
    )
  }
  return trimmed
}

interface CompositeCursor {
  updatedAt: Date
  id: string | null
}

function parseCompositeCursor(cursor?: string | null): CompositeCursor | null {
  if (cursor === undefined || cursor === null || cursor === '') return null
  if (typeof cursor !== 'string') {
    throw new AppError(
      400,
      'INVALID_CURSOR',
      'cursor must be an ISO timestamp or pagination cursor',
    )
  }

  const raw = cursor.trim()
  if (!raw) return null

  const separatorIndex = raw.indexOf('|')
  const datePart = separatorIndex === -1 ? raw : raw.slice(0, separatorIndex)
  const idPart = separatorIndex === -1 ? null : raw.slice(separatorIndex + 1)
  const updatedAt = new Date(datePart)
  if (Number.isNaN(updatedAt.getTime())) {
    throw new AppError(
      400,
      'INVALID_CURSOR',
      'cursor must be an ISO timestamp or pagination cursor',
    )
  }
  if (idPart !== null && !UUID_RE.test(idPart)) {
    throw new AppError(400, 'INVALID_CURSOR', 'cursor contains an invalid identifier')
  }
  return { updatedAt, id: idPart }
}

function normalizeScope(value: PrepScope | string | null | undefined): PrepScope | undefined {
  if (value === undefined || value === null) return undefined
  if (!(PREP_SCOPES as readonly string[]).includes(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `scope must be one of: ${PREP_SCOPES.join(', ')}`,
    )
  }
  return value as PrepScope
}

function normalizeWriteMode(
  value: PrepWriteMode | string | null | undefined,
): PrepWriteMode {
  if (value === undefined || value === null) return 'replace'
  if (!(PREP_WRITE_MODES as readonly string[]).includes(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `writeMode must be one of: ${PREP_WRITE_MODES.join(', ')}`,
    )
  }
  return value as PrepWriteMode
}

function normalizeDifficulty(
  value: QuestionDifficulty | string | null | undefined,
): QuestionDifficulty | undefined {
  if (value === undefined || value === null) return undefined
  if (!(QUESTION_DIFFICULTIES as readonly string[]).includes(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `difficulty must be one of: ${QUESTION_DIFFICULTIES.join(', ')}`,
    )
  }
  return value as QuestionDifficulty
}

function normalizeMastery(
  value: QuestionMastery | string | null | undefined,
): QuestionMastery | undefined {
  if (value === undefined || value === null) return undefined
  if (!(QUESTION_MASTERIES as readonly string[]).includes(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `mastery must be one of: ${QUESTION_MASTERIES.join(', ')}`,
    )
  }
  return value as QuestionMastery
}

function normalizeCategory(value: string | null | undefined): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(400, 'VALIDATION_ERROR', 'category is required')
  }
  return value.trim()
}

function readJsonObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function requireJsonObject(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

function parseOccurrenceDate(value: string | Date | null | undefined): Date {
  if (value === undefined || value === null || value === '') return new Date()
  const parsed = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(400, 'VALIDATION_ERROR', 'occurredAt must be a valid ISO date')
  }
  return parsed
}

function assertArchivableEntityType(value: string): ArchivableEntityType {
  if (!(ARCHIVABLE_ENTITY_TYPES as readonly string[]).includes(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `entityType must be one of: ${ARCHIVABLE_ENTITY_TYPES.join(', ')}`,
    )
  }
  return value as ArchivableEntityType
}

// ============================================================================
// Ownership helpers
// ============================================================================

async function getOwnedPrepMaterialRow(
  db: AppDb,
  actor: ActorContext,
  prepId: string,
): Promise<PrepMaterialRow> {
  assertUuidOrNotFound(prepId, 'PREP_MATERIAL_NOT_FOUND', 'Prep material not found')
  const rows = await db
    .select()
    .from(prepMaterials)
    .where(and(eq(prepMaterials.userId, actor.userId), eq(prepMaterials.id, prepId)))
    .limit(1)

  const row = rows[0]
  if (!row) {
    throw new AppError(404, 'PREP_MATERIAL_NOT_FOUND', 'Prep material not found')
  }
  return row
}

async function getOwnedQuestionRow(
  db: AppDb,
  actor: ActorContext,
  questionId: string,
): Promise<QuestionRow> {
  assertUuidOrNotFound(questionId, 'QUESTION_NOT_FOUND', 'Question not found')
  const rows = await db
    .select()
    .from(questionBank)
    .where(and(eq(questionBank.userId, actor.userId), eq(questionBank.id, questionId)))
    .limit(1)

  const row = rows[0]
  if (!row) {
    throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question not found')
  }
  return row
}

async function getOwnedApplicationCompanyId(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
): Promise<string> {
  const rows = await db
    .select({ id: applications.id, companyId: applications.companyId })
    .from(applications)
    .where(
      and(eq(applications.userId, actor.userId), eq(applications.id, applicationId)),
    )
    .limit(1)

  const application = rows[0]
  if (!application) {
    throw new AppError(404, 'APPLICATION_NOT_FOUND', 'Application not found')
  }
  return application.companyId
}

// ============================================================================
// A. Prep materials
// ============================================================================

export async function listPrepMaterials(
  db: AppDb,
  actor: ActorContext,
  options: ListPrepMaterialsOptions = {},
): Promise<PrepMaterialListResult> {
  const limit = normalizeLimit(options.limit)
  const conditions: SQL[] = [eq(prepMaterials.userId, actor.userId)]

  if (!options.includeArchived) {
    conditions.push(eq(prepMaterials.isArchived, false))
  }

  const scope = normalizeScope(options.scope)
  if (scope) {
    conditions.push(eq(prepMaterials.scope, scope))
  }

  if (options.applicationId !== undefined && options.applicationId !== null) {
    conditions.push(
      eq(prepMaterials.applicationId, assertUuid(options.applicationId, 'applicationId')),
    )
  }

  if (options.companyId !== undefined && options.companyId !== null) {
    conditions.push(
      eq(prepMaterials.companyId, assertUuid(options.companyId, 'companyId')),
    )
  }

  const kind = normalizeFilterText(options.kind, 'kind')
  if (kind) {
    conditions.push(eq(prepMaterials.kind, kind))
  }

  const tag = normalizeFilterText(options.tag, 'tag')
  if (tag) {
    conditions.push(sql`${tag} = ANY(${prepMaterials.tags})`)
  }

  const q = normalizeSearchQuery(options.q)
  if (q) {
    const pattern = `%${escapeLikePattern(q)}%`
    const searchCondition = or(
      ilike(prepMaterials.title, pattern),
      ilike(prepMaterials.contentMd, pattern),
    )
    if (searchCondition) conditions.push(searchCondition)
  }

  const cursor = parseCompositeCursor(options.cursor)
  if (cursor) {
    if (cursor.id) {
      const cursorCondition = or(
        lt(prepMaterials.updatedAt, cursor.updatedAt),
        and(
          eq(prepMaterials.updatedAt, cursor.updatedAt),
          lt(prepMaterials.id, cursor.id),
        ),
      )
      if (cursorCondition) conditions.push(cursorCondition)
    } else {
      conditions.push(lt(prepMaterials.updatedAt, cursor.updatedAt))
    }
  }

  const rows = await db
    .select({
      id: prepMaterials.id,
      scope: prepMaterials.scope,
      applicationId: prepMaterials.applicationId,
      companyId: prepMaterials.companyId,
      companyName: companies.name,
      applicationRoleTitle: applications.roleTitle,
      title: prepMaterials.title,
      kind: prepMaterials.kind,
      generatedByAgent: prepMaterials.generatedByAgent,
      sourceMetaJson: prepMaterials.sourceMetaJson,
      tags: prepMaterials.tags,
      isArchived: prepMaterials.isArchived,
      version: prepMaterials.version,
      createdAt: prepMaterials.createdAt,
      updatedAt: prepMaterials.updatedAt,
      contentCharCount:
        sql<number>`coalesce(char_length(${prepMaterials.contentMd}), 0)`.mapWith(Number),
      contentPreview:
        sql<string>`coalesce(substring(${prepMaterials.contentMd}, 1, ${CONTENT_PREVIEW_LENGTH}), '')`,
    })
    .from(prepMaterials)
    .leftJoin(
      companies,
      and(
        eq(companies.userId, prepMaterials.userId),
        eq(companies.id, prepMaterials.companyId),
      ),
    )
    .leftJoin(
      applications,
      and(
        eq(applications.userId, prepMaterials.userId),
        eq(applications.id, prepMaterials.applicationId),
      ),
    )
    .where(and(...conditions))
    .orderBy(desc(prepMaterials.updatedAt), desc(prepMaterials.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const lastRow = pageRows[pageRows.length - 1]

  const items: PrepMaterialListItem[] = pageRows.map((row) => ({
    id: row.id,
    scope: row.scope as PrepScope,
    applicationId: row.applicationId,
    companyId: row.companyId,
    companyName: row.companyName,
    applicationRoleTitle: row.applicationRoleTitle,
    title: row.title,
    kind: row.kind,
    generatedByAgent: row.generatedByAgent,
    sourceMetaJson: readJsonObject(row.sourceMetaJson),
    tags: row.tags,
    isArchived: row.isArchived,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    contentCharCount: row.contentCharCount,
    contentPreview: row.contentPreview,
  }))

  const nextCursor =
    hasMore && lastRow ? `${lastRow.updatedAt.toISOString()}|${lastRow.id}` : null

  return { items, nextCursor, hasMore }
}

export async function getPrepMaterial(
  db: AppDb,
  actor: ActorContext,
  prepId: string,
): Promise<PrepMaterialDetail> {
  assertUuidOrNotFound(prepId, 'PREP_MATERIAL_NOT_FOUND', 'Prep material not found')

  const rows = await db
    .select({
      material: prepMaterials,
      companyName: companies.name,
      applicationRoleTitle: applications.roleTitle,
    })
    .from(prepMaterials)
    .leftJoin(
      companies,
      and(
        eq(companies.userId, prepMaterials.userId),
        eq(companies.id, prepMaterials.companyId),
      ),
    )
    .leftJoin(
      applications,
      and(
        eq(applications.userId, prepMaterials.userId),
        eq(applications.id, prepMaterials.applicationId),
      ),
    )
    .where(and(eq(prepMaterials.userId, actor.userId), eq(prepMaterials.id, prepId)))
    .limit(1)

  const row = rows[0]
  if (!row) {
    throw new AppError(404, 'PREP_MATERIAL_NOT_FOUND', 'Prep material not found')
  }

  return {
    ...row.material,
    sourceMetaJson: readJsonObject(row.material.sourceMetaJson),
    companyName: row.companyName,
    applicationRoleTitle: row.applicationRoleTitle,
  }
}

export async function createPrepMaterial(
  db: AppDb,
  actor: ActorContext,
  input: CreatePrepMaterialInput,
): Promise<PrepMaterialDetail> {
  const scope = normalizeScope(input.scope)
  if (!scope) {
    throw new AppError(400, 'VALIDATION_ERROR', 'scope is required')
  }

  const title = requiredText(input.title, 'title', MAX_PREP_TITLE_LENGTH)
  const kind =
    input.kind === undefined || input.kind === null
      ? 'guide'
      : requiredText(input.kind, 'kind', MAX_PREP_KIND_LENGTH)
  const contentMd = bodyText(input.contentMd, 'contentMd', MAX_PREP_CONTENT_LENGTH)
  const generatedByAgent = optionalBoolean(input.generatedByAgent, 'generatedByAgent') ?? false
  const sourceMetaJson = assertBoundedSourceMeta(
    sanitizeCallerSourceMeta(
      input.sourceMetaJson === undefined
        ? undefined
        : requireJsonObject(input.sourceMetaJson, 'sourceMetaJson'),
    ),
  )
  const tags = normalizeTags(input.tags)

  const hasApplicationId = input.applicationId !== undefined && input.applicationId !== null
  const hasCompanyId = input.companyId !== undefined && input.companyId !== null

  let applicationId: string | null = null
  let companyId: string | null = null

  if (scope === 'application') {
    if (!hasApplicationId) {
      throw new AppError(
        400,
        'SCOPE_MISMATCH',
        'scope application requires applicationId',
      )
    }
    const requestedApplicationId = assertUuid(
      input.applicationId as string,
      'applicationId',
    )
    const requestedCompanyId = hasCompanyId
      ? assertUuid(input.companyId as string, 'companyId')
      : null
    const applicationCompanyId = await getOwnedApplicationCompanyId(
      db,
      actor,
      requestedApplicationId,
    )
    if (requestedCompanyId && requestedCompanyId !== applicationCompanyId) {
      throw new AppError(
        400,
        'SCOPE_MISMATCH',
        'companyId does not match the application company',
      )
    }
    applicationId = requestedApplicationId
    companyId = applicationCompanyId
  } else if (scope === 'company') {
    if (hasApplicationId) {
      throw new AppError(
        400,
        'SCOPE_MISMATCH',
        'scope company must not set applicationId',
      )
    }
    if (!hasCompanyId) {
      throw new AppError(400, 'SCOPE_MISMATCH', 'scope company requires companyId')
    }
    const requestedCompanyId = assertUuid(input.companyId as string, 'companyId')
    const rows = await db
      .select({ id: companies.id })
      .from(companies)
      .where(
        and(eq(companies.userId, actor.userId), eq(companies.id, requestedCompanyId)),
      )
      .limit(1)
    if (!rows[0]) {
      throw new AppError(404, 'COMPANY_NOT_FOUND', 'Company not found')
    }
    companyId = requestedCompanyId
  } else {
    if (hasApplicationId || hasCompanyId) {
      throw new AppError(
        400,
        'SCOPE_MISMATCH',
        'scope general must not set applicationId or companyId',
      )
    }
  }

  const id = randomUUID()
  const now = new Date()

  await db.insert(prepMaterials).values({
    id,
    userId: actor.userId,
    scope,
    applicationId,
    companyId,
    title,
    kind,
    contentMd,
    generatedByAgent,
    sourceMetaJson,
    tags,
    isArchived: false,
    version: 1,
    createdAt: now,
    updatedAt: now,
  })

  return getPrepMaterial(db, actor, id)
}

const MAX_SOURCE_META_BYTES = 16_384
const MAX_SECTION_HEADING_LENGTH = 160
const MAX_ARCHIVE_REASON_LENGTH = 300

function sanitizeCallerSourceMeta(
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!raw) return {}
  const sanitized = { ...raw }
  // revisionHistory is strictly server-managed; never allow callers to forge or overwrite it
  delete sanitized.revisionHistory
  return sanitized
}

function assertBoundedSourceMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const bytes = Buffer.byteLength(JSON.stringify(meta), 'utf8')
  if (bytes > MAX_SOURCE_META_BYTES) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `sourceMetaJson serialized size exceeds ${MAX_SOURCE_META_BYTES} bytes`,
    )
  }
  return meta
}

function mergePrepSourceMetaJson(
  existingRaw: unknown,
  incoming: Record<string, unknown> | undefined,
  revisionEntry: RevisionHistoryEntry | null,
): Record<string, unknown> {
  const existing = readJsonObject(existingRaw)
  const sanitizedIncoming = sanitizeCallerSourceMeta(incoming)
  const merged: Record<string, unknown> = { ...existing, ...sanitizedIncoming }
  const existingHistory = Array.isArray(existing.revisionHistory)
    ? existing.revisionHistory
    : []

  if (revisionEntry) {
    merged.revisionHistory = [revisionEntry, ...existingHistory].slice(
      0,
      MAX_REVISION_HISTORY_ENTRIES,
    )
  } else if (existingHistory.length > 0) {
    merged.revisionHistory = existingHistory
  } else {
    delete merged.revisionHistory
  }
  return assertBoundedSourceMeta(merged)
}

function appendMarkdownSection(
  existingContent: string,
  sectionHeading: string | null,
  nextContent: string,
): string {
  const section = sectionHeading
    ? `## ${sectionHeading}\n\n${nextContent}`
    : nextContent
  const base = existingContent.replace(/\s+$/, '')
  if (!base) return section
  return `${base}\n\n${section.replace(/^\n+/, '')}`
}

export async function updatePrepMaterial(
  db: AppDb,
  actor: ActorContext,
  prepId: string,
  input: UpdatePrepMaterialInput,
): Promise<PrepMaterialDetail> {
  const existing = await getOwnedPrepMaterialRow(db, actor, prepId)
  const expectedVersion = requireExpectedVersion(input.expectedVersion)
  if (existing.version !== expectedVersion) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Prep material was modified by another request; refresh and retry',
      { details: { expectedVersion, currentVersion: existing.version } },
    )
  }

  const writeMode = normalizeWriteMode(input.writeMode)
  const patch: {
    title?: string
    kind?: string
    contentMd?: string
    generatedByAgent?: boolean
    sourceMetaJson?: Record<string, unknown>
    tags?: string[]
  } = {}

  if (input.title !== undefined) {
    patch.title = requiredText(input.title, 'title', MAX_PREP_TITLE_LENGTH)
  }
  if (input.kind !== undefined) {
    patch.kind = requiredText(input.kind, 'kind', MAX_PREP_KIND_LENGTH)
  }
  const generatedByAgent = optionalBoolean(input.generatedByAgent, 'generatedByAgent')
  if (generatedByAgent !== undefined) {
    patch.generatedByAgent = generatedByAgent
  }
  if (input.tags !== undefined) {
    patch.tags = normalizeTags(input.tags)
  }

  const incomingMeta =
    input.sourceMetaJson === undefined
      ? undefined
      : requireJsonObject(input.sourceMetaJson, 'sourceMetaJson')

  let revisionEntry: RevisionHistoryEntry | null = null

  if (writeMode === 'append_section') {
    if (typeof input.contentMd !== 'string' || !input.contentMd.trim()) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'contentMd is required when writeMode is append_section',
      )
    }
    const rawHeading = optionalText(
      input.sectionHeading,
      'sectionHeading',
      MAX_SECTION_HEADING_LENGTH,
    )
    const sectionHeading = rawHeading ? rawHeading.replace(/[\r\n]+/g, ' ').trim() : null
    const incomingContent = bodyText(
      input.contentMd,
      'contentMd',
      MAX_PREP_CONTENT_LENGTH,
    )
    const combinedContent = appendMarkdownSection(
      existing.contentMd,
      sectionHeading,
      incomingContent,
    )
    if (combinedContent.length > MAX_PREP_CONTENT_LENGTH) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `contentMd must be at most ${MAX_PREP_CONTENT_LENGTH} characters after appending`,
      )
    }
    patch.contentMd = combinedContent
  } else if (input.contentMd !== undefined) {
    const nextContent = bodyText(input.contentMd, 'contentMd', MAX_PREP_CONTENT_LENGTH)
    if (existing.contentMd.trim().length > 0 && nextContent !== existing.contentMd) {
      revisionEntry = {
        version: existing.version,
        savedAt: new Date().toISOString(),
        charCount: existing.contentMd.length,
        excerpt: existing.contentMd.slice(0, REVISION_EXCERPT_LENGTH),
      }
    }
    patch.contentMd = nextContent
  }

  patch.sourceMetaJson = mergePrepSourceMetaJson(
    existing.sourceMetaJson,
    incomingMeta,
    revisionEntry,
  )

  const updatedRows = await db
    .update(prepMaterials)
    .set({
      ...patch,
      version: sql`${prepMaterials.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(prepMaterials.userId, actor.userId),
        eq(prepMaterials.id, prepId),
        eq(prepMaterials.version, expectedVersion),
      ),
    )
    .returning({ id: prepMaterials.id })

  if (!updatedRows[0]) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Prep material was modified by another request; refresh and retry',
      { details: { expectedVersion } },
    )
  }

  return getPrepMaterial(db, actor, prepId)
}

export async function archivePrepMaterial(
  db: AppDb,
  actor: ActorContext,
  prepId: string,
): Promise<PrepMaterialRow> {
  assertUuidOrNotFound(prepId, 'PREP_MATERIAL_NOT_FOUND', 'Prep material not found')

  const existing = await getOwnedPrepMaterialRow(db, actor, prepId)
  if (existing.isArchived) {
    return existing
  }

  const rows = await db
    .update(prepMaterials)
    .set({
      isArchived: true,
      version: sql`${prepMaterials.version} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(prepMaterials.userId, actor.userId), eq(prepMaterials.id, prepId)))
    .returning()

  return rows[0] ?? existing
}

// ============================================================================
// B. Global question bank & occurrences
// ============================================================================

async function loadQuestionOccurrenceStats(
  db: AppDb,
  actor: ActorContext,
  questionIds: string[],
): Promise<Map<string, { occurrenceCount: number; companies: QuestionCompanySummary[] }>> {
  const stats = new Map<
    string,
    { occurrenceCount: number; companies: QuestionCompanySummary[] }
  >()
  if (questionIds.length === 0) return stats

  const rows = await db
    .select({
      questionId: questionOccurrences.questionId,
      companyId: questionOccurrences.companyId,
      companyName: companies.name,
      occurrenceCount: count(),
    })
    .from(questionOccurrences)
    .leftJoin(
      companies,
      and(
        eq(companies.userId, questionOccurrences.userId),
        eq(companies.id, questionOccurrences.companyId),
      ),
    )
    .where(
      and(
        eq(questionOccurrences.userId, actor.userId),
        inArray(questionOccurrences.questionId, questionIds),
      ),
    )
    .groupBy(
      questionOccurrences.questionId,
      questionOccurrences.companyId,
      companies.name,
    )

  for (const row of rows) {
    let entry = stats.get(row.questionId)
    if (!entry) {
      entry = { occurrenceCount: 0, companies: [] }
      stats.set(row.questionId, entry)
    }
    entry.occurrenceCount += row.occurrenceCount
    if (row.companyId && row.companyName) {
      entry.companies.push({
        id: row.companyId,
        name: row.companyName,
        count: row.occurrenceCount,
      })
    }
  }

  for (const entry of stats.values()) {
    entry.companies.sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name),
    )
  }
  return stats
}

export async function searchQuestions(
  db: AppDb,
  actor: ActorContext,
  options: SearchQuestionsOptions = {},
): Promise<SearchQuestionsResult> {
  const limit = normalizeLimit(options.limit)
  const conditions: SQL[] = [eq(questionBank.userId, actor.userId)]

  if (!options.includeArchived) {
    conditions.push(eq(questionBank.isArchived, false))
  }

  const category = normalizeFilterText(options.category, 'category')
  if (category) {
    conditions.push(eq(questionBank.category, category))
  }

  const tag = normalizeFilterText(options.tag, 'tag')
  if (tag) {
    conditions.push(sql`${tag} = ANY(${questionBank.tags})`)
  }

  const difficulty = normalizeDifficulty(options.difficulty)
  if (difficulty) {
    conditions.push(eq(questionBank.difficulty, difficulty))
  }

  const mastery = normalizeMastery(options.mastery)
  if (mastery) {
    conditions.push(eq(questionBank.mastery, mastery))
  }

  if (options.companyId !== undefined && options.companyId !== null) {
    const companyId = assertUuid(options.companyId, 'companyId')
    conditions.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(questionOccurrences)
          .where(
            and(
              eq(questionOccurrences.userId, actor.userId),
              eq(questionOccurrences.questionId, questionBank.id),
              eq(questionOccurrences.companyId, companyId),
            ),
          ),
      ),
    )
  }

  const q = normalizeSearchQuery(options.q)
  if (q) {
    const pattern = `%${escapeLikePattern(q)}%`
    const searchCondition = or(
      ilike(questionBank.questionMd, pattern),
      ilike(questionBank.answerMd, pattern),
      ilike(questionBank.followUpsMd, pattern),
    )
    if (searchCondition) conditions.push(searchCondition)
  }

  const cursor = parseCompositeCursor(options.cursor)
  if (cursor) {
    if (cursor.id) {
      const cursorCondition = or(
        lt(questionBank.updatedAt, cursor.updatedAt),
        and(eq(questionBank.updatedAt, cursor.updatedAt), lt(questionBank.id, cursor.id)),
      )
      if (cursorCondition) conditions.push(cursorCondition)
    } else {
      conditions.push(lt(questionBank.updatedAt, cursor.updatedAt))
    }
  }

  const rows = await db
    .select()
    .from(questionBank)
    .where(and(...conditions))
    .orderBy(desc(questionBank.updatedAt), desc(questionBank.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const lastRow = pageRows[pageRows.length - 1]

  const stats = await loadQuestionOccurrenceStats(
    db,
    actor,
    pageRows.map((row) => row.id),
  )

  const items: QuestionListItem[] = pageRows.map((row) => {
    const entry = stats.get(row.id)
    return {
      ...row,
      occurrenceCount: entry?.occurrenceCount ?? 0,
      companies: entry?.companies ?? [],
    }
  })

  const nextCursor =
    hasMore && lastRow ? `${lastRow.updatedAt.toISOString()}|${lastRow.id}` : null

  return { items, nextCursor, hasMore }
}

function summarizeQuestionCompanies(
  occurrences: QuestionOccurrenceView[],
): QuestionCompanySummary[] {
  const grouped = new Map<string, QuestionCompanySummary>()
  for (const occurrence of occurrences) {
    if (!occurrence.companyId || !occurrence.companyName) continue
    const existing = grouped.get(occurrence.companyId)
    if (existing) {
      existing.count += 1
    } else {
      grouped.set(occurrence.companyId, {
        id: occurrence.companyId,
        name: occurrence.companyName,
        count: 1,
      })
    }
  }
  return [...grouped.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  )
}

export async function getQuestion(
  db: AppDb,
  actor: ActorContext,
  questionId: string,
): Promise<QuestionDetail> {
  const question = await getOwnedQuestionRow(db, actor, questionId)

  const rows = await db
    .select({
      occurrence: questionOccurrences,
      companyName: companies.name,
      roundNumber: interviews.roundNumber,
      roundName: interviews.roundName,
      interviewApplicationId: interviews.applicationId,
      assessmentKind: assessments.kind,
      assessmentPlatform: assessments.platform,
    })
    .from(questionOccurrences)
    .leftJoin(
      companies,
      and(
        eq(companies.userId, questionOccurrences.userId),
        eq(companies.id, questionOccurrences.companyId),
      ),
    )
    .leftJoin(
      interviews,
      and(
        eq(interviews.userId, questionOccurrences.userId),
        eq(interviews.id, questionOccurrences.interviewId),
      ),
    )
    .leftJoin(
      assessments,
      and(
        eq(assessments.userId, questionOccurrences.userId),
        eq(assessments.id, questionOccurrences.assessmentId),
      ),
    )
    .where(
      and(
        eq(questionOccurrences.userId, actor.userId),
        eq(questionOccurrences.questionId, questionId),
      ),
    )
    .orderBy(
      desc(questionOccurrences.occurredAt),
      desc(questionOccurrences.createdAt),
    )

  const occurrences: QuestionOccurrenceView[] = rows.map((row) => {
    const occurrence = row.occurrence
    const interview =
      occurrence.interviewId &&
      row.roundNumber !== null &&
      row.roundName !== null &&
      row.interviewApplicationId !== null
        ? {
            roundNumber: row.roundNumber,
            roundName: row.roundName,
            applicationId: row.interviewApplicationId,
          }
        : null
    const assessment =
      occurrence.assessmentId && row.assessmentKind !== null
        ? {
            kind: row.assessmentKind,
            platform: row.assessmentPlatform,
          }
        : null
    return {
      ...occurrence,
      companyName: row.companyName,
      roundNumber: row.roundNumber,
      roundName: row.roundName,
      applicationId: row.interviewApplicationId,
      assessmentKind: row.assessmentKind,
      assessmentPlatform: row.assessmentPlatform,
      interview,
      assessment,
    }
  })

  return {
    ...question,
    occurrences,
    occurrenceCount: occurrences.length,
    companies: summarizeQuestionCompanies(occurrences),
  }
}

async function resolveQuestionOccurrence(
  db: AppDb,
  actor: ActorContext,
  input: QuestionOccurrenceInput,
): Promise<ResolvedQuestionOccurrence> {
  const companyId = normalizeOptionalUuid(input.companyId, 'companyId')
  const interviewId = normalizeOptionalUuid(input.interviewId, 'interviewId')
  const assessmentId = normalizeOptionalUuid(input.assessmentId, 'assessmentId')

  if (interviewId && assessmentId) {
    throw new AppError(
      400,
      'INVALID_OCCURRENCE_SOURCE',
      'An occurrence cannot reference both interviewId and assessmentId',
    )
  }
  if (!companyId && !interviewId && !assessmentId) {
    throw new AppError(
      400,
      'INVALID_OCCURRENCE_SOURCE',
      'An occurrence requires companyId, interviewId, or assessmentId',
    )
  }

  const occurredAt = parseOccurrenceDate(input.occurredAt)

  if (interviewId) {
    const interviewRows = await db
      .select({ id: interviews.id, applicationId: interviews.applicationId })
      .from(interviews)
      .where(and(eq(interviews.userId, actor.userId), eq(interviews.id, interviewId)))
      .limit(1)
    const interview = interviewRows[0]
    if (!interview) {
      throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found')
    }
    const applicationCompanyId = await getOwnedApplicationCompanyId(
      db,
      actor,
      interview.applicationId,
    )
    if (companyId && companyId !== applicationCompanyId) {
      throw new AppError(
        400,
        'OCCURRENCE_COMPANY_MISMATCH',
        'companyId does not match the interview application company',
      )
    }
    return {
      companyId: applicationCompanyId,
      interviewId,
      assessmentId: null,
      occurredAt,
    }
  }

  if (assessmentId) {
    const assessmentRows = await db
      .select({ id: assessments.id, applicationId: assessments.applicationId })
      .from(assessments)
      .where(
        and(eq(assessments.userId, actor.userId), eq(assessments.id, assessmentId)),
      )
      .limit(1)
    const assessment = assessmentRows[0]
    if (!assessment) {
      throw new AppError(404, 'ASSESSMENT_NOT_FOUND', 'Assessment not found')
    }
    const applicationCompanyId = await getOwnedApplicationCompanyId(
      db,
      actor,
      assessment.applicationId,
    )
    if (companyId && companyId !== applicationCompanyId) {
      throw new AppError(
        400,
        'OCCURRENCE_COMPANY_MISMATCH',
        'companyId does not match the assessment application company',
      )
    }
    return {
      companyId: applicationCompanyId,
      interviewId: null,
      assessmentId,
      occurredAt,
    }
  }

  if (!companyId) {
    throw new AppError(
      400,
      'INVALID_OCCURRENCE_SOURCE',
      'An occurrence requires companyId, interviewId, or assessmentId',
    )
  }

  const companyRows = await db
    .select({ id: companies.id })
    .from(companies)
    .where(and(eq(companies.userId, actor.userId), eq(companies.id, companyId)))
    .limit(1)
  if (!companyRows[0]) {
    throw new AppError(404, 'COMPANY_NOT_FOUND', 'Company not found')
  }

  return {
    companyId,
    interviewId: null,
    assessmentId: null,
    occurredAt,
  }
}

async function insertQuestionOccurrence(
  tx: Tx,
  actor: ActorContext,
  questionId: string,
  resolved: ResolvedQuestionOccurrence,
): Promise<{ created: boolean; occurrence: QuestionOccurrenceRow }> {
  const now = new Date()
  const insertedRows = await tx
    .insert(questionOccurrences)
    .values({
      id: randomUUID(),
      userId: actor.userId,
      questionId,
      companyId: resolved.companyId,
      interviewId: resolved.interviewId,
      assessmentId: resolved.assessmentId,
      occurredAt: resolved.occurredAt,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning()

  const inserted = insertedRows[0]
  if (inserted) {
    return { created: true, occurrence: inserted }
  }

  const existingRows = await tx
    .select()
    .from(questionOccurrences)
    .where(
      and(
        eq(questionOccurrences.userId, actor.userId),
        eq(questionOccurrences.questionId, questionId),
        resolved.companyId
          ? eq(questionOccurrences.companyId, resolved.companyId)
          : isNull(questionOccurrences.companyId),
        resolved.interviewId
          ? eq(questionOccurrences.interviewId, resolved.interviewId)
          : isNull(questionOccurrences.interviewId),
        resolved.assessmentId
          ? eq(questionOccurrences.assessmentId, resolved.assessmentId)
          : isNull(questionOccurrences.assessmentId),
      ),
    )
    .limit(1)

  const existing = existingRows[0]
  if (!existing) {
    throw new AppError(
      409,
      'OCCURRENCE_CONFLICT',
      'Occurrence conflicted with an existing record but could not be reloaded',
    )
  }
  return { created: false, occurrence: existing }
}

export async function addQuestionOccurrence(
  db: AppDb,
  actor: ActorContext,
  questionId: string,
  input: QuestionOccurrenceInput,
): Promise<{ created: boolean; occurrence: QuestionOccurrenceRow }> {
  await getOwnedQuestionRow(db, actor, questionId)
  const resolved = await resolveQuestionOccurrence(db, actor, input)
  return db.transaction((tx) =>
    insertQuestionOccurrence(tx, actor, questionId, resolved),
  )
}

export async function createQuestion(
  db: AppDb,
  actor: ActorContext,
  input: CreateQuestionInput,
): Promise<QuestionDetail> {
  const questionMd = requiredText(input.questionMd, 'questionMd', MAX_QUESTION_LENGTH)
  const answerMd = bodyText(input.answerMd, 'answerMd', MAX_ANSWER_LENGTH)
  const followUpsMd = bodyText(input.followUpsMd, 'followUpsMd', MAX_FOLLOW_UPS_LENGTH)
  const category =
    input.category === undefined || input.category === null
      ? 'general'
      : normalizeCategory(input.category)
  const tags = normalizeTags(input.tags)
  const difficulty = normalizeDifficulty(input.difficulty) ?? 'medium'
  const mastery = normalizeMastery(input.mastery) ?? 'learning'

  const resolvedOccurrence = input.occurrence
    ? await resolveQuestionOccurrence(db, actor, input.occurrence)
    : null

  const id = randomUUID()
  const now = new Date()

  await db.transaction(async (tx) => {
    await tx.insert(questionBank).values({
      id,
      userId: actor.userId,
      questionMd,
      answerMd,
      followUpsMd,
      category,
      tags,
      difficulty,
      mastery,
      isArchived: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    })
    if (resolvedOccurrence) {
      await insertQuestionOccurrence(tx, actor, id, resolvedOccurrence)
    }
  })

  return getQuestion(db, actor, id)
}

export async function updateQuestion(
  db: AppDb,
  actor: ActorContext,
  questionId: string,
  input: UpdateQuestionInput,
): Promise<QuestionDetail> {
  const existing = await getOwnedQuestionRow(db, actor, questionId)
  const expectedVersion = requireExpectedVersion(input.expectedVersion)
  if (existing.version !== expectedVersion) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Question was modified by another request; refresh and retry',
      { details: { expectedVersion, currentVersion: existing.version } },
    )
  }

  const patch: {
    questionMd?: string
    answerMd?: string
    followUpsMd?: string
    category?: string
    tags?: string[]
    difficulty?: QuestionDifficulty
    mastery?: QuestionMastery
  } = {}

  if (input.questionMd !== undefined) {
    patch.questionMd = requiredText(
      input.questionMd,
      'questionMd',
      MAX_QUESTION_LENGTH,
    )
  }
  if (input.answerMd !== undefined) {
    patch.answerMd = bodyText(input.answerMd, 'answerMd', MAX_ANSWER_LENGTH)
  }
  if (input.followUpsMd !== undefined) {
    patch.followUpsMd = bodyText(
      input.followUpsMd,
      'followUpsMd',
      MAX_FOLLOW_UPS_LENGTH,
    )
  }
  if (input.category !== undefined) {
    patch.category = normalizeCategory(input.category)
  }
  if (input.tags !== undefined) {
    patch.tags = normalizeTags(input.tags)
  }
  const difficulty = normalizeDifficulty(input.difficulty)
  if (difficulty !== undefined) {
    patch.difficulty = difficulty
  }
  const mastery = normalizeMastery(input.mastery)
  if (mastery !== undefined) {
    patch.mastery = mastery
  }

  const resolvedOccurrence = input.occurrence
    ? await resolveQuestionOccurrence(db, actor, input.occurrence)
    : null

  await db.transaction(async (tx) => {
    const updatedRows = await tx
      .update(questionBank)
      .set({
        ...patch,
        version: sql`${questionBank.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(questionBank.userId, actor.userId),
          eq(questionBank.id, questionId),
          eq(questionBank.version, expectedVersion),
        ),
      )
      .returning({ id: questionBank.id })

    if (!updatedRows[0]) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'Question was modified by another request; refresh and retry',
        { details: { expectedVersion } },
      )
    }

    if (resolvedOccurrence) {
      await insertQuestionOccurrence(tx, actor, questionId, resolvedOccurrence)
    }
  })

  return getQuestion(db, actor, questionId)
}

export async function archiveQuestion(
  db: AppDb,
  actor: ActorContext,
  questionId: string,
): Promise<QuestionRow> {
  assertUuidOrNotFound(questionId, 'QUESTION_NOT_FOUND', 'Question not found')

  const existing = await getOwnedQuestionRow(db, actor, questionId)
  if (existing.isArchived) {
    return existing
  }

  const rows = await db
    .update(questionBank)
    .set({
      isArchived: true,
      version: sql`${questionBank.version} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(questionBank.userId, actor.userId), eq(questionBank.id, questionId)))
    .returning()

  return rows[0] ?? existing
}

// ============================================================================
// C. Unified soft-archive router (MCP archive_record; never hard-deletes)
// ============================================================================

const ARCHIVABLE_TABLE_MAP = {
  company: companies,
  application: applications,
  communication: communications,
  assessment: assessments,
  interview: interviews,
  recording: recordings,
  resume: resumes,
  ai_context_note: aiContextNotes,
  prep_material: prepMaterials,
  question: questionBank,
} as const

export async function archiveRecordByEntity(
  db: AppDb,
  actor: ActorContext,
  entityType: ArchivableEntityType,
  recordId: string,
  reason?: string,
): Promise<ArchiveRecordResult> {
  const normalizedEntityType = assertArchivableEntityType(entityType)
  assertUuid(recordId, 'recordId')
  const normalizedReason = optionalText(reason, 'reason', MAX_ARCHIVE_REASON_LENGTH)
  const targetTable = ARCHIVABLE_TABLE_MAP[normalizedEntityType]

  return db.transaction(async (tx) => {
    const existingRows = await tx
      .select({
        id: targetTable.id,
        version: targetTable.version,
        isArchived: targetTable.isArchived,
      })
      .from(targetTable)
      .where(and(eq(targetTable.userId, actor.userId), eq(targetTable.id, recordId)))
      .limit(1)

    const existing = existingRows[0]
    if (!existing) {
      throw new AppError(404, 'RECORD_NOT_FOUND', 'Record not found')
    }

    // True idempotency: if already archived, return current state without bumping version or duplicating audit rows
    if (existing.isArchived) {
      return {
        entityType: normalizedEntityType,
        id: existing.id,
        archived: true,
        version: existing.version,
      }
    }

    const updatedRows = await tx
      .update(targetTable)
      .set({
        isArchived: true,
        version: sql`${targetTable.version} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(targetTable.userId, actor.userId),
          eq(targetTable.id, recordId),
          eq(targetTable.isArchived, false),
        ),
      )
      .returning({
        id: targetTable.id,
        version: targetTable.version,
        isArchived: targetTable.isArchived,
      })

    const updated = updatedRows[0] ?? existing

    await tx.insert(auditLogs).values({
      id: randomUUID(),
      userId: actor.userId,
      event: 'record.archived',
      actorType: actor.authType,
      ip: null,
      metaJson: {
        entityType: normalizedEntityType,
        recordId,
        reason: normalizedReason,
      },
      createdAt: new Date(),
    })

    return {
      entityType: normalizedEntityType,
      id: updated.id,
      archived: true,
      version: updated.version,
    }
  })
}
