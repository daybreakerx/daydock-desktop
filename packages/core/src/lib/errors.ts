export class AppError extends Error {
  readonly status: number
  readonly code: string
  readonly details?: Record<string, unknown>
  readonly headers?: Record<string, string>

  constructor(
    status: number,
    code: string,
    message: string,
    options?: {
      details?: Record<string, unknown>
      headers?: Record<string, string>
    },
  ) {
    super(message)
    this.name = 'AppError'
    this.status = status
    this.code = code
    this.details = options?.details
    this.headers = options?.headers
  }
}

export function isNextInternalError(error: unknown): boolean {
  const digest =
    typeof (error as { digest?: unknown })?.digest === 'string'
      ? (error as { digest: string }).digest
      : undefined
  return (
    digest === 'NEXT_PRERENDER_INTERRUPTED' ||
    digest === 'DYNAMIC_SERVER_USAGE' ||
    Boolean(digest?.startsWith('NEXT_REDIRECT')) ||
    Boolean(digest?.startsWith('NEXT_NOT_FOUND'))
  )
}

export function toErrorResponse(error: unknown): Response {
  if (isNextInternalError(error)) {
    throw error
  }

  if (error instanceof AppError) {
    return Response.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      {
        status: error.status,
        headers: {
          'Cache-Control': 'no-store',
          ...error.headers,
        },
      },
    )
  }

  const pgCode =
    (typeof (error as { code?: unknown })?.code === 'string'
      ? (error as { code: string }).code
      : undefined) ??
    (typeof (error as { cause?: { code?: unknown } })?.cause?.code === 'string'
      ? (error as { cause: { code: string } }).cause.code
      : undefined)

  if (pgCode === '22021' || pgCode === '22003') {
    return Response.json(
      {
        error: {
          code: 'VALIDATION_ERROR',
          message:
            pgCode === '22021'
              ? 'Input contains invalid character encoding'
              : 'Numeric value is out of supported 32-bit range',
        },
      },
      {
        status: 400,
        headers: {
          'Cache-Control': 'no-store',
        },
      },
    )
  }

  console.error('[DayDock] Unhandled error', error)
  return Response.json(
    {
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal server error',
      },
    },
    {
      status: 500,
      headers: {
        'Cache-Control': 'no-store',
      },
    },
  )
}
