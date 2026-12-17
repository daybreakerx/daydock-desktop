import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { readAppEnv } from '@/config/env'
import type { AppDb } from '@/db/client'
import { userProfiles, users } from '@/db/schema'
import { AppError } from '@daydock/core/lib/errors'
import { ALL_WEB_SCOPES, type ActorContext } from '@daydock/core/modules/auth/types'

const LOCAL_OWNER_EMAIL = 'local@daydock.local'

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

  await db
    .insert(users)
    .values({
      id,
      email: LOCAL_OWNER_EMAIL,
      displayName: env.ADMIN_DISPLAY_NAME,
      role: 'owner',
      passwordHash: null,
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

export async function resolveLocalOwnerActor(db: AppDb): Promise<ActorContext> {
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

/**
 * Compatibility shim retained for existing route signatures. DayDock Desktop
 * runs in local-none auth mode, so any session token argument is ignored and
 * the call always resolves to the single local Owner actor.
 */
export async function resolveWebActorFromSessionToken(
  db: AppDb,
  sessionToken: string | null | undefined,
): Promise<ActorContext | null> {
  void sessionToken
  return resolveLocalOwnerActor(db)
}

export async function resolveWebActorFromRequest(
  db: AppDb,
  request: Request,
): Promise<ActorContext | null> {
  void request
  return resolveLocalOwnerActor(db)
}

export async function requireWebActor(db: AppDb, request: Request): Promise<ActorContext> {
  const actor = await resolveWebActorFromRequest(db, request)
  if (!actor) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication required')
  }
  return actor
}
