import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { and, asc, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { GET as streamAssetGet } from '@/app/api/assets/[id]/stream/route'
import { resetAppEnvCacheForTest } from '@/config/env'
import { closeDb, getDb, type AppDb } from '@/db/client'
import {
  applications,
  applicationStatusEvents,
  assessmentAssets,
  communicationAssets,
  companies,
  fileAssets,
  users,
} from '@/db/schema'
import { sha256Hex } from '@/lib/crypto'
import { AppError } from '@/lib/errors'
import {
  archiveApplication,
  archiveAssessment,
  archiveCommunication,
  archiveCompany,
  archiveInterview,
  createApplication,
  createAssessment,
  createCommunication,
  createCompany,
  createInterview,
  getApplicationBundle,
  getCompanyDetail,
  getInterviewDetail,
  listApplications,
  listAssessments,
  listCommunications,
  listCompanies,
  updateApplication,
  updateAssessment,
  updateCommunication,
  updateCompany,
  updateInterview,
} from '@/modules/applications/service'
import { ensurePrimaryOwner } from '@/modules/auth/service'
import { ALL_WEB_SCOPES, type ActorContext } from '@/modules/auth/types'
import { invokeRegisteredMcpTool } from '@/modules/mcp/registry'
import {
  archiveAiContextNote,
  createAiContextNote,
  getAiContextNote,
  getCandidateContextBundle,
  getOrInitProfile,
  listAiContextNotes,
  updateAiContextNote,
  updateProfile,
} from '@/modules/profile/service'
import {
  createRecording,
  deriveTranscriptMarkdownFromSegments,
  getRecording,
  listRecordings,
  updateRecording,
} from '@/modules/recordings/service'
import { LocalStorageAdapter } from '@/modules/storage'
import { completeAssetUpload, presignAssetUpload } from '@/modules/storage/assets'
import { buildPermanentAssetKey, buildStagingAssetKey } from '@/modules/storage/keys'

// ============================================================================
// Ephemeral environment lifecycle
// ============================================================================

const tempDirs: string[] = []
const TEST_ENV_KEYS = [
  'DAYDOCK_DATA_DIR',
  'DB_DRIVER',
  'STORAGE_DRIVER',
  'RUNTIME_MODE',
  'AUTH_MODE',
] as const

interface TestContext {
  dataDir: string
  db: AppDb
  storage: LocalStorageAdapter
}

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `daydock-phase1-${prefix}-`))
  tempDirs.push(dir)
  return dir
}

async function setupTestContext(prefix: string): Promise<TestContext> {
  const dataDir = await createTempDir(prefix)
  process.env.DAYDOCK_DATA_DIR = dataDir
  process.env.DB_DRIVER = 'pglite'
  process.env.STORAGE_DRIVER = 'local'
  process.env.RUNTIME_MODE = 'local'
  process.env.AUTH_MODE = 'local-none'
  resetAppEnvCacheForTest()

  const db = await getDb()
  const storage = new LocalStorageAdapter(dataDir)
  return { dataDir, db, storage }
}

