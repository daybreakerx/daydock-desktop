# AGENTS.md — DayDock 桌面版工程规范与 Agent 协作指南

本仓库托管 **DayDock 开源本地桌面版（`daydock-desktop`）**：一个开源、数据资产自主、MCP 优先（MCP-first）的个人面试归档与备考工作台。所有人类贡献者与 AI Agent 在修改代码、文档或测试时，都必须严格遵守以下规范。

---

## 1. 开源与隐私红线（零容忍）

1. **公开仓库清洁红线**：严禁将真实个人信息、真实域名、账号 ID、数据库连接串、API Key、令牌或本机私有文件路径提交到任何受 Git 跟踪的文件中。
2. **私有运维资料隔离**：个人备份、密钥与本机专属记录必须放在 `.local/`（已加入 `.gitignore`）或仓库外目录 / 环境变量中。
3. **双层隐私防线（零反泄密）**：
   - 公开仓内置 `.githooks/pre-commit`（扫描暂存区）与 `.githooks/pre-push`（扫描待推送全量提交、提交说明与作者邮箱），统一调用 `scripts/privacy-guard.mjs`，并同步在 CI 中运行 `pnpm privacy:check`。
   - **严禁把个人真实敏感词、私有域名或具体本机路径写进 `scripts/privacy-guard.mjs` 或 `.gitignore`**：公开脚本只保留通用结构规则；个人敏感词表统一放在仓库外 `~/.config/daydock/privacy-denylist.json`（或通过 `DAYDOCK_PRIVACY_RULES` 环境变量 / `.local/privacy-denylist.json` 注入）；本机临时忽略路径写入 `.git/info/exclude` 而非公开 `.gitignore`。
4. **仅使用合成测试数据**：所有测试夹具、种子数据与示例必须使用合成占位符（如 `Acme Corp`、`owner@example.com`、`https://example.test` 等）。
5. **桌面产物不入库**：`dist-electron/`、`release/` 与 `.next/` 是构建产物，严禁手工编辑或提交。

---

## 2. 产品定位与技术架构

DayDock 是**纯本地、单用户、零 Docker** 的桌面应用。默认数据边界是本机：

- **Electron 桌面壳**：单实例锁、主窗口、系统托盘、白名单 IPC、安全导航守卫，以及本地 Next.js 子进程的生命周期管理。
- **Next.js 16 standalone**：App Router + React 19 + TypeScript + Tailwind CSS v4，由 Electron 在 `127.0.0.1` 随机空闲端口上托管。
- **PGlite（嵌入式 PostgreSQL 16）**：数据保存在 `DAYDOCK_DATA_DIR/pglite`，通过 `drizzle-orm/pglite/migrator` 执行 `drizzle/` 中的迁移。
- **Local FS**：简历 PDF、录音与附件保存在 `DAYDOCK_DATA_DIR/storage`，不依赖对象存储服务。
- **本地 `stdio` MCP**：`@modelcontextprotocol/sdk` 提供本地 AI 客户端集成。Web 运行时持有 PGlite 所有权锁并发布本机回环桥接；Web 未启动时 MCP 以单次独占锁直接访问数据库。
- **electron-builder**：将 Electron 入口、图标与 `.next/standalone` 组装为 Windows / macOS / Linux 桌面产物。

