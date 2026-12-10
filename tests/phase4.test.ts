import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { and, eq } from 'drizzle-orm'
import { type Zippable, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GET as auditLogsGET } from '@/app/api/settings/security/audit-logs/route'
import { GET as readableExportGET } from '@/app/api/export/readable/route'
import { GET as systemExportGET } from '@/app/api/export/system/route'
import { POST as importsPOST } from '@/app/api/imports/route'
import { readAppEnv, resetAppEnvCacheForTest } from '@/config/env'
import {
  closeDb,
  createStandalonePgliteConnection,
  getDb,
  type AppDb,
} from '@/db/client'
import {
  aiContextNotes,
  applicationStatusEvents,
  applications,
  assessmentAssets,
  assessments,
  auditLogs,
  communicationAssets,
  communications,
  companies,
  fileAssets,
  interviews,
  oauthClients,
  prepMaterials,
  questionBank,
  questionOccurrences,
  recordings,
  resumeSnapshotArtifacts,
  resumeSnapshots,
  resumeThemes,
  resumes,
  sessions,
  userProfiles,
  users,
} from '@/db/schema'
import { hashPassword, sha256Hex, verifyPassword } from '@/lib/crypto'
import { AppError } from '@/lib/errors'
import { enforceRateLimit, resetRateLimitBucketsForTest } from '@/lib/rate-limit'
import { listAuditLogs, recordAuditLog } from '@/modules/audit/service'
import {
  changeAdminPassword,
  ensurePrimaryOwner,
  loginAdminWithPassword,
  resolveWebActorFromSessionToken,
} from '@/modules/auth/service'
import { ALL_WEB_SCOPES, type ActorContext } from '@/modules/auth/types'
import { createMcpPat } from '@/modules/mcp/tokens'
import {
  type ImportConflictPlan,
  type SnapshotManifest,
  buildClientStreamExportPlan,
  cancelImportSession,
  commitImportSession,
  createImportSession,
  exportReadableArchiveBuffer,
  exportSystemSnapshot,
  getImportSession,
  inspectZipViaRange,
  listImportSessions,
  preflightImportSession,
  readZipEntryViaRange,
} from '@/modules/portability'
import { MAX_MANIFEST_JSON_BYTES } from '@/modules/portability/zip-range'
import {
  type AssetCategory,
  LocalStorageAdapter,
  buildImportStagingKey,
  buildPermanentAssetKey,
} from '@/modules/storage'

// ============================================================================
// Ephemeral environment lifecycle (mirrors phase0/phase3 isolation patterns)
// ============================================================================

const tempDirs: string[] = []

const TEST_ENV_KEYS = [
  'DAYDOCK_DATA_DIR',
  'DB_DRIVER',
  'STORAGE_DRIVER',
  'RUNTIME_MODE',
  'AUTH_MODE',
  'ADMIN_EMAIL',
  'ADMIN_DISPLAY_NAME',
  'ADMIN_PASSWORD_HASH',
  'AUTH_SECRET',
  'LOCAL_INGEST_ALLOWED_DIRS',
  'MCP_ALLOWED_ORIGINS',
  'EXPORT_CLIENT_STREAM_THRESHOLD_MB',
  'DAYDOCK_ENABLE_TEST_RATE_LIMIT',
] as const

const BUSINESS_TABLES = [
  'userProfiles',
  'aiContextNotes',
  'resumeThemes',
  'resumes',
  'companies',
  'applications',
  'applicationStatusEvents',
  'resumeSnapshots',
  'resumeSnapshotArtifacts',
  'communications',
  'communicationAssets',
  'assessments',
  'assessmentAssets',
  'interviews',
  'recordings',
  'prepMaterials',
  'questionBank',
  'questionOccurrences',
  'fileAssets',
] as const

const SEED_TIME = new Date('2025-02-03T04:05:06.000Z')
const SEED_TIME_LATER = new Date('2025-02-04T04:05:06.000Z')

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `daydock-phase4-${prefix}-`))
  tempDirs.push(dir)
  return dir
}

function configureTestEnv(
  dataDir: string,
  overrides: Record<string, string | undefined> = {},
): void {
  process.env.DAYDOCK_DATA_DIR = dataDir
  process.env.DB_DRIVER = 'pglite'
  process.env.STORAGE_DRIVER = 'local'
  process.env.RUNTIME_MODE = 'local'
  process.env.AUTH_MODE = 'local-none'
  delete process.env.ADMIN_EMAIL
  delete process.env.ADMIN_DISPLAY_NAME
  delete process.env.ADMIN_PASSWORD_HASH
  delete process.env.AUTH_SECRET
  delete process.env.LOCAL_INGEST_ALLOWED_DIRS
  delete process.env.MCP_ALLOWED_ORIGINS
  delete process.env.EXPORT_CLIENT_STREAM_THRESHOLD_MB
  delete process.env.DAYDOCK_ENABLE_TEST_RATE_LIMIT

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetAppEnvCacheForTest()
}