afterEach(async () => {
  await closeDb()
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
// Synthetic fixtures & helpers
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
    options.email === undefined ? `${role}@example.com` : options.email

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

interface SeedAssetOptions {
  userId: string
  category:
    | 'recording'
    | 'resume_pdf'
    | 'snapshot_pdf'
    | 'profile_photo'
    | 'comm_attachment'
    | 'assessment_attachment'
  uploadStatus?: 'pending' | 'ready' | 'rejected'
  originalName?: string
  mimeType?: string
  byteSize?: number
  extension?: string
}

async function seedFileAsset(
  db: AppDb,
  options: SeedAssetOptions,
): Promise<{ id: string; storageKey: string }> {
  const id = randomUUID()
  const uploadStatus = options.uploadStatus ?? 'ready'
  const extension = options.extension ?? 'bin'
  const storageKey =
    uploadStatus === 'ready'
      ? buildPermanentAssetKey(options.userId, options.category, id, extension)
      : buildStagingAssetKey(options.userId, id)

  await db.insert(fileAssets).values({
    id,
    userId: options.userId,
    category: options.category,
    storageKey,
    originalName: options.originalName ?? `${options.category}.${extension}`,
    mimeType: options.mimeType ?? 'application/octet-stream',
    byteSize: options.byteSize ?? 128,
    sha256: uploadStatus === 'ready' ? 'a'.repeat(64) : null,
    uploadStatus,
  })

  return { id, storageKey }
}

async function readStatusEvents(
  db: AppDb,
  userId: string,
  applicationId: string,
) {
  return db
    .select()
    .from(applicationStatusEvents)
    .where(
      and(
        eq(applicationStatusEvents.userId, userId),
        eq(applicationStatusEvents.applicationId, applicationId),
      ),
    )
    .orderBy(
      asc(applicationStatusEvents.occurredAt),
      asc(applicationStatusEvents.createdAt),
    )
}

async function expectAppError(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(AppError)
  expect(error).toMatchObject({ status, code })
}

function buildWavBuffer(payloadLength = 200): Buffer {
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

function buildId3Mp3Buffer(): Buffer {
  const header = Buffer.concat([
    Buffer.from('ID3', 'ascii'),
    Buffer.from([0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
  ])
  const frame = Buffer.from([0xff, 0xfb, 0x90, 0x64])
  return Buffer.concat([header, frame, Buffer.alloc(256, 0x11)])
}

function buildLongText(label: string, word: string, repeat: number): string {
  return `${label} ${`${word} `.repeat(repeat).trim()}`
}

// ============================================================================
// Group 1 — Profile & AI Private Context Library
// ============================================================================

describe('Phase 1 — Profile & AI Private Context Library', () => {
  it('1a. keeps profile fields optional, enforces expectedVersion, and validates photo assets', async () => {
    const { db } = await setupTestContext('profile')
    const owner = await createUserAndActor(db, {
      displayName: 'Acme Owner',
      email: 'owner@example.com',
    })
    const member = await createUserAndActor(db, {
      displayName: 'Acme Member',
      role: 'member',
      email: 'member@example.com',
    })

    const initial = await getOrInitProfile(db, owner)
    expect(initial).toMatchObject({
      userId: owner.userId,
      fullName: null,
      phone: null,
      email: null,
      githubUrl: null,
      websiteUrl: null,
      educationSummary: null,
      honorsSummary: null,
      photoAssetId: null,
      timezone: 'Asia/Shanghai',
      version: 1,
    })
    expect(initial.extraJson).toEqual({})

    // Every optional field may be omitted: only expectedVersion is required.
    const minimal = await updateProfile(db, owner, { expectedVersion: 1 })
    expect(minimal.version).toBe(2)
    expect(minimal.fullName).toBeNull()
    expect(minimal.email).toBeNull()

    const details = {
      fullName: 'Acme Candidate',
      phone: '+10000000000',
      email: 'candidate@example.com',
      githubUrl: 'https://github.example.test/acme',
      websiteUrl: 'https://acme.example.test/profile',
      educationSummary: 'BSc in Computer Science (synthetic)',
      honorsSummary: 'Synthetic honors list',
      timezone: 'Europe/London',
      extraJson: { synthetic: true, cohort: 'phase1' },
    }
    const updated = await updateProfile(db, owner, {
      expectedVersion: 2,
      ...details,
    })
    expect(updated).toMatchObject({ ...details, version: 3 })
    expect(updated.extraJson).toEqual(details.extraJson)

    await expectAppError(
      updateProfile(db, owner, { fullName: 'Stale Writer', expectedVersion: 2 }),
      409,
      'VERSION_CONFLICT',
    )
    expect((await getOrInitProfile(db, owner)).version).toBe(3)

    // Strict schema: expectedVersion is mandatory and unknown fields are rejected.
    await expectAppError(
      updateProfile(db, owner, { fullName: 'No Version' }),
      400,
      'VALIDATION_ERROR',
    )
    await expectAppError(
      updateProfile(db, owner, { expectedVersion: 3, isAdmin: true }),
      400,
      'VALIDATION_ERROR',
    )

    const pendingPhoto = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'profile_photo',
      uploadStatus: 'pending',
      originalName: 'avatar.png',
      mimeType: 'image/png',
    })
    await expectAppError(
      updateProfile(db, owner, {
        photoAssetId: pendingPhoto.id,
        expectedVersion: 3,
      }),
      400,
      'INVALID_PHOTO_ASSET',
    )

    const foreignPhoto = await seedFileAsset(db, {
      userId: member.userId,
      category: 'profile_photo',
      uploadStatus: 'ready',
      originalName: 'avatar.png',
      mimeType: 'image/png',
    })
    await expectAppError(
      updateProfile(db, owner, {
        photoAssetId: foreignPhoto.id,
        expectedVersion: 3,
      }),
      400,
      'INVALID_PHOTO_ASSET',
    )

    const readyPhoto = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'profile_photo',
      uploadStatus: 'ready',
      originalName: 'avatar.png',
      mimeType: 'image/png',
    })
    const withPhoto = await updateProfile(db, owner, {
      photoAssetId: readyPhoto.id,
      expectedVersion: 3,
    })
    expect(withPhoto.photoAssetId).toBe(readyPhoto.id)
    expect(withPhoto.version).toBe(4)

    const cleared = await updateProfile(db, owner, {
      photoAssetId: null,
      expectedVersion: 4,
    })
    expect(cleared.photoAssetId).toBeNull()
    expect(cleared.version).toBe(5)

    // Cross-tenant profile isolation: member has an independent versioned profile.
    const memberProfile = await getOrInitProfile(db, member)
    expect(memberProfile).toMatchObject({
      userId: member.userId,
      fullName: null,
      version: 1,
    })
    const memberUpdated = await updateProfile(db, member, {
      fullName: 'Member Candidate',
      expectedVersion: 1,
    })
    expect(memberUpdated.userId).toBe(member.userId)
    expect(memberUpdated.fullName).toBe('Member Candidate')
    expect((await getOrInitProfile(db, owner)).fullName).toBe('Acme Candidate')
  })

  it('1b. defaults sensitive AI context notes to hidden and filters agent bundles', async () => {
    const { db } = await setupTestContext('context')
    const owner = await createUserAndActor(db, {
      displayName: 'Context Owner',
      email: 'owner@example.com',
    })

    const confidentiality = await createAiContextNote(db, owner, {
      title: 'Compensation Confidentiality Floor',
      category: 'confidentiality',
      contentMd: 'Synthetic confidential floor: 123456.',
    })
    expect(confidentiality.visibleToAgent).toBe(false)

    const preference = await createAiContextNote(db, owner, {
      title: 'Preference For Remote Roles',
      category: 'preference',
      contentMd: 'Synthetic preference: remote only.',
    })
    expect(preference.visibleToAgent).toBe(false)

    const projectDetail = await createAiContextNote(db, owner, {
      title: 'Project Detail Acme Platform',
      category: 'project_detail',
      contentMd: 'Synthetic project detail about the Acme platform.',
    })
    expect(projectDetail.visibleToAgent).toBe(true)

    const metrics = await createAiContextNote(db, owner, {
      title: 'Metrics Impact Summary',
      category: 'metrics',
      contentMd: 'Synthetic metrics: latency reduced by 40%.',
    })
    expect(metrics.visibleToAgent).toBe(true)

    const other = await createAiContextNote(db, owner, {
      title: 'Other General Context',
      category: 'other',
      contentMd: 'Synthetic general context.',
    })
    expect(other.visibleToAgent).toBe(true)

    const explicitSensitive = await createAiContextNote(db, owner, {
      title: 'Explicitly Shared Confidentiality',
      category: 'confidentiality',
      contentMd: 'Synthetic explicitly shared confidentiality note.',
      visibleToAgent: true,
    })
    expect(explicitSensitive.visibleToAgent).toBe(true)

    const archivedVisible = await createAiContextNote(db, owner, {
      title: 'Archived Visible Project',
      category: 'project_detail',
      contentMd: 'Synthetic archived project detail.',
    })
    await archiveAiContextNote(db, owner, archivedVisible.id)

    const archivedExplicit = await createAiContextNote(db, owner, {
      title: 'Archived Explicit Preference',
      category: 'preference',
      contentMd: 'Synthetic archived preference.',
      visibleToAgent: true,
    })
    await archiveAiContextNote(db, owner, archivedExplicit.id)

    const listed = await listAiContextNotes(db, owner)
    expect(listed).toHaveLength(6)
    expect(listed.some((note) => note.isArchived)).toBe(false)

    const visibleOnly = await listAiContextNotes(db, owner, {
      visibleToAgentOnly: true,
    })
    expect(visibleOnly).toHaveLength(4)
    expect(visibleOnly.every((note) => note.visibleToAgent)).toBe(true)

    const bundle = await getCandidateContextBundle(db, owner, { forAgent: true })
    expect(bundle.profile.userId).toBe(owner.userId)
    const agentTitles = bundle.contextNotes.map((note) => note.title).sort()
    expect(agentTitles).toEqual(
      [
        explicitSensitive.title,
        metrics.title,
        other.title,
        projectDetail.title,
      ].sort(),
    )
    expect(bundle.contextNotes.every((note) => note.visibleToAgent)).toBe(true)
    expect(bundle.contextNotes.some((note) => note.isArchived)).toBe(false)

    const agentJson = JSON.stringify(bundle)
    const hiddenTitles = [
      confidentiality.title,
      preference.title,
      archivedVisible.title,
      archivedExplicit.title,
    ]
    for (const title of hiddenTitles) {
      expect(agentJson).not.toContain(title)
    }
    expect(agentJson).not.toContain('123456')

    // Non-agent consumers still see every note, including archived ones.
    const fullBundle = await getCandidateContextBundle(db, owner)
    expect(fullBundle.contextNotes).toHaveLength(8)
    expect(fullBundle.contextNotes.some((note) => note.isArchived)).toBe(true)
    expect(fullBundle.contextNotes.some((note) => !note.visibleToAgent)).toBe(true)
  })

  it('1c. isolates profiles and AI context notes between owner and member tenants', async () => {
    const { db } = await setupTestContext('tenant')
    const owner = await createUserAndActor(db, {
      displayName: 'Owner Tenant',
      email: 'owner@example.com',
    })
    const member = await createUserAndActor(db, {
      displayName: 'Member Tenant',
      role: 'member',
      email: 'member@example.com',
    })

    await getOrInitProfile(db, owner)
    await getOrInitProfile(db, member)
    await updateProfile(db, owner, {
      fullName: 'Owner Candidate',
      expectedVersion: 1,
    })
    await updateProfile(db, member, {
      fullName: 'Member Candidate',
      expectedVersion: 1,
    })

    const ownerNote = await createAiContextNote(db, owner, {
      title: 'Owner-Only Project Detail',
      category: 'project_detail',
      contentMd: 'Owner-only synthetic content.',
    })
    const memberNote = await createAiContextNote(db, member, {
      title: 'Member-Only Preference',
      category: 'preference',
      contentMd: 'Member-only synthetic content.',
    })

    const ownerNotes = await listAiContextNotes(db, owner)
    expect(ownerNotes.map((note) => note.id)).toEqual([ownerNote.id])

    const memberBundle = await getCandidateContextBundle(db, member, {
      forAgent: true,
    })
    expect(memberBundle.profile.userId).toBe(member.userId)
    expect(memberBundle.profile.fullName).toBe('Member Candidate')
    expect(memberBundle.contextNotes).toHaveLength(0)

    const memberFullBundle = await getCandidateContextBundle(db, member)
    expect(memberFullBundle.contextNotes.map((note) => note.id)).toEqual([
      memberNote.id,
    ])
    const serialized = JSON.stringify(memberFullBundle)
    expect(serialized).not.toContain('Owner-Only Project Detail')
    expect(serialized).not.toContain('Owner-only synthetic content')

    await expectAppError(
      getAiContextNote(db, owner, memberNote.id),
      404,
      'NOTE_NOT_FOUND',
    )
    await expectAppError(
      updateAiContextNote(db, owner, memberNote.id, {
        title: 'Cross-tenant hijack',
        expectedVersion: 1,
      }),
      409,
      'VERSION_CONFLICT',
    )
    await expectAppError(
      archiveAiContextNote(db, owner, memberNote.id),
      404,
      'NOTE_NOT_FOUND',
    )

    const memberNoteAfter = await getAiContextNote(db, member, memberNote.id)
    expect(memberNoteAfter.title).toBe('Member-Only Preference')
    expect(memberNoteAfter.isArchived).toBe(false)
    expect((await getOrInitProfile(db, owner)).fullName).toBe('Owner Candidate')
  })
})

// ============================================================================
// Group 2 — Companies, Applications, Status Events, Comms, Assessments, Interviews
// ============================================================================

describe('Phase 1 — Companies, Applications, Comms, Assessments & Interviews', () => {
  it('2a. runs company/application lifecycle with optimistic locking and status events', async () => {
    const { db } = await setupTestContext('applications')
    const owner = await createUserAndActor(db, {
      displayName: 'App Owner',
      email: 'owner@example.com',
    })
    const member = await createUserAndActor(db, {
      displayName: 'App Member',
      role: 'member',
      email: 'member@example.com',
    })

    const company = await createCompany(db, owner, {
      name: 'Acme Corp',
      industry: 'Software',
      size: '201-500',
      city: 'Shanghai',
      website: 'https://acme.example.test',
      tags: ['ai', 'backend', 'ai'],
      notesMd: 'Synthetic company context.',
    })
    expect(company).toMatchObject({
      userId: owner.userId,
      name: 'Acme Corp',
      industry: 'Software',
      tags: ['ai', 'backend'],
      version: 1,
      isArchived: false,
    })

    const companySearch = await listCompanies(db, owner, { q: 'acme' })
    expect(companySearch.items.map((item) => item.id)).toEqual([company.id])
    expect((await listCompanies(db, member)).items).toHaveLength(0)
    await expectAppError(
      getCompanyDetail(db, member, company.id),
      404,
      'COMPANY_NOT_FOUND',
    )

    const updatedCompany = await updateCompany(db, owner, company.id, {
      expectedVersion: 1,
      name: 'Acme Corp Labs',
      city: 'Beijing',
      tags: ['ai'],
    })
    expect(updatedCompany).toMatchObject({
      name: 'Acme Corp Labs',
      city: 'Beijing',
      tags: ['ai'],
      version: 2,
    })
    await expectAppError(
      updateCompany(db, owner, company.id, {
        expectedVersion: 1,
        name: 'Stale Company Name',
      }),
      409,
      'VERSION_CONFLICT',
    )

    const application = await createApplication(db, owner, {
      companyId: company.id,
      roleTitle: 'Staff Platform Engineer',
      status: 'applied',
      channel: 'referral',
      salaryRange: 'Synthetic range',
      appliedAt: '2026-01-05T09:00:00.000Z',
      jdRawMd: 'Synthetic job description for Acme Corp.',
      jdStructuredJson: { synthetic: true },
      notesMd: 'Initial synthetic application notes.',
    })
    expect(application).toMatchObject({
      userId: owner.userId,
      companyId: company.id,
      roleTitle: 'Staff Platform Engineer',
      status: 'applied',
      version: 1,
      isArchived: false,
    })

    const initialEvents = await readStatusEvents(db, owner.userId, application.id)
    expect(initialEvents).toHaveLength(1)
    expect(initialEvents[0]).toMatchObject({
      fromStatus: null,
      toStatus: 'applied',
      note: null,
    })

    const applicationList = await listApplications(db, owner, {
      companyId: company.id,
      status: 'applied',
    })
    expect(applicationList.items).toHaveLength(1)
    expect(applicationList.items[0]).toMatchObject({
      id: application.id,
      companyName: 'Acme Corp Labs',
      roleTitle: 'Staff Platform Engineer',
    })

    await expectAppError(
      getApplicationBundle(db, member, application.id),
      404,
      'APPLICATION_NOT_FOUND',
    )

    const longNotes = buildLongText(
      'Synthetic application notes.',
      'Detail',
      80,
    )
    const updatedApplication = await updateApplication(
      db,
      owner,
      application.id,
      {
        expectedVersion: 1,
        status: 'screening',
        statusNote: 'Recruiter screen scheduled',
        notesMd: longNotes,
        jdRawMd: 'Updated synthetic job description.',
      },
    )
    expect(updatedApplication).toMatchObject({
      status: 'screening',
      version: 2,
    })
    expect(updatedApplication.notesMd).toBe(longNotes)

    const screeningEvents = await readStatusEvents(
      db,
      owner.userId,
      application.id,
    )
    expect(screeningEvents).toHaveLength(2)
    expect(screeningEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fromStatus: null, toStatus: 'applied' }),
        expect.objectContaining({
          fromStatus: 'applied',
          toStatus: 'screening',
          note: 'Recruiter screen scheduled',
        }),
      ]),
    )

    // Re-applying the same status must not append a redundant event.
    const unchangedStatus = await updateApplication(db, owner, application.id, {
      expectedVersion: 2,
      status: 'screening',
      roleTitle: 'Senior Staff Platform Engineer',
    })
    expect(unchangedStatus.version).toBe(3)
    expect(await readStatusEvents(db, owner.userId, application.id)).toHaveLength(
      2,
    )

    await expectAppError(
      updateApplication(db, owner, application.id, {
        expectedVersion: 2,
        roleTitle: 'Stale Application Writer',
      }),
      409,
      'VERSION_CONFLICT',
    )

    const fullBundle = (await getApplicationBundle(db, owner, application.id)) as {
      application: Record<string, unknown>
      company: Record<string, unknown>
      statusEvents: unknown[]
    }
    expect(fullBundle.application.notesMd).toBe(longNotes)
    expect(fullBundle.company.name).toBe('Acme Corp Labs')
    expect(fullBundle.statusEvents).toHaveLength(2)

    const compactBundle = (await getApplicationBundle(
      db,
      owner,
      application.id,
      { compactForMcp: true },
    )) as unknown as {
      application: Record<string, unknown> & {
        roleTitle: string
        notesMdCharCount: number
      }
      company: Record<string, unknown> & { name: string; notesMdCharCount: number }
      statusEvents: unknown[]
    }
    expect('notesMd' in compactBundle.application).toBe(false)
    expect(compactBundle.application.notesMdCharCount).toBe(longNotes.length)
    expect('notesMd' in compactBundle.company).toBe(false)
    expect(compactBundle.company.notesMdCharCount).toBe(
      updatedCompany.notesMd.length,
    )
    expect(compactBundle.application.roleTitle).toBe(
      'Senior Staff Platform Engineer',
    )
    expect(compactBundle.statusEvents).toHaveLength(2)

    // Archive lifecycle: default list endpoints exclude archived rows.
    const archivedApplication = await archiveApplication(
      db,
      owner,
      application.id,
    )
    expect(archivedApplication.isArchived).toBe(true)
    expect(
      (await listApplications(db, owner, { companyId: company.id })).items,
    ).toHaveLength(0)

    const archivedCompany = await archiveCompany(db, owner, company.id)
    expect(archivedCompany.isArchived).toBe(true)
    expect((await listCompanies(db, owner)).items).toHaveLength(0)
    const companyDetail = await getCompanyDetail(db, owner, company.id)
    expect(companyDetail.company.isArchived).toBe(true)
  })

  it('2b. links ready assets to communications and assessments and rejects invalid assets', async () => {
    const { db } = await setupTestContext('comms')
    const owner = await createUserAndActor(db, {
      displayName: 'Comms Owner',
      email: 'owner@example.com',
    })
    const member = await createUserAndActor(db, {
      displayName: 'Comms Member',
      role: 'member',
      email: 'member@example.com',
    })

    const company = await createCompany(db, owner, { name: 'Acme Corp' })
    const application = await createApplication(db, owner, {
      companyId: company.id,
      roleTitle: 'Backend Engineer',
    })

    const readyCommAsset = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'comm_attachment',
      uploadStatus: 'ready',
      originalName: 'thread.txt',
      mimeType: 'text/plain',
      extension: 'txt',
    })
    const pendingCommAsset = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'comm_attachment',
      uploadStatus: 'pending',
      originalName: 'pending.txt',
      mimeType: 'text/plain',
    })
    const foreignCommAsset = await seedFileAsset(db, {
      userId: member.userId,
      category: 'comm_attachment',
      uploadStatus: 'ready',
      originalName: 'foreign.txt',
      mimeType: 'text/plain',
      extension: 'txt',
    })
    const readyAssessmentAsset = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'assessment_attachment',
      uploadStatus: 'ready',
      originalName: 'submission.pdf',
      mimeType: 'application/pdf',
      extension: 'pdf',
    })
    const pendingAssessmentAsset = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'assessment_attachment',
      uploadStatus: 'pending',
      originalName: 'pending.pdf',
      mimeType: 'application/pdf',
    })
    const foreignAssessmentAsset = await seedFileAsset(db, {
      userId: member.userId,
      category: 'assessment_attachment',
      uploadStatus: 'ready',
      originalName: 'foreign.pdf',
      mimeType: 'application/pdf',
      extension: 'pdf',
    })

    const communication = await createCommunication(
      db,
      owner,
      application.id,
      {
        occurredAt: '2026-02-01T10:00:00.000Z',
        channel: 'email',
        contactRole: 'Recruiter',
        contactName: 'Acme Recruiter',
        summaryMd: 'Synthetic screening logistics email.',
        assetIds: [readyCommAsset.id],
      },
    )
    expect(communication).toMatchObject({
      userId: owner.userId,
      applicationId: application.id,
      channel: 'email',
      assetIds: [readyCommAsset.id],
      version: 1,
    })

    const commJoins = await db
      .select()
      .from(communicationAssets)
      .where(
        and(
          eq(communicationAssets.userId, owner.userId),
          eq(communicationAssets.communicationId, communication.id),
        ),
      )
    expect(commJoins.map((row) => row.assetId)).toEqual([readyCommAsset.id])

    await expectAppError(
      createCommunication(db, owner, application.id, {
        summaryMd: 'Pending asset rejection.',
        assetIds: [pendingCommAsset.id],
      }),
      404,
      'ASSET_NOT_FOUND',
    )
    await expectAppError(
      createCommunication(db, owner, application.id, {
        summaryMd: 'Foreign asset rejection.',
        assetIds: [foreignCommAsset.id],
      }),
      404,
      'ASSET_NOT_FOUND',
    )

    const assessment = await createAssessment(db, owner, application.id, {
      kind: 'take_home',
      platform: 'Synthetic Code Platform',
      takenAt: '2026-02-02T10:00:00.000Z',
      promptMd: 'Implement a synthetic rate limiter.',
      submissionMd: 'Implemented a token bucket with bounded retries.',
      repoUrl: 'https://repo.example.test/acme/take-home',
      reviewMd: 'Synthetic initial review.',
      outcome: 'pending',
      assetIds: [readyAssessmentAsset.id],
    })
    expect(assessment).toMatchObject({
      userId: owner.userId,
      applicationId: application.id,
      kind: 'take_home',
      assetIds: [readyAssessmentAsset.id],
      version: 1,
    })

    const assessmentJoins = await db
      .select()
      .from(assessmentAssets)
      .where(
        and(
          eq(assessmentAssets.userId, owner.userId),
          eq(assessmentAssets.assessmentId, assessment.id),
        ),
      )
    expect(assessmentJoins.map((row) => row.assetId)).toEqual([
      readyAssessmentAsset.id,
    ])

    await expectAppError(
      createAssessment(db, owner, application.id, {
        promptMd: 'Pending assessment asset rejection.',
        assetIds: [pendingAssessmentAsset.id],
      }),
      404,
      'ASSET_NOT_FOUND',
    )
    await expectAppError(
      createAssessment(db, owner, application.id, {
        promptMd: 'Foreign assessment asset rejection.',
        assetIds: [foreignAssessmentAsset.id],
      }),
      404,
      'ASSET_NOT_FOUND',
    )

    const clearedCommunication = await updateCommunication(
      db,
      owner,
      application.id,
      communication.id,
      { expectedVersion: 1, assetIds: [] },
    )
    expect(clearedCommunication.assetIds).toEqual([])
    expect(clearedCommunication.version).toBe(2)
    expect(
      await db
        .select()
        .from(communicationAssets)
        .where(
          and(
            eq(communicationAssets.userId, owner.userId),
            eq(communicationAssets.communicationId, communication.id),
          ),
        ),
    ).toHaveLength(0)

    const updatedAssessment = await updateAssessment(
      db,
      owner,
      application.id,
      assessment.id,
      {
        expectedVersion: 1,
        reviewMd: 'Synthetic completed review.',
        outcome: 'passed',
        assetIds: [readyCommAsset.id],
      },
    )
    expect(updatedAssessment.assetIds).toEqual([readyCommAsset.id])
    expect(updatedAssessment.version).toBe(2)
    const replacedAssessmentJoins = await db
      .select()
      .from(assessmentAssets)
      .where(
        and(
          eq(assessmentAssets.userId, owner.userId),
          eq(assessmentAssets.assessmentId, assessment.id),
        ),
      )
    expect(replacedAssessmentJoins.map((row) => row.assetId)).toEqual([
      readyCommAsset.id,
    ])

    await expectAppError(
      listCommunications(db, member, application.id),
      404,
      'APPLICATION_NOT_FOUND',
    )
    await expectAppError(
      listAssessments(db, member, application.id),
      404,
      'APPLICATION_NOT_FOUND',
    )

    await archiveCommunication(db, owner, application.id, communication.id)
    expect(await listCommunications(db, owner, application.id)).toHaveLength(0)

    await archiveAssessment(db, owner, application.id, assessment.id)
    expect(await listAssessments(db, owner, application.id)).toHaveLength(0)
  })

  it('2c. auto-increments interview rounds and rejects duplicate active round numbers', async () => {
    const { db } = await setupTestContext('interviews')
    const owner = await createUserAndActor(db, {
      displayName: 'Interview Owner',
      email: 'owner@example.com',
    })
    const member = await createUserAndActor(db, {
      displayName: 'Interview Member',
      role: 'member',
      email: 'member@example.com',
    })

    const company = await createCompany(db, owner, { name: 'Acme Corp' })
    const application = await createApplication(db, owner, {
      companyId: company.id,
      roleTitle: 'Platform Engineer',
      status: 'interviewing',
    })

    const roundOne = await createInterview(db, owner, application.id, {
      roundName: 'Phone Screen',
      scheduledAt: '2026-03-01T09:00:00.000Z',
      format: 'phone',
      interviewerInfo: 'Synthetic Recruiter',
      notesMd: 'Round one synthetic notes.',
    })
    expect(roundOne).toMatchObject({
      roundNumber: 1,
      roundName: 'Phone Screen',
      format: 'phone',
      version: 1,
    })

    const roundTwo = await createInterview(db, owner, application.id, {})
    expect(roundTwo.roundNumber).toBe(2)
    expect(roundTwo.roundName).toBe('Round 2')

    await expectAppError(
      createInterview(db, owner, application.id, {
        roundNumber: 1,
        roundName: 'Duplicate Active Round',
      }),
      409,
      'ROUND_NUMBER_CONFLICT',
    )
    await expectAppError(
      createInterview(db, owner, application.id, {
        roundNumber: 0,
        roundName: 'Invalid Round',
      }),
      400,
      'VALIDATION_ERROR',
    )

    const qaItems = [
      {
        question: 'How would you design a synthetic job queue?',
        answer: 'Partition by tenant with bounded retries.',
      },
    ]
    const updatedRound = await updateInterview(
      db,
      owner,
      application.id,
      roundOne.id,
      {
        expectedVersion: 1,
        notesMd: 'Updated synthetic round notes.',
        qaItemsJson: qaItems,
        reflectionMd: 'Synthetic reflection.',
        rating: 4,
        outcome: 'passed',
      },
    )
    expect(updatedRound).toMatchObject({
      notesMd: 'Updated synthetic round notes.',
      rating: 4,
      outcome: 'passed',
      version: 2,
    })
    expect(updatedRound.qaItemsJson).toEqual(qaItems)

    await expectAppError(
      updateInterview(db, owner, application.id, roundOne.id, {
        expectedVersion: 1,
        notesMd: 'Stale round notes.',
      }),
      409,
      'VERSION_CONFLICT',
    )

    const detail = await getInterviewDetail(
      db,
      owner,
      application.id,
      roundOne.id,
    )
    expect(detail.interview.qaItemsJson).toEqual(qaItems)
    expect(detail.recordings).toHaveLength(0)

    await expectAppError(
      getInterviewDetail(db, member, application.id, roundOne.id),
      404,
      'APPLICATION_NOT_FOUND',
    )

    // Archiving frees the active round number for a replacement round.
    await archiveInterview(db, owner, application.id, roundOne.id)
    const replacement = await createInterview(db, owner, application.id, {
      roundNumber: 1,
      roundName: 'Replacement Screen',
    })
    expect(replacement.roundNumber).toBe(1)
  })

  it('2d. compacts long text fields in the MCP application bundle', async () => {
    const { db } = await setupTestContext('bundle')
    const owner = await createUserAndActor(db, {
      displayName: 'Bundle Owner',
      email: 'owner@example.com',
    })

    const companyNotes = buildLongText('Synthetic company notes.', 'Acme', 60)
    const applicationNotes = buildLongText(
      'Synthetic application notes.',
      'Candidate',
      60,
    )
    const jdRawMd = buildLongText('Synthetic JD body.', 'Requirement', 60)
    const interviewNotes = buildLongText(
      'Synthetic interview notes.',
      'Signal',
      60,
    )
    const assessmentPrompt = buildLongText(
      'Synthetic assessment prompt.',
      'Prompt',
      80,
    )
    const assessmentSubmission = buildLongText(
      'Synthetic assessment submission.',
      'Solution',
      80,
    )
    const assessmentReview = buildLongText(
      'Synthetic assessment review.',
      'Review',
      60,
    )
    const transcriptMd = buildLongText('Synthetic transcript.', 'Spoken', 80)

    const company = await createCompany(db, owner, {
      name: 'Acme Corp',
      notesMd: companyNotes,
    })
    const application = await createApplication(db, owner, {
      companyId: company.id,
      roleTitle: 'Staff Platform Engineer',
      notesMd: applicationNotes,
      jdRawMd,
    })
    const round = await createInterview(db, owner, application.id, {
      roundName: 'Technical Deep Dive',
      notesMd: interviewNotes,
    })
    const recordingAsset = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'recording',
      uploadStatus: 'ready',
      originalName: 'bundle-round.mp3',
      mimeType: 'audio/mpeg',
      extension: 'mp3',
    })
    const recording = await createRecording(db, owner, {
      assetId: recordingAsset.id,
      interviewId: round.id,
      title: 'Bundle Round Recording',
      transcriptMd,
    })
    const assessment = await createAssessment(db, owner, application.id, {
      kind: 'take_home',
      promptMd: assessmentPrompt,
      submissionMd: assessmentSubmission,
      reviewMd: assessmentReview,
    })

    const fullBundle = (await getApplicationBundle(
      db,
      owner,
      application.id,
    )) as unknown as {
      application: Record<string, unknown>
      company: Record<string, unknown>
      statusEvents: unknown[]
      communications: unknown[]
      assessments: Array<Record<string, unknown>>
      interviews: Array<Record<string, unknown>>
      recordings: Array<Record<string, unknown>>
    }
    expect(fullBundle.application.notesMd).toBe(applicationNotes)
    expect(fullBundle.application.jdRawMd).toBe(jdRawMd)
    expect(fullBundle.company.notesMd).toBe(companyNotes)
    expect(fullBundle.assessments[0]?.promptMd).toBe(assessmentPrompt)
    expect(fullBundle.assessments[0]?.submissionMd).toBe(assessmentSubmission)
    expect(fullBundle.assessments[0]?.reviewMd).toBe(assessmentReview)
    expect(fullBundle.interviews[0]?.notesMd).toBe(interviewNotes)
    expect(fullBundle.recordings[0]?.transcriptMd).toBe(transcriptMd)
    expect(fullBundle.statusEvents).toHaveLength(1)

    const compactBundle = (await getApplicationBundle(
      db,
      owner,
      application.id,
      { compactForMcp: true },
    )) as unknown as {
      application: Record<string, unknown> & {
        roleTitle: string
        notesMdCharCount: number
      }
      company: Record<string, unknown> & { name: string; notesMdCharCount: number }
      statusEvents: unknown[]
      assessments: Array<
        Record<string, unknown> & {
          promptMdCharCount: number
          submissionMdCharCount: number
        }
      >
      interviews: Array<Record<string, unknown> & { notesMdCharCount: number }>
      recordings: Array<
        Record<string, unknown> & { transcriptMdCharCount: number }
      >
    }

    expect('notesMd' in compactBundle.application).toBe(false)
    expect(compactBundle.application.notesMdCharCount).toBe(
      applicationNotes.length,
    )
    expect('notesMd' in compactBundle.company).toBe(false)
    expect(compactBundle.company.notesMdCharCount).toBe(companyNotes.length)

    const compactAssessment = compactBundle.assessments[0]
    expect(compactAssessment).toBeDefined()
    expect(compactAssessment && 'promptMd' in compactAssessment).toBe(false)
    expect(compactAssessment && 'submissionMd' in compactAssessment).toBe(false)
    expect(compactAssessment?.promptMdCharCount).toBe(assessmentPrompt.length)
    expect(compactAssessment?.submissionMdCharCount).toBe(
      assessmentSubmission.length,
    )

    const compactInterview = compactBundle.interviews[0]
    expect(compactInterview).toBeDefined()
    expect(compactInterview && 'notesMd' in compactInterview).toBe(false)
    expect(compactInterview?.notesMdCharCount).toBe(interviewNotes.length)

    const compactRecording = compactBundle.recordings[0]
    expect(compactRecording).toBeDefined()
    expect(compactRecording && 'transcriptMd' in compactRecording).toBe(false)
    expect(compactRecording?.transcriptMdCharCount).toBe(transcriptMd.length)

    expect(compactBundle.statusEvents).toHaveLength(1)
    expect(compactBundle.application.roleTitle).toBe('Staff Platform Engineer')
    expect(compactBundle.company.name).toBe('Acme Corp')

    const compactJson = JSON.stringify(compactBundle)
    expect(compactJson).not.toContain(applicationNotes)
    expect(compactJson).not.toContain(companyNotes)
    expect(compactJson).not.toContain(interviewNotes)
    expect(compactJson).not.toContain(assessmentPrompt)
    expect(compactJson).not.toContain(assessmentSubmission)
    expect(compactJson).not.toContain(transcriptMd)

    // Sanity: the compact shape still carries stable identifiers.
    expect(compactBundle.application.id).toBe(application.id)
    expect(compactInterview?.id).toBe(round.id)
    expect(compactRecording?.id).toBe(recording.id)
    expect(compactAssessment?.id).toBe(assessment.id)
  })
})

