import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, count, desc, eq, gt, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { readAppEnv } from '@/config/env'
import type { AppDb } from '@/db/client'
import { oauthAuthorizationCodes, oauthClients, oauthTokens, users } from '@/db/schema'
import { safeEqualStrings, sha256Hex, signHmacSha256, verifyHmacSha256 } from '@/lib/crypto'
import { isNextInternalError } from '@/lib/errors'
import { logAuditEvent } from '@/lib/logger'
import { ensurePrimaryOwner } from '@/modules/auth/service'
import type { ActorContext } from '@/modules/auth/types'

export const OAUTH_CLIENT_ID_PREFIX = 'daydock_oc_'
export const OAUTH_CLIENT_SECRET_PREFIX = 'daydock_ocs_'
export const OAUTH_AUTH_CODE_PREFIX = 'daydock_oac_'
export const OAUTH_ACCESS_TOKEN_PREFIX = 'daydock_oat_'
export const OAUTH_REFRESH_TOKEN_PREFIX = 'daydock_ort_'

export const SUPPORTED_OAUTH_SCOPES = ['mcp:read', 'mcp:write'] as const
export const DEFAULT_OAUTH_SCOPES = ['mcp:read', 'mcp:write'] as const

const AUTH_CODE_TTL_MS = 60 * 1000
const LAST_USED_THROTTLE_MS = 5 * 60 * 1000
const MAX_ACTIVE_DCR_CLIENTS = 200
const CONSENT_CSRF_TTL_MS = 10 * 60 * 1000
const EPHEMERAL_CSRF_SECRET = randomBytes(32).toString('hex')
const PKCE_VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/
const OAUTH_ACCESS_TOKEN_RE = /^daydock_oat_[A-Za-z0-9_-]{43}$/
const OAUTH_REFRESH_TOKEN_RE = /^daydock_ort_[A-Za-z0-9_-]{43}$/
const OAUTH_AUTH_CODE_RE = /^daydock_oac_[A-Za-z0-9_-]{43}$/

export class OAuthProtocolError extends Error {
  readonly status: number
  readonly error: string
  readonly description: string
  readonly headers?: Record<string, string>

  constructor(
    status: number,
    error: string,
    description: string,
    options?: { headers?: Record<string, string> },
  ) {
    super(description)
    this.name = 'OAuthProtocolError'
    this.status = status
    this.error = error
    this.description = description
    this.headers = options?.headers
  }
}

export function oauthJsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return Response.json(body, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      Pragma: 'no-cache',
      ...extraHeaders,
    },
  })
}

export function oauthErrorResponse(error: unknown): Response {
  if (isNextInternalError(error)) {
    throw error
  }
  if (error instanceof OAuthProtocolError) {
    return oauthJsonResponse(
      {
        error: error.error,
        error_description: error.description,
      },
      error.status,
      error.headers,
    )
  }
  console.error('[DayDock][OAuth] Unhandled error', error)
  return oauthJsonResponse(
    {
      error: 'server_error',
      error_description: 'Internal server error',
    },
    500,
  )
}

export function resolveOAuthOrigin(request: Request): string {
  const env = readAppEnv()
  if (env.NODE_ENV !== 'production') {
    try {
      return new URL(request.url).origin
    } catch {
      return new URL(env.APP_URL).origin
    }
  }
  return new URL(env.APP_URL).origin
}

export function buildProtectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/api/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: [...SUPPORTED_OAUTH_SCOPES],
    resource_name: 'DayDock MCP Server',
  }
}

export function buildAuthorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [...SUPPORTED_OAUTH_SCOPES],
  }
}

export function buildWwwAuthenticateHeader(origin: string): string {
  return `Bearer realm="daydock-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource"`
}

