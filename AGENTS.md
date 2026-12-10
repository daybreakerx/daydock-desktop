# AGENTS.md — InterviewHub Engineering & Agent Collaboration Guide

This repository hosts **InterviewHub**, an open-source, asset-owned, MCP-first personal interview archive and preparation workbench. Every human contributor and AI agent (main model, `dsh`, or built-in subagents) MUST follow the rules below.

---

## 1. Open-Source & Privacy Redlines (ZERO TOLERANCE)

1. **Public Repo Hygiene**: Never commit real personal details, real production domains, cloud account IDs, database connection strings, API keys, OAuth secrets, or local personal file paths into any tracked file.
2. **Private Operational Notes**: Keep personal deployment scripts or notes strictly inside `.local/` (gitignored) or environment variables.
3. **Synthetic Test Data Only**: All fixtures, seeds, and test cases must use synthetic placeholder names (`Acme Corp`, `owner@example.com`, `https://example.test`, etc.).

---

## 2. Core Architecture & Single-Codebase Dual Mode

InterviewHub is a **Modular Monolith (Ports & Adapters)** built with **Next.js 16 (App Router) + React 19 + TypeScript + Tailwind CSS v4 + Drizzle ORM**:

- **Local Open-Source Mode** (`RUNTIME_MODE=local`, `DB_DRIVER=pglite`, `STORAGE_DRIVER=local`, `AUTH_MODE=local-none`):
  - Zero-Docker default using embedded **PGlite (PostgreSQL 16)** stored in `IHUB_DATA_DIR`.
  - Local filesystem storage under `IHUB_DATA_DIR/storage`.
  - Local MCP server via `stdio` (`pnpm mcp:stdio`), coordinating with a running Web server through a cross-process lock + localhost bridge.
- **Cloud Personal Mode** (`RUNTIME_MODE=cloud`, `DB_DRIVER=postgres`, `STORAGE_DRIVER=r2`, `AUTH_MODE=single-admin`):
  - Vercel Serverless + Neon Postgres (pooled runtime `prepare: false`; unpooled migrations) + Cloudflare R2 + Remote Stateless Streamable HTTP MCP (`/api/mcp`).
  - Supports **Static Bearer PAT** (`ihub_ak_...`) and **OAuth 2.1 + PKCE (`S256`)** (`ihub_oat_...`) with RFC 9728 / RFC 8414 / RFC 7591 discovery and DCR.

### Directory Layout

```text
src/
├── config/          # Validated env parsing (env.ts) and path resolution (data-dir.ts)
├── db/              # Drizzle PG 16 schema (schema.ts), dual driver (client.ts), PGlite lock/bridge, migrations
├── lib/             # Shared primitives: errors, crypto, pagination, logger, safe filename, rate limit
├── modules/         # Domain services & repositories (strictly ActorContext-scoped)
│   ├── auth/        # AuthProvider (local-none | single-admin), sessions, scrypt password hashing
│   ├── storage/     # StorageAdapter (Local FS | Cloudflare R2), staging->promote state machine
│   ├── oauth/       # OAuth 2.1 (RFC 9728/8414/7591, PKCE S256, token rotation & replay family revocation)
│   ├── mcp/         # Unified Tool Registry, Stateless HTTP & stdio transports, PAT + OAuth auth, idempotency
│   ├── profile/     # User profile (all fields optional) + AI private context notes
│   ├── resumes/     # Safe MD parser, csstree AST themes, PDF text extraction, snapshots & artifacts
│   ├── applications/# Companies, applications, status events, communications, assessments, interviews
│   ├── recordings/  # Audio asset uploads, Range streaming, transcripts
│   ├── prep/        # Prep materials (application/company/general) & global question bank + occurrences
│   └── portability/ # .ihub.zip lossless export/import (Owner remapping, import_sessions) & readable archive
├── app/             # Next.js App Router pages & API route handlers
└── components/      # Shared UI design system & feature components
scripts/             # CLI tools: migrate, auth:hash, mcp-stdio, verification spikes
drizzle/             # Generated PostgreSQL 16 SQL migrations (single source of truth for PGlite & Postgres)
docs/                # Design proposal & ADRs (100% open-source safe)
tests/               # Vitest unit/integration tests & Playwright E2E tests
```

---

## 3. Hard Engineering Invariants

### 3.1 Database & Multi-Account Extensibility
- **PostgreSQL 16 Common Subset**: PGlite runs PG 16 while cloud Postgres may run PG 16–18. Never use PG 17/18-only SQL features. Generate UUIDs in application code via `crypto.randomUUID()`.
- **Single Migration Source**: Always generate SQL migrations with `pnpm db:generate` into `drizzle/`. Both PGlite (`drizzle-orm/pglite/migrator`) and Neon (`DATABASE_URL_UNPOOLED` + advisory lock) execute the exact same migrations. Never run migrations inside serverless request handlers.
- **Neon Pooled Connection**: Always configure `postgres(url, { prepare: false })` for runtime pooled queries.
- **Mandatory `ActorContext` & Tenant Isolation**: Every domain service method receives `ctx: ActorContext` (`{ userId, role, authType, scopes }`). Every query and mutation MUST filter by `eq(table.userId, ctx.userId)`. All parent tables have `UNIQUE (user_id, id)` and child tables use composite FKs `(user_id, parent_id)`.
- **Optimistic Locking**: Mutable business tables use monotonic integer `version` (`DEFAULT 1`), never timestamp equality.

