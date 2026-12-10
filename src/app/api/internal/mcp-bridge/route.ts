import { z } from 'zod'
import { readAppEnv } from '@/config/env'
import { getActiveRuntimeBridge, getDb } from '@/db/client'
import { safeEqualStrings } from '@/lib/crypto'
import { AppError, toErrorResponse } from '@/lib/errors'
import { jsonNoStore, readBoundedJsonBody } from '@/lib/http'
import { ensurePrimaryOwner } from '@/modules/auth/service'
import { ALL_WEB_SCOPES, type ActorContext } from '@/modules/auth/types'
import {
  ingestLocalFileForLocalMcp,
  ingestLocalFileToolInput,
  LOCAL_INGEST_TOOL_META,
} from '@/modules/mcp/local-ingest'
import { invokeRegisteredMcpTool } from '@/modules/mcp/registry'
import { listResumePdfResources, readRegisteredMcpResource } from '@/modules/mcp/resources'
import { getStorageAdapter } from '@/modules/storage'

export const dynamic = 'force-dynamic'

const bridgeRequestSchema = z.union([
  z.strictObject({
    action: z.literal('list_resources'),
  }),
  z.strictObject({
    action: z.literal('read_resource'),
    uri: z.string().min(1).max(512),
  }),
  z.strictObject({
    action: z.literal('tool').optional(),
    toolName: z.string().min(1).max(120),
    args: z.unknown().optional(),
  }),
])

function isLoopbackHost(hostHeader: string | null): boolean {
  if (!hostHeader) return false
  const normalized = hostHeader.trim().toLowerCase()
  return (
    normalized === '127.0.0.1' ||
    normalized.startsWith('127.0.0.1:') ||
    normalized === 'localhost' ||
    normalized.startsWith('localhost:') ||
    normalized === '[::1]' ||
    normalized.startsWith('[::1]:')
  )
}

export async function POST(request: Request): Promise<Response> {
  try {
    const env = readAppEnv()
    if (env.AUTH_MODE !== 'local-none' || env.DB_DRIVER !== 'pglite') {
      return jsonNoStore({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404)
    }

    if (!isLoopbackHost(request.headers.get('host'))) {
      throw new AppError(403, 'FORBIDDEN_HOST', 'Local MCP bridge only accepts loopback Host headers')
    }

    const bridge = await getActiveRuntimeBridge()
    const providedSecret = request.headers.get('x-bridge-secret') ?? ''
    if (!bridge || !providedSecret || !safeEqualStrings(providedSecret, bridge.secret)) {
      throw new AppError(401, 'INVALID_BRIDGE_SECRET', 'Invalid or missing local bridge secret')
    }

    const rawBody = await readBoundedJsonBody(request, 524_288)
    const parsed = bridgeRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      throw new AppError(400, 'INVALID_REQUEST', 'Invalid bridge request payload')
    }

    const db = await getDb()
    const owner = await ensurePrimaryOwner(db)
    const actor: ActorContext = {
      userId: owner.id,
      email: owner.email,
      displayName: owner.displayName,
      role: owner.role,
      authType: 'local-owner',
      scopes: [...ALL_WEB_SCOPES],
    }

    if (parsed.data.action === 'list_resources') {
      const result = await listResumePdfResources(db, actor)
      return jsonNoStore({ result })
    }

    if (parsed.data.action === 'read_resource') {
      const result = await readRegisteredMcpResource(db, actor, parsed.data.uri)
      return jsonNoStore({ result })
    }

    if (parsed.data.toolName === LOCAL_INGEST_TOOL_META.name) {
      const input = ingestLocalFileToolInput.safeParse(parsed.data.args ?? {})
      if (!input.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid ingest_local_file arguments')
      }
      const result = await ingestLocalFileForLocalMcp(db, getStorageAdapter(), actor, input.data)
      return jsonNoStore({ result })
    }

    const result = await invokeRegisteredMcpTool(db, actor, parsed.data.toolName, parsed.data.args)
    return jsonNoStore({ result })
  } catch (error) {
    return toErrorResponse(error)
  }
}