export function isValidRedirectUri(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    if (parsed.hash) return false
    if (parsed.protocol === 'https:') return true
    if (parsed.protocol === 'http:') {
      return (
        parsed.hostname === 'localhost' ||
        parsed.hostname === '127.0.0.1' ||
        parsed.hostname === '[::1]'
      )
    }
    return false
  } catch {
    return false
  }
}

export function normalizeScopes(rawScope: string | null | undefined): string[] {
  if (!rawScope || !rawScope.trim()) {
    return [...DEFAULT_OAUTH_SCOPES]
  }
  const requested = rawScope
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  const supportedSet = new Set<string>(SUPPORTED_OAUTH_SCOPES)
  const valid: string[] = []
  for (const s of requested) {
    if (!supportedSet.has(s)) {
      throw new OAuthProtocolError(400, 'invalid_scope', `Unsupported scope: ${s}`)
    }
    if (!valid.includes(s)) valid.push(s)
  }
  return valid.length > 0 ? valid : [...DEFAULT_OAUTH_SCOPES]
}

export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (!PKCE_VERIFIER_RE.test(codeVerifier) || !PKCE_CHALLENGE_RE.test(expectedChallenge)) {
    return false
  }
  const computed = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url')
  return safeEqualStrings(computed, expectedChallenge)
}

function generateOpaque(prefix: string): {
  plaintext: string
  hash: string
  displayPrefix: string
} {
  const plaintext = `${prefix}${randomBytes(32).toString('base64url')}`
  return {
    plaintext,
    hash: sha256Hex(plaintext),
    displayPrefix: plaintext.slice(0, 16),
  }
}

function sanitizeClientName(raw: string | undefined): string {
  if (!raw) return 'MCP Client'
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return cleaned ? cleaned.slice(0, 80) : 'MCP Client'
}

const dcrSchema = z.object({
  client_name: z.string().max(200).optional(),
  redirect_uris: z.array(z.string().min(1).max(2048)).min(1).max(10),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z
    .enum(['none', 'client_secret_post', 'client_secret_basic'])
    .optional(),
})

export function createOAuthConsentCsrfToken(input: {
  userId: string
  clientId: string
  redirectUri: string
  codeChallenge: string
}): string {
  const secret = readAppEnv().AUTH_SECRET?.trim() || EPHEMERAL_CSRF_SECRET
  const exp = Date.now() + CONSENT_CSRF_TTL_MS
  const payload = `${input.userId}|${input.clientId}|${input.redirectUri}|${input.codeChallenge}|${exp}`
  const sig = signHmacSha256(secret, payload)
  return `${exp}.${sig}`
}

export function verifyOAuthConsentCsrfToken(
  token: string | null | undefined,
  input: {
    userId: string
    clientId: string
    redirectUri: string
    codeChallenge: string
  },
): boolean {
  if (!token) return false
  const dot = token.indexOf('.')
  if (dot <= 0) return false
  const exp = Number(token.slice(0, dot))
  const sig = token.slice(dot + 1)
  if (!Number.isFinite(exp) || exp < Date.now() || !sig) return false
  const secret = readAppEnv().AUTH_SECRET?.trim() || EPHEMERAL_CSRF_SECRET
  const payload = `${input.userId}|${input.clientId}|${input.redirectUri}|${input.codeChallenge}|${exp}`
  return verifyHmacSha256(secret, payload, sig)
}