// ============================================================================
// Group 3 — Upload staging, magic-byte verification, promotion & Range streaming
// ============================================================================

describe('Phase 1 — Asset Staging, Magic-Byte Verification & Streaming', () => {
  it('3a. rejects SVG/HTML at presign and promotes valid WAV/MP3 uploads idempotently', async () => {
    const { db, storage } = await setupTestContext('asset-valid')
    const actor = await createUserAndActor(db, {
      displayName: 'Asset Owner',
      email: 'owner@example.com',
    })

    await expectAppError(
      presignAssetUpload(db, storage, actor, {
        category: 'profile_photo',
        originalName: 'logo.svg',
        mimeType: 'image/svg+xml',
        byteSize: 128,
      }),
      400,
      'DISALLOWED_MIME_TYPE',
    )
    await expectAppError(
      presignAssetUpload(db, storage, actor, {
        category: 'comm_attachment',
        originalName: 'page.html',
        mimeType: 'text/html',
        byteSize: 128,
      }),
      400,
      'DISALLOWED_MIME_TYPE',
    )
    expect(
      await db
        .select({ id: fileAssets.id })
        .from(fileAssets)
        .where(eq(fileAssets.userId, actor.userId)),
    ).toHaveLength(0)

    const uploadCases = [
      {
        label: 'WAV',
        originalName: 'round-one.wav',
        mimeType: 'audio/wav',
        buffer: buildWavBuffer(),
        expectedMime: 'audio/wav',
        expectedExtension: 'wav',
      },
      {
        label: 'MP3',
        originalName: 'round-one.mp3',
        mimeType: 'audio/mpeg',
        buffer: buildId3Mp3Buffer(),
        expectedMime: 'audio/mpeg',
        expectedExtension: 'mp3',
      },
    ]

    for (const uploadCase of uploadCases) {
      const presign = await presignAssetUpload(db, storage, actor, {
        category: 'recording',
        originalName: uploadCase.originalName,
        mimeType: uploadCase.mimeType,
        byteSize: uploadCase.buffer.byteLength,
      })
      expect(presign.storageKey).toBe(
        buildStagingAssetKey(actor.userId, presign.assetId),
      )
      expect(presign.storageKey.startsWith(`staging/users/${actor.userId}/`)).toBe(
        true,
      )
      expect(presign.upload.method).toBe('PUT')
      expect(presign.upload.headers['Content-Length']).toBe(
        String(uploadCase.buffer.byteLength),
      )
      expect(presign.upload.headers['Content-Type']).toBe(uploadCase.mimeType)
      expect(presign.upload.url).toContain('/api/assets/local-upload?')

      const pendingRows = await db
        .select()
        .from(fileAssets)
        .where(eq(fileAssets.id, presign.assetId))
      expect(pendingRows[0]?.uploadStatus).toBe('pending')

      await storage.putBuffer(
        presign.storageKey,
        uploadCase.buffer,
        uploadCase.mimeType,
      )
      const ready = await completeAssetUpload(
        db,
        storage,
        actor,
        presign.assetId,
      )

      expect(ready.uploadStatus).toBe('ready')
      expect(ready.mimeType).toBe(uploadCase.expectedMime)
      expect(ready.byteSize).toBe(uploadCase.buffer.byteLength)
      expect(ready.sha256).toBe(sha256Hex(uploadCase.buffer))
      expect(ready.storageKey).toBe(
        buildPermanentAssetKey(
          actor.userId,
          'recording',
          presign.assetId,
          uploadCase.expectedExtension,
        ),
      )
      expect(
        ready.storageKey.startsWith(`assets/users/${actor.userId}/recording/`),
      ).toBe(true)

      const stagingHead = await storage.headObject(presign.storageKey)
      expect(stagingHead.exists).toBe(false)
      const stored = await storage.getBuffer(ready.storageKey)
      expect(stored.equals(uploadCase.buffer)).toBe(true)

      // Repeated completion is idempotent and must not re-promote or re-hash.
      const repeated = await completeAssetUpload(
        db,
        storage,
        actor,
        presign.assetId,
      )
      expect(repeated).toMatchObject({
        id: ready.id,
        storageKey: ready.storageKey,
        uploadStatus: 'ready',
        sha256: ready.sha256,
        mimeType: ready.mimeType,
        byteSize: ready.byteSize,
      })
      expect(repeated.uploadStatus).toBe('ready')
    }
  })

  it('3b. rejects size mismatch and disguised fake audio, marking assets rejected', async () => {
    const { db, storage } = await setupTestContext('asset-invalid')
    const actor = await createUserAndActor(db, {
      displayName: 'Invalid Asset Owner',
      email: 'owner@example.com',
    })

    const declaredSize = 512
    const actualBytes = buildWavBuffer(64)
    expect(actualBytes.byteLength).not.toBe(declaredSize)

    const sizeMismatch = await presignAssetUpload(db, storage, actor, {
      category: 'recording',
      originalName: 'mismatch.wav',
      mimeType: 'audio/wav',
      byteSize: declaredSize,
    })
    await storage.putBuffer(sizeMismatch.storageKey, actualBytes, 'audio/wav')
    await expectAppError(
      completeAssetUpload(db, storage, actor, sizeMismatch.assetId),
      400,
      'ASSET_SIZE_MISMATCH',
    )

    const rejectedBySize = await db
      .select()
      .from(fileAssets)
      .where(eq(fileAssets.id, sizeMismatch.assetId))
    expect(rejectedBySize[0]?.uploadStatus).toBe('rejected')
    expect((await storage.headObject(sizeMismatch.storageKey)).exists).toBe(false)
    await expectAppError(
      completeAssetUpload(db, storage, actor, sizeMismatch.assetId),
      409,
      'ASSET_REJECTED',
    )

    const fakeBytes = Buffer.from(
      'This is plain ASCII text masquerading as audio/mpeg and is definitely not a real audio frame.',
      'utf8',
    )
    const fakeAudio = await presignAssetUpload(db, storage, actor, {
      category: 'recording',
      originalName: 'fake.mp3',
      mimeType: 'audio/mpeg',
      byteSize: fakeBytes.byteLength,
    })
    await storage.putBuffer(fakeAudio.storageKey, fakeBytes, 'audio/mpeg')
    await expectAppError(
      completeAssetUpload(db, storage, actor, fakeAudio.assetId),
      400,
      'MAGIC_BYTES_MISMATCH',
    )

    const rejectedByMagic = await db
      .select()
      .from(fileAssets)
      .where(eq(fileAssets.id, fakeAudio.assetId))
    expect(rejectedByMagic[0]?.uploadStatus).toBe('rejected')
    expect(rejectedByMagic[0]?.sha256).toBeNull()
    expect((await storage.headObject(fakeAudio.storageKey)).exists).toBe(false)
  })

  it('3c. streams ready assets as 200 full body, 206 Range, and 416 out-of-bounds', async () => {
    const { db, storage } = await setupTestContext('asset-stream')
    const owner = await ensurePrimaryOwner(db)
    const actor: ActorContext = {
      userId: owner.id,
      email: owner.email,
      displayName: owner.displayName,
      role: owner.role,
      authType: 'local-owner',
      scopes: [...ALL_WEB_SCOPES],
    }

    const audioBytes = buildWavBuffer(512)
    const presign = await presignAssetUpload(db, storage, actor, {
      category: 'recording',
      originalName: 'streamable.wav',
      mimeType: 'audio/wav',
      byteSize: audioBytes.byteLength,
    })
    await storage.putBuffer(presign.storageKey, audioBytes, 'audio/wav')
    const ready = await completeAssetUpload(db, storage, actor, presign.assetId)

    const streamUrl = `http://localhost:3000/api/assets/${ready.id}/stream`
    const routeContext = { params: Promise.resolve({ id: ready.id }) }

    const fullResponse = await streamAssetGet(
      new Request(streamUrl, { method: 'GET' }),
      routeContext,
    )
    expect(fullResponse.status).toBe(200)
    expect(fullResponse.headers.get('accept-ranges')).toBe('bytes')
    expect(fullResponse.headers.get('x-content-type-options')).toBe('nosniff')
    expect(fullResponse.headers.get('content-type')).toBe('audio/wav')
    expect(fullResponse.headers.get('content-length')).toBe(
      String(audioBytes.byteLength),
    )
    const fullBody = Buffer.from(await fullResponse.arrayBuffer())
    expect(fullBody.equals(audioBytes)).toBe(true)

    const rangeResponse = await streamAssetGet(
      new Request(streamUrl, {
        method: 'GET',
        headers: { Range: 'bytes=0-15' },
      }),
      routeContext,
    )
    expect(rangeResponse.status).toBe(206)
    expect(rangeResponse.headers.get('content-range')).toBe(
      `bytes 0-15/${audioBytes.byteLength}`,
    )
    expect(rangeResponse.headers.get('content-length')).toBe('16')
    expect(rangeResponse.headers.get('accept-ranges')).toBe('bytes')
    expect(rangeResponse.headers.get('x-content-type-options')).toBe('nosniff')
    const rangeBody = Buffer.from(await rangeResponse.arrayBuffer())
    expect(rangeBody.equals(audioBytes.subarray(0, 16))).toBe(true)

    const outOfBoundsStart = audioBytes.byteLength
    const invalidResponse = await streamAssetGet(
      new Request(streamUrl, {
        method: 'GET',
        headers: {
          Range: `bytes=${outOfBoundsStart}-${outOfBoundsStart + 10}`,
        },
      }),
      routeContext,
    )
    expect(invalidResponse.status).toBe(416)
    expect(invalidResponse.headers.get('content-range')).toBe(
      `bytes */${audioBytes.byteLength}`,
    )
    expect(invalidResponse.headers.get('accept-ranges')).toBe('bytes')
  })
})