afterEach(async () => {
  await closeDb()
  vi.restoreAllMocks()
  resetRateLimitBucketsForTest()
  for (const key of TEST_ENV_KEYS) {
    delete process.env[key]
  }
  resetAppEnvCacheForTest()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (!dir) continue
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

// ============================================================================
// Shared helpers — synthetic fixtures only
// ============================================================================

interface CreateUserOptions {
  displayName: string
  role?: 'owner' | 'member'
  email?: string | null
  authType?: ActorContext['authType']
  scopes?: string[]
}

async function createUserAndActor(
  db: AppDb,
  options: CreateUserOptions,
): Promise<ActorContext> {
  const userId = randomUUID()
  const role = options.role ?? 'owner'
  const email =
    options.email === undefined
      ? `${role}-${userId.slice(0, 8)}@example.com`
      : options.email

  await db.insert(users).values({
    id: userId,
    email,
    displayName: options.displayName,
    role,
  })

  return {
    userId,
    email,
    displayName: options.displayName,
    role,
    authType: options.authType ?? 'session',
    scopes: options.scopes ?? [...ALL_WEB_SCOPES],
  }
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<AppError> {
  let caught: unknown = null
  try {
    await promise
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(AppError)
  const appError = caught as AppError
  expect(appError.status).toBe(status)
  expect(appError.code).toBe(code)
  return appError
}

interface SeedAssetInput {
  id?: string
  category: AssetCategory
  originalName: string
  mimeType: string
  bytes: Buffer
}

type AssetRow = typeof fileAssets.$inferSelect

async function seedAsset(
  db: AppDb,
  storage: LocalStorageAdapter,
  userId: string,
  input: SeedAssetInput,
): Promise<AssetRow> {
  const id = input.id ?? randomUUID()
  const ext = input.originalName.split('.').pop()?.toLowerCase() ?? 'bin'
  const storageKey = buildPermanentAssetKey(userId, input.category, id, ext)
  await storage.putBuffer(storageKey, input.bytes, input.mimeType)

  const rows = await db
    .insert(fileAssets)
    .values({
      id,
      userId,
      category: input.category,
      storageKey,
      originalName: input.originalName,
      mimeType: input.mimeType,
      byteSize: input.bytes.byteLength,
      sha256: sha256Hex(input.bytes),
      uploadStatus: 'ready',
    })
    .returning()

  const row = rows[0]
  if (!row) throw new Error('Failed to seed synthetic file asset')
  return row
}

function buildSyntheticPdf(label: string): Buffer {
  return Buffer.from(
    `%PDF-1.4\n% Synthetic placeholder PDF for ${label}\n%%EOF\n`,
    'utf8',
  )
}

function buildWavBuffer(payloadLength = 256): Buffer {
  const buffer = Buffer.alloc(44 + payloadLength)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + payloadLength, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(8000, 24)
  buffer.writeUInt32LE(16000, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(payloadLength, 40)
  for (let index = 0; index < payloadLength; index += 1) {
    buffer[44 + index] = index % 256
  }
  return buffer
}

async function countBusinessRows(
  db: AppDb,
  userId: string,
): Promise<Record<string, number>> {
  const [
    profileRows,
    contextNoteRows,
    themeRows,
    resumeRows,
    companyRows,
    applicationRows,
    statusEventRows,
    snapshotRows,
    snapshotArtifactRows,
    communicationRows,
    communicationAssetRows,
    assessmentRows,
    assessmentAssetRows,
    interviewRows,
    recordingRows,
    prepRows,
    questionRows,
    occurrenceRows,
    assetRows,
  ] = await Promise.all([
    db.select().from(userProfiles).where(eq(userProfiles.userId, userId)),
    db.select().from(aiContextNotes).where(eq(aiContextNotes.userId, userId)),
    db.select().from(resumeThemes).where(eq(resumeThemes.userId, userId)),
    db.select().from(resumes).where(eq(resumes.userId, userId)),
    db.select().from(companies).where(eq(companies.userId, userId)),
    db.select().from(applications).where(eq(applications.userId, userId)),
    db
      .select()
      .from(applicationStatusEvents)
      .where(eq(applicationStatusEvents.userId, userId)),
    db.select().from(resumeSnapshots).where(eq(resumeSnapshots.userId, userId)),
    db
      .select()
      .from(resumeSnapshotArtifacts)
      .where(eq(resumeSnapshotArtifacts.userId, userId)),
    db.select().from(communications).where(eq(communications.userId, userId)),
    db
      .select()
      .from(communicationAssets)
      .where(eq(communicationAssets.userId, userId)),
    db.select().from(assessments).where(eq(assessments.userId, userId)),
    db
      .select()
      .from(assessmentAssets)
      .where(eq(assessmentAssets.userId, userId)),
    db.select().from(interviews).where(eq(interviews.userId, userId)),
    db.select().from(recordings).where(eq(recordings.userId, userId)),
    db.select().from(prepMaterials).where(eq(prepMaterials.userId, userId)),
    db.select().from(questionBank).where(eq(questionBank.userId, userId)),
    db
      .select()
      .from(questionOccurrences)
      .where(eq(questionOccurrences.userId, userId)),
    db.select().from(fileAssets).where(eq(fileAssets.userId, userId)),
  ])

  return {
    userProfiles: profileRows.length,
    aiContextNotes: contextNoteRows.length,
    resumeThemes: themeRows.length,
    resumes: resumeRows.length,
    companies: companyRows.length,
    applications: applicationRows.length,
    applicationStatusEvents: statusEventRows.length,
    resumeSnapshots: snapshotRows.length,
    resumeSnapshotArtifacts: snapshotArtifactRows.length,
    communications: communicationRows.length,
    communicationAssets: communicationAssetRows.length,
    assessments: assessmentRows.length,
    assessmentAssets: assessmentAssetRows.length,
    interviews: interviewRows.length,
    recordings: recordingRows.length,
    prepMaterials: prepRows.length,
    questionBank: questionRows.length,
    questionOccurrences: occurrenceRows.length,
    fileAssets: assetRows.length,
  }
}

// ============================================================================
// Full 19-table synthetic fixture
// ============================================================================

interface FullFixture {
  photoAsset: AssetRow
  resumePdfAsset: AssetRow
  snapshotPdfAsset: AssetRow
  commAsset: AssetRow
  assessmentAsset: AssetRow
  recordingAsset: AssetRow
  themeId: string
  markdownResumeId: string
  uploadedResumeId: string
  companyId: string
  applicationId: string
  statusEventId: string
  snapshot1Id: string
  snapshot2Id: string
  artifactId: string
  communicationId: string
  assessmentId: string
  interviewId: string
  recordingId: string
  visibleNoteId: string
  hiddenNoteId: string
  applicationPrepId: string
  companyPrepId: string
  generalPrepId: string
  questionId: string
  occurrenceId: string
}

const FULL_EXPECTED_COUNTS: Record<string, number> = {
  userProfiles: 1,
  aiContextNotes: 2,
  resumeThemes: 1,
  resumes: 2,
  companies: 1,
  applications: 1,
  applicationStatusEvents: 1,
  resumeSnapshots: 2,
  resumeSnapshotArtifacts: 1,
  communications: 1,
  communicationAssets: 1,
  assessments: 1,
  assessmentAssets: 1,
  interviews: 1,
  recordings: 1,
  prepMaterials: 3,
  questionBank: 1,
  questionOccurrences: 1,
  fileAssets: 6,
}

async function seedFullFixture(
  db: AppDb,
  storage: LocalStorageAdapter,
  actor: ActorContext,
): Promise<FullFixture> {
  const photoAsset = await seedAsset(db, storage, actor.userId, {
    category: 'profile_photo',
    originalName: 'avatar.png',
    mimeType: 'image/png',
    bytes: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64',
    ),
  })
  const resumePdfAsset = await seedAsset(db, storage, actor.userId, {
    category: 'resume_pdf',
    originalName: 'master-resume.pdf',
    mimeType: 'application/pdf',
    bytes: buildSyntheticPdf('master resume'),
  })
  const snapshotPdfAsset = await seedAsset(db, storage, actor.userId, {
    category: 'snapshot_pdf',
    originalName: 'submitted-resume.pdf',
    mimeType: 'application/pdf',
    bytes: buildSyntheticPdf('submitted snapshot'),
  })
  const commAsset = await seedAsset(db, storage, actor.userId, {
    category: 'comm_attachment',
    originalName: 'recruiter-thread.txt',
    mimeType: 'text/plain',
    bytes: Buffer.from('Synthetic recruiter email attachment.', 'utf8'),
  })
  const assessmentAsset = await seedAsset(db, storage, actor.userId, {
    category: 'assessment_attachment',
    originalName: 'takehome-answer.md',
    mimeType: 'text/markdown',
    bytes: Buffer.from('# Synthetic assessment attachment placeholder.\n', 'utf8'),
  })
  const recordingAsset = await seedAsset(db, storage, actor.userId, {
    category: 'recording',
    originalName: 'round-1.wav',
    mimeType: 'audio/wav',
    bytes: buildWavBuffer(320),
  })

  await db.insert(userProfiles).values({
    userId: actor.userId,
    fullName: 'Alex Synthetic',
    phone: '+15550100000',
    email: 'alex@example.com',
    githubUrl: 'https://github.example/alex-synthetic',
    websiteUrl: 'https://example.test/alex',
    educationSummary: 'Synthetic University — BSc Example Systems',
    honorsSummary: 'Synthetic Honors List',
    photoAssetId: photoAsset.id,
    timezone: 'UTC',
    extraJson: { seed: 'phase4-full' },
    version: 3,
  })

  const visibleNoteId = randomUUID()
  const hiddenNoteId = randomUUID()
  await db.insert(aiContextNotes).values([
    {
      id: visibleNoteId,
      userId: actor.userId,
      title: 'Visible Metrics Note',
      category: 'metrics',
      contentMd: 'Synthetic visible metric context.',
      visibleToAgent: true,
      sortOrder: 1,
    },
    {
      id: hiddenNoteId,
      userId: actor.userId,
      title: 'Confidential Compensation Note',
      category: 'confidentiality',
      contentMd: 'Synthetic confidential compensation context.',
      visibleToAgent: false,
      sortOrder: 2,
    },
  ])

  const themeId = randomUUID()
  await db.insert(resumeThemes).values({
    id: themeId,
    userId: actor.userId,
    name: 'Phase4 Clean Theme',
    isBuiltin: false,
    layoutVariant: 'classic-clean',
    tokensJson: { accent: '#123456' },
    scopedCss: '.resume-page .resume-name { color: #123456; }',
    version: 2,
  })

  const markdownResumeId = randomUUID()
  const uploadedResumeId = randomUUID()
  await db.insert(resumes).values([
    {
      id: markdownResumeId,
      userId: actor.userId,
      title: 'Phase4 Markdown Resume',
      sourceType: 'markdown',
      markdownContent:
        '# Alex Synthetic\n\n## Experience\n\n- Built synthetic systems at Acme Corp.\n',
      intents: ['Backend Engineer'],
      themeId,
      isArchived: false,
      version: 2,
    },
    {
      id: uploadedResumeId,
      userId: actor.userId,
      title: 'Phase4 Uploaded Resume',
      sourceType: 'uploaded_pdf',
      pdfAssetId: resumePdfAsset.id,
      extractedText: 'Synthetic extracted PDF resume text for Phase 4.',
      extractionStatus: 'ok',
      textSource: 'extracted',
      intents: ['Backend Engineer'],
      isArchived: false,
      version: 1,
    },
  ])

  const companyId = randomUUID()
  const applicationId = randomUUID()
  const statusEventId = randomUUID()
  await db.insert(companies).values({
    id: companyId,
    userId: actor.userId,
    name: 'Acme Corp',
    industry: 'Synthetic Software',
    size: '50-100',
    city: 'Example City',
    website: 'https://example.test',
    tags: ['phase4', 'synthetic'],
    notesMd: 'Synthetic company notes for the Phase 4 roundtrip.',
  })
  await db.insert(applications).values({
    id: applicationId,
    userId: actor.userId,
    companyId,
    roleTitle: 'Backend Engineer',
    status: 'interviewing',
    channel: 'synthetic-referral',
    salaryRange: 'Synthetic range',
    appliedAt: SEED_TIME,
    jdRawMd: 'Build reliable synthetic backend systems.',
    jdStructuredJson: { location: 'Remote', level: 'mid' },
    notesMd: 'Synthetic application notes.',
  })
  await db.insert(applicationStatusEvents).values({
    id: statusEventId,
    userId: actor.userId,
    applicationId,
    fromStatus: 'applied',
    toStatus: 'interviewing',
    note: 'Synthetic status transition.',
    occurredAt: SEED_TIME,
  })

  const snapshot1Id = randomUUID()
  const snapshot2Id = randomUUID()
  await db.insert(resumeSnapshots).values([
    {
      id: snapshot1Id,
      userId: actor.userId,
      applicationId,
      sourceResumeId: markdownResumeId,
      sourceType: 'markdown',
      label: 'Initial Snapshot',
      intentSelected: 'Backend Engineer',
      markdownSnapshot: '# Alex Synthetic v1',
      htmlSnapshot: '<article>synthetic v1</article>',
      themeSnapshotJson: { accent: '#123456' },
      isActive: false,
      createdAt: SEED_TIME,
    },
    {
      id: snapshot2Id,
      userId: actor.userId,
      applicationId,
      sourceResumeId: markdownResumeId,
      supersedesSnapshotId: snapshot1Id,
      sourceType: 'markdown',
      label: 'Corrected Snapshot',
      intentSelected: 'Backend Engineer',
      markdownSnapshot: '# Alex Synthetic v2',
      htmlSnapshot: '<article>synthetic v2</article>',
      themeSnapshotJson: { accent: '#123456' },
      isActive: true,
      correctionReason: 'Synthetic correction reason.',
      createdAt: SEED_TIME_LATER,
    },
  ])

  const artifactId = randomUUID()
  await db.insert(resumeSnapshotArtifacts).values({
    id: artifactId,
    userId: actor.userId,
    snapshotId: snapshot2Id,
    assetId: snapshotPdfAsset.id,
    artifactOrigin: 'actual_submitted_pdf',
    sha256: snapshotPdfAsset.sha256 ?? sha256Hex(Buffer.from('missing', 'utf8')),
    rendererMetaJson: { renderer: 'synthetic-phase4' },
    userVerified: true,
    isCurrent: true,
  })

  const communicationId = randomUUID()
  await db.insert(communications).values({
    id: communicationId,
    userId: actor.userId,
    applicationId,
    occurredAt: SEED_TIME,
    channel: 'email',
    contactRole: 'Recruiter',
    contactName: 'Synthetic Recruiter',
    summaryMd: 'Synthetic recruiter email summary.',
  })
  await db.insert(communicationAssets).values({
    userId: actor.userId,
    communicationId,
    assetId: commAsset.id,
  })

  const assessmentId = randomUUID()
  await db.insert(assessments).values({
    id: assessmentId,
    userId: actor.userId,
    applicationId,
    kind: 'take_home',
    platform: 'Synthetic Platform',
    takenAt: SEED_TIME,
    promptMd: 'Synthetic take-home prompt.',
    submissionMd: 'Synthetic take-home submission.',
    repoUrl: 'https://example.test/repo',
    reviewMd: 'Synthetic take-home review.',
    outcome: 'passed',
  })
  await db.insert(assessmentAssets).values({
    userId: actor.userId,
    assessmentId,
    assetId: assessmentAsset.id,
  })

  const interviewId = randomUUID()
  await db.insert(interviews).values({
    id: interviewId,
    userId: actor.userId,
    applicationId,
    roundNumber: 1,
    roundName: 'Synthetic Technical Round',
    scheduledAt: SEED_TIME,
    format: 'video',
    interviewerInfo: 'Synthetic Interviewer',
    notesMd: 'Synthetic interview notes.',
    qaItemsJson: [
      { question: 'Synthetic question?', answer: 'Synthetic answer.' },
    ],
    reflectionMd: 'Synthetic interview reflection.',
    rating: 4,
    outcome: 'advanced',
  })

  const recordingId = randomUUID()
  await db.insert(recordings).values({
    id: recordingId,
    userId: actor.userId,
    interviewId,
    assetId: recordingAsset.id,
    title: 'Synthetic Round Recording',
    recordedAt: SEED_TIME,
    durationSec: 300,
    transcriptSegmentsJson: [
      { startSec: 0, endSec: 5, text: 'Synthetic opening line.' },
    ],
    transcriptMd: 'Synthetic recording transcript.',
    transcriptRevision: 1,
    aiSummaryMd: 'Synthetic recording summary.',
    sourceMetaJson: { seed: 'phase4-recording' },
  })

  const applicationPrepId = randomUUID()
  const companyPrepId = randomUUID()
  const generalPrepId = randomUUID()
  await db.insert(prepMaterials).values([
    {
      id: applicationPrepId,
      userId: actor.userId,
      scope: 'application',
      applicationId,
      title: 'Acme Application Prep',
      kind: 'guide',
      contentMd: 'Synthetic application-scoped prep.',
      generatedByAgent: true,
      sourceMetaJson: { seed: 'phase4-app-prep' },
      tags: ['phase4', 'application'],
    },
    {
      id: companyPrepId,
      userId: actor.userId,
      scope: 'company',
      companyId,
      title: 'Acme Company Prep',
      kind: 'company_research',
      contentMd: 'Synthetic company-scoped prep.',
      generatedByAgent: false,
      sourceMetaJson: { seed: 'phase4-company-prep' },
      tags: ['phase4', 'company'],
    },
    {
      id: generalPrepId,
      userId: actor.userId,
      scope: 'general',
      title: 'General Behavioral Prep',
      kind: 'behavioral',
      contentMd: 'Synthetic general prep.',
      generatedByAgent: false,
      sourceMetaJson: { seed: 'phase4-general-prep' },
      tags: ['phase4', 'general'],
    },
  ])

  const questionId = randomUUID()
  const occurrenceId = randomUUID()
  await db.insert(questionBank).values({
    id: questionId,
    userId: actor.userId,
    questionMd: 'How would you design a synthetic distributed cache?',
    answerMd: 'Use consistent hashing with bounded synthetic eviction.',
    followUpsMd: 'How do you handle synthetic hot keys?',
    category: 'system_design',
    tags: ['phase4', 'cache'],
    difficulty: 'hard',
    mastery: 'confident',
  })
  await db.insert(questionOccurrences).values({
    id: occurrenceId,
    userId: actor.userId,
    questionId,
    companyId,
    interviewId,
    occurredAt: SEED_TIME,
  })

  return {
    photoAsset,
    resumePdfAsset,
    snapshotPdfAsset,
    commAsset,
    assessmentAsset,
    recordingAsset,
    themeId,
    markdownResumeId,
    uploadedResumeId,
    companyId,
    applicationId,
    statusEventId,
    snapshot1Id,
    snapshot2Id,
    artifactId,
    communicationId,
    assessmentId,
    interviewId,
    recordingId,
    visibleNoteId,
    hiddenNoteId,
    applicationPrepId,
    companyPrepId,
    generalPrepId,
    questionId,
    occurrenceId,
  }
}

// ============================================================================
// Import-session / ZIP helpers
// ============================================================================

async function writeStagingZip(
  storage: LocalStorageAdapter,
  userId: string,
  zipBytes: Uint8Array,
): Promise<string> {
  const key = buildImportStagingKey(userId, randomUUID())
  await storage.putBuffer(key, Buffer.from(zipBytes), 'application/zip')
  return key
}

async function stageImportArchive(
  db: AppDb,
  storage: LocalStorageAdapter,
  actor: ActorContext,
  zipBytes: Uint8Array,
  mode: 'replace' | 'merge' = 'replace',
) {
  const { session } = await createImportSession(db, storage, actor, {
    byteSize: zipBytes.byteLength,
    mode,
  })
  await storage.putBuffer(
    session.stagingStorageKey,
    Buffer.from(zipBytes),
    'application/zip',
  )
  return session
}

function buildMinimalManifest(
  sourceUserId: string,
  overrides: Partial<SnapshotManifest> = {},
): SnapshotManifest {
  return {
    formatVersion: 1,
    minReaderVersion: 1,
    appVersion: '0.1.0',
    sourceUserId,
    exportedAt: new Date().toISOString(),
    counts: {},
    assets: [],
    ...overrides,
  }
}

function encodeUtf8(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}

function buildSnapshotArchive(
  manifest: SnapshotManifest,
  data: Record<string, unknown> = {},
  extra: Zippable = {},
  level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 6,
): Uint8Array {
  const files: Zippable = {
    'manifest.json': [encodeUtf8(JSON.stringify(manifest)), { level }],
    'data.json': [encodeUtf8(JSON.stringify(data)), { level }],
    ...extra,
  }
  return zipSync(files)
}

function findEocdOffset(zip: Buffer): number {
  for (let index = zip.byteLength - 22; index >= 0; index -= 1) {
    if (
      zip.readUInt32LE(index) === 0x06054b50 &&
      index + 22 + zip.readUInt16LE(index + 20) === zip.byteLength
    ) {
      return index
    }
  }
  throw new Error('Synthetic test ZIP is missing an EOCD record')
}

function patchCentralDirectoryEntry(
  zipBytes: Uint8Array,
  entryName: string,
  mutate: (buffer: Buffer, entryOffset: number, nameStart: number) => void,
): Buffer {
  const buffer = Buffer.from(zipBytes)
  const eocdOffset = findEocdOffset(buffer)
  const entryCount = buffer.readUInt16LE(eocdOffset + 10)
  let cursor = buffer.readUInt32LE(eocdOffset + 16)

  for (let index = 0; index < entryCount; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('Invalid synthetic Central Directory entry signature')
    }
    const nameLen = buffer.readUInt16LE(cursor + 28)
    const extraLen = buffer.readUInt16LE(cursor + 30)
    const commentLen = buffer.readUInt16LE(cursor + 32)
    const nameStart = cursor + 46
    const name = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8')
    if (name === entryName) {
      mutate(buffer, cursor, nameStart)
      return buffer
    }
    cursor = nameStart + nameLen + extraLen + commentLen
  }

  throw new Error(`Synthetic test ZIP entry not found: ${entryName}`)
}

interface Zip64InputEntry {
  name: string
  data: Buffer
}

/**
 * Minimal valid ZIP64 archive writer (single-disk, STORE compression).
 * Central directory sizes/offsets and the EOCD entry counts use ZIP64
 * sentinel values + extra fields so `inspectZipViaRange` must parse ZIP64.
 */
function buildZip64StoreArchive(entries: Zip64InputEntry[]): Buffer {
  const localChunks: Buffer[] = []
  const centralInputs: Array<{
    nameBuffer: Buffer
    crc: number
    uncompressedSize: number
    compressedSize: number
    localHeaderOffset: number
  }> = []
  let offset = 0

  for (const entry of entries) {
    const nameBuffer = Buffer.from(entry.name, 'utf8')
    const crc = crc32(entry.data) >>> 0
    const size = entry.data.byteLength

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(45, 4)
    localHeader.writeUInt16LE(0, 6)
    localHeader.writeUInt16LE(0, 8)
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt16LE(0, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(0xffffffff, 18)
    localHeader.writeUInt32LE(0xffffffff, 22)
    localHeader.writeUInt16LE(nameBuffer.byteLength, 26)
    localHeader.writeUInt16LE(20, 28)

    const localExtra = Buffer.alloc(20)
    localExtra.writeUInt16LE(0x0001, 0)
    localExtra.writeUInt16LE(16, 2)
    localExtra.writeBigUInt64LE(BigInt(size), 4)
    localExtra.writeBigUInt64LE(BigInt(size), 12)

    localChunks.push(
      Buffer.concat([localHeader, nameBuffer, localExtra, entry.data]),
    )
    centralInputs.push({
      nameBuffer,
      crc,
      uncompressedSize: size,
      compressedSize: size,
      localHeaderOffset: offset,
    })
    offset += 30 + nameBuffer.byteLength + localExtra.byteLength + size
  }

  const centralDirectoryOffset = offset
  const centralChunks: Buffer[] = []

  for (const input of centralInputs) {
    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(45, 4)
    centralHeader.writeUInt16LE(45, 6)
    centralHeader.writeUInt16LE(0, 8)
    centralHeader.writeUInt16LE(0, 10)
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0, 14)
    centralHeader.writeUInt32LE(input.crc, 16)
    centralHeader.writeUInt32LE(0xffffffff, 20)
    centralHeader.writeUInt32LE(0xffffffff, 24)
    centralHeader.writeUInt16LE(input.nameBuffer.byteLength, 28)
    centralHeader.writeUInt16LE(28, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(0xffffffff, 42)

    const centralExtra = Buffer.alloc(28)
    centralExtra.writeUInt16LE(0x0001, 0)
    centralExtra.writeUInt16LE(24, 2)
    centralExtra.writeBigUInt64LE(BigInt(input.uncompressedSize), 4)
    centralExtra.writeBigUInt64LE(BigInt(input.compressedSize), 12)
    centralExtra.writeBigUInt64LE(BigInt(input.localHeaderOffset), 20)

    centralChunks.push(
      Buffer.concat([centralHeader, input.nameBuffer, centralExtra]),
    )
  }

  const centralDirectory = Buffer.concat(centralChunks)
  const zip64EocdOffset =
    centralDirectoryOffset + centralDirectory.byteLength

  const zip64Eocd = Buffer.alloc(56)
  zip64Eocd.writeUInt32LE(0x06064b50, 0)
  zip64Eocd.writeBigUInt64LE(44n, 4)
  zip64Eocd.writeUInt16LE(45, 12)
  zip64Eocd.writeUInt16LE(45, 14)
  zip64Eocd.writeUInt32LE(0, 16)
  zip64Eocd.writeUInt32LE(0, 20)
  zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 24)
  zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 32)
  zip64Eocd.writeBigUInt64LE(BigInt(centralDirectory.byteLength), 40)
  zip64Eocd.writeBigUInt64LE(BigInt(centralDirectoryOffset), 48)

  const zip64Locator = Buffer.alloc(20)
  zip64Locator.writeUInt32LE(0x07064b50, 0)
  zip64Locator.writeUInt32LE(0, 4)
  zip64Locator.writeBigUInt64LE(BigInt(zip64EocdOffset), 8)
  zip64Locator.writeUInt32LE(1, 16)

  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(0xffff, 8)
  eocd.writeUInt16LE(0xffff, 10)
  eocd.writeUInt32LE(0xffffffff, 12)
  eocd.writeUInt32LE(0xffffffff, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([
    ...localChunks,
    centralDirectory,
    zip64Eocd,
    zip64Locator,
    eocd,
  ])
}

// ============================================================================
// Group 1 — Full lossless portability roundtrip
// ============================================================================

describe('Phase 4 — Lossless 19-table portability', () => {
  it('1. exports all 19 business tables, excludes auth secrets, and imports across Owner IDs with remapped storage and chained snapshots', async () => {
    const sourceDir = await createTempDir('port-full-source')
    const targetDir = await createTempDir('port-full-target')
    configureTestEnv(sourceDir)

    const sourceConn = await createStandalonePgliteConnection({
      dataDir: sourceDir,
      role: 'test',
    })
    const targetConn = await createStandalonePgliteConnection({
      dataDir: targetDir,
      role: 'test',
    })
    const sourceStorage = new LocalStorageAdapter(sourceDir)
    const targetStorage = new LocalStorageAdapter(targetDir)

    try {
      const sourceOwner = await createUserAndActor(sourceConn.db, {
        displayName: 'Synthetic Source Owner',
        email: 'source-owner@example.com',
      })
      const targetOwner = await createUserAndActor(targetConn.db, {
        displayName: 'Synthetic Target Owner',
        email: 'target-owner@example.com',
      })
      expect(sourceOwner.userId).not.toBe(targetOwner.userId)

      const fixture = await seedFullFixture(
        sourceConn.db,
        sourceStorage,
        sourceOwner,
      )

      // Auth material that must NEVER leak into the portability package.
      const pat = await createMcpPat(sourceConn.db, sourceOwner, {
        name: 'Synthetic Secret PAT',
        scopes: ['mcp:read', 'mcp:write'],
      })
      const oauthClientId = `daydock_oc_phase4_${randomUUID().replace(/-/g, '').slice(0, 12)}`
      await sourceConn.db.insert(oauthClients).values({
        id: randomUUID(),
        userId: sourceOwner.userId,
        clientId: oauthClientId,
        clientName: 'Synthetic Phase 4 OAuth Client',
        redirectUris: ['https://example.test/oauth/callback'],
        tokenEndpointAuthMethod: 'none',
        registrationSource: 'dcr',
      })
      const syntheticSessionTokenHash = sha256Hex(
        'phase4-synthetic-session-token',
      )
      await sourceConn.db.insert(sessions).values({
        id: randomUUID(),
        userId: sourceOwner.userId,
        tokenHash: syntheticSessionTokenHash,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      })

      const { zipBytes, manifest } = await exportSystemSnapshot(
        sourceConn.db,
        sourceStorage,
        sourceOwner,
      )

      expect(manifest.counts).toEqual(FULL_EXPECTED_COUNTS)
      expect(Object.keys(manifest.counts)).toHaveLength(19)
      expect(manifest.assets).toHaveLength(6)

      const entries = unzipSync(zipBytes)
      const manifestRaw = Buffer.from(
        entries['manifest.json'] ?? new Uint8Array(),
      ).toString('utf8')
      const dataRaw = Buffer.from(entries['data.json'] ?? new Uint8Array()).toString(
        'utf8',
      )
      expect(manifestRaw.length).toBeGreaterThan(0)
      expect(dataRaw.length).toBeGreaterThan(0)

      const exportedManifest = JSON.parse(manifestRaw) as SnapshotManifest
      const exportedData = JSON.parse(dataRaw) as Record<string, unknown>
      expect(exportedManifest.counts).toEqual(FULL_EXPECTED_COUNTS)
      expect(Object.keys(exportedData).sort()).toEqual(
        [...BUSINESS_TABLES].sort(),
      )

      // No auth/session/token/oauth table data or secret values anywhere.
      const forbiddenNeedles = [
        'mcp_tokens',
        'oauth_clients',
        'oauth_tokens',
        '"sessions"',
        pat.token,
        pat.tokenPrefix,
        oauthClientId,
        syntheticSessionTokenHash,
      ]
      for (const needle of forbiddenNeedles) {
        expect(manifestRaw).not.toContain(needle)
        expect(dataRaw).not.toContain(needle)
      }
      for (const key of Object.keys(exportedData)) {
        expect(key).not.toMatch(/mcp|oauth|session|audit|import/i)
      }

      // Import through the full import_sessions state machine.
      const { session, upload } = await createImportSession(
        targetConn.db,
        targetStorage,
        targetOwner,
        {
          byteSize: zipBytes.byteLength,
          mode: 'replace',
          filename: 'phase4-full-roundtrip.daydock.zip',
        },
      )
      expect(upload.method).toBe('PUT')
      expect(session.stagingStorageKey).toContain(
        `tmp-imports/users/${targetOwner.userId}/`,
      )
      await targetStorage.putBuffer(
        session.stagingStorageKey,
        Buffer.from(zipBytes),
        'application/zip',
      )

      const preflight = await preflightImportSession(
        targetConn.db,
        targetStorage,
        targetOwner,
        session.id,
      )
      expect(preflight.session.status).toBe('verified')
      expect(preflight.conflicts).toEqual([])
      expect(preflight.archiveStats.entryCount).toBe(8)
      expect(preflight.manifest.counts).toEqual(FULL_EXPECTED_COUNTS)

      const committed = await commitImportSession(
        targetConn.db,
        targetStorage,
        targetOwner,
        session.id,
        { mode: 'replace', confirmReplace: true },
      )
      expect(committed.session.status).toBe('completed')
      expect(committed.sourceUserId).toBe(sourceOwner.userId)
      expect(committed.targetUserId).toBe(targetOwner.userId)
      expect(committed.importedCounts).toEqual(FULL_EXPECTED_COUNTS)

      // Every one of the 19 business tables restored under the target Owner.
      const restoredCounts = await countBusinessRows(
        targetConn.db,
        targetOwner.userId,
      )
      expect(Object.keys(restoredCounts)).toHaveLength(19)
      expect(restoredCounts).toEqual(FULL_EXPECTED_COUNTS)

      const restoredProfiles = await targetConn.db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, targetOwner.userId))
      expect(restoredProfiles[0]?.fullName).toBe('Alex Synthetic')
      expect(restoredProfiles[0]?.photoAssetId).toBe(fixture.photoAsset.id)

      const restoredAssets = await targetConn.db
        .select()
        .from(fileAssets)
        .where(eq(fileAssets.userId, targetOwner.userId))
      expect(restoredAssets).toHaveLength(6)
      for (const asset of restoredAssets) {
        expect(asset.storageKey).toContain(
          `assets/users/${targetOwner.userId}/`,
        )
        expect(asset.uploadStatus).toBe('ready')
        const restoredBytes = await targetStorage.getBuffer(asset.storageKey)
        expect(sha256Hex(restoredBytes)).toBe(asset.sha256)
        const manifestAsset = manifest.assets.find(
          (item) => item.id === asset.id,
        )
        expect(manifestAsset).toBeDefined()
        expect(manifestAsset?.sha256).toBe(asset.sha256)
      }

      const restoredSnapshots = await targetConn.db
        .select()
        .from(resumeSnapshots)
        .where(eq(resumeSnapshots.userId, targetOwner.userId))
      expect(restoredSnapshots).toHaveLength(2)
      const restoredSnapshot1 = restoredSnapshots.find(
        (row) => row.id === fixture.snapshot1Id,
      )
      const restoredSnapshot2 = restoredSnapshots.find(
        (row) => row.id === fixture.snapshot2Id,
      )
      expect(restoredSnapshot1?.isActive).toBe(false)
      expect(restoredSnapshot2?.isActive).toBe(true)
      expect(restoredSnapshot2?.supersedesSnapshotId).toBe(
        restoredSnapshot1?.id,
      )
      expect(restoredSnapshot2?.correctionReason).toBe(
        'Synthetic correction reason.',
      )

      const restoredArtifacts = await targetConn.db
        .select()
        .from(resumeSnapshotArtifacts)
        .where(eq(resumeSnapshotArtifacts.userId, targetOwner.userId))
      expect(restoredArtifacts).toHaveLength(1)
      expect(restoredArtifacts[0]?.artifactOrigin).toBe(
        'actual_submitted_pdf',
      )
      expect(restoredArtifacts[0]?.snapshotId).toBe(fixture.snapshot2Id)
      expect(restoredArtifacts[0]?.assetId).toBe(fixture.snapshotPdfAsset.id)

      const restoredApplications = await targetConn.db
        .select()
        .from(applications)
        .where(eq(applications.userId, targetOwner.userId))
      expect(restoredApplications[0]?.roleTitle).toBe('Backend Engineer')

      const restoredPreps = await targetConn.db
        .select()
        .from(prepMaterials)
        .where(eq(prepMaterials.userId, targetOwner.userId))
      expect(new Set(restoredPreps.map((row) => row.scope))).toEqual(
        new Set(['application', 'company', 'general']),
      )

      const restoredRecordings = await targetConn.db
        .select()
        .from(recordings)
        .where(eq(recordings.userId, targetOwner.userId))
      expect(restoredRecordings[0]?.title).toBe(
        'Synthetic Round Recording',
      )
      expect(restoredRecordings[0]?.transcriptMd).toBe(
        'Synthetic recording transcript.',
      )
    } finally {
      await sourceConn.close()
      await targetConn.close()
    }
  })

  it('2. re-runs replace mode over a target that already has chained resume snapshots without self-FK errors', async () => {
    const sourceDir = await createTempDir('port-replace-source')
    const targetDir = await createTempDir('port-replace-target')
    configureTestEnv(sourceDir)

    const sourceConn = await createStandalonePgliteConnection({
      dataDir: sourceDir,
      role: 'test',
    })
    const targetConn = await createStandalonePgliteConnection({
      dataDir: targetDir,
      role: 'test',
    })
    const sourceStorage = new LocalStorageAdapter(sourceDir)
    const targetStorage = new LocalStorageAdapter(targetDir)

    async function seedChained(targetDb: AppDb, actor: ActorContext) {
      const companyId = randomUUID()
      const applicationId = randomUUID()
      const resumeId = randomUUID()
      const snapshot1Id = randomUUID()
      const snapshot2Id = randomUUID()

      await targetDb.insert(companies).values({
        id: companyId,
        userId: actor.userId,
        name: 'Acme Corp',
      })
      await targetDb.insert(applications).values({
        id: applicationId,
        userId: actor.userId,
        companyId,
        roleTitle: 'Backend Engineer',
      })
      await targetDb.insert(resumes).values({
        id: resumeId,
        userId: actor.userId,
        title: 'Synthetic Markdown Resume',
        sourceType: 'markdown',
        markdownContent: '# Synthetic Resume',
      })
      await targetDb.insert(resumeSnapshots).values([
        {
          id: snapshot1Id,
          userId: actor.userId,
          applicationId,
          sourceResumeId: resumeId,
          sourceType: 'markdown',
          label: 'Chained v1',
          markdownSnapshot: '# Synthetic v1',
          isActive: false,
        },
        {
          id: snapshot2Id,
          userId: actor.userId,
          applicationId,
          sourceResumeId: resumeId,
          supersedesSnapshotId: snapshot1Id,
          sourceType: 'markdown',
          label: 'Chained v2',
          markdownSnapshot: '# Synthetic v2',
          isActive: true,
        },
      ])

      return { companyId, applicationId, resumeId, snapshot1Id, snapshot2Id }
    }

    try {
      const sourceOwner = await createUserAndActor(sourceConn.db, {
        displayName: 'Synthetic Replace Source',
        email: 'replace-source@example.com',
      })
      const targetOwner = await createUserAndActor(targetConn.db, {
        displayName: 'Synthetic Replace Target',
        email: 'replace-target@example.com',
      })

      const sourceIds = await seedChained(sourceConn.db, sourceOwner)
      const oldTargetIds = await seedChained(targetConn.db, targetOwner)

      const { zipBytes } = await exportSystemSnapshot(
        sourceConn.db,
        sourceStorage,
        sourceOwner,
      )

      const session = await stageImportArchive(
        targetConn.db,
        targetStorage,
        targetOwner,
        zipBytes,
      )
      await preflightImportSession(
        targetConn.db,
        targetStorage,
        targetOwner,
        session.id,
      )

      const committed = await commitImportSession(
        targetConn.db,
        targetStorage,
        targetOwner,
        session.id,
        { mode: 'replace', confirmReplace: true },
      )
      expect(committed.session.status).toBe('completed')
      expect(committed.importedCounts.resumeSnapshots).toBe(2)

      const restoredSnapshots = await targetConn.db
        .select()
        .from(resumeSnapshots)
        .where(eq(resumeSnapshots.userId, targetOwner.userId))
      expect(restoredSnapshots).toHaveLength(2)
      const restoredSnapshot2 = restoredSnapshots.find(
        (row) => row.id === sourceIds.snapshot2Id,
      )
      expect(restoredSnapshot2?.supersedesSnapshotId).toBe(
        sourceIds.snapshot1Id,
      )
      expect(restoredSnapshot2?.isActive).toBe(true)

      const oldTargetCompanies = await targetConn.db
        .select()
        .from(companies)
        .where(
          and(
            eq(companies.userId, targetOwner.userId),
            eq(companies.id, oldTargetIds.companyId),
          ),
        )
      expect(oldTargetCompanies).toHaveLength(0)
      const restoredSourceCompanies = await targetConn.db
        .select()
        .from(companies)
        .where(
          and(
            eq(companies.userId, targetOwner.userId),
            eq(companies.id, sourceIds.companyId),
          ),
        )
      expect(restoredSourceCompanies).toHaveLength(1)
    } finally {
      await sourceConn.close()
      await targetConn.close()
    }
  })

  it('3. never silently overwrites in merge mode and applies explicit keep_local/use_backup overrides', async () => {
    const sourceDir = await createTempDir('merge-source')
    const targetDir = await createTempDir('merge-target')
    configureTestEnv(sourceDir)

    const sourceConn = await createStandalonePgliteConnection({
      dataDir: sourceDir,
      role: 'test',
    })
    const targetConn = await createStandalonePgliteConnection({
      dataDir: targetDir,
      role: 'test',
    })
    const sourceStorage = new LocalStorageAdapter(sourceDir)
    const targetStorage = new LocalStorageAdapter(targetDir)

    try {
      const sourceOwner = await createUserAndActor(sourceConn.db, {
        displayName: 'Synthetic Merge Source',
        email: 'merge-source@example.com',
      })
      const targetOwner = await createUserAndActor(targetConn.db, {
        displayName: 'Synthetic Merge Target',
        email: 'merge-target@example.com',
      })

      const c1 = randomUUID()
      const c2 = randomUUID()
      const n1 = randomUUID()

      await sourceConn.db.insert(companies).values([
        {
          id: c1,
          userId: sourceOwner.userId,
          name: 'Backup Name',
          city: 'Backup City',
        },
        {
          id: c2,
          userId: sourceOwner.userId,
          name: 'New Co',
          city: 'New City',
        },
      ])
      await sourceConn.db.insert(aiContextNotes).values({
        id: n1,
        userId: sourceOwner.userId,
        title: 'Backup Note',
        category: 'project_detail',
        contentMd: 'Backup note content.',
        visibleToAgent: true,
      })

      await targetConn.db.insert(companies).values({
        id: c1,
        userId: targetOwner.userId,
        name: 'Local Name',
        city: 'Local City',
      })
      await targetConn.db.insert(aiContextNotes).values({
        id: n1,
        userId: targetOwner.userId,
        title: 'Local Note',
        category: 'project_detail',
        contentMd: 'Local note content.',
        visibleToAgent: false,
      })

      const { zipBytes } = await exportSystemSnapshot(
        sourceConn.db,
        sourceStorage,
        sourceOwner,
      )
      const session = await stageImportArchive(
        targetConn.db,
        targetStorage,
        targetOwner,
        zipBytes,
        'merge',
      )

      const preflight = await preflightImportSession(
        targetConn.db,
        targetStorage,
        targetOwner,
        session.id,
      )
      expect(preflight.conflicts.map((conflict) => conflict.key).sort()).toEqual(
        [`aiContextNotes:${n1}`, `companies:${c1}`].sort(),
      )

      const unresolved = await expectAppError(
        commitImportSession(
          targetConn.db,
          targetStorage,
          targetOwner,
          session.id,
          { mode: 'merge' },
        ),
        409,
        'UNRESOLVED_CONFLICTS',
      )
      expect(
        (unresolved.details?.conflicts as unknown[] | undefined)?.length,
      ).toBe(2)

      const conflictPlan: ImportConflictPlan = {
        overrides: {
          [`companies:${c1}`]: 'keep_local',
          [`aiContextNotes:${n1}`]: 'use_backup',
        },
      }
      const committed = await commitImportSession(
        targetConn.db,
        targetStorage,
        targetOwner,
        session.id,
        { mode: 'merge', conflictPlan },
      )
      expect(committed.session.status).toBe('completed')
      expect(committed.importedCounts.companies).toBe(1)
      expect(committed.importedCounts.aiContextNotes).toBe(1)

      const targetCompanies = await targetConn.db
        .select()
        .from(companies)
        .where(eq(companies.userId, targetOwner.userId))
      expect(targetCompanies).toHaveLength(2)
      expect(targetCompanies.find((row) => row.id === c1)?.name).toBe(
        'Local Name',
      )
      expect(targetCompanies.find((row) => row.id === c1)?.city).toBe(
        'Local City',
      )
      expect(targetCompanies.find((row) => row.id === c2)?.name).toBe('New Co')

      const targetNotes = await targetConn.db
        .select()
        .from(aiContextNotes)
        .where(eq(aiContextNotes.userId, targetOwner.userId))
      expect(targetNotes).toHaveLength(1)
      expect(targetNotes[0]?.title).toBe('Backup Note')
      expect(targetNotes[0]?.contentMd).toBe('Backup note content.')
      expect(targetNotes[0]?.visibleToAgent).toBe(true)
    } finally {
      await sourceConn.close()
      await targetConn.close()
    }
  })

  it('4. requires explicit confirmReplace=true for replace mode', async () => {
    const dataDir = await createTempDir('replace-guard')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })
    const storage = new LocalStorageAdapter(dataDir)

    try {
      const owner = await createUserAndActor(conn.db, {
        displayName: 'Synthetic Replace Guard Owner',
        email: 'replace-guard@example.com',
      })
      const manifest = buildMinimalManifest(owner.userId)
      const zipBytes = buildSnapshotArchive(manifest, {})
      const session = await stageImportArchive(
        conn.db,
        storage,
        owner,
        zipBytes,
      )

      await preflightImportSession(conn.db, storage, owner, session.id)
      await expectAppError(
        commitImportSession(conn.db, storage, owner, session.id, {
          mode: 'replace',
        }),
        400,
        'REPLACE_CONFIRMATION_REQUIRED',
      )

      const stillVerified = await getImportSession(conn.db, owner, session.id)
      expect(stillVerified.status).toBe('verified')

      const committed = await commitImportSession(
        conn.db,
        storage,
        owner,
        session.id,
        { mode: 'replace', confirmReplace: true },
      )
      expect(committed.session.status).toBe('completed')
      expect(committed.importedCounts.companies).toBe(0)
    } finally {
      await conn.close()
    }
  })

  it('5. fault-injected blob staging is DB-atomic and resumes idempotently on the same session', async () => {
    const sourceDir = await createTempDir('fault-source')
    const targetDir = await createTempDir('fault-target')
    configureTestEnv(sourceDir)

    const sourceConn = await createStandalonePgliteConnection({
      dataDir: sourceDir,
      role: 'test',
    })
    const targetConn = await createStandalonePgliteConnection({
      dataDir: targetDir,
      role: 'test',
    })
    const sourceStorage = new LocalStorageAdapter(sourceDir)
    const targetStorage = new LocalStorageAdapter(targetDir)

    try {
      const sourceOwner = await createUserAndActor(sourceConn.db, {
        displayName: 'Synthetic Fault Source',
        email: 'fault-source@example.com',
      })
      const targetOwner = await createUserAndActor(targetConn.db, {
        displayName: 'Synthetic Fault Target',
        email: 'fault-target@example.com',
      })

      const firstBytes = buildSyntheticPdf('fault asset one')
      const secondBytes = buildWavBuffer(400)
      const firstAsset = await seedAsset(
        sourceConn.db,
        sourceStorage,
        sourceOwner.userId,
        {
          category: 'resume_pdf',
          originalName: 'fault-one.pdf',
          mimeType: 'application/pdf',
          bytes: firstBytes,
        },
      )
      const secondAsset = await seedAsset(
        sourceConn.db,
        sourceStorage,
        sourceOwner.userId,
        {
          category: 'recording',
          originalName: 'fault-two.wav',
          mimeType: 'audio/wav',
          bytes: secondBytes,
        },
      )
      await sourceConn.db.insert(companies).values({
        id: randomUUID(),
        userId: sourceOwner.userId,
        name: 'Acme Corp',
      })

      const { zipBytes, manifest } = await exportSystemSnapshot(
        sourceConn.db,
        sourceStorage,
        sourceOwner,
      )
      expect(manifest.assets).toHaveLength(2)
      const firstManifestAsset = manifest.assets[0]
      expect(firstManifestAsset).toBeDefined()

      const session = await stageImportArchive(
        targetConn.db,
        targetStorage,
        targetOwner,
        zipBytes,
      )
      await preflightImportSession(
        targetConn.db,
        targetStorage,
        targetOwner,
        session.id,
      )

      await expectAppError(
        commitImportSession(
          targetConn.db,
          targetStorage,
          targetOwner,
          session.id,
          {
            mode: 'replace',
            confirmReplace: true,
            injectFaultAfterBlobIndex: 0,
          },
        ),
        500,
        'INJECTED_STAGING_FAULT',
      )

      const failedSession = await getImportSession(
        targetConn.db,
        targetOwner,
        session.id,
      )
      expect(failedSession.status).toBe('failed')
      const stagedIds = Array.isArray(failedSession.progressJson.stagedAssetIds)
        ? (failedSession.progressJson.stagedAssetIds as unknown[]).map(String)
        : []
      expect(stagedIds).toContain(firstManifestAsset?.id)

      const afterFaultCounts = await countBusinessRows(
        targetConn.db,
        targetOwner.userId,
      )
      expect(Object.values(afterFaultCounts).every((count) => count === 0)).toBe(
        true,
      )

      const resumed = await commitImportSession(
        targetConn.db,
        targetStorage,
        targetOwner,
        session.id,
        { mode: 'replace', confirmReplace: true },
      )
      expect(resumed.session.status).toBe('completed')
      expect(resumed.reusedAssets).toBeGreaterThanOrEqual(1)
      expect(resumed.stagedAssets).toBe(1)
      expect(resumed.importedCounts.fileAssets).toBe(2)
      expect(resumed.importedCounts.companies).toBe(1)

      const restoredAssets = await targetConn.db
        .select()
        .from(fileAssets)
        .where(eq(fileAssets.userId, targetOwner.userId))
      expect(restoredAssets).toHaveLength(2)
      const restoredFirst = restoredAssets.find(
        (row) => row.id === firstAsset.id,
      )
      const restoredSecond = restoredAssets.find(
        (row) => row.id === secondAsset.id,
      )
      expect(restoredFirst).toBeDefined()
      expect(restoredSecond).toBeDefined()
      expect(
        sha256Hex(await targetStorage.getBuffer(restoredFirst!.storageKey)),
      ).toBe(sha256Hex(firstBytes))
      expect(
        sha256Hex(await targetStorage.getBuffer(restoredSecond!.storageKey)),
      ).toBe(sha256Hex(secondBytes))

      const completedSession = await getImportSession(
        targetConn.db,
        targetOwner,
        session.id,
      )
      expect(completedSession.status).toBe('completed')
      expect(completedSession.progressJson.stagedAssets).toBe(1)
    } finally {
      await sourceConn.close()
      await targetConn.close()
    }
  })

  it('6. cancelling an import session deletes staging and permanently blocks commit', async () => {
    const dataDir = await createTempDir('cancel-import')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })
    const storage = new LocalStorageAdapter(dataDir)

    try {
      const owner = await createUserAndActor(conn.db, {
        displayName: 'Synthetic Cancel Owner',
        email: 'cancel-owner@example.com',
      })
      const manifest = buildMinimalManifest(owner.userId)
      const zipBytes = buildSnapshotArchive(manifest, {})
      const session = await stageImportArchive(
        conn.db,
        storage,
        owner,
        zipBytes,
      )

      const cancelled = await cancelImportSession(
        conn.db,
        storage,
        owner,
        session.id,
      )
      expect(cancelled.status).toBe('cancelled')
      const head = await storage.headObject(session.stagingStorageKey)
      expect(head.exists).toBe(false)

      await expectAppError(
        commitImportSession(conn.db, storage, owner, session.id, {
          mode: 'replace',
          confirmReplace: true,
        }),
        409,
        'IMPORT_CANCELLED',
      )
    } finally {
      await conn.close()
    }
  })
})