export async function registerDynamicOAuthClient(
  db: AppDb,
  rawBody: unknown,
): Promise<Record<string, unknown>> {
  const [activeDcrCount] = await db
    .select({ value: count() })
    .from(oauthClients)
    .where(and(eq(oauthClients.registrationSource, 'dcr'), isNull(oauthClients.revokedAt)))
  if ((activeDcrCount?.value ?? 0) >= MAX_ACTIVE_DCR_CLIENTS) {
    throw new OAuthProtocolError(
      429,
      'too_many_requests',
      'Maximum number of active dynamically registered OAuth clients reached',
    )
  }
  const parsed = dcrSchema.safeParse(rawBody)
  if (!parsed.success) {
    throw new OAuthProtocolError(
      400,
      'invalid_client_metadata',
      'redirect_uris must be a non-empty array of valid URIs',
    )
  }

  for (const uri of parsed.data.redirect_uris) {
    if (!isValidRedirectUri(uri)) {
      throw new OAuthProtocolError(
        400,
        'invalid_redirect_uri',
        `Redirect URI is not allowed: ${uri}`,
      )
    }
  }

  const owner = await ensurePrimaryOwner(db)
  const authMethod = parsed.data.token_endpoint_auth_method ?? 'none'
  const clientId = `${OAUTH_CLIENT_ID_PREFIX}${randomBytes(18).toString('base64url')}`
  const secret = authMethod === 'none' ? null : generateOpaque(OAUTH_CLIENT_SECRET_PREFIX)
  const clientName = sanitizeClientName(parsed.data.client_name)

  await db.insert(oauthClients).values({
    id: randomUUID(),
    userId: owner.id,
    clientId,
    clientSecretHash: secret ? secret.hash : null,
    clientName,
    redirectUris: parsed.data.redirect_uris,
    grantTypes: ['authorization_code', 'refresh_token'],
    tokenEndpointAuthMethod: authMethod,
    registrationSource: 'dcr',
  })

  logAuditEvent('oauth.dcr_registered', { clientId, clientName, authMethod })

  return {
    client_id: clientId,
    ...(secret ? { client_secret: secret.plaintext, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: clientName,
    redirect_uris: parsed.data.redirect_uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: authMethod,
  }
}

export async function createAdminOAuthClient(
  db: AppDb,
  actor: ActorContext,
  input: {
    clientName: string
    redirectUris: string[]
    tokenEndpointAuthMethod?: 'none' | 'client_secret_post' | 'client_secret_basic'
  },
) {
  if (input.redirectUris.length === 0 || !input.redirectUris.every(isValidRedirectUri)) {
    throw new OAuthProtocolError(400, 'invalid_redirect_uri', 'All redirect URIs must be valid HTTPS or localhost URLs')
  }
  const authMethod = input.tokenEndpointAuthMethod ?? 'none'
  const clientId = `${OAUTH_CLIENT_ID_PREFIX}${randomBytes(18).toString('base64url')}`
  const secret = authMethod === 'none' ? null : generateOpaque(OAUTH_CLIENT_SECRET_PREFIX)
  const clientName = sanitizeClientName(input.clientName)

  const id = randomUUID()
  await db.insert(oauthClients).values({
    id,
    userId: actor.userId,
    clientId,
    clientSecretHash: secret ? secret.hash : null,
    clientName,
    redirectUris: input.redirectUris,
    grantTypes: ['authorization_code', 'refresh_token'],
    tokenEndpointAuthMethod: authMethod,
    registrationSource: 'admin',
  })

  return {
    id,
    clientId,
    clientSecret: secret?.plaintext ?? null,
    clientName,
    redirectUris: input.redirectUris,
    tokenEndpointAuthMethod: authMethod,
  }
}

export interface ValidatedAuthorizeParams {
  clientId: string
  clientName: string
  redirectUri: string
  resource: string
  scopes: string[]
  codeChallenge: string
  state: string | null
}

export async function validateAuthorizeParams(
  db: AppDb,
  params: {
    responseType?: string | null
    clientId?: string | null
    redirectUri?: string | null
    codeChallenge?: string | null
    codeChallengeMethod?: string | null
    scope?: string | null
    resource?: string | null
    state?: string | null
  },
  origin: string,
): Promise<ValidatedAuthorizeParams> {
  if (params.responseType !== 'code') {
    throw new OAuthProtocolError(400, 'unsupported_response_type', 'Only response_type=code is supported')
  }
  if (!params.clientId) {
    throw new OAuthProtocolError(400, 'invalid_request', 'client_id is required')
  }
  if (!params.redirectUri) {
    throw new OAuthProtocolError(400, 'invalid_request', 'redirect_uri is required')
  }
  if (params.codeChallengeMethod !== 'S256' || !params.codeChallenge || !PKCE_CHALLENGE_RE.test(params.codeChallenge)) {
    throw new OAuthProtocolError(400, 'invalid_request', 'PKCE S256 code_challenge is required')
  }

  const clientRows = await db
    .select()
    .from(oauthClients)
    .where(and(eq(oauthClients.clientId, params.clientId), isNull(oauthClients.revokedAt)))
    .limit(1)

  const client = clientRows[0]
  if (!client) {
    throw new OAuthProtocolError(400, 'invalid_client', 'Unknown or revoked OAuth client')
  }

  if (!client.redirectUris.includes(params.redirectUri)) {
    throw new OAuthProtocolError(400, 'invalid_request', 'redirect_uri does not match registered client')
  }

  const expectedResource = `${origin}/api/mcp`
  const requestedResource = params.resource?.trim() || expectedResource
  if (requestedResource !== expectedResource && requestedResource !== origin) {
    throw new OAuthProtocolError(
      400,
      'invalid_target',
      `Requested resource must match ${expectedResource}`,
    )
  }

  const scopes = normalizeScopes(params.scope)

  return {
    clientId: client.clientId,
    clientName: client.clientName,
    redirectUri: params.redirectUri,
    resource: expectedResource,
    scopes,
    codeChallenge: params.codeChallenge,
    state: params.state ?? null,
  }
}

export async function issueAuthorizationCode(
  db: AppDb,
  actor: ActorContext,
  validated: ValidatedAuthorizeParams,
): Promise<{ code: string; redirectUrl: string }> {
  const code = generateOpaque(OAUTH_AUTH_CODE_PREFIX)
  const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_MS)

  await db.insert(oauthAuthorizationCodes).values({
    id: randomUUID(),
    userId: actor.userId,
    clientId: validated.clientId,
    codeHash: code.hash,
    redirectUri: validated.redirectUri,
    resource: validated.resource,
    scopes: validated.scopes,
    codeChallenge: validated.codeChallenge,
    codeChallengeMethod: 'S256',
    expiresAt,
  })

  const redirect = new URL(validated.redirectUri)
  redirect.searchParams.set('code', code.plaintext)
  if (validated.state) {
    redirect.searchParams.set('state', validated.state)
  }

  logAuditEvent('oauth.code_issued', {
    userId: actor.userId,
    clientId: validated.clientId,
    scopes: validated.scopes,
  })

  return { code: code.plaintext, redirectUrl: redirect.toString() }
}

function parseBasicClientAuth(authHeader: string | null): {
  clientId?: string
  clientSecret?: string
} {
  if (!authHeader || !authHeader.startsWith('Basic ')) {
    return {}
  }
  try {
    const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8')
    const sep = decoded.indexOf(':')
    if (sep <= 0) return {}
    return {
      clientId: decodeURIComponent(decoded.slice(0, sep)),
      clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
    }
  } catch {
    return {}
  }
}

async function authenticateOAuthClient(
  db: AppDb,
  clientId: string,
  clientSecret: string | undefined,
) {
  const rows = await db
    .select()
    .from(oauthClients)
    .where(and(eq(oauthClients.clientId, clientId), isNull(oauthClients.revokedAt)))
    .limit(1)

  const client = rows[0]
  if (!client) {
    throw new OAuthProtocolError(401, 'invalid_client', 'Unknown or revoked client')
  }

  if (client.tokenEndpointAuthMethod !== 'none') {
    if (!clientSecret || !client.clientSecretHash) {
      throw new OAuthProtocolError(401, 'invalid_client', 'Client secret is required')
    }
    const providedHash = sha256Hex(clientSecret)
    if (!safeEqualStrings(providedHash, client.clientSecretHash)) {
      throw new OAuthProtocolError(401, 'invalid_client', 'Invalid client secret')
    }
  }

  return client
}

export async function exchangeOAuthToken(
  db: AppDb,
  params: URLSearchParams,
  request: Request,
): Promise<Record<string, unknown>> {
  const env = readAppEnv()
  const origin = resolveOAuthOrigin(request)
  const expectedResource = `${origin}/api/mcp`
  const grantType = params.get('grant_type')

  const basic = parseBasicClientAuth(request.headers.get('authorization'))
  const clientId = basic.clientId ?? params.get('client_id') ?? undefined
  const clientSecret = basic.clientSecret ?? params.get('client_secret') ?? undefined

  if (!clientId) {
    throw new OAuthProtocolError(400, 'invalid_request', 'client_id is required')
  }

  const client = await authenticateOAuthClient(db, clientId, clientSecret)
  const now = new Date()

  if (grantType === 'authorization_code') {
    const code = params.get('code') ?? ''
    const redirectUri = params.get('redirect_uri') ?? ''
    const codeVerifier = params.get('code_verifier') ?? ''
    const resource = params.get('resource')?.trim()

    if (!OAUTH_AUTH_CODE_RE.test(code)) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'Invalid authorization code')
    }
    if (resource && resource !== expectedResource && resource !== origin) {
      throw new OAuthProtocolError(400, 'invalid_target', 'Resource mismatch')
    }

    const codeHash = sha256Hex(code)
    const consumed = await db
      .update(oauthAuthorizationCodes)
      .set({ consumedAt: now })
      .where(
        and(
          eq(oauthAuthorizationCodes.codeHash, codeHash),
          eq(oauthAuthorizationCodes.clientId, client.clientId),
          isNull(oauthAuthorizationCodes.consumedAt),
          gt(oauthAuthorizationCodes.expiresAt, now),
        ),
      )
      .returning()

    const authCode = consumed[0]
    if (!authCode) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'Authorization code is invalid, expired, or already used')
    }

    if (authCode.redirectUri !== redirectUri) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'redirect_uri mismatch')
    }

    if (!verifyPkceS256(codeVerifier, authCode.codeChallenge)) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'PKCE code_verifier verification failed')
    }

    const access = generateOpaque(OAUTH_ACCESS_TOKEN_PREFIX)
    const refresh = generateOpaque(OAUTH_REFRESH_TOKEN_PREFIX)
    const familyId = randomUUID()
    const accessExpiresAt = new Date(now.getTime() + env.OAUTH_ACCESS_TTL_SECONDS * 1000)
    const refreshExpiresAt = new Date(now.getTime() + env.OAUTH_REFRESH_TTL_SECONDS * 1000)

    await db.insert(oauthTokens).values({
      id: randomUUID(),
      userId: authCode.userId,
      clientId: client.clientId,
      familyId,
      accessTokenPrefix: access.displayPrefix,
      accessTokenHash: access.hash,
      refreshTokenHash: refresh.hash,
      resource: authCode.resource,
      scopes: authCode.scopes,
      accessExpiresAt,
      refreshExpiresAt,
    })

    logAuditEvent('oauth.token_issued', {
      userId: authCode.userId,
      clientId: client.clientId,
      familyId,
      grantType: 'authorization_code',
    })

    return {
      access_token: access.plaintext,
      token_type: 'Bearer',
      expires_in: env.OAUTH_ACCESS_TTL_SECONDS,
      refresh_token: refresh.plaintext,
      scope: authCode.scopes.join(' '),
    }
  }

  if (grantType === 'refresh_token') {
    const refreshToken = params.get('refresh_token') ?? ''
    if (!OAUTH_REFRESH_TOKEN_RE.test(refreshToken)) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'Invalid refresh token')
    }

    const refreshHash = sha256Hex(refreshToken)
    const rows = await db
      .select()
      .from(oauthTokens)
      .where(
        and(
          eq(oauthTokens.refreshTokenHash, refreshHash),
          eq(oauthTokens.clientId, client.clientId),
        ),
      )
      .limit(1)

    const current = rows[0]
    if (!current) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'Unknown refresh token')
    }

    // SECURITY INVARIANT: Replay detection MUST commit full family revocation BEFORE throwing!
    if (current.rotatedAt !== null || current.revokedAt !== null) {
      await db
        .update(oauthTokens)
        .set({ revokedAt: now })
        .where(and(eq(oauthTokens.familyId, current.familyId), isNull(oauthTokens.revokedAt)))

      logAuditEvent(
        'oauth.refresh_replay_detected',
        { userId: current.userId, clientId: client.clientId, familyId: current.familyId },
        'warn',
      )

      throw new OAuthProtocolError(
        400,
        'invalid_grant',
        'Refresh token reuse detected; token family has been revoked',
      )
    }

    if (current.refreshExpiresAt && current.refreshExpiresAt <= now) {
      throw new OAuthProtocolError(400, 'invalid_grant', 'Refresh token expired')
    }

    const rotated = await db.transaction(async (tx) => {
      const updated = await tx
        .update(oauthTokens)
        .set({ rotatedAt: now })
        .where(
          and(
            eq(oauthTokens.id, current.id),
            isNull(oauthTokens.rotatedAt),
            isNull(oauthTokens.revokedAt),
          ),
        )
        .returning({ id: oauthTokens.id })

      if (updated.length === 0) {
        return null
      }

      const access = generateOpaque(OAUTH_ACCESS_TOKEN_PREFIX)
      const refresh = generateOpaque(OAUTH_REFRESH_TOKEN_PREFIX)
      const accessExpiresAt = new Date(now.getTime() + env.OAUTH_ACCESS_TTL_SECONDS * 1000)
      const refreshExpiresAt = new Date(now.getTime() + env.OAUTH_REFRESH_TTL_SECONDS * 1000)

      await tx.insert(oauthTokens).values({
        id: randomUUID(),
        userId: current.userId,
        clientId: current.clientId,
        familyId: current.familyId,
        accessTokenPrefix: access.displayPrefix,
        accessTokenHash: access.hash,
        refreshTokenHash: refresh.hash,
        resource: current.resource,
        scopes: current.scopes,
        accessExpiresAt,
        refreshExpiresAt,
      })

      return { access, refresh }
    })

    if (!rotated) {
      // Concurrent replay race: commit full family revocation outside failed rotation tx
      await db
        .update(oauthTokens)
        .set({ revokedAt: now })
        .where(and(eq(oauthTokens.familyId, current.familyId), isNull(oauthTokens.revokedAt)))

      throw new OAuthProtocolError(
        400,
        'invalid_grant',
        'Refresh token reuse detected; token family has been revoked',
      )
    }

    return {
      access_token: rotated.access.plaintext,
      token_type: 'Bearer',
      expires_in: env.OAUTH_ACCESS_TTL_SECONDS,
      refresh_token: rotated.refresh.plaintext,
      scope: current.scopes.join(' '),
    }
  }

  throw new OAuthProtocolError(400, 'unsupported_grant_type', `Unsupported grant_type: ${grantType ?? ''}`)
}

