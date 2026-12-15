export interface ParsedApiError {
  message: string
  code: string | null
  isVersionConflict: boolean
}

export async function safeJson<T = unknown>(res: Response): Promise<T | null> {
  try {
    const text = await res.text()
    if (!text) return null
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

export function parseApiError(
  res: Response,
  body: unknown,
  fallback = '操作失败，请稍后重试',
): ParsedApiError {
  const errObj =
    body && typeof body === 'object' && 'error' in body
      ? (body as { error?: { code?: unknown; message?: unknown } }).error
      : undefined

  const code = typeof errObj?.code === 'string' ? errObj.code : null
  const rawMessage = typeof errObj?.message === 'string' ? errObj.message.trim() : ''
  const isVersionConflict = res.status === 409 || code === 'VERSION_CONFLICT'

  if (isVersionConflict) {
    return {
      code: code ?? 'VERSION_CONFLICT',
      isVersionConflict: true,
      message: '内容已在其他窗口或 AI 助手中更新，请刷新页面获取最新数据后重试。',
    }
  }

  return {
    code,
    isVersionConflict: false,
    message: rawMessage || fallback,
  }
}

export function safeRandomId(prefix = 'id'): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function sanitizeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}
