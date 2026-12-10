# DayDock 桌面版系统架构、数据模型与安全设计参考

本文档为 **DayDock 开源本地桌面版（`daydock-desktop`）** 已落地实现的系统架构、数据库 Schema、安全边界与验证体系参考说明（与当前仓库代码保持同步）。

---

## 1. 总体架构：纯本地桌面模块化单体

DayDock 桌面版采用**模块化单体（Ports & Adapters）+ Electron 壳**架构，零 Docker、零云端依赖，全部业务逻辑与存储运行在用户本机：

| 维度 | 实现方案 |
| :--- | :--- |
| **桌面壳与打包** | Electron（单实例锁、主窗口、系统托盘、白名单 IPC、安全导航守卫）+ `electron-builder` + `afterPack` 实体化打包（零 symlink / Junction） |
| **Web 运行时** | Next.js 16（App Router + `output: 'standalone'`）+ React 19 + TypeScript + Tailwind CSS v4，由 Electron 通过 `ELECTRON_RUN_AS_NODE=1` 托管在 `127.0.0.1` 随机空闲端口 |
| **数据库引擎** | 嵌入式 PGlite（PostgreSQL 16，存于 `DAYDOCK_DATA_DIR/pglite`），通过 Drizzle ORM 执行 `drizzle/` 迁移 |
| **二进制存储** | 本地文件系统（`DAYDOCK_DATA_DIR/storage`），HMAC 签名暂存上传 + 魔数验真转正 + HTTP `206` Range 流式播放 |
| **身份模型** | 单机自动绑定唯一本地 Owner（`AUTH_MODE=local-none`），无需登录；仍全链路保留 `ActorContext` 与 `user_id` 隔离设计，确保与 `.daydock.zip` 跨账户迁移完全兼容 |
| **MCP 接入** | 本地 `stdio` MCP（打包版内置 `resources/standalone/mcp-stdio.cjs`，源码态 `pnpm mcp:stdio`）+ PGlite 跨进程锁/回环桥接 + 默认关闭的白名单 `ingest_local_file` |

---

## 2. 数据库模型（28 张表，PostgreSQL 16 通用子集）

所有可变业务表统一包含 `id uuid PRIMARY KEY`、`user_id uuid NOT NULL`、`created_at`、`updated_at` 与整型乐观锁 `version`；所有被引用主表均建 `UNIQUE (user_id, id)`，供子表建立组合外键 `(user_id, parent_id)`。

> 注：为保持 `drizzle/` 初始迁移真源与跨版本 `.daydock.zip` 契约完全稳定，`src/db/schema.ts` 保留全部 28 张表定义；其中云端身份/凭据表在桌面版不会被写入，且在导出 `.daydock.zip` 时会被严格排除。

### 2.1 身份、凭据、幂等与运维表（9 张 — 严禁进入任何导出包）

| 表名 | 用途说明 |
| :--- | :--- |
| `users` | 账户根表（桌面版自动幂等绑定唯一本地 Owner） |
| `sessions` / `mcp_tokens` / `oauth_*`（5 张） | 历史兼容保留的认证凭据表，桌面版不使用，导出严格排除 |
| `mcp_idempotency_keys` | MCP 写工具幂等键与请求指纹表（`UNIQUE (user_id, tool_name, idempotency_key)`） |
| `audit_logs` | 结构化脱敏操作审计日志（记录快照变更、导入导出、软归档等） |
| `import_sessions` | `.daydock.zip` 断点预检、单资产转存与原子提交状态机表 |

### 2.2 核心业务表（19 张 — 纳入 `.daydock.zip` 全量无损迁移）

按外键父 → 子依赖顺序排列：

| 序号 | 表名 | 关键职责与数据库约束 |
| :---: | :--- | :--- |
| 1 | `file_assets` | 统一文件资产状态机（`pending \| ready \| rejected`），目录前缀区分 `assets/`、`staging/`、`tmp-imports/` |
| 2 | `user_profiles` | 个人基础资料（全字段可选），可选关联头像 `photo_asset_id` |
| 3 | `ai_context_notes` | AI 专属私密背景笔记（`confidentiality` 等敏感类默认 `visible_to_agent = false`） |
| 4 | `resume_themes` | 简历声明式主题（3 套内置 + 自定义），`scoped_css` 经 `css-tree` AST 白名单净化 |
| 5 | `resumes` | 简历母版（`markdown \| uploaded_pdf`），`CHECK` 约束载荷完整性，PDF 含提取质量分级与人工文本覆盖 |
| 6 | `companies` | 目标公司档案与标签 |
| 7 | `applications` | 岗位投递记录、状态枚举、JD 原文与结构化信息（无循环外键） |
| 8 | `application_status_events` | 追加式状态流转时间线，支撑仪表盘漏斗统计 |
| 9 | `resume_snapshots` | 不可变投递简历快照；部分唯一索引约束每投递仅一条生效；列级 `ON DELETE SET NULL (source_resume_id)` 保障删改母版零影响；自引用 `supersedes_snapshot_id` 承载纠错链 |
| 10 | `resume_snapshot_artifacts` | 投递快照 PDF 产物表；显式标识 `actual_submitted_pdf \| master_uploaded_pdf \| derived_render_pdf` |
| 11 | `communications` | 沟通记录（邮件、微信、电话、猎头等） |
| 12 | `communication_assets` | 沟通记录与附件的多对多组合外键关联表 |
| 13 | `assessments` | 笔试、在线编程与 Take-Home 测评记录 |
| 14 | `assessment_assets` | 笔试测评与附件的多对多组合外键关联表 |
| 15 | `interviews` | 面试轮次记录、结构化 Q&A 与复盘；部分唯一索引约束未归档轮次号唯一 |
| 16 | `recordings` | 面试录音（支持先入未关联录音箱再绑定轮次）；有分段时以 `transcript_segments_json` 为真源 |
| 17 | `prep_materials` | 备考资料；`CHECK` 严格校验 `scope`（`application \| company \| general`）与外键组合 |
| 18 | `question_bank` | 全局面试题库（题目、参考回答、追问、难度与掌握度） |
| 19 | `question_occurrences` | 题目出现溯源表；`UNIQUE NULLS NOT DISTINCT` 防止跨公司/轮次/笔试重复计数 |