export async function revokeOAuthToken(db: AppDb, token: string): Promise<void> {
  if (!token) return
  const hash = sha256Hex(token)
  const now = new Date()

  if (OAUTH_REFRESH_TOKEN_RE.test(token)) {
    const found = await db
      .select({ familyId: oauthTokens.familyId })
      .from(oauthTokens)
      .where(eq(oauthTokens.refreshTokenHash, hash))
      .limit(1)
    if (found[0]) {
      await db
        .update(oauthTokens)
        .set({ revokedAt: now })
        .where(and(eq(oauthTokens.familyId, found[0].familyId), isNull(oauthTokens.revokedAt)))
    }
    return
  }

  if (OAUTH_ACCESS_TOKEN_RE.test(token)) {
    await db
      .update(oauthTokens)
      .set({ revokedAt: now })
      .where(and(eq(oauthTokens.accessTokenHash, hash), isNull(oauthTokens.revokedAt)))
  }
}

export async function authenticateOAuthAccessToken(
  db: AppDb,
  token: string,
  expectedOrigin: string,
): Promise<ActorContext | null> {
  if (!OAUTH_ACCESS_TOKEN_RE.test(token)) {
    return null
  }

  const tokenHash = sha256Hex(token)
  const now = new Date()

  const rows = await db
    .select({
      tokenId: oauthTokens.id,
      userId: oauthTokens.userId,
      scopes: oauthTokens.scopes,
      resource: oauthTokens.resource,
      accessExpiresAt: oauthTokens.accessExpiresAt,
      revokedAt: oauthTokens.revokedAt,
      lastUsedAt: oauthTokens.lastUsedAt,
      clientRevokedAt: oauthClients.revokedAt,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
    })
    .from(oauthTokens)
    .innerJoin(oauthClients, eq(oauthTokens.clientId, oauthClients.clientId))
    .innerJoin(users, eq(oauthTokens.userId, users.id))
    .where(eq(oauthTokens.accessTokenHash, tokenHash))
    .limit(1)

  const row = rows[0]
  if (!row || row.revokedAt || row.clientRevokedAt || row.accessExpiresAt <= now) {
    return null
  }

  const expectedResource = `${expectedOrigin}/api/mcp`
  if (row.resource !== expectedResource && row.resource !== expectedOrigin) {
    return null
  }

  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_THROTTLE_MS) {
    await db
      .update(oauthTokens)
      .set({ lastUsedAt: now })
      .where(eq(oauthTokens.id, row.tokenId))
      .catch(() => {})
  }

  return {
    userId: row.userId,
    email: row.email,
    displayName: row.displayName,
    role: row.role === 'owner' ? 'owner' : 'member',
    authType: 'oauth',
    scopes: row.scopes,
    tokenId: row.tokenId,
  }
}

