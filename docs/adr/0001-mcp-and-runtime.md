# ADR 0001：MCP 协议、运行时打包与双数据库策略

- **状态**：已采纳并完成全链路验证
- **日期**：2026-12-10

---

## 背景

InterviewHub 需要在同一份 TypeScript 代码库下无缝支持两种运行模式：

1. **本地开源模式**（Windows / macOS / Linux，零 Docker）：嵌入式数据库 + 本地文件系统存储 + 本地 `stdio` MCP 服务。
2. **个人云端模式**（Vercel Serverless + Neon Postgres + Cloudflare R2）：远程 HTTP MCP 服务，同时支持桌面/CLI 客户端（静态 Bearer PAT）与网页端连接器（如 Gemini Web，基于 OAuth 2.1 + PKCE `S256`）。

---

## 核心架构决策

### 1. MCP SDK 与传输基线
- 锁定 `@modelcontextprotocol/sdk` 至 **v1.32.x** 主线（与 Zod v4 及 `WebStandardStreamableHTTPServerTransport` 原生对齐）。
- 远程端点 `/api/mcp` 运行于 **Stateless Streamable HTTP** 模式：
  - 每次 `POST /api/mcp` 独立实例化 `McpServer` 与 `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`，并在 `finally` 中可靠释放。
  - 未鉴权请求返回 `401`，并按 RFC 9728 携带 `WWW-Authenticate: Bearer realm="interviewhub-mcp", resource_metadata="<origin>/.well-known/oauth-protected-resource"`。
  - 已鉴权的 `GET` / `DELETE` 返回 `405`（`Allow: POST`）。
  - `Origin` 校验允许缺失 `Origin` 的非浏览器客户端；携带 `Origin` 时必须命中 `APP_URL` 或 `MCP_ALLOWED_ORIGINS`，否则返回 `403`。
- 发现端点同时提供 `/.well-known/oauth-protected-resource` 与 `/.well-known/oauth-protected-resource/api/mcp`（RFC 9728），以及 `/.well-known/oauth-authorization-server`（RFC 8414）与 `/.well-known/openid-configuration`。
- 本地 `stdio` MCP 与远程 `/api/mcp` 共享同一份 Tool Registry（`src/modules/mcp/registry.ts`）与 PDF Resources 定义（`src/modules/mcp/resources.ts`），仅切换传输层与本地所有权桥接路径（本地专属的 `ingest_local_file` 严禁暴露至 `/api/mcp`）。

### 2. 双数据库兼容策略（PGlite PG 16 + Neon PG 16–18）
- 所有 Drizzle Schema 定义与查询严格限定在 **PostgreSQL 16 通用子集**（含列级 `ON DELETE SET NULL (source_resume_id)` 与 `UNIQUE NULLS NOT DISTINCT`）。
- 所有主键 UUID 均在应用层通过 `crypto.randomUUID()` 生成，不依赖云端扩展或 PG 17/18 新函数。
- 统一维护唯一迁移目录 `drizzle/`（由 `drizzle-kit generate` 生成）：
  - PGlite 使用 `drizzle-orm/pglite/migrator` 自动应用迁移；
  - 云端 PostgreSQL 通过 `pnpm db:migrate` 连接 `DATABASE_URL_UNPOOLED` 并加 PostgreSQL Advisory Lock 串行执行迁移；
  - Serverless 运行时池化连接始终配置 `postgres(DATABASE_URL, { prepare: false })`。

### 3. Next.js 16 + PGlite 运行时打包与跨进程所有权
- 在 `next.config.ts` 中将 `@electric-sql/pglite`、`archiver`、`unpdf`、`css-tree` 声明为 `serverExternalPackages`，确保 WASM 与原生依赖在运行时由 Node.js 从 `node_modules` 直接加载，避免被 Turbopack 错误打包。
- PGlite 实例严格惰性初始化并挂载在 `globalThis.__ihubPgliteInitPromise`；`src/proxy.ts` 严禁导入数据库模块；读库页面统一声明 `export const dynamic = 'force-dynamic'`。
- 通过原子锁目录 `IHUB_DATA_DIR/.pglite.owner.lock`（含定期心跳 mtime 更新与过期死锁接管）配合原子写入的 `.runtime-bridge.json`，确保本地 Web 与多个并发 `stdio` MCP 进程不发生 PGlite 文件锁冲突。

---

## 落地验收结果

- `pnpm typecheck`、`pnpm lint`、`pnpm build` 与 `pnpm start` 在 PGlite 启用状态下均零错误通过。
- 同一份 `drizzle/` 迁移已在本地 PGlite（PG 16）与云端 Neon（PG 18）上实测通过。
- 跨进程并发与恢复测试（先开 MCP 后开 Web、先开 Web 后并发双 MCP、残余死锁自动接管）经 `pnpm verify:bridge` 与 `tests/phase0.test.ts` 持续验证通过。
- OAuth 2.1 发现、DCR、PKCE `S256`、Refresh Token 轮换与重放全族吊销、静态 PAT 鉴权以及 `/api/mcp` 全套工具与 PDF Resources 均已通过自动化集成测试及云端真实生产验证。
