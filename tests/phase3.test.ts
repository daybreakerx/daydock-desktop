import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { POST as mcpPost } from '@/app/api/mcp/route'
import { resetAppEnvCacheForTest } from '@/config/env'
import { closeDb, getDb, type AppDb } from '@/db/client'
import {
  auditLogs,
  fileAssets,
  prepMaterials,
  questionOccurrences,
  recordings,
  users,
} from '@/db/schema'
import { sha256Hex } from '@/lib/crypto'
import { AppError } from '@/lib/errors'
import {
  createApplication,
  createAssessment,
  createCommunication,
  createCompany,
  createInterview,
} from '@/modules/applications/service'
import { ALL_WEB_SCOPES, type ActorContext } from '@/modules/auth/types'
import {
  assertSafeLocalIngestPathString,
  ingestLocalFileForLocalMcp,
} from '@/modules/mcp/local-ingest'
import { invokeRegisteredMcpTool, MCP_TOOL_REGISTRY } from '@/modules/mcp/registry'
import {
  listResumePdfResources,
  readRegisteredMcpResource,
} from '@/modules/mcp/resources'
import { createMcpPat } from '@/modules/mcp/tokens'
import {
  ARCHIVABLE_ENTITY_TYPES,
  addQuestionOccurrence,
  archivePrepMaterial,
  archiveQuestion,
  archiveRecordByEntity,
  createPrepMaterial,
  createQuestion,
  getPrepMaterial,
  getQuestion,
  listPrepMaterials,
  searchQuestions,
  updatePrepMaterial,
  updateQuestion,
  type ArchivableEntityType,
} from '@/modules/prep/service'
import { createAiContextNote } from '@/modules/profile/service'
import { createRecording } from '@/modules/recordings/service'
import {
  bindResumeSnapshotToApplication,
  createMarkdownResume,
  createUploadedPdfResume,
} from '@/modules/resumes/service'
import { LocalStorageAdapter, type AssetCategory } from '@/modules/storage'
import { completeAssetUpload, presignAssetUpload } from '@/modules/storage/assets'

// ============================================================================
// Ephemeral environment lifecycle
// ============================================================================

const tempDirs: string[] = []
const TEST_ENV_KEYS = [
  'IHUB_DATA_DIR',
  'DB_DRIVER',
  'STORAGE_DRIVER',
  'RUNTIME_MODE',
  'AUTH_MODE',
  'LOCAL_INGEST_ALLOWED_DIRS',
  'MCP_ALLOWED_ORIGINS',
] as const

interface TestContext {
  dataDir: string
  db: AppDb
  storage: LocalStorageAdapter
}

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `ihub-phase3-${prefix}-`))
  tempDirs.push(dir)
  return dir
}

async function setupTestContext(prefix: string): Promise<TestContext> {
  const dataDir = await createTempDir(prefix)
  process.env.IHUB_DATA_DIR = dataDir
  process.env.DB_DRIVER = 'pglite'
  process.env.STORAGE_DRIVER = 'local'
  process.env.RUNTIME_MODE = 'local'
  process.env.AUTH_MODE = 'local-none'
  delete process.env.LOCAL_INGEST_ALLOWED_DIRS
  delete process.env.MCP_ALLOWED_ORIGINS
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

interface ApplicationFixture {
  companyId: string
  applicationId: string
  companyName: string
}

async function createSyntheticApplication(
  db: AppDb,
  actor: ActorContext,
  options: {
    companyName?: string
    roleTitle?: string
    companyId?: string
  } = {},
): Promise<ApplicationFixture> {
  const companyName = options.companyName ?? 'Acme Corp'
  let companyId = options.companyId

  if (!companyId) {
    const company = await createCompany(db, actor, {
      name: companyName,
      industry: 'Synthetic Software',
      website: 'https://example.test/acme',
    })
    companyId = company.id
  }

  const application = await createApplication(db, actor, {
    companyId,
    roleTitle: options.roleTitle ?? 'Backend Engineer',
    status: 'applied',
    channel: 'synthetic-referral',
  })

  return { companyId, applicationId: application.id, companyName }
}

async function createSyntheticInterview(
  db: AppDb,
  actor: ActorContext,
  applicationId: string,
  roundName = 'Synthetic Technical Round',
): Promise<{ id: string; roundName: string; roundNumber: number }> {
  const interview = await createInterview(db, actor, applicationId, {
    roundName,
    format: 'video',
    interviewerInfo: 'Synthetic Interviewer',
  })
  return {
    id: interview.id,
    roundName: interview.roundName,
    roundNumber: interview.roundNumber,
  }
}

async function uploadBytesThroughStorage(
  db: AppDb,
  storage: LocalStorageAdapter,
  actor: ActorContext,
  input: {
    category: AssetCategory
    originalName: string
    mimeType: string
    bytes: Buffer
  },
): Promise<typeof fileAssets.$inferSelect> {
  const presign = await presignAssetUpload(db, storage, actor, {
    category: input.category,
    originalName: input.originalName,
    mimeType: input.mimeType,
    byteSize: input.bytes.byteLength,
  })
  await storage.putBuffer(presign.storageKey, input.bytes, input.mimeType)
  return completeAssetUpload(db, storage, actor, presign.assetId)
}

async function uploadPdfThroughStorage(
  db: AppDb,
  storage: LocalStorageAdapter,
  actor: ActorContext,
  pdfBytes: Buffer,
  originalName = 'alex-chen-synthetic.pdf',
): Promise<typeof fileAssets.$inferSelect> {
  return uploadBytesThroughStorage(db, storage, actor, {
    category: 'resume_pdf',
    originalName,
    mimeType: 'application/pdf',
    bytes: pdfBytes,
  })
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

function expectAppErrorSync(
  fn: () => unknown,
  status: number,
  code: string,
): void {
  let caught: unknown = null
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(AppError)
  expect(caught).toMatchObject({ status, code })
}

interface RevisionEntry {
  version: number
  savedAt: string
  charCount: number
  excerpt: string
}

function readRevisionHistory(material: {
  sourceMetaJson: Record<string, unknown>
}): RevisionEntry[] {
  const history = material.sourceMetaJson.revisionHistory
  if (!Array.isArray(history)) return []
  return history as RevisionEntry[]
}

function escapePdfText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7e]/g, '?')
}

/**
 * Builds a minimal, structurally valid PDF-1.4 document. It is used for the
 * on-demand PDF resource tests and for real local-ingest PDF promotion.
 */