### 3.2 PGlite Single-Owner Runtime Safety
- **No Top-Level Instantiation**: Lazily initialize PGlite on `globalThis.__ihubPgliteInitPromise`.
- **No DB in Proxy/Middleware**: `src/proxy.ts` must NEVER import `@/db/*` or `@electric-sql/pglite`.
- **Dynamic Routes**: Pages/layouts reading the database must declare `export const dynamic = 'force-dynamic'` so `next build` never contends for PGlite locks.
- **Cross-Process Lock & Bridge**: Local Web holds `IHUB_DATA_DIR/.pglite.owner.lock` (atomic lock dir + heartbeat) and writes `.runtime-bridge.json`. Local `stdio` MCP routes tool calls to the running Web bridge (`127.0.0.1` + `X-Bridge-Secret` + strict `Host` check) when available; otherwise acquires the lock per call, runs, closes PGlite, and releases the lock.

### 3.3 Storage & R2 Lifecycle Prefixes
- Object keys MUST separate lifecycle prefixes at the top level (R2 lifecycle rules use literal prefix matching, no `*` wildcards):
  - Permanent assets: `assets/users/<userId>/<category>/<assetId>.<ext>` (no expiration)
  - Upload staging: `staging/users/<userId>/<assetId>` (1-day lifecycle expiration)
  - Import staging: `tmp-imports/users/<userId>/<importId>.ihub.zip` (1-day lifecycle expiration + abort incomplete multipart)
- Presigned PUT URLs must sign `content-length` and `content-type` (`signableHeaders: new Set(['content-length', 'content-type'])`) with short expiry (≤ 300s).
- Server proxies Multipart create/complete/abort and only presigns `UploadPart`.
- Promote (`complete`) must verify byte size and magic bytes before promoting `staging/` → `assets/`.

### 3.4 Security, Resume Safety & MCP / OAuth 2.1
- **Zero Script Execution in Resumes**: Never allow user-supplied JS/Python resume scripts. Optional Scoped CSS must be AST-parsed and re-serialized via `csstree` with `.resume-page` scoping and zero external `url()`/`@import`/`@font-face`. Disallow SVG/HTML uploads.
- **Immutable Snapshots vs Artifacts**: `resume_snapshots` rows are strictly immutable after insert; manual corrections append a new row (`supersedes_snapshot_id`, `correction_reason`). PDF files live in `resume_snapshot_artifacts` with explicit `artifact_origin` (`actual_submitted_pdf` | `master_uploaded_pdf` | `derived_render_pdf`).
- **Remote MCP (`/api/mcp`)**:
  - Stateless per-request `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`, always closed in `finally`.
  - Reject Web Session Cookies; accept only `Authorization: Bearer ihub_ak_...` (PAT) or `ihub_oat_...` (OAuth 2.1). Store only SHA-256 hashes + display prefix; throttle `last_used_at` updates (5 min).
  - Validate `Origin` header: allow missing `Origin`; when present, must match `APP_URL` or `MCP_ALLOWED_ORIGINS` (else `403`).
  - All tools use top-level flat `z.strictObject`, declare all 4 MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint: false`), enforce server-side Scope checks, and return compact JSON.
- **OAuth 2.1 Invariants**: Mandatory PKCE `S256`, `resource`/audience binding, 60s one-time auth codes, Refresh Token rotation with replay detection that **commits full family revocation before throwing**. Never export `sessions`, `mcp_tokens`, `oauth_*`, or `mcp_idempotency_keys` in `.ihub.zip`.
- **Local MCP `ingest_local_file`**: Disabled unless `LOCAL_INGEST_ALLOWED_DIRS` is set; reject Windows UNC (`\\`, `//`), device paths (`\\?\`, `\\.\`), ADS (`:`), and reserved device names BEFORE calling any `fs.*` API.

### 3.5 UI & Copy Standards
- Aesthetic: **Modern, refined, effortless** — restrained neutral light/dark palette, subtle single low-saturation accent, crisp 1px borders, clean CJK/Latin typography with tabular numerals (`font-variant-numeric: tabular-nums`), WCAG 2.2 AA accessibility.
- Dark mode MUST keep A4 resume paper preview pure white (`#ffffff`).
- User-facing Chinese/English UI copy is authored by the main model (subagents write exact provided copy).

---

## 4. Standard Commands

```bash
pnpm dev              # Start Next.js 16 dev server
pnpm build            # Production build
pnpm start            # Start production server
pnpm typecheck        # TypeScript strict check (tsc --noEmit)
pnpm lint             # ESLint check
pnpm test             # Vitest unit & integration suite
pnpm db:generate      # Generate Drizzle SQL migrations into drizzle/
pnpm db:migrate       # Run migrations (PGlite or Postgres unpooled with advisory lock)
pnpm auth:hash        # Generate scrypt password hash for ADMIN_PASSWORD_HASH
pnpm mcp:stdio        # Run Local MCP stdio server
```
