import { describe, expect, it } from 'vitest'
import { parseApiError, safeJson, safeRandomId, sanitizeExternalUrl } from '@daydock/ui/lib/api-client'

describe('api-client helpers', () => {
  it('safely parses valid JSON and returns null on HTML/empty responses', async () => {
    const okRes = new Response(JSON.stringify({ ok: true }), { status: 200 })
    expect(await safeJson<{ ok: boolean }>(okRes)).toEqual({ ok: true })

    const htmlRes = new Response('<html>502 Bad Gateway</html>', { status: 502 })
    expect(await safeJson(htmlRes)).toBeNull()

    const emptyRes = new Response(null, { status: 204 })
    expect(await safeJson(emptyRes)).toBeNull()
  })

  it('detects 409 VERSION_CONFLICT and formats a user-friendly Chinese guidance', () => {
    const res = new Response(null, { status: 409 })
    const parsed = parseApiError(res, { error: { code: 'VERSION_CONFLICT', message: 'Stale version' } })
    expect(parsed.isVersionConflict).toBe(true)
    expect(parsed.code).toBe('VERSION_CONFLICT')
    expect(parsed.message).toContain('刷新页面')
  })

  it('falls back cleanly when API returns non-JSON error', () => {
    const res = new Response(null, { status: 500 })
    const parsed = parseApiError(res, null, '保存失败')
    expect(parsed.isVersionConflict).toBe(false)
    expect(parsed.message).toBe('保存失败')
  })

  it('sanitizes external URLs and blocks javascript:/data: protocols', () => {
    expect(sanitizeExternalUrl('https://example.test/careers')).toBe('https://example.test/careers')
    expect(sanitizeExternalUrl('http://example.test')).toBe('http://example.test/')
    expect(sanitizeExternalUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(sanitizeExternalUrl('//evil.com/path')).toBeNull()
    expect(sanitizeExternalUrl('   ')).toBeNull()
    expect(sanitizeExternalUrl(null)).toBeNull()
  })

  it('generates non-empty unique IDs via safeRandomId', () => {
    const a = safeRandomId('evt')
    const b = safeRandomId('evt')
    expect(a.length).toBeGreaterThan(8)
    expect(a).not.toBe(b)
  })
})
