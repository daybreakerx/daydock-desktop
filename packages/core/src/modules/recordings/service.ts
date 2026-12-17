import { randomUUID } from 'node:crypto'
import { and, desc, eq, ilike, isNull, lt, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { AppDb } from '../../db/types'
import {
  applications,
  companies,
  fileAssets,
  interviews,
  recordings,
} from '../../db/schema'
import { AppError } from '../../lib/errors'
import { escapeLikePattern, formatCompositeCursor, parseCompositeCursor } from '../../lib/http'
import type { ActorContext } from '../auth/types'

export const transcriptSegmentSchema = z.strictObject({
  startSec: z.number().nonnegative(),
  endSec: z.number().nonnegative().optional(),
  speaker: z.string().max(80).optional(),
  text: z.string().min(1).max(10_000),
})

export type TranscriptSegment = z.infer<typeof transcriptSegmentSchema>

export interface ListRecordingsOptions {
  interviewId?: string
  unassignedOnly?: boolean
  includeArchived?: boolean
  q?: string
  cursor?: string
  limit?: number
}

export interface CreateRecordingInput {
  assetId: string
  interviewId?: string | null
  title?: string
  recordedAt?: Date | string | null
  durationSec?: number | null
  transcriptSegmentsJson?: TranscriptSegment[] | null
  transcriptMd?: string
  aiSummaryMd?: string
  sourceMetaJson?: Record<string, unknown>
}

export interface UpdateRecordingInput {
  expectedVersion: number
  title?: string
  interviewId?: string | null
  recordedAt?: Date | string | null
  durationSec?: number | null
  transcriptSegmentsJson?: TranscriptSegment[] | null
  transcriptMd?: string
  clearSegments?: boolean
  aiSummaryMd?: string
  sourceMetaJson?: Record<string, unknown>
}

interface RecordingListRow {
  id: string
  interviewId: string | null
  assetId: string
  title: string
  recordedAt: Date | null
  durationSec: number | null
  transcriptRevision: number
  isArchived: boolean
  version: number
  createdAt: Date
  updatedAt: Date
  assetJoinedId: string
  assetOriginalName: string
  assetMimeType: string
  assetByteSize: number
  assetUploadStatus: string
  interviewJoinedId: string | null
  interviewRoundNumber: number | null
  interviewRoundName: string | null
  interviewScheduledAt: Date | null
  interviewIsArchived: boolean | null
  applicationJoinedId: string | null
  applicationRoleTitle: string | null
  companyJoinedId: string | null
  companyName: string | null
}

interface RecordingDetailRow extends RecordingListRow {
  transcriptSegmentsJson: unknown
  transcriptMd: string
  aiSummaryMd: string
  sourceMetaJson: unknown
}

const DEFAULT_LIST_LIMIT = 20
const MAX_LIST_LIMIT = 100
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const recordingListSelection = {
  id: recordings.id,
  interviewId: recordings.interviewId,
  assetId: recordings.assetId,
  title: recordings.title,
  recordedAt: recordings.recordedAt,
  durationSec: recordings.durationSec,
  transcriptRevision: recordings.transcriptRevision,
  isArchived: recordings.isArchived,
  version: recordings.version,
  createdAt: recordings.createdAt,
  updatedAt: recordings.updatedAt,
  assetJoinedId: fileAssets.id,
  assetOriginalName: fileAssets.originalName,
  assetMimeType: fileAssets.mimeType,
  assetByteSize: fileAssets.byteSize,
  assetUploadStatus: fileAssets.uploadStatus,
  interviewJoinedId: interviews.id,
  interviewRoundNumber: interviews.roundNumber,
  interviewRoundName: interviews.roundName,
  interviewScheduledAt: interviews.scheduledAt,
  interviewIsArchived: interviews.isArchived,
  applicationJoinedId: applications.id,
  applicationRoleTitle: applications.roleTitle,
  companyJoinedId: companies.id,
  companyName: companies.name,
} as const

const recordingDetailSelection = {
  ...recordingListSelection,
  transcriptSegmentsJson: recordings.transcriptSegmentsJson,
  transcriptMd: recordings.transcriptMd,
  aiSummaryMd: recordings.aiSummaryMd,
  sourceMetaJson: recordings.sourceMetaJson,
} as const

function assertUuid(value: string, code: string, message: string): void {
  if (!UUID_RE.test(value)) {
    throw new AppError(404, code, message)
  }
}

function assertNonNegativeInteger(value: number, field: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new AppError(400, 'VALIDATION_ERROR', `${field} must be a non-negative integer`)
  }
  return value
}

