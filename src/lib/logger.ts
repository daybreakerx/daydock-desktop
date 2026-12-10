const REDACTED_KEYS = new Set([
  'password',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'authorization',
  'cookie',
  'secret',
  'clientsecret',
  'presignedurl',
  'codeverifier',
])

function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[TRUNCATED]'
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1))
  }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(key.toLowerCase())) {
        result[key] = '[REDACTED]'
      } else {
        result[key] = redactValue(val, depth + 1)
      }
    }
    return result
  }
  return value
}

export function logAuditEvent(
  event: string,
  meta: Record<string, unknown> = {},
  level: 'info' | 'warn' | 'error' = 'info',
): void {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...((redactValue(meta) as Record<string, unknown>) ?? {}),
  }
  const line = JSON.stringify(entry)
  if (level === 'error') {
    console.error(line)
  } else if (level === 'warn') {
    console.warn(line)
  } else if (process.env.NODE_ENV !== 'test') {
    console.info(line)
  }
}
