# DayDock

一个开源、数据资产完全自主、AI 原生（**MCP 优先**）的个人面试归档与备考工作台。

DayDock 将求职与面试全生命周期沉淀在同一座结构化工作台中——公司、投递岗位、岗位 JD、状态流转、不可变投递简历快照、沟通记录、笔试测评、多轮面试复盘、面试原始录音与逐字稿、AI 备考资料以及跨公司全局面试题库——既支持现代化的 Web 界面日常管理，也能通过 **Model Context Protocol（MCP）** 让本地与云端 AI Agent 直接检索上下文、生成针对性备考资料并沉淀面经题库。

---

## 核心特性

- **单代码库双运行模式**：
  - **本地开源模式（零 Docker）**：内置 **PGlite（PostgreSQL 16）** 嵌入式数据库 + 本地文件存储 + **本地 `stdio` MCP（`pnpm mcp:stdio`）**，通过跨进程文件锁与本地桥接与 Web 服务无缝协同。
  - **个人云端模式**：**Vercel Serverless + Neon Postgres + Cloudflare R2** + **Remote Stateless Streamable HTTP MCP（`/api/mcp`）**，同时支持 **静态 Bearer PAT（`daydock_ak_...`）** 与 **OAuth 2.1 + PKCE（`S256`）（`daydock_oat_...`）**（完整实现 RFC 9728 / RFC 8414 / RFC 7591，可直接接入 Gemini Web 等网页端 MCP 连接器）。
- **简历中心与不可变投递快照**：
  - 零脚本 Markdown 简历解析器 + 声明式主题预设 + `css-tree` AST 安全净化 Scoped CSS + 左编右看 A4 实时画布（深色模式下纸张画布锁定纯白）+ 离线自包含 CSP-hardened HTML / 浏览器打印 A4 PDF 导出。
  - 支持直接上传自备 PDF 简历，自动通过 `unpdf` 提取文本并做质量分级（`ok | low_text_warning | empty_or_scanned | failed`），同时支持人工校对覆盖 AI 读取文本。
  - 投递绑定时一键冻结不可变快照（`resume_snapshots`），清晰区分 `actual_submitted_pdf`（实际投递 PDF）、`master_uploaded_pdf`（母版上传 PDF）与 `derived_render_pdf`（系统派生 PDF），修改或删除母版简历绝不影响历史投递记录。
- **全流程面试档案与音频闭环**：
  - 全部字段可选的个人基础资料 + AI 专属私密背景库（涉密与薪资偏好等敏感类别默认不对 Agent 公开）。
  - 公司、投递（看板 / 表格切换）、状态历史、沟通记录与附件、笔试测评与附件、多轮面试复盘、原始录音上传与 HTTP `206` Range 拖拽播放、分段为真源的逐字稿编辑。
- **备考资料、全局面试题库与完整 MCP 生态**：
  - 支持岗位级、公司级、通用级备考资料，内置浮动目录沉浸阅读器与修订历史留痕。
  - 全局面试题库支持折叠答案刷题模式、掌握度追踪，以及基于 PostgreSQL 16 `UNIQUE NULLS NOT DISTINCT` 的跨公司出现溯源防重统计。
  - 统一 Tool Registry 提供 30 个业务工具、本地白名单 `ingest_local_file` 以及按需 PDF MCP Resources（`daydock://resumes/{id}/pdf`、`daydock://snapshots/{id}/pdf`）。
- **真正的数据主权：双模式导入导出**：
  - **系统无损迁移包（`.daydock.zip`）**：单 `REPEATABLE READ` 只读事务抓取全部 19 张业务表（严格排除会话、PAT 与 OAuth 令牌），自动完成 Owner ID 跨环境重映射；支持 S3/本地 `Range` ZIP/ZIP64 预检、断点续传、显式冲突决策（绝不静默按时间覆盖）以及云端大包在 Chromium 下的 `fflate` + `showSaveFilePicker` 浏览器直拉流式写盘。
  - **人类可读个人归档（`DayDock-Archive-YYYYMMDD.zip`）**：生成结构清晰的中文目录树（含 Markdown、离线自包含 HTML 与 PDF 原件），明示明文敏感数据提醒，并提供「包含原始录音」与「包含高敏感 AI 背景笔记」两项独立勾选开关。
- **多账户就绪与无障碍标准**：
  - 全链路 `ActorContext` 租户隔离、组合外键 `(user_id, id)`、脱敏结构化审计日志与分层限流，并内置 `@axe-core/playwright` WCAG 2.2 AA 自动化无障碍检查。

---

## 快速开始（本地模式 — 无需 Docker）

### 环境要求
- Node.js `>= 22`
- `pnpm` `>= 10`

### 1. 安装并启动

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

启动后访问 `http://localhost:3000` 即可直接进入本地工作台（`AUTH_MODE=local-none` 无需登录，数据默认保存在 `DAYDOCK_DATA_DIR`）。

### 2. 接入本地 MCP（`stdio`）