```text
electron/
├── main.ts                  # 主进程：单实例、窗口、托盘、IPC、服务托管与优雅停机
├── preload.ts               # 最小 contextBridge 接口
├── standalone-entry.cjs     # standalone 子进程的 IPC → SIGTERM 停机包装器
└── assets/                  # icon.svg / icon.png / icon.ico
scripts/
├── build-electron.mjs       # esbuild、standalone 资源与运行时包组装
├── dev-electron.mjs         # next dev + Electron 本地联调
├── electron-after-pack.cjs  # afterPack 实体化复制 standalone（零 symlink/Junction）
├── generate-icons.mjs       # 零重依赖 512×512 PNG / 多尺寸 ICO 生成
├── install-git-hooks.mjs    # 启用仓库 .githooks/ 隐私防线（pnpm install 自动执行）
├── mcp-stdio.ts             # 源码态 stdio MCP 入口
├── migrate.ts               # 迁移 CLI
├── privacy-guard.mjs        # 零依赖通用密钥与隐私扫描器（支持外部私有规则文件）
└── verify-runtime-bridge.ts # PGlite 锁与桥接验证
.githooks/
├── pre-commit               # 提交前扫描 staged 改动与禁止入库路径
├── pre-push                 # 推送前扫描整段待推送提交、文件路径与提交元数据
└── post-commit              # 提交后把本地 .git 快照为 docs/git-snapshots/*.zip（永不阻断提交）
.github/workflows/
├── ci.yml                   # main/PR 代码质量门禁（纯文档改动跳过重构建，不打 Release）
├── privacy-guard.yml        # main/PR 全量零依赖隐私与密钥门禁（含纯文档改动）
└── release.yml              # v*.*.* tag / 手动触发三平台构建与 Draft Release
src/
├── config/                  # 环境变量校验与本地数据目录解析
├── db/                      # Drizzle schema、PGlite 客户端、跨进程锁与桥接
├── lib/                     # errors、crypto、logger、HTTP/文件名净化等基础能力
├── modules/                 # 领域服务与仓储；所有方法强制接收 ActorContext
│   ├── audit/       # 结构化脱敏操作审计日志写入与游标分页查询（audit_logs）
│   ├── auth/        # 本地单 Owner 初始化与 ActorContext 解析
│   ├── profile/     # 个人基础资料（全字段可选）+ AI 专属私密背景笔记
│   ├── storage/     # Local FS 适配器、staging → promote 与魔数校验
│   ├── mcp/                 # 工具注册表、stdio server、桥接与本地白名单导入
│   ├── resumes/             # Markdown 解析、CSS AST 净化、PDF 文本提取与不可变快照
│   ├── applications/        # 公司、投递、状态事件、沟通、笔试与面试轮次
│   ├── recordings/          # 本地录音、Range 播放与逐字稿
│   ├── prep/                # 备考资料、修订历史与全局题库
│   └── portability/         # .daydock.zip 迁移、导入状态机与可读归档
├── app/                     # Next.js 页面与 Route Handlers
├── components/              # 工作台 UI 与设置面板
└── types/electron.d.ts      # 渲染进程可见的桌面 bridge 类型
drizzle/                     # PostgreSQL 16 SQL 迁移
docs/                        # 架构、迁移契约与 ADR
tests/                       # Vitest 集成测试与 Playwright E2E / WCAG 2.2 AA
```

### 桌面运行链

1. Electron 主进程取得单实例锁，创建与 `src/config/data-dir.ts` 对齐的本地数据目录（或 `DAYDOCK_DATA_DIR`）并写 `desktop.log`。
2. 开发模式下只连接 `DAYDOCK_DEV_URL`；生产模式下寻找 `.next/standalone`，分配 `127.0.0.1` 空闲端口并 `fork('standalone-entry.cjs')`。
3. 子进程收到 `{ type: 'daydock:shutdown' }` 后只触发一次 `SIGTERM`，让 `src/db/client.ts` 的清理钩子完成 `closeDb()`，同时以 7000ms 兜底退出（若未注册 SIGTERM 监听器则立即退出）；主进程最多等待 8000ms，随后终止子进程并放行退出。
4. 主窗口启用 `contextIsolation` / `sandbox`，禁用 `nodeIntegration`；`preload.ts` 只暴露 `getRuntimeInfo()` 与 `openDataDir()`。
5. 打包版设置页直接展示内置 `mcp-stdio.cjs` 的绝对命令，不要求用户安装 pnpm；开发版展示 `pnpm mcp:stdio`。

---

## 3. 硬性工程不变量

### 3.1 数据库、迁移与本地租户边界

- **PostgreSQL 16 通用子集**：PGlite 运行 PG 16。严禁使用 PG 17/18 独占语法；主键 UUID 一律在应用层通过 `crypto.randomUUID()` 生成。
- **单一迁移真源**：始终使用 `pnpm db:generate` 生成 SQL 到 `drizzle/`。PGlite 与迁移 CLI 执行同一份迁移；严禁手写绕过 Drizzle 的 schema 迁移。
- **强制 `ActorContext` 隔离**：所有领域服务方法必须接收 `ctx: ActorContext`（`{ userId, role, authType, scopes }`），查询与变更必须按 `eq(table.userId, ctx.userId)` 过滤。主表具备 `UNIQUE (user_id, id)`，子表通过组合外键 `(user_id, parent_id)` 防止跨租户关联注入。
- **整型乐观锁**：可变业务表统一使用单调递增整型 `version`（`DEFAULT 1`），禁止用时间戳相等做并发控制。
- **动态读取数据库的路由**必须声明 `export const dynamic = 'force-dynamic'`，本地数据库不得在模块顶层初始化。

