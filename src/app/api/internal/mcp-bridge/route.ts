import { z } from 'zod'
import { readAppEnv } from '@/config/env'
import { getActiveRuntimeBridge, getDb } from '@/db/client'
import { safeEqualStrings } from '@/lib/crypto'
import { AppError, toErrorResponse } from '@/lib/errors'
import { jsonNoStore, readBoundedJsonBody } from '@/lib/http'
import { ensurePrimaryOwner } from '@/modules/auth/service'
import { ALL_WEB_SCOPES, type ActorContext } from '@/modules/auth/types'
import { invokeRegisteredMcpTool } from '@/modules/mcp/registry'

export const dynamic = 'force-dynamic'

const bridgeRequestSchema = z.strictObject({
  toolName: z.string().min(1).max(120),
  args: z.unknown().optional(),
})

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

    const result = await invokeRegisteredMcpTool(db, actor, parsed.data.toolName, parsed.data.args)
    return jsonNoStore({ result })
  } catch (error) {
    return toErrorResponse(error)
  }
}
