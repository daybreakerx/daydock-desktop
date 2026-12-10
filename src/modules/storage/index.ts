import { readAppEnv } from '@/config/env'
import { LocalStorageAdapter } from './local'
import { R2StorageAdapter } from './r2'
import type { StorageAdapter } from './types'

let cachedStorage: StorageAdapter | null = null

export function getStorageAdapter(): StorageAdapter {
  const env = readAppEnv()
  if (env.NODE_ENV !== 'test' && cachedStorage && cachedStorage.driver === env.STORAGE_DRIVER) {
    return cachedStorage
  }

  const adapter: StorageAdapter =
    env.STORAGE_DRIVER === 'r2' ? new R2StorageAdapter() : new LocalStorageAdapter()

  if (env.NODE_ENV !== 'test') {
    cachedStorage = adapter
  }
  return adapter
}

export * from './keys'
export * from './local'
export * from './r2'
export * from './types'