function parseTranscriptSegments(raw: unknown): TranscriptSegment[] {
  const parsed = z.array(transcriptSegmentSchema).safeParse(raw)
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid transcript segments')
  }
  return parsed.data
}

function normalizeRecordedAt(
  value: Date | string | null | undefined,
): Date | null | undefined {
  if (value === undefined || value === null) return value
  const recordedAt = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(recordedAt.getTime())) {
    throw new AppError(400, 'VALIDATION_ERROR', 'recordedAt must be a valid date')
  }
  return recordedAt
}

function normalizeDurationSec(
  value: number | null | undefined,
): number | null | undefined {
  if (value === undefined || value === null) return value
  return assertNonNegativeInteger(value, 'durationSec')
}

function normalizeTitle(value: string, fallback?: string): string {
  const title = (value || fallback || '').trim()
  if (!title) {
    throw new AppError(400, 'VALIDATION_ERROR', 'title must not be empty')
  }
  return title
}

function formatTranscriptTimestamp(startSec: number): string {
  const totalSeconds = Math.max(0, Math.floor(startSec))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function deriveTranscriptMarkdownFromSegments(
  segments: ReadonlyArray<TranscriptSegment>,
): string {
  return segments
    .map((segment) => {
      const timestamp = `[${formatTranscriptTimestamp(segment.startSec)}]`
      const speaker = segment.speaker?.trim()
      return speaker ? `${timestamp} **${speaker}**: ${segment.text}` : `${timestamp} ${segment.text}`
    })
    .join('\n\n')
}

function mapAssetMetadata(row: RecordingListRow) {
  return {
    id: row.assetJoinedId,
    originalName: row.assetOriginalName,
    mimeType: row.assetMimeType,
    byteSize: row.assetByteSize,
    uploadStatus: row.assetUploadStatus,
  }
}

function mapInterviewContext(row: RecordingListRow) {
  if (!row.interviewJoinedId) {
    return {
      companyId: null,
      companyName: null,
      applicationId: null,
      roleTitle: null,
      roundNumber: null,
      roundName: null,
      interview: null,
    }
  }

  return {
    companyId: row.companyJoinedId,
    companyName: row.companyName,
    applicationId: row.applicationJoinedId,
    roleTitle: row.applicationRoleTitle,
    roundNumber: row.interviewRoundNumber,
    roundName: row.interviewRoundName,
    interview: {
      id: row.interviewJoinedId,
      applicationId: row.applicationJoinedId,
      roundNumber: row.interviewRoundNumber,
      roundName: row.interviewRoundName,
      scheduledAt: row.interviewScheduledAt,
      isArchived: row.interviewIsArchived,
      companyId: row.companyJoinedId,
      companyName: row.companyName,
      roleTitle: row.applicationRoleTitle,
    },
  }
}

function mapRecordingListRow(row: RecordingListRow) {
  const asset = mapAssetMetadata(row)
  const context = mapInterviewContext(row)

  return {
    id: row.id,
    interviewId: row.interviewId,
    assetId: row.assetId,
    title: row.title,
    recordedAt: row.recordedAt,
    durationSec: row.durationSec,
    transcriptRevision: row.transcriptRevision,
    isArchived: row.isArchived,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...context,
    asset,
    originalName: asset.originalName,
    mimeType: asset.mimeType,
    byteSize: asset.byteSize,
    uploadStatus: asset.uploadStatus,
    streamUrl: `/api/assets/${row.assetId}/stream`,
  }
}

function mapRecordingDetailRow(row: RecordingDetailRow) {
  return {
    ...mapRecordingListRow(row),
    transcriptSegmentsJson: row.transcriptSegmentsJson as TranscriptSegment[] | null,
    transcriptMd: row.transcriptMd,
    aiSummaryMd: row.aiSummaryMd,
    sourceMetaJson: row.sourceMetaJson as Record<string, unknown>,
  }
}

async function assertReadyRecordingAsset(
  db: AppDb,
  actor: ActorContext,
  assetId: string,
): Promise<{ id: string; originalName: string }> {
  assertUuid(assetId, 'ASSET_NOT_FOUND', 'Recording asset not found')

  const rows = await db
    .select({
      id: fileAssets.id,
      originalName: fileAssets.originalName,
      category: fileAssets.category,
      uploadStatus: fileAssets.uploadStatus,
    })
    .from(fileAssets)
    .where(and(eq(fileAssets.userId, actor.userId), eq(fileAssets.id, assetId)))
    .limit(1)

  const asset = rows[0]
  if (!asset) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Recording asset not found')
  }
  if (asset.category !== 'recording') {
    throw new AppError(400, 'INVALID_ASSET_CATEGORY', "Asset category must be 'recording'")
  }
  if (asset.uploadStatus !== 'ready') {
    throw new AppError(409, 'ASSET_NOT_READY', 'Recording asset upload is not ready')
  }

  return { id: asset.id, originalName: asset.originalName }
}