// ============================================================================
// Group 4 — Recordings & Transcript Single Source of Truth
// ============================================================================

describe('Phase 1 — Recordings & Transcript Single Source of Truth', () => {
  it('4a. manages unassigned recordings, assignment, and segments-authoritative transcripts', async () => {
    const { db } = await setupTestContext('recordings')
    const owner = await createUserAndActor(db, {
      displayName: 'Recording Owner',
      email: 'owner@example.com',
    })
    const member = await createUserAndActor(db, {
      displayName: 'Recording Member',
      role: 'member',
      email: 'member@example.com',
    })

    const pendingAsset = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'recording',
      uploadStatus: 'pending',
      originalName: 'pending.wav',
      mimeType: 'audio/wav',
    })
    await expectAppError(
      createRecording(db, owner, { assetId: pendingAsset.id }),
      409,
      'ASSET_NOT_READY',
    )

    const foreignAsset = await seedFileAsset(db, {
      userId: member.userId,
      category: 'recording',
      uploadStatus: 'ready',
      originalName: 'foreign.wav',
      mimeType: 'audio/wav',
      extension: 'wav',
    })
    await expectAppError(
      createRecording(db, owner, { assetId: foreignAsset.id }),
      404,
      'ASSET_NOT_FOUND',
    )

    const recordingAsset = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'recording',
      uploadStatus: 'ready',
      originalName: 'inbox-interview.wav',
      mimeType: 'audio/wav',
      extension: 'wav',
    })
    const recording = await createRecording(db, owner, {
      assetId: recordingAsset.id,
      title: 'Unassigned Inbox Recording',
      recordedAt: '2026-02-10T09:00:00.000Z',
      durationSec: 42,
    })
    expect(recording).toMatchObject({
      interviewId: null,
      title: 'Unassigned Inbox Recording',
      durationSec: 42,
      transcriptRevision: 0,
      version: 1,
    })
    expect(recording.asset.id).toBe(recordingAsset.id)
    expect(recording.streamUrl).toBe(`/api/assets/${recordingAsset.id}/stream`)

    const unassigned = await listRecordings(db, owner, {
      unassignedOnly: true,
    })
    expect(unassigned.items.map((item) => item.id)).toEqual([recording.id])
    expect(
      (await listRecordings(db, member, { unassignedOnly: true })).items,
    ).toHaveLength(0)

    const company = await createCompany(db, owner, { name: 'Acme Corp' })
    const application = await createApplication(db, owner, {
      companyId: company.id,
      roleTitle: 'Platform Engineer',
      status: 'interviewing',
    })
    const round = await createInterview(db, owner, application.id, {
      roundName: 'Technical Round',
    })

    const assigned = await updateRecording(db, owner, recording.id, {
      expectedVersion: 1,
      interviewId: round.id,
    })
    expect(assigned.interviewId).toBe(round.id)
    expect(assigned.version).toBe(2)
    expect(assigned.companyName).toBe('Acme Corp')
    expect(assigned.interview?.roundNumber).toBe(1)

    expect(
      (await listRecordings(db, owner, { unassignedOnly: true })).items,
    ).toHaveLength(0)
    const byInterview = await listRecordings(db, owner, {
      interviewId: round.id,
    })
    expect(byInterview.items.map((item) => item.id)).toEqual([recording.id])

    const segments = [
      {
        startSec: 0,
        speaker: 'Interviewer',
        text: 'Tell me about the synthetic Acme Corp platform.',
      },
      { startSec: 75, text: 'Synthetic systems answer.' },
    ]
    const derived = await updateRecording(db, owner, recording.id, {
      expectedVersion: 2,
      transcriptSegmentsJson: segments,
    })
    expect(derived.transcriptRevision).toBe(1)
    expect(derived.transcriptSegmentsJson).toEqual(segments)
    expect(derived.transcriptMd).toBe(
      '[00:00] **Interviewer**: Tell me about the synthetic Acme Corp platform.\n\n[01:15] Synthetic systems answer.',
    )
    expect(derived.transcriptMd).toBe(
      deriveTranscriptMarkdownFromSegments(segments),
    )

    const expandedSegments = [
      ...segments,
      {
        startSec: 120,
        speaker: 'Candidate',
        text: 'Synthetic follow-up question.',
      },
    ]
    const derivedAgain = await updateRecording(db, owner, recording.id, {
      expectedVersion: 3,
      transcriptSegmentsJson: expandedSegments,
    })
    expect(derivedAgain.transcriptRevision).toBe(2)
    expect(derivedAgain.transcriptMd).toBe(
      deriveTranscriptMarkdownFromSegments(expandedSegments),
    )

    // Segments are authoritative: direct Markdown edits must be rejected.
    await expectAppError(
      updateRecording(db, owner, recording.id, {
        expectedVersion: 4,
        transcriptMd: '# Manually edited transcript',
      }),
      409,
      'TRANSCRIPT_SEGMENTS_AUTHORITATIVE',
    )
    expect((await getRecording(db, owner, recording.id)).version).toBe(4)

    const cleared = await updateRecording(db, owner, recording.id, {
      expectedVersion: 4,
      transcriptMd: '# Manually edited transcript',
      clearSegments: true,
    })
    expect(cleared.transcriptSegmentsJson).toBeNull()
    expect(cleared.transcriptMd).toBe('# Manually edited transcript')
    expect(cleared.transcriptRevision).toBe(3)
    expect(cleared.version).toBe(5)

    await expectAppError(
      updateRecording(db, owner, recording.id, {
        expectedVersion: 4,
        title: 'Stale Recording Writer',
      }),
      409,
      'VERSION_CONFLICT',
    )

    await expectAppError(
      getRecording(db, member, recording.id),
      404,
      'RECORDING_NOT_FOUND',
    )
    await expectAppError(
      updateRecording(db, member, recording.id, {
        expectedVersion: 5,
        title: 'Cross-tenant hijack',
      }),
      404,
      'RECORDING_NOT_FOUND',
    )
  })
})

