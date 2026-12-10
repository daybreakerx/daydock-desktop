import { AppError } from './errors'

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
 * Extracts the client IP for local single-user rate limiting. DayDock only
 * listens on loopback, so x-real-ip is the only trusted hint; requests without
 * it fall back to 127.0.0.1.
 */
export function extractClientIp(request: Request): string {
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) return realIp.slice(0, 80)

  return '127.0.0.1'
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
