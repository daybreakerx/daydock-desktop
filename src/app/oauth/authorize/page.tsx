import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { OAuthConsentCard } from '@/components/oauth/OAuthConsentCard'
import { readAppEnv } from '@/config/env'
import { getDb } from '@/db/client'
import { resolveWebActorFromSessionToken, SESSION_COOKIE_NAME } from '@/modules/auth/service'
import {
  createOAuthConsentCsrfToken,
  OAuthProtocolError,
  validateAuthorizeParams,
} from '@/modules/oauth/service'

export const dynamic = 'force-dynamic'

export default async function OAuthAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = await searchParams
  const pick = (key: string): string | null => {
    const val = sp[key]
    return typeof val === 'string' ? val : null
  }

  const db = await getDb()
  const cookieStore = await cookies()
  const actor = await resolveWebActorFromSessionToken(
    db,
    cookieStore.get(SESSION_COOKIE_NAME)?.value,
  )

  if (!actor) {
    const query = new URLSearchParams()
    for (const [k, v] of Object.entries(sp)) {
      if (typeof v === 'string') query.set(k, v)
    }
    const returnTo = `/oauth/authorize?${query.toString()}`
    redirect(`/login?next=${encodeURIComponent(returnTo)}`)
  }

  const env = readAppEnv()
  let origin = new URL(env.APP_URL).origin
  if (env.NODE_ENV !== 'production') {
    const hdrs = await headers()
    const host = hdrs.get('host')
    const proto = hdrs.get('x-forwarded-proto') ?? 'http'
    if (host) {
      try {
        origin = new URL(`${proto}://${host}`).origin
      } catch {
        // fallback to APP_URL
      }
    }
  }

  let validated
  let errorMessage: string | null = null
  try {
    validated = await validateAuthorizeParams(
      db,
      {
        responseType: pick('response_type'),
        clientId: pick('client_id'),
        redirectUri: pick('redirect_uri'),
        codeChallenge: pick('code_challenge'),
        codeChallengeMethod: pick('code_challenge_method'),
        scope: pick('scope'),
        resource: pick('resource'),
        state: pick('state'),
      },
      origin,
    )
  } catch (err) {
    errorMessage =
      err instanceof OAuthProtocolError ? `${err.error}: ${err.description}` : '无效的 OAuth 授权请求'
  }

  const csrfToken = validated
    ? createOAuthConsentCsrfToken({
        userId: actor.userId,
        clientId: validated.clientId,
        redirectUri: validated.redirectUri,
        codeChallenge: validated.codeChallenge,
      })
    : ''

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-canvas)] px-4 py-10">
      {validated ? (
        <OAuthConsentCard
          clientName={validated.clientName}
          clientId={validated.clientId}
          redirectUri={validated.redirectUri}
          resource={validated.resource}
          scopes={validated.scopes}
          codeChallenge={validated.codeChallenge}
          state={validated.state}
          csrfToken={csrfToken}
        />
      ) : (
        <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <h1 className="text-base font-semibold text-[var(--danger)]">OAuth 授权请求无效</h1>
          <p className="mt-2 text-xs leading-relaxed text-[var(--text-secondary)]">{errorMessage}</p>
        </div>
      )}
    </div>
  )
}