### 3.2 PGlite 单所有权与桌面生命周期

- **禁止顶层实例化**：PGlite 必须惰性挂载在 `globalThis.__daydockDbPromise` 上；`next.config.ts` 必须保留 `serverExternalPackages: ['@electric-sql/pglite', 'archiver', 'unpdf', 'css-tree']`。
- **跨进程锁与桥接**：本地 Web 持有 `DAYDOCK_DATA_DIR/.pglite.owner.lock`（原子锁目录 + 心跳）并发布 `.runtime-bridge.json`。本地 stdio MCP 优先经 `127.0.0.1` + `X-Bridge-Secret` + 严格 `Host` 校验转发；Web 未启动时以单次独占锁执行并释放。
- **数据目录必须同源**：Electron 主进程、Next standalone 子进程与 MCP 配置必须使用同一个 `DAYDOCK_DATA_DIR`。禁止在任一侧回退到不同默认目录，导致 UI、数据库与 MCP 指向不同位置。
- **停机握手不可绕过**：删除或绕过 `standalone-entry.cjs` 会导致 PGlite 文件锁与桥接文件残留。不得仅用 `child.kill()` 替代优雅停机；必须保留 7000ms 子进程兜底与 8000ms 主进程超时（覆盖首次冷建表落盘耗时）。包装器必须在加载 `server.js` 前设置 `NEXT_MANUAL_SIG_HANDLE=1`，由 DayDock 的 SIGTERM 钩子负责完成 `closeDb()` 后再退出，避免 Next.js 的默认 143 退出抢先释放进程。
- **构建资产完整性**：standalone 产物必须包含 `server.js`、`standalone-entry.cjs`、`mcp-stdio.cjs`、`drizzle/`、PGlite 的 `pglite.wasm` / `pglite.data`，以及 `archiver`、`unpdf`、`css-tree` 等运行时包。`desktop:prepare` 失败时不得继续打包。

### 3.3 本地存储与文件安全

- 本地资产根目录固定为 `DAYDOCK_DATA_DIR/storage`；所有对象 Key / 文件名必须由服务端净化并限制在该目录内，严禁接受渲染进程或 MCP 传入的任意绝对路径。
- 上传采用暂存 → 校验 → 原子转正流程；必须同时校验字节数上限、MIME 白名单、文件头魔数与禁止类型（SVG/HTML/可执行脚本）。
- 删除、替换、导入必须防路径穿越、Windows 保留名与符号链接逃逸；临时文件与失败任务应可清理。
- 音频回放支持 HTTP Range，但路径解析仍需经过所有权与本地存储适配器，不得直接透传磁盘路径。
- 本地 MCP `ingest_local_file` 默认关闭，只有显式配置 `LOCAL_INGEST_ALLOWED_DIRS` 才可用；在调用 `fs.*` 前通过字符串规则拦截 Windows UNC（`\\`、`//`）、设备路径（`\\?\`、`\\.\`）、ADS（`:`）、保留设备名与 `DAYDOCK_DATA_DIR` 内部目录，随后经 `realpath`、`O_RDONLY | O_NOFOLLOW` 与魔数校验防止 TOCTOU。

### 3.4 简历沙箱、MCP 与迁移安全

- **简历零脚本执行**：严禁上传或执行用户自定义 JS/Python 简历脚本。可选 Scoped CSS 必须经 `css-tree` 严格白名单 AST 校验并重序列化，强制 `.resume-page` 作用域，严禁 `url()`、`image-set()`、`@import`、`@font-face`、反斜杠转义、自定义属性与兄弟组合器逃逸。
- **不可变快照与 PDF 产物分离**：`resume_snapshots` 写入后不可原地修改内容，人工纠错必须追加新行（`supersedes_snapshot_id`、`correction_reason`）。PDF 产物存放在 `resume_snapshot_artifacts`，并显式标识 `artifact_origin`（`actual_submitted_pdf` | `master_uploaded_pdf` | `derived_render_pdf`）。
- **本地 MCP 边界**：仅提供 `stdio` 传输，不暴露公网 MCP HTTP 端点。工具使用顶层扁平 `z.strictObject`，声明全部 4 项标准 MCP 注解（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint: false`），服务端统一校验 Scope，并返回紧凑 JSON。
- **本地回环桥接**：桥接请求必须校验 `X-Bridge-Secret`、严格 `Host` 与存活 PID/实例 ID；禁止把桥接密钥写入日志或返回给浏览器页面。
- **无损迁移（`.daydock.zip`）**：严格排除身份、凭据、会话、审计与导入运维表，完整覆盖 19 张业务表。导入必须预检 ZIP/ZIP64 Central Directory，限制条目数、压缩体积、解压体积、压缩比、Zip Slip、Windows 保留名与 CRC-32；合并模式严禁静默按时间覆盖，清空覆盖模式必须二次确认。导入时重洗 `scopedCss` 并重新渲染安全 `htmlSnapshot`。
- **人类可读归档**（`DayDock-Archive-YYYYMMDD.zip`）默认排除原始录音与高敏感、未向 Agent 公开的 AI 背景笔记，并强制提示明文安全风险。

