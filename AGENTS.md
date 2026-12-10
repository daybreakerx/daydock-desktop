# AGENTS.md — DayDock 工程规范与 Agent 协作指南

本仓库托管 **DayDock**——一个开源、数据资产自主、MCP 优先（MCP-first）的个人面试归档与备考工作台。所有人类贡献者与 AI Agent（主模型、`dsh` 或内置子代理）在修改代码、文档或测试时，都**必须**严格遵守以下规范。

---

## 1. 开源与隐私红线（零容忍）

1. **公开仓库清洁红线**：严禁将真实个人信息、真实生产域名、云厂商账号 ID、数据库连接串、API Key、OAuth 密钥、管理员密码或本机私有文件路径提交到任何受 Git 跟踪的文件中。
2. **私有运维资料隔离**：个人部署脚本、密钥备份或运维记录必须严格放在 `.local/`（已加入 `.gitignore`）或环境变量中。
3. **仅使用合成测试数据**：所有测试夹具、种子数据与示例必须使用合成占位符（如 `Acme Corp`、`owner@example.com`、`https://example.test` 等）。

---

## 2. 核心架构与单代码库双模式

DayDock 采用**模块化单体（Ports & Adapters）**架构，技术栈为 **Next.js 16（App Router + Turbopack）+ React 19 + TypeScript + Tailwind CSS v4 + Drizzle ORM + Zod v4 + `@modelcontextprotocol/sdk` v1.32**：

- **本地开源模式**（`RUNTIME_MODE=local`, `DB_DRIVER=pglite`, `STORAGE_DRIVER=local`, `AUTH_MODE=local-none`）：
  - 零 Docker 开箱即用，使用嵌入式 **PGlite（PostgreSQL 16）**，数据保存在 `DAYDOCK_DATA_DIR`。
  - 本地文件系统存储位于 `DAYDOCK_DATA_DIR/storage`。
  - 通过 `stdio` 提供本地 MCP 服务（`pnpm mcp:stdio`），借助跨进程所有权锁与本机回环桥接（localhost bridge）与运行中的 Web 服务协同。
- **个人云端模式**（`RUNTIME_MODE=cloud`, `DB_DRIVER=postgres`, `STORAGE_DRIVER=r2`, `AUTH_MODE=single-admin`）：
  - **Vercel Serverless + Neon Postgres**（运行时使用池化连接 `prepare: false`；迁移使用直连 `DATABASE_URL_UNPOOLED`）+ **Cloudflare R2** + **Remote Stateless Streamable HTTP MCP（`/api/mcp`）**。
  - 同时支持 **静态 Bearer PAT**（`daydock_ak_...`）与 **OAuth 2.1 + PKCE（`S256`）**（`daydock_oat_...`），完整实现 RFC 9728 / RFC 8414 / RFC 7591 发现与动态客户端注册（DCR）。

### 目录结构

```text
src/
├── config/          # 环境变量校验解析（env.ts）与本地数据目录解析（data-dir.ts）
├── db/              # Drizzle PG 16 Schema（schema.ts）、双驱动客户端（client.ts）、PGlite 锁与桥接（pglite-lock.ts）
├── lib/             # 通用基础能力：errors、crypto、pagination、logger、http/文件名净化、rate-limit
├── modules/         # 领域服务与仓储层（所有方法强制按 ActorContext 隔离）
│   ├── audit/       # 结构化脱敏审计日志写入与游标分页查询（audit_logs）
│   ├── auth/        # 鉴权提供者（local-none | single-admin）、会话管理、scrypt 密码哈希与改密
│   ├── storage/     # StorageAdapter（Local FS | Cloudflare R2）、staging → promote 验真状态机与魔数校验
│   ├── oauth/       # OAuth 2.1（RFC 9728/8414/7591、PKCE S256、Refresh 轮换与重放全族吊销）
│   ├── mcp/         # 统一 Tool Registry（30 工具）、PDF Resources、Stateless HTTP 与 Local stdio 桥接、本地白名单导入
│   ├── profile/     # 个人基础资料（全部字段可空）+ AI 专属私密背景笔记
│   ├── resumes/     # 零脚本 MD 解析器、css-tree AST 主题净化、unpdf 文本提取、不可变快照与 PDF 产物溯源
│   ├── applications/# 公司、投递、状态流转事件、沟通记录+附件、笔试测评+附件、面试轮次
│   ├── recordings/  # 原始录音上传、HTTP Range 206 流式播放、分段为真源的逐字稿管理
│   ├── prep/        # 备考资料（application/company/general）、修订历史与全局面试题库+溯源防重
│   └── portability/ # ZIP/ZIP64 Range 解析、19 表无损 .daydock.zip 迁移、import_sessions 断点状态机与人类可读归档
├── app/             # Next.js App Router 页面与 API Route Handlers
└── components/      # 共享 UI 设计系统与各业务工作台客户端组件
scripts/             # CLI 工具：db:migrate、auth:hash、mcp-stdio、verify-runtime-bridge
drizzle/             # Drizzle 生成的 PostgreSQL 16 SQL 迁移（PGlite 与云端 Postgres 唯一真源）
docs/                # 架构参考文档（architecture.md）、跨版本迁移契约（portability-contract.md）与架构决策记录（adr/）
tests/               # Vitest 集成测试（phase0–phase4）与 Playwright E2E + WCAG 2.2 AA 无障碍测试（e2e/）
```

