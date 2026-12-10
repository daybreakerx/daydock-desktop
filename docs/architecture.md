# DayDock 系统架构、数据模型与安全设计参考

本文档为 DayDock 已落地实现的系统架构、数据库 Schema、安全边界与验证体系参考说明（由早期设计方案整理沉淀，与当前仓库代码保持完全同步）。

---

## 1. 总体架构：单代码库双模式

DayDock 采用**模块化单体（Ports & Adapters）**设计，全部业务逻辑（`src/modules/*`）与 Web/MCP 接口仅维护一套实现，通过配置适配器在两种运行模式间切换：

| 维度 | 本地开源模式（默认，零 Docker） | 个人云端模式 |
| :--- | :--- | :--- |
| **环境变量基线** | `RUNTIME_MODE=local`, `AUTH_MODE=local-none`, `DB_DRIVER=pglite`, `STORAGE_DRIVER=local` | `RUNTIME_MODE=cloud`, `AUTH_MODE=single-admin`, `DB_DRIVER=postgres`, `STORAGE_DRIVER=r2` |
| **数据库引擎** | 嵌入式 PGlite（PostgreSQL 16，存于 `DAYDOCK_DATA_DIR`） | Neon Postgres（运行时池化 `prepare: false`，迁移直连 `DATABASE_URL_UNPOOLED`） |
| **二进制存储** | 本地文件系统（`DAYDOCK_DATA_DIR/storage`） | Cloudflare R2（S3 兼容协议 + 精确长度签名直传 + Range 206 流式播放） |
| **身份鉴权** | 自动绑定本机唯一 Owner，免密直入 | 单管理员 `scrypt` 密码登录 + `HttpOnly / SameSite=Lax` 会话 Cookie |
| **MCP 接入方式** | 本地 `stdio`（`pnpm mcp:stdio`）+ 跨进程锁/回环桥接 + 可选白名单 `ingest_local_file` | 远程 Stateless Streamable HTTP（`/api/mcp`）+ 静态 PAT（`daydock_ak_...`）+ OAuth 2.1（`daydock_oat_...`） |

---

## 2. 数据库模型（28 张表，PostgreSQL 16 通用子集）

所有可变业务表统一包含 `id uuid PRIMARY KEY`、`user_id uuid NOT NULL`、`created_at`、`updated_at` 与整型乐观锁 `version`；所有被引用主表均建 `UNIQUE (user_id, id)`，供子表建立组合外键 `(user_id, parent_id)`。

### 2.1 身份、凭据、幂等与运维表（9 张 — 严禁进入任何导出包）

| 表名 | 用途与关键约束 |
| :--- | :--- |
| `users` | 多账户根表，部分唯一索引约束当前单 `owner`，预留 `member` 扩展 |
| `sessions` | Web 登录会话表（仅存 Token SHA-256 哈希），`ON DELETE CASCADE` |
| `mcp_tokens` | 远程 MCP 静态 Bearer PAT（`daydock_ak_...`），仅存前缀与 SHA-256 哈希 |
| `oauth_clients` | OAuth 2.1 客户端注册表（支持 RFC 7591 DCR 与后台固定注册） |
| `oauth_authorization_codes` | 60 秒一次性 PKCE `S256` 授权码表 |
| `oauth_tokens` | OAuth 2.1 Access/Refresh Token 表，支持轮换与 `family_id` 重放全族吊销 |
| `mcp_idempotency_keys` | MCP 写工具幂等键与请求指纹表（`UNIQUE (user_id, tool_name, idempotency_key)`） |
| `audit_logs` | 结构化脱敏安全审计日志（记录登录、改密、快照变更、导入导出、软归档） |
| `import_sessions` | `.daydock.zip` 断点预检、单资产转存与原子提交状态机表 |

### 2.2 核心业务表（19 张 — 纳入 `.daydock.zip` 全量无损迁移）

按外键父→子依赖顺序排列：

| 序号 | 表名 | 关键职责与数据库约束 |
| :---: | :--- | :--- |
| 1 | `file_assets` | 统一文件资产状态机（`pending \| ready \| rejected`），顶层前缀区分 `assets/`、`staging/`、`tmp-imports/` |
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

### 3.1 多账户边界说明
- **当前隔离防线**：全量 Service 强制 `ctx.userId` 过滤 + 数据库主表 `UNIQUE (user_id, id)` 与子表组合外键 + 存储 Key 租户前缀（`assets/users/<userId>/...`）+ 导入时全局主键跨租户碰撞检测（`409 CROSS_TENANT_ID_CONFLICT`）+ 跨租户 IDOR 负面测试全覆盖。
- **未来开放公开多账户注册前门禁**：组合外键不能替代漏写 `WHERE user_id = ...` 的读取防线；未来正式开放多账户注册前，须启用 **PostgreSQL Row Level Security（RLS）** 并单独规划数据库迁移角色与后台清理任务权限。