async function assertLinkableInterview(
  db: AppDb,
  actor: ActorContext,
  interviewId: string | null | undefined,
): Promise<void> {
  if (interviewId === undefined || interviewId === null) return
  assertUuid(interviewId, 'INTERVIEW_NOT_FOUND', 'Interview not found')

  const rows = await db
    .select({ id: interviews.id, isArchived: interviews.isArchived })
    .from(interviews)
    .where(and(eq(interviews.userId, actor.userId), eq(interviews.id, interviewId)))
    .limit(1)

  const interview = rows[0]
  if (!interview) {
    throw new AppError(404, 'INTERVIEW_NOT_FOUND', 'Interview not found')
  }
  if (interview.isArchived) {
    throw new AppError(409, 'INTERVIEW_ARCHIVED', 'Cannot link a recording to an archived interview')
  }
}

async function getRecordingDetailRow(
  db: AppDb,
  actor: ActorContext,
  recordingId: string,
): Promise<RecordingDetailRow> {
  assertUuid(recordingId, 'RECORDING_NOT_FOUND', 'Recording not found')

  const rows = await db
    .select(recordingDetailSelection)
    .from(recordings)
    .innerJoin(
      fileAssets,
      and(eq(fileAssets.id, recordings.assetId), eq(fileAssets.userId, actor.userId)),
    )
    .leftJoin(
      interviews,
      and(eq(interviews.id, recordings.interviewId), eq(interviews.userId, actor.userId)),
    )
    .leftJoin(
      applications,
      and(eq(applications.id, interviews.applicationId), eq(applications.userId, actor.userId)),
    )
    .leftJoin(
      companies,
      and(eq(companies.id, applications.companyId), eq(companies.userId, actor.userId)),
    )
    .where(and(eq(recordings.userId, actor.userId), eq(recordings.id, recordingId)))
    .limit(1)

  const recording = rows[0]
  if (!recording) {
    throw new AppError(404, 'RECORDING_NOT_FOUND', 'Recording not found')
  }
  return recording
}

