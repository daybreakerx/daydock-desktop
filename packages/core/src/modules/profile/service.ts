import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, ilike, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AppDb } from '../../db/types'
import { aiContextNotes, fileAssets, userProfiles } from '../../db/schema'
import { AppError } from '../../lib/errors'
import { escapeLikePattern, PG_INT32_MAX, PG_INT32_MIN } from '../../lib/http'
import type { ActorContext } from '../auth/types'

export const AI_CONTEXT_CATEGORIES = [
  'project_detail',
  'metrics',
  'confidentiality',
  'preference',
  'other',
] as const

export const SENSITIVE_CONTEXT_CATEGORIES = new Set(['confidentiality', 'preference'])

export type AiContextCategory = (typeof AI_CONTEXT_CATEGORIES)[number]

const DEFAULT_TIMEZONE = 'Asia/Shanghai'

const safeOptionalHttpUrlSchema = z
  .string()
  .max(500)
  .refine(
    (val) => {
      const trimmed = val.trim()
      if (!trimmed) return true
      try {
        const parsed = new URL(trimmed)
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      } catch {
        return false
      }
    },
    { message: 'URL must use http:// or https:// protocol' },
  )
  .nullable()
  .optional()

const updateProfileSchema = z.strictObject({
  fullName: z.string().max(120).nullable().optional(),
  phone: z.string().max(40).nullable().optional(),
  email: z.string().max(160).nullable().optional(),
  githubUrl: safeOptionalHttpUrlSchema,
  websiteUrl: safeOptionalHttpUrlSchema,
  educationSummary: z.string().max(10_000).nullable().optional(),
  honorsSummary: z.string().max(10_000).nullable().optional(),
  photoAssetId: z.string().uuid().nullable().optional(),
  timezone: z.string().max(64).nullable().optional(),
  extraJson: z.record(z.string(), z.unknown()).nullable().optional(),
  expectedVersion: z.number().int().min(1).max(PG_INT32_MAX),
})

const createAiContextNoteSchema = z.strictObject({
  title: z.string().trim().min(1).max(160),
  category: z.enum(AI_CONTEXT_CATEGORIES),
  contentMd: z.string().max(100_000),
  visibleToAgent: z.boolean().optional(),
  sortOrder: z.number().int().min(PG_INT32_MIN).max(PG_INT32_MAX).optional(),
})

const updateAiContextNoteSchema = z.strictObject({
  title: z.string().trim().min(1).max(160).optional(),
  category: z.enum(AI_CONTEXT_CATEGORIES).optional(),
  contentMd: z.string().max(100_000).optional(),
  visibleToAgent: z.boolean().optional(),
  sortOrder: z.number().int().min(PG_INT32_MIN).max(PG_INT32_MAX).optional(),
  expectedVersion: z.number().int().min(1).max(PG_INT32_MAX),
})

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>
export type CreateAiContextNoteInput = z.infer<typeof createAiContextNoteSchema>
export type UpdateAiContextNoteInput = z.infer<typeof updateAiContextNoteSchema>

export interface UserProfileDto {
  userId: string
  fullName: string | null
  phone: string | null
  email: string | null
  githubUrl: string | null
  websiteUrl: string | null
  educationSummary: string | null
  honorsSummary: string | null
  photoAssetId: string | null
  timezone: string
  extraJson: Record<string, unknown>
  version: number
  createdAt: string
  updatedAt: string
}

export interface AiContextNoteDto {
  id: string
  userId: string
  title: string
  category: string
  contentMd: string
  visibleToAgent: boolean
  sortOrder: number
  isArchived: boolean
  version: number
  createdAt: string
  updatedAt: string
}

export interface ListAiContextNotesOptions {
  category?: string
  visibleToAgentOnly?: boolean
  includeArchived?: boolean
  q?: string
}

export interface CandidateContextBundleOptions {
  forAgent?: boolean
}

type UserProfileRow = typeof userProfiles.$inferSelect
type AiContextNoteRow = typeof aiContextNotes.$inferSelect

function parseOrThrow<T extends z.ZodType>(
  schema: T,
  input: unknown,
  message: string,
): z.infer<T> {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', message)
  }
  return parsed.data
}

function normalizeExtraJson(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return {}
}

