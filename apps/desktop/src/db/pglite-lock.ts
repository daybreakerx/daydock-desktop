import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { LocalDataPaths } from '@/config/data-dir'
import { AppError } from '@daydock/core/lib/errors'

export type LockOwnerRole = 'web' | 'mcp-cli' | 'migrate' | 'test'

export interface LockOwnerMetadata {
  instanceId: string
  pid: number
  role: LockOwnerRole
  acquiredAt: string
}

export interface RuntimeBridgeInfo {
  instanceId: string
  pid: number
  port: number
  secret: string
  dbPath: string
  startedAt: string
}

export interface PgliteOwnerLockHandle {
  readonly instanceId: string
  readonly role: LockOwnerRole
  readonly lockDir: string
  release(): Promise<void>
}

const DEFAULT_HEARTBEAT_MS = 2_000
const DEFAULT_STALE_MS = 10_000
const DEFAULT_TIMEOUT_MS = 10_000
const RECLAIM_MUTEX_STALE_MS = 5_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code
    // EPERM means process exists but we lack permission to signal it
    return code === 'EPERM'
  }
}

async function readLockMetadata(lockDir: string): Promise<LockOwnerMetadata | null> {
  try {
    const raw = await fs.readFile(/*turbopackIgnore: true*/ path.join(lockDir, 'owner.json'), 'utf8')
    return JSON.parse(raw) as LockOwnerMetadata
  } catch {
    return null
  }
}

async function getLockLastActivityMs(lockDir: string): Promise<number | null> {
  for (const candidate of [
    path.join(lockDir, 'heartbeat'),
    path.join(lockDir, 'owner.json'),
    lockDir,
  ]) {
    try {
      const stat = await fs.stat(/*turbopackIgnore: true*/ candidate)
      return stat.mtimeMs
    } catch {
      // try next
    }
  }
  return null
}

async function removeDirWithRetry(targetDir: string): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fs.rm(/*turbopackIgnore: true*/ targetDir, { recursive: true, force: true })
      return
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (
        (code === 'EBUSY' || code === 'EPERM' || code === 'ENOTEMPTY') &&
        attempt < 5
      ) {
        await sleep(30 * (attempt + 1))
        continue
      }
      return
    }
  }
}

/**
 * Serializes stale lock reclamation with an atomic `.reclaim.lock` mutex and
 * re-verifies owner metadata + mtime inside the mutex so two competing waiters
 * can never rename a freshly acquired live lock.
 */
async function tryReclaimStaleLock(lockDir: string, staleMs: number): Promise<boolean> {
  const reclaimMutexDir = `${lockDir}.reclaim.lock`

  // Clear orphaned reclaim mutex if older than 5s
  try {
    const mutexStat = await fs.stat(/*turbopackIgnore: true*/ reclaimMutexDir)
    if (Date.now() - mutexStat.mtimeMs > RECLAIM_MUTEX_STALE_MS) {
      await removeDirWithRetry(reclaimMutexDir)
    }
  } catch {
    // mutex does not exist
  }

  try {
    await fs.mkdir(/*turbopackIgnore: true*/ reclaimMutexDir)
  } catch {
    // Another process is currently inspecting/reclaiming
    return false
  }

  try {
    const lastActivityMs = await getLockLastActivityMs(lockDir)
    if (lastActivityMs === null) {
      return true
    }

    const meta = await readLockMetadata(lockDir)
    const ageMs = Date.now() - lastActivityMs
    const isStaleByHeartbeat = ageMs > staleMs
    const isDeadOwner = meta !== null && ageMs > 1_000 && !isPidAlive(meta.pid)

    if (!isStaleByHeartbeat && !isDeadOwner) {
      return false
    }

    // Re-verify owner instanceId hasn't changed right before rename
    const verifyMeta = await readLockMetadata(lockDir)
    if (meta && verifyMeta && verifyMeta.instanceId !== meta.instanceId) {
      return false
    }

    const tombstone = `${lockDir}.stale.${randomUUID().slice(0, 8)}`
    try {
      await fs.rename(/*turbopackIgnore: true*/ lockDir, tombstone)
      await removeDirWithRetry(tombstone)
      return true
    } catch {
      return false
    }
  } finally {
    await removeDirWithRetry(reclaimMutexDir)
  }
}

