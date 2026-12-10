# InterviewHub

An open-source, asset-owned, AI-native (**MCP-first**) personal interview archive and preparation workbench.

InterviewHub keeps your entire job-search and interview lifecycle in one structured workspace—companies, applications, JDs, status timelines, immutable submitted resume snapshots, communications, assessments, interview rounds, raw audio recordings, transcripts, agent-generated prep materials, and a cross-company global question bank—accessible both from a clean Web UI and directly by AI coding/chat agents over **Model Context Protocol (MCP)**.

---

## Core Capabilities

- **Single-Codebase Dual Mode**:
  - **Local Open-Source Mode (Zero Docker)**: Embedded **PGlite (PostgreSQL 16)** + Local Filesystem + **Local `stdio` MCP** (`pnpm mcp:stdio`) with cross-process lock & localhost bridge coordination.
  - **Personal Cloud Mode**: **Vercel Serverless + Neon Postgres + Cloudflare R2** + **Remote Stateless Streamable HTTP MCP (`/api/mcp`)** with both **Static Bearer PAT (`ihub_ak_...`)** and **OAuth 2.1 + PKCE (`S256`) (`ihub_oat_...`)** (RFC 9728 / RFC 8414 / RFC 7591 DCR) for web and desktop MCP clients.
- **Resume Center & Immutable Submitted Snapshots**:
  - Safe zero-script Markdown resume parser + declarative theme presets + `css-tree` AST-sanitized Scoped CSS + A4 live preview (locked pure-white paper canvas in dark mode) + offline CSP-hardened HTML/print-to-PDF export.
  - Upload your own PDF resumes with `unpdf` text extraction quality grading (`ok | low_text_warning | empty_or_scanned | failed`) and manual AI-readable text override.
  - Bind a frozen **immutable snapshot** (`resume_snapshots`) to any application, tracking PDF provenance (`actual_submitted_pdf` vs `master_uploaded_pdf` vs `derived_render_pdf`) so editing or deleting a master resume never alters historical submissions.
- **End-to-End Archive & Audio Loop**:
  - Optional personal profile + AI-only private context notes (sensitive categories default to `visibleToAgent = false`).
  - Companies, applications (Kanban / Table), status history, communications + attachments, assessments + attachments, interview rounds, raw audio recordings with HTTP `206` Range playback, and segments-authoritative transcripts.
- **Prep Materials, Global Question Bank & Complete MCP**:
  - Application-, company-, and general-scoped prep materials with floating TOC reader and revision history.
  - Global question bank with flashcard study mode, mastery tracking, and PostgreSQL 16 `UNIQUE NULLS NOT DISTINCT` cross-company occurrence provenance.
  - Unified MCP Tool Registry (30 tools + local-only `ingest_local_file` + on-demand PDF MCP Resources `interviewhub://resumes/{id}/pdf` and `interviewhub://snapshots/{id}/pdf`).
- **True Data Ownership & Dual-Mode Portability**:
  - **Lossless System Migration (`.ihub.zip`)**: Single `REPEATABLE READ` snapshot across all 19 business tables (strictly excluding sessions, PATs, and OAuth tokens), automatic Owner ID remapping, Range-based ZIP/ZIP64 preflight (Zip Slip / Zip Bomb / CRC-32 / magic-byte hardened), explicit conflict resolution (`keep_local` vs `use_backup`, never silent overwrite), resumable `import_sessions`, and Chromium `fflate` + `showSaveFilePicker` streaming for large cloud archives.
  - **Human-Readable Personal Archive (`InterviewHub-Archive-YYYYMMDD.zip`)**: Clean offline folder tree with Markdown, self-contained HTML, and original PDFs, explicit plaintext security warning, and independent opt-in toggles for raw audio recordings and sensitive AI notes.
- **Multi-Account Ready & WCAG 2.2 AA Accessible**:
  - Mandatory `ActorContext` scoping, composite foreign keys `(user_id, id)`, tenant-prefixed storage keys, structured redacted `audit_logs`, and automated `@axe-core/playwright` WCAG 2.2 AA checks.

