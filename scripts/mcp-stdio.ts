import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { getLocalDataPaths } from '@/config/data-dir'
import { readAppEnv } from '@/config/env'
import { createStandalonePgliteConnection, getDb, type AppDb } from '@/db/client'
import { isPidAlive, readRuntimeBridge, removeRuntimeBridge } from '@/db/pglite-lock'
import { AppError } from '@/lib/errors'
import { ensurePrimaryOwner } from '@/modules/auth/service'
import { ALL_WEB_SCOPES, type ActorContext } from '@/modules/auth/types'
import {
  ingestLocalFileForLocalMcp,
  ingestLocalFileToolInput,
  LOCAL_INGEST_TOOL_META,
} from '@/modules/mcp/local-ingest'
import { invokeRegisteredMcpTool } from '@/modules/mcp/registry'
import {
  listResumePdfResources,
  readRegisteredMcpResource,
  type McpResourceBlobResult,
} from '@/modules/mcp/resources'
import { createInterviewHubMcpServer } from '@/modules/mcp/server'
import { getStorageAdapter } from '@/modules/storage'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function isConnectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const e = err as { code?: string; cause?: { code?: string }; name?: string }
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return false
  const code = e.code ?? e.cause?.code ?? ''
  return (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_SOCKET'
  )
}

async function tryCallWebBridge<TResult>(
  payload: Record<string, unknown>,
  options: { timeoutMs?: number; allowRetry?: boolean } = {},
): Promise<{ handled: true; result: TResult } | { handled: false }> {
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
  const retryDelays = options.allowRetry === false ? [0] : [0, 200, 500]
  const timeoutMs = options.timeoutMs ?? 15_000

  for (const delay of retryDelays) {
    if (delay > 0) await sleep(delay)
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Bridge-Secret': bridge.secret,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      })

      const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
      if (!contentType.includes('application/json')) {
        if (response.status === 404) {
          await removeRuntimeBridge(paths, bridge.instanceId)
          return { handled: false }
        }
        throw new AppError(
          response.status >= 400 ? response.status : 502,
          'BRIDGE_NON_JSON_RESPONSE',
          `Local MCP bridge returned non-JSON HTTP ${response.status}`,
        )
      }

      const body = (await response.json()) as {
        result?: TResult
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

      return { handled: true, result: body.result as TResult }
    } catch (err) {
      if (err instanceof AppError) {
        throw err
      }
      if (!isConnectionError(err)) {
        // Never blindly retry timeouts/aborts after the request body may already have been processed
        throw new AppError(
          504,
          'BRIDGE_TIMEOUT',
          'Local MCP bridge timed out or failed after dispatching the request',
        )
      }
      // Connection refused / transient HMR hiccup — retry briefly before falling back to direct lock
    }
  }

  return { handled: false }
}

async function runWithLocalActor<T>(
  fn: (db: AppDb, actor: ActorContext) => Promise<T>,
): Promise<T> {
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
    return fn(db, actor)
  }

  const conn = await createStandalonePgliteConnection({
    role: 'mcp-cli',
    lockTimeoutMs: 10_000,
  })
  try {
    const owner = await ensurePrimaryOwner(conn.db)
    const actor: ActorContext = {
      userId: owner.id,
      email: owner.email,
      displayName: owner.displayName,
      role: owner.role,
      authType: 'local-owner',
      scopes: [...ALL_WEB_SCOPES],
    }
    return await fn(conn.db, actor)
  } finally {
    await conn.close()
  }
}

async function executeLocalToolCall(toolName: string, args: unknown): Promise<unknown> {
  const env = readAppEnv()
  if (env.DB_DRIVER === 'pglite') {
    const isLocalIngest = toolName === LOCAL_INGEST_TOOL_META.name
    const bridged = await tryCallWebBridge(
      { action: 'tool', toolName, args },
      {
        timeoutMs: isLocalIngest ? 60_000 : 15_000,
        allowRetry: !isLocalIngest,
      },
    )
    if (bridged.handled) {
      return bridged.result
    }
  }

  return runWithLocalActor(async (db, actor) => {
    if (toolName === LOCAL_INGEST_TOOL_META.name) {
      const parsed = ingestLocalFileToolInput.safeParse(args ?? {})
      if (!parsed.success) {
        throw new AppError(422, 'VALIDATION_ERROR', 'Invalid ingest_local_file arguments')
      }
      return ingestLocalFileForLocalMcp(db, getStorageAdapter(), actor, parsed.data)
    }
    return invokeRegisteredMcpTool(db, actor, toolName, args)
  })
}

async function executeLocalListResources() {
  const env = readAppEnv()
  if (env.DB_DRIVER === 'pglite') {
    const bridged = await tryCallWebBridge<
      Array<{ uri: string; name: string; description: string; mimeType: string }>
    >({ action: 'list_resources' })
    if (bridged.handled) {
      return bridged.result
    }
  }
  return runWithLocalActor((db, actor) => listResumePdfResources(db, actor))
}

async function executeLocalReadResource(uri: string): Promise<McpResourceBlobResult> {
  const env = readAppEnv()
  if (env.DB_DRIVER === 'pglite') {
    const bridged = await tryCallWebBridge<McpResourceBlobResult>(
      {
        action: 'read_resource',
        uri,
      },
      { timeoutMs: 60_000 },
    )
    if (bridged.handled) {
      return bridged.result
    }
  }
  return runWithLocalActor((db, actor) => readRegisteredMcpResource(db, actor, uri))
}

async function main() {
  const env = readAppEnv()
  const includeLocalIngestTool =
    env.RUNTIME_MODE === 'local' &&
    env.AUTH_MODE === 'local-none' &&
    env.LOCAL_INGEST_ALLOWED_DIRS_LIST.length > 0

  const server = createInterviewHubMcpServer(executeLocalToolCall, {
    includeLocalIngestTool,
    listResumeResources: executeLocalListResources,
    readResource: executeLocalReadResource,
  })
  const transport = new StdioServerTransport()
  await server.connect(transport)
}

main().catch((err) => {
  console.error('[InterviewHub][mcp-stdio] Fatal error:', err)
  process.exit(1)
})
