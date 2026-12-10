# ADR 0001: MCP Protocol, Runtime Bundling, and Dual Database Strategy

- **Status**: Accepted (Phase 0 Baseline)
- **Date**: 2026-12-10

## Context

InterviewHub must run from a single TypeScript codebase in two modes:
1. **Open-Source Local Mode** (Windows/macOS/Linux without Docker): embedded database + local filesystem + `stdio` MCP server.
2. **Personal Cloud Mode** (Vercel Serverless + Neon Postgres + Cloudflare R2): Remote HTTP MCP supporting both desktop/CLI clients (Static Bearer PAT) and web connectors such as Gemini Web (OAuth 2.1 + PKCE `S256`).

## Decisions

### 1. MCP SDK & Transport Baseline
- Lock `@modelcontextprotocol/sdk` to the **v1.32.x** line (aligned with Zod v4 and `WebStandardStreamableHTTPServerTransport`).
- Remote `/api/mcp` runs in **Stateless Streamable HTTP** mode:
  - Every `POST /api/mcp` instantiates a fresh `McpServer` and `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`, and closes both in `finally`.
  - Unauthenticated requests return `401` with RFC 9728 `WWW-Authenticate: Bearer realm="interviewhub-mcp", resource_metadata="<origin>/.well-known/oauth-protected-resource"`.
  - Authenticated `GET` / `DELETE` return `405` (`Allow: POST`).
  - `Origin` validation allows missing `Origin` (non-browser clients) and restricts present `Origin` headers to `APP_URL` + `MCP_ALLOWED_ORIGINS` (`403` otherwise).
- Discovery endpoints serve both `/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/api/mcp` (RFC 9728), plus `/.well-known/oauth-authorization-server` (RFC 8414) and `/.well-known/openid-configuration`.
- Local `stdio` MCP shares the exact same Tool Registry (`src/modules/mcp/registry.ts`), switching only the transport and local owner/bridge execution path.

### 2. Dual Database Compatibility (PGlite PG 16 + Neon PG 16–18)
- All Drizzle schema definitions and queries stay strictly within the **PostgreSQL 16 common subset**.
- Primary key UUIDs are generated in application code (`crypto.randomUUID()`).
- Single migration directory `drizzle/` generated via `drizzle-kit generate`:
  - PGlite runs `drizzle-orm/pglite/migrator`.
  - PostgreSQL runs `drizzle-orm/postgres-js/migrator` over `DATABASE_URL_UNPOOLED` guarded by a PostgreSQL advisory lock.
  - Runtime PostgreSQL connections use `postgres(DATABASE_URL, { prepare: false })` for serverless pooler compatibility.

### 3. Next.js 16 + PGlite Packaging & Ownership
- Mark `@electric-sql/pglite` in `next.config.ts` `serverExternalPackages` so its WASM and data assets are resolved directly from `node_modules` by Node.js at runtime rather than broken by Turbopack bundling.
- Guard PGlite initialization lazily on `globalThis.__ihubPgliteInitPromise`; never import DB modules in `src/proxy.ts`.
- Enforce cross-process single ownership via an atomic lock directory `IHUB_DATA_DIR/.pglite.owner.lock` with periodic heartbeat mtime updates and stale lock takeover, paired with an atomic `.runtime-bridge.json` file for Local MCP → Local Web forwarding.

## Verification Criteria (Phase 0)
- `pnpm typecheck`, `pnpm build`, `pnpm start` succeed cleanly with PGlite enabled.
- Dual-driver migrations apply cleanly to PGlite (and Neon when configured).
- Cross-process stress tests pass: Web-before-MCP, MCP-before-Web, concurrent MCP tool calls, and stale lock recovery.
- OAuth 2.1 discovery, DCR, PKCE `S256` code exchange, Refresh Token rotation + replay family revocation, PAT auth, and `/api/mcp` `initialize`/`tools/list`/`tools/call` pass automated integration tests.
