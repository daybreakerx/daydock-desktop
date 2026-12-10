import { randomBytes, randomUUID } from 'node:crypto'
import { and, desc, eq, isNull } from 'drizzle-orm'
import type { AppDb } from '@/db/client'
import { mcpTokens, users } from '@/db/schema'
import { sha256Hex } from '@/lib/crypto'
import { AppError } from '@/lib/errors'
import { logAuditEvent } from '@/lib/logger'
import type { ActorContext, McpScope } from '@/modules/auth/types'
import {
  authenticateOAuthAccessToken,
  buildWwwAuthenticateHeader,
  resolveOAuthOrigin,
} from '@/modules/oauth/service'

export const MCP_PAT_PREFIX = 'daydock_ak_'
const MCP_PAT_RE = /^daydock_ak_[A-Za-z0-9_-]{8}_[A-Za-z0-9_-]{43}$/
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000

export async function createMcpPat(
  db: AppDb,
  actor: ActorContext,
  input: { name: string; scopes: McpScope[] },
): Promise<{ id: string; name: string; token: string; tokenPrefix: string; scopes: string[] }> {
  const prefixPart = randomBytes(6).toString('base64url').slice(0, 8)
  const secretPart = randomBytes(32).toString('base64url')
  const plaintext = `${MCP_PAT_PREFIX}${prefixPart}_${secretPart}`
  const tokenPrefix = `${MCP_PAT_PREFIX}${prefixPart}`
  const tokenHash = sha256Hex(plaintext)
  const id = randomUUID()
  const normalizedScopes = Array.from(new Set(input.scopes))

  await db.insert(mcpTokens).values({
    id,
    userId: actor.userId,
    name: input.name.trim().slice(0, 80),
    tokenPrefix,
    tokenHash,
    scopes: normalizedScopes,
  })

  logAuditEvent('mcp.pat_created', { userId: actor.userId, tokenPrefix, scopes: normalizedScopes })

  return {
    id,
    name: input.name.trim().slice(0, 80),
    token: plaintext,
    tokenPrefix,
    scopes: normalizedScopes,
  }
}

export async function listMcpPats(db: AppDb, actor: ActorContext) {
  return db
    .select({
      id: mcpTokens.id,
      name: mcpTokens.name,
      tokenPrefix: mcpTokens.tokenPrefix,
      scopes: mcpTokens.scopes,
      lastUsedAt: mcpTokens.lastUsedAt,
      revokedAt: mcpTokens.revokedAt,
      createdAt: mcpTokens.createdAt,
    })
    .from(mcpTokens)
    .where(eq(mcpTokens.userId, actor.userId))
    .orderBy(desc(mcpTokens.createdAt))
}

export async function revokeMcpPat(
  db: AppDb,
  actor: ActorContext,
  tokenId: string,
): Promise<boolean> {
  const updated = await db
    .update(mcpTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(mcpTokens.userId, actor.userId),
        eq(mcpTokens.id, tokenId),
        isNull(mcpTokens.revokedAt),
      ),
    )
    .returning({ id: mcpTokens.id })

  if (updated.length > 0) {
    logAuditEvent('mcp.pat_revoked', { userId: actor.userId, tokenId })
  }
  return updated.length > 0
}

async function authenticatePatToken(db: AppDb, token: string): Promise<ActorContext | null> {
  if (!MCP_PAT_RE.test(token)) {
    return null
  }
  const tokenHash = sha256Hex(token)
  const now = new Date()

  const rows = await db
    .select({
      tokenId: mcpTokens.id,
      userId: mcpTokens.userId,
      scopes: mcpTokens.scopes,
      revokedAt: mcpTokens.revokedAt,
      lastUsedAt: mcpTokens.lastUsedAt,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
    })
    .from(mcpTokens)
    .innerJoin(users, eq(mcpTokens.userId, users.id))
    .where(eq(mcpTokens.tokenHash, tokenHash))
    .limit(1)

  const row = rows[0]
  if (!row || row.revokedAt) {
    return null
  }

  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_THROTTLE_MS) {
    await db
      .update(mcpTokens)
      .set({ lastUsedAt: now })
      .where(eq(mcpTokens.id, row.tokenId))
      .catch(() => {})
  }

  return {
    userId: row.userId,
    email: row.email,
    displayName: row.displayName,
    role: row.role === 'owner' ? 'owner' : 'member',
    authType: 'pat',
    scopes: row.scopes,
    tokenId: row.tokenId,
  }
}

/**
 * Authenticates Remote MCP requests strictly via Bearer token (PAT or OAuth 2.1).
 * Web Session Cookies are explicitly ignored/rejected.
 */
export async function authenticateRemoteMcpRequest(
  db: AppDb,
  request: Request,
): Promise<ActorContext> {
  const origin = resolveOAuthOrigin(request)
  const wwwAuthenticate = buildWwwAuthenticateHeader(origin)
  const authHeader = request.headers.get('authorization')

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new AppError(401, 'UNAUTHORIZED', 'Bearer token required for Remote MCP', {
      headers: { 'WWW-Authenticate': wwwAuthenticate },
    })
  }

  const token = authHeader.slice(7).trim()
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Bearer token is empty', {
      headers: { 'WWW-Authenticate': wwwAuthenticate },
    })
  }

  let actor: ActorContext | null = null
  if (token.startsWith(MCP_PAT_PREFIX)) {
    actor = await authenticatePatToken(db, token)
  } else if (token.startsWith('daydock_oat_')) {
    actor = await authenticateOAuthAccessToken(db, token, origin)
  }

  if (!actor) {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid, expired, or revoked Bearer token', {
      headers: { 'WWW-Authenticate': wwwAuthenticate },
    })
  }

  return actor
}
