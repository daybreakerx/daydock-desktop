import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import type * as schema from './schema'

export type AppDb = PgDatabase<PgQueryResultHKT, typeof schema>
