import { LocalStorageAdapter } from './local'
import type { StorageAdapter } from './types'

export function getStorageAdapter(): StorageAdapter {
  return new LocalStorageAdapter()
}

export * from './keys'
export * from './local'
export * from './types'
