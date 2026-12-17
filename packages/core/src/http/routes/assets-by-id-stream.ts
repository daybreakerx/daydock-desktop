import { getCoreDb as getDb } from '../../runtime/context'
import { toErrorResponse } from '../../lib/errors'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'
import { getStorageAdapter } from '../../modules/storage/index'
import { getOwnedReadyAsset } from '../../modules/storage/assets'


function parseSingleByteRange(
  rangeHeader: string,
  totalSize: number,
): { start: number; end: number } | null {
  if (totalSize <= 0) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!match) return null

  const startStr = match[1] ?? ''
  const endStr = match[2] ?? ''

  if (startStr === '' && endStr === '') return null

  if (startStr === '') {
    const suffixLength = Number(endStr)
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return null
    const start = Math.max(0, totalSize - suffixLength)
    return { start, end: totalSize - 1 }
  }

  const start = Number(startStr)
  const end = endStr === '' ? totalSize - 1 : Math.min(Number(endStr), totalSize - 1)
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= totalSize || end < start) {
    return null
  }
  return { start, end }
}

function buildSafeDisposition(filename: string, forceAttachment: boolean): string {
  const disposition = forceAttachment ? 'attachment' : 'inline'
  const asciiSafe = filename
    .replace(/["\\\r\n\u0000-\u001f\u007f]/g, '_')
    .replace(/[^\x20-\x7e]/g, '_')
    .slice(0, 120)
  const utf8Encoded = encodeURIComponent(filename.replace(/[\r\n\u0000-\u001f\u007f]/g, '_').slice(0, 120))
  return `${disposition}; filename="${asciiSafe}"; filename*=UTF-8''${utf8Encoded}`
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const { id } = await context.params
    const asset = await getOwnedReadyAsset(db, actor, id)

    const url = new URL(request.url)
    const forceDownload = url.searchParams.get('download') === '1'
    const isSafeInline =
      asset.mimeType.startsWith('audio/') ||
      asset.mimeType === 'video/mp4' ||
      asset.mimeType === 'video/webm' ||
      asset.mimeType === 'application/pdf' ||
      asset.mimeType === 'image/png' ||
      asset.mimeType === 'image/jpeg' ||
      asset.mimeType === 'image/webp'

    const storage = getStorageAdapter()

    // In cloud R2 mode, redirect to short-lived presigned GET URL so large audio streams
    // bypass Vercel Serverless response body limits and get native R2 Range 206 support.
    if (storage.driver === 'r2') {
      const signedUrl = await storage.presignGet(asset.storageKey, {
        expiresInSeconds: 600,
        filename: asset.originalName,
        disposition: forceDownload || !isSafeInline ? 'attachment' : 'inline',
      })
      return new Response(null, {
        status: 302,
        headers: {
          Location: signedUrl,
          'Cache-Control': 'no-store',
        },
      })
    }

    const head = await storage.headObject(asset.storageKey)
    if (!head.exists || head.size === undefined) {
      return Response.json(
        { error: { code: 'OBJECT_NOT_FOUND', message: 'Stored file missing' } },
        { status: 404 },
      )
    }

    const totalSize = head.size
    const commonHeaders: Record<string, string> = {
      'Content-Type': asset.mimeType,
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=60',
      'Content-Disposition': buildSafeDisposition(asset.originalName, forceDownload || !isSafeInline),
    }

    const rangeHeader = request.headers.get('range')
    if (rangeHeader) {
      const parsedRange = parseSingleByteRange(rangeHeader, totalSize)
      if (!parsedRange) {
        return new Response(null, {
          status: 416,
          headers: {
            'Content-Range': `bytes */${totalSize}`,
            'Accept-Ranges': 'bytes',
          },
        })
      }

      const slice = await storage.getRange(asset.storageKey, parsedRange.start, parsedRange.end)
      return new Response(Buffer.from(slice.body), {
        status: 206,
        headers: {
          ...commonHeaders,
          'Content-Range': `bytes ${slice.start}-${slice.end}/${slice.totalSize}`,
          'Content-Length': String(slice.body.byteLength),
        },
      })
    }

    const fullBuf = await storage.getBuffer(asset.storageKey)
    return new Response(new Uint8Array(fullBuf), {
      status: 200,
      headers: {
        ...commonHeaders,
        'Content-Length': String(fullBuf.byteLength),
      },
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