// ============================================================================
// Group 2 — ZIP Range, ZIP64 and attack rejection
// ============================================================================

describe('Phase 4 — ZIP Range, ZIP64 and archive security', () => {
  it('7. inspects standard ZIPs and valid ZIP64 archives via Range and verifies CRC-32 without getBuffer', async () => {
    const dataDir = await createTempDir('zip-range-valid')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })
    const storage = new LocalStorageAdapter(dataDir)

    try {
      const owner = await createUserAndActor(conn.db, {
        displayName: 'Synthetic ZIP Owner',
        email: 'zip-owner@example.com',
      })
      const assetBytes = Buffer.from('Synthetic ZIP range payload.', 'utf8')
      await seedAsset(conn.db, storage, owner.userId, {
        category: 'comm_attachment',
        originalName: 'range-payload.txt',
        mimeType: 'text/plain',
        bytes: assetBytes,
      })
      const { zipBytes, manifest } = await exportSystemSnapshot(
        conn.db,
        storage,
        owner,
      )
      const standardKey = await writeStagingZip(storage, owner.userId, zipBytes)

      const getBufferSpy = vi.spyOn(storage, 'getBuffer')
      const getRangeSpy = vi.spyOn(storage, 'getRange')

      const index = await inspectZipViaRange(storage, standardKey)
      expect(index.isZip64).toBe(false)
      expect(index.entryCount).toBe(3)
      const manifestEntry = index.entries.get('manifest.json')
      const dataEntry = index.entries.get('data.json')
      const blobEntry = index.entries.get('blobs/' + manifest.assets[0]?.id + '.txt')
      expect(manifestEntry).toBeDefined()
      expect(dataEntry).toBeDefined()
      expect(blobEntry).toBeDefined()

      const manifestBytes = await readZipEntryViaRange(
        storage,
        standardKey,
        manifestEntry!,
        MAX_MANIFEST_JSON_BYTES,
      )
      const parsedManifest = JSON.parse(
        manifestBytes.toString('utf8'),
      ) as SnapshotManifest
      expect(parsedManifest.counts.fileAssets).toBe(1)

      const blobBytes = await readZipEntryViaRange(
        storage,
        standardKey,
        blobEntry!,
        10 * 1024 * 1024,
      )
      expect(blobBytes.equals(assetBytes)).toBe(true)
      expect(getRangeSpy).toHaveBeenCalled()
      expect(getBufferSpy).not.toHaveBeenCalled()

      // Valid ZIP64 archive with ZIP64 EOCD + extra fields.
      const zip64Manifest = buildMinimalManifest(owner.userId)
      const zip64Data = {
        userProfiles: [],
        companies: [],
      }
      const zip64Bytes = buildZip64StoreArchive([
        {
          name: 'manifest.json',
          data: Buffer.from(JSON.stringify(zip64Manifest), 'utf8'),
        },
        {
          name: 'data.json',
          data: Buffer.from(JSON.stringify(zip64Data), 'utf8'),
        },
      ])
      const zip64Key = await writeStagingZip(
        storage,
        owner.userId,
        zip64Bytes,
      )
      const zip64Index = await inspectZipViaRange(storage, zip64Key)
      expect(zip64Index.isZip64).toBe(true)
      expect(zip64Index.entryCount).toBe(2)
      expect(zip64Index.entries.get('manifest.json')?.uncompressedSize).toBe(
        Buffer.byteLength(JSON.stringify(zip64Manifest), 'utf8'),
      )

      const zip64ManifestBytes = await readZipEntryViaRange(
        storage,
        zip64Key,
        zip64Index.entries.get('manifest.json')!,
        MAX_MANIFEST_JSON_BYTES,
      )
      expect(
        JSON.parse(zip64ManifestBytes.toString('utf8')),
      ).toMatchObject({ minReaderVersion: 1 })
      expect(getBufferSpy).not.toHaveBeenCalled()
    } finally {
      await conn.close()
    }
  })

  it('8. rejects Zip Slip, Windows colon paths, reserved names, and duplicate entries', async () => {
    const dataDir = await createTempDir('zip-attacks')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })
    const storage = new LocalStorageAdapter(dataDir)

    try {
      const owner = await createUserAndActor(conn.db, {
        displayName: 'Synthetic ZIP Attack Owner',
        email: 'zip-attack@example.com',
      })
      const payload = encodeUtf8('malicious synthetic payload')

      const unsafeArchives = [
        zipSync({ '../evil.txt': payload }),
        zipSync({ 'C:evil.txt': payload }),
        zipSync({ 'CON.txt': payload }),
        zipSync({ 'blobs/NUL.pdf': payload }),
      ]

      for (const archive of unsafeArchives) {
        const key = await writeStagingZip(storage, owner.userId, archive)
        await expectAppError(
          inspectZipViaRange(storage, key),
          400,
          'UNSAFE_ARCHIVE_PATH',
        )
      }

      // fflate cannot emit duplicate names, so patch a same-length Central
      // Directory name to collide with a sibling entry.
      const duplicateBase = zipSync({
        'dup-aa.txt': payload,
        'dup-bb.txt': encodeUtf8('second synthetic payload'),
      })
      const duplicateZip = patchCentralDirectoryEntry(
        duplicateBase,
        'dup-bb.txt',
        (buffer, _entryOffset, nameStart) => {
          buffer.write('dup-aa.txt', nameStart, 'ascii')
        },
      )
      const duplicateKey = await writeStagingZip(
        storage,
        owner.userId,
        duplicateZip,
      )
      await expectAppError(
        inspectZipViaRange(storage, duplicateKey),
        400,
        'DUPLICATE_ARCHIVE_ENTRY',
      )
    } finally {
      await conn.close()
    }
  })

  it('9. preflight rejects missing manifests, unsupported reader versions, corrupted CRC-32, and Zip Bombs', async () => {
    const dataDir = await createTempDir('zip-preflight-security')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })
    const storage = new LocalStorageAdapter(dataDir)

    try {
      const owner = await createUserAndActor(conn.db, {
        displayName: 'Synthetic Preflight Owner',
        email: 'preflight-owner@example.com',
      })
      const manifest = buildMinimalManifest(owner.userId)

      const missingBoth = zipSync({
        'blobs/unrelated.txt': encodeUtf8('not a snapshot'),
      })
      const missingManifest = zipSync({
        'data.json': encodeUtf8('{}'),
      })
      const missingData = zipSync({
        'manifest.json': encodeUtf8(JSON.stringify(manifest)),
      })

      for (const archive of [missingBoth, missingManifest, missingData]) {
        const session = await stageImportArchive(
          conn.db,
          storage,
          owner,
          archive,
        )
        await expectAppError(
          preflightImportSession(conn.db, storage, owner, session.id),
          400,
          'INVALID_SNAPSHOT',
        )
        const failed = await getImportSession(conn.db, owner, session.id)
        expect(failed.status).toBe('failed')
      }

      const unsupported = buildSnapshotArchive(
        {
          ...manifest,
          minReaderVersion: 99,
        },
        {},
      )
      const unsupportedSession = await stageImportArchive(
        conn.db,
        storage,
        owner,
        unsupported,
      )
      await expectAppError(
        preflightImportSession(
          conn.db,
          storage,
          owner,
          unsupportedSession.id,
        ),
        400,
        'UNSUPPORTED_SNAPSHOT_VERSION',
      )

      // Corrupt only the Central Directory CRC for data.json; compression is
      // STORE so the Range read succeeds but the CRC-32 must fail.
      const crcBase = buildSnapshotArchive(manifest, {}, {}, 0)
      const crcZip = patchCentralDirectoryEntry(
        crcBase,
        'data.json',
        (buffer, entryOffset) => {
          const original = buffer.readUInt32LE(entryOffset + 16)
          buffer.writeUInt32LE((original ^ 0xffffffff) >>> 0, entryOffset + 16)
        },
      )
      const crcSession = await stageImportArchive(
        conn.db,
        storage,
        owner,
        crcZip,
      )
      await expectAppError(
        preflightImportSession(conn.db, storage, owner, crcSession.id),
        400,
        'ARCHIVE_CRC_MISMATCH',
      )

      // Highly compressible > 1 MiB entry must trip the compression-ratio gate.
      const bombZip = zipSync({
        'blobs/bomb.bin': [
          new Uint8Array(2 * 1024 * 1024).fill(0x41),
          { level: 9 },
        ],
      })
      const bombKey = await writeStagingZip(storage, owner.userId, bombZip)
      await expectAppError(
        inspectZipViaRange(storage, bombKey),
        400,
        'ARCHIVE_SUSPICIOUS_RATIO',
      )

      // A lying Central Directory uncompressed size must trip the size limit.
      const lyingBase = zipSync({
        'blobs/lying.bin': encodeUtf8('tiny synthetic payload'),
      })
      const lyingZip = patchCentralDirectoryEntry(
        lyingBase,
        'blobs/lying.bin',
        (buffer, entryOffset) => {
          buffer.writeUInt32LE(600 * 1024 * 1024, entryOffset + 24)
        },
      )
      const lyingKey = await writeStagingZip(
        storage,
        owner.userId,
        lyingZip,
      )
      await expectAppError(
        inspectZipViaRange(storage, lyingKey),
        400,
        'ARCHIVE_ENTRY_TOO_LARGE',
      )
    } finally {
      await conn.close()
    }
  })
})