### 3.5 Electron 桌面壳与打包安全

- **单实例**：启动必须调用 `app.requestSingleInstanceLock()`；失去锁时立即退出。`second-instance` 必须恢复并聚焦主窗口。
- **窗口安全基线**：`BrowserWindow` 必须保持 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，仅加载本机 `baseUrl`；禁止关闭 `webSecurity` 或启用 `allowRunningInsecureContent`。
- **导航守卫**：`setWindowOpenHandler` 只允许同源 URL 打开受同等 `webPreferences` 保护的新窗口；非同源 `http(s)` 只能交给 `shell.openExternal`；`will-navigate` 必须阻止跨源导航。
- **IPC 白名单**：仅允许 `daydock:get-runtime-info` 与 `daydock:open-data-dir`。`openDataDir` 不接受任何渲染进程路径参数；新增 IPC 必须评估暴露面并同步 preload 与类型声明。
- **服务托管**：开发模式必须等待 `DAYDOCK_DEV_URL/api/health`；生产模式必须使用随机回环端口、健康轮询（150ms、最长 30s）与子进程提前退出 fail-fast。禁止把本地服务绑定到 `0.0.0.0`。
- **日志**：主进程写 `DAYDOCK_DATA_DIR/desktop.log`，记录启动模式、监听地址、子进程退出码、stdout/stderr 与错误；日志写入失败不得阻塞启动。
- **构建配置**：`electron-builder.yml` 必须配置 `afterPack: scripts/electron-after-pack.cjs`，由其在打包后将 `.next/standalone` 实体化复制到 `resources/standalone`，并硬性校验运行时资产完整且零符号链接/Junction；禁止改回 `extraResources`（electron-builder 的 `createFilter` 会过滤根级 `node_modules`）。Windows 保留 `signAndEditExecutable: false`，避免无签名工具链环境下本地打包失败。不得把 `release/`、`dist-electron/` 纳入版本控制。
- **冒烟测试钩子**：保留 `DAYDOCK_SMOKE_EXIT_AFTER_LOAD=1` 行为——主窗口加载完成 800ms 后输出 `[DayDock][Smoke] READY <baseUrl>` 并触发完整优雅停机。

### 3.6 UI 风格、文案与无障碍

- 视觉风格：**现代化、高级、易用**——克制的中性明暗双色板、单一低饱和强调色、细腻 1px 边框层级、中英混排清晰且数字等宽对齐。
- 深色模式下，A4 简历纸张预览画布必须锁定纯白背景（`#ffffff`）。
- 普通浏览器模式必须保持无水合不匹配、可独立使用；任何 Electron 专属能力都只能在 `useEffect` 中探测 `window.daydockDesktop`，不得改变服务端首屏输出。
- 面向用户的中英文 UI 文案由主模型定稿；子代理必须原样写入，不得自行改写。所有交互需通过 WCAG 2.2 AA 无障碍门禁。

---

## 4. 常用开发与验收命令

