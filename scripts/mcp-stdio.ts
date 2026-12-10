import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { getLocalDataPaths } from '@/config/data-dir'
import { readAppEnv } from '@/config/env'
import { createStandalonePgliteConnection, getDb } from '@/db/client'
import { isPidAlive, readRuntimeBridge, removeRuntimeBridge } from '@/db/pglite-lock'
import { AppError } from '@/lib/errors'
import { ensurePrimaryOwner } from '@/modules/auth/service'
import { ALL_WEB_SCOPES, type ActorContext } from '@/modules/auth/types'
import { invokeRegisteredMcpTool } from '@/modules/mcp/registry'
import { createInterviewHubMcpServer } from '@/modules/mcp/server'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function tryCallWebBridge(
  toolName: string,
  args: unknown,
): Promise<{ handled: true; result: unknown } | { handled: false }> {
  const paths = getLocalDataPaths()
  const bridge = await readRuntimeBridge(paths)
  if (!bridge) {
    return { handled: false }
  }

  // Never transmit bridge secret to a port if the recorded Web PID is no longer alive
  if (!isPidAlive(bridge.pid)) {
    await removeRuntimeBridge(paths, bridge.instanceId)
    return { handled: false }
  }

  const endpoint = `http://127.0.0.1:${bridge.port}/api/internal/mcp-bridge`
  const retryDelays = [0, 200, 500]

  for (const delay of retryDelays) {
    if (delay > 0) await sleep(delay)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bridge-Secret': bridge.secret,
        },
        body: JSON.stringify({ toolName, args }),
        signal: AbortSignal.timeout(10_000),
      })

      const body = (await response.json()) as {
        result?: unknown
        error?: { code?: string; message?: string; details?: Record<string, unknown> }
      }

      if (!response.ok) {
        if (response.status === 401 || response.status === 404) {
          // Stale bridge file pointing to another server or restarted instance
          await removeRuntimeBridge(paths, bridge.instanceId)
          return { handled: false }
        }
        throw new AppError(
          response.status,
          body.error?.code ?? 'BRIDGE_ERROR',
          body.error?.message ?? `Local MCP bridge returned HTTP ${response.status}`,
          body.error?.details ? { details: body.error.details } : undefined,
        )
      }

      return { handled: true, result: body.result }
    } catch (err) {
      if (err instanceof AppError) {
        throw err
      }
      // Connection refused / transient HMR hiccup — retry briefly before falling back to direct lock
    }
  }

  return { handled: false }
}

async function executeLocalToolCall(toolName: string, args: unknown): Promise<unknown> {
  const env = readAppEnv()

  if (env.DB_DRIVER === 'postgres') {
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
    return invokeRegisteredMcpTool(db, actor, toolName, args)
  }

  // 1. Prefer running local Web server bridge (zero lock contention)
  const bridged = await tryCallWebBridge(toolName, args)
  if (bridged.handled) {
    return bridged.result
  }

  // 2. Otherwise acquire ephemeral PGlite ownership lock for this single call
  const conn = await createStandalonePgliteConnection({
    role: 'mcp-cli',
    lockTimeoutMs: 10_000,
  })
  try {
    // Double-check if Web server started while we were waiting
    const owner = await ensurePrimaryOwner(conn.db)
    const actor: ActorContext = {
      userId: owner.id,
      email: owner.email,
      displayName: owner.displayName,
      role: owner.role,
      authType: 'local-owner',
      scopes: [...ALL_WEB_SCOPES],
    }
    return await invokeRegisteredMcpTool(conn.db, actor, toolName, args)
  } finally {
    await conn.close()
  }
}

async function main() {
  const server = createInterviewHubMcpServer(executeLocalToolCall)
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch((err) => {
  console.error('[InterviewHub][mcp-stdio] Fatal error:', err)
  process.exit(1)
})