---

## 3. 硬性工程不变量

### 3.1 数据库与多账户扩展性
- **PostgreSQL 16 通用子集**：PGlite 运行 PG 16，云端 Postgres 可为 PG 16–18。严禁使用 PG 17/18 独占 SQL 语法；主键 UUID 一律在应用层通过 `crypto.randomUUID()` 生成。
- **单一迁移真源**：始终使用 `pnpm db:generate` 生成 SQL 到 `drizzle/`。PGlite（`drizzle-orm/pglite/migrator`）与 Neon（`DATABASE_URL_UNPOOLED` + Advisory Lock）执行同一份迁移；严禁在 Serverless 请求处理函数内执行数据库迁移。
- **Neon 池化连接**：运行时池化连接必须配置 `postgres(url, { prepare: false })`。
- **强制 `ActorContext` 与租户隔离**：所有领域服务方法必须接收 `ctx: ActorContext`（`{ userId, role, authType, scopes }`），所有查询与变更必须按 `eq(table.userId, ctx.userId)` 过滤。所有主表具备 `UNIQUE (user_id, id)`，子表通过组合外键 `(user_id, parent_id)` 防止跨租户关联注入。
- **整型乐观锁**：可变业务表统一使用单调递增整型 `version`（`DEFAULT 1`），禁止用时间戳相等做并发控制。

### 3.2 PGlite 单所有权运行时安全
- **禁止顶层实例化**：PGlite 必须惰性挂载在 `globalThis.__daydockDbPromise` 上，并在 `next.config.ts` 的 `serverExternalPackages` 中保留 `['@electric-sql/pglite', 'archiver', 'unpdf', 'css-tree']`。
- **Proxy/Middleware 零数据库依赖**：`src/proxy.ts` 严禁导入 `@/db/*` 或 `@electric-sql/pglite`。
- **动态路由声明**：读取数据库的页面与布局必须声明 `export const dynamic = 'force-dynamic'`，防止 `next build` 争抢 PGlite 文件锁。
- **跨进程锁与桥接**：本地 Web 持有 `DAYDOCK_DATA_DIR/.pglite.owner.lock`（原子锁目录 + 心跳）并写入 `.runtime-bridge.json`。本地 `stdio` MCP 优先经 `127.0.0.1` + `X-Bridge-Secret` + 严格 `Host` 校验转发到运行中的 Web；Web 未启动时按单次调用加锁、执行、关闭并释放锁。

### 3.3 对象存储与 R2 生命周期前缀
- 对象 Key 必须在顶层严格区分生命周期前缀（Cloudflare R2 生命周期规则使用字面前缀匹配，不支持 `*` 通配符）：
  - 永久资产：`assets/users/<userId>/<category>/<assetId>.<ext>`（永不过期）
  - 上传暂存：`staging/users/<userId>/<assetId>`（1 天自动过期）
  - 导入暂存：`tmp-imports/users/<userId>/<importId>.daydock.zip`（1 天自动过期 + 中止未完成分段上传）
- Presigned PUT 必须签名 `content-length` 与 `content-type`（`signableHeaders: new Set(['content-length', 'content-type'])`）且有效期 ≤ 300 秒。
- Multipart 上传由服务端代理 Create/Complete/Abort，仅向客户端签发 `UploadPart` URL。
- 资产转正（`complete`）及 `.daydock.zip` 资产导入均必须校验字节数、MIME 白名单、SVG/HTML 禁用与魔数（`verifyMagicBytes`），验证通过后才写入 `assets/`。