### 3.2 零脚本简历渲染与文件验真
- 禁止上传自定义 Python/JS 转换脚本；可选 Scoped CSS 经 `css-tree` 白名单属性与函数校验重序列化，拦截反斜杠转义、`--*` 自定义属性、`url()`、`@import`、`@font-face` 与兄弟选择器逃逸。
- 离线 HTML 与打印/快照路由强制收紧 `Content-Security-Policy`（`default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none';`）。
- 禁止上传与导入 `image/svg+xml`、`text/html`、JS 文件；所有上传转正与 `.daydock.zip` 导入资产统一执行 MIME 白名单与 `file-type` 魔数验真。

### 3.3 MCP、OAuth 2.1 与间接提示注入防护
- Remote `/api/mcp` 拒收 Web Session Cookie，仅认静态 PAT 或 OAuth 2.1 Bearer Token；服务端对 30 个工具与 2 个按需 PDF Resources 统一执行 Scope 校验（只读令牌严禁执行任何写入、归档或签名操作）。
- 外部来源内容（JD、沟通记录、PDF 提取文本、逐字稿、备考资料与题库）在 MCP 响应中附带不可信外部内容提示；敏感 AI 背景笔记默认不对 Agent 可见；Agent 仅允许软归档（`archive_record`），严禁硬删除、读取凭据或导出全站快照。
- 登录、改密、导入与导出路由均接入基于可信代理头与有界内存桶的限流（单管理员登录另设全局防爆破上限），并记录脱敏后的 `audit_logs`。

### 3.4 双模式导入导出安全与一致性
- **系统无损迁移（`.daydock.zip`）**：
  - 导出在单个 `REPEATABLE READ READ ONLY` 事务抓取元数据，二进制文件顺序流式写入（`STORE`），云端大包自动引导 Chromium 通过 `fflate` + `showSaveFilePicker` 边拉边写盘（含错误 `abort` 与写入回压），非 Chromium 提供优雅降级。
  - 导入先传 `tmp-imports/users/<uid>/<importId>.daydock.zip`，经 `storage.getRange` 解析 ZIP/ZIP64 Central Directory（限制条目数、压缩体积、解压体积、压缩比、LFH 越界、Zip Slip、Windows 保留名、CRC-32 与流式解压上限），通过数据库原子 CAS 锁杜绝并发双提交，导入时自动重洗 `scopedCss` 并重新渲染安全 `htmlSnapshot`。
- **人类可读归档（`DayDock-Archive-YYYYMMDD.zip`）**：
  - 目录与文件名经 `sanitizeExportSegment` 统一净化（过滤非法字符、Windows 保留词干与尾部点/空格）。
  - 明示未加密明文风险；默认排除原始录音二进制与高敏感/未对 Agent 公开的 AI 背景笔记，支持用户按需显式勾选。

---

## 4. 全站路由与验收体系

### 核心页面路由
- 认证与授权（仅云端）：`/login`、`/oauth/authorize`
- 工作台主导航：`/dashboard`、`/applications`、`/applications/[id]`、`/applications/[id]/interviews/[roundId]`、`/companies`、`/companies/[id]`、`/resumes`、`/resumes/[id]`、`/profile`、`/prep`、`/prep/[id]`、`/questions`、`/recordings`、`/settings`（`mcp` / `export` / `security` 三标签页）

### 自动化验证矩阵
- **Vitest 集成测试**（`pnpm test`，覆盖 `tests/phase0.test.ts` 至 `tests/phase4.test.ts` 共 79 项）：数据库约束与双驱动迁移、PGlite 锁恢复、OAuth 2.1 & Remote MCP、录音 Range 播放、简历安全解析与 CSS/PDF 沙箱、不可变快照、备考与题库、本地白名单 `ingest_local_file`、19 表无损跨 Owner 迁移与故障注入断点续传、ZIP64/Zip Bomb 防护、人类可读归档隐私过滤、审计脱敏与跨租户 IDOR。
- **Playwright E2E 与 WCAG 2.2 AA 无障碍门禁**（`pnpm test:e2e`，`tests/e2e/smoke-a11y.spec.ts`）：在真实生产构建服务上遍历全站核心路由与 `/settings` 三标签页，校验零运行时报错、实时导出下载、审计落库及 `@axe-core/playwright` 0 严重/阻塞级 WCAG 2.2 AA 违规。
- **本地跨进程桥接实证**（`pnpm verify:bridge`）：端到端实测独立 `stdio` MCP → 启动 `next start` → 并发双 `stdio` MCP 桥接调用。