function buildTextPdf(lines: string[]): Buffer {
  const content = [
    'BT',
    '/F1 12 Tf',
    '72 760 Td',
    '14 TL',
    ...lines.map((line, index) =>
      index === 0
        ? `(${escapePdfText(line)}) Tj`
        : `T* (${escapePdfText(line)}) Tj`,
    ),
    'ET',
  ].join('\n')

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ]

  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'
  const offsets: number[] = []
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'))
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(pdf, 'latin1')
  pdf += 'xref\n0 6\n0000000000 65535 f \n'
  for (const offset of offsets) {
    pdf += `${offset.toString().padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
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

// ============================================================================
// MCP result shapes used by the end-to-end agent-loop assertions
// ============================================================================

interface CandidateContextResult {
  profile: { userId: string; fullName: string | null }
  contextNotes: unknown[]
}

interface ResumeListResult {
  items: Array<{ id: string; title: string; sourceType: string }>
  nextCursor: string | null
  hasMore: boolean
}

interface PrepMutationResult {
  id: string
  action: 'created' | 'updated' | 'appended'
  scope: string
  version: number
  replayed: boolean
}

interface PrepMaterialEnvelope {
  material: {
    id: string
    title: string
    contentMd: string
    version: number
    generatedByAgent: boolean
    sourceMetaJson: Record<string, unknown>
  }
}

interface QuestionMutationResult {
  id: string
  action: 'created' | 'updated'
  occurrenceCount: number
  version: number
  replayed: boolean
}

interface McpArchiveResult {
  entityType: string
  id: string
  archived: true
  version: number
}

interface ToolsListResponse {
  result?: { tools?: Array<{ name: string }> }
}

interface JsonErrorEnvelope {
  error?: { code?: string; message?: string }
}

function buildMcpToolsListRequest(
  token: string,
  origin: string | null = 'http://localhost:3000',
): Request {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  }
  if (origin) headers.origin = origin

  return new Request('http://localhost:3000/api/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    }),
  })
}

// ============================================================================
// Group 1 — Prep materials scope, revisions & pagination
// ============================================================================

describe('Phase 3 — Prep materials scope, revisions & pagination', () => {
  it('1a. creates application/company/general scopes and rejects illegal scope combinations', async () => {
    const { db } = await setupTestContext('prep-scope')
    const actor = await createUserAndActor(db, {
      displayName: 'Prep Owner',
      email: 'owner@example.com',
    })
    const { companyId: acmeCompanyId, applicationId } =
      await createSyntheticApplication(db, actor)
    const beta = await createCompany(db, actor, {
      name: 'Beta Labs',
      industry: 'Synthetic Hardware',
    })

    const applicationScoped = await createPrepMaterial(db, actor, {
      scope: 'application',
      applicationId,
      title: 'Acme Corp Application Guide',
      kind: 'guide',
      contentMd: '# Acme Corp Loop\n\nSynthetic application-specific notes.',
      tags: ['phase3', 'onsite'],
      sourceMetaJson: { source: 'synthetic-phase3' },
    })
    expect(applicationScoped).toMatchObject({
      scope: 'application',
      applicationId,
      companyId: acmeCompanyId,
      companyName: 'Acme Corp',
      applicationRoleTitle: 'Backend Engineer',
      title: 'Acme Corp Application Guide',
    })

    const companyScoped = await createPrepMaterial(db, actor, {
      scope: 'company',
      companyId: beta.id,
      title: 'Beta Labs Company Research',
      kind: 'company_research',
      contentMd: '# Beta Labs\n\nSynthetic company-level research.',
      tags: ['phase3', 'company'],
    })
    expect(companyScoped).toMatchObject({
      scope: 'company',
      applicationId: null,
      companyId: beta.id,
      companyName: 'Beta Labs',
    })

    const generalScoped = await createPrepMaterial(db, actor, {
      scope: 'general',
      title: 'General Behavioral Checklist',
      kind: 'behavioral',
      contentMd: '# General\n\nSynthetic behavioral checklist.',
      tags: ['phase3', 'behavioral'],
    })
    expect(generalScoped).toMatchObject({
      scope: 'general',
      applicationId: null,
      companyId: null,
      companyName: null,
      applicationRoleTitle: null,
    })

    // A company-scoped material must never carry an application reference.
    await expectAppError(
      createPrepMaterial(db, actor, {
        scope: 'company',
        companyId: beta.id,
        applicationId,
        title: 'Invalid Company Scope',
      }),
      400,
      'SCOPE_MISMATCH',
    )

    // General material must not carry any parent reference.
    await expectAppError(
      createPrepMaterial(db, actor, {
        scope: 'general',
        companyId: beta.id,
        title: 'Invalid General Company',
      }),
      400,
      'SCOPE_MISMATCH',
    )
    await expectAppError(
      createPrepMaterial(db, actor, {
        scope: 'general',
        applicationId,
        title: 'Invalid General Application',
      }),
      400,
      'SCOPE_MISMATCH',
    )

    // Application material must require an application and derive its company.
    await expectAppError(
      createPrepMaterial(db, actor, {
        scope: 'application',
        title: 'Missing Application',
      }),
      400,
      'SCOPE_MISMATCH',
    )
    await expectAppError(
      createPrepMaterial(db, actor, {
        scope: 'application',
        applicationId,
        companyId: beta.id,
        title: 'Cross Company Application',
      }),
      400,
      'SCOPE_MISMATCH',
    )
    await expectAppError(
      createPrepMaterial(db, actor, {
        scope: 'company',
        title: 'Missing Company',
      }),
      400,
      'SCOPE_MISMATCH',
    )

    const all = await listPrepMaterials(db, actor)
    expect(all.items).toHaveLength(3)
    expect(new Set(all.items.map((item) => item.scope))).toEqual(
      new Set(['application', 'company', 'general']),
    )
  })

  it('1b. records replace revision history, appends sections, and enforces optimistic locking', async () => {
    const { db } = await setupTestContext('prep-revisions')
    const actor = await createUserAndActor(db, {
      displayName: 'Revision Owner',
      email: 'owner@example.com',
    })
    const initialContent = '# Acme Loop\n\nOriginal synthetic summary.'
    const material = await createPrepMaterial(db, actor, {
      scope: 'general',
      title: 'Acme Revision History Guide',
      contentMd: initialContent,
      sourceMetaJson: { generator: 'synthetic-seed' },
      tags: ['phase3', 'revisions'],
    })

    const replacedContent =
      '# Acme Loop\n\nRevised synthetic summary with a stronger signal.'
    const replaced = await updatePrepMaterial(db, actor, material.id, {
      expectedVersion: 1,
      contentMd: replacedContent,
      sourceMetaJson: { generator: 'synthetic-editor' },
    })
    expect(replaced.version).toBe(2)
    expect(replaced.contentMd).toBe(replacedContent)
    expect(replaced.sourceMetaJson).toMatchObject({
      generator: 'synthetic-editor',
    })

    const history = readRevisionHistory(replaced)
    expect(history).toHaveLength(1)
    expect(history[0]).toMatchObject({
      version: 1,
      charCount: initialContent.length,
      excerpt: initialContent,
    })
    expect(Number.isNaN(Date.parse(history[0]!.savedAt))).toBe(false)

    const appended = await updatePrepMaterial(db, actor, material.id, {
      expectedVersion: 2,
      writeMode: 'append_section',
      sectionHeading: 'Beta Labs Research',
      contentMd: '- Synthetic follow-up point for Beta Labs.',
    })
    expect(appended.version).toBe(3)
    expect(appended.contentMd).toBe(
      `${replacedContent}\n\n## Beta Labs Research\n\n- Synthetic follow-up point for Beta Labs.`,
    )
    // append_section is additive and must not create a destructive revision entry.
    expect(readRevisionHistory(appended)).toHaveLength(1)

    await expectAppError(
      updatePrepMaterial(db, actor, material.id, {
        expectedVersion: 1,
        title: 'Stale Writer',
      }),
      409,
      'VERSION_CONFLICT',
    )

    const persisted = await getPrepMaterial(db, actor, material.id)
    expect(persisted.version).toBe(3)
    expect(persisted.title).toBe('Acme Revision History Guide')
    expect(persisted.contentMd).toBe(appended.contentMd)
  })

  it('1c. filters by scope/tag, escapes ILIKE wildcards, and paginates with a composite cursor', async () => {
    const { db } = await setupTestContext('prep-list')
    const actor = await createUserAndActor(db, {
      displayName: 'List Owner',
      email: 'owner@example.com',
    })
    const { companyId, applicationId } = await createSyntheticApplication(db, actor)

    const applicationItem = await createPrepMaterial(db, actor, {
      scope: 'application',
      applicationId,
      title: 'Acme 100% Loop Notes',
      contentMd: 'Synthetic content for the application-scoped item.',
      tags: ['phase3', 'onsite'],
    })
    const companyItem = await createPrepMaterial(db, actor, {
      scope: 'company',
      companyId,
      title: 'Acme Company Research',
      contentMd: 'Synthetic content for the company-scoped item.',
      tags: ['phase3'],
    })
    const underscoreItem = await createPrepMaterial(db, actor, {
      scope: 'general',
      title: 'Synthetic tag_name Checklist',
      contentMd: 'Synthetic content with a literal underscore marker.',
      tags: ['phase3'],
    })
    const underscoreLookalike = await createPrepMaterial(db, actor, {
      scope: 'general',
      title: 'Synthetic tagXname Checklist',
      contentMd: 'Synthetic content with a lookalike marker.',
      tags: ['phase3'],
    })
    const extraTagItem = await createPrepMaterial(db, actor, {
      scope: 'general',
      title: 'Synthetic Extra Tag Guide',
      contentMd: 'Synthetic content with an unrelated tag.',
      tags: ['phase3-extra'],
    })

    const paginationIds: string[] = []
    for (let index = 1; index <= 5; index += 1) {
      const item = await createPrepMaterial(db, actor, {
        scope: 'general',
        title: `Synthetic Pagination Guide ${index}`,
        contentMd: `Synthetic pagination body ${index}.`,
        tags: ['pagination-set'],
      })
      paginationIds.push(item.id)
    }

    const byApplication = await listPrepMaterials(db, actor, {
      scope: 'application',
    })
    expect(byApplication.items.map((item) => item.id)).toEqual([
      applicationItem.id,
    ])

    const byCompany = await listPrepMaterials(db, actor, { scope: 'company' })
    expect(byCompany.items.map((item) => item.id)).toEqual([companyItem.id])

    const byGeneral = await listPrepMaterials(db, actor, { scope: 'general' })
    expect(byGeneral.items).toHaveLength(8)
    expect(byGeneral.items.every((item) => item.scope === 'general')).toBe(true)

    const byTag = await listPrepMaterials(db, actor, { tag: 'phase3' })
    expect(new Set(byTag.items.map((item) => item.id))).toEqual(
      new Set([
        applicationItem.id,
        companyItem.id,
        underscoreItem.id,
        underscoreLookalike.id,
      ]),
    )
    expect(byTag.items.some((item) => item.id === extraTagItem.id)).toBe(false)

    // Literal percent must be escaped; otherwise the LIKE wildcard also matches 100X.
    const percentSearch = await listPrepMaterials(db, actor, { q: '100%' })
    expect(percentSearch.items.map((item) => item.id)).toEqual([
      applicationItem.id,
    ])

    // Literal underscore must be escaped; otherwise _ also matches tagXname.
    const underscoreSearch = await listPrepMaterials(db, actor, {
      q: 'tag_name',
    })
    expect(underscoreSearch.items.map((item) => item.id)).toEqual([
      underscoreItem.id,
    ])
    expect(
      underscoreSearch.items.some((item) => item.id === underscoreLookalike.id),
    ).toBe(false)

    const seenIds: string[] = []
    const pageSizes: number[] = []
    let cursor: string | null = null
    let pages = 0

    for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
      const page = cursor
        ? await listPrepMaterials(db, actor, {
            tag: 'pagination-set',
            limit: 2,
            cursor,
          })
        : await listPrepMaterials(db, actor, {
            tag: 'pagination-set',
            limit: 2,
          })
      pages += 1
      pageSizes.push(page.items.length)
      expect(page.items.length).toBeLessThanOrEqual(2)
      seenIds.push(...page.items.map((item) => item.id))
      expect(new Set(seenIds).size).toBe(seenIds.length)

      if (!page.hasMore) {
        expect(page.nextCursor).toBeNull()
        break
      }

      expect(page.nextCursor).not.toBeNull()
      const nextCursor = page.nextCursor as string
      expect(nextCursor.split('|')).toHaveLength(2)
      expect(Number.isNaN(Date.parse(nextCursor.split('|')[0]!))).toBe(false)
      cursor = nextCursor
    }

    expect(pages).toBe(3)
    expect(pageSizes).toEqual([2, 2, 1])
    expect(seenIds).toHaveLength(5)
    expect(new Set(seenIds)).toEqual(new Set(paginationIds))
  })

  it('1d. soft-archives prep materials without ever hard-deleting the row', async () => {
    const { db } = await setupTestContext('prep-archive')
    const actor = await createUserAndActor(db, {
      displayName: 'Archive Owner',
      email: 'owner@example.com',
    })
    const content = '# Acme Archive\n\nSynthetic archive-safe content.'
    const material = await createPrepMaterial(db, actor, {
      scope: 'general',
      title: 'Acme Soft Archive Target',
      contentMd: content,
      tags: ['phase3', 'archive'],
    })

    const archived = await archivePrepMaterial(db, actor, material.id)
    expect(archived.isArchived).toBe(true)
    expect(archived.version).toBe(2)

    const rows = await db
      .select()
      .from(prepMaterials)
      .where(
        and(
          eq(prepMaterials.userId, actor.userId),
          eq(prepMaterials.id, material.id),
        ),
      )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.isArchived).toBe(true)
    expect(rows[0]?.contentMd).toBe(content)

    const activeList = await listPrepMaterials(db, actor)
    expect(activeList.items.some((item) => item.id === material.id)).toBe(false)

    const archivedList = await listPrepMaterials(db, actor, {
      includeArchived: true,
    })
    expect(archivedList.items.some((item) => item.id === material.id)).toBe(true)

    const detail = await getPrepMaterial(db, actor, material.id)
    expect(detail.isArchived).toBe(true)
    expect(detail.contentMd).toBe(content)
  })
})

