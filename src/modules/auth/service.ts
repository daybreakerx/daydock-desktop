import { randomUUID } from 'node:crypto'
import { and, eq, gt } from 'drizzle-orm'
import { readAppEnv } from '@/config/env'
import type { AppDb } from '@/db/client'
import { sessions, userProfiles, users } from '@/db/schema'
import { generateRandomToken, sha256Hex, verifyPassword } from '@/lib/crypto'
import { AppError } from '@/lib/errors'
import { logAuditEvent } from '@/lib/logger'
import { ALL_WEB_SCOPES, type ActorContext } from './types'

export const SESSION_COOKIE_NAME = 'ihub_session'
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000

export function hasScope(ctx: ActorContext, scope: string): boolean {
  return ctx.scopes.includes('web:full') || ctx.scopes.includes(scope)
}

export function requireScope(ctx: ActorContext, scope: string): void {
  if (!hasScope(ctx, scope)) {
    throw new AppError(403, 'INSUFFICIENT_SCOPE', `Missing required scope: ${scope}`)
  }
}

export async function ensurePrimaryOwner(db: AppDb): Promise<{
  id: string
  email: string | null
  displayName: string
  role: 'owner' | 'member'
  passwordHash: string | null
}> {
  const env = readAppEnv()
  const existing = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      passwordHash: users.passwordHash,
    })
    .from(users)
    .where(eq(users.role, 'owner'))
    .limit(1)

  const found = existing[0]
  if (found) {
    return {
      ...found,
      role: found.role === 'owner' ? 'owner' : 'member',
    }
  }

  const id = randomUUID()
  const email = env.AUTH_MODE === 'single-admin' ? env.ADMIN_EMAIL.toLowerCase() : null
  const passwordHash =
    env.AUTH_MODE === 'single-admin' ? (env.ADMIN_PASSWORD_HASH?.trim() || null) : null

  await db
    .insert(users)
    .values({
      id,
      email,
      displayName: env.ADMIN_DISPLAY_NAME,
      role: 'owner',
      passwordHash,
    })
    .onConflictDoNothing()

  // Re-select after ON CONFLICT DO NOTHING so concurrent cold-start requests
  // deterministically converge on the single primary owner row.
  const resolved = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      passwordHash: users.passwordHash,
    })
    .from(users)
    .where(eq(users.role, 'owner'))
    .limit(1)

  const owner = resolved[0]
  if (!owner) {
    throw new Error('Failed to initialize primary owner user')
  }

  await db
    .insert(userProfiles)
    .values({
      userId: owner.id,
    })
    .onConflictDoNothing()

  return {
    ...owner,
    role: owner.role === 'owner' ? 'owner' : 'member',
  }
}

export function parseCookieHeader(cookieHeader: string | null): Map<string, string> {
  const result = new Map<string, string>()
  if (!cookieHeader) return result
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const val = part.slice(idx + 1).trim()
    if (key) {
      try {
        result.set(key, decodeURIComponent(val))
      } catch {
        result.set(key, val)
      }
    }
  }
  return result
}

export function buildSessionCookieHeader(token: string, maxAgeSec = 14 * 24 * 60 * 60): string {
  const env = readAppEnv()
  const isSecure = env.APP_URL.startsWith('https://') || env.NODE_ENV === 'production'
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ]
  if (isSecure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildClearSessionCookieHeader(): string {
  return buildSessionCookieHeader('', 0)
}

export async function loginAdminWithPassword(
  db: AppDb,
  input: { email: string; password: string; userAgent?: string | null; ip?: string | null },
): Promise<{ actor: ActorContext; sessionToken: string; expiresAt: Date }> {
  const env = readAppEnv()
  if (env.AUTH_MODE !== 'single-admin') {
    throw new AppError(400, 'AUTH_NOT_REQUIRED', 'Password login is only used in single-admin mode')
  }

  const owner = await ensurePrimaryOwner(db)
  const expectedEmail = (owner.email ?? env.ADMIN_EMAIL).toLowerCase()
  const effectiveHash = owner.passwordHash ?? env.ADMIN_PASSWORD_HASH?.trim()

  if (!effectiveHash) {
    throw new AppError(
      503,
      'ADMIN_NOT_CONFIGURED',
      'ADMIN_PASSWORD_HASH is not configured. Generate one with pnpm auth:hash.',
    )
  }

  const emailMatches = input.email.trim().toLowerCase() === expectedEmail
  const passwordMatches = await verifyPassword(input.password, effectiveHash)

  if (!emailMatches || !passwordMatches) {
    logAuditEvent('auth.login_failed', { ip: input.ip ?? null }, 'warn')
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password')
  }

  const sessionToken = generateRandomToken(32)
  const tokenHash = sha256Hex(sessionToken)
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS)

  await db.insert(sessions).values({
    id: randomUUID(),
    userId: owner.id,
    tokenHash,
    expiresAt,
    userAgent: input.userAgent?.slice(0, 300) ?? null,
    ip: input.ip?.slice(0, 80) ?? null,
  })

  logAuditEvent('auth.login_succeeded', { userId: owner.id, ip: input.ip ?? null })

  return {
    sessionToken,
    expiresAt,
    actor: {
      userId: owner.id,
      email: owner.email,
      displayName: owner.displayName,
      role: owner.role,
      authType: 'session',
      scopes: [...ALL_WEB_SCOPES],
    },
  }
}

export async function resolveWebActorFromSessionToken(
  db: AppDb,
  sessionToken: string | null | undefined,
): Promise<ActorContext | null> {
  const env = readAppEnv()

  if (env.AUTH_MODE === 'local-none') {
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

  if (!sessionToken) {
    return null
  }

  const tokenHash = sha256Hex(sessionToken)
  const now = new Date()

  const rows = await db
    .select({
      userId: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
    .limit(1)

  const row = rows[0]
  if (!row) {
    return null
  }

  return {
    userId: row.userId,
    email: row.email,
    displayName: row.displayName,
    role: row.role === 'owner' ? 'owner' : 'member',
    authType: 'session',
    scopes: [...ALL_WEB_SCOPES],
  }
}

export async function resolveWebActorFromRequest(
  db: AppDb,
  request: Request,
): Promise<ActorContext | null> {
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  return resolveWebActorFromSessionToken(db, cookies.get(SESSION_COOKIE_NAME))
}

export async function requireWebActor(db: AppDb, request: Request): Promise<ActorContext> {
  const actor = await resolveWebActorFromRequest(db, request)
  if (!actor) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required')
  }
  return actor
}

export async function revokeSessionToken(db: AppDb, sessionToken: string | null): Promise<void> {
  if (!sessionToken) return
  const tokenHash = sha256Hex(sessionToken)
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash))
}