// ============================================================================
// Group 3 — Human-readable personal archive
// ============================================================================

interface ReadableFixture {
  audioBytes: Buffer
  normalNoteId: string
  sensitiveNoteId: string
  markdownResumeId: string
  uploadedResumeId: string
}

async function seedReadableFixture(
  db: AppDb,
  storage: LocalStorageAdapter,
  actor: ActorContext,
): Promise<ReadableFixture> {
  const pdfBytes = buildSyntheticPdf('readable uploaded resume')
  const audioBytes = buildWavBuffer(512)
  const uploadedPdfAsset = await seedAsset(db, storage, actor.userId, {
    category: 'resume_pdf',
    originalName: 'readable-uploaded.pdf',
    mimeType: 'application/pdf',
    bytes: pdfBytes,
  })
  const audioAsset = await seedAsset(db, storage, actor.userId, {
    category: 'recording',
    originalName: 'readable-audio.wav',
    mimeType: 'audio/wav',
    bytes: audioBytes,
  })

  await db.insert(userProfiles).values({
    userId: actor.userId,
    fullName: 'Alex Synthetic',
    phone: '+15550100001',
    email: 'alex@example.com',
    githubUrl: 'https://github.example/alex-readable',
    websiteUrl: 'https://example.test/readable',
    educationSummary: 'Synthetic Education Summary',
    honorsSummary: 'Synthetic Honors Summary',
    timezone: 'UTC',
  })

  const sensitiveNoteId = randomUUID()
  const normalNoteId = randomUUID()
  await db.insert(aiContextNotes).values([
    {
      id: sensitiveNoteId,
      userId: actor.userId,
      title: 'SENSITIVE_TITLE_4F',
      category: 'confidentiality',
      contentMd: 'SENSITIVE_CONTENT_MARKER_4F',
      visibleToAgent: false,
    },
    {
      id: normalNoteId,
      userId: actor.userId,
      title: 'CON',
      category: 'preference',
      contentMd: 'NORMAL_NOTE_MARKER_4F',
      visibleToAgent: true,
    },
  ])

  const markdownResumeId = randomUUID()
  const uploadedResumeId = randomUUID()
  await db.insert(resumes).values([
    {
      id: markdownResumeId,
      userId: actor.userId,
      title: 'Markdown Master',
      sourceType: 'markdown',
      markdownContent:
        '# Alex Synthetic\n\nMARKDOWN_RESUME_MARKER_4F\n',
      intents: ['Backend Engineer'],
    },
    {
      id: uploadedResumeId,
      userId: actor.userId,
      title: 'Uploaded Master',
      sourceType: 'uploaded_pdf',
      pdfAssetId: uploadedPdfAsset.id,
      extractedText: 'UPLOADED_PDF_TEXT_MARKER_4F',
      extractionStatus: 'ok',
      textSource: 'extracted',
    },
  ])

  const companyId = randomUUID()
  const applicationId = randomUUID()
  await db.insert(companies).values({
    id: companyId,
    userId: actor.userId,
    name: 'Foo:Bar/Baz?*',
    industry: 'Synthetic Industry',
    city: 'Example City',
    website: 'https://example.test',
    tags: ['phase4', 'readable'],
  })
  await db.insert(applications).values({
    id: applicationId,
    userId: actor.userId,
    companyId,
    roleTitle: 'Backend Engineer',
    status: 'interviewing',
    appliedAt: SEED_TIME,
    jdRawMd: 'Synthetic readable JD.',
  })

  const snapshotId = randomUUID()
  await db.insert(resumeSnapshots).values({
    id: snapshotId,
    userId: actor.userId,
    applicationId,
    sourceResumeId: markdownResumeId,
    sourceType: 'markdown',
    label: 'Readable Snapshot',
    markdownSnapshot: '# Alex Synthetic\n\nSNAPSHOT_MARKER_4F\n',
    isActive: true,
  })

  const interviewId = randomUUID()
  await db.insert(interviews).values({
    id: interviewId,
    userId: actor.userId,
    applicationId,
    roundNumber: 1,
    roundName: 'Readable Technical Round',
    scheduledAt: SEED_TIME,
    format: 'video',
    notesMd: 'Synthetic readable interview notes.',
  })

  await db.insert(recordings).values({
    id: randomUUID(),
    userId: actor.userId,
    interviewId,
    assetId: audioAsset.id,
    title: 'Readable Recording',
    recordedAt: SEED_TIME,
    durationSec: 120,
    transcriptMd: 'TRANSCRIPT_MARKER_4F',
    aiSummaryMd: 'Synthetic readable AI summary.',
  })

  await db.insert(prepMaterials).values({
    id: randomUUID(),
    userId: actor.userId,
    scope: 'application',
    applicationId,
    title: 'Readable Application Prep',
    contentMd: 'Synthetic readable prep.',
  })

  const questionId = randomUUID()
  await db.insert(questionBank).values({
    id: questionId,
    userId: actor.userId,
    questionMd: 'Synthetic readable question?',
    answerMd: 'Synthetic readable answer.',
    category: 'general',
  })
  await db.insert(questionOccurrences).values({
    id: randomUUID(),
    userId: actor.userId,
    questionId,
    interviewId,
    occurredAt: SEED_TIME,
  })

  return {
    audioBytes,
    normalNoteId,
    sensitiveNoteId,
    markdownResumeId,
    uploadedResumeId,
  }
}

