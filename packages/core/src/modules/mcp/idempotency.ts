import { randomUUID } from 'node:crypto'
import { and, eq, gt, lte } from 'drizzle-orm'
import type { AppDb } from '../../db/types'
import { mcpIdempotencyKeys } from '../../db/schema'
import { sha256Hex } from '../../lib/crypto'
import { AppError } from '../../lib/errors'
import type { ActorContext } from '../auth/types'

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000
const IN_FLIGHT_SENTINEL = '__daydock_in_progress__'

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

export async function withMcpIdempotency<T>(
  db: AppDb,
  actor: ActorContext,
  toolName: string,
  idempotencyKey: string | undefined,
  canonicalPayload: unknown,
  execute: () => Promise<T>,
): Promise<{ result: T; replayed: boolean }> {
  if (!idempotencyKey) {
    return { result: await execute(), replayed: false }
  }

  const fingerprint = sha256Hex(stableStringify(canonicalPayload))
  const now = new Date()
  const expiresAt = new Date(now.getTime() + IDEMPOTENCY_TTL_MS)

  // Clean up any expired entry for this key so unique constraint never blocks reuse after TTL
  await db
    .delete(mcpIdempotencyKeys)
    .where(
      and(
        eq(mcpIdempotencyKeys.userId, actor.userId),
        eq(mcpIdempotencyKeys.toolName, toolName),
        eq(mcpIdempotencyKeys.idempotencyKey, idempotencyKey),
        lte(mcpIdempotencyKeys.expiresAt, now),
      ),
    )

  const reservationId = randomUUID()
  const reserved = await db
    .insert(mcpIdempotencyKeys)
    .values({
      id: reservationId,
      userId: actor.userId,
      toolName,
      idempotencyKey,
      requestFingerprint: fingerprint,
      responseJson: { [IN_FLIGHT_SENTINEL]: true },
      expiresAt,
    })
    .onConflictDoNothing()
    .returning({ id: mcpIdempotencyKeys.id })

  if (reserved.length === 0) {
    // Another request already claimed or completed this key
    const existingRows = await db
      .select()
      .from(mcpIdempotencyKeys)
      .where(
        and(
          eq(mcpIdempotencyKeys.userId, actor.userId),
          eq(mcpIdempotencyKeys.toolName, toolName),
          eq(mcpIdempotencyKeys.idempotencyKey, idempotencyKey),
          gt(mcpIdempotencyKeys.expiresAt, now),
        ),
      )
      .limit(1)

    const existing = existingRows[0]
    if (!existing) {
      throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Concurrent idempotency conflict; please retry')
    }
    if (existing.requestFingerprint !== fingerprint) {
      throw new AppError(
        409,
        'IDEMPOTENCY_CONFLICT',
        `idempotencyKey "${idempotencyKey}" was already used with a different payload`,
      )
    }
    const stored = existing.responseJson as Record<string, unknown>
    if (stored[IN_FLIGHT_SENTINEL] === true) {
      throw new AppError(
        409,
        'IDEMPOTENCY_IN_PROGRESS',
        `A request with idempotencyKey "${idempotencyKey}" is currently in progress`,
      )
    }
    return { result: existing.responseJson as T, replayed: true }
  }

  try {
    const result = await execute()
    await db
      .update(mcpIdempotencyKeys)
      .set({ responseJson: result as Record<string, unknown> })
      .where(eq(mcpIdempotencyKeys.id, reservationId))
    return { result, replayed: false }
  } catch (err) {
    // Release reservation so caller can retry cleanly after transient failure
    await db
      .delete(mcpIdempotencyKeys)
      .where(eq(mcpIdempotencyKeys.id, reservationId))
      .catch(() => {})
    throw err
  }
}
