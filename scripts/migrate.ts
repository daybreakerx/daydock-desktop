import { readAppEnv } from '@/config/env'
import { createStandalonePgliteConnection, getMigrationsFolder } from '@/db/client'
import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

const MIGRATION_ADVISORY_LOCK_KEY = 928_471_603

async function main() {
  const env = readAppEnv()
  const migrationsFolder = getMigrationsFolder()

  if (env.DB_DRIVER === 'pglite') {
    console.info('[migrate] Running Drizzle migrations on local PGlite...')
    const conn = await createStandalonePgliteConnection({ role: 'migrate' })
    await conn.close()
    console.info('[migrate] Local PGlite migrations complete.')
    return
  }

  const connectionString = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL_UNPOOLED (or DATABASE_URL) is required for postgres migrations')
  }

  console.info('[migrate] Running Drizzle migrations on PostgreSQL (with advisory lock)...')
  const client = postgres(connectionString, { max: 1, prepare: false })
  try {
    await client`SELECT pg_advisory_lock(${MIGRATION_ADVISORY_LOCK_KEY})`
    const db = drizzle(client)
    await migrate(db, { migrationsFolder })
    console.info('[migrate] PostgreSQL migrations complete.')
  } finally {
    await client`SELECT pg_advisory_unlock(${MIGRATION_ADVISORY_LOCK_KEY})`.catch(() => {})
    await client.end({ timeout: 5 })
  }
}

main().catch((err) => {
  console.error('[migrate] Failed:', err)
  process.exit(1)
})