// ============================================================================
// Group 2 — Global question bank & occurrence dedupe/provenance
// ============================================================================

describe('Phase 3 — Global question bank & occurrence provenance', () => {
  it('2a. auto-associates interview company provenance and dedupes repeated occurrences', async () => {
    const { db } = await setupTestContext('question-dedupe')
    const actor = await createUserAndActor(db, {
      displayName: 'Question Owner',
      email: 'owner@example.com',
    })
    const { companyId, applicationId } = await createSyntheticApplication(db, actor)
    const interview = await createSyntheticInterview(db, actor, applicationId)

    const question = await createQuestion(db, actor, {
      questionMd: 'Design a synthetic rate limiter for Acme Corp.',
      answerMd: 'Use a token bucket backed by Redis.',
      followUpsMd: 'How do you handle burst traffic?',
      category: 'system_design',
      tags: ['phase3', 'rate-limit'],
      difficulty: 'hard',
      mastery: 'confident',
      occurrence: { interviewId: interview.id },
    })

    expect(question.occurrenceCount).toBe(1)
    expect(question.companies).toEqual([
      { id: companyId, name: 'Acme Corp', count: 1 },
    ])
    expect(question.occurrences[0]).toMatchObject({
      questionId: question.id,
      companyId,
      interviewId: interview.id,
      companyName: 'Acme Corp',
      roundNumber: interview.roundNumber,
      roundName: interview.roundName,
      applicationId,
    })
    expect(question.occurrences[0]?.interview).toEqual({
      roundNumber: interview.roundNumber,
      roundName: interview.roundName,
      applicationId,
    })

    const duplicate = await addQuestionOccurrence(db, actor, question.id, {
      interviewId: interview.id,
    })
    expect(duplicate.created).toBe(false)
    expect(duplicate.occurrence.id).toBe(question.occurrences[0]?.id)

    const occurrenceRows = await db
      .select()
      .from(questionOccurrences)
      .where(
        and(
          eq(questionOccurrences.userId, actor.userId),
          eq(questionOccurrences.questionId, question.id),
        ),
      )
    expect(occurrenceRows).toHaveLength(1)

    const reread = await getQuestion(db, actor, question.id)
    expect(reread.occurrenceCount).toBe(1)
    expect(reread.occurrences[0]?.companyId).toBe(companyId)
  })

  it('2b. aggregates cross-company provenance and filters by company/mastery/difficulty/keyword', async () => {
    const { db } = await setupTestContext('question-search')
    const actor = await createUserAndActor(db, {
      displayName: 'Search Owner',
      email: 'owner@example.com',
    })
    const acme = await createSyntheticApplication(db, actor, {
      companyName: 'Acme Corp',
    })
    const beta = await createCompany(db, actor, {
      name: 'Beta Labs',
      industry: 'Synthetic Hardware',
    })
    const gamma = await createCompany(db, actor, {
      name: 'Gamma Synthetic',
      industry: 'Synthetic Services',
    })
    const acmeInterview = await createSyntheticInterview(
      db,
      actor,
      acme.applicationId,
    )

    const question = await createQuestion(db, actor, {
      questionMd: 'Design a synthetic rate limiter for Acme Corp.',
      answerMd: 'Use a token bucket backed by Redis.',
      followUpsMd: 'How do you handle burst traffic?',
      category: 'system_design',
      tags: ['phase3', 'rate-limit'],
      difficulty: 'hard',
      mastery: 'confident',
      occurrence: { interviewId: acmeInterview.id },
    })

    const addedBeta = await addQuestionOccurrence(db, actor, question.id, {
      companyId: beta.id,
      occurredAt: '2025-02-01T00:00:00.000Z',
    })
    expect(addedBeta.created).toBe(true)
    expect(addedBeta.occurrence.companyId).toBe(beta.id)

    const distractor = await createQuestion(db, actor, {
      questionMd: 'Describe a synthetic conflict resolution story.',
      answerMd: 'Use a structured STAR response.',
      category: 'behavioral',
      difficulty: 'easy',
      mastery: 'learning',
      tags: ['phase3', 'behavioral'],
    })

    const detail = await getQuestion(db, actor, question.id)
    expect(detail.occurrenceCount).toBe(2)
    expect(detail.companies).toEqual([
      { id: acme.companyId, name: 'Acme Corp', count: 1 },
      { id: beta.id, name: 'Beta Labs', count: 1 },
    ])

    const keyword = await searchQuestions(db, actor, { q: 'rate limiter' })
    expect(keyword.items.map((item) => item.id)).toEqual([question.id])
    expect(keyword.items[0]?.occurrenceCount).toBe(2)
    expect(keyword.items[0]?.companies).toEqual([
      { id: acme.companyId, name: 'Acme Corp', count: 1 },
      { id: beta.id, name: 'Beta Labs', count: 1 },
    ])

    const answerKeyword = await searchQuestions(db, actor, { q: 'token bucket' })
    expect(answerKeyword.items.map((item) => item.id)).toEqual([question.id])
    const followUpKeyword = await searchQuestions(db, actor, {
      q: 'burst traffic',
    })
    expect(followUpKeyword.items.map((item) => item.id)).toEqual([question.id])

    const byAcme = await searchQuestions(db, actor, {
      companyId: acme.companyId,
    })
    expect(byAcme.items.map((item) => item.id)).toEqual([question.id])
    const byBeta = await searchQuestions(db, actor, { companyId: beta.id })
    expect(byBeta.items.map((item) => item.id)).toEqual([question.id])
    const byGamma = await searchQuestions(db, actor, { companyId: gamma.id })
    expect(byGamma.items).toHaveLength(0)

    const byMastery = await searchQuestions(db, actor, {
      mastery: 'confident',
    })
    expect(byMastery.items.map((item) => item.id)).toEqual([question.id])
    const byOtherMastery = await searchQuestions(db, actor, {
      mastery: 'learning',
    })
    expect(byOtherMastery.items.map((item) => item.id)).toEqual([distractor.id])

    const byDifficulty = await searchQuestions(db, actor, {
      difficulty: 'hard',
    })
    expect(byDifficulty.items.map((item) => item.id)).toEqual([question.id])
    const byOtherDifficulty = await searchQuestions(db, actor, {
      difficulty: 'easy',
    })
    expect(byOtherDifficulty.items.map((item) => item.id)).toEqual([
      distractor.id,
    ])

    const combined = await searchQuestions(db, actor, {
      companyId: acme.companyId,
      mastery: 'confident',
      difficulty: 'hard',
      q: 'rate limiter',
    })
    expect(combined.items.map((item) => item.id)).toEqual([question.id])

    const noMatch = await searchQuestions(db, actor, {
      q: 'no-such-synthetic-question-token',
    })
    expect(noMatch.items).toHaveLength(0)
  })

  it('2c. rejects an occurrence with conflicting or missing source references', async () => {
    const { db } = await setupTestContext('question-invalid-source')
    const actor = await createUserAndActor(db, {
      displayName: 'Occurrence Owner',
      email: 'owner@example.com',
    })
    const { applicationId } = await createSyntheticApplication(db, actor)
    const interview = await createSyntheticInterview(db, actor, applicationId)

    const question = await createQuestion(db, actor, {
      questionMd: 'Synthetic occurrence validation question.',
      occurrence: { interviewId: interview.id },
    })
    expect(question.occurrenceCount).toBe(1)

    await expectAppError(
      addQuestionOccurrence(db, actor, question.id, {
        interviewId: interview.id,
        assessmentId: randomUUID(),
      }),
      400,
      'INVALID_OCCURRENCE_SOURCE',
    )
    await expectAppError(
      addQuestionOccurrence(db, actor, question.id, {}),
      400,
      'INVALID_OCCURRENCE_SOURCE',
    )
    await expectAppError(
      addQuestionOccurrence(db, actor, question.id, {
        companyId: null,
        interviewId: null,
        assessmentId: null,
      }),
      400,
      'INVALID_OCCURRENCE_SOURCE',
    )
    await expectAppError(
      createQuestion(db, actor, {
        questionMd: 'Synthetic conflicting occurrence question.',
        occurrence: {
          interviewId: interview.id,
          assessmentId: randomUUID(),
        },
      }),
      400,
      'INVALID_OCCURRENCE_SOURCE',
    )

    const reread = await getQuestion(db, actor, question.id)
    expect(reread.occurrenceCount).toBe(1)
  })
})

