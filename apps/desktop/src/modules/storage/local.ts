import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getLocalDataPaths } from '@/config/data-dir'
import { readAppEnv } from '@/config/env'
import { sha256Hex, signHmacSha256 } from '@daydock/core/lib/crypto'
import { AppError } from '@daydock/core/lib/errors'
import { assertValidStorageKey } from '@daydock/core/modules/storage/keys'
import type { PresignPutResult, StorageAdapter, StorageHeadResult, StorageRangeResult } from '@daydock/core/modules/storage/types'

const globalForLocalStorage = globalThis as typeof globalThis & {
  __daydockLocalPresignSecret?: string
}

// Cache the HMAC secret on globalThis so `next dev` HMR reloads keep previously
// issued local upload signatures valid.
const EPHEMERAL_LOCAL_SECRET =
  globalForLocalStorage.__daydockLocalPresignSecret ?? randomBytes(32).toString('hex')

globalForLocalStorage.__daydockLocalPresignSecret = EPHEMERAL_LOCAL_SECRET

export function getLocalPresignSecret(): string {
  return EPHEMERAL_LOCAL_SECRET
}

export class LocalStorageAdapter implements StorageAdapter {
  readonly driver = 'local' as const
  private readonly rootDir: string

  constructor(overrideDataDir?: string) {
    this.rootDir = getLocalDataPaths(overrideDataDir).storageDir
  }

  private resolveSafePath(key: string): string {
    const safeKey = assertValidStorageKey(key)
    const fullPath = path.resolve(this.rootDir, safeKey)
    const normalizedRoot = path.resolve(this.rootDir)
    if (!fullPath.startsWith(normalizedRoot + path.sep)) {
      throw new AppError(400, 'INVALID_STORAGE_KEY', 'Storage key escapes storage root')
    }
    return fullPath
  }

  async putBuffer(key: string, data: Buffer | Uint8Array, _contentType?: string): Promise<{ etag?: string }> {
    void _contentType
    const fullPath = this.resolveSafePath(key)
    await fs.mkdir(path.dirname(fullPath), { recursive: true })
    await fs.writeFile(fullPath, data)
    return { etag: sha256Hex(data) }
  }

  async getBuffer(key: string): Promise<Buffer> {
    const fullPath = this.resolveSafePath(key)
    return fs.readFile(fullPath)
  }

  async getRange(key: string, start: number, end: number): Promise<StorageRangeResult> {
    const fullPath = this.resolveSafePath(key)
    const handle = await fs.open(fullPath, 'r')
    try {
      const stat = await handle.stat()
      const totalSize = stat.size
      if (totalSize === 0) {
        return { body: new Uint8Array(0), totalSize: 0, start: 0, end: 0 }
      }
      const clampedStart = Math.max(0, Math.min(start, totalSize - 1))
      const clampedEnd = Math.max(clampedStart, Math.min(end, totalSize - 1))
      const length = clampedEnd - clampedStart + 1
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, clampedStart)
      return {
        body: new Uint8Array(buffer.subarray(0, bytesRead)),
        totalSize,
        start: clampedStart,
        end: clampedStart + bytesRead - 1,
      }
    } finally {
      await handle.close()
    }
  }

  async headObject(key: string): Promise<StorageHeadResult> {
    const fullPath = this.resolveSafePath(key)
    try {
      const stat = await fs.stat(fullPath)
      return {
        exists: true,
        size: stat.size,
        etag: `${stat.size}-${Math.floor(stat.mtimeMs)}`,
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { exists: false }
      }
      throw err
    }
  }

  async promoteStagingObject(
    stagingKey: string,
    targetKey: string,
  ): Promise<{ conditionalCopySupported: boolean }> {
    const src = this.resolveSafePath(stagingKey)
    const dst = this.resolveSafePath(targetKey)
    await fs.mkdir(path.dirname(dst), { recursive: true })
    await fs.rename(src, dst)
    return { conditionalCopySupported: true }
  }

  async deleteObject(key: string): Promise<void> {
    const fullPath = this.resolveSafePath(key)
    await fs.rm(fullPath, { force: true })
  }

  async presignPut(
    key: string,
    options: { contentLength: number; contentType: string; expiresInSeconds?: number },
  ): Promise<PresignPutResult> {
    const safeKey = assertValidStorageKey(key)
    const env = readAppEnv()
    const ttl = Math.min(options.expiresInSeconds ?? 300, 300)
    const exp = Math.floor(Date.now() / 1000) + ttl
    const payload = `${safeKey}:${options.contentLength}:${options.contentType}:${exp}`
    const sig = signHmacSha256(getLocalPresignSecret(), payload)
    const origin = new URL(env.APP_URL).origin
    const url = `${origin}/api/assets/local-upload?key=${encodeURIComponent(safeKey)}&len=${options.contentLength}&ct=${encodeURIComponent(options.contentType)}&exp=${exp}&sig=${encodeURIComponent(sig)}`
    return {
      url,
      method: 'PUT',
      headers: {
        'Content-Type': options.contentType,
        'Content-Length': String(options.contentLength),
      },
      expiresAt: new Date(exp * 1000).toISOString(),
    }
  }

  async presignGet(key: string): Promise<string> {
    assertValidStorageKey(key)
    throw new AppError(
      501,
      'LOCAL_PRESIGN_GET_UNSUPPORTED',
      'Local filesystem storage streams assets directly instead of using presigned GET URLs',
    )
  }
}
