import type { AppDb } from '../db/types'
import type { ActorContext } from '../modules/auth/types'
import type { StorageAdapter } from '../modules/storage/types'

export interface CoreEnvSnapshot {
  NODE_ENV: 'development' | 'test' | 'production'
  APP_URL: string
  RUNTIME_MODE: 'local' | 'cloud'
  AUTH_MODE: 'local-none' | 'single-admin'
  DB_DRIVER: 'pglite' | 'postgres'
  STORAGE_DRIVER: 'local' | 'r2'
  MAX_RECORDING_BYTES: number
  MAX_PDF_BYTES: number
  MAX_IMAGE_BYTES: number
  EXPORT_CLIENT_STREAM_THRESHOLD_MB: number
  MAX_MCP_RESOURCE_BYTES: number
}

export interface CoreRuntimeProvider {
  getEnv(): CoreEnvSnapshot
  getStorage(): StorageAdapter
  getDb(): Promise<AppDb>
  requireWebActor(db: AppDb, request: Request): Promise<ActorContext>
}

declare global {
  var __daydockCoreRuntime: CoreRuntimeProvider | undefined
}

export function registerCoreRuntime(provider: CoreRuntimeProvider): void {
  globalThis.__daydockCoreRuntime = provider
}

export function getCoreRuntime(): CoreRuntimeProvider {
  const provider = globalThis.__daydockCoreRuntime
  if (!provider) {
    throw new Error(
      'DayDock core runtime has not been registered. Import the app runtime initializer before calling core services.',
    )
  }
  return provider
}

export function getOptionalCoreRuntime(): CoreRuntimeProvider | undefined {
  return globalThis.__daydockCoreRuntime
}

export function readCoreEnv(): CoreEnvSnapshot {
  return getCoreRuntime().getEnv()
}

export function getCoreStorage(): StorageAdapter {
  return getCoreRuntime().getStorage()
}

export function getCoreDb(): Promise<AppDb> {
  return getCoreRuntime().getDb()
}

export function requireCoreWebActor(db: AppDb, request: Request): Promise<ActorContext> {
  return getCoreRuntime().requireWebActor(db, request)
}
