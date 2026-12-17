import { getCoreDb as getDb } from '../../runtime/context'
import { AppError, toErrorResponse } from '../../lib/errors'
import { jsonNoStore } from '../../lib/http'
import { listAuditLogs } from '../../modules/audit/service'
import { requireCoreWebActor as requireWebActor } from '../../runtime/context'


function readOptionalParam(
  searchParams: URLSearchParams,
  name: string,
): string | undefined {
  const value = searchParams.get(name)?.trim()
  return value ? value : undefined
}

function parseEventPrefix(searchParams: URLSearchParams): string | undefined {
  const value = readOptionalParam(searchParams, 'eventPrefix')
  if (value !== undefined && value.length > 80) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'eventPrefix must be at most 80 characters',
    )
  }
  return value
}

function parseLimit(searchParams: URLSearchParams): number | undefined {
  const value = searchParams.get('limit')
  if (value === null || value === '') return undefined
  if (!/^\d+$/.test(value)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'limit must be an integer between 1 and 100',
    )
  }
  const limit = Number(value)
  if (limit < 1 || limit > 100) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'limit must be an integer between 1 and 100',
    )
  }
  return limit
}

export async function GET(request: Request): Promise<Response> {
  try {
    const db = await getDb()
    const actor = await requireWebActor(db, request)
    const url = new URL(request.url)

    const result = await listAuditLogs(db, actor, {
      eventPrefix: parseEventPrefix(url.searchParams),
      limit: parseLimit(url.searchParams),
      cursor: readOptionalParam(url.searchParams, 'cursor'),
    })

    return jsonNoStore({
      items: result.items.map((item) => ({
        ...item,
        createdAt: item.createdAt.toISOString(),
      })),
      nextCursor: result.nextCursor,
    })
  } catch (error) {
    return toErrorResponse(error)
  }
}
