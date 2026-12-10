import { createStandalonePgliteConnection } from '@/db/client'

async function main() {
  console.info('[migrate] Running Drizzle migrations on local PGlite...')
  const conn = await createStandalonePgliteConnection({ role: 'migrate' })
  await conn.close()
  console.info('[migrate] Local PGlite migrations complete.')
}

main().catch((err) => {
  console.error('[migrate] Failed:', err)
  process.exit(1)
})
