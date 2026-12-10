import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { getLocalDataPaths } from '@/config/data-dir'
import { resetAppEnvCacheForTest } from '@/config/env'
import {
  closeDb,
  createStandalonePgliteConnection,
  type AppDb,
} from '@/db/client'
import {
  acquirePgliteOwnerLock,
  readRuntimeBridge,
  removeRuntimeBridge,
  writeRuntimeBridge,
} from '@/db/pglite-lock'
import {
  aiContextNotes,
  applications,
  applicationStatusEvents,
  companies,
  fileAssets,
  oauthTokens,
  prepMaterials,
  questionBank,
  questionOccurrences,
  resumes,
  resumeSnapshots,
  resumeThemes,
  users,
} from '@/db/schema'
import { hashPassword, sha256Hex, verifyPassword } from '@/lib/crypto'
import { ensurePrimaryOwner, parseCookieHeader } from '@/modules/auth/service'
import { ALL_WEB_SCOPES, type ActorContext } from '@/modules/auth/types'
import { createMcpPat } from '@/modules/mcp/tokens'
import {
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  exchangeOAuthToken,
  issueAuthorizationCode,
  OAuthProtocolError,
  registerDynamicOAuthClient,
  validateAuthorizeParams,
} from '@/modules/oauth/service'
import { exportSystemSnapshot, importSystemSnapshot } from '@/modules/portability/snapshot'
import { buildPermanentAssetKey, LocalStorageAdapter } from '@/modules/storage'
import { POST as mcpPost, GET as mcpGet } from '@/app/api/mcp/route'

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `daydock-${prefix}-`))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await closeDb()
  delete process.env.DAYDOCK_DATA_DIR
  resetAppEnvCacheForTest()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
})

async function createUserAndActor(
  db: AppDb,
  name: string,
  role: 'owner' | 'member' = 'owner',
): Promise<ActorContext> {
  const userId = randomUUID()
  await db.insert(users).values({
    id: userId,
    displayName: name,
    role,
  })
  return {
    userId,
    email: null,
    displayName: name,
    role,
    authType: 'local-owner',
    scopes: [...ALL_WEB_SCOPES],
  }
}