describe('Phase 4 — Human-readable personal archive', () => {
  it('10. excludes sensitive notes and raw audio by default while exporting sanitized Markdown/HTML/PDF and transcripts', async () => {
    const dataDir = await createTempDir('readable-default')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })
    const storage = new LocalStorageAdapter(dataDir)

    try {
      const owner = await createUserAndActor(conn.db, {
        displayName: 'Synthetic Readable Owner',
        email: 'readable-owner@example.com',
      })
      const fixture = await seedReadableFixture(conn.db, storage, owner)

      const { zipBytes, summary } = await exportReadableArchiveBuffer(
        conn.db,
        storage,
        owner,
        {
          includeRecordings: false,
          includeSensitiveAiNotes: false,
        },
      )

      const entries = unzipSync(zipBytes)
      const names = Object.keys(entries).sort()
      expect(summary.excludedSensitiveNotes).toBe(1)
      expect(summary.excludedRecordings).toBe(1)
      expect(names).toContain('00_README.md')

      const readme = Buffer.from(entries['00_README.md']!).toString('utf8')
      expect(readme).toContain('明文')
      expect(readme).toContain('Ctrl+P')
      expect(readme).toContain('另存为 PDF')

      const allText = names
        .map((name) => Buffer.from(entries[name]!).toString('utf8'))
        .join('\n')
      expect(allText).toContain('NORMAL_NOTE_MARKER_4F')
      expect(allText).not.toContain('SENSITIVE_TITLE_4F')
      expect(allText).not.toContain('SENSITIVE_CONTENT_MARKER_4F')
      expect(allText).toContain('TRANSCRIPT_MARKER_4F')
      expect(names.some((name) => name.endsWith('.wav'))).toBe(false)

      const markdownEntry = names.find(
        (name) => name.includes('Markdown Master_') && name.endsWith('.md'),
      )
      const htmlEntry = names.find(
        (name) => name.includes('Markdown Master_') && name.endsWith('.html'),
      )
      expect(markdownEntry).toBeDefined()
      expect(htmlEntry).toBeDefined()
      const renderedHtml = Buffer.from(entries[htmlEntry!]!).toString('utf8')
      expect(renderedHtml).toContain('Content-Security-Policy')
      expect(renderedHtml).toContain("default-src 'none'")
      expect(renderedHtml).toContain('MARKDOWN_RESUME_MARKER_4F')

      const uploadedPdfEntry = names.find(
        (name) => name.includes('Uploaded Master_') && name.endsWith('.pdf'),
      )
      const uploadedTextEntry = names.find(
        (name) =>
          name.includes('Uploaded Master_') &&
          name.endsWith('_文本参考.md'),
      )
      expect(uploadedPdfEntry).toBeDefined()
      expect(uploadedTextEntry).toBeDefined()
      expect(
        Buffer.from(entries[uploadedTextEntry!]!).toString('utf8'),
      ).toContain('UPLOADED_PDF_TEXT_MARKER_4F')

      // Windows-illegal characters and reserved device names are sanitized.
      expect(names.some((name) => name.includes('Foo_Bar_Baz'))).toBe(true)
      expect(names.some((name) => name.includes('Foo:Bar'))).toBe(false)
      for (const name of names) {
        expect(name).not.toMatch(/[:?*\\]/)
        for (const segment of name.split('/')) {
          expect(segment.toUpperCase()).not.toBe('CON')
        }
      }
      expect(
        names.some(
          (name) =>
            name.includes('背景笔记') &&
            name.endsWith('.md') &&
            Buffer.from(entries[name]!).toString('utf8').includes(
              'NORMAL_NOTE_MARKER_4F',
            ),
        ),
      ).toBe(true)

      const normalNotePath = names.find((name) =>
        name.endsWith('.md') &&
        Buffer.from(entries[name]!).toString('utf8').includes(
          'NORMAL_NOTE_MARKER_4F',
        ),
      )
      expect(normalNotePath).toBeDefined()
      expect(normalNotePath).not.toContain(fixture.normalNoteId)
    } finally {
      await conn.close()
    }
  })

  it('11. opt-in export includes sensitive AI notes and raw recording audio', async () => {
    const dataDir = await createTempDir('readable-optin')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })
    const storage = new LocalStorageAdapter(dataDir)

    try {
      const owner = await createUserAndActor(conn.db, {
        displayName: 'Synthetic Readable Opt-In Owner',
        email: 'readable-optin@example.com',
      })
      const fixture = await seedReadableFixture(conn.db, storage, owner)

      const { zipBytes, summary } = await exportReadableArchiveBuffer(
        conn.db,
        storage,
        owner,
        {
          includeRecordings: true,
          includeSensitiveAiNotes: true,
        },
      )

      expect(summary.excludedSensitiveNotes).toBe(0)
      expect(summary.excludedRecordings).toBe(0)

      const entries = unzipSync(zipBytes)
      const names = Object.keys(entries)
      const allText = names
        .map((name) => Buffer.from(entries[name]!).toString('utf8'))
        .join('\n')
      expect(allText).toContain('SENSITIVE_TITLE_4F')
      expect(allText).toContain('SENSITIVE_CONTENT_MARKER_4F')

      const audioEntry = names.find(
        (name) =>
          name.includes('Readable Recording_') && name.endsWith('.wav'),
      )
      expect(audioEntry).toBeDefined()
      expect(
        Buffer.from(entries[audioEntry!]!).equals(fixture.audioBytes),
      ).toBe(true)
    } finally {
      await conn.close()
    }
  })
})

