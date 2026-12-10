import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { GET as exportHtmlGet } from '@/app/api/resumes/[id]/export-html/route'
import { GET as printHtmlGet } from '@/app/api/resumes/[id]/print/route'
import { GET as snapshotHtmlGet } from '@/app/api/snapshots/[id]/html/route'
import { resetAppEnvCacheForTest } from '@/config/env'
import { closeDb, getDb, type AppDb } from '@/db/client'
import {
  fileAssets,
  resumeSnapshotArtifacts,
  resumeSnapshots,
  users,
} from '@/db/schema'
import { AppError } from '@/lib/errors'
import { createApplication, createCompany } from '@/modules/applications/service'
import { ensurePrimaryOwner } from '@/modules/auth/service'
import { ALL_WEB_SCOPES, type ActorContext } from '@/modules/auth/types'
import { invokeRegisteredMcpTool } from '@/modules/mcp/registry'
import { sanitizeAndScopeCss } from '@/modules/resumes/css-sanitizer'
import {
  extractIntentsFromMarkdown,
  isMetricHighlightText,
  parseInlineMarkdown,
  parseResumeMarkdown,
  sanitizeLinkHref,
  splitHeadingSegments,
  splitIntentsList,
} from '@/modules/resumes/parser'
import {
  classifyPdfExtractionQuality,
  extractPdfResumeText,
} from '@/modules/resumes/pdf-extract'
import { renderStandaloneResumeHtml } from '@/modules/resumes/renderer'
import {
  attachSnapshotArtifact,
  bindResumeSnapshotToApplication,
  createMarkdownResume,
  createResumeTheme,
  createUploadedPdfResume,
  deleteResume,
  deleteResumeTheme,
  getResume,
  getResumeSnapshot,
  getResumeTheme,
  listApplicationSnapshots,
  listResumeThemes,
  listResumes,
  reExtractUploadedPdfResume,
  setSnapshotArtifactVerification,
  updateResume,
  updateResumeTheme,
} from '@/modules/resumes/service'
import { BUILTIN_THEME_PRESETS } from '@/modules/resumes/themes'
import { LocalStorageAdapter } from '@/modules/storage'
import { completeAssetUpload, presignAssetUpload } from '@/modules/storage/assets'
import { buildPermanentAssetKey } from '@/modules/storage/keys'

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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `daydock-phase2-${prefix}-`))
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

const STANDALONE_CSP_META =
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none';" />`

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

async function ensurePrimaryOwnerActor(db: AppDb): Promise<ActorContext> {
  const owner = await ensurePrimaryOwner(db)
  return {
    userId: owner.id,
    email: owner.email,
    displayName: owner.displayName,
    role: owner.role,
    authType: 'local-owner',
    scopes: [...ALL_WEB_SCOPES],
  }
}

async function createSyntheticApplication(
  db: AppDb,
  actor: ActorContext,
): Promise<{ companyId: string; applicationId: string }> {
  const company = await createCompany(db, actor, {
    name: 'Acme Corp',
    industry: 'Synthetic Software',
  })
  const application = await createApplication(db, actor, {
    companyId: company.id,
    roleTitle: 'Backend Engineer',
    status: 'applied',
    channel: 'synthetic-referral',
  })
  return { companyId: company.id, applicationId: application.id }
}

interface SeededPdfAsset {
  id: string
  sha256: string
  storageKey: string
}

async function seedReadyPdfAsset(
  db: AppDb,
  userId: string,
  category: 'resume_pdf' | 'snapshot_pdf',
  originalName: string,
): Promise<SeededPdfAsset> {
  const id = randomUUID()
  const sha256 = randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64)
  const storageKey = buildPermanentAssetKey(userId, category, id, 'pdf')
  await db.insert(fileAssets).values({
    id,
    userId,
    category,
    storageKey,
    originalName,
    mimeType: 'application/pdf',
    byteSize: 1024,
    sha256,
    uploadStatus: 'ready',
  })
  return { id, sha256, storageKey }
}

async function uploadPdfThroughStorage(
  db: AppDb,
  storage: LocalStorageAdapter,
  actor: ActorContext,
  pdfBytes: Buffer,
  originalName = 'alex-chen-synthetic.pdf',
): Promise<typeof fileAssets.$inferSelect> {
  const presign = await presignAssetUpload(db, storage, actor, {
    category: 'resume_pdf',
    originalName,
    mimeType: 'application/pdf',
    byteSize: pdfBytes.byteLength,
  })
  await storage.putBuffer(presign.storageKey, pdfBytes, 'application/pdf')
  return completeAssetUpload(db, storage, actor, presign.assetId)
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

function escapePdfText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[^\x20-\x7e]/g, '?')
}