// ============================================================================
// Group 3 — Full MCP agent loop, scopes & remote HTTP defense
// ============================================================================

describe('Phase 3 — MCP agent loop, scopes & remote HTTP defense', () => {
  it('3a. runs the full agent loop with idempotency, append, occurrence and audited soft archive', async () => {
    const { db } = await setupTestContext('mcp-loop')
    const actor = await createUserAndActor(db, {
      displayName: 'MCP Loop Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const { companyId, applicationId } = await createSyntheticApplication(db, actor)
    const interview = await createSyntheticInterview(db, actor, applicationId)
    const resume = await createMarkdownResume(db, actor, {
      title: 'Alex Chen MCP Loop Resume',
      markdownContent:
        '# Alex Chen\n\n## Experience\n\n- Acme Corp synthetic platform work with **42%** throughput.\n',
    })

    const candidateContext = (await invokeRegisteredMcpTool(
      db,
      actor,
      'get_candidate_context',
      {},
    )) as CandidateContextResult
    expect(candidateContext.profile.userId).toBe(actor.userId)
    expect(candidateContext.contextNotes).toEqual([])

    const resumes = (await invokeRegisteredMcpTool(
      db,
      actor,
      'list_resumes',
      {},
    )) as ResumeListResult
    expect(resumes.items.map((item) => item.id)).toEqual([resume.id])

    const prepCreatePayload = {
      scope: 'application',
      applicationId,
      companyId,
      title: 'Acme MCP Loop Prep',
      kind: 'guide',
      contentMd: '# Acme MCP Loop\n\nInitial synthetic content.',
      tags: ['phase3', 'mcp'],
      idempotencyKey: 'phase3-mcp-prep-create',
    }
    const prepCreated = (await invokeRegisteredMcpTool(
      db,
      actor,
      'upsert_prep_material',
      prepCreatePayload,
    )) as PrepMutationResult
    expect(prepCreated).toMatchObject({
      action: 'created',
      scope: 'application',
      version: 1,
      replayed: false,
    })

    const prepReplayed = (await invokeRegisteredMcpTool(
      db,
      actor,
      'upsert_prep_material',
      prepCreatePayload,
    )) as PrepMutationResult
    expect(prepReplayed).toMatchObject({
      id: prepCreated.id,
      action: 'created',
      scope: 'application',
      version: 1,
      replayed: true,
    })

    const prepAppended = (await invokeRegisteredMcpTool(
      db,
      actor,
      'upsert_prep_material',
      {
        prepMaterialId: prepCreated.id,
        expectedVersion: 1,
        writeMode: 'append_section',
        sectionHeading: 'Interview Signals',
        contentMd: '- Synthetic follow-up signal for the Acme loop.',
      },
    )) as PrepMutationResult
    expect(prepAppended).toMatchObject({
      id: prepCreated.id,
      action: 'appended',
      scope: 'application',
      version: 2,
      replayed: false,
    })

    const prepDetail = (await invokeRegisteredMcpTool(
      db,
      actor,
      'get_prep_material',
      { prepMaterialId: prepCreated.id },
    )) as PrepMaterialEnvelope
    expect(prepDetail.material.contentMd).toContain(
      'Initial synthetic content.',
    )
    expect(prepDetail.material.contentMd).toContain('## Interview Signals')
    expect(prepDetail.material.generatedByAgent).toBe(true)
    expect(prepDetail.material.sourceMetaJson.actorAuthType).toBe('pat')

    const questionCreatePayload = {
      questionMd: 'How would you design a synthetic rate limiter for Acme Corp?',
      answerMd: 'Use a token bucket backed by Redis.',
      category: 'system_design',
      tags: ['phase3', 'mcp'],
      difficulty: 'hard',
      mastery: 'learning',
      occurrenceInterviewId: interview.id,
      idempotencyKey: 'phase3-mcp-question-create',
    }
    const questionCreated = (await invokeRegisteredMcpTool(
      db,
      actor,
      'upsert_question',
      questionCreatePayload,
    )) as QuestionMutationResult
    expect(questionCreated).toMatchObject({
      action: 'created',
      occurrenceCount: 1,
      version: 1,
      replayed: false,
    })

    const questionReplayed = (await invokeRegisteredMcpTool(
      db,
      actor,
      'upsert_question',
      questionCreatePayload,
    )) as QuestionMutationResult
    expect(questionReplayed).toMatchObject({
      id: questionCreated.id,
      action: 'created',
      occurrenceCount: 1,
      version: 1,
      replayed: true,
    })

    // Re-submitting the same interview occurrence during an update must dedupe.
    const questionUpdated = (await invokeRegisteredMcpTool(
      db,
      actor,
      'upsert_question',
      {
        questionId: questionCreated.id,
        expectedVersion: 1,
        occurrenceInterviewId: interview.id,
      },
    )) as QuestionMutationResult
    expect(questionUpdated).toMatchObject({
      id: questionCreated.id,
      action: 'updated',
      occurrenceCount: 1,
      version: 2,
      replayed: false,
    })

    const archived = (await invokeRegisteredMcpTool(
      db,
      actor,
      'archive_record',
      {
        entityType: 'prep_material',
        recordId: prepCreated.id,
        reason: 'Synthetic MCP cleanup',
      },
    )) as McpArchiveResult
    expect(archived).toEqual({
      entityType: 'prep_material',
      id: prepCreated.id,
      archived: true,
      version: 3,
    })

    const prepRows = await db
      .select()
      .from(prepMaterials)
      .where(
        and(
          eq(prepMaterials.userId, actor.userId),
          eq(prepMaterials.id, prepCreated.id),
        ),
      )
    expect(prepRows).toHaveLength(1)
    expect(prepRows[0]?.isArchived).toBe(true)
    expect(prepRows[0]?.version).toBe(3)

    const archivedPrep = await getPrepMaterial(db, actor, prepCreated.id)
    expect(archivedPrep.isArchived).toBe(true)

    const archiveAudits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.userId, actor.userId),
          eq(auditLogs.event, 'record.archived'),
        ),
      )
    expect(archiveAudits).toHaveLength(1)
    expect(archiveAudits[0]?.actorType).toBe('pat')
    expect(archiveAudits[0]?.metaJson).toMatchObject({
      entityType: 'prep_material',
      recordId: prepCreated.id,
      reason: 'Synthetic MCP cleanup',
    })
  })

  it('3b. rejects all MCP writes for an mcp:read-only actor', async () => {
    const { db } = await setupTestContext('mcp-readonly')
    const owner = await createUserAndActor(db, {
      displayName: 'MCP Read Only Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const { applicationId } = await createSyntheticApplication(db, owner)
    const prep = await createPrepMaterial(db, owner, {
      scope: 'application',
      applicationId,
      title: 'Acme Read Only Prep',
      contentMd: 'Synthetic read-only prep content.',
    })
    const question = await createQuestion(db, owner, {
      questionMd: 'Synthetic read-only question?',
      mastery: 'learning',
    })

    const readOnlyActor: ActorContext = {
      ...owner,
      authType: 'pat',
      scopes: ['mcp:read'],
    }

    const readable = (await invokeRegisteredMcpTool(
      db,
      readOnlyActor,
      'list_prep_materials',
      {},
    )) as { items: Array<{ id: string }> }
    expect(readable.items.map((item) => item.id)).toEqual([prep.id])

    await expectAppError(
      invokeRegisteredMcpTool(db, readOnlyActor, 'upsert_prep_material', {
        scope: 'application',
        applicationId,
        title: 'Forbidden Prep Write',
        contentMd: 'Synthetic forbidden content.',
      }),
      403,
      'INSUFFICIENT_SCOPE',
    )
    await expectAppError(
      invokeRegisteredMcpTool(db, readOnlyActor, 'upsert_question', {
        questionMd: 'Synthetic forbidden question?',
      }),
      403,
      'INSUFFICIENT_SCOPE',
    )
    await expectAppError(
      invokeRegisteredMcpTool(db, readOnlyActor, 'archive_record', {
        entityType: 'prep_material',
        recordId: prep.id,
      }),
      403,
      'INSUFFICIENT_SCOPE',
    )

    const persistedPrep = await getPrepMaterial(db, owner, prep.id)
    expect(persistedPrep.version).toBe(1)
    expect(persistedPrep.isArchived).toBe(false)
    const persistedQuestion = await getQuestion(db, owner, question.id)
    expect(persistedQuestion.version).toBe(1)
    expect(persistedQuestion.isArchived).toBe(false)
  })

  it('3c. exposes registry tools over Remote HTTP but never ingest_local_file and rejects bad Origin', async () => {
    const { db } = await setupTestContext('mcp-remote')
    const actor = await createUserAndActor(db, {
      displayName: 'Remote MCP Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read'],
    })
    const pat = await createMcpPat(db, actor, {
      name: 'Phase 3 Remote Read Only',
      scopes: ['mcp:read'],
    })

    const response = await mcpPost(buildMcpToolsListRequest(pat.token))
    expect(response.status).toBe(200)
    const payload = (await response.json()) as ToolsListResponse
    const tools = payload.result?.tools ?? []
    const names = tools.map((tool) => tool.name)

    expect(new Set(names)).toEqual(
      new Set(MCP_TOOL_REGISTRY.map((tool) => tool.name)),
    )
    expect(names).toContain('get_candidate_context')
    expect(names).toContain('upsert_prep_material')
    expect(names).toContain('archive_record')
    expect(names).not.toContain('ingest_local_file')

    const forbidden = await mcpPost(
      buildMcpToolsListRequest(pat.token, 'https://evil.example.test'),
    )
    expect(forbidden.status).toBe(403)
    const forbiddenBody = (await forbidden.json()) as JsonErrorEnvelope
    expect(forbiddenBody.error?.code).toBe('FORBIDDEN_ORIGIN')
  })
})