### 3.4 安全红线、简历沙箱、MCP / OAuth 2.1 与迁移安全
- **简历零脚本执行**：严禁上传或执行用户自定义 JS/Python 简历脚本。可选 Scoped CSS 必须经 `css-tree`（npm 包名 `css-tree`，非过时的 `csstree`）严格白名单 AST 校验并重序列化，强制 `.resume-page` 作用域，严禁 `url()`、`image-set()`、`@import`、`@font-face`、反斜杠转义、`--*` 自定义属性与兄弟组合器逃逸；严禁上传 SVG/HTML。
- **不可变快照与 PDF 产物分离**：`resume_snapshots` 写入后不可原地修改内容，人工纠错必须追加新行（`supersedes_snapshot_id`、`correction_reason`）。PDF 产物存放在 `resume_snapshot_artifacts`，并显式标识 `artifact_origin`（`actual_submitted_pdf` | `master_uploaded_pdf` | `derived_render_pdf`）。
- **Remote MCP（`/api/mcp`）**：
  - 每请求独立创建 Stateless `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`，并在 `finally` 中关闭。
  - 严禁接受 Web Session Cookie；仅接受 `Authorization: Bearer daydock_ak_...`（PAT）或 `daydock_oat_...`（OAuth 2.1）；数据库仅存 SHA-256 哈希与前缀，`last_used_at` 按 5 分钟节流更新。
  - 严格校验 `Origin`：允许无 `Origin` 的非浏览器客户端；携带 `Origin` 时必须命中 `APP_URL` 或 `MCP_ALLOWED_ORIGINS`（否则 `403`）。
  - 全部工具使用顶层扁平 `z.strictObject`，声明全部 4 项标准 MCP 注解（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint: false`），服务端统一校验 Scope，并返回紧凑 JSON；云端 PDF MCP Resources 限制单文件 ≤ 3 MB 以满足 Vercel 4.5 MB 同步响应上限。
- **OAuth 2.1 不变量**：强制 PKCE `S256`、`resource`/audience 绑定、60 秒一次性授权码、Refresh Token 轮换与重放检测（**检测到重放必须先提交全族吊销事务再抛错**）。
- **Local MCP `ingest_local_file`**：仅本地 `stdio` 模式可用（绝不暴露于 `/api/mcp`），默认关闭，须配置 `LOCAL_INGEST_ALLOWED_DIRS` 开启；在调用任何 `fs.*` API **之前**即通过字符串规则拦截 Windows UNC（`\\`、`//`）、设备路径（`\\?\`、`\\.\`）、ADS（`:`）与保留设备名，随后经 `realpath`、`O_RDONLY | O_NOFOLLOW` 与魔数校验防止 TOCTOU。
- **无损迁移（`.daydock.zip`）与可读归档安全**：
  - 严格排除 `users`、`sessions`、`mcp_tokens`、`oauth_*`、`mcp_idempotency_keys`、`audit_logs`、`import_sessions` 9 张身份/凭据/运维表，完整覆盖 19 张业务表。
  - 导入通过 `storage.getRange` 预检 ZIP/ZIP64 Central Directory，强制限制条目数、压缩体积、解压体积、压缩比、Zip Slip、Windows 保留名、CRC-32、跨租户 PK 冲突与原子 CAS 状态转换；导入时重洗 `scopedCss` 并重新渲染安全 `htmlSnapshot`；合并模式严禁静默按时间覆盖，清空覆盖模式必须二次确认。
  - 人类可读归档（`DayDock-Archive-YYYYMMDD.zip`）默认排除原始录音与高敏感/未对 Agent 公开的 AI 背景笔记，并强制提示明文安全风险。

### 3.5 UI 风格、文案与无障碍规范
- 视觉风格：**现代化、高级、易用**——克制的中性明暗双色板、单一低饱和强调色、细腻 1px 边框层级、中英混排清晰且数字等宽对齐（`font-variant-numeric: tabular-nums`），通过 `@axe-core/playwright` WCAG 2.2 AA 无障碍门禁。
- 深色模式下，A4 简历纸张预览画布必须锁定纯白背景（`#ffffff`）。
- 面向用户的中英文 UI 文案由主模型编写把关，子代理仅原样写入定稿文案。

---

## 4. 常用开发与验收命令

```bash
pnpm dev              # 启动 Next.js 16 本地开发服务
pnpm build            # 生产构建
pnpm start            # 启动生产服务
pnpm typecheck        # TypeScript 严格类型检查（tsc --noEmit）
pnpm lint             # ESLint 代码规范检查
pnpm test             # Vitest 全量集成测试套件（Phase 0–4）
pnpm test:e2e         # Playwright E2E 与 WCAG 2.2 AA 无障碍门禁
pnpm verify:bridge    # 本地 PGlite 锁与 stdio MCP 并发桥接实证脚本
pnpm db:generate      # 生成 Drizzle PostgreSQL 16 SQL 迁移到 drizzle/
pnpm db:migrate       # 执行数据库迁移（PGlite 或云端 Postgres 直连加锁）
pnpm auth:hash        # 生成管理员登录 scrypt 密码哈希（ADMIN_PASSWORD_HASH）
pnpm mcp:stdio        # 启动本地 stdio MCP 服务
```
