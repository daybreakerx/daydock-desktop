import { readCoreEnv } from '../runtime/context'
import { AppError } from './errors'

export function requireJsonContentType(request: Request): void {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
  if (!contentType.includes('application/json')) {
    throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json')
  }
}

export function assertSameOriginRequest(request: Request): void {
  const secFetchSite = request.headers.get('sec-fetch-site')?.toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    throw new AppError(403, 'FORBIDDEN_ORIGIN', 'Cross-site state-changing request rejected')
  }

  const origin = request.headers.get('origin')
  if (!origin) {
    return
  }

  const env = readCoreEnv()
  const allowed = new Set<string>()
  try {
    allowed.add(new URL(env.APP_URL).origin)
  } catch {
    // ignore
  }
  if (env.NODE_ENV !== 'production') {
    try {
      allowed.add(new URL(request.url).origin)
    } catch {
      // ignore
    }
  }

  if (!allowed.has(origin)) {
    throw new AppError(403, 'FORBIDDEN_ORIGIN', `Cross-origin request rejected: ${origin}`)
  }
}

export function jsonNoStore(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      ...extraHeaders,
    },
  })
}

export const PG_INT32_MAX = 2_147_483_647
export const PG_INT32_MIN = -2_147_483_648

const COMPOSITE_CURSOR_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface CompositeCursor {
  updatedAt: Date
  id: string | null
}

export function parseCompositeCursor(
  raw?: string | null,
): CompositeCursor | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const pipeIndex = trimmed.lastIndexOf('|')
  if (pipeIndex > 0) {
    const isoPart = trimmed.slice(0, pipeIndex)
    const idPart = trimmed.slice(pipeIndex + 1)
    const updatedAt = new Date(isoPart)
    if (Number.isNaN(updatedAt.getTime()) || !COMPOSITE_CURSOR_UUID_RE.test(idPart)) {
      throw new AppError(400, 'INVALID_CURSOR', 'cursor must be a valid ISO timestamp or timestamp|uuid')
    }
    return { updatedAt, id: idPart }
  }
  const updatedAt = new Date(trimmed)
  if (Number.isNaN(updatedAt.getTime())) {
    throw new AppError(400, 'INVALID_CURSOR', 'cursor must be a valid ISO timestamp')
  }
  return { updatedAt, id: null }
}

export function formatCompositeCursor(updatedAt: Date, id: string): string {
  return `${updatedAt.toISOString()}|${id}`
}

export async function readBoundedTextBody(
  request: Request,
  maxBytes: number,
  options?: { allowEmpty?: boolean },
): Promise<string> {
  const declaredLen = request.headers.get('content-length')
  if (declaredLen !== null) {
    const parsedLen = Number(declaredLen)
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes`)
    }
  }

  const reader = request.body?.getReader()
  if (!reader) {
    if (options?.allowEmpty) {
      return ''
    }
    throw new AppError(400, 'INVALID_JSON', 'Request body is required')
  }

  const chunks: Uint8Array[] = []
  let totalBytes = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new AppError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  }

  return Buffer.concat(chunks).toString('utf8')
}

export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number,
): Promise<unknown> {
  const rawText = await readBoundedTextBody(request, maxBytes)
  try {
    return JSON.parse(rawText)
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON')
  }
}

export function escapeLikePattern(input: string): string {
  if (input.includes('\u0000')) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Search query contains invalid NUL character')
  }
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

const WINDOWS_RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'CONIN$',
  'CONOUT$',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
])

export function sanitizeExportSegment(
  rawName: string,
  fallback: string,
  shortId?: string,
): string {
  let cleaned = rawName
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/g, '')

  const stem = (cleaned.split('.')[0] ?? '').trim().toUpperCase()
  if (
    !cleaned ||
    WINDOWS_RESERVED_NAMES.has(cleaned.toUpperCase()) ||
    WINDOWS_RESERVED_NAMES.has(stem)
  ) {
    cleaned = fallback
  }

  return shortId ? `${cleaned}_${shortId.slice(0, 8)}` : cleaned
}
