import { readAppEnv } from '@/config/env'
import { verifyHmacSha256 } from '@/lib/crypto'
import { AppError, toErrorResponse } from '@/lib/errors'
import { assertSameOriginRequest, jsonNoStore } from '@/lib/http'
import { assertValidStorageKey, getStorageAdapter } from '@/modules/storage'
import { getLocalPresignSecret } from '@/modules/storage/local'

export const dynamic = 'force-dynamic'

export async function PUT(request: Request): Promise<Response> {
  try {
    assertSameOriginRequest(request)
    const env = readAppEnv()
    if (env.STORAGE_DRIVER !== 'local') {
      return jsonNoStore({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404)
    }

    const url = new URL(request.url)
    const key = url.searchParams.get('key') ?? ''
    const lenStr = url.searchParams.get('len') ?? ''
    const ct = url.searchParams.get('ct') ?? ''
    const expStr = url.searchParams.get('exp') ?? ''
    const sig = url.searchParams.get('sig') ?? ''

    const expectedLen = Number(lenStr)
    const exp = Number(expStr)
    if (!key || !Number.isInteger(expectedLen) || expectedLen <= 0 || !Number.isFinite(exp)) {
      throw new AppError(400, 'INVALID_UPLOAD_URL', 'Malformed local upload signature parameters')
    }
    if (exp < Math.floor(Date.now() / 1000)) {
      throw new AppError(403, 'UPLOAD_URL_EXPIRED', 'Upload URL has expired')
    }

    const safeKey = assertValidStorageKey(key)
    if (!safeKey.startsWith('staging/users/') && !safeKey.startsWith('tmp-imports/users/')) {
      throw new AppError(403, 'FORBIDDEN_KEY', 'Uploads may only target staging prefixes')
    }

    const payload = `${safeKey}:${expectedLen}:${ct}:${exp}`
    if (!verifyHmacSha256(getLocalPresignSecret(), payload, sig)) {
      throw new AppError(403, 'INVALID_SIGNATURE', 'Invalid upload URL signature')
    }

    const reader = request.body?.getReader()
    if (!reader) {
      throw new AppError(400, 'EMPTY_BODY', 'Upload body is required')
    }

    const chunks: Uint8Array[] = []
    let received = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        received += value.byteLength
        if (received > expectedLen) {
          await reader.cancel().catch(() => {})
          throw new AppError(413, 'UPLOAD_SIZE_EXCEEDED', 'Upload exceeds signed content-length')
        }
        chunks.push(value)
      }
    }

    if (received !== expectedLen) {
      throw new AppError(
        400,
        'UPLOAD_SIZE_MISMATCH',
        `Received ${received} bytes, expected ${expectedLen}`,
      )
    }

    const storage = getStorageAdapter()
    const { etag } = await storage.putBuffer(safeKey, Buffer.concat(chunks), ct)
    return new Response(null, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        ...(etag ? { ETag: etag } : {}),
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
