import { sql } from 'drizzle-orm'
import { readCoreEnv as readAppEnv } from '../../runtime/context'
import { getCoreDb as getDb } from '../../runtime/context'
import { toErrorResponse } from '../../lib/errors'
import { jsonNoStore } from '../../lib/http'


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