```bash
pnpm install          # 安装依赖（含 Electron 二进制）
pnpm dev              # 启动 Next.js 16 本地 Web 开发服务
pnpm desktop:dev      # Next dev + Electron 桌面联调
pnpm build            # Next.js standalone 生产构建
pnpm desktop:prepare  # 构建并组装 Electron / standalone / MCP 资产
pnpm desktop:start    # 生产模式启动桌面应用
pnpm desktop:pack     # 生成未压缩桌面目录到 release/
pnpm desktop:dist     # 生成平台安装包
pnpm desktop:icons    # 重新生成 PNG / ICO 图标
pnpm typecheck        # TypeScript 严格类型检查（electron/**/*.ts 已纳入）
pnpm lint             # ESLint 检查
pnpm privacy:check    # 全量扫描受 Git 跟踪文件的密钥与隐私泄露
pnpm hooks:install    # 手动启用 .githooks/（pre-commit、pre-push 与 post-commit）
pnpm test             # Vitest 集成测试
pnpm test:e2e         # Playwright E2E 与 WCAG 2.2 AA 检查
pnpm verify:bridge    # PGlite 所有权锁与 stdio MCP 并发桥接验证
pnpm db:generate      # 生成 Drizzle PostgreSQL 16 SQL 迁移
pnpm db:migrate       # 执行本地数据库迁移
pnpm mcp:stdio        # 以源码方式启动本地 stdio MCP
```

发布前至少执行：

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm desktop:prepare
pnpm desktop:pack
```

并人工确认设置页 MCP 配置、系统托盘菜单、退出后 `.pglite.owner.lock` 与 `.runtime-bridge.json` 已释放。

---

## 5. 文档与双仓库协同同步规范

- [跨版本无损迁移契约](docs/portability-contract.md)：`.daydock.zip` 的字段、排除表与双仓同步边界，修改表结构或迁移行为前必读。
- [系统架构与安全设计](docs/architecture.md)：桌面版领域模型、安全边界与验证矩阵。
- [ADR 0001](docs/adr/0001-mcp-and-runtime.md)：MCP 协议、桌面打包与 PGlite 运行时决策记录。

### 与独立闭源云端仓的协同边界
- **对等并列关系**：本仓（开源桌面版）与独立私有云端仓为完全平等、独立演进的双产品仓，无主从或先后之分；公共求职领域功能可在任意一仓开发，并按需双向同步。
- **可双向同步且须保持契约一致的内容**：
  - `docs/portability-contract.md`（双方保持完全一致）
  - `src/db/schema.ts` 中的 19 张核心业务表定义（保持 PG 16 通用子集；**严禁直接拷贝对方的 `drizzle/` 迁移历史**，同步表定义后须在本仓独立运行 `pnpm db:generate`）
  - 公共业务模块（`profile`、`resumes`、`applications`、`recordings`、`prep`、`portability`、`audit`、`storage/{keys,assets}.ts`、`mcp/{registry,idempotency}.ts`）、`src/lib/*` 及通用工作台页面/组件；含环境差异的共享文件（如 `mcp/resources.ts`、`api/assets/[id]/stream`）同步核心逻辑时保留桌面端本地适配
- **严禁跨仓同步的内容**：
  - 严禁把云端私有配置、认证（Better Auth / single-admin）、R2/Neon 驱动、OAuth 2.1、Remote HTTP MCP、计费配额、RLS 或生产域名引入本公开仓；
  - 本仓桌面独有文件（`electron/`、`electron-builder.yml`、`.githooks/{pre-commit,pre-push}`、`.gitattributes`、`scripts/{build-electron,dev-electron,electron-after-pack,generate-icons,install-git-hooks,mcp-stdio,privacy-guard,verify-runtime-bridge}.*`、`tests/privacy-guard.test.ts`、`src/db/{client,pglite-lock}.ts`、`src/config/data-dir.ts`、`src/modules/auth/`、`src/modules/storage/local.ts`、`src/modules/mcp/local-ingest.ts`、`src/app/api/internal/mcp-bridge/`、`src/app/api/assets/local-upload/`、`src/types/electron.d.ts`、`.github/workflows/{ci,privacy-guard,release}.yml`、`README.md`、`AGENTS.md`、`docs/architecture.md`、`docs/adr/`）不向云端仓搬运。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
