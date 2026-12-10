import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { getDb } from '@/db/client'
import { AppError, toErrorResponse } from '@/lib/errors'
import { jsonNoStore, readBoundedJsonBody } from '@/lib/http'
import { assertValidMcpOrigin } from '@/modules/mcp/origin'
import { createDirectDbMcpServer } from '@/modules/mcp/server'
import { authenticateRemoteMcpRequest } from '@/modules/mcp/tokens'

export const dynamic = 'force-dynamic'

const MCP_JSON_MAX_BYTES = 524_288

function withStrictHeaders(response: Response): Response {
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'no-store')
  headers.delete('Access-Control-Allow-Origin')
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

async function handleUnsupportedMethod(request: Request): Promise<Response> {
  try {
    assertValidMcpOrigin(request)
    const db = await getDb()
    await authenticateRemoteMcpRequest(db, request)
    return jsonNoStore(
      {
        error: {
          code: 'METHOD_NOT_ALLOWED',
          message: 'Stateless MCP endpoint only accepts POST requests',
        },
      },
      405,
      { Allow: 'POST' },
    )
  } catch (error) {
    return toErrorResponse(error)
  }
}

export async function GET(request: Request): Promise<Response> {
  return handleUnsupportedMethod(request)
}

export async function DELETE(request: Request): Promise<Response> {
  return handleUnsupportedMethod(request)
}

export async function POST(request: Request): Promise<Response> {
  try {
    assertValidMcpOrigin(request)
    const db = await getDb()
    const actor = await authenticateRemoteMcpRequest(db, request)

    const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
    if (!contentType.includes('application/json')) {
      throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json')
    }

    const parsedBody = await readBoundedJsonBody(request, MCP_JSON_MAX_BYTES)
    const server = createDirectDbMcpServer(db, actor)
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })

    try {
      await server.connect(transport)
      const response = await transport.handleRequest(request, { parsedBody })
      return withStrictHeaders(response)
    } finally {
      await Promise.allSettled([transport.close(), server.close()])
    }
  } catch (error) {
    return toErrorResponse(error)
  }
}
