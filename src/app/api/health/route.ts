import { sql } from 'drizzle-orm'
import { readAppEnv } from '@/config/env'
import { getDb } from '@/db/client'
import { toErrorResponse } from '@/lib/errors'
import { jsonNoStore } from '@/lib/http'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const env = readAppEnv()
    const db = await getDb()
    await db.execute(sql`SELECT 1`)
    return jsonNoStore({
      status: 'ok',
      runtimeMode: env.RUNTIME_MODE,
      dbDriver: env.DB_DRIVER,
      storageDriver: env.STORAGE_DRIVER,
      authMode: env.AUTH_MODE,
      timestamp: new Date().toISOString(),
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