/**
 * Builds a minimal, structurally valid single-page PDF-1.4 document whose
 * content stream contains real extractable ASCII text (used to exercise unpdf).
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

const LONG_PDF_LINES = [
  'Acme Corp Backend Engineer 2024 - 2025',
  'Built a distributed platform with TypeScript Node.js PostgreSQL Redis Kubernetes.',
  'Improved throughput by 42 percent and reduced latency to 50ms across 2500+ QPS peak traffic.',
  'Led a team of 6 engineers and delivered 12 services with 99.95 percent availability.',
]

const SHORT_PDF_LINES = [
  'Acme Corp Backend Engineer TypeScript Node.js PostgreSQL Redis',
]

const SNAPSHOT_MARKDOWN = `---
name: Alex Chen
intents: Backend Engineer，Platform Engineer
---
# Alex Chen

## Experience

### Acme Corp ｜ Senior Backend Engineer ｜ 2024.06 - 2025.09
技术栈：TypeScript ｜ [项目](https://example.test/project)
- 提升 **42%** 吞吐，峰值 **2500+ QPS**
`

// ============================================================================
// Group 1 — Markdown parser, metric highlights & zero-script XSS defense
// ============================================================================

describe('Phase 2 — Markdown parser, metric highlights & XSS defense', () => {
  it('1a. dispatches intents, splits full-width headings with escapes, and counts TODOs', () => {
    const markdown = `---
name: Alex Chen
email: owner@example.com
github: https://github.example.test/alex
website: https://example.test
location: Example City
education: Example University
intents: Backend Engineer，Platform Engineer、SRE / Infra | Data，Backend Engineer
---
# Alex Chen

## Experience

### Acme Corp \\| Core ｜ Senior Backend Engineer ｜ 2024.06 - 2025.09
技术栈：TypeScript ｜ Node.js ｜ [项目](https://example.test/project)
项目背景：为 Acme Corp 构建合成测试平台
- 提升 **42%** 吞吐，峰值 **2500+ QPS**，性能达 **3.2倍**，延迟 **50ms**
- 版本 **v2.0**，发布 **2025**，周期 **2024-2025**
- {{TODO:补充真实占位指标}} 与 {{TODO:补充团队规模}}
`

    const doc = parseResumeMarkdown(markdown)

    expect(doc.displayName).toBe('Alex Chen')
    expect(doc.frontmatter.intents).toEqual([
      'Backend Engineer',
      'Platform Engineer',
      'SRE',
      'Infra',
      'Data',
    ])
    expect(doc.frontmatter.extra).toEqual({})
    expect(doc.selectedIntent).toBe('Backend Engineer')
    expect(doc.todoCount).toBe(2)

    expect(
      splitIntentsList(
        'Backend Engineer，Platform Engineer、SRE / Infra | Data，Backend Engineer',
      ),
    ).toEqual(['Backend Engineer', 'Platform Engineer', 'SRE', 'Infra', 'Data'])
    expect(
      extractIntentsFromMarkdown('---\nintent: Frontend Engineer｜Backend Engineer\n---\n# Alex Chen'),
    ).toEqual(['Frontend Engineer', 'Backend Engineer'])
    expect(
      splitHeadingSegments(
        'Acme Corp \\| Core ｜ Senior Backend Engineer ｜ 2024.06 - 2025.09',
      ),
    ).toEqual({
      title: 'Acme Corp | Core',
      subtitle: 'Senior Backend Engineer',
      period: '2024.06 - 2025.09',
    })

    const section = doc.sections.find((item) => item.title === 'Experience')
    const entry = section?.entries[0]
    expect(entry).toMatchObject({
      kind: 'entry',
      title: 'Acme Corp | Core',
      subtitle: 'Senior Backend Engineer',
      period: '2024.06 - 2025.09',
    })

    const techLink = entry?.techLine?.find((node) => node.type === 'link')
    expect(techLink).toMatchObject({
      type: 'link',
      label: '项目',
      href: 'https://example.test/project',
    })

    const mutedBlock = entry?.children.find((block) => block.kind === 'muted_bg')
    expect(mutedBlock?.kind).toBe('muted_bg')
    if (!mutedBlock || mutedBlock.kind !== 'muted_bg') {
      throw new Error('Expected a muted background block from 项目背景：')
    }
    expect(mutedBlock.nodes[0]).toMatchObject({
      type: 'text',
      text: '项目背景：为 Acme Corp 构建合成测试平台',
    })

    const bulletsBlock = entry?.children.find((block) => block.kind === 'bullets')
    if (!bulletsBlock || bulletsBlock.kind !== 'bullets') {
      throw new Error('Expected bullet blocks')
    }
    const allNodes = bulletsBlock.items.flat()
    expect(allNodes.filter((node) => node.type === 'todo').map((node) => node.text)).toEqual([
      '补充真实占位指标',
      '补充团队规模',
    ])
    const strongNodes = allNodes.filter((node) => node.type === 'strong')
    expect(strongNodes.map((node) => node.text)).toEqual([
      '42%',
      '2500+ QPS',
      '3.2倍',
      '50ms',
      'v2.0',
      '2025',
      '2024-2025',
    ])
    expect(strongNodes.map((node) => node.isMetricHighlight)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
    ])

    const rendered = renderStandaloneResumeHtml(markdown)
    expect(rendered.html).toContain('<p class="resume-tech-line">')
    expect(rendered.html).toContain('<p class="resume-muted-bg">')
    expect(rendered.html).toContain('href="https://example.test/project"')
    expect(rendered.html).toContain('class="todo-badge"')
  })

  it('1b. highlights quantitative metrics while explicitly excluding versions and years', () => {
    for (const metric of [
      '42%',
      '2500+ QPS',
      '3.2倍',
      '50ms',
      'Top 5%',
      '99.95%',
    ]) {
      expect(isMetricHighlightText(metric), metric).toBe(true)
    }

    for (const nonMetric of [
      'v2.0',
      'V1.2.3',
      '2025',
      '2024-2025',
      'HTTP/2',
      'ES6',
    ]) {
      expect(isMetricHighlightText(nonMetric), nonMetric).toBe(false)
    }

    const nodes = parseInlineMarkdown(
      '**42%** 提升，**v2.0** 发布，**2025** 归档',
      { count: 0 },
    )
    const strongNodes = nodes.filter((node) => node.type === 'strong')
    expect(strongNodes).toMatchObject([
      { text: '42%', isMetricHighlight: true },
      { text: 'v2.0', isMetricHighlight: false },
      { text: '2025', isMetricHighlight: false },
    ])

    const rendered = renderStandaloneResumeHtml(
      '# Alex Chen\n\n## Experience\n\n- 提升 **42%**，版本 **v2.0**',
    )
    expect(rendered.html).toContain(
      '<strong class="metric-highlight">42%</strong>',
    )
    expect(rendered.html).toContain('<strong>v2.0</strong>')
  })

  it('1c. escapes or strips every XSS payload and emits the zero-script CSP meta tag', () => {
    const markdown = `# Alex Chen

## Projects

### Acme Corp ｜ <script>alert(1)</script>
- <script>alert(1)</script>
- <img src=x onerror=alert(1)>
- [click](javascript:alert(1))
- [x](data:text/html,<script>alert(1)</script>)
- [safe](https://example.test/profile)
`

    const { html } = renderStandaloneResumeHtml(markdown)

    expect(html).toContain(STANDALONE_CSP_META)
    expect(html.includes('<script')).toBe(false)
    expect(html.includes('<img')).toBe(false)
    expect(/<[^>]+\sonerror=/i.test(html)).toBe(false)
    expect(/href="javascript:/i.test(html)).toBe(false)
    expect(/href="data:/i.test(html)).toBe(false)

    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')

    expect(sanitizeLinkHref('javascript:alert(1)')).toBeNull()
    expect(sanitizeLinkHref('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(sanitizeLinkHref('https://example.test/profile')).toBe(
      'https://example.test/profile',
    )

    const anchors = html.match(/<a /g) ?? []
    expect(anchors).toHaveLength(1)
    expect(html).toContain('href="https://example.test/profile"')
  })
})

// ============================================================================
// Group 2 — css-tree scoped CSS security & theme CRUD
// ============================================================================

describe('Phase 2 — Scoped CSS security & theme CRUD', () => {
  it('2a. scopes valid CSS to .resume-page and rewrites body/root selectors', () => {
    const result = sanitizeAndScopeCss(
      'h2 { color: #111111; }\nbody { margin: 0; }',
    )
    expect(result.css).toBe(
      '.resume-page h2{color:#111111}.resume-page{margin:0}',
    )
    expect(result.ruleCount).toBe(2)

    const selectors = sanitizeAndScopeCss(
      'p, h2 { color: #111111; }\n.resume-page h3 { color: #222222; }',
    )
    expect(selectors.css).toContain('.resume-page p,.resume-page h2')
    expect(selectors.css).not.toContain('.resume-page.resume-page')
    expect(sanitizeAndScopeCss('')).toEqual({ css: '', ruleCount: 0 })
  })

  it('2b. rejects url(), image-set(), @import, @font-face, expression(), behavior and style breakout', () => {
    const attacks: string[] = [
      'a { background: url(https://evil.test/x.png); }',
      'a { background: image-set("https://evil.test/x.png" 1x); }',
      '@import url(https://evil.test/x.css);',
      '@font-face { font-family: Evil; src: url(https://evil.test/x.woff2); }',
      'a { width: expression(alert(1)); }',
      'a { behavior: url(https://evil.test/x.htc); }',
      'a { background-image: linear-gradient(red, blue); }',
      '</style><script>alert(1)</script>',
      // Red-Team P1-1 & P1-2 regression payloads: CSS escapes, custom properties, sibling combinator scope escape
      'div { --u: \\75 rl("\\68 ttps\\3a \\2f \\2f evil.test/leak"); background-color: var(--u); }',
      'div { background-\\69mage: \\75 rl("/api/resumes"); }',
      'div { --custom-var: #fff; }',
      '.resume-page + * { display: none; }',
      '.resume-page ~ div { color: red; }',
      'body + div { color: red; }',
    ]

    for (const css of attacks) {
      expectAppErrorSync(
        () => sanitizeAndScopeCss(css),
        400,
        'UNSAFE_SCOPED_CSS',
      )
    }

    // Nested CSS syntax is rejected at AST parse time
    expectAppErrorSync(
      () => sanitizeAndScopeCss('.resume-page { h2 { color: red; } }'),
      400,
      'INVALID_SCOPED_CSS',
    )
  })

  it('2c. initializes exactly three built-in themes idempotently and forbids edits/deletes', async () => {
    const { db } = await setupTestContext('themes-builtin')
    const actor = await createUserAndActor(db, {
      displayName: 'Theme Owner',
      email: 'owner@example.com',
    })

    const first = await listResumeThemes(db, actor)
    expect(first).toHaveLength(3)
    expect(first.map((theme) => theme.name).sort()).toEqual(
      BUILTIN_THEME_PRESETS.map((preset) => preset.name).sort(),
    )
    expect(first.every((theme) => theme.isBuiltin)).toBe(true)

    const second = await listResumeThemes(db, actor)
    expect(second.map((theme) => theme.id).sort()).toEqual(
      first.map((theme) => theme.id).sort(),
    )
    expect(second).toHaveLength(3)

    const builtin = first[0]
    if (!builtin) throw new Error('Expected a built-in theme')
    expect(await getResumeTheme(db, actor, builtin.id)).toMatchObject({
      id: builtin.id,
      isBuiltin: true,
      version: 1,
    })

    await expectAppError(
      updateResumeTheme(db, actor, builtin.id, {
        expectedVersion: builtin.version,
        name: 'Hijacked Builtin',
      }),
      403,
      'BUILTIN_THEME_READONLY',
    )
    await expectAppError(
      deleteResumeTheme(db, actor, builtin.id),
      403,
      'BUILTIN_THEME_READONLY',
    )
  })

  it('2d. supports optimistic custom theme updates and blocks deletion while referenced', async () => {
    const { db } = await setupTestContext('themes-custom')
    const actor = await createUserAndActor(db, {
      displayName: 'Theme Owner',
      email: 'owner@example.com',
    })

    const custom = await createResumeTheme(db, actor, {
      name: 'Synthetic Accent Theme',
      layoutVariant: 'modern-accent',
      tokensJson: { accentColor: '#334455' },
      scopedCss: 'h2 { color: #111111; }',
    })
    expect(custom.isBuiltin).toBe(false)
    expect(custom.version).toBe(1)
    expect(custom.scopedCss).toBe('.resume-page h2{color:#111111}')

    const updated = await updateResumeTheme(db, actor, custom.id, {
      expectedVersion: 1,
      name: 'Synthetic Accent Theme v2',
      tokensJson: { ...custom.tokens, accentColor: '#556677' },
      scopedCss: 'p { color: #222222; }',
    })
    expect(updated).toMatchObject({
      id: custom.id,
      name: 'Synthetic Accent Theme v2',
      version: 2,
    })
    expect(updated.scopedCss).toBe('.resume-page p{color:#222222}')
    expect(updated.tokens.accentColor).toBe('#556677')

    await expectAppError(
      updateResumeTheme(db, actor, custom.id, {
        expectedVersion: 1,
        name: 'Stale Theme Update',
      }),
      409,
      'VERSION_CONFLICT',
    )

    const resume = await createMarkdownResume(db, actor, {
      title: 'Synthetic Theme Resume',
      markdownContent: '# Alex Chen',
      themeId: custom.id,
    })
    expect(resume.theme?.id).toBe(custom.id)

    await expectAppError(
      deleteResumeTheme(db, actor, custom.id),
      409,
      'THEME_IN_USE',
    )

    await deleteResume(db, actor, resume.id)
    expect(await deleteResumeTheme(db, actor, custom.id)).toEqual({
      deleted: true,
      id: custom.id,
    })
  })
})

// ============================================================================
// Group 3 — Uploaded PDF safety, unpdf extraction grading & manual override
// ============================================================================

describe('Phase 2 — PDF upload safety, extraction & manual override', () => {
  it('3a. rejects SVG MIME types and HTML/SVG content masquerading as PDFs', async () => {
    const { db, storage } = await setupTestContext('pdf-reject')
    const actor = await createUserAndActor(db, {
      displayName: 'PDF Owner',
      email: 'owner@example.com',
    })

    await expectAppError(
      presignAssetUpload(db, storage, actor, {
        category: 'resume_pdf',
        originalName: 'malicious.svg',
        mimeType: 'image/svg+xml',
        byteSize: 64,
      }),
      400,
      'DISALLOWED_MIME_TYPE',
    )
    await expectAppError(
      presignAssetUpload(db, storage, actor, {
        category: 'resume_pdf',
        originalName: 'malicious.html',
        mimeType: 'text/html',
        byteSize: 64,
      }),
      400,
      'DISALLOWED_MIME_TYPE',
    )

    const htmlBytes = Buffer.from(
      '<!doctype html><html><body><script>alert(1)</script></body></html>',
      'utf8',
    )
    const htmlPresign = await presignAssetUpload(db, storage, actor, {
      category: 'resume_pdf',
      originalName: 'disguised.pdf',
      mimeType: 'application/pdf',
      byteSize: htmlBytes.byteLength,
    })
    await storage.putBuffer(htmlPresign.storageKey, htmlBytes, 'application/pdf')
    await expectAppError(
      completeAssetUpload(db, storage, actor, htmlPresign.assetId),
      400,
      'MAGIC_BYTES_REJECTED',
    )
    const rejectedHtml = await db
      .select()
      .from(fileAssets)
      .where(eq(fileAssets.id, htmlPresign.assetId))
    expect(rejectedHtml[0]).toMatchObject({
      uploadStatus: 'rejected',
      sha256: null,
    })
    expect((await storage.headObject(htmlPresign.storageKey)).exists).toBe(false)

    const svgBytes = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      'utf8',
    )
    const svgPresign = await presignAssetUpload(db, storage, actor, {
      category: 'snapshot_pdf',
      originalName: 'disguised-svg.pdf',
      mimeType: 'application/pdf',
      byteSize: svgBytes.byteLength,
    })
    await storage.putBuffer(svgPresign.storageKey, svgBytes, 'application/pdf')
    await expectAppError(
      completeAssetUpload(db, storage, actor, svgPresign.assetId),
      400,
      'MAGIC_BYTES_REJECTED',
    )
    const rejectedSvg = await db
      .select()
      .from(fileAssets)
      .where(eq(fileAssets.id, svgPresign.assetId))
    expect(rejectedSvg[0]?.uploadStatus).toBe('rejected')
    expect((await storage.headObject(svgPresign.storageKey)).exists).toBe(false)
  })

  it('3b. runs presign → staging → complete → createUploadedPdfResume through real unpdf extraction', async () => {
    const { db, storage } = await setupTestContext('pdf-chain')
    const actor = await createUserAndActor(db, {
      displayName: 'PDF Owner',
      email: 'owner@example.com',
    })
    const pdfBytes = buildTextPdf(LONG_PDF_LINES)
    const presign = await presignAssetUpload(db, storage, actor, {
      category: 'resume_pdf',
      originalName: 'alex-chen-synthetic.pdf',
      mimeType: 'application/pdf',
      byteSize: pdfBytes.byteLength,
    })
    expect(presign.upload.headers['Content-Type']).toBe('application/pdf')
    expect(presign.upload.headers['Content-Length']).toBe(
      String(pdfBytes.byteLength),
    )
    await storage.putBuffer(presign.storageKey, pdfBytes, 'application/pdf')
    const ready = await completeAssetUpload(db, storage, actor, presign.assetId)
    expect(ready.uploadStatus).toBe('ready')
    expect(ready.mimeType).toBe('application/pdf')
    expect(ready.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(ready.storageKey.startsWith(`assets/users/${actor.userId}/resume_pdf/`)).toBe(
      true,
    )

    const resume = await createUploadedPdfResume(db, actor, storage, {
      title: 'Alex Chen — Uploaded PDF',
      pdfAssetId: ready.id,
      intents: ['Backend Engineer'],
    })

    expect(resume.sourceType).toBe('uploaded_pdf')
    expect(resume.markdownContent).toBeNull()
    expect(resume.themeId).toBeNull()
    expect(resume.pdfAsset?.id).toBe(ready.id)
    expect(resume.extractionStatus).toBe('ok')
    expect(resume.textSource).toBe('extracted')
    expect(resume.aiExtractionWarning).toBeNull()
    expect(resume.extractedText).toContain('Acme Corp Backend Engineer')
    expect(resume.extractedText).toContain('2500+ QPS')
    expect(resume.extractedText).toContain('99.95 percent availability')
  })

  it('3c. grades ok / low_text_warning / empty_or_scanned / high-garbled extraction quality', () => {
    const longText = LONG_PDF_LINES.join(' ')
    const ok = classifyPdfExtractionQuality([longText])
    expect(ok.extractionStatus).toBe('ok')
    expect(ok.totalPages).toBe(1)
    expect(ok.emptyPages).toBe(0)
    expect(ok.nonWhitespaceChars).toBeGreaterThanOrEqual(180)
    expect(ok.garbledRatio).toBe(0)

    const low = classifyPdfExtractionQuality([SHORT_PDF_LINES[0]!])
    expect(low.extractionStatus).toBe('low_text_warning')
    expect(low.nonWhitespaceChars).toBeGreaterThanOrEqual(40)
    expect(low.nonWhitespaceChars).toBeLessThan(180)

    const halfEmpty = classifyPdfExtractionQuality([longText, ''])
    expect(halfEmpty.totalPages).toBe(2)
    expect(halfEmpty.emptyPages).toBe(1)
    expect(halfEmpty.extractionStatus).toBe('low_text_warning')

    expect(classifyPdfExtractionQuality([])).toMatchObject({
      totalPages: 0,
      nonWhitespaceChars: 0,
      extractionStatus: 'empty_or_scanned',
    })
    expect(classifyPdfExtractionQuality(['   ', '\n', 'short']).extractionStatus).toBe(
      'empty_or_scanned',
    )

    const garbled = classifyPdfExtractionQuality([
      'AcmeCorp'.repeat(30) + '\uFFFD'.repeat(30),
    ])
    expect(garbled.garbledRatio).toBeGreaterThanOrEqual(0.08)
    expect(garbled.extractionStatus).toBe('low_text_warning')
  })

  it('3d. returns extractionStatus=failed for malformed PDF bytes', async () => {
    const result = await extractPdfResumeText(
      new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00]),
    )
    expect(result).toEqual({
      text: '',
      totalPages: 0,
      nonWhitespaceChars: 0,
      emptyPages: 0,
      garbledRatio: 0,
      extractionStatus: 'failed',
      textSource: 'extracted',
    })
  })

  it('3e. applies manual override without changing extractionStatus and can re-extract', async () => {
    const { db, storage } = await setupTestContext('pdf-override')
    const actor = await createUserAndActor(db, {
      displayName: 'PDF Owner',
      email: 'owner@example.com',
    })
    const asset = await uploadPdfThroughStorage(
      db,
      storage,
      actor,
      buildTextPdf(SHORT_PDF_LINES),
      'alex-chen-short.pdf',
    )
    const resume = await createUploadedPdfResume(db, actor, storage, {
      title: 'Alex Chen — Short Uploaded PDF',
      pdfAssetId: asset.id,
      intents: ['Backend Engineer'],
    })
    expect(resume.extractionStatus).toBe('low_text_warning')
    expect(resume.textSource).toBe('extracted')

    const manualText =
      'Manual synthetic correction for Alex Chen at Acme Corp; placeholder text only.'
    const overridden = await updateResume(db, actor, resume.id, {
      expectedVersion: resume.version,
      manualTextOverride: manualText,
    })
    expect(overridden.textSource).toBe('manual_override')
    expect(overridden.extractedText).toBe(manualText)
    expect(overridden.extractionStatus).toBe('low_text_warning')

    const reextracted = await reExtractUploadedPdfResume(
      db,
      actor,
      storage,
      resume.id,
      overridden.version,
    )
    expect(reextracted.textSource).toBe('extracted')
    expect(reextracted.extractionStatus).toBe('low_text_warning')
    expect(reextracted.extractedText).toContain(
      'Acme Corp Backend Engineer TypeScript',
    )
  })
})

// ============================================================================
// Group 4 — Immutable submitted snapshots & artifact separation
// ============================================================================

describe('Phase 2 — Immutable snapshots, artifacts & master deletion isolation', () => {
  it('4a. freezes Markdown, theme, HTML and extracted text when binding to an application', async () => {
    const { db, storage } = await setupTestContext('snapshot-freeze')
    const actor = await createUserAndActor(db, {
      displayName: 'Snapshot Owner',
      email: 'owner@example.com',
    })
    const { applicationId } = await createSyntheticApplication(db, actor)
    const resume = await createMarkdownResume(db, actor, {
      title: 'Alex Chen Resume',
      markdownContent: SNAPSHOT_MARKDOWN,
    })

    const snapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      {
        sourceResumeId: resume.id,
        intentSelected: 'Platform Engineer',
      },
    )

    expect(snapshot).toMatchObject({
      applicationId,
      sourceResumeId: resume.id,
      sourceType: 'markdown',
      label: 'Alex Chen Resume',
      intentSelected: 'Platform Engineer',
      isActive: true,
      correctionReason: null,
      extractionStatus: 'ok',
      textSource: 'extracted',
      supersedesSnapshotId: null,
    })
    expect(snapshot.markdownSnapshot).toBe(SNAPSHOT_MARKDOWN)
    expect(snapshot.htmlSnapshot).toContain(STANDALONE_CSP_META)
    expect(snapshot.htmlSnapshot).toContain(
      '<span class="resume-intent">Platform Engineer</span>',
    )
    expect(snapshot.extractedTextSnapshot).toContain(
      '求职意向: Backend Engineer / Platform Engineer',
    )
    expect(snapshot.extractedTextSnapshot).toContain('2500+ QPS')
    expect(snapshot.artifacts).toEqual([])
    expect(snapshot.currentArtifact).toBeNull()

    const themeSnapshot = snapshot.themeSnapshotJson as {
      themeId: string
      name: string
      layoutVariant: string
      tokens: Record<string, unknown>
      scopedCss: string | null
    } | null
    expect(themeSnapshot).not.toBeNull()
    expect(themeSnapshot?.themeId).toBe(resume.themeId)
    expect(themeSnapshot?.name).toBe(resume.theme?.name)
    expect(themeSnapshot?.layoutVariant).toBe('classic-clean')
    expect(themeSnapshot?.tokens).toMatchObject({
      layoutVariant: 'classic-clean',
      primaryColor: '#111827',
    })
    expect(themeSnapshot?.scopedCss).toBeNull()
  })

  it('4b. keeps frozen snapshots byte-identical after master edit and hard delete (SET NULL)', async () => {
    const { db, storage } = await setupTestContext('snapshot-master-delete')
    const actor = await createUserAndActor(db, {
      displayName: 'Snapshot Owner',
      email: 'owner@example.com',
    })
    const { applicationId } = await createSyntheticApplication(db, actor)
    const resume = await createMarkdownResume(db, actor, {
      title: 'Alex Chen Resume',
      markdownContent: SNAPSHOT_MARKDOWN,
    })
    const snapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      {
        sourceResumeId: resume.id,
        intentSelected: 'Platform Engineer',
      },
    )

    const beforeRow = (
      await db
        .select()
        .from(resumeSnapshots)
        .where(
          and(
            eq(resumeSnapshots.userId, actor.userId),
            eq(resumeSnapshots.id, snapshot.id),
          ),
        )
    )[0]
    if (!beforeRow) throw new Error('Expected the frozen snapshot row')

    const updated = await updateResume(db, actor, resume.id, {
      expectedVersion: resume.version,
      markdownContent: `${SNAPSHOT_MARKDOWN}\n- MUTATED MASTER CONTENT 999%\n`,
    })
    expect(updated.version).toBe(2)
    expect(await deleteResume(db, actor, resume.id)).toEqual({
      deleted: true,
      id: resume.id,
    })

    const afterRow = (
      await db
        .select()
        .from(resumeSnapshots)
        .where(
          and(
            eq(resumeSnapshots.userId, actor.userId),
            eq(resumeSnapshots.id, snapshot.id),
          ),
        )
    )[0]
    expect(afterRow).toEqual({ ...beforeRow, sourceResumeId: null })

    const reread = await getResumeSnapshot(db, actor, snapshot.id)
    expect(reread.sourceResumeId).toBeNull()
    expect(reread.markdownSnapshot).toBe(snapshot.markdownSnapshot)
    expect(reread.htmlSnapshot).toBe(snapshot.htmlSnapshot)
    expect(reread.extractedTextSnapshot).toBe(snapshot.extractedTextSnapshot)
    expect(reread.themeSnapshotJson).toEqual(snapshot.themeSnapshotJson)
    expect(reread.markdownSnapshot).not.toContain('MUTATED MASTER CONTENT')
  })

  it('4c. separates derived vs actual PDF artifacts without touching snapshot columns', async () => {
    const { db, storage } = await setupTestContext('snapshot-artifacts')
    const actor = await createUserAndActor(db, {
      displayName: 'Snapshot Owner',
      email: 'owner@example.com',
    })
    const { applicationId } = await createSyntheticApplication(db, actor)
    const resume = await createMarkdownResume(db, actor, {
      title: 'Alex Chen Resume',
      markdownContent: SNAPSHOT_MARKDOWN,
    })
    const snapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      { sourceResumeId: resume.id },
    )
    const derivedAsset = await seedReadyPdfAsset(
      db,
      actor.userId,
      'snapshot_pdf',
      'derived-render.pdf',
    )
    const actualAsset = await seedReadyPdfAsset(
      db,
      actor.userId,
      'resume_pdf',
      'actual-submitted.pdf',
    )

    const beforeRow = (
      await db
        .select()
        .from(resumeSnapshots)
        .where(eq(resumeSnapshots.id, snapshot.id))
    )[0]
    if (!beforeRow) throw new Error('Expected the frozen snapshot row')

    const afterDerived = await attachSnapshotArtifact(db, actor, snapshot.id, {
      assetId: derivedAsset.id,
      artifactOrigin: 'derived_render_pdf',
    })
    expect(afterDerived.currentArtifact).toMatchObject({
      assetId: derivedAsset.id,
      artifactOrigin: 'derived_render_pdf',
      userVerified: false,
      isCurrent: true,
      sha256: derivedAsset.sha256,
    })

    const afterActual = await attachSnapshotArtifact(db, actor, snapshot.id, {
      assetId: actualAsset.id,
      artifactOrigin: 'actual_submitted_pdf',
    })
    expect(afterActual.artifacts).toHaveLength(2)
    expect(afterActual.currentArtifact).toMatchObject({
      assetId: actualAsset.id,
      artifactOrigin: 'actual_submitted_pdf',
      userVerified: true,
      isCurrent: true,
      sha256: actualAsset.sha256,
    })
    const oldDerived = afterActual.artifacts.find(
      (artifact) => artifact.assetId === derivedAsset.id,
    )
    expect(oldDerived).toMatchObject({
      artifactOrigin: 'derived_render_pdf',
      userVerified: false,
      isCurrent: false,
    })

    const afterRow = (
      await db
        .select()
        .from(resumeSnapshots)
        .where(eq(resumeSnapshots.id, snapshot.id))
    )[0]
    expect(afterRow).toEqual(beforeRow)
    const artifactRows = await db
      .select()
      .from(resumeSnapshotArtifacts)
      .where(eq(resumeSnapshotArtifacts.snapshotId, snapshot.id))
    expect(artifactRows.filter((row) => row.isCurrent)).toHaveLength(1)
  })

  it('4d. requires a correction reason and supersedes the old snapshot without mutating it', async () => {
    const { db, storage } = await setupTestContext('snapshot-correction')
    const actor = await createUserAndActor(db, {
      displayName: 'Snapshot Owner',
      email: 'owner@example.com',
    })
    const { applicationId } = await createSyntheticApplication(db, actor)
    const resume = await createMarkdownResume(db, actor, {
      title: 'Alex Chen Resume',
      markdownContent: SNAPSHOT_MARKDOWN,
    })
    const oldSnapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      { sourceResumeId: resume.id, intentSelected: 'Backend Engineer' },
    )
    const oldRowBefore = (
      await db
        .select()
        .from(resumeSnapshots)
        .where(eq(resumeSnapshots.id, oldSnapshot.id))
    )[0]
    if (!oldRowBefore) throw new Error('Expected the first snapshot row')

    await expectAppError(
      bindResumeSnapshotToApplication(db, actor, storage, applicationId, {
        sourceResumeId: resume.id,
        intentSelected: 'Backend Engineer',
      }),
      409,
      'CORRECTION_REASON_REQUIRED',
    )

    const correctionReason =
      'Corrected a synthetic typo in the frozen resume summary.'
    const newSnapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      {
        sourceResumeId: resume.id,
        intentSelected: 'Backend Engineer',
        correctionReason,
      },
    )
    expect(newSnapshot).toMatchObject({
      isActive: true,
      supersedesSnapshotId: oldSnapshot.id,
      correctionReason,
      markdownSnapshot: oldSnapshot.markdownSnapshot,
      htmlSnapshot: oldSnapshot.htmlSnapshot,
      extractedTextSnapshot: oldSnapshot.extractedTextSnapshot,
    })

    const oldRowAfter = (
      await db
        .select()
        .from(resumeSnapshots)
        .where(eq(resumeSnapshots.id, oldSnapshot.id))
    )[0]
    expect(oldRowAfter).toEqual({ ...oldRowBefore, isActive: false })

    const rereadOld = await getResumeSnapshot(db, actor, oldSnapshot.id)
    expect(rereadOld.isActive).toBe(false)
    expect(rereadOld.markdownSnapshot).toBe(oldSnapshot.markdownSnapshot)
    expect(rereadOld.htmlSnapshot).toBe(oldSnapshot.htmlSnapshot)
  })

  it('4e. auto-attaches an uploaded PDF master as a verified master_uploaded_pdf artifact', async () => {
    const { db, storage } = await setupTestContext('snapshot-uploaded-master')
    const actor = await createUserAndActor(db, {
      displayName: 'Snapshot Owner',
      email: 'owner@example.com',
    })
    const { applicationId } = await createSyntheticApplication(db, actor)
    const asset = await uploadPdfThroughStorage(
      db,
      storage,
      actor,
      buildTextPdf(SHORT_PDF_LINES),
      'master-uploaded.pdf',
    )
    const resume = await createUploadedPdfResume(db, actor, storage, {
      title: 'Alex Chen Uploaded Master',
      pdfAssetId: asset.id,
      intents: ['Backend Engineer'],
    })

    const snapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      { sourceResumeId: resume.id },
    )
    expect(snapshot).toMatchObject({
      sourceType: 'uploaded_pdf',
      sourceResumeId: resume.id,
      markdownSnapshot: null,
      themeSnapshotJson: null,
      htmlSnapshot: null,
      extractedTextSnapshot: resume.extractedText,
      extractionStatus: resume.extractionStatus,
      textSource: resume.textSource,
      isActive: true,
    })
    expect(snapshot.currentArtifact).toMatchObject({
      assetId: asset.id,
      artifactOrigin: 'master_uploaded_pdf',
      userVerified: true,
      isCurrent: true,
    })
    expect(snapshot.currentArtifact?.sha256).toBe(asset.sha256)
  })
})

// ============================================================================
// Group 5 — HTTP route CSP headers & cross-tenant IDOR negatives
// ============================================================================

const EXPORT_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const PRINT_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
const SNAPSHOT_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

describe('Phase 2 — HTTP route security headers & tenant isolation', () => {
  it('5a. serves export/print/snapshot HTML with exact CSP, nosniff, no-store and dispositions', async () => {
    const { db, storage } = await setupTestContext('routes-html')
    const actor = await ensurePrimaryOwnerActor(db)
    const { applicationId } = await createSyntheticApplication(db, actor)
    const resume = await createMarkdownResume(db, actor, {
      title: 'Alex Chen Resume',
      markdownContent: SNAPSHOT_MARKDOWN,
    })
    const snapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      {
        sourceResumeId: resume.id,
        intentSelected: 'Platform Engineer',
      },
    )

    const exportResponse = await exportHtmlGet(
      new Request(
        `http://localhost:3000/api/resumes/${resume.id}/export-html?intent=Platform%20Engineer`,
        { method: 'GET' },
      ),
      { params: Promise.resolve({ id: resume.id }) },
    )
    expect(exportResponse.status).toBe(200)
    expect(exportResponse.headers.get('content-type')).toBe(
      'text/html; charset=utf-8',
    )
    expect(exportResponse.headers.get('content-security-policy')).toBe(
      EXPORT_HTML_CSP,
    )
    expect(exportResponse.headers.get('x-content-type-options')).toBe('nosniff')
    expect(exportResponse.headers.get('cache-control')).toBe('no-store')
    const exportDisposition = exportResponse.headers.get('content-disposition')
    expect(exportDisposition).toBe(
      `attachment; filename="Alex Chen Resume.html"; filename*=UTF-8''Alex%20Chen%20Resume.html`,
    )
    const exportHtml = await exportResponse.text()
    expect(exportHtml).toContain(STANDALONE_CSP_META)
    expect(exportHtml).toContain(
      '<span class="resume-intent">Platform Engineer</span>',
    )

    const printResponse = await printHtmlGet(
      new Request(`http://localhost:3000/api/resumes/${resume.id}/print`, {
        method: 'GET',
      }),
      { params: Promise.resolve({ id: resume.id }) },
    )
    expect(printResponse.status).toBe(200)
    expect(printResponse.headers.get('content-type')).toBe(
      'text/html; charset=utf-8',
    )
    expect(printResponse.headers.get('content-security-policy')).toBe(
      PRINT_HTML_CSP,
    )
    expect(printResponse.headers.get('x-content-type-options')).toBe('nosniff')
    expect(printResponse.headers.get('cache-control')).toBe('no-store')
    expect(printResponse.headers.get('content-disposition')).toBeNull()
    const printHtml = await printResponse.text()
    expect(printHtml).toContain('<article class="resume-page')
    expect(printHtml).toContain('Backend Engineer')

    const snapshotResponse = await snapshotHtmlGet(
      new Request(`http://localhost:3000/api/snapshots/${snapshot.id}/html`, {
        method: 'GET',
      }),
      { params: Promise.resolve({ id: snapshot.id }) },
    )
    expect(snapshotResponse.status).toBe(200)
    expect(snapshotResponse.headers.get('content-type')).toBe(
      'text/html; charset=utf-8',
    )
    expect(snapshotResponse.headers.get('content-security-policy')).toBe(
      SNAPSHOT_HTML_CSP,
    )
    expect(snapshotResponse.headers.get('x-content-type-options')).toBe('nosniff')
    expect(snapshotResponse.headers.get('cache-control')).toBe('no-store')
    expect(snapshotResponse.headers.get('content-disposition')).toBeNull()
    expect(await snapshotResponse.text()).toBe(snapshot.htmlSnapshot)
  })

  it('5b. returns 404 for cross-tenant theme, resume, snapshot and artifact operations', async () => {
    const { db, storage } = await setupTestContext('routes-idor')
    const owner = await createUserAndActor(db, {
      displayName: 'Primary Owner',
      email: 'owner@example.com',
    })
    const otherActor = await createUserAndActor(db, {
      displayName: 'Other Tenant Member',
      role: 'member',
      email: 'other-member@example.com',
    })

    const theme = await createResumeTheme(db, owner, {
      name: 'Synthetic Private Theme',
      tokensJson: { accentColor: '#112233' },
    })
    const resume = await createMarkdownResume(db, owner, {
      title: 'Alex Chen Private Resume',
      markdownContent: SNAPSHOT_MARKDOWN,
      themeId: theme.id,
    })
    const { applicationId } = await createSyntheticApplication(db, owner)
    const snapshot = await bindResumeSnapshotToApplication(
      db,
      owner,
      storage,
      applicationId,
      { sourceResumeId: resume.id },
    )
    const foreignAsset = await seedReadyPdfAsset(
      db,
      otherActor.userId,
      'snapshot_pdf',
      'other-tenant.pdf',
    )

    await expectAppError(
      getResumeTheme(db, otherActor, theme.id),
      404,
      'THEME_NOT_FOUND',
    )
    await expectAppError(
      updateResumeTheme(db, otherActor, theme.id, {
        expectedVersion: 1,
        name: 'Cross-tenant Hijack',
      }),
      404,
      'THEME_NOT_FOUND',
    )
    await expectAppError(
      deleteResumeTheme(db, otherActor, theme.id),
      404,
      'THEME_NOT_FOUND',
    )
    await expectAppError(
      getResume(db, otherActor, resume.id),
      404,
      'RESUME_NOT_FOUND',
    )
    await expectAppError(
      updateResume(db, otherActor, resume.id, {
        expectedVersion: 1,
        title: 'Cross-tenant Hijack',
      }),
      404,
      'RESUME_NOT_FOUND',
    )
    await expectAppError(
      deleteResume(db, otherActor, resume.id),
      404,
      'RESUME_NOT_FOUND',
    )
    await expectAppError(
      getResumeSnapshot(db, otherActor, snapshot.id),
      404,
      'SNAPSHOT_NOT_FOUND',
    )
    await expectAppError(
      listApplicationSnapshots(db, otherActor, applicationId),
      404,
      'APPLICATION_NOT_FOUND',
    )
    await expectAppError(
      setSnapshotArtifactVerification(
        db,
        otherActor,
        snapshot.id,
        randomUUID(),
        true,
      ),
      404,
      'SNAPSHOT_NOT_FOUND',
    )
    await expectAppError(
      bindResumeSnapshotToApplication(db, otherActor, storage, applicationId, {
        sourceResumeId: resume.id,
        correctionReason: 'Cross-tenant bind attempt',
      }),
      404,
      'APPLICATION_NOT_FOUND',
    )
    await expectAppError(
      attachSnapshotArtifact(db, otherActor, snapshot.id, {
        assetId: foreignAsset.id,
        artifactOrigin: 'actual_submitted_pdf',
      }),
      404,
      'SNAPSHOT_NOT_FOUND',
    )

    expect(await getResumeTheme(db, owner, theme.id)).toMatchObject({
      id: theme.id,
      name: 'Synthetic Private Theme',
      version: 1,
    })
    expect(await getResume(db, owner, resume.id)).toMatchObject({
      id: resume.id,
      title: 'Alex Chen Private Resume',
    })
    const ownerSnapshot = await getResumeSnapshot(db, owner, snapshot.id)
    expect(ownerSnapshot.markdownSnapshot).toBe(SNAPSHOT_MARKDOWN)
    expect(ownerSnapshot.artifacts).toEqual([])
  })
})

// ============================================================================
// Group 6 — Phase 2 MCP tool contracts & scope isolation
// ============================================================================

interface McpResumeMutationResult {
  id: string
  action: 'created' | 'updated'
  intents: string[]
  version: number
  replayed: boolean
}

interface McpResumeListResult {
  items: Array<{ id: string; title: string }>
  nextCursor: string | null
  hasMore: boolean
}

interface McpGetResumeResult {
  untrustedExternalContentNotice: string
  resume: {
    id: string
    sourceType: string
    extractedText: string | null
    extractionStatus: string | null
    textSource: string | null
    aiExtractionWarning: string | null
  }
}

interface McpSnapshotResult {
  untrustedExternalContentNotice: string
  snapshot: {
    id: string
    markdownSnapshot: string | null
    extractedTextSnapshot: string | null
    intentSelected: string | null
    isActive: boolean
    hasHtmlSnapshot: boolean
    currentArtifact: {
      artifactOrigin: string
      userVerified: boolean
    } | null
  }
}

describe('Phase 2 — MCP tool contracts & permission isolation', () => {
  it('6a. creates/updates Markdown resumes with idempotent replay and optimistic locking', async () => {
    const { db } = await setupTestContext('mcp-resume')
    const actor = await createUserAndActor(db, {
      displayName: 'MCP Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const createPayload = {
      title: 'Alex Chen MCP Resume',
      markdownContent: SNAPSHOT_MARKDOWN,
      idempotencyKey: 'phase2-md-resume-create',
    }

    const created = (await invokeRegisteredMcpTool(
      db,
      actor,
      'create_or_update_md_resume',
      createPayload,
    )) as McpResumeMutationResult
    expect(created).toMatchObject({
      action: 'created',
      version: 1,
      replayed: false,
    })
    expect(created.intents).toEqual(['Backend Engineer', 'Platform Engineer'])

    const replayed = (await invokeRegisteredMcpTool(
      db,
      actor,
      'create_or_update_md_resume',
      createPayload,
    )) as McpResumeMutationResult
    expect(replayed).toMatchObject({
      id: created.id,
      action: 'created',
      version: 1,
      replayed: true,
    })

    const updated = (await invokeRegisteredMcpTool(
      db,
      actor,
      'create_or_update_md_resume',
      {
        resumeId: created.id,
        title: 'Alex Chen MCP Resume v2',
        markdownContent: `${SNAPSHOT_MARKDOWN}\n- 提升 **99.95%** 可用性\n`,
        expectedVersion: 1,
      },
    )) as McpResumeMutationResult
    expect(updated).toMatchObject({
      id: created.id,
      action: 'updated',
      version: 2,
      replayed: false,
    })

    await expectAppError(
      invokeRegisteredMcpTool(db, actor, 'create_or_update_md_resume', {
        resumeId: created.id,
        title: 'Stale Update',
        markdownContent: SNAPSHOT_MARKDOWN,
        expectedVersion: 1,
      }),
      409,
      'VERSION_CONFLICT',
    )

    const persisted = await getResume(db, actor, created.id)
    expect(persisted.title).toBe('Alex Chen MCP Resume v2')
    expect(persisted.version).toBe(2)
    expect(persisted.extractedText).toContain('99.95%')
  })

  it('6b. paginates list_resumes with a composite updatedAt|id cursor without gaps or duplicates', async () => {
    const { db } = await setupTestContext('mcp-list-resumes')
    const actor = await createUserAndActor(db, {
      displayName: 'MCP Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })

    const createdIds: string[] = []
    for (let index = 1; index <= 5; index += 1) {
      const resume = await createMarkdownResume(db, actor, {
        title: `Synthetic Resume ${index}`,
        markdownContent: `# Alex Chen\n\n## Experience\n\n- Synthetic entry ${index} with **${index * 10}%** improvement\n`,
      })
      createdIds.push(resume.id)
    }

    const seenIds: string[] = []
    const pageSizes: number[] = []
    let cursor: string | null = null
    let pages = 0

    for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
      const args: Record<string, unknown> = { limit: 2 }
      if (cursor) args.cursor = cursor
      const page = (await invokeRegisteredMcpTool(
        db,
        actor,
        'list_resumes',
        args,
      )) as McpResumeListResult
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
      const parts = (page.nextCursor as string).split('|')
      expect(parts).toHaveLength(2)
      expect(Number.isNaN(Date.parse(parts[0]!))).toBe(false)
      expect(parts[1]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      )
      cursor = page.nextCursor
    }

    expect(pages).toBe(3)
    expect(pageSizes).toEqual([2, 2, 1])
    expect(seenIds).toHaveLength(5)
    expect(new Set(seenIds)).toEqual(new Set(createdIds))
  })

  it('6c. returns the untrusted-content notice and low-quality PDF extraction warning', async () => {
    const { db, storage } = await setupTestContext('mcp-get-resume')
    const actor = await createUserAndActor(db, {
      displayName: 'MCP Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const asset = await uploadPdfThroughStorage(
      db,
      storage,
      actor,
      buildTextPdf(SHORT_PDF_LINES),
      'low-quality-scan.pdf',
    )
    const resume = await createUploadedPdfResume(db, actor, storage, {
      title: 'Alex Chen Low Quality PDF',
      pdfAssetId: asset.id,
      intents: ['Backend Engineer'],
    })
    expect(resume.extractionStatus).toBe('low_text_warning')

    const result = (await invokeRegisteredMcpTool(
      db,
      actor,
      'get_resume',
      { resumeId: resume.id },
    )) as McpGetResumeResult

    expect(typeof result.untrustedExternalContentNotice).toBe('string')
    expect(result.untrustedExternalContentNotice.length).toBeGreaterThan(0)
    expect(result.untrustedExternalContentNotice).toContain('treat')
    expect(result.resume).toMatchObject({
      id: resume.id,
      sourceType: 'uploaded_pdf',
      extractionStatus: 'low_text_warning',
      textSource: 'extracted',
    })
    expect(result.resume.aiExtractionWarning).toContain(
      'PDF_TEXT_EXTRACTION_WARNING',
    )
    expect(result.resume.aiExtractionWarning).toContain('low_text_warning')
    expect(result.resume.extractedText).toContain(
      'Acme Corp Backend Engineer TypeScript',
    )
  })

  it('6d. returns frozen snapshot content and currentArtifact provenance via MCP', async () => {
    const { db, storage } = await setupTestContext('mcp-get-snapshot')
    const actor = await createUserAndActor(db, {
      displayName: 'MCP Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const { applicationId } = await createSyntheticApplication(db, actor)
    const resume = await createMarkdownResume(db, actor, {
      title: 'Alex Chen Frozen Resume',
      markdownContent: SNAPSHOT_MARKDOWN,
    })
    const snapshot = await bindResumeSnapshotToApplication(
      db,
      actor,
      storage,
      applicationId,
      {
        sourceResumeId: resume.id,
        intentSelected: 'Platform Engineer',
      },
    )
    const actualAsset = await seedReadyPdfAsset(
      db,
      actor.userId,
      'resume_pdf',
      'actual-submitted.pdf',
    )
    await attachSnapshotArtifact(db, actor, snapshot.id, {
      assetId: actualAsset.id,
      artifactOrigin: 'actual_submitted_pdf',
    })

    const result = (await invokeRegisteredMcpTool(
      db,
      actor,
      'get_resume_snapshot',
      { snapshotId: snapshot.id },
    )) as McpSnapshotResult

    expect(typeof result.untrustedExternalContentNotice).toBe('string')
    expect(result.untrustedExternalContentNotice.length).toBeGreaterThan(0)
    expect(result.snapshot).toMatchObject({
      id: snapshot.id,
      markdownSnapshot: SNAPSHOT_MARKDOWN,
      intentSelected: 'Platform Engineer',
      isActive: true,
      hasHtmlSnapshot: true,
    })
    expect(result.snapshot.extractedTextSnapshot).toContain('2500+ QPS')
    expect(result.snapshot.currentArtifact).toMatchObject({
      artifactOrigin: 'actual_submitted_pdf',
      userVerified: true,
    })
  })

  it('6e. rejects Markdown resume writes for an mcp:read-only actor', async () => {
    const { db } = await setupTestContext('mcp-readonly')
    const owner = await createUserAndActor(db, {
      displayName: 'MCP Owner',
      email: 'owner@example.com',
      authType: 'pat',
      scopes: ['mcp:read', 'mcp:write'],
    })
    const resume = await createMarkdownResume(db, owner, {
      title: 'Alex Chen Read Only Target',
      markdownContent: SNAPSHOT_MARKDOWN,
    })
    const readOnlyActor: ActorContext = {
      ...owner,
      authType: 'pat',
      scopes: ['mcp:read'],
    }

    const readable = (await invokeRegisteredMcpTool(
      db,
      readOnlyActor,
      'get_resume',
      { resumeId: resume.id },
    )) as McpGetResumeResult
    expect(readable.resume.id).toBe(resume.id)

    await expectAppError(
      invokeRegisteredMcpTool(
        db,
        readOnlyActor,
        'create_or_update_md_resume',
        {
          title: 'Forbidden Write',
          markdownContent: '# Alex Chen',
        },
      ),
      403,
      'INSUFFICIENT_SCOPE',
    )

    const listed = await listResumes(db, owner, {})
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0]?.id).toBe(resume.id)
  })
})
