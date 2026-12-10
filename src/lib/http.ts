import { readAppEnv } from '@/config/env'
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

  const env = readAppEnv()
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

export async function readBoundedJsonBody(
  request: Request,
  maxBytes: number,
): Promise<unknown> {
  const declaredLen = request.headers.get('content-length')
  if (declaredLen !== null) {
    const parsedLen = Number(declaredLen)
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes`)
    }
  }

  const reader = request.body?.getReader()
  if (!reader) {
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

  const rawText = Buffer.concat(chunks).toString('utf8')
  try {
    return JSON.parse(rawText)
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON')
  }
}

export function escapeLikePattern(input: string): string {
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