---

## 3. 安全设计与纵深防御

### 3.1 Electron 桌面壳隔离与数据目录一致性
- 窗口启用 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`，仅通过 `electron/preload.ts` 暴露 `getRuntimeInfo()` 与无参 `openDataDir()` 两个只读/限定 IPC。
- 拦截 `will-navigate`、`will-redirect` 与 `setWindowOpenHandler`：同源打印/快照页允许打开无 preload 的受限子窗口，非同源仅允许 `http:` / `https:` 交由系统浏览器打开；默认会话权限仅按需放行 `clipboard-sanitized-write`。
- 内嵌 Next.js 服务严格绑定 `127.0.0.1` 随机端口，停机时通过 `standalone-entry.cjs` 的 IPC → `SIGTERM`（含 `NEXT_MANUAL_SIG_HANDLE=1`）完成 `closeDb()`，可靠释放 `.pglite.owner.lock` 与 `.runtime-bridge.json`。

### 3.2 零脚本简历渲染与文件验真
- 禁止上传自定义 Python/JS 转换脚本；可选 Scoped CSS 经 `css-tree` 白名单属性与函数校验重序列化，拦截反斜杠转义、`--*` 自定义属性、`url()`、`@import`、`@font-face` 与兄弟选择器逃逸。
- 离线 HTML 与打印/快照路由强制收紧 `Content-Security-Policy`（`default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none';`）。
- 禁止上传与导入 `image/svg+xml`、`text/html`、JS 文件；所有上传转正与 `.daydock.zip` 导入资产统一执行 MIME 白名单与 `file-type` 魔数验真。

### 3.3 本地 MCP、跨进程桥接与间接提示注入防护
- 本地回环桥接（`/api/internal/mcp-bridge`）强制校验严格 `Host`（仅回环地址）与时间常量比对 `X-Bridge-Secret`。
- 外部来源内容（JD、沟通记录、PDF 提取文本、逐字稿、备考资料与题库）在 MCP 响应中附带不可信外部内容提示；敏感 AI 背景笔记默认不对 Agent 可见；Agent 仅允许软归档（`archive_record`），严禁硬删除或导出全站快照。
- `ingest_local_file` 默认关闭，仅在显式配置 `LOCAL_INGEST_ALLOWED_DIRS` 后开启；在调用 `fs.*` 前即拦截 Windows UNC、设备路径、ADS、保留设备名与 `DAYDOCK_DATA_DIR` 内部目录，再经 `realpath`、`O_RDONLY | O_NOFOLLOW` 与魔数验真防 TOCTOU。

### 3.4 双模式导入导出安全与一致性
- **系统无损迁移（`.daydock.zip`）**：单 `REPEATABLE READ READ ONLY` 事务抓取 19 张业务表元数据并顺序流式打包；导入经 `storage.getRange` 预检 ZIP/ZIP64 Central Directory（限制条目数、体积、压缩比、Zip Slip、Windows 保留名与 CRC-32），原子 CAS 防止并发双提交，导入时重洗 `scopedCss` 并重渲染安全 `htmlSnapshot`。详细规范见 [docs/portability-contract.md](portability-contract.md)。
- **人类可读归档（`DayDock-Archive-YYYYMMDD.zip`）**：路径段统一经 `sanitizeExportSegment` 净化；明示明文风险，默认排除原始录音与高敏感/未对 Agent 公开的 AI 背景笔记。

---

## 4. 全站路由与验收体系

### 核心页面路由
- 工作台主导航：`/dashboard`、`/applications`、`/applications/[id]`、`/applications/[id]/interviews/[roundId]`、`/companies`、`/companies/[id]`、`/resumes`、`/resumes/[id]`、`/profile`、`/prep`、`/prep/[id]`、`/questions`、`/recordings`、`/settings`（`mcp` / `export` / `security` 三标签页）

### 自动化验证矩阵
- **Vitest 集成测试**（`pnpm test`，覆盖 `tests/phase0.test.ts` 至 `tests/phase4.test.ts` 共 76 项）：PG 16 约束与迁移、PGlite 锁与桥接恢复、录音 Range 播放、简历安全解析与 CSS/PDF 沙箱、不可变快照、备考与题库、本地白名单 `ingest_local_file`、19 表无损跨 Owner 迁移与断点续传、ZIP64/Zip Bomb 防护、人类可读归档隐私过滤、审计脱敏与跨租户 IDOR。
- **Playwright E2E 与 WCAG 2.2 AA 无障碍门禁**（`pnpm test:e2e`，`tests/e2e/smoke-a11y.spec.ts`）：在真实生产构建服务上遍历核心路由与设置页三标签，校验零运行时错误、导出下载及 0 严重/阻塞级 WCAG 2.2 AA 违规。
- **本地跨进程桥接实证**（`pnpm verify:bridge`）与 **Electron 打包真机冒烟**（`DAYDOCK_SMOKE_EXIT_AFTER_LOAD=1` 验证打包态 `DayDock.exe` 启动、PGlite 落盘释放锁及外部目录运行内嵌 `mcp-stdio.cjs`）。