// ============================================================================
// Group 4 — On-demand PDF MCP resources
// ============================================================================

describe('Phase 3 — On-demand PDF MCP resources', () => {
  it('4a. returns byte-identical master and snapshot PDFs via MCP resources', async () => {
    const { db, storage } = await setupTestContext('mcp-pdf-resources')
    const actor = await createUserAndActor(db, {
      displayName: 'PDF Resource Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const { applicationId } = await createSyntheticApplication(db, actor)
    const pdfBytes = buildTextPdf([
      'Alex Chen Synthetic Resume',
      'Acme Corp Backend Engineer TypeScript Node.js PostgreSQL',
      'Improved throughput by 42 percent across 2500+ QPS peak traffic.',
    ])
    expect(pdfBytes.subarray(0, 8).toString('ascii')).toBe('%PDF-1.4')

    const asset = await uploadPdfThroughStorage(
      db,
      storage,
      actor,
      pdfBytes,
      'alex-chen-master.pdf',
    )
    const resume = await createUploadedPdfResume(db, actor, storage, {
      title: 'Alex Chen Master PDF',
      pdfAssetId: asset.id,
      intents: ['Backend Engineer'],
    })
    const snapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      {
        sourceResumeId: resume.id,
        intentSelected: 'Backend Engineer',
      },
    )
    expect(snapshot.currentArtifact).toMatchObject({
      assetId: asset.id,
      artifactOrigin: 'master_uploaded_pdf',
      sha256: asset.sha256,
    })

    const listed = await listResumePdfResources(db, actor)
    const masterUri = `interviewhub://resumes/${resume.id}/pdf`
    expect(listed).toContainEqual({
      uri: masterUri,
      name: 'Alex Chen Master PDF (PDF)',
      description: `Uploaded master PDF resume (${resume.extractionStatus})`,
      mimeType: 'application/pdf',
    })

    const masterResource = await readRegisteredMcpResource(
      db,
      actor,
      masterUri,
      storage,
    )
    expect(masterResource).toMatchObject({
      uri: masterUri,
      mimeType: 'application/pdf',
    })
    const masterBytes = Buffer.from(masterResource.blob, 'base64')
    expect(masterBytes.equals(pdfBytes)).toBe(true)
    expect(sha256Hex(masterBytes)).toBe(asset.sha256)

    const snapshotUri = `interviewhub://snapshots/${snapshot.id}/pdf`
    const snapshotResource = await readRegisteredMcpResource(
      db,
      actor,
      snapshotUri,
      storage,
    )
    expect(snapshotResource).toMatchObject({
      uri: snapshotUri,
      mimeType: 'application/pdf',
    })
    const snapshotBytes = Buffer.from(snapshotResource.blob, 'base64')
    expect(snapshotBytes.equals(pdfBytes)).toBe(true)
    expect(sha256Hex(snapshotBytes)).toBe(asset.sha256)
  })

  it('4b. returns 404 for a Markdown-only resume and a snapshot without a PDF artifact', async () => {
    const { db, storage } = await setupTestContext('mcp-pdf-missing')
    const actor = await createUserAndActor(db, {
      displayName: 'Missing PDF Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const { applicationId } = await createSyntheticApplication(db, actor)
    const resume = await createMarkdownResume(db, actor, {
      title: 'Alex Chen Markdown Only',
      markdownContent:
        '# Alex Chen\n\n## Experience\n\n- Acme Corp synthetic backend work.\n',
    })
    const snapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      { sourceResumeId: resume.id },
    )
    expect(snapshot.currentArtifact).toBeNull()
    expect(snapshot.sourceType).toBe('markdown')

    await expectAppError(
      readRegisteredMcpResource(
        db,
        actor,
        `interviewhub://resumes/${resume.id}/pdf`,
        storage,
      ),
      404,
      'RESUME_PDF_NOT_FOUND',
    )
    await expectAppError(
      readRegisteredMcpResource(
        db,
        actor,
        `interviewhub://snapshots/${snapshot.id}/pdf`,
        storage,
      ),
      404,
      'SNAPSHOT_PDF_NOT_FOUND',
    )
  })

  it('4c. isolates PDF resources across tenants and enforces the mcp:read scope', async () => {
    const { db, storage } = await setupTestContext('mcp-pdf-isolation')
    const owner = await createUserAndActor(db, {
      displayName: 'PDF Isolation Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const otherActor = await createUserAndActor(db, {
      displayName: 'PDF Isolation Member',
      role: 'member',
      email: 'member@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const { applicationId } = await createSyntheticApplication(db, owner)
    const pdfBytes = buildTextPdf(['Alex Chen Synthetic Tenant PDF'])
    const asset = await uploadPdfThroughStorage(
      db,
      storage,
      owner,
      pdfBytes,
      'alex-chen-tenant.pdf',
    )
    const resume = await createUploadedPdfResume(db, owner, storage, {
      title: 'Alex Chen Tenant PDF',
      pdfAssetId: asset.id,
    })
    const snapshot = await bindResumeSnapshotToApplication(
      db,
      owner,
      storage,
      applicationId,
      { sourceResumeId: resume.id },
    )
    const masterUri = `interviewhub://resumes/${resume.id}/pdf`
    const snapshotUri = `interviewhub://snapshots/${snapshot.id}/pdf`

    expect(await listResumePdfResources(db, otherActor)).toEqual([])
    await expectAppError(
      readRegisteredMcpResource(db, otherActor, masterUri, storage),
      404,
      'RESUME_NOT_FOUND',
    )
    await expectAppError(
      readRegisteredMcpResource(db, otherActor, snapshotUri, storage),
      404,
      'SNAPSHOT_NOT_FOUND',
    )

    const writeOnlyActor: ActorContext = {
      ...owner,
      authType: 'pat',
      scopes: ['mcp:write'],
    }
    await expectAppError(
      listResumePdfResources(db, writeOnlyActor),
      403,
      'INSUFFICIENT_SCOPE',
    )
    await expectAppError(
      readRegisteredMcpResource(db, writeOnlyActor, masterUri, storage),
      403,
      'INSUFFICIENT_SCOPE',
    )
    await expectAppError(
      readRegisteredMcpResource(db, writeOnlyActor, snapshotUri, storage),
      403,
      'INSUFFICIENT_SCOPE',
    )

    // The owner still reads the exact bytes after all denied attempts.
    const ownerResource = await readRegisteredMcpResource(
      db,
      owner,
      masterUri,
      storage,
    )
    expect(Buffer.from(ownerResource.blob, 'base64').equals(pdfBytes)).toBe(true)
  })
})

// ============================================================================
// Group 5 — Local stdio ingest allowlist & path security
// ============================================================================

describe('Phase 3 — Local stdio ingest path security', () => {
  it('5a. disables local ingest when LOCAL_INGEST_ALLOWED_DIRS is not configured', async () => {
    const { db, storage } = await setupTestContext('ingest-disabled')
    const actor = await createUserAndActor(db, {
      displayName: 'Local Ingest Owner',
      email: 'owner@example.com',
      authType: 'local-owner',
      scopes: ['mcp:read', 'mcp:write'],
    })

    await expectAppError(
      ingestLocalFileForLocalMcp(db, storage, actor, {
        filePath: path.join(os.tmpdir(), 'ihub-phase3-synthetic.wav'),
        category: 'recording',
      }),
      403,
      'LOCAL_INGEST_DISABLED',
    )
  })

  it('5b. rejects UNC, device, ADS, reserved-name, traversal and sensitive paths before fs access', async () => {
    const { db, storage } = await setupTestContext('ingest-unsafe')
    const actor = await createUserAndActor(db, {
      displayName: 'Unsafe Path Owner',
      email: 'owner@example.com',
      authType: 'local-owner',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const allowDir = await fs.realpath(await createTempDir('ingest-unsafe-allow'))
    process.env.LOCAL_INGEST_ALLOWED_DIRS = allowDir

    const unsafePayloads = [
      String.raw`\\evil.test\share\audio.wav`,
      '//evil.test/share/audio.wav',
      String.raw`\\?\C:\allowed\a.wav`,
      String.raw`\\.\NUL`,
      String.raw`C:\allowed\a.wav:hidden`,
      String.raw`C:\allowed\CON.wav`,
      String.raw`C:\allowed\NUL.pdf`,
      String.raw`C:\allowed\..\secret.pdf`,
      String.raw`C:\allowed\.env`,
      String.raw`C:\allowed\.env.local`,
      String.raw`C:\allowed\.ssh\id_rsa`,
      String.raw`C:\allowed\.git\config`,
    ]

    for (const unsafePath of unsafePayloads) {
      // Pure string gate: no filesystem call is allowed to happen first.
      expectAppErrorSync(
        () => assertSafeLocalIngestPathString(unsafePath),
        403,
        'UNSAFE_LOCAL_PATH',
      )
      // If fs.lstat had run first, an existing allowlist would produce a
      // LOCAL_FILE_NOT_FOUND (404); the pre-fs 403 proves the ordering.
      await expectAppError(
        ingestLocalFileForLocalMcp(db, storage, actor, {
          filePath: unsafePath,
          category: 'recording',
        }),
        403,
        'UNSAFE_LOCAL_PATH',
      )
    }
  })

  it('5c. enforces allowlist containment, blocks IHUB_DATA_DIR, and rejects magic-byte disguises', async () => {
    const { db, storage, dataDir } = await setupTestContext('ingest-allowlist')
    const actor = await createUserAndActor(db, {
      displayName: 'Allowlist Owner',
      email: 'owner@example.com',
      authType: 'local-owner',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const allowDir = await fs.realpath(await createTempDir('ingest-allow'))
    const outsideDir = await fs.realpath(await createTempDir('ingest-outside'))
    process.env.LOCAL_INGEST_ALLOWED_DIRS = allowDir

    const outsideWav = path.join(outsideDir, 'outside.wav')
    await fs.writeFile(outsideWav, buildWavBuffer())
    await expectAppError(
      ingestLocalFileForLocalMcp(db, storage, actor, {
        filePath: outsideWav,
        category: 'recording',
      }),
      403,
      'PATH_OUTSIDE_ALLOWLIST',
    )

    const internalWav = path.join(dataDir, 'internal-synthetic.wav')
    await fs.writeFile(internalWav, buildWavBuffer())
    process.env.LOCAL_INGEST_ALLOWED_DIRS = `${allowDir},${dataDir}`
    await expectAppError(
      ingestLocalFileForLocalMcp(db, storage, actor, {
        filePath: internalWav,
        category: 'recording',
      }),
      403,
      'UNSAFE_LOCAL_PATH',
    )

    const svgBytes = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8',
    )
    const disguisedSvgWav = path.join(allowDir, 'disguised-svg.wav')
    await fs.writeFile(disguisedSvgWav, svgBytes)
    await expectAppError(
      ingestLocalFileForLocalMcp(db, storage, actor, {
        filePath: disguisedSvgWav,
        category: 'recording',
      }),
      400,
      'MAGIC_BYTES_REJECTED',
    )

    const disguisedSvgPdf = path.join(allowDir, 'disguised-svg.pdf')
    await fs.writeFile(disguisedSvgPdf, svgBytes)
    await expectAppError(
      ingestLocalFileForLocalMcp(db, storage, actor, {
        filePath: disguisedSvgPdf,
        category: 'resume_pdf',
      }),
      400,
      'MAGIC_BYTES_REJECTED',
    )

    const disguisedTextPdf = path.join(allowDir, 'disguised-text.pdf')
    await fs.writeFile(
      disguisedTextPdf,
      Buffer.from('Synthetic plain text disguised as a PDF document.', 'utf8'),
    )
    await expectAppError(
      ingestLocalFileForLocalMcp(db, storage, actor, {
        filePath: disguisedTextPdf,
        category: 'resume_pdf',
      }),
      400,
      'MAGIC_BYTES_MISMATCH',
    )

    const rejectedAssets = await db
      .select()
      .from(fileAssets)
      .where(
        and(
          eq(fileAssets.userId, actor.userId),
          eq(fileAssets.uploadStatus, 'rejected'),
        ),
      )
    expect(rejectedAssets.length).toBeGreaterThanOrEqual(3)
  })

  it('5d. imports allowlisted WAV audio and PDF-1.4 files with SHA-256 provenance', async () => {
    const { db, storage } = await setupTestContext('ingest-success')
    const actor = await createUserAndActor(db, {
      displayName: 'Local Import Owner',
      email: 'owner@example.com',
      authType: 'local-owner',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const allowDir = await fs.realpath(await createTempDir('ingest-success-allow'))
    process.env.LOCAL_INGEST_ALLOWED_DIRS = allowDir

    const wavBytes = buildWavBuffer(320)
    const wavPath = path.join(allowDir, 'synthetic-meeting.wav')
    await fs.writeFile(wavPath, wavBytes)

    const wavResult = await ingestLocalFileForLocalMcp(db, storage, actor, {
      filePath: wavPath,
      category: 'recording',
      title: 'Synthetic WAV Meeting',
    })
    expect(wavResult).toMatchObject({
      category: 'recording',
      originalName: 'synthetic-meeting.wav',
      mimeType: 'audio/wav',
      byteSize: wavBytes.byteLength,
      sha256: sha256Hex(wavBytes),
    })
    expect(wavResult.recordingId).toBeTruthy()

    const recordingId = wavResult.recordingId as string
    const recordingRows = await db
      .select()
      .from(recordings)
      .where(
        and(
          eq(recordings.userId, actor.userId),
          eq(recordings.id, recordingId),
        ),
      )
    expect(recordingRows).toHaveLength(1)
    expect(recordingRows[0]).toMatchObject({
      id: recordingId,
      assetId: wavResult.assetId,
      title: 'Synthetic WAV Meeting',
    })
    expect(recordingRows[0]?.sourceMetaJson).toMatchObject({
      ingestedVia: 'local_mcp_ingest',
    })

    const wavAssetRows = await db
      .select()
      .from(fileAssets)
      .where(
        and(
          eq(fileAssets.userId, actor.userId),
          eq(fileAssets.id, wavResult.assetId),
        ),
      )
    expect(wavAssetRows).toHaveLength(1)
    expect(wavAssetRows[0]).toMatchObject({
      category: 'recording',
      uploadStatus: 'ready',
      mimeType: 'audio/wav',
      sha256: sha256Hex(wavBytes),
    })
    expect(wavAssetRows[0]?.storageKey).toContain(
      `assets/users/${actor.userId}/recording/`,
    )

    const pdfBytes = buildTextPdf([
      'Alex Chen Synthesized Resume',
      'Acme Corp Backend Engineer TypeScript Node.js PostgreSQL',
    ])
    const pdfPath = path.join(allowDir, 'synthetic-resume.pdf')
    await fs.writeFile(pdfPath, pdfBytes)

    const pdfResult = await ingestLocalFileForLocalMcp(db, storage, actor, {
      filePath: pdfPath,
      category: 'resume_pdf',
    })
    expect(pdfResult).toMatchObject({
      category: 'resume_pdf',
      originalName: 'synthetic-resume.pdf',
      mimeType: 'application/pdf',
      byteSize: pdfBytes.byteLength,
      sha256: sha256Hex(pdfBytes),
    })
    expect(pdfResult.recordingId).toBeUndefined()

    const pdfAssetRows = await db
      .select()
      .from(fileAssets)
      .where(
        and(
          eq(fileAssets.userId, actor.userId),
          eq(fileAssets.id, pdfResult.assetId),
        ),
      )
    expect(pdfAssetRows).toHaveLength(1)
    expect(pdfAssetRows[0]).toMatchObject({
      category: 'resume_pdf',
      uploadStatus: 'ready',
      mimeType: 'application/pdf',
      sha256: sha256Hex(pdfBytes),
    })
  })
})

// ============================================================================
// Group 6 — Cross-tenant IDOR negative tests
// ============================================================================

describe('Phase 3 — Cross-tenant IDOR isolation', () => {
  it('6a. blocks another tenant from reading/updating/archiving prep or questions and appending occurrences', async () => {
    const { db } = await setupTestContext('idor-prep-question')
    const owner = await createUserAndActor(db, {
      displayName: 'IDOR Owner',
      email: 'owner@example.com',
    })
    const otherActor = await createUserAndActor(db, {
      displayName: 'IDOR Other Tenant',
      role: 'member',
      email: 'member@example.com',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const { companyId, applicationId } = await createSyntheticApplication(db, owner)
    const interview = await createSyntheticInterview(db, owner, applicationId)
    const prep = await createPrepMaterial(db, owner, {
      scope: 'application',
      applicationId,
      title: 'Acme Owner Private Prep',
      contentMd: 'Synthetic private prep content.',
    })
    const question = await createQuestion(db, owner, {
      questionMd: 'Synthetic owner-only question?',
      occurrence: { interviewId: interview.id },
    })

    await expectAppError(
      getPrepMaterial(db, otherActor, prep.id),
      404,
      'PREP_MATERIAL_NOT_FOUND',
    )
    await expectAppError(
      updatePrepMaterial(db, otherActor, prep.id, {
        expectedVersion: 1,
        title: 'Cross Tenant Hijack',
      }),
      404,
      'PREP_MATERIAL_NOT_FOUND',
    )
    await expectAppError(
      archivePrepMaterial(db, otherActor, prep.id),
      404,
      'PREP_MATERIAL_NOT_FOUND',
    )

    await expectAppError(
      getQuestion(db, otherActor, question.id),
      404,
      'QUESTION_NOT_FOUND',
    )
    await expectAppError(
      updateQuestion(db, otherActor, question.id, {
        expectedVersion: 1,
        questionMd: 'Cross tenant question hijack?',
      }),
      404,
      'QUESTION_NOT_FOUND',
    )
    await expectAppError(
      archiveQuestion(db, otherActor, question.id),
      404,
      'QUESTION_NOT_FOUND',
    )
    await expectAppError(
      addQuestionOccurrence(db, otherActor, question.id, {
        companyId,
        occurredAt: '2025-03-01T00:00:00.000Z',
      }),
      404,
      'QUESTION_NOT_FOUND',
    )

    expect((await listPrepMaterials(db, otherActor)).items).toEqual([])
    expect((await searchQuestions(db, otherActor)).items).toEqual([])

    const ownerPrep = await getPrepMaterial(db, owner, prep.id)
    expect(ownerPrep).toMatchObject({
      id: prep.id,
      title: 'Acme Owner Private Prep',
      version: 1,
      isArchived: false,
    })
    const ownerQuestion = await getQuestion(db, owner, question.id)
    expect(ownerQuestion).toMatchObject({
      id: question.id,
      version: 1,
      isArchived: false,
      occurrenceCount: 1,
    })
  })

  it('6b. rejects archive_record for every owner entity type when invoked by another tenant', async () => {
    const { db, storage } = await setupTestContext('idor-archive')
    const owner = await createUserAndActor(db, {
      displayName: 'Archive IDOR Owner',
      email: 'owner@example.com',
    })
    const otherActor = await createUserAndActor(db, {
      displayName: 'Archive IDOR Other Tenant',
      role: 'member',
      email: 'member@example.com',
      scopes: ['mcp:read', 'mcp:write'],
    })

    const { companyId, applicationId } = await createSyntheticApplication(db, owner)
    const communication = await createCommunication(db, owner, applicationId, {
      channel: 'email',
      contactName: 'Alex Chen',
      summaryMd: 'Synthetic communication log for IDOR coverage.',
    })
    const assessment = await createAssessment(db, owner, applicationId, {
      kind: 'online_test',
      platform: 'Synthetic Platform',
      promptMd: 'Synthetic assessment prompt.',
    })
    const interview = await createSyntheticInterview(db, owner, applicationId)
    const resume = await createMarkdownResume(db, owner, {
      title: 'Alex Chen IDOR Resume',
      markdownContent:
        '# Alex Chen\n\n## Experience\n\n- Acme Corp synthetic backend work.\n',
    })
    const wavAsset = await uploadBytesThroughStorage(db, storage, owner, {
      category: 'recording',
      originalName: 'idor-recording.wav',
      mimeType: 'audio/wav',
      bytes: buildWavBuffer(),
    })
    const recording = await createRecording(db, owner, {
      assetId: wavAsset.id,
      title: 'Synthetic IDOR Recording',
    })
    const note = await createAiContextNote(db, owner, {
      title: 'Synthetic IDOR Context Note',
      category: 'other',
      contentMd: 'Synthetic context note content.',
      visibleToAgent: true,
    })
    const prep = await createPrepMaterial(db, owner, {
      scope: 'application',
      applicationId,
      title: 'Acme IDOR Archive Prep',
      contentMd: 'Synthetic archive prep content.',
    })
    const question = await createQuestion(db, owner, {
      questionMd: 'Synthetic IDOR archive question?',
      occurrence: { interviewId: interview.id },
    })

    const targets: Record<ArchivableEntityType, string> = {
      company: companyId,
      application: applicationId,
      communication: communication.id,
      assessment: assessment.id,
      interview: interview.id,
      recording: recording.id,
      resume: resume.id,
      ai_context_note: note.id,
      prep_material: prep.id,
      question: question.id,
    }

    for (const entityType of ARCHIVABLE_ENTITY_TYPES) {
      await expectAppError(
        invokeRegisteredMcpTool(db, otherActor, 'archive_record', {
          entityType,
          recordId: targets[entityType],
          reason: 'Cross tenant archive attempt',
        }),
        404,
        'RECORD_NOT_FOUND',
      )
    }

    // Same router behavior through the service layer must also be denied.
    await expectAppError(
      archiveRecordByEntity(db, otherActor, 'prep_material', prep.id),
      404,
      'RECORD_NOT_FOUND',
    )

    const ownerPrep = await getPrepMaterial(db, owner, prep.id)
    expect(ownerPrep.isArchived).toBe(false)
    expect(ownerPrep.version).toBe(1)
    const ownerQuestion = await getQuestion(db, owner, question.id)
    expect(ownerQuestion.isArchived).toBe(false)
    expect(ownerQuestion.version).toBe(1)
    expect(ownerQuestion.occurrenceCount).toBe(1)

    const maliciousAudits = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.userId, otherActor.userId))
    expect(maliciousAudits).toHaveLength(0)
    const archiveAudits = await db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.event, 'record.archived'))
    expect(archiveAudits).toHaveLength(0)
  })
})
