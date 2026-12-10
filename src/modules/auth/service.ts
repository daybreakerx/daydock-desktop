import { randomUUID } from 'node:crypto'
import { and, eq, gt, ne } from 'drizzle-orm'
import { readAppEnv } from '@/config/env'
import type { AppDb } from '@/db/client'
import { sessions, userProfiles, users } from '@/db/schema'
import { generateRandomToken, hashPassword, sha256Hex, verifyPassword } from '@/lib/crypto'
import { AppError } from '@/lib/errors'
import { recordAuditLog } from '@/modules/audit/service'
import { ALL_WEB_SCOPES, type ActorContext } from './types'

export const SESSION_COOKIE_NAME = 'daydock_session'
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
    await recordAuditLog(db, {
      userId: owner.id,
      event: 'auth.login_failed',
      actorType: 'anonymous',
      ip: input.ip ?? null,
      level: 'warn',
    }).catch(() => {})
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

  await recordAuditLog(db, {
    userId: owner.id,
    event: 'auth.login_succeeded',
    actorType: 'session',
    ip: input.ip ?? null,
  }).catch(() => {})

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

export async function changeAdminPassword(
  db: AppDb,
  actor: ActorContext,
  input: {
    currentPassword: string
    newPassword: string
    currentSessionToken?: string | null
    revokeOtherSessions?: boolean
    ip?: string | null
  },
): Promise<{ updatedAt: string; revokedOtherSessions: number }> {
  const env = readAppEnv()
  if (env.AUTH_MODE !== 'single-admin') {
    throw new AppError(
      400,
      'AUTH_NOT_REQUIRED',
      'Password management is only available in single-admin mode',
    )
  }

  if (input.newPassword.length < 10 || input.newPassword.length > 128) {
    throw new AppError(
      400,
      'WEAK_PASSWORD',
      'New password must be between 10 and 128 characters',
    )
  }

  const rows = await db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, actor.userId))
    .limit(1)
  const user = rows[0]
  if (!user) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User not found')
  }

  const effectiveHash = user.passwordHash ?? env.ADMIN_PASSWORD_HASH?.trim()
  if (!effectiveHash) {
    throw new AppError(
      503,
      'ADMIN_NOT_CONFIGURED',
      'Admin password is not configured',
    )
  }

  const ok = await verifyPassword(input.currentPassword, effectiveHash)
  if (!ok) {
    await recordAuditLog(db, {
      userId: actor.userId,
      event: 'auth.password_change_failed',
      actorType: actor.authType,
      ip: input.ip ?? null,
      level: 'warn',
    }).catch(() => {})
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect')
  }

  const nextHash = await hashPassword(input.newPassword)
  const now = new Date()
  let revokedOtherSessions = 0

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ passwordHash: nextHash, updatedAt: now })
      .where(eq(users.id, actor.userId))

    if (input.revokeOtherSessions !== false) {
      const currentHash = input.currentSessionToken ? sha256Hex(input.currentSessionToken) : null
      const deleted = currentHash
        ? await tx
            .delete(sessions)
            .where(and(eq(sessions.userId, actor.userId), ne(sessions.tokenHash, currentHash)))
            .returning({ id: sessions.id })
        : await tx
            .delete(sessions)
            .where(eq(sessions.userId, actor.userId))
            .returning({ id: sessions.id })
      revokedOtherSessions = deleted.length
    }
  })

  await recordAuditLog(db, {
    userId: actor.userId,
    event: 'auth.password_changed',
    actorType: actor.authType,
    ip: input.ip ?? null,
    metaJson: { revokedOtherSessions },
  })

  return {
    updatedAt: now.toISOString(),
    revokedOtherSessions,
  }
}
