import type { StorageAdapter } from '@daydock/core/modules/storage/types'
import { LocalStorageAdapter } from './local'

export function getStorageAdapter(): StorageAdapter {
  return new LocalStorageAdapter()
}

export * from '@daydock/core/modules/storage/keys'
export * from '@daydock/core/modules/storage/types'
export * from './local'
