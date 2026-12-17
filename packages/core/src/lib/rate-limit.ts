import { AppError } from './errors'
import { getOptionalCoreRuntime } from '../runtime/context'

interface Bucket {
  timestamps: number[]
}

const MAX_BUCKETS = 5_000

const globalForRateLimit = globalThis as typeof globalThis & {
  __daydockRateLimitBuckets?: Map<string, Bucket>
}

function getBuckets(): Map<string, Bucket> {
  if (!globalForRateLimit.__daydockRateLimitBuckets) {
    globalForRateLimit.__daydockRateLimitBuckets = new Map()
  }
  return globalForRateLimit.__daydockRateLimitBuckets
}

/**
 * Extracts client IP preferring edge-platform-authoritative headers
 * (Vercel / Cloudflare) so spoofed leftmost X-Forwarded-For values cannot
 * trivially bypass IP rate limiting or forge audit logs.
 */
export function extractClientIp(request: Request): string {
  const runtimeMode = getOptionalCoreRuntime()?.getEnv().RUNTIME_MODE ?? 'cloud'
  if (runtimeMode === 'local') {
    const realIp = request.headers.get('x-real-ip')?.trim()
    if (realIp) return realIp.slice(0, 80)
    return '127.0.0.1'
  }

  const vercelIp = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim()
  if (vercelIp) return vercelIp.slice(0, 80)

  const cfIp = request.headers.get('cf-connecting-ip')?.trim()
  if (cfIp) return cfIp.slice(0, 80)

  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) return realIp.slice(0, 80)

  // Only fall back to rightmost X-Forwarded-For hop when running behind a reverse proxy
  const xff = request.headers.get('x-forwarded-for')
  if (xff) {
    const parts = xff
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const last = parts[parts.length - 1]
    if (last) return last.slice(0, 80)
  }

  return 'unknown'
}

export function enforceRateLimit(options: {
  key: string
  limit: number
  windowMs: number
}): void {
  if (process.env.NODE_ENV === 'test' && process.env.DAYDOCK_ENABLE_TEST_RATE_LIMIT !== '1') {
    return
  }
  const buckets = getBuckets()
  const now = Date.now()
  const cutoff = now - options.windowMs

  const existing = buckets.get(options.key)
  if (!existing && buckets.size >= MAX_BUCKETS) {
    // O(1) bounded eviction: remove oldest inserted entries from Map iteration order
    let toEvict = Math.max(1, buckets.size - MAX_BUCKETS + 1)
    for (const oldestKey of buckets.keys()) {
      buckets.delete(oldestKey)
      toEvict -= 1
      if (toEvict <= 0) break
    }
  }

  const bucket = existing ?? { timestamps: [] }
  bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff)

  if (bucket.timestamps.length >= options.limit) {
    throw new AppError(
      429,
      'RATE_LIMITED',
      'Too many requests. Please wait a moment and try again.',
    )
  }

  bucket.timestamps.push(now)
  // Refresh LRU insertion order
  if (existing) {
    buckets.delete(options.key)
  }
  buckets.set(options.key, bucket)
}

export function resetRateLimitBucketsForTest(): void {
  getBuckets().clear()
}