function normalizeProfile(row: UserProfileRow): UserProfileDto {
  return {
    userId: row.userId,
    fullName: row.fullName,
    phone: row.phone,
    email: row.email,
    githubUrl: row.githubUrl,
    websiteUrl: row.websiteUrl,
    educationSummary: row.educationSummary,
    honorsSummary: row.honorsSummary,
    photoAssetId: row.photoAssetId,
    timezone: row.timezone,
    extraJson: normalizeExtraJson(row.extraJson),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function normalizeNote(row: AiContextNoteRow): AiContextNoteDto {
  return {
    id: row.id,
    userId: row.userId,
    title: row.title,
    category: row.category,
    contentMd: row.contentMd,
    visibleToAgent: row.visibleToAgent,
    sortOrder: row.sortOrder,
    isArchived: row.isArchived,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function isUuid(value: string): boolean {
  return z.string().uuid().safeParse(value).success
}

/**
 * Ensures the actor's profile row exists and returns it with ISO date strings.
 * All fields are optional at the schema level so a profile is never blocking.
 */
export async function getOrInitProfile(
  db: AppDb,
  actor: ActorContext,
): Promise<UserProfileDto> {
  await db.insert(userProfiles).values({ userId: actor.userId }).onConflictDoNothing()

  const rows = await db
    .select()
    .from(userProfiles)
    .where(eq(userProfiles.userId, actor.userId))
    .limit(1)

  const row = rows[0]
  if (!row) {
    throw new AppError(500, 'PROFILE_INIT_FAILED', 'Failed to initialize user profile')
  }
  return normalizeProfile(row)
}

/**
 * Updates the actor's profile using integer optimistic locking.
 */
export async function updateProfile(
  db: AppDb,
  actor: ActorContext,
  input: unknown,
): Promise<UserProfileDto> {
  const data = parseOrThrow(
    updateProfileSchema,
    input,
    'Invalid profile update parameters',
  )

  await getOrInitProfile(db, actor)

  if (data.photoAssetId !== undefined && data.photoAssetId !== null) {
    const assets = await db
      .select({ id: fileAssets.id })
      .from(fileAssets)
      .where(
        and(
          eq(fileAssets.userId, actor.userId),
          eq(fileAssets.id, data.photoAssetId),
          eq(fileAssets.category, 'profile_photo'),
          eq(fileAssets.uploadStatus, 'ready'),
        ),
      )
      .limit(1)

    if (!assets[0]) {
      throw new AppError(
        400,
        'INVALID_PHOTO_ASSET',
        'Profile photo asset was not found or is not ready',
      )
    }
  }

  const now = new Date()
  const rows = await db
    .update(userProfiles)
    .set({
      ...(data.fullName !== undefined ? { fullName: data.fullName } : {}),
      ...(data.phone !== undefined ? { phone: data.phone } : {}),
      ...(data.email !== undefined ? { email: data.email } : {}),
      ...(data.githubUrl !== undefined ? { githubUrl: data.githubUrl } : {}),
      ...(data.websiteUrl !== undefined ? { websiteUrl: data.websiteUrl } : {}),
      ...(data.educationSummary !== undefined
        ? { educationSummary: data.educationSummary }
        : {}),
      ...(data.honorsSummary !== undefined ? { honorsSummary: data.honorsSummary } : {}),
      ...(data.photoAssetId !== undefined ? { photoAssetId: data.photoAssetId } : {}),
      ...(data.timezone !== undefined
        ? { timezone: data.timezone ?? DEFAULT_TIMEZONE }
        : {}),
      ...(data.extraJson !== undefined ? { extraJson: data.extraJson ?? {} } : {}),
      version: data.expectedVersion + 1,
      updatedAt: now,
    })
    .where(
      and(
        eq(userProfiles.userId, actor.userId),
        eq(userProfiles.version, data.expectedVersion),
      ),
    )
    .returning()

  const row = rows[0]
  if (!row) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Profile was not found or expectedVersion did not match current record version',
    )
  }
  return normalizeProfile(row)
}

/**
 * Lists AI context notes for the actor, ordered by sortOrder then most recently updated.
 */
export async function listAiContextNotes(
  db: AppDb,
  actor: ActorContext,
  options: ListAiContextNotesOptions = {},
): Promise<AiContextNoteDto[]> {
  const conditions = [eq(aiContextNotes.userId, actor.userId)]

  if (options.category) {
    conditions.push(eq(aiContextNotes.category, options.category))
  }
  if (options.visibleToAgentOnly) {
    conditions.push(eq(aiContextNotes.visibleToAgent, true))
  }
  if (!options.includeArchived) {
    conditions.push(eq(aiContextNotes.isArchived, false))
  }

  const q = options.q?.trim()
  if (q) {
    if (q.length > 120) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Search query must be 120 characters or fewer')
    }
    const pattern = `%${escapeLikePattern(q)}%`
    const searchCondition = or(
      ilike(aiContextNotes.title, pattern),
      ilike(aiContextNotes.contentMd, pattern),
    )
    if (searchCondition) {
      conditions.push(searchCondition)
    }
  }

  const rows = await db
    .select()
    .from(aiContextNotes)
    .where(and(...conditions))
    .orderBy(asc(aiContextNotes.sortOrder), desc(aiContextNotes.updatedAt))

  return rows.map(normalizeNote)
}

/**
 * Loads a single note scoped to the actor. Archived notes remain readable.
 */
export async function getAiContextNote(
  db: AppDb,
  actor: ActorContext,
  id: string,
): Promise<AiContextNoteDto> {
  if (!isUuid(id)) {
    throw new AppError(404, 'NOTE_NOT_FOUND', 'AI context note not found')
  }

  const rows = await db
    .select()
    .from(aiContextNotes)
    .where(
      and(eq(aiContextNotes.userId, actor.userId), eq(aiContextNotes.id, id)),
    )
    .limit(1)

  const row = rows[0]
  if (!row) {
    throw new AppError(404, 'NOTE_NOT_FOUND', 'AI context note not found')
  }
  return normalizeNote(row)
}

/**
 * Creates a private AI context note.
 *
 * SECURITY DEFAULT: sensitive categories (confidentiality / preference) are hidden
 * from external agents unless the user explicitly opts in via visibleToAgent.
 */
export async function createAiContextNote(
  db: AppDb,
  actor: ActorContext,
  input: unknown,
): Promise<AiContextNoteDto> {
  const data = parseOrThrow(
    createAiContextNoteSchema,
    input,
    'Invalid AI context note parameters',
  )

  const visibleToAgent =
    data.visibleToAgent ?? !SENSITIVE_CONTEXT_CATEGORIES.has(data.category)
  const now = new Date()

  const rows = await db
    .insert(aiContextNotes)
    .values({
      id: randomUUID(),
      userId: actor.userId,
      title: data.title,
      category: data.category,
      contentMd: data.contentMd,
      visibleToAgent,
      sortOrder: data.sortOrder ?? 0,
      isArchived: false,
      version: 1,
      createdAt: now,
      updatedAt: now,
    })
    .returning()

  const row = rows[0]
  if (!row) {
    throw new AppError(500, 'NOTE_CREATE_FAILED', 'Failed to create AI context note')
  }
  return normalizeNote(row)
}

/**
 * Updates provided note fields with integer optimistic locking.
 */
export async function updateAiContextNote(
  db: AppDb,
  actor: ActorContext,
  id: string,
  input: unknown,
): Promise<AiContextNoteDto> {
  const data = parseOrThrow(
    updateAiContextNoteSchema,
    input,
    'Invalid AI context note update parameters',
  )

  if (!isUuid(id)) {
    throw new AppError(404, 'NOTE_NOT_FOUND', 'AI context note not found')
  }

  const now = new Date()
  const rows = await db
    .update(aiContextNotes)
    .set({
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.category !== undefined ? { category: data.category } : {}),
      ...(data.contentMd !== undefined ? { contentMd: data.contentMd } : {}),
      ...(data.visibleToAgent !== undefined
        ? { visibleToAgent: data.visibleToAgent }
        : {}),
      ...(data.sortOrder !== undefined ? { sortOrder: data.sortOrder } : {}),
      version: data.expectedVersion + 1,
      updatedAt: now,
    })
    .where(
      and(
        eq(aiContextNotes.userId, actor.userId),
        eq(aiContextNotes.id, id),
        eq(aiContextNotes.version, data.expectedVersion),
      ),
    )
    .returning()

  const row = rows[0]
  if (!row) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'AI context note was not found or expectedVersion did not match current record version',
    )
  }
  return normalizeNote(row)
}

