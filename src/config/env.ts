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
    RUNTIME_MODE: z.enum(['local', 'cloud']).default('local'),
    AUTH_MODE: z.enum(['local-none', 'single-admin']).optional(),
    DB_DRIVER: z.enum(['pglite', 'postgres']).optional(),
    STORAGE_DRIVER: z.enum(['local', 'r2']).optional(),
    DAYDOCK_DATA_DIR: z.string().optional(),
    DATABASE_URL: z.string().optional(),
    DATABASE_URL_UNPOOLED: z.string().optional(),
    R2_ENDPOINT: z.string().optional(),
    R2_BUCKET: z.string().optional(),
    R2_ACCESS_KEY_ID: z.string().optional(),
    R2_SECRET_ACCESS_KEY: z.string().optional(),
    R2_REGION: z.string().default('auto'),
    ADMIN_EMAIL: z.string().email().default('owner@example.com'),
    ADMIN_DISPLAY_NAME: z.string().min(1).max(80).default('Owner'),
    ADMIN_PASSWORD_HASH: z.string().optional(),
    AUTH_SECRET: z.string().optional(),
    MCP_ALLOWED_ORIGINS: z.string().default(''),
    OAUTH_ACCESS_TTL_SECONDS: positiveIntFromEnv(3600),
    OAUTH_REFRESH_TTL_SECONDS: positiveIntFromEnv(2_592_000),
    LOCAL_INGEST_ALLOWED_DIRS: z.string().default(''),
    MAX_RECORDING_BYTES: positiveIntFromEnv(314_572_800),
    MAX_PDF_BYTES: positiveIntFromEnv(31_457_280),
    MAX_IMAGE_BYTES: positiveIntFromEnv(10_485_760),
    EXPORT_CLIENT_STREAM_THRESHOLD_MB: positiveIntFromEnv(200),
  })
  .transform((raw) => {
    const authMode =
      raw.AUTH_MODE ?? (raw.RUNTIME_MODE === 'cloud' ? 'single-admin' : 'local-none')
    const dbDriver = raw.DB_DRIVER ?? (raw.RUNTIME_MODE === 'cloud' ? 'postgres' : 'pglite')
    const storageDriver =
      raw.STORAGE_DRIVER ?? (raw.RUNTIME_MODE === 'cloud' ? 'r2' : 'local')

    if (raw.RUNTIME_MODE === 'cloud' && authMode === 'local-none') {
      throw new Error('Security violation: RUNTIME_MODE=cloud cannot use AUTH_MODE=local-none')
    }

    if (
      (authMode === 'single-admin' || raw.NODE_ENV === 'production') &&
      raw.RUNTIME_MODE === 'cloud' &&
      (!raw.AUTH_SECRET || raw.AUTH_SECRET.trim().length < 32)
    ) {
      throw new Error(
        'Security violation: AUTH_SECRET (at least 32 characters) is required in cloud / single-admin mode',
      )
    }

    const allowedOrigins = raw.MCP_ALLOWED_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    const localIngestAllowedDirs = raw.LOCAL_INGEST_ALLOWED_DIRS.split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    return {
      ...raw,
      AUTH_MODE: authMode,
      DB_DRIVER: dbDriver,
      STORAGE_DRIVER: storageDriver,
      MCP_ALLOWED_ORIGINS_LIST: allowedOrigins,
      LOCAL_INGEST_ALLOWED_DIRS_LIST: localIngestAllowedDirs,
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
