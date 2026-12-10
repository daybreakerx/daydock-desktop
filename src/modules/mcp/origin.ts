import { readAppEnv } from '@/config/env'
import { AppError } from '@/lib/errors'

/**
 * Enforces MCP Streamable HTTP Origin validation:
 * - Missing Origin header (CLI, IDE, server-to-server) is permitted.
 * - Present Origin header MUST match APP_URL origin or explicit MCP_ALLOWED_ORIGINS.
 */
export function assertValidMcpOrigin(request: Request): void {
  const origin = request.headers.get('origin')
  if (!origin) {
    return
  }

  const env = readAppEnv()
  const allowed = new Set<string>()
  try {
    allowed.add(new URL(env.APP_URL).origin)
  } catch {
    // ignore malformed env
  }

  if (env.NODE_ENV !== 'production') {
    try {
      allowed.add(new URL(request.url).origin)
    } catch {
      // ignore
    }
  }

  for (const extra of env.MCP_ALLOWED_ORIGINS_LIST) {
    try {
      allowed.add(new URL(extra).origin)
    } catch {
      // ignore invalid entries
    }
  }

  if (!allowed.has(origin)) {
    throw new AppError(403, 'FORBIDDEN_ORIGIN', `Origin not allowed for MCP endpoint: ${origin}`)
  }
}