/**
 * Soft-archives a note (never physically deletes it) and bumps its version.
 */
export async function archiveAiContextNote(
  db: AppDb,
  actor: ActorContext,
  id: string,
): Promise<AiContextNoteDto> {
  if (!isUuid(id)) {
    throw new AppError(404, 'NOTE_NOT_FOUND', 'AI context note not found')
  }

  const rows = await db
    .update(aiContextNotes)
    .set({
      isArchived: true,
      version: sql`${aiContextNotes.version} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(eq(aiContextNotes.userId, actor.userId), eq(aiContextNotes.id, id)),
    )
    .returning()

  const row = rows[0]
  if (!row) {
    throw new AppError(404, 'NOTE_NOT_FOUND', 'AI context note not found')
  }
  return normalizeNote(row)
}

/**
 * Returns the candidate profile and its context notes.
 *
 * When `forAgent` is true, only notes explicitly exposed to agents and not archived
 * are returned. This is the hard privacy boundary for all agent-facing consumers.
 */
export async function getCandidateContextBundle(
  db: AppDb,
  actor: ActorContext,
  options: CandidateContextBundleOptions = {},
): Promise<{ profile: UserProfileDto; contextNotes: AiContextNoteDto[] }> {
  const forAgent = options.forAgent === true

  const [profile, contextNotes] = await Promise.all([
    getOrInitProfile(db, actor),
    listAiContextNotes(
      db,
      actor,
      forAgent
        ? { visibleToAgentOnly: true, includeArchived: false }
        : { includeArchived: true },
    ),
  ])

  return { profile, contextNotes }
}