// ============================================================================
// Group 5 — Phase 1 MCP Tools End-to-End
// ============================================================================

interface McpMutationResult {
  id: string
  action?: string
  version: number
  replayed?: boolean
  roundNumber?: number
  transcriptRevision?: number
}

interface McpCandidateContextResult {
  profile: { userId: string; fullName: string | null }
  contextNotes: Array<{
    title: string
    contentMd: string
    visibleToAgent: boolean
  }>
}

interface McpRecordingUploadResult {
  assetId: string
  storageKey: string
  upload: {
    url: string
    method: 'PUT'
    headers: Record<string, string>
    expiresAt: string
  }
}

describe('Phase 1 — MCP Tools End-to-End', () => {
  it('5a. executes the full MCP write workflow while hiding sensitive context', async () => {
    const { db, storage } = await setupTestContext('mcp')
    const owner = await createUserAndActor(db, {
      displayName: 'MCP Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })

    const sensitiveNote = await createAiContextNote(db, owner, {
      title: 'Confidential Salary Floor',
      category: 'confidentiality',
      contentMd: 'Synthetic secret floor 987654 must never reach agents.',
    })
    const visibleNote = await createAiContextNote(db, owner, {
      title: 'Public Project Detail',
      category: 'project_detail',
      contentMd: 'Synthetic public project detail for Acme Corp.',
    })
    expect(sensitiveNote.visibleToAgent).toBe(false)
    expect(visibleNote.visibleToAgent).toBe(true)

    const candidateContext = (await invokeRegisteredMcpTool(
      db,
      owner,
      'get_candidate_context',
      {},
    )) as McpCandidateContextResult
    expect(candidateContext.profile.userId).toBe(owner.userId)
    expect(candidateContext.contextNotes.map((note) => note.title)).toEqual([
      visibleNote.title,
    ])
    const candidateJson = JSON.stringify(candidateContext)
    expect(candidateJson).not.toContain(sensitiveNote.title)
    expect(candidateJson).not.toContain('987654')

    const createdCompany = (await invokeRegisteredMcpTool(
      db,
      owner,
      'upsert_company',
      {
        name: 'Acme Corp',
        industry: 'Software',
        city: 'Shanghai',
        website: 'https://acme.example.test',
        tags: ['platform', 'ai'],
        notesMd: 'Synthetic MCP company notes.',
        idempotencyKey: 'phase1-company-create',
      },
    )) as McpMutationResult
    expect(createdCompany).toMatchObject({
      action: 'created',
      version: 1,
      replayed: false,
    })

    const replayedCompany = (await invokeRegisteredMcpTool(
      db,
      owner,
      'upsert_company',
      {
        name: 'Acme Corp',
        industry: 'Software',
        city: 'Shanghai',
        website: 'https://acme.example.test',
        tags: ['platform', 'ai'],
        notesMd: 'Synthetic MCP company notes.',
        idempotencyKey: 'phase1-company-create',
      },
    )) as McpMutationResult
    expect(replayedCompany).toMatchObject({
      id: createdCompany.id,
      action: 'created',
      replayed: true,
    })

    const updatedCompany = (await invokeRegisteredMcpTool(
      db,
      owner,
      'upsert_company',
      {
        id: createdCompany.id,
        name: 'Acme Corp Labs',
        city: 'Beijing',
        expectedVersion: 1,
      },
    )) as McpMutationResult
    expect(updatedCompany).toMatchObject({
      id: createdCompany.id,
      action: 'updated',
      version: 2,
      replayed: false,
    })

    const createdApplication = (await invokeRegisteredMcpTool(
      db,
      owner,
      'create_application',
      {
        companyId: createdCompany.id,
        roleTitle: 'Staff Platform Engineer',
        status: 'applied',
        channel: 'referral',
        notesMd: 'Synthetic MCP application notes.',
        idempotencyKey: 'phase1-application-create',
      },
    )) as McpMutationResult
    expect(createdApplication).toMatchObject({
      version: 1,
      replayed: false,
    })
    const applicationRow = await db
      .select()
      .from(applications)
      .where(eq(applications.id, createdApplication.id))
    expect(applicationRow[0]?.status).toBe('applied')

    const updatedApplication = (await invokeRegisteredMcpTool(
      db,
      owner,
      'update_application',
      {
        applicationId: createdApplication.id,
        expectedVersion: 1,
        status: 'interviewing',
        statusNote: 'Moved to the onsite loop.',
      },
    )) as McpMutationResult
    expect(updatedApplication).toMatchObject({ version: 2 })
    const statusEvents = await readStatusEvents(
      db,
      owner.userId,
      createdApplication.id,
    )
    expect(statusEvents).toHaveLength(2)
    expect(statusEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fromStatus: null, toStatus: 'applied' }),
        expect.objectContaining({
          fromStatus: 'applied',
          toStatus: 'interviewing',
          note: 'Moved to the onsite loop.',
        }),
      ]),
    )

    const communicationAsset = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'comm_attachment',
      uploadStatus: 'ready',
      originalName: 'mcp-thread.txt',
      mimeType: 'text/plain',
      extension: 'txt',
    })
    const communication = (await invokeRegisteredMcpTool(
      db,
      owner,
      'add_communication_log',
      {
        applicationId: createdApplication.id,
        occurredAt: '2026-04-01T08:00:00.000Z',
        channel: 'email',
        contactRole: 'Recruiter',
        contactName: 'Acme Recruiter',
        summaryMd: 'Synthetic onsite logistics email.',
        assetIds: [communicationAsset.id],
        idempotencyKey: 'phase1-communication-create',
      },
    )) as McpMutationResult
    expect(communication.version).toBe(1)
    const communicationAssetRows = await db
      .select()
      .from(communicationAssets)
      .where(
        and(
          eq(communicationAssets.userId, owner.userId),
          eq(communicationAssets.communicationId, communication.id),
        ),
      )
    expect(communicationAssetRows.map((row) => row.assetId)).toEqual([
      communicationAsset.id,
    ])

    const createdAssessment = (await invokeRegisteredMcpTool(
      db,
      owner,
      'upsert_assessment',
      {
        applicationId: createdApplication.id,
        kind: 'take_home',
        platform: 'Synthetic Code Platform',
        promptMd: 'Implement a synthetic token bucket.',
        submissionMd: 'Implemented a bounded token bucket.',
        repoUrl: 'https://repo.example.test/acme/take-home',
        outcome: 'pending',
        idempotencyKey: 'phase1-assessment-create',
      },
    )) as McpMutationResult
    expect(createdAssessment).toMatchObject({
      action: 'created',
      version: 1,
      replayed: false,
    })

    const updatedAssessment = (await invokeRegisteredMcpTool(
      db,
      owner,
      'upsert_assessment',
      {
        applicationId: createdApplication.id,
        assessmentId: createdAssessment.id,
        expectedVersion: 1,
        reviewMd: 'Synthetic review marked complete.',
        outcome: 'passed',
      },
    )) as McpMutationResult
    expect(updatedAssessment).toMatchObject({
      id: createdAssessment.id,
      action: 'updated',
      version: 2,
    })

    const createdRound = (await invokeRegisteredMcpTool(
      db,
      owner,
      'create_interview_round',
      {
        applicationId: createdApplication.id,
        roundName: 'Technical Deep Dive',
        scheduledAt: '2026-04-10T10:00:00.000Z',
        format: 'video',
        interviewerInfo: 'Synthetic Staff Engineer',
        notesMd: 'Initial synthetic round notes.',
        idempotencyKey: 'phase1-round-create',
      },
    )) as McpMutationResult
    expect(createdRound).toMatchObject({
      roundNumber: 1,
      version: 1,
      replayed: false,
    })

    const qaItems = [
      {
        question: 'How do you design a synthetic retry loop?',
        answer: 'Bounded exponential backoff with jitter.',
      },
    ]
    const updatedRound = (await invokeRegisteredMcpTool(
      db,
      owner,
      'update_interview_round',
      {
        applicationId: createdApplication.id,
        interviewId: createdRound.id,
        expectedVersion: 1,
        notesMd: 'Expanded synthetic round notes.',
        qaItemsJson: qaItems,
        reflectionMd: 'Strong synthetic systems fundamentals.',
        rating: 4,
        outcome: 'passed',
      },
    )) as McpMutationResult
    expect(updatedRound).toMatchObject({
      id: createdRound.id,
      version: 2,
    })

    const roundDetail = await getInterviewDetail(
      db,
      owner,
      createdApplication.id,
      createdRound.id,
    )
    expect(roundDetail.interview).toMatchObject({
      notesMd: 'Expanded synthetic round notes.',
      reflectionMd: 'Strong synthetic systems fundamentals.',
      rating: 4,
      outcome: 'passed',
      version: 2,
    })
    expect(roundDetail.interview.qaItemsJson).toEqual(qaItems)

    const recordingAsset = await seedFileAsset(db, {
      userId: owner.userId,
      category: 'recording',
      uploadStatus: 'ready',
      originalName: 'mcp-round.mp3',
      mimeType: 'audio/mpeg',
      extension: 'mp3',
    })
    const recording = await createRecording(db, owner, {
      assetId: recordingAsset.id,
      interviewId: createdRound.id,
      title: 'MCP Round Recording',
    })

    const transcriptResult = (await invokeRegisteredMcpTool(
      db,
      owner,
      'update_recording_transcript',
      {
        recordingId: recording.id,
        expectedVersion: 1,
        transcriptSegmentsJson: [
          { startSec: 0, speaker: 'Interviewer', text: 'Design a queue.' },
          { startSec: 65, text: 'Use partitioned logs for durability.' },
        ],
        aiSummaryMd: 'Synthetic MCP transcript summary.',
      },
    )) as McpMutationResult
    expect(transcriptResult).toMatchObject({
      id: recording.id,
      version: 2,
      transcriptRevision: 1,
    })
    const transcriptRecording = await getRecording(db, owner, recording.id)
    expect(transcriptRecording.transcriptMd).toBe(
      '[00:00] **Interviewer**: Design a queue.\n\n[01:05] Use partitioned logs for durability.',
    )
    expect(transcriptRecording.aiSummaryMd).toBe(
      'Synthetic MCP transcript summary.',
    )

    const uploadBytes = buildWavBuffer(300)
    const uploadResult = (await invokeRegisteredMcpTool(
      db,
      owner,
      'request_recording_upload_url',
      {
        originalName: 'mcp-upload.wav',
        mimeType: 'audio/wav',
        byteSize: uploadBytes.byteLength,
      },
    )) as McpRecordingUploadResult
    expect(uploadResult.storageKey).toBe(
      buildStagingAssetKey(owner.userId, uploadResult.assetId),
    )
    expect(uploadResult.upload.method).toBe('PUT')
    expect(uploadResult.upload.url).toContain('/api/assets/local-upload?')
    expect(uploadResult.upload.headers['Content-Length']).toBe(
      String(uploadBytes.byteLength),
    )
    expect(uploadResult.upload.headers['Content-Type']).toBe('audio/wav')
    expect(uploadResult.upload.expiresAt).toBeTruthy()

    const pendingUploadRows = await db
      .select()
      .from(fileAssets)
      .where(eq(fileAssets.id, uploadResult.assetId))
    expect(pendingUploadRows[0]?.uploadStatus).toBe('pending')

    await storage.putBuffer(uploadResult.storageKey, uploadBytes, 'audio/wav')
    const readyUpload = await completeAssetUpload(
      db,
      storage,
      owner,
      uploadResult.assetId,
    )
    expect(readyUpload.uploadStatus).toBe('ready')
    expect(readyUpload.sha256).toBe(sha256Hex(uploadBytes))
    expect(
      readyUpload.storageKey.startsWith(
        `assets/users/${owner.userId}/recording/`,
      ),
    ).toBe(true)
  })

  it('5b. rejects a read-only MCP actor on every write tool with 403 INSUFFICIENT_SCOPE', async () => {
    const { db } = await setupTestContext('mcp-scope')
    const owner = await createUserAndActor(db, {
      displayName: 'Read Only Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read'],
    })

    const forbiddenCalls: Array<[string, Record<string, unknown>]> = [
      ['upsert_company', { name: 'Forbidden Co' }],
      [
        'create_application',
        { companyId: randomUUID(), roleTitle: 'Forbidden Role' },
      ],
      [
        'update_application',
        {
          applicationId: randomUUID(),
          expectedVersion: 1,
          status: 'applied',
        },
      ],
      [
        'add_communication_log',
        { applicationId: randomUUID(), summaryMd: 'Forbidden log.' },
      ],
      [
        'upsert_assessment',
        { applicationId: randomUUID(), promptMd: 'Forbidden prompt.' },
      ],
      [
        'create_interview_round',
        { applicationId: randomUUID(), roundName: 'Forbidden Round' },
      ],
      [
        'update_interview_round',
        {
          applicationId: randomUUID(),
          interviewId: randomUUID(),
          expectedVersion: 1,
        },
      ],
      [
        'update_recording_transcript',
        {
          recordingId: randomUUID(),
          expectedVersion: 1,
          transcriptMd: 'Forbidden transcript.',
        },
      ],
      [
        'request_recording_upload_url',
        {
          originalName: 'forbidden.mp3',
          mimeType: 'audio/mpeg',
          byteSize: 128,
        },
      ],
    ]

    for (const [toolName, args] of forbiddenCalls) {
      await expectAppError(
        invokeRegisteredMcpTool(db, owner, toolName, args),
        403,
        'INSUFFICIENT_SCOPE',
      )
    }

    // No write slipped through before the scope check.
    expect(
      await db
        .select({ id: companies.id })
        .from(companies)
        .where(eq(companies.userId, owner.userId)),
    ).toHaveLength(0)

    // Read tools remain available to the read-only actor.
    const candidateContext = (await invokeRegisteredMcpTool(
      db,
      owner,
      'get_candidate_context',
      {},
    )) as McpCandidateContextResult
    expect(candidateContext.profile.userId).toBe(owner.userId)
  })
})
