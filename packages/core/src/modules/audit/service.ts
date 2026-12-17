import { randomUUID } from 'node:crypto'
import { and, desc, eq, like, lt, or } from 'drizzle-orm'
import type { AppDb } from '../../db/types'
import { auditLogs } from '../../db/schema'
import { AppError } from '../../lib/errors'
import { escapeLikePattern } from '../../lib/http'
import { logAuditEvent } from '../../lib/logger'
import type { ActorContext } from '../auth/types'

const SENSITIVE_KEY_PATTERN =
  /(password|secret|token|cookie|authorization|presigned|signedurl|codeverifier|markdown|contentmd|htmlsnapshot|extractedtext|transcript)/i

function sanitizeAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]'
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    if (value.length > 300) {
      return `${value.slice(0, 300)}…`
    }
    return value
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeAuditValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]'
      } else {
        out[k] = sanitizeAuditValue(v, depth + 1)
      }
    }
    return out
  }
  return String(value)
}

export function sanitizeAuditMeta(meta: Record<string, unknown> = {}): Record<string, unknown> {
  return (sanitizeAuditValue(meta, 0) as Record<string, unknown>) ?? {}
}

export async function recordAuditLog(
  db: AppDb,
  input: {
    userId: string | null
    event: string
    actorType: string
    ip?: string | null
    metaJson?: Record<string, unknown>
    level?: 'info' | 'warn' | 'error'
  },
): Promise<void> {
  const safeMeta = sanitizeAuditMeta(input.metaJson ?? {})
  logAuditEvent(
    input.event,
    {
      userId: input.userId,
      actorType: input.actorType,
      ip: input.ip ?? null,
      ...safeMeta,
    },
    input.level ?? 'info',
  )

  await db.insert(auditLogs).values({
    id: randomUUID(),
    userId: input.userId,
    event: input.event.slice(0, 120),
    actorType: input.actorType.slice(0, 60),
    ip: input.ip ? input.ip.slice(0, 80) : null,
    metaJson: safeMeta,
  })
}

export interface AuditLogItem {
  id: string
  event: string
  actorType: string
  ip: string | null
  metaJson: Record<string, unknown>
  createdAt: Date
}

function parseCompositeCursor(cursor: string): { createdAt: Date; id: string | null } {
  const pipeIdx = cursor.indexOf('|')
  const tsPart = pipeIdx >= 0 ? cursor.slice(0, pipeIdx) : cursor
  const idPart = pipeIdx >= 0 ? cursor.slice(pipeIdx + 1) : null
  const createdAt = new Date(tsPart)
  if (Number.isNaN(createdAt.getTime())) {
    throw new AppError(400, 'INVALID_CURSOR', 'Invalid audit log cursor')
  }
  if (
    idPart &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idPart)
  ) {
    throw new AppError(400, 'INVALID_CURSOR', 'Invalid audit log cursor id')
  }
  return { createdAt, id: idPart }
}

export async function listAuditLogs(
  db: AppDb,
  actor: ActorContext,
  options: {
    eventPrefix?: string
    limit?: number
    cursor?: string
  } = {},
): Promise<{ items: AuditLogItem[]; nextCursor: string | null }> {
  const limit = Math.max(1, Math.min(options.limit ?? 50, 100))
  const conditions = [eq(auditLogs.userId, actor.userId)]

  if (options.eventPrefix?.trim()) {
    const escaped = escapeLikePattern(options.eventPrefix.trim())
    conditions.push(like(auditLogs.event, `${escaped}%`))
  }

  if (options.cursor) {
    const parsed = parseCompositeCursor(options.cursor)
    if (parsed.id) {
      conditions.push(
        or(
          lt(auditLogs.createdAt, parsed.createdAt),
          and(eq(auditLogs.createdAt, parsed.createdAt), lt(auditLogs.id, parsed.id)),
        )!,
      )
    } else {
      conditions.push(lt(auditLogs.createdAt, parsed.createdAt))
    }
  }

  const rows = await db
    .select({
      id: auditLogs.id,
      event: auditLogs.event,
      actorType: auditLogs.actorType,
      ip: auditLogs.ip,
      metaJson: auditLogs.metaJson,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(and(...conditions))
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]

  return {
    items: page.map((row) => ({
      ...row,
      metaJson: sanitizeAuditMeta((row.metaJson as Record<string, unknown>) ?? {}),
    })),
    nextCursor: hasMore && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
  }
}