describe('Phase 0 Empirical Verification Suite', () => {
  it('1. Enforces PG 16 schema constraints, composite FKs, NULLS NOT DISTINCT, and snapshot survival on master delete', async () => {
    const dataDir = await createTempDir('schema')
    const conn = await createStandalonePgliteConnection({ dataDir, role: 'test' })

    try {
      const db = conn.db
      const actorA = await createUserAndActor(db, 'Owner A', 'owner')
      const actorB = await createUserAndActor(db, 'Member B', 'member')

      const companyAId = randomUUID()
      await db.insert(companies).values({
        id: companyAId,
        userId: actorA.userId,
        name: 'Acme Systems',
      })

      // Cross-tenant composite FK violation: Owner B cannot attach an application to Owner A's company
      await expect(
        db.insert(applications).values({
          id: randomUUID(),
          userId: actorB.userId,
          companyId: companyAId,
          roleTitle: 'Staff Engineer',
        }),
      ).rejects.toThrow()

      // Valid application for Owner A
      const appId = randomUUID()
      await db.insert(applications).values({
        id: appId,
        userId: actorA.userId,
        companyId: companyAId,
        roleTitle: 'Backend Engineer',
      })

      // CHECK constraint on prep_materials: scope=general cannot have companyId
      await expect(
        db.insert(prepMaterials).values({
          id: randomUUID(),
          userId: actorA.userId,
          scope: 'general',
          companyId: companyAId,
          title: 'Invalid General Prep',
        }),
      ).rejects.toThrow()

      // PG 16 UNIQUE NULLS NOT DISTINCT on question_occurrences
      const qId = randomUUID()
      await db.insert(questionBank).values({
        id: qId,
        userId: actorA.userId,
        questionMd: 'Explain MVCC in PostgreSQL.',
      })
      await db.insert(questionOccurrences).values({
        id: randomUUID(),
        userId: actorA.userId,
        questionId: qId,
        companyId: companyAId,
      })
      await expect(
        db.insert(questionOccurrences).values({
          id: randomUUID(),
          userId: actorA.userId,
          questionId: qId,
          companyId: companyAId,
        }),
      ).rejects.toThrow()

      // Immutable resume snapshot survives master resume deletion (column-level ON DELETE SET NULL)
      const resumeId = randomUUID()
      await db.insert(resumes).values({
        id: resumeId,
        userId: actorA.userId,
        title: 'Backend Master v1',
        sourceType: 'markdown',
        markdownContent: '# Master Resume',
      })

      const snap1Id = randomUUID()
      await db.insert(resumeSnapshots).values({
        id: snap1Id,
        userId: actorA.userId,
        applicationId: appId,
        sourceResumeId: resumeId,
        sourceType: 'markdown',
        label: 'Submitted v1',
        markdownSnapshot: '# Master Resume',
        isActive: true,
      })

      // Partial unique index prevents two active snapshots for the same application
      await expect(
        db.insert(resumeSnapshots).values({
          id: randomUUID(),
          userId: actorA.userId,
          applicationId: appId,
          sourceType: 'markdown',
          label: 'Duplicate active',
          isActive: true,
        }),
      ).rejects.toThrow()

      // Delete master resume: snapshot MUST remain intact with sourceResumeId = null and userId preserved
      await db.delete(resumes).where(eq(resumes.id, resumeId))
      const surviving = await db
        .select()
        .from(resumeSnapshots)
        .where(eq(resumeSnapshots.id, snap1Id))
      expect(surviving).toHaveLength(1)
      expect(surviving[0]?.userId).toBe(actorA.userId)
      expect(surviving[0]?.sourceResumeId).toBeNull()
      expect(surviving[0]?.markdownSnapshot).toBe('# Master Resume')
    } finally {
      await conn.close()
    }
  })

  it('2. Coordinates PGlite single-ownership lock queuing, stale lock recovery, and atomic runtime bridge', async () => {
    const dataDir = await createTempDir('lock')
    const paths = getLocalDataPaths(dataDir)

    // Queued acquisition waits until first owner releases
    const lock1 = await acquirePgliteOwnerLock(paths.ownerLockDir, 'web', {
      heartbeatMs: 500,
      staleMs: 5_000,
    })

    let lock2Acquired = false
    const lock2Promise = acquirePgliteOwnerLock(paths.ownerLockDir, 'mcp-cli', {
      timeoutMs: 3_000,
      staleMs: 5_000,
    }).then((handle) => {
      lock2Acquired = true
      return handle
    })

    await new Promise((r) => setTimeout(r, 150))
    expect(lock2Acquired).toBe(false)

    await lock1.release()
    const lock2 = await lock2Promise
    expect(lock2Acquired).toBe(true)

    // Short timeout fails with diagnostic PGLITE_LOCK_TIMEOUT
    await expect(
      acquirePgliteOwnerLock(paths.ownerLockDir, 'mcp-cli', {
        timeoutMs: 200,
        staleMs: 5_000,
      }),
    ).rejects.toThrow(/PGlite ownership lock/i)

    await lock2.release()

    // Simulate crashed process leaving a stale lock directory behind
    await fs.mkdir(paths.ownerLockDir, { recursive: true })
    const past = new Date(Date.now() - 60_000)
    const heartbeatFile = path.join(paths.ownerLockDir, 'heartbeat')
    await fs.writeFile(heartbeatFile, '0', 'utf8')
    await fs.utimes(heartbeatFile, past, past)
    await fs.utimes(paths.ownerLockDir, past, past)

    const reclaimed = await acquirePgliteOwnerLock(paths.ownerLockDir, 'web', {
      timeoutMs: 1_000,
      staleMs: 500,
    })
    expect(reclaimed.role).toBe('web')
    await reclaimed.release()

    // Atomic bridge write/read/remove
    await writeRuntimeBridge(paths, {
      instanceId: 'inst-1',
      pid: process.pid,
      port: 3000,
      secret: 'secret-value',
      dbPath: paths.pgliteDir,
      startedAt: new Date().toISOString(),
    })
    const loaded = await readRuntimeBridge(paths)
    expect(loaded?.port).toBe(3000)
    expect(loaded?.secret).toBe('secret-value')
    await removeRuntimeBridge(paths, 'inst-1')
    expect(await readRuntimeBridge(paths)).toBeNull()
  })

  it('3. Verifies OAuth 2.1 (RFC 9728/8414/7591, PKCE S256, refresh replay family revocation) and Remote Stateless MCP', async () => {
    const dataDir = await createTempDir('oauth-mcp')
    process.env.DAYDOCK_DATA_DIR = dataDir
    resetAppEnvCacheForTest()

    const origin = 'http://localhost:3000'
    const prm = buildProtectedResourceMetadata(origin)
    const asm = buildAuthorizationServerMetadata(origin)
    expect(prm.resource).toBe(`${origin}/api/mcp`)
    expect(asm.code_challenge_methods_supported).toEqual(['S256'])
    expect(asm.registration_endpoint).toBe(`${origin}/api/oauth/register`)

    const conn = await createStandalonePgliteConnection({ dataDir, role: 'test' })
    const db = conn.db

    // Ensure primary owner and register dynamic client (DCR)
    const owner = await ensurePrimaryOwner(db)
    const ownerActor: ActorContext = {
      userId: owner.id,
      email: owner.email,
      displayName: owner.displayName,
      role: owner.role,
      authType: 'session',
      scopes: [...ALL_WEB_SCOPES],
    }

    // Reject non-HTTPS non-localhost redirect URI
    await expect(
      registerDynamicOAuthClient(db, {
        client_name: 'Bad Client',
        redirect_uris: ['http://evil.example/callback'],
      }),
    ).rejects.toBeInstanceOf(OAuthProtocolError)

    const dcr = await registerDynamicOAuthClient(db, {
      client_name: 'Gemini Web Connector',
      redirect_uris: ['https://gemini.google.com/oauth/callback'],
      token_endpoint_auth_method: 'none',
    })
    const clientId = String(dcr.client_id)

    // PKCE S256 authorize + code exchange
    const codeVerifier = 'a'.repeat(64)
    const codeChallenge = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url')

    const validated = await validateAuthorizeParams(
      db,
      {
        responseType: 'code',
        clientId,
        redirectUri: 'https://gemini.google.com/oauth/callback',
        codeChallenge,
        codeChallengeMethod: 'S256',
        scope: 'mcp:read mcp:write',
        resource: `${origin}/api/mcp`,
        state: 'xyz123',
      },
      origin,
    )

    const { code } = await issueAuthorizationCode(db, ownerActor, validated)

    const tokenRequest = new Request(`${origin}/api/oauth/token`, { method: 'POST' })
    const token1 = await exchangeOAuthToken(
      db,
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        redirect_uri: 'https://gemini.google.com/oauth/callback',
        code_verifier: codeVerifier,
      }),
      tokenRequest,
    )

    const accessToken1 = String(token1.access_token)
    const refreshToken1 = String(token1.refresh_token)
    expect(accessToken1.startsWith('daydock_oat_')).toBe(true)
    expect(refreshToken1.startsWith('daydock_ort_')).toBe(true)

    // Rotate refresh token once
    const token2 = await exchangeOAuthToken(
      db,
      new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken1,
      }),
      tokenRequest,
    )
    const accessToken2 = String(token2.access_token)
    expect(accessToken2).not.toBe(accessToken1)

    // Replay old refreshToken1 -> MUST throw AND commit full family revocation!
    await expect(
      exchangeOAuthToken(
        db,
        new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: clientId,
          refresh_token: refreshToken1,
        }),
        tokenRequest,
      ),
    ).rejects.toBeInstanceOf(OAuthProtocolError)

    const familyRows = await db.select().from(oauthTokens)
    expect(familyRows.length).toBe(2)
    expect(familyRows.every((row) => row.revokedAt !== null)).toBe(true)

    // Now issue fresh OAuth token + read-only PAT and test real /api/mcp route handler!
    const { code: code2 } = await issueAuthorizationCode(db, ownerActor, validated)
    const freshOAuth = await exchangeOAuthToken(
      db,
      new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code: code2,
        redirect_uri: 'https://gemini.google.com/oauth/callback',
        code_verifier: codeVerifier,
      }),
      tokenRequest,
    )
    const oauthBearer = String(freshOAuth.access_token)
    const readOnlyPat = await createMcpPat(db, ownerActor, {
      name: 'Read-only Agent',
      scopes: ['mcp:read'],
    })

    // Close standalone test conn so getDb() inside Next route handler acquires the same PGlite dir cleanly
    await conn.close()

    // 3a. Missing Bearer -> 401 with RFC 9728 WWW-Authenticate
    const unauthRes = await mcpPost(
      new Request(`${origin}/api/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
    )
    expect(unauthRes.status).toBe(401)
    expect(unauthRes.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource')

    // 3b. Cross-origin browser request -> 403 FORBIDDEN_ORIGIN
    const badOriginRes = await mcpPost(
      new Request(`${origin}/api/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          Authorization: `Bearer ${oauthBearer}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
    )
    expect(badOriginRes.status).toBe(403)

    // 3c. Authenticated GET -> 405 Allow: POST
    const getRes = await mcpGet(
      new Request(`${origin}/api/mcp`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${oauthBearer}` },
      }),
    )
    expect(getRes.status).toBe(405)
    expect(getRes.headers.get('allow')).toBe('POST')

    // 3d. Read-only PAT can call get_workspace_status, denied on upsert_company
    const statusRes = await mcpPost(
      new Request(`${origin}/api/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${readOnlyPat.token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'get_workspace_status', arguments: {} },
        }),
      }),
    )
    expect(statusRes.status).toBe(200)
    const statusJson = (await statusRes.json()) as {
      result?: { isError?: boolean; content: Array<{ text: string }> }
    }
    expect(statusJson.result?.isError).toBeUndefined()
    expect(JSON.parse(statusJson.result!.content[0]!.text).workspace).toBe('DayDock')

    const deniedWriteRes = await mcpPost(
      new Request(`${origin}/api/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${readOnlyPat.token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'upsert_company', arguments: { name: 'Forbidden Co' } },
        }),
      }),
    )
    expect(deniedWriteRes.status).toBe(200)
    const deniedJson = (await deniedWriteRes.json()) as {
      result?: { isError?: boolean; content: Array<{ text: string }> }
    }
    expect(deniedJson.result?.isError).toBe(true)
    expect(deniedJson.result!.content[0]!.text).toContain('INSUFFICIENT_SCOPE')

    // 3e. OAuth 2.1 Bearer writes company with idempotencyKey and replays cleanly
    const writeBody = {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'upsert_company',
        arguments: {
          name: 'Cloud Corp',
          city: 'Shanghai',
          idempotencyKey: 'idem-create-cloud-corp',
        },
      },
    }
    const writeRes1 = await mcpPost(
      new Request(`${origin}/api/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${oauthBearer}`,
        },
        body: JSON.stringify(writeBody),
      }),
    )
    expect(writeRes1.status).toBe(200)
    const created1 = JSON.parse(
      ((await writeRes1.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0]!.text,
    ) as { id: string; replayed: boolean }
    expect(created1.replayed).toBe(false)

    const writeRes2 = await mcpPost(
      new Request(`${origin}/api/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${oauthBearer}`,
        },
        body: JSON.stringify(writeBody),
      }),
    )
    const created2 = JSON.parse(
      ((await writeRes2.json()) as { result: { content: Array<{ text: string }> } }).result
        .content[0]!.text,
    ) as { id: string; replayed: boolean }
    expect(created2.replayed).toBe(true)
    expect(created2.id).toBe(created1.id)
  })

  it('4. Completes lossless .daydock.zip export -> cross-Owner-ID import roundtrip and rejects Zip Slip', async () => {
    const srcDir = await createTempDir('port-src')
    const dstDir = await createTempDir('port-dst')
    const srcConn = await createStandalonePgliteConnection({ dataDir: srcDir, role: 'test' })
    const dstConn = await createStandalonePgliteConnection({ dataDir: dstDir, role: 'test' })

    try {
      const srcStorage = new LocalStorageAdapter(srcDir)
      const dstStorage = new LocalStorageAdapter(dstDir)
      const sourceOwner = await createUserAndActor(srcConn.db, 'Local Owner')
      const targetOwner = await createUserAndActor(dstConn.db, 'Cloud Owner')
      expect(sourceOwner.userId).not.toBe(targetOwner.userId)

      // Seed source DB + binary asset + PAT (PAT must NEVER appear in export)
      const assetId = randomUUID()
      const sampleBytes = Buffer.from('%PDF-1.4\n% synthetic resume pdf payload\n', 'utf8')
      const sampleSha = sha256Hex(sampleBytes)
      const srcKey = buildPermanentAssetKey(sourceOwner.userId, 'resume_pdf', assetId, 'pdf')
      await srcStorage.putBuffer(srcKey, sampleBytes, 'application/pdf')

      await srcConn.db.insert(fileAssets).values({
        id: assetId,
        userId: sourceOwner.userId,
        category: 'resume_pdf',
        storageKey: srcKey,
        originalName: 'resume-v1.pdf',
        mimeType: 'application/pdf',
        byteSize: sampleBytes.byteLength,
        sha256: sampleSha,
        uploadStatus: 'ready',
      })

      const companyId = randomUUID()
      const appId = randomUUID()
      await srcConn.db.insert(companies).values({
        id: companyId,
        userId: sourceOwner.userId,
        name: 'Orbit AI',
        city: 'Beijing',
      })
      await srcConn.db.insert(applications).values({
        id: appId,
        userId: sourceOwner.userId,
        companyId,
        roleTitle: 'AI Infra Engineer',
        status: 'interviewing',
        jdRawMd: 'Build reliable distributed inference pipelines.',
      })
      await srcConn.db.insert(applicationStatusEvents).values({
        id: randomUUID(),
        userId: sourceOwner.userId,
        applicationId: appId,
        fromStatus: 'applied',
        toStatus: 'interviewing',
      })
      await srcConn.db.insert(aiContextNotes).values({
        id: randomUUID(),
        userId: sourceOwner.userId,
        title: 'Salary Floor',
        category: 'preference',
        contentMd: 'Internal note',
        visibleToAgent: false,
      })

      const themeId = randomUUID()
      await srcConn.db.insert(resumeThemes).values({
        id: themeId,
        userId: sourceOwner.userId,
        name: 'Clean A4',
        layoutVariant: 'classic-clean',
      })
      await srcConn.db.insert(resumes).values({
        id: randomUUID(),
        userId: sourceOwner.userId,
        title: 'Master Resume',
        sourceType: 'markdown',
        markdownContent: '# Resume MD',
        themeId,
      })
      await srcConn.db.insert(prepMaterials).values({
        id: randomUUID(),
        userId: sourceOwner.userId,
        scope: 'application',
        applicationId: appId,
        title: 'System Design Prep',
        contentMd: '## Focus Areas',
        generatedByAgent: true,
      })
      await srcConn.db.insert(questionBank).values({
        id: randomUUID(),
        userId: sourceOwner.userId,
        questionMd: 'How does R2 multipart upload work?',
        answerMd: 'Server proxies create/complete; client uploads presigned parts.',
      })

      await createMcpPat(srcConn.db, sourceOwner, { name: 'Secret PAT', scopes: ['mcp:read'] })

      const { zipBytes, manifest } = await exportSystemSnapshot(
        srcConn.db,
        srcStorage,
        sourceOwner,
      )
      expect(manifest.counts.companies).toBe(1)
      expect(manifest.counts.applications).toBe(1)
      expect(manifest.counts.resumes).toBe(1)
      expect(manifest.counts.prepMaterials).toBe(1)
      expect(manifest.counts.questionBank).toBe(1)
      expect(manifest.counts.fileAssets).toBe(1)
      expect(manifest.assets[0]?.sha256).toBe(sampleSha)

      // Import into completely separate Cloud Owner DB + Storage
      const imported = await importSystemSnapshot(dstConn.db, dstStorage, targetOwner, zipBytes, {
        mode: 'replace',
      })
      expect(imported.sourceUserId).toBe(sourceOwner.userId)
      expect(imported.targetUserId).toBe(targetOwner.userId)
      expect(imported.importedCounts.companies).toBe(1)
      expect(imported.importedCounts.applications).toBe(1)
      expect(imported.importedCounts.resumeThemes).toBe(1)
      expect(imported.importedCounts.resumes).toBe(1)
      expect(imported.importedCounts.prepMaterials).toBe(1)
      expect(imported.importedCounts.questionBank).toBe(1)
      expect(imported.importedCounts.fileAssets).toBe(1)

      // Verify Owner ID remapping on DB rows AND storage key
      const migratedApps = await dstConn.db
        .select()
        .from(applications)
        .where(eq(applications.userId, targetOwner.userId))
      expect(migratedApps).toHaveLength(1)
      expect(migratedApps[0]?.roleTitle).toBe('AI Infra Engineer')

      const migratedAssets = await dstConn.db
        .select()
        .from(fileAssets)
        .where(eq(fileAssets.userId, targetOwner.userId))
      expect(migratedAssets).toHaveLength(1)
      expect(migratedAssets[0]?.storageKey).toContain(`assets/users/${targetOwner.userId}/`)
      const restoredBuf = await dstStorage.getBuffer(migratedAssets[0]!.storageKey)
      expect(sha256Hex(restoredBuf)).toBe(sampleSha)

      // Reject Zip Slip & colon paths
      const evilZip = zipSync({
        '../escape.txt': new TextEncoder().encode('malicious'),
      })
      await expect(
        importSystemSnapshot(dstConn.db, dstStorage, targetOwner, evilZip, { mode: 'merge' }),
      ).rejects.toThrow(/unsafe archive path/i)

      const colonZip = zipSync({
        'C:escape.txt': new TextEncoder().encode('malicious'),
      })
      await expect(
        importSystemSnapshot(dstConn.db, dstStorage, targetOwner, colonZip, { mode: 'merge' }),
      ).rejects.toThrow(/unsafe archive path/i)
    } finally {
      await srcConn.close()
      await dstConn.close()
    }
  })

  it('5. Enforces Red-Team security regressions (malformed scrypt hash, malformed cookies, concurrent ensurePrimaryOwner)', async () => {
    // Valid scrypt hash works, malformed/non-hex hash MUST return false
    const validHash = await hashPassword('super-strong-passphrase-123')
    expect(await verifyPassword('super-strong-passphrase-123', validHash)).toBe(true)
    expect(await verifyPassword('wrong-passphrase', validHash)).toBe(false)
    expect(await verifyPassword('anything', 'scrypt$16384$8$1$0123456789abcdef0123456789abcdef$NOT_HEX_VALUE')).toBe(false)
    expect(await verifyPassword('anything', 'scrypt$16384$8$1$short$abcd')).toBe(false)

    // Malformed percent encoding in Cookie header never throws URIError
    const parsed = parseCookieHeader('bad=%ZZ; daydock_session=ok_token')
    expect(parsed.get('bad')).toBe('%ZZ')
    expect(parsed.get('daydock_session')).toBe('ok_token')

    // Concurrent ensurePrimaryOwner converges to a single owner row
    const dataDir = await createTempDir('owner-race')
    const conn = await createStandalonePgliteConnection({ dataDir, role: 'test' })
    try {
      const [owner1, owner2, owner3] = await Promise.all([
        ensurePrimaryOwner(conn.db),
        ensurePrimaryOwner(conn.db),
        ensurePrimaryOwner(conn.db),
      ])
      expect(owner1.id).toBe(owner2.id)
      expect(owner2.id).toBe(owner3.id)
    } finally {
      await conn.close()
    }
  })
})