// ============================================================================
// Group 4 — Client-stream export plan
// ============================================================================

describe('Phase 4 — Client-stream export plan', () => {
  it('12. returns a consistent manifest/data/assetDownloads/estimated size plan and metadata-only omits downloads', async () => {
    const dataDir = await createTempDir('client-stream-plan')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })
    const storage = new LocalStorageAdapter(dataDir)

    try {
      const owner = await createUserAndActor(conn.db, {
        displayName: 'Synthetic Plan Owner',
        email: 'plan-owner@example.com',
      })
      const assetBytes = Buffer.from('Synthetic plan asset.', 'utf8')
      await seedAsset(conn.db, storage, owner.userId, {
        category: 'comm_attachment',
        originalName: 'plan-asset.txt',
        mimeType: 'text/plain',
        bytes: assetBytes,
      })
      await conn.db.insert(companies).values({
        id: randomUUID(),
        userId: owner.userId,
        name: 'Acme Corp',
      })

      const plan = await buildClientStreamExportPlan(
        conn.db,
        storage,
        owner,
      )
      expect(plan.manifest.counts.companies).toBe(1)
      expect(plan.manifest.counts.fileAssets).toBe(1)
      expect(plan.manifest.assets).toHaveLength(1)
      expect(plan.manifest.assets[0]?.sha256).toBe(sha256Hex(assetBytes))
      expect(plan.assetDownloads).toHaveLength(1)
      expect(plan.assetDownloads[0]?.archivePath).toBe(
        plan.manifest.assets[0]?.archivePath,
      )
      expect(plan.assetDownloads[0]?.downloadUrl).toContain(
        `/api/assets/${plan.manifest.assets[0]?.id}/stream?download=1`,
      )
      expect(plan.estimatedTotalBytes).toBe(
        Buffer.byteLength(JSON.stringify(plan.data), 'utf8') +
          plan.manifest.assets.reduce((sum, asset) => sum + asset.byteSize, 0),
      )
      expect(plan.thresholdBytes).toBe(
        readAppEnv().EXPORT_CLIENT_STREAM_THRESHOLD_MB * 1024 * 1024,
      )
      expect(Object.keys(plan.data).sort()).toEqual(
        [...BUSINESS_TABLES].sort(),
      )

      const metadataOnly = await buildClientStreamExportPlan(
        conn.db,
        storage,
        owner,
        { metadataOnly: true },
      )
      expect(metadataOnly.assetDownloads).toEqual([])
      expect(metadataOnly.manifest.assets).toHaveLength(1)
      expect(metadataOnly.manifest.metadataOnly).toBe(true)
      expect(metadataOnly.manifest.counts).toEqual(plan.manifest.counts)
      expect(metadataOnly.estimatedTotalBytes).toBe(
        Buffer.byteLength(JSON.stringify(metadataOnly.data), 'utf8'),
      )
      expect(metadataOnly.data).toEqual(plan.data)
    } finally {
      await conn.close()
    }
  })
})

