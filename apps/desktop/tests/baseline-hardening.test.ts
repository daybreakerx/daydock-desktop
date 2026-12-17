import { describe, expect, it } from 'vitest'
import { AppError, toErrorResponse } from '@daydock/core/lib/errors'
import {
  escapeLikePattern,
  formatCompositeCursor,
  parseCompositeCursor,
  readBoundedTextBody,
} from '@daydock/core/lib/http'

describe('baseline hardening helpers', () => {
  it('escapeLikePattern escapes wildcards and rejects NUL bytes', () => {
    expect(escapeLikePattern('100%_test\\path')).toBe('100\\%\\_test\\\\path')
    expect(() => escapeLikePattern('abc\u0000def')).toThrow(AppError)
    try {
      escapeLikePattern('\u0000')
    } catch (err) {
      expect(err).toBeInstanceOf(AppError)
      expect((err as AppError).status).toBe(400)
      expect((err as AppError).code).toBe('VALIDATION_ERROR')
    }
  })

  it('toErrorResponse maps PG 22021 and 22003 errors to 400 VALIDATION_ERROR', async () => {
    const res1 = toErrorResponse({ code: '22021', message: 'invalid byte sequence' })
    expect(res1.status).toBe(400)
    const body1 = (await res1.json()) as { error: { code: string } }
    expect(body1.error.code).toBe('VALIDATION_ERROR')

    const res2 = toErrorResponse({ cause: { code: '22003' }, message: 'out of range' })
    expect(res2.status).toBe(400)
    const body2 = (await res2.json()) as { error: { code: string } }
    expect(body2.error.code).toBe('VALIDATION_ERROR')
  })

  it('parseCompositeCursor supports legacy ISO and composite timestamp|uuid cursors', () => {
    const dt = new Date('2026-12-15T12:00:00.000Z')
    const id = '11111111-2222-3333-4444-555555555555'
    const formatted = formatCompositeCursor(dt, id)
    expect(formatted).toBe('2026-12-15T12:00:00.000Z|11111111-2222-3333-4444-555555555555')

    const parsedComposite = parseCompositeCursor(formatted)
    expect(parsedComposite?.updatedAt.toISOString()).toBe('2026-12-15T12:00:00.000Z')
    expect(parsedComposite?.id).toBe(id)

    const parsedLegacy = parseCompositeCursor('2026-12-15T12:00:00.000Z')
    expect(parsedLegacy?.updatedAt.toISOString()).toBe('2026-12-15T12:00:00.000Z')
    expect(parsedLegacy?.id).toBeNull()

    expect(() => parseCompositeCursor('2026-12-15T12:00:00.000Z|not-a-uuid')).toThrow(AppError)
    expect(() => parseCompositeCursor('invalid-date')).toThrow(AppError)
  })

  it('readBoundedTextBody enforces byte limits on streamed bodies without Content-Length', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('a'.repeat(64)))
        controller.enqueue(new TextEncoder().encode('b'.repeat(64)))
        controller.close()
      },
    })
    const req = new Request('http://localhost/test', {
      method: 'POST',
      body: stream,
      // @ts-expect-error duplex is required by Node fetch for ReadableStream bodies
      duplex: 'half',
    })
    await expect(readBoundedTextBody(req, 100)).rejects.toMatchObject({
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
    })
  })
})