在 Cursor、Claude Code、Antigravity、Windsurf 等桌面端 MCP 客户端中添加配置：

```json
{
  "mcpServers": {
    "daydock": {
      "command": "pnpm",
      "args": ["mcp:stdio"],
      "cwd": "/你的本机绝对路径/DayDock"
    }
  }
}
```

- 无论本地 Web 服务是否正在运行均可稳定使用：Web 运行时自动通过已鉴权的本机桥接路由；Web 未启动时按单次调用独占加锁执行并释放。
- 如需让本地 Agent 直接导入本机录音或 PDF 文件（`ingest_local_file`），需在 `.env.local` 中显式配置 `LOCAL_INGEST_ALLOWED_DIRS` 白名单目录（默认关闭，且在访问文件系统前硬拦截 UNC、设备路径、符号链接及敏感目录）。

---

## 云端个人部署指南（Vercel + Neon + Cloudflare R2）

1. **创建云端数据库（Neon Postgres 16+）**：
   - 创建 Neon 项目并获取池化连接串（`DATABASE_URL`）与直连串（`DATABASE_URL_UNPOOLED`）。
   - 使用直连串执行一次数据库迁移：
     ```bash
     DATABASE_URL_UNPOOLED="postgresql://..." pnpm db:migrate
     ```
2. **配置对象存储（Cloudflare R2）**：
   - 创建私有 R2 Bucket，为你的 `APP_URL` 配置 CORS（允许 `GET`、`PUT`、`HEAD`，暴露 `ETag`、`Content-Range`、`Accept-Ranges`、`Content-Length`）。
   - 为字面前缀 `staging/` 与 `tmp-imports/` 分别配置 **1 天自动过期** 的生命周期规则（永久资产目录 `assets/` 不设过期）。
3. **生成管理员密码哈希与签名密钥**：
   - 运行 `pnpm auth:hash` 生成 `scrypt` 格式的 `ADMIN_PASSWORD_HASH`。
   - 生成至少 32 字节的随机十六进制字符串作为 `AUTH_SECRET`。
4. **部署到 Vercel**：
   - 推荐采用「公开源码仓 + 私有部署镜像仓」双远端模式，仅将私有镜像仓连接到 Vercel 自动部署，避免任何个人部署信息进入公开仓库。
   - 在 Vercel 环境变量中配置 `RUNTIME_MODE=cloud`、`AUTH_MODE=single-admin`、`DB_DRIVER=postgres`、`STORAGE_DRIVER=r2`、`APP_URL=https://你的域名` 及 Neon / R2 / 管理员相关配置。
   - 部署完成后，可在 `/settings?tab=mcp` 创建静态 PAT 接入桌面端 Agent，或在支持 OAuth 2.1 的网页端连接器（如 Gemini Web）中直接填写 `https://你的域名/api/mcp` 完成自动发现与授权。

---

## 数据迁移与个人备份

在工作台「设置 → 迁移与导出中心」（`/settings?tab=export`）中清晰区分两种导出定位：

| 对比项 | 系统无损迁移包（`.daydock.zip`） | 人类可读个人归档（`DayDock-Archive-YYYYMMDD.zip`） |
| :--- | :--- | :--- |
| **核心用途** | 本地开源模式 ↔ 云端个人模式完整无损迁入/迁出 | 脱离软件直接阅读、打印与长期离线留存 |
| **是否可导回系统** | 是（支持跨账户 Owner ID 重映射、冲突逐项决策与断点重试） | 否 |
| **包含内容** | 全部 19 张业务表 + 校验通过的二进制媒体（严禁包含会话/PAT/OAuth 凭据） | 中文目录树（Markdown、离线自包含 HTML、PDF 原件、可选原始录音与敏感笔记） |

---

## 开发与验收命令

```bash
pnpm dev              # 启动 Next.js 16 本地开发服务
pnpm build            # 生产构建
pnpm start            # 启动生产服务
pnpm typecheck        # TypeScript 严格检查（tsc --noEmit）
pnpm lint             # ESLint 检查
pnpm test             # Vitest 全量集成测试套件（Phase 0–4，共 79 项）
pnpm test:e2e         # Playwright E2E 与 WCAG 2.2 AA 无障碍门禁
pnpm verify:bridge    # 本地 PGlite 跨进程锁与 stdio MCP 并发桥接验证
pnpm db:generate      # 生成 Drizzle SQL 迁移到 drizzle/
pnpm db:migrate       # 执行数据库迁移（PGlite 或云端 Postgres）
pnpm auth:hash        # 生成管理员 scrypt 密码哈希
pnpm mcp:stdio        # 运行本地 stdio MCP 服务
```

---

## 延伸文档

- [跨版本无损迁移契约（`.daydock.zip`）](docs/portability-contract.md)
- [系统架构、数据模型与安全设计参考](docs/architecture.md)
- [ADR 0001：MCP 协议、运行时打包与双数据库策略](docs/adr/0001-mcp-and-runtime.md)
- [工程规范与 Agent 协作指南](AGENTS.md)