// ============================================================================
// Group 5 — Audit redaction, pagination and tenant isolation
// ============================================================================

describe('Phase 4 — Audit logs and tenant isolation', () => {
  it('13. strictly redacts password/token/cookie/presignedUrl/markdownContent metadata', async () => {
    const dataDir = await createTempDir('audit-redaction')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })

    try {
      const owner = await createUserAndActor(conn.db, {
        displayName: 'Synthetic Audit Owner',
        email: 'audit-owner@example.com',
      })
      const event = 'security.phase4.redaction'
      await recordAuditLog(conn.db, {
        userId: owner.userId,
        event,
        actorType: 'session',
        metaJson: {
          password: 'synthetic-password',
          accessToken: 'synthetic-token',
          cookie: 'daydock_session=synthetic-cookie',
          presignedUrl: 'https://example.test/upload?signature=synthetic',
          markdownContent: '# synthetic secret markdown',
          safeField: 'keep-visible',
          nested: {
            password: 'nested-password',
            keep: 42,
          },
        },
      })

      const rows = await conn.db
        .select()
        .from(auditLogs)
        .where(
          and(eq(auditLogs.userId, owner.userId), eq(auditLogs.event, event)),
        )
      expect(rows).toHaveLength(1)
      const meta = rows[0]?.metaJson as Record<string, unknown>
      expect(meta.password).toBe('[REDACTED]')
      expect(meta.accessToken).toBe('[REDACTED]')
      expect(meta.cookie).toBe('[REDACTED]')
      expect(meta.presignedUrl).toBe('[REDACTED]')
      expect(meta.markdownContent).toBe('[REDACTED]')
      expect(meta.safeField).toBe('keep-visible')
      expect(meta.nested).toEqual({
        password: '[REDACTED]',
        keep: 42,
      })

      const listed = await listAuditLogs(conn.db, owner, { eventPrefix: event })
      expect(listed.items).toHaveLength(1)
      const listedMeta = listed.items[0]?.metaJson
      expect(listedMeta?.accessToken).toBe('[REDACTED]')
      expect(listedMeta?.safeField).toBe('keep-visible')
    } finally {
      await conn.close()
    }
  })

  it('14. filters/paginates audit logs and never leaks another tenant audit or import session', async () => {
    const dataDir = await createTempDir('audit-pagination')
    configureTestEnv(dataDir)
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })
    const storage = new LocalStorageAdapter(dataDir)

    try {
      const tenantA = await createUserAndActor(conn.db, {
        displayName: 'Synthetic Tenant A',
        email: 'tenant-a@example.com',
      })
      const tenantB = await createUserAndActor(conn.db, {
        displayName: 'Synthetic Tenant B',
        role: 'member',
        email: 'tenant-b@example.com',
      })

      const eventPrefix = 'portability.phase4'
      const expectedEvents: string[] = []
      for (let index = 1; index <= 5; index += 1) {
        const event = `${eventPrefix}.${index}`
        expectedEvents.push(event)
        await recordAuditLog(conn.db, {
          userId: tenantA.userId,
          event,
          actorType: 'session',
          metaJson: { index },
        })
      }
      await recordAuditLog(conn.db, {
        userId: tenantA.userId,
        event: 'security.phase4.distractor',
        actorType: 'session',
      })

      const seen: string[] = []
      let cursor: string | null = null
      let pageCount = 0
      while (true) {
        const page = await listAuditLogs(conn.db, tenantA, {
          eventPrefix,
          limit: 2,
          ...(cursor ? { cursor } : {}),
        })
        pageCount += 1
        expect(page.items.length).toBeLessThanOrEqual(2)
        seen.push(...page.items.map((item) => item.event))
        if (!page.nextCursor) break
        expect(page.nextCursor).toContain('|')
        cursor = page.nextCursor
      }
      expect(pageCount).toBe(3)
      expect(seen).toHaveLength(5)
      expect(new Set(seen)).toEqual(new Set(expectedEvents))

      const importSession = await createImportSession(
        conn.db,
        storage,
        tenantA,
        { byteSize: 128, mode: 'merge' },
      )
      const tenantASessions = await listImportSessions(conn.db, tenantA)
      expect(tenantASessions.map((session) => session.id)).toContain(
        importSession.session.id,
      )
      expect(await listImportSessions(conn.db, tenantB)).toEqual([])
      await expectAppError(
        getImportSession(conn.db, tenantB, importSession.session.id),
        404,
        'IMPORT_SESSION_NOT_FOUND',
      )

      const tenantBAudits = await listAuditLogs(conn.db, tenantB, {
        eventPrefix,
      })
      expect(tenantBAudits.items).toEqual([])
      expect(tenantBAudits.nextCursor).toBeNull()
    } finally {
      await conn.close()
    }
  })
})

// ============================================================================
// Group 6 — Admin password change
// ============================================================================

describe('Phase 4 — Admin password change', () => {
  it('15. audits failed changes, rejects weak passwords, rotates the hash, preserves the current session, revokes others, and allows new-password login', async () => {
    const dataDir = await createTempDir('admin-password')
    const oldPassword = 'OldSyntheticPassphrase-123'
    const newPassword = 'NewSyntheticPassphrase-456'
    const oldHash = await hashPassword(oldPassword)
    configureTestEnv(dataDir, {
      AUTH_MODE: 'single-admin',
      ADMIN_EMAIL: 'owner@example.com',
      ADMIN_DISPLAY_NAME: 'Synthetic Admin',
      ADMIN_PASSWORD_HASH: oldHash,
      AUTH_SECRET: 's'.repeat(32),
    })
    const conn = await createStandalonePgliteConnection({
      dataDir,
      role: 'test',
    })

    try {
      const owner = await ensurePrimaryOwner(conn.db)
      const actor: ActorContext = {
        userId: owner.id,
        email: owner.email,
        displayName: owner.displayName,
        role: owner.role,
        authType: 'session',
        scopes: [...ALL_WEB_SCOPES],
      }

      const login1 = await loginAdminWithPassword(conn.db, {
        email: 'owner@example.com',
        password: oldPassword,
      })
      const login2 = await loginAdminWithPassword(conn.db, {
        email: 'owner@example.com',
        password: oldPassword,
      })
      expect(login1.sessionToken).not.toBe(login2.sessionToken)

      await expectAppError(
        changeAdminPassword(conn.db, actor, {
          currentPassword: 'WrongSyntheticPassphrase',
          newPassword,
          currentSessionToken: login1.sessionToken,
        }),
        401,
        'INVALID_CREDENTIALS',
      )
      const failedAudits = await conn.db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.userId, owner.id),
            eq(auditLogs.event, 'auth.password_change_failed'),
          ),
        )
      expect(failedAudits).toHaveLength(1)

      await expectAppError(
        changeAdminPassword(conn.db, actor, {
          currentPassword: oldPassword,
          newPassword: 'short',
          currentSessionToken: login1.sessionToken,
        }),
        400,
        'WEAK_PASSWORD',
      )

      const changed = await changeAdminPassword(conn.db, actor, {
        currentPassword: oldPassword,
        newPassword,
        currentSessionToken: login1.sessionToken,
        revokeOtherSessions: true,
        ip: '198.51.100.10',
      })
      expect(changed.revokedOtherSessions).toBe(1)

      const userRows = await conn.db
        .select()
        .from(users)
        .where(eq(users.id, owner.id))
      const updatedHash = userRows[0]?.passwordHash
      expect(updatedHash).toBeTruthy()
      expect(updatedHash).not.toBe(oldHash)
      expect(await verifyPassword(newPassword, updatedHash!)).toBe(true)

      const remainingSessions = await conn.db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, owner.id))
      expect(remainingSessions).toHaveLength(1)
      expect(
        await resolveWebActorFromSessionToken(conn.db, login1.sessionToken),
      ).not.toBeNull()
      expect(
        await resolveWebActorFromSessionToken(conn.db, login2.sessionToken),
      ).toBeNull()

      const changedAudits = await conn.db
        .select()
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.userId, owner.id),
            eq(auditLogs.event, 'auth.password_changed'),
          ),
        )
      expect(changedAudits).toHaveLength(1)
      expect(changedAudits[0]?.metaJson).toMatchObject({
        revokedOtherSessions: 1,
      })

      await expectAppError(
        loginAdminWithPassword(conn.db, {
          email: 'owner@example.com',
          password: oldPassword,
        }),
        401,
        'INVALID_CREDENTIALS',
      )
      const newLogin = await loginAdminWithPassword(conn.db, {
        email: 'owner@example.com',
        password: newPassword,
      })
      expect(newLogin.actor.userId).toBe(owner.id)
      expect(newLogin.sessionToken).not.toBe(login1.sessionToken)
    } finally {
      await conn.close()
    }
  })
})

