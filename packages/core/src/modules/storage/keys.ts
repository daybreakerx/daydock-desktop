import type { AssetCategory } from './types'

const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-]{1,80}$/
const SAFE_EXT_RE = /^[a-z0-9]{1,12}$/

function assertSafeSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT_RE.test(value)) {
    throw new Error(`Invalid storage key segment for ${label}`)
  }
  return value
}

export function normalizeExtension(ext: string): string {
  const cleaned = ext.replace(/^\./, '').toLowerCase()
  if (!SAFE_EXT_RE.test(cleaned)) {
    throw new Error(`Invalid file extension: ${ext}`)
  }
  return cleaned
}

/**
 * Literal lifecycle prefixes for Cloudflare R2 compatibility (no wildcard rules):
 * - assets/users/...      : Permanent assets (no lifecycle expiration)
 * - staging/users/...     : Upload staging (R2 lifecycle: 1-day expiration)
 * - tmp-imports/users/... : .daydock.zip import staging (R2 lifecycle: 1-day expiration)
 */
export function buildPermanentAssetKey(
  userId: string,
  category: AssetCategory,
  assetId: string,
  ext: string,
): string {
  return `assets/users/${assertSafeSegment(userId, 'userId')}/${assertSafeSegment(category, 'category')}/${assertSafeSegment(assetId, 'assetId')}.${normalizeExtension(ext)}`
}

export function buildStagingAssetKey(userId: string, assetId: string): string {
  return `staging/users/${assertSafeSegment(userId, 'userId')}/${assertSafeSegment(assetId, 'assetId')}`
}

export function buildImportStagingKey(userId: string, importId: string): string {
  return `tmp-imports/users/${assertSafeSegment(userId, 'userId')}/${assertSafeSegment(importId, 'importId')}.daydock.zip`
}

export function assertValidStorageKey(key: string): string {
  if (
    !key ||
    key.startsWith('/') ||
    key.includes('..') ||
    key.includes('\\') ||
    key.includes('\0')
  ) {
    throw new Error(`Unsafe storage key rejected: ${key}`)
  }
  const allowedPrefix =
    key.startsWith('assets/users/') ||
    key.startsWith('staging/users/') ||
    key.startsWith('tmp-imports/users/')
  if (!allowedPrefix) {
    throw new Error(`Storage key outside allowed lifecycle prefixes: ${key}`)
  }
  return key
}
