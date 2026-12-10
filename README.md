# InterviewHub

An open-source, asset-owned, AI-native (**MCP-first**) personal interview archive and preparation workbench.

## Highlights

- **Single-Codebase Dual Mode**:
  - **Local Open-Source Mode**: Zero-Docker default powered by embedded **PGlite (PostgreSQL 16)** + Local Filesystem + **Local `stdio` MCP** (`pnpm mcp:stdio`).
  - **Personal Cloud Mode**: **Vercel + Neon Postgres + Cloudflare R2** + **Remote Stateless Streamable HTTP MCP (`/api/mcp`)** with **Static Bearer PAT** and **OAuth 2.1 + PKCE (`S256`)** (compatible with Gemini Web and desktop MCP clients).
- **Complete Interview Lifecycle**: Personal profile (all fields optional) + AI-only private context library, Markdown & PDF Resume Center, immutable submitted resume snapshots + PDF artifact provenance, companies, applications, JDs, status history, communications, assessments, interviews, raw audio recordings + transcripts, prep materials, and global question bank.
- **Data Ownership & Portability**: Lossless `.ihub.zip` system snapshots with Owner ID remapping (Local ↔ Cloud migration, secrets strictly excluded) plus human-readable archive export.
- **Multi-Account Ready**: Tenant-scoped `ActorContext`, composite foreign keys `(user_id, id)`, and tenant-prefixed object storage keys.

## Quick Start (Local Mode — No Docker Required)

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

Open `http://localhost:3000` to enter the local workspace immediately.

### Connect Local MCP (`stdio`)

```json
{
  "mcpServers": {
    "interviewhub": {
      "command": "pnpm",
      "args": ["mcp:stdio"],
      "cwd": "/path/to/InterviewHub"
    }
  }
}
```

## Cloud Deployment Mode

Configure environment variables from `.env.example` (`RUNTIME_MODE=cloud`, `AUTH_MODE=single-admin`, `DB_DRIVER=postgres`, `STORAGE_DRIVER=r2`), generate an admin password hash via `pnpm auth:hash`, run `pnpm db:migrate` against `DATABASE_URL_UNPOOLED`, and deploy to Vercel.

## Documentation

- [Product & Technical Design Baseline](docs/design-proposal.md)
- [ADR 0001: MCP Protocol, Runtime Bundling & Dual Database Strategy](docs/adr/0001-mcp-and-runtime.md)
- [Engineering & Agent Collaboration Guide](AGENTS.md)