export async function acquirePgliteOwnerLock(
  lockDir: string,
  role: LockOwnerRole,
  options?: {
    timeoutMs?: number
    staleMs?: number
    heartbeatMs?: number
    instanceId?: string
  },
): Promise<PgliteOwnerLockHandle> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const staleMs = options?.staleMs ?? DEFAULT_STALE_MS
  const heartbeatMs = options?.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
  const instanceId = options?.instanceId ?? randomUUID()
  const deadline = Date.now() + timeoutMs

  await fs.mkdir(path.dirname(lockDir), { recursive: true, mode: 0o700 })

  while (true) {
    try {
      await fs.mkdir(/*turbopackIgnore: true*/ lockDir, { mode: 0o700 })
      const meta: LockOwnerMetadata = {
        instanceId,
        pid: process.pid,
        role,
        acquiredAt: new Date().toISOString(),
      }
      await fs.writeFile(
        /*turbopackIgnore: true*/ path.join(lockDir, 'owner.json'),
        JSON.stringify(meta),
        { encoding: 'utf8', mode: 0o600 },
      )
      await fs.writeFile(
        /*turbopackIgnore: true*/ path.join(lockDir, 'heartbeat'),
        String(Date.now()),
        { encoding: 'utf8', mode: 0o600 },
      )

      let released = false
      let inFlightHeartbeat: Promise<void> | null = null

      const timer = setInterval(() => {
        if (released || inFlightHeartbeat) return
        inFlightHeartbeat = fs
          .writeFile(
            /*turbopackIgnore: true*/ path.join(lockDir, 'heartbeat'),
            String(Date.now()),
            { encoding: 'utf8', mode: 0o600 },
          )
          .catch(() => {})
          .finally(() => {
            inFlightHeartbeat = null
          })
      }, heartbeatMs)
      timer.unref()

      return {
        instanceId,
        role,
        lockDir,
        async release() {
          if (released) return
          released = true
          clearInterval(timer)
          if (inFlightHeartbeat) {
            await inFlightHeartbeat
          }
          try {
            const current = await readLockMetadata(lockDir)
            if (!current || current.instanceId === instanceId) {
              await removeDirWithRetry(lockDir)
            }
          } catch {
            // ignore cleanup errors
          }
        },
      }
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'EEXIST') {
        throw err
      }

      const reclaimed = await tryReclaimStaleLock(lockDir, staleMs)
      if (reclaimed) {
        continue
      }

      if (Date.now() >= deadline) {
        const holder = await readLockMetadata(lockDir)
        const holderDesc = holder
          ? `${holder.role} (pid=${holder.pid}, since=${holder.acquiredAt})`
          : 'unknown process'
        throw new AppError(
          503,
          'PGLITE_LOCK_TIMEOUT',
          `Timed out waiting for local PGlite ownership lock held by ${holderDesc}. Wait for the active operation to complete or stop the conflicting process.`,
          { details: { holder: holder ?? null } },
        )
      }

      const jitter = 50 + Math.floor(Math.random() * 100)
      await sleep(jitter)
    }
  }
}

export async function writeRuntimeBridge(
  paths: LocalDataPaths,
  info: RuntimeBridgeInfo,
): Promise<void> {
  await fs.mkdir(paths.rootDir, { recursive: true, mode: 0o700 })
  const tempPath = `${paths.bridgeFilePath}.${randomUUID().slice(0, 8)}.tmp`
  await fs.writeFile(/*turbopackIgnore: true*/ tempPath, JSON.stringify(info, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  })

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fs.rename(/*turbopackIgnore: true*/ tempPath, paths.bridgeFilePath)
      return
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException)?.code
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < 4) {
        await sleep(30 * (attempt + 1))
        continue
      }
      await fs.rm(/*turbopackIgnore: true*/ tempPath, { force: true }).catch(() => {})
      throw err
    }
  }
}

export async function readRuntimeBridge(
  paths: LocalDataPaths,
): Promise<RuntimeBridgeInfo | null> {
  try {
    const raw = await fs.readFile(/*turbopackIgnore: true*/ paths.bridgeFilePath, 'utf8')
    const parsed = JSON.parse(raw) as Partial<RuntimeBridgeInfo>
    if (
      typeof parsed.instanceId === 'string' &&
      typeof parsed.pid === 'number' &&
      typeof parsed.port === 'number' &&
      typeof parsed.secret === 'string' &&
      typeof parsed.dbPath === 'string'
    ) {
      return parsed as RuntimeBridgeInfo
    }
    return null
  } catch {
    return null
  }
}

export async function removeRuntimeBridge(
  paths: LocalDataPaths,
  expectedInstanceId?: string,
): Promise<void> {
  try {
    if (expectedInstanceId) {
      const current = await readRuntimeBridge(paths)
      if (current && current.instanceId !== expectedInstanceId) {
        return
      }
    }
    await fs.rm(/*turbopackIgnore: true*/ paths.bridgeFilePath, { force: true })
  } catch {
    // ignore
  }
}