export async function listRecordings(
  db: AppDb,
  actor: ActorContext,
  options: ListRecordingsOptions = {},
): Promise<{
  items: ReturnType<typeof mapRecordingListRow>[]
  nextCursor: string | null
  hasMore: boolean
}> {
  const conditions = [eq(recordings.userId, actor.userId)]
  const requestedLimit = options.limit ?? DEFAULT_LIST_LIMIT
  const normalizedLimit = Number.isFinite(requestedLimit)
    ? Math.trunc(requestedLimit)
    : DEFAULT_LIST_LIMIT
  const limit = Math.min(MAX_LIST_LIMIT, Math.max(1, normalizedLimit))

  if (!options.includeArchived) {
    conditions.push(eq(recordings.isArchived, false))
  }
  if (options.unassignedOnly) {
    conditions.push(isNull(recordings.interviewId))
  }
  if (options.interviewId) {
    assertUuid(options.interviewId, 'INTERVIEW_NOT_FOUND', 'Interview not found')
    conditions.push(eq(recordings.interviewId, options.interviewId))
  }
  const parsedCursor = parseCompositeCursor(options.cursor)
  if (parsedCursor) {
    if (parsedCursor.id) {
      const cursorCond = or(
        lt(recordings.updatedAt, parsedCursor.updatedAt),
        and(eq(recordings.updatedAt, parsedCursor.updatedAt), lt(recordings.id, parsedCursor.id)),
      )
      if (cursorCond) conditions.push(cursorCond)
    } else {
      conditions.push(lt(recordings.updatedAt, parsedCursor.updatedAt))
    }
  }
  const trimmedQ = options.q?.trim()
  if (trimmedQ) {
    if (trimmedQ.length > 120) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Search query must be 120 characters or fewer')
    }
    const pattern = `%${escapeLikePattern(trimmedQ)}%`
    const searchCondition = or(
      ilike(recordings.title, pattern),
      ilike(fileAssets.originalName, pattern),
      ilike(companies.name, pattern),
      ilike(applications.roleTitle, pattern),
      ilike(interviews.roundName, pattern),
    )
    if (searchCondition) {
      conditions.push(searchCondition)
    }
  }

  const rows = await db
    .select(recordingListSelection)
    .from(recordings)
    .innerJoin(
      fileAssets,
      and(eq(fileAssets.id, recordings.assetId), eq(fileAssets.userId, actor.userId)),
    )
    .leftJoin(
      interviews,
      and(eq(interviews.id, recordings.interviewId), eq(interviews.userId, actor.userId)),
    )
    .leftJoin(
      applications,
      and(eq(applications.id, interviews.applicationId), eq(applications.userId, actor.userId)),
    )
    .leftJoin(
      companies,
      and(eq(companies.id, applications.companyId), eq(companies.userId, actor.userId)),
    )
    .where(and(...conditions))
    .orderBy(desc(recordings.updatedAt), desc(recordings.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows
  const lastRow = pageRows[pageRows.length - 1]
  const nextCursor = hasMore && lastRow ? formatCompositeCursor(lastRow.updatedAt, lastRow.id) : null

  return {
    items: pageRows.map(mapRecordingListRow),
    nextCursor,
    hasMore,
  }
}

export async function getRecording(
  db: AppDb,
  actor: ActorContext,
  recordingId: string,
): Promise<ReturnType<typeof mapRecordingDetailRow>> {
  const row = await getRecordingDetailRow(db, actor, recordingId)
  return mapRecordingDetailRow(row)
}

export async function createRecording(
  db: AppDb,
  actor: ActorContext,
  input: CreateRecordingInput,
): Promise<ReturnType<typeof mapRecordingDetailRow>> {
  const asset = await assertReadyRecordingAsset(db, actor, input.assetId)
  await assertLinkableInterview(db, actor, input.interviewId)

  const segments =
    input.transcriptSegmentsJson === undefined || input.transcriptSegmentsJson === null
      ? null
      : parseTranscriptSegments(input.transcriptSegmentsJson)

  let transcriptMd = ''
  let transcriptRevision = 0
  if (segments !== null) {
    transcriptMd = deriveTranscriptMarkdownFromSegments(segments)
    transcriptRevision = 1
  } else if (input.transcriptMd !== undefined) {
    transcriptMd = input.transcriptMd
    transcriptRevision = 1
  }

  const now = new Date()
  const id = randomUUID()
  const title = normalizeTitle(input.title ?? '', asset.originalName)
  const recordedAt = normalizeRecordedAt(input.recordedAt) ?? null
  const durationSec = normalizeDurationSec(input.durationSec) ?? null

  await db.insert(recordings).values({
    id,
    userId: actor.userId,
    interviewId: input.interviewId ?? null,
    assetId: asset.id,
    title,
    recordedAt,
    durationSec,
    transcriptSegmentsJson: segments,
    transcriptMd,
    transcriptRevision,
    aiSummaryMd: input.aiSummaryMd ?? '',
    sourceMetaJson: input.sourceMetaJson ?? {},
    isArchived: false,
    version: 1,
    createdAt: now,
    updatedAt: now,
  })

  return getRecording(db, actor, id)
}

export async function updateRecording(
  db: AppDb,
  actor: ActorContext,
  recordingId: string,
  input: UpdateRecordingInput,
): Promise<ReturnType<typeof mapRecordingDetailRow>> {
  assertUuid(recordingId, 'RECORDING_NOT_FOUND', 'Recording not found')
  if (!Number.isInteger(input.expectedVersion)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'expectedVersion must be an integer')
  }

  const existingRows = await db
    .select()
    .from(recordings)
    .where(and(eq(recordings.userId, actor.userId), eq(recordings.id, recordingId)))
    .limit(1)

  const existing = existingRows[0]
  if (!existing) {
    throw new AppError(404, 'RECORDING_NOT_FOUND', 'Recording not found')
  }
  if (existing.version !== input.expectedVersion) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Recording was updated by another request; reload and retry',
    )
  }

  await assertLinkableInterview(db, actor, input.interviewId)

  const patch: Partial<typeof recordings.$inferInsert> = {
    version: input.expectedVersion + 1,
    updatedAt: new Date(),
  }

  if (input.title !== undefined) {
    patch.title = normalizeTitle(input.title)
  }
  if (input.interviewId !== undefined) {
    patch.interviewId = input.interviewId
  }
  if (input.recordedAt !== undefined) {
    patch.recordedAt = normalizeRecordedAt(input.recordedAt) ?? null
  }
  if (input.durationSec !== undefined) {
    patch.durationSec = normalizeDurationSec(input.durationSec) ?? null
  }
  if (input.aiSummaryMd !== undefined) {
    patch.aiSummaryMd = input.aiSummaryMd
  }
  if (input.sourceMetaJson !== undefined) {
    patch.sourceMetaJson = input.sourceMetaJson
  }

  let transcriptRevision = existing.transcriptRevision
  if (input.transcriptSegmentsJson !== undefined && input.transcriptSegmentsJson !== null) {
    const segments = parseTranscriptSegments(input.transcriptSegmentsJson)
    patch.transcriptSegmentsJson = segments
    patch.transcriptMd = deriveTranscriptMarkdownFromSegments(segments)
    transcriptRevision += 1
    patch.transcriptRevision = transcriptRevision
  } else if (input.transcriptMd !== undefined) {
    if (existing.transcriptSegmentsJson !== null && !input.clearSegments) {
      throw new AppError(
        409,
        'TRANSCRIPT_SEGMENTS_AUTHORITATIVE',
        'Structured transcript segments are the source of truth; update segments or pass clearSegments: true',
      )
    }
    patch.transcriptSegmentsJson = null
    patch.transcriptMd = input.transcriptMd
    transcriptRevision += 1
    patch.transcriptRevision = transcriptRevision
  } else if (input.clearSegments && existing.transcriptSegmentsJson !== null) {
    patch.transcriptSegmentsJson = null
    transcriptRevision += 1
    patch.transcriptRevision = transcriptRevision
  }

  const updatedRows = await db
    .update(recordings)
    .set(patch)
    .where(
      and(
        eq(recordings.userId, actor.userId),
        eq(recordings.id, recordingId),
        eq(recordings.version, input.expectedVersion),
      ),
    )
    .returning({ id: recordings.id })

  if (!updatedRows[0]) {
    throw new AppError(
      409,
      'VERSION_CONFLICT',
      'Recording was updated by another request; reload and retry',
    )
  }

  return getRecording(db, actor, recordingId)
}

export async function archiveRecording(
  db: AppDb,
  actor: ActorContext,
  recordingId: string,
): Promise<{ id: string; isArchived: boolean }> {
  assertUuid(recordingId, 'RECORDING_NOT_FOUND', 'Recording not found')

  const existingRows = await db
    .select({ id: recordings.id, isArchived: recordings.isArchived, version: recordings.version })
    .from(recordings)
    .where(and(eq(recordings.userId, actor.userId), eq(recordings.id, recordingId)))
    .limit(1)

  const existing = existingRows[0]
  if (!existing) {
    throw new AppError(404, 'RECORDING_NOT_FOUND', 'Recording not found')
  }
  if (existing.isArchived) {
    return { id: existing.id, isArchived: true }
  }

  const updatedRows = await db
    .update(recordings)
    .set({
      isArchived: true,
      version: sql`${recordings.version} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(recordings.userId, actor.userId), eq(recordings.id, recordingId)))
    .returning({ id: recordings.id, isArchived: recordings.isArchived })

  const updated = updatedRows[0]
  if (!updated) {
    throw new AppError(404, 'RECORDING_NOT_FOUND', 'Recording not found')
  }
  return updated
}
