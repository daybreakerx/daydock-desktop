import { registerCoreRuntime } from '@daydock/core/runtime/context'
import { readAppEnv } from '@/config/env'
import { getDb } from '@/db/client'
import { requireWebActor } from '@/modules/auth/service'
import { getStorageAdapter } from '@/modules/storage'

registerCoreRuntime({
  getEnv() {
    const env = readAppEnv()
    return {
      NODE_ENV: env.NODE_ENV,
      APP_URL: env.APP_URL,
      RUNTIME_MODE: env.RUNTIME_MODE,
      AUTH_MODE: env.AUTH_MODE,
      DB_DRIVER: env.DB_DRIVER,
      STORAGE_DRIVER: env.STORAGE_DRIVER,
      MAX_RECORDING_BYTES: env.MAX_RECORDING_BYTES,
      MAX_PDF_BYTES: env.MAX_PDF_BYTES,
      MAX_IMAGE_BYTES: env.MAX_IMAGE_BYTES,
      EXPORT_CLIENT_STREAM_THRESHOLD_MB: env.EXPORT_CLIENT_STREAM_THRESHOLD_MB,
      MAX_MCP_RESOURCE_BYTES: env.MAX_PDF_BYTES,
    }
  },
  getStorage() {
    return getStorageAdapter()
  },
  getDb() {
    return getDb()
  },
  requireWebActor(db, request) {
    return requireWebActor(db, request)
  },
})