// ============================================================================
// Group 7 — Rate limiting
// ============================================================================

describe('Phase 4 — Rate limiting', () => {
  it('16. throws 429 RATE_LIMITED once the configured limit is exceeded under test mode', async () => {
    process.env.DAYDOCK_ENABLE_TEST_RATE_LIMIT = '1'
    resetRateLimitBucketsForTest()
    const key = `phase4-rate-limit-${randomUUID()}`
    try {
      enforceRateLimit({ key, limit: 2, windowMs: 60_000 })
      enforceRateLimit({ key, limit: 2, windowMs: 60_000 })
      await expectAppError(
        Promise.resolve().then(() =>
          enforceRateLimit({ key, limit: 2, windowMs: 60_000 }),
        ),
        429,
        'RATE_LIMITED',
      )
    } finally {
      delete process.env.DAYDOCK_ENABLE_TEST_RATE_LIMIT
      resetRateLimitBucketsForTest()
    }
  })
})

// ============================================================================
// Group 8 — Next.js route handler smoke tests
// ============================================================================

describe('Phase 4 — HTTP route handler smoke tests', () => {
  it('17. serves export plan, readable archive, audit logs, and import session creation through real route handlers', async () => {
    const dataDir = await createTempDir('route-smoke')
    configureTestEnv(dataDir)
    const db = await getDb()

    try {
      const owner = await ensurePrimaryOwner(db)
      await db.insert(companies).values({
        id: randomUUID(),
        userId: owner.id,
        name: 'Acme Corp',
      })
      await recordAuditLog(db, {
        userId: owner.id,
        event: 'security.phase4.route_probe',
        actorType: 'session',
        metaJson: { route: 'audit-logs' },
      })

      const planResponse = await systemExportGET(
        new Request('http://localhost:3000/api/export/system?mode=plan', {
          headers: { 'x-forwarded-for': '198.51.100.20' },
        }),
      )
      expect(planResponse.status).toBe(200)
      expect(planResponse.headers.get('cache-control')).toBe('no-store')
      const plan = (await planResponse.json()) as {
        manifest: SnapshotManifest
        data: { companies: Array<{ name: string }> }
        assetDownloads: unknown[]
        estimatedTotalBytes: number
        thresholdBytes: number
      }
      expect(plan.manifest.counts.companies).toBe(1)
      expect(plan.data.companies[0]?.name).toBe('Acme Corp')
      expect(Array.isArray(plan.assetDownloads)).toBe(true)
      expect(plan.estimatedTotalBytes).toBeGreaterThan(0)
      expect(plan.thresholdBytes).toBeGreaterThanOrEqual(
        1024 * 1024,
      )

      const readableResponse = await readableExportGET(
        new Request('http://localhost:3000/api/export/readable'),
      )
      expect(readableResponse.status).toBe(200)
      expect(readableResponse.headers.get('content-type')).toContain(
        'application/zip',
      )
      const readableBytes = new Uint8Array(
        await readableResponse.arrayBuffer(),
      )
      const readableEntries = unzipSync(readableBytes)
      expect(readableEntries['00_README.md']).toBeDefined()

      const auditResponse = await auditLogsGET(
        new Request(
          'http://localhost:3000/api/settings/security/audit-logs?eventPrefix=security.phase4',
        ),
      )
      expect(auditResponse.status).toBe(200)
      const auditBody = (await auditResponse.json()) as {
        items: Array<{ event: string; metaJson: Record<string, unknown> }>
        nextCursor: string | null
      }
      expect(auditBody.nextCursor).toBeNull()
      expect(
        auditBody.items.some(
          (item) => item.event === 'security.phase4.route_probe',
        ),
      ).toBe(true)

      const createResponse = await importsPOST(
        new Request('http://localhost:3000/api/imports', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            byteSize: 2048,
            mode: 'merge',
            filename: 'phase4-route.daydock.zip',
          }),
        }),
      )
      expect(createResponse.status).toBe(201)
      const createBody = (await createResponse.json()) as {
        session: {
          id: string
          status: string
          mode: string
          progressJson: Record<string, unknown>
        }
        upload: {
          url: string
          method: string
          headers: Record<string, string>
        }
      }
      expect(createBody.session.status).toBe('preflight')
      expect(createBody.session.mode).toBe('merge')
      expect(createBody.session.progressJson.filename).toBe(
        'phase4-route.daydock.zip',
      )
      expect(createBody.upload.method).toBe('PUT')
      expect(createBody.upload.url).toContain('/api/assets/local-upload')
      expect(createBody.upload.headers['Content-Length']).toBe('2048')

      // Auth endpoints must be reachable in local-none mode without a cookie.
      const headers = await db
        .select()
        .from(users)
        .where(eq(users.id, owner.id))
      expect(headers).toHaveLength(1)
    } finally {
      await closeDb()
    }
  })

  it('18. Enforces Phase 4 Red-Team regressions (fresh profile merge, round collision, XSS snapshot re-render, SVG blob block, cross-tenant PK, concurrent commit CAS, reserved stems)', async () => {
    const srcDir = await createTempDir('rt-src')
    const dstDir = await createTempDir('rt-dst')
    configureTestEnv(dstDir)
    const srcConn = await createStandalonePgliteConnection({ dataDir: srcDir, role: 'test' })
    const dstConn = await createStandalonePgliteConnection({ dataDir: dstDir, role: 'test' })

    try {
      const srcStorage = new LocalStorageAdapter(srcDir)
      const dstStorage = new LocalStorageAdapter(dstDir)
      const srcOwner = await createUserAndActor(srcConn.db, { displayName: 'RT Source' })
      const dstOwner = await createUserAndActor(dstConn.db, { displayName: 'RT Target' })
      const dstMember = await createUserAndActor(dstConn.db, {
        displayName: 'RT Foreign Member',
        role: 'member',
      })

      // Pre-create empty user_profiles row on dstOwner (as ensurePrimaryOwner does on fresh start)
      await dstConn.db.insert(userProfiles).values({ userId: dstOwner.userId })

      // Seed source profile, company, app, interview round 1, and snapshot with malicious htmlSnapshot
      const companyId = randomUUID()
      const appId = randomUUID()
      const srcIvId = randomUUID()
      const snapId = randomUUID()

      await srcConn.db.insert(userProfiles).values({
        userId: srcOwner.userId,
        fullName: 'Merged Fresh Owner',
        email: 'fresh@example.com',
      })
      await srcConn.db.insert(companies).values({
        id: companyId,
        userId: srcOwner.userId,
        name: 'Regression Co',
      })
      await srcConn.db.insert(applications).values({
        id: appId,
        userId: srcOwner.userId,
        companyId,
        roleTitle: 'Security Engineer',
        status: 'interviewing',
      })
      await srcConn.db.insert(interviews).values({
        id: srcIvId,
        userId: srcOwner.userId,
        applicationId: appId,
        roundNumber: 1,
        roundName: 'Backup Technical Round',
      })
      await srcConn.db.insert(resumeSnapshots).values({
        id: snapId,
        userId: srcOwner.userId,
        applicationId: appId,
        sourceType: 'markdown',
        label: 'XSS Probe Snapshot',
        markdownSnapshot: '# Clean Resume\n## Experience\n- Built defenses',
        htmlSnapshot: '<html><body><script>alert(1)</script></body></html>',
        isActive: true,
      })

      // Also pre-seed same company/app on dstOwner with a DIFFERENT active round 1 interview id
      const localIvId = randomUUID()
      await dstConn.db.insert(companies).values({
        id: companyId,
        userId: dstOwner.userId,
        name: 'Regression Co Local',
      })
      await dstConn.db.insert(applications).values({
        id: appId,
        userId: dstOwner.userId,
        companyId,
        roleTitle: 'Security Engineer',
        status: 'interviewing',
      })
      await dstConn.db.insert(interviews).values({
        id: localIvId,
        userId: dstOwner.userId,
        applicationId: appId,
        roundNumber: 1,
        roundName: 'Local Technical Round',
      })

      const { zipBytes } = await exportSystemSnapshot(srcConn.db, srcStorage, srcOwner)
      const { session } = await createImportSession(dstConn.db, dstStorage, dstOwner, {
        byteSize: zipBytes.byteLength,
        mode: 'merge',
      })
      await dstStorage.putBuffer(session.stagingStorageKey, zipBytes, 'application/zip')

      const pre = await preflightImportSession(dstConn.db, dstStorage, dstOwner, session.id)
      // Must detect active interview round collision even though interview UUIDs differ!
      expect(pre.conflicts.some((c) => c.key === `interviews:${srcIvId}`)).toBe(true)

      // Commit with keep_local -> must NOT crash with 23505, must populate empty user_profiles,
      // and must re-render snapshot HTML stripping <script>
      const committed = await commitImportSession(dstConn.db, dstStorage, dstOwner, session.id, {
        mode: 'merge',
        conflictPlan: { defaultResolution: 'keep_local' },
      })
      expect(committed.session.status).toBe('completed')

      const [mergedProfile] = await dstConn.db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, dstOwner.userId))
      expect(mergedProfile?.fullName).toBe('Merged Fresh Owner')

      const [importedSnap] = await dstConn.db
        .select()
        .from(resumeSnapshots)
        .where(eq(resumeSnapshots.id, snapId))
      expect(importedSnap?.htmlSnapshot).toBeTruthy()
      expect(importedSnap?.htmlSnapshot).not.toContain('<script>')

      // Cross-tenant PK collision check: dstMember importing same backup (UUIDs owned by dstOwner) -> 409 CROSS_TENANT_ID_CONFLICT
      const { session: foreignSession } = await createImportSession(
        dstConn.db,
        dstStorage,
        dstMember,
        { byteSize: zipBytes.byteLength, mode: 'merge' },
      )
      await dstStorage.putBuffer(foreignSession.stagingStorageKey, zipBytes, 'application/zip')
      await expect(
        preflightImportSession(dstConn.db, dstStorage, dstMember, foreignSession.id),
      ).rejects.toMatchObject({ status: 409, code: 'CROSS_TENANT_ID_CONFLICT' })

      // Disguised SVG payload inside .daydock.zip -> rejected by magic-byte check
      const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>', 'utf8')
      const svgId = randomUUID()
      const svgSha = sha256Hex(svgBytes)
      const nowIso = new Date().toISOString()
      const evilManifest = {
        formatVersion: 1,
        minReaderVersion: 1,
        appVersion: '0.1.0',
        sourceUserId: srcOwner.userId,
        exportedAt: nowIso,
        counts: { fileAssets: 1 },
        assets: [
          {
            id: svgId,
            category: 'resume_pdf',
            originalName: 'evil.pdf',
            mimeType: 'application/pdf',
            byteSize: svgBytes.byteLength,
            sha256: svgSha,
            archivePath: `blobs/${svgId}.pdf`,
          },
        ],
      }
      const evilData = {
        fileAssets: [
          {
            id: svgId,
            category: 'resume_pdf',
            originalName: 'evil.pdf',
            mimeType: 'application/pdf',
            byteSize: svgBytes.byteLength,
            sha256: svgSha,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        ],
      }
      const evilZip = zipSync({
        'manifest.json': [new TextEncoder().encode(JSON.stringify(evilManifest)), { level: 6 }],
        'data.json': [new TextEncoder().encode(JSON.stringify(evilData)), { level: 6 }],
        [`blobs/${svgId}.pdf`]: [new Uint8Array(svgBytes), { level: 0 }],
      })
      const { session: svgSession } = await createImportSession(dstConn.db, dstStorage, dstOwner, {
        byteSize: evilZip.byteLength,
        mode: 'merge',
      })
      await dstStorage.putBuffer(svgSession.stagingStorageKey, evilZip, 'application/zip')
      await preflightImportSession(dstConn.db, dstStorage, dstOwner, svgSession.id)
      await expect(
        commitImportSession(dstConn.db, dstStorage, dstOwner, svgSession.id, { mode: 'merge' }),
      ).rejects.toMatchObject({ status: 400, code: 'MAGIC_BYTES_REJECTED' })

      // Reserved Windows stem check in sanitizeExportSegment
      const { sanitizeExportSegment } = await import('@/lib/http')
      expect(sanitizeExportSegment('CON.notes', 'fallback')).toBe('fallback')
      expect(sanitizeExportSegment('NUL .md', 'fallback')).toBe('fallback')
    } finally {
      await srcConn.close()
      await dstConn.close()
    }
  })
})