---

## Quick Start (Local Mode — Zero Docker)

### Prerequisites
- Node.js `>= 22`
- `pnpm` `>= 10`

### 1. Install & Run

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

Open `http://localhost:3000` to enter your local workspace immediately (no login required in `AUTH_MODE=local-none`; data is stored locally in `IHUB_DATA_DIR`).

### 2. Connect Local MCP (`stdio`)

Add InterviewHub to your MCP client (Cursor, Claude Code, Antigravity, Windsurf, etc.):

```json
{
  "mcpServers": {
    "interviewhub": {
      "command": "pnpm",
      "args": ["mcp:stdio"],
      "cwd": "/absolute/path/to/InterviewHub"
    }
  }
}
```

- Works seamlessly whether the local Web server is already running (routes over the authenticated localhost runtime bridge) or stopped (acquires the cross-process PGlite owner lock per call).
- To enable local audio/PDF ingestion via `ingest_local_file`, explicitly configure `LOCAL_INGEST_ALLOWED_DIRS` in `.env.local` (disabled by default; blocks UNC/device/ADS/symlink/sensitive paths before filesystem access).

---

## Cloud Deployment (Vercel + Neon + Cloudflare R2)

1. **Database (Neon Postgres 16+)**:
   - Create a Neon project and obtain both pooled (`DATABASE_URL`) and unpooled (`DATABASE_URL_UNPOOLED`) connection strings.
   - Run Drizzle migrations once against the unpooled URL:
     ```bash
     DATABASE_URL_UNPOOLED="postgresql://..." pnpm db:migrate
     ```
2. **Object Storage (Cloudflare R2)**:
   - Create a private R2 bucket and configure CORS for your `APP_URL` (`GET`, `PUT`, `HEAD`, exposing `ETag`, `Content-Range`, `Accept-Ranges`, `Content-Length`).
   - Add two 1-day lifecycle expiration rules targeting the literal top-level prefixes `staging/` and `tmp-imports/` (leaving `assets/` permanent).
3. **Admin Credentials & Secrets**:
   - Generate a `scrypt` admin password hash:
     ```bash
     pnpm auth:hash
     ```
   - Generate a 32+ byte hex `AUTH_SECRET`.
4. **Deploy to Vercel**:
   - Set `RUNTIME_MODE=cloud`, `AUTH_MODE=single-admin`, `DB_DRIVER=postgres`, `STORAGE_DRIVER=r2`, `APP_URL=https://your-domain.example`, and your Neon / R2 / Admin environment variables in Vercel.
   - Connect desktop MCP clients via a Static Bearer PAT (`/settings?tab=mcp`) or web MCP connectors (such as Gemini Web) via OAuth 2.1 auto-discovery at `https://your-domain.example/api/mcp`.

---

## Commands & Verification

```bash
pnpm dev              # Start Next.js 16 dev server
pnpm build            # Production build
pnpm start            # Start production server
pnpm typecheck        # TypeScript strict check (tsc --noEmit)
pnpm lint             # ESLint check
pnpm test             # Vitest unit & integration suite (Phases 0-4)
pnpm test:e2e         # Playwright E2E + WCAG 2.2 AA axe-core gate
pnpm verify:bridge    # Local PGlite lock + stdio MCP bridge verification
pnpm db:generate      # Generate Drizzle SQL migrations into drizzle/
pnpm db:migrate       # Run migrations (PGlite or Postgres unpooled)
pnpm auth:hash        # Generate scrypt password hash for ADMIN_PASSWORD_HASH
pnpm mcp:stdio        # Run Local MCP stdio server
```

---

## Architecture & Security Documentation

- [Product & Technical Design Baseline](docs/design-proposal.md)
- [ADR 0001: MCP Protocol, Runtime Bundling & Dual Database Strategy](docs/adr/0001-mcp-and-runtime.md)
- [Engineering & Agent Collaboration Guide](AGENTS.md)
