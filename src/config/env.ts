import { z } from 'zod'

const positiveIntFromEnv = (fallback: number) =>
  z.preprocess(
    (value) => (value === undefined || value === '' ? fallback : Number(value)),
    z.number().int().positive(),
  )

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_URL: z.string().url().default('http://localhost:3000'),
    DAYDOCK_DATA_DIR: z.string().optional(),
    ADMIN_DISPLAY_NAME: z.string().min(1).max(80).default('Owner'),
    LOCAL_INGEST_ALLOWED_DIRS: z.string().default(''),
    MAX_RECORDING_BYTES: positiveIntFromEnv(314_572_800),
    MAX_PDF_BYTES: positiveIntFromEnv(31_457_280),
    MAX_IMAGE_BYTES: positiveIntFromEnv(10_485_760),
    EXPORT_CLIENT_STREAM_THRESHOLD_MB: positiveIntFromEnv(200),
  })
  .transform((raw) => {
    const localIngestAllowedDirs = raw.LOCAL_INGEST_ALLOWED_DIRS.split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    return {
      ...raw,
      RUNTIME_MODE: 'local' as const,
      AUTH_MODE: 'local-none' as const,
      DB_DRIVER: 'pglite' as const,
      STORAGE_DRIVER: 'local' as const,
      LOCAL_INGEST_ALLOWED_DIRS_LIST: Object.freeze(localIngestAllowedDirs),
    }
  })

export type AppEnv = z.infer<typeof envSchema>

let cachedEnv: AppEnv | null = null

export function readAppEnv(): AppEnv {
  if (process.env.NODE_ENV !== 'test' && cachedEnv) {
    return cachedEnv
  }
  const parsed = envSchema.parse(process.env)
  if (process.env.NODE_ENV !== 'test') {
    cachedEnv = parsed
  }
  return parsed
}

export function resetAppEnvCacheForTest(): void {
  cachedEnv = null
}
