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

  console.error('[InterviewHub] Unhandled error', error)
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