export async function listOAuthClientsAndGrants(db: AppDb, actor: ActorContext) {
  const [clients, tokens] = await Promise.all([
    db
      .select({
        id: oauthClients.id,
        clientId: oauthClients.clientId,
        clientName: oauthClients.clientName,
        redirectUris: oauthClients.redirectUris,
        registrationSource: oauthClients.registrationSource,
        revokedAt: oauthClients.revokedAt,
        createdAt: oauthClients.createdAt,
      })
      .from(oauthClients)
      .where(eq(oauthClients.userId, actor.userId))
      .orderBy(desc(oauthClients.createdAt))
      .limit(50),
    db
      .select({
        id: oauthTokens.id,
        clientId: oauthTokens.clientId,
        familyId: oauthTokens.familyId,
        accessTokenPrefix: oauthTokens.accessTokenPrefix,
        scopes: oauthTokens.scopes,
        accessExpiresAt: oauthTokens.accessExpiresAt,
        revokedAt: oauthTokens.revokedAt,
        lastUsedAt: oauthTokens.lastUsedAt,
        createdAt: oauthTokens.createdAt,
      })
      .from(oauthTokens)
      .where(eq(oauthTokens.userId, actor.userId))
      .orderBy(desc(oauthTokens.createdAt))
      .limit(50),
  ])

  return { clients, tokens }
}

export async function revokeOAuthFamilyByOwner(
  db: AppDb,
  actor: ActorContext,
  familyId: string,
): Promise<void> {
  await db
    .update(oauthTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(oauthTokens.userId, actor.userId), eq(oauthTokens.familyId, familyId)))
}
