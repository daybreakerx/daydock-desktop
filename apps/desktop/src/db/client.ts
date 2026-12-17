import '@/runtime/init'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator'
import { getLocalDataPaths, type LocalDataPaths } from '@/config/data-dir'
import { readAppEnv } from '@/config/env'
import { generateRandomToken } from '@daydock/core/lib/crypto'
import {
  acquirePgliteOwnerLock,
  removeRuntimeBridge,
  writeRuntimeBridge,
  type LockOwnerRole,
  type PgliteOwnerLockHandle,
  type RuntimeBridgeInfo,
} from './pglite-lock'
import * as schema from './schema'

import type { AppDb } from '@daydock/core/db/types'
export type { AppDb }

interface ManagedDbState {
  driver: 'pglite'
  db: AppDb
  close: () => Promise<void>
  bridge?: RuntimeBridgeInfo
  paths?: LocalDataPaths
}

declare global {
  var __daydockDbPromise: Promise<ManagedDbState> | undefined
  var __daydockDbClosingPromise: Promise<void> | undefined
  var __daydockDbShutdownRegistered: boolean | undefined
}

export function getMigrationsFolder(): string {
  const configuredDir = process.env.DAYDOCK_MIGRATIONS_DIR?.trim()
  if (configuredDir) {
    return path.resolve(configuredDir)
  }

  const candidates = [
    typeof __dirname === 'string' ? path.resolve(__dirname, 'drizzle') : null,
    path.resolve(process.cwd(), 'drizzle'),
  ]

  for (const candidate of candidates) {
    if (candidate && existsSync(path.join(candidate, 'meta', '_journal.json'))) {
      return candidate
    }
  }

  return path.resolve(process.cwd(), 'drizzle')
}

export async function createStandalonePgliteConnection(options: {
  dataDir?: string
  role: LockOwnerRole
  publishBridgePort?: number
  lockTimeoutMs?: number
  lockStaleMs?: number
  skipLock?: boolean
}): Promise<ManagedDbState> {
  const paths = getLocalDataPaths(options.dataDir)
  await fs.mkdir(paths.pgliteDir, { recursive: true })

  let lock: PgliteOwnerLockHandle | null = null
  if (!options.skipLock) {
    lock = await acquirePgliteOwnerLock(paths.ownerLockDir, options.role, {
      timeoutMs: options.lockTimeoutMs,
      staleMs: options.lockStaleMs,
    })
  }

  let pg: PGlite | null = null
  let bridge: RuntimeBridgeInfo | undefined

  try {
    pg = new PGlite(paths.pgliteDir)
    await pg.waitReady
    const db = drizzlePglite(pg, { schema })

    const migrationsFolder = getMigrationsFolder()
    await migratePglite(db, { migrationsFolder })

    if (options.publishBridgePort && lock) {
      bridge = {
        instanceId: lock.instanceId,
        pid: process.pid,
        port: options.publishBridgePort,
        secret: generateRandomToken(32),
        dbPath: paths.pgliteDir,
        startedAt: new Date().toISOString(),
      }
      await writeRuntimeBridge(paths, bridge)
    }

    let closed = false
    return {
      driver: 'pglite',
      db: db as unknown as AppDb,
      bridge,
      paths,
      async close() {
        if (closed) return
        closed = true
        if (bridge) {
          await removeRuntimeBridge(paths, bridge.instanceId)
        }
        if (pg) {
          await pg.close().catch(() => {})
        }
        if (lock) {
          await lock.release()
        }
      },
    }
  } catch (err) {
    if (bridge) {
      await removeRuntimeBridge(paths, bridge.instanceId).catch(() => {})
    }
    if (pg) {
      await pg.close().catch(() => {})
    }
    if (lock) {
      await lock.release().catch(() => {})
    }
    throw err
  }
}

function registerProcessShutdownHooks(): void {
  if (globalThis.__daydockDbShutdownRegistered) return
  globalThis.__daydockDbShutdownRegistered = true

  const shutdown = () => {
    void closeDb()
  }

  process.once('beforeExit', shutdown)
  process.once('SIGINT', () => {
    void closeDb().finally(() => process.exit(0))
  })
  process.once('SIGTERM', () => {
    void closeDb().finally(() => process.exit(0))
  })
}

function resolveWebListenPort(): number {
  const portFromEnv = Number(process.env.PORT)
  if (Number.isInteger(portFromEnv) && portFromEnv > 0 && portFromEnv <= 65535) {
    return portFromEnv
  }
  try {
    const parsed = new URL(readAppEnv().APP_URL)
    if (parsed.port) {
      return Number(parsed.port)
    }
    return parsed.protocol === 'https:' ? 443 : 80
  } catch {
    return 3000
  }
}

export async function getManagedDbState(): Promise<ManagedDbState> {
  if (globalThis.__daydockDbClosingPromise) {
    await globalThis.__daydockDbClosingPromise
  }

  if (!globalThis.__daydockDbPromise) {
    registerProcessShutdownHooks()
    const env = readAppEnv()

    globalThis.__daydockDbPromise = (async () => {
      const shouldPublishBridge = env.NODE_ENV !== 'test'
      return createStandalonePgliteConnection({
        role: env.NODE_ENV === 'test' ? 'test' : 'web',
        publishBridgePort: shouldPublishBridge ? resolveWebListenPort() : undefined,
      })
    })().catch((err) => {
      globalThis.__daydockDbPromise = undefined
      throw err
    })
  }

  return globalThis.__daydockDbPromise
}

export async function getDb(): Promise<AppDb> {
  const state = await getManagedDbState()
  return state.db
}

export async function getActiveRuntimeBridge(): Promise<RuntimeBridgeInfo | null> {
  const state = await getManagedDbState()
  return state.bridge ?? null
}

export async function closeDb(): Promise<void> {
  if (globalThis.__daydockDbClosingPromise) {
    return globalThis.__daydockDbClosingPromise
  }
  const pending = globalThis.__daydockDbPromise
  if (!pending) return

  globalThis.__daydockDbClosingPromise = (async () => {
    try {
      const state = await pending
      await state.close()
    } catch {
      // ignore errors during shutdown
    } finally {
      if (globalThis.__daydockDbPromise === pending) {
        globalThis.__daydockDbPromise = undefined
      }
      globalThis.__daydockDbClosingPromise = undefined
    }
  })()

  return globalThis.__daydockDbClosingPromise
}

export async function withEphemeralPgliteDb<T>(
  role: LockOwnerRole,
  fn: (db: AppDb) => Promise<T>,
  options?: { dataDir?: string; lockTimeoutMs?: number; lockStaleMs?: number },
): Promise<T> {
  const conn = await createStandalonePgliteConnection({
    role,
    dataDir: options?.dataDir,
    lockTimeoutMs: options?.lockTimeoutMs,
    lockStaleMs: options?.lockStaleMs,
  })
  try {
    return await fn(conn.db)
  } finally {
    await conn.close()
  }
}
