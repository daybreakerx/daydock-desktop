# InterviewHub 正式产品与技术方案（v2.0 Baseline）

> **文档状态**：v2.1 正式设计基线（已确认 V1 含 OAuth 2.1 远程授权与 UI 设计方向，可直接进入 Phase 0 最小架构实证与施工）  
> **文档性质**：开发前产品与技术设计规范，标注为「Phase 0 实证项」的内容须以可运行验证结果为准，不把纸面设计等同于已通过运行验证。  
> **安全与开源声明**：本文档面向公开开源仓库编写，**不包含**任何真实个人隐私数据、线上真实域名、云平台账号 ID、数据库连接串或密钥。

---

## 1. 背景、定位与 V1 范围边界

### 1.1 项目背景与痛点

求职与面试周期中的个人资产往往分散在本地简历文件夹、云盘录音、聊天记录、在线笔试平台与零散复盘笔记中，带来四个典型痛点：

1. **简历版本漂移**：母版简历反复迭代后，无法追溯发给某公司面试官的究竟是哪一版 PDF/MD 简历。
2. **上下文割裂，AI 难以高效协作**：每次让 AI 准备面试，都要重新投喂 JD、简历、公司背景以及「不写进简历、但面试需要展开的个人项目深层资料」。
3. **大体积原始录音难统一归档**：单场 1 小时面试录音常达 30–100 MB，无法走普通 Serverless API 读写，也不易与逐字稿、复盘笔记联动。
4. **隐私与开源的矛盾**：个人自用希望云端托管（随时访问 + 远程 MCP）且不暴露真实部署信息；同时希望项目开源，让普通用户（尤其是 Windows 个人用户）在本地零 Docker 轻量运行并接入本地 MCP。

### 1.2 产品定位

**InterviewHub** 是一个**资产自有、平台无关、AI 原生（MCP-first）的个人面试归档与备考工作台**：

- **核心主线任务**（贯穿全部产品与 UI 设计）：
  > **新建投递并贴入 JD → 绑定实际投递简历（锁定快照）→ Agent 经 MCP 读取上下文生成针对性备考资料 → 面试后归档沟通/笔试/面经与原始录音/逐字稿 → 一键沉淀高频题到全局题库 → 下次投递自动复用公司历史。**
- **单人可维护的模块化单体**：一套代码通过环境变量无缝支持「开源本地模式（PGlite + Local FS + Local `stdio` MCP）」与「个人云端模式（Vercel + Neon + Cloudflare R2 + Remote HTTP MCP）」，并在数据层、存储层与鉴权层预留多账户扩展能力。

### 1.3 V1 明确的非目标（防范围膨胀）

- 不做公开社区、公开面经广场或对外分享链接（工作台默认完全私有）。
- 不做多用户注册、计费、租户管理后台（V1 仅在底层落齐多账户扩展骨架；真正开放多账户前再启用 PostgreSQL RLS）。
- 不内置语音转文字（ASR）大模型推理管线（录音支持存储/播放及外部 Agent 或工具写入逐字稿）。
- **严禁**允许用户上传或执行自定义简历转换脚本（Python/JS），杜绝 RCE 攻击面（详见 §5.2）。
- 不做多端实时双向自动同步（跨端迁移通过显式 `.ihub.zip` 快照完成）。
- V1 Remote MCP 同时提供 **静态 Bearer PAT**（桌面/IDE/CLI Agent）与 **OAuth 2.1 + PKCE (`S256`)**（支持 Gemini Web 等仅支持 OAuth 2.1 的网页端 Agent 接入），权限边界与工具集完全对称。

### 1.4 预期数据规模基线（个人单账户 / 年）

| 指标 | 个人典型规模 | V1 设计上限 / 可配置阈值 |
| :--- | :--- | :--- |
| 投递记录数 | 30 – 200 条/年 | 单用户万级无性能退化 |
| 面试轮次与录音 | 20 – 100 场/年，单场 30–80 MB | 单录音上限 `MAX_RECORDING_BYTES`（默认 300 MB）；单 PDF 上限 30 MB；单图片上限 10 MB |
| 简历与备考资料 | 5 – 20 份简历，50 – 300 篇资料 | `data.json` 导入上限 50 MB；单篇备考资料/逐字稿建议 ≤ 500 KB |
| 导出包体量 | 仅文稿 5–30 MB；含录音 0.5–5 GB | 浏览器直拉流阈值 `EXPORT_CLIENT_STREAM_THRESHOLD_MB`（默认 200 MB，可配置） |

---

## 2. 运行模式、双仓隐私部署与兼容矩阵

### 2.1 双模式对照（一套代码，环境变量切换）

| 能力维度 | 开源本地模式（Local Mode） | 个人云端模式（Cloud Mode） |
| :--- | :--- | :--- |
| **运行形态** | 本地 Node.js (`pnpm dev` / `pnpm start`) | Vercel Serverless（Node.js 运行时） |
| **默认数据库** | **PGlite**（嵌入式 PostgreSQL 16，免 Docker，落盘至显式应用数据目录）；支持填 `DATABASE_URL` 切至本地/Docker Postgres | **Neon Postgres**（或任意 PostgreSQL 16+） |
| **对象存储** | 本地文件系统（`STORAGE_DRIVER=local`） | **Cloudflare R2**（V1 认证基线，S3 兼容；其他 S3 实现通过存储契约测试后可用） |
| **MCP 接入** | **Local MCP (`stdio`)**，支持经白名单目录可选导入本机音频/PDF | **Remote MCP (`/api/mcp`，Stateless Streamable HTTP)** + **静态 Bearer PAT / OAuth 2.1 双模式鉴权** |
| **身份鉴权** | `AUTH_MODE=local-none`（免登录，自动绑定本地 Owner） | `AUTH_MODE=single-admin`（预置 `ADMIN_PASSWORD_HASH` 环境变量初始化，禁止无鉴权 Web 注册） |
| **PDF 简历生成** | 浏览器原生打印 + 可选调用本机 Edge/Chrome 无头打印落盘 | 浏览器原生打印并回传归档（首选，复用系统 CJK 字体）+ 可选带内嵌 CJK 字体的外部无头渲染服务（需明确披露数据外发） |

### 2.2 V1 兼容与降级矩阵

| 维度 | V1 正式支持基线 | 降级与限制说明 |
| :--- | :--- | :--- |
| **操作系统（Local）** | Windows 10/11、macOS、Linux（Node.js 22/24 LTS） | Windows 下数据与运行状态目录统一由 `IHUB_DATA_DIR` 显式解析，不依赖 `cwd` 或 POSIX `chmod 0600` |
| **桌面浏览器** | Chromium 系（Chrome / Edge 最新两版）、Firefox、Safari | 云端大包流式写盘（`showSaveFilePicker`）优先用于 Chromium；Firefox/Safari 自动降级为常规 Blob 下载（小包）或「不含大录音的文稿包 + 本地 CLI 媒体同步」（超大包） |
| **移动端浏览器** | iOS Safari、Android Chrome | 定位为「查投递、看备考资料、刷题库、听录音」；不承诺移动端执行 GB 级全量导出/导入 |
| **MCP 客户端** | **Local**：支持 `stdio` 的桌面/IDE 宿主；<br>**Remote (V1)**：同时支持静态 `Authorization: Bearer` 宿主（Cursor / Claude Code / Antigravity / Windsurf / Cline 等）与 **OAuth 2.1 + PKCE 网页端宿主（如 Gemini Web）** | OAuth 2.1 完整支持 RFC 9728（Protected Resource Metadata）、RFC 8414（Authorization Server Metadata）、RFC 7591（DCR 动态注册）及后台预注册客户端，Phase 0 完成真实网页端联调验证 |

### 2.3 公开源码仓 + 私有镜像仓（部署信息零泄露）

```mermaid
flowchart LR
    Dev["本地开发工作区"] -->|"git push origin main"| PublicRepo["公开开源仓库 (Public Repo)"]
    PublicRepo -->|"受保护分支/Tag 单向同步"| PrivateRepo["私有部署镜像仓 (Private Mirror)"]
    PrivateRepo -->|"Git 集成自动触发"| Vercel["Vercel 生产部署"]
    Vercel -->|"环境变量注入"| CloudInfra["Neon Postgres + Cloudflare R2 + 自定义域名"]
```

**隔离红线**：
1. 公开仓仅存通用源码、`.env.example`、合成测试数据与通用文档；上线前启用 Secret Scanning 与全历史扫描，杜绝域名、账号 ID、连接串或本机路径入库。
2. 私有镜像仓只作为单向发布目标，严禁在私有仓直接改业务代码；个人运维备忘放在 `.gitignore` 忽略的 `.local/` 目录。
3. 云端数据库迁移仅在受控发布步骤通过 `DATABASE_URL_UNPOOLED` + PostgreSQL Advisory Lock 执行，严禁在 Serverless 请求链路中并发自动迁移。

---

## 3. 系统总体架构与核心状态机

采用**模块化单体 + 适配器模式（Modular Monolith + Ports & Adapters）**，Web UI、HTTP API、Remote MCP、Local MCP 四条入口共享同一套 `src/modules/` 领域服务与 `ActorContext`。

```mermaid
flowchart TD
    subgraph Entrypoints["统一入口层"]
        WebUI["Web 工作台 UI (Next.js App Router)"]
        RestAPI["内部 HTTP API (/api/*)"]
        RemoteMCP["Remote MCP (/api/mcp Stateless HTTP)"]
        LocalMCP["Local MCP CLI (stdio)"]
    end

    subgraph Auth["鉴权抽象层 (AuthProvider)"]
        ActorCtx["ActorContext: userId / role / authType / scopes"]
    end

    subgraph Domain["核心领域服务层 (src/modules/*)"]
        MProfile["profile (个人资料 & AI 背景库)"]
        MResume["resumes (简历母版 / 渲染 / 不可变快照与产物)"]
        MApp["applications (公司 / 岗位 / JD / 状态事件 / 沟通 / 笔试 / 面试)"]
        MRec["recordings (录音资产 / 暂存转正 / 逐字稿)"]
        MPrep["prep & questions (备考资料 / 通用手册 / 全局题库与溯源)"]
        MPort["portability (import_sessions / 系统迁移包 / 可读归档)"]
        MMCP["mcp (统一 Tool Registry / 幂等 / 分页 / Scope 鉴权)"]
    end

    subgraph Adapters["基础设施适配器层"]
        DB["Database Adapter (Drizzle ORM: PGlite PG16 | Postgres 16+)"]
        Storage["Storage Adapter (Local FS | R2 S3 Staging-Promote)"]
        PDF["Resume Renderer (安全 MD 解析器 + csstree AST 主题引擎)"]
    end

    WebUI --> Auth
    RestAPI --> Auth
    RemoteMCP --> Auth
    LocalMCP --> Auth
    Auth --> Domain
    MMCP --> MProfile
    MMCP --> MResume
    MMCP --> MApp
    MMCP --> MRec
    MMCP --> MPrep
    Domain --> Adapters
```

### 3.1 技术栈与数据库双驱动约束

| 层级 | 选型 | 关键工程约束 |
| :--- | :--- | :--- |
| **全栈框架** | Next.js 16 (App Router) + React 19 + TypeScript | PGlite 在 Next.js 16（Turbopack）中的打包配置（`serverExternalPackages` vs `transpilePackages`）列为 **Phase 0 实证项**，以实测 `dev`/`build`/`start` 为准 |
| **数据库 & ORM** | Drizzle ORM + `postgres` + `@electric-sql/pglite` | Schema 与 SQL 严格锁定 **PostgreSQL 16 通用子集**（应用层生成 UUID，禁用 PG 17/18 专属特性）；统一使用 `drizzle/` SQL 迁移（PGlite 用 `drizzle-orm/pglite/migrator`，云端用 `DATABASE_URL_UNPOOLED`）；Neon Pooled 连接显式配置 `postgres(url, { prepare: false })` |
| **对象存储** | `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` + Local FS | R2 为 V1 认证基线，对象前缀严格按字面生命周期分离：`assets/users/...`、`staging/users/...`、`tmp-imports/users/...` |
| **MCP 协议** | `@modelcontextprotocol/sdk` + `zod` | Phase 0 ADR 锁定 SDK 主版本线与目标 MCP 协议版本；Remote MCP 使用 Stateless Streamable HTTP |
| **PDF 文本提取** | `unpdf`（纯 JS/TS） | 提取纯文本并评估页级空文本/乱码比例，区分 `extraction_status` 与 `text_source` |
| **CSS 安全校验** | `csstree` | AST 解析并重序列化受限样式，禁用全部 `url()` / `@import` / `@font-face` / `image-set()` |
| **打包与归档** | `fflate`（前端流式 ZIP）+ `archiver`（后端/本地流式 ZIP） | 音频/PDF/图片强制 `STORE`（0 压缩）；仅 JSON/MD/HTML 快速压缩 |
| **全局搜索** | 规范化转义 `ILIKE`（转义 `%`、`_`、`\`）+ 可选双端兼容 `pg_trgm` GIN 索引 | 不依赖不可移植的中文分词扩展，强制分页与结果上限 |
| **测试体系** | Vitest + Playwright（含 `@axe-core/playwright`） | 建立双驱动契约测试、并发锁压测、R2 安全与迁移故障注入测试 |

### 3.2 核心状态机 1：PGlite 单一所有权与跨进程互斥

PGlite 仅允许**任一时刻只有一个进程独占打开数据目录**。所有本地状态文件锚定到显式解析的 `IHUB_DATA_DIR`（Windows 默认用户专属应用数据目录，或显式本地目录，绝不依赖 `cwd`）：

1. **进程内防重入与防构建抢锁**：
   - 懒加载至 `globalThis.__ihubPgliteInitPromise`，禁止模块顶层实例化；注册 `SIGINT`/`SIGTERM`/`beforeExit` 优雅关闭；
   - 全部读库路由/Layout 声明 `export const dynamic = 'force-dynamic'`；`src/proxy.ts`（Middleware）严禁导入 DB / PGlite。
2. **跨进程单一所有权状态机（解决「先开 IDE 后开 Web」「多 MCP 并发」「Web 异常退出残留锁」）**：
   - 引入跨进程互斥锁目录 `IHUB_DATA_DIR/.pglite.owner.lock`（基于原子目录锁 + 定时心跳 `mtime` + stale lock 阈值回收，如 `proper-lockfile` 方案，避免单靠 PID 复用误判）；
   - **Web 进程持有锁时**：原子写入并重命名 `IHUB_DATA_DIR/.runtime-bridge.json`（含 `{ instanceId, pid, port, secret, dbPath }`）；Web 正常退出时先删 bridge 文件再释放锁；
   - **Local MCP 每次收到 `tools/call` 时**（绝不常驻持锁）：
     1. 检查 `.runtime-bridge.json`；若存在则向 `http://127.0.0.1:<port>/api/internal/mcp-bridge` 发起带 `X-Bridge-Secret` 的调用（附短退避重试扛过 `next dev` 热编译间隙）；
     2. 若 bridge 不存在或连接被拒绝（Web 未运行或刚退出）：Local MCP 竞争获取 `.pglite.owner.lock`（若有其他 MCP 调用正持锁则排队等待至超时 10s，绝不双开），持锁后二次核验 bridge 是否刚被 Web 建起，确认无 Web 后打开 PGlite → 执行 → `await pg.close()` → 释放锁；
     3. 若超时未获锁，返回明确可诊断错误（说明当前持锁进程类型与建议操作）。
   - **桥接路由安全硬锁**：`/api/internal/mcp-bridge` 仅在 `AUTH_MODE === 'local-none' && DB_DRIVER === 'pglite'` 启用（云端返回 `404`），严格校验 `Host` 仅允许 `127.0.0.1:<port>` / `localhost:<port>`（防 DNS Rebinding）及 `X-Bridge-Secret` 常量时间比对。

### 3.3 核心状态机 2：资产直传、暂存验真与原子转正

彻底隔离暂存前缀与正式前缀，杜绝 R2 生命周期通配符误配及验证-复制竞态（TOCTOU）：

```mermaid
stateDiagram-v2
    [*] --> pending: presign 签发精确大小与类型
    pending --> verifying: 客户端上传 staging/users/{uid}/{id} 后调 complete
    pending --> expired: 超时未完成 (R2 staging/ 1天生命周期清理)
    verifying --> promoted: HeadObject校验大小 + ETag锁定读前8KB验魔数 + CopySourceIfMatch转正至 assets/users/...
    verifying --> rejected: 大小/魔数/解析不符 (删除 staging 对象)
    promoted --> ready: 校验正式Key成功并幂等更新DB，异步清理staging
    promoted --> reconcile_needed: 转正成功但DB失败 (对账任务清理孤儿或重试)
```

- **对象 Key 字面生命周期设计**：
  - 正式资产：`assets/users/<userId>/<category>/<assetId>.<ext>`（**不配过期规则**）
  - 上传暂存：`staging/users/<userId>/<assetId>`（R2 Lifecycle 规则：前缀 `staging/` 1 天过期）
  - 导入暂存：`tmp-imports/users/<userId>/<importId>.ihub.zip`（R2 Lifecycle 规则：前缀 `tmp-imports/` 1 天过期，同时开启 `AbortIncompleteMultipartUpload` 1 天过期）
- **大文件 Multipart 编排**：服务端代理 S3 `CreateMultipartUpload` / `CompleteMultipartUpload` / `AbortMultipartUpload`，仅向浏览器签发每个分片的 Presigned `UploadPart`（`PUT`）URL。这样浏览器 CORS 只需精确放行 `GET, HEAD, PUT`、暴露 `ETag, Content-Length, Accept-Ranges, Content-Range` 及精确 `AllowedOrigins`，既简洁又安全。
- **签名与转正强校验**：单次上传 Presigned PUT 显式传 `signableHeaders: new Set(['content-length', 'content-type'])`（有效期 ≤ 5 分钟）；`/api/assets/complete` 幂等执行，先 `HeadObject` 取 `ETag` 与真实大小，再带 `IfMatch: etag` 读取头部 8 KB 验魔数（对音频/PDF 补充结构头检查），再以 `CopySourceIfMatch: etag` 转正至不可变 `assets/` 路径（**Phase 0 实证 R2 对 `CopySourceIfMatch` 的实际支持；若有限制则改为转正后对目标 Key 复核整文件大小与头部再置 `ready`**）。

---

## 4. 核心功能、业务规则与迁移规范

### 4.1 个人资料与 AI 专属背景库（Profile & AI Context）

- **结构化个人资料（全字段可选）**：姓名、联系方式、学历、荣誉、证件照、显示时区等全部可留空，不强制填写。
- **AI 专属背景素材（`ai_context_notes`）**：
  - 分类：`project_detail`（项目深层细节）、`metrics`（指标真实来源）、`confidentiality`（涉密/脱敏回答口径）、`preference`（薪资底线与求职偏好）、`other`；
  - **最小披露默认策略**：`project_detail` / `metrics` / `other` 默认 `visible_to_agent = true`；**高敏感类别（`confidentiality`、`preference`）默认 `visible_to_agent = false`**，须由用户显式开启才对外部 Agent 暴露。

### 4.2 简历中心与双来源模式（Resumes）

1. **Markdown 简历（`source_type = 'markdown'`）**：
   - 支持在线编辑或导入 `.md`；原生兼容 `---` Frontmatter（含多 `intent` 逗号分发）、`### 标题 ｜ 副标题 ｜ YYYY.MM – YYYY.MM`（优先按全角 `｜` 切分，支持 `\|` 转义）、`技术栈：… ｜ [链接](URL)`、`^\S{0,6}背景[:：]` 灰字、`**数字+量词**` 高亮（正则显式排除 `v2.0` 版本号与孤立 4 位年份）及 `{{TODO:...}}` 标记。
   - 声明式 **Theme Preset JSON**（`layoutVariant`、`pageMarginMm`、`primaryColor`、`accentColor`、`bodyTextColor`、`mutedTextColor`、`fontFamily`、`baseFontSizePx`、`lineHeight`、`sectionHeadingStyle`、`bulletStyle`、`highlightNumbers`、`showPhoto`）+ 可选 `csstree` 白名单校验的 Scoped CSS。
   - **A4 实时预览与诚实边界**：预览画布提供高可信度的「一页 A4 高度占用估算与超页红线预警」（明确告知不同浏览器/系统字体下最终视觉真源为实际导出并归档的 PDF）；离线 HTML 导出为**资源自包含单文件**（图片 base64 内嵌，字体默认随系统，可选内嵌 Noto Sans SC 子集）。
2. **用户自备 PDF 简历（`source_type = 'uploaded_pdf'`）**：
   - 允许完全跳过结构化资料与内置排版，直接上传自定义 PDF 并在工作台预览。
   - 文本提取拆分两个独立字段，避免人工校对抹掉原始提取质量：
     - `extraction_status`: `'ok' | 'low_text_warning' | 'empty_or_scanned' | 'failed'`（综合字符数、页级空文本与异常字符比例判定）；
     - `text_source`: `'extracted' | 'manual_override'`（用户粘贴/修订 AI 可读纯文本后切换为 `manual_override`，同时保留原 `extraction_status` 供排查）。

### 4.3 已投递简历不可变快照与产物分离（Snapshots & Artifacts）

为彻底消除「不可变快照」与「云端后补 PDF」之间的语义冲突，同时严格区分「当时发给面试官的实际 PDF」与「后来系统重新渲染的派生 PDF」，拆分为两张表：

1. **`resume_snapshots`（冻结内容层 — 严格只读，永不原地覆写）**：
   - 冻结 `source_type`、`label`、`intent_selected`、`markdown_snapshot`、`theme_snapshot_json`、`html_snapshot`、`extracted_text_snapshot`；
   - 母版修改/删除零影响（`source_resume_id` 采用列级 `ON DELETE SET NULL (source_resume_id)`）；
   - 用户发现绑错简历或替换投递版本时，**仅允许追加新行**：旧生效快照置 `is_active = false`，`INSERT` 新快照行并记录 `supersedes_snapshot_id` 与 `correction_reason`。
2. **`resume_snapshot_artifacts`（PDF 产物层 — 支持追加与来源溯源）**：
   - 字段：`snapshot_id`、`asset_id`、`artifact_origin`（`'actual_submitted_pdf' | 'master_uploaded_pdf' | 'derived_render_pdf'`）、`sha256`、`renderer_meta_json`、`user_verified`（boolean）、`is_current`、`created_at`；
   - **语义清晰**：
     - 投递 `uploaded_pdf` 母版或用户手动上传实际发出 PDF → `actual_submitted_pdf` / `master_uploaded_pdf`，UI 显示 **「🔒 已归档实际投递 PDF」**；
     - 纯浏览器云端先冻结 MD+HTML（尚无 artifact）→ 投递卡片显示 **「待补传 PDF」** 行动引导；补传 PDF 后插入新 artifact 行（不改 `resume_snapshots` 冻结内容）；若由渲染器重新生成则标注 **「📄 已生成派生 PDF（未核验为原发件）」**，绝不冒充实际发给面试官的原件。

### 4.4 公司、投递状态流转、全流程记录与录音

- **投递状态机与历史事件**：支持真实求职流程的跳步与回退（`saved` / `applied` / `screening` / `written_test` / `interviewing` / `offer` / `offer_accepted` / `offer_declined` / `rejected` / `withdrawn`），每次状态变化同步写入追加表 `application_status_events`，保证当前状态与历史转化漏斗互不失真。
- **沟通与笔试记录**：附件统一通过强外键关联表 `communication_assets` / `assessment_assets`（`ON DELETE RESTRICT`）管理，杜绝孤儿资产。
- **面试轮次与录音/逐字稿**：
  - 同一投递下活跃轮次约束 `UNIQUE (user_id, application_id, round_number) WHERE is_archived = false`；
  - 录音逐字稿确立单一真源：若存在结构化时间轴分段 `transcript_segments_json`，Markdown 展示视图由分段派生；仅当无分段时直接编辑 `transcript_md`，避免双写不一致；同时记录 `transcript_revision` 与生成来源元信息。

### 4.5 备考资料与全局面试题库

- **`prep_materials`**：强制数据库 `CHECK` 约束：
  - `scope = 'application'` 时 `application_id IS NOT NULL`；
  - `scope = 'company'` 时 `company_id IS NOT NULL AND application_id IS NULL`；
  - `scope = 'general'` 时 `application_id IS NULL AND company_id IS NULL`。
  - 记录 `generated_by_agent`、`source_meta_json` 与修订历史（高风险覆写支持按 `version` 对比与 `append_section` 追加）。
- **`question_bank` + `question_occurrences`**：
  - `question_occurrences` 强制 `CHECK` 恰好绑定一种有效来源（`interview_id` / `assessment_id` / 独立 `company_id`），并利用 PostgreSQL 16 `UNIQUE NULLS NOT DISTINCT` 防重，精准统计跨公司、跨场次的真实出现频次。

### 4.6 跨端无损迁移（`.ihub.zip`）与人类可读归档规范

#### 1. 「无损跨端迁移」的精确定义与 `import_sessions` 状态机
- **无损承诺范围**：仅针对 **空库恢复** 或 **显式清空覆盖（Replace）**——导入完成后，全部业务记录数、内容摘要、资产字节数、SHA-256、外键引用及音频可播放性 100% 一致，且重复重试不产生重复记录。
- **Owner 身份重映射（Local ↔ Cloud 必过关卡）**：
  - `manifest.json` 记录 `formatVersion`、`minReaderVersion`、`appVersion`、`sourceUserId`、`exportedAt`、各表记录数及独立资产清单（含整文件 SHA-256，绝不拿 R2 Multipart ETag 充当 SHA-256）；
  - 导入时显式将 `sourceUserId` 映射为当前目标登录账户 `targetUserId`，重写所有记录的 `user_id` 及资产物理存储 Key（`assets/users/<targetUserId>/...`）。
- **合并模式保守策略（禁用盲目按时间戳覆盖）**：
  - 非空库选择「增量合并」时，新 ID 直接插入；遇到同 ID 冲突，**绝不按 `updated_at` 静默覆盖**，由用户在预检面板按条目或按全局显式选择「保留本地」或「以备份覆盖」（明确本能力为一次性迁移工具，非持续双向同步）。
- **`import_sessions` 状态机**：`preflight` → `staging_blobs` → `verified` → `committing` → `completed` | `failed` | `cancelled`。
  - 云端导入先直传 `tmp-imports/users/<uid>/<importId>.ihub.zip`；服务端通过 S3 `Range` 解析 ZIP EOCD / ZIP64 Central Directory，强制校验条目数上限、解压总字节上限、压缩比上限与路径安全（防 Zip Slip / Zip Bomb），单次流式解压验证 `manifest.json` 与 `data.json`（≤ 50 MB）；
  - **解耦资产搬运与数据库事务**：每个待恢复 `STORE` 资产按单资产单次流式读取计算整文件 SHA-256 并落盘至正式 Key（同 ID 同哈希直接幂等复用，同 ID 不同哈希报冲突），全部资产就绪后再单事务原子写入数据库记录；失败或取消由对账/生命周期清理暂存。
- **导出一致性边界**：导出元数据在单个 `REPEATABLE READ` 只读事务内读取快照；导出期间引用的正式 `file_assets` 禁止被物理 GC；云端大包（> `EXPORT_CLIENT_STREAM_THRESHOLD_MB`）在 Chromium 上优先使用前端 `fflate` + `showSaveFilePicker` 直接从 R2 短期签名链接流式写盘，非 Chromium 自动降级为常规下载（小包）或「纯文稿包 + 本地 CLI 同步媒体」（大包）。

#### 2. 人类可读个人资料导出（`InterviewHub-Archive-YYYYMMDD.zip`）
- 面向人直接阅读、不要求导回软件；导出文件/目录名统一净化（过滤 Windows 非法字符、保留名如 `CON`/`NUL`、尾随空格与点，并附加短 ID 防重名）；
- 导出前明示**「归档包为明文敏感个人数据，请妥善加密或离线保存」**，并提供独立勾选框决定是否包含原始录音及高敏感 AI 背景笔记（薪资底线/涉密口径）；
- `02_简历母版/` 中 `uploaded_pdf` 导出原 PDF，`markdown` 简历有现成 PDF 则附带，否则导出 `MD + 资源自包含 HTML`（并在 `README.md` 说明用浏览器打印即得 A4 PDF），绝不因缺无头浏览器阻塞导出。

---

## 5. 安全设计、多账户边界与运营可观测性

### 5.1 多账户边界诚实声明
- **V1 隔离机制**：所有主表 `UNIQUE (user_id, id)` + 子表组合外键 `FOREIGN KEY (user_id, <fk_id>)`（防止跨租户关联注入/IDOR）+ Service/Repository 层强制 `ctx.userId` 过滤 + 存储 Key 租户前缀 + 全套跨租户负面单元测试。
- **V2 多账户上线门禁**：组合外键不能替代漏写 `WHERE user_id = ...` 的查询/删除防线；未来真正开放多账户注册前，必须启用 **PostgreSQL Row Level Security (RLS)** 并处理迁移角色与后台 GC 任务的权限边界。

### 5.2 简历渲染安全（零脚本执行）
- 禁止上传自定义 Python/JS 脚本；
- Web 端 MD 预览采用受控 React 安全 AST 渲染（或 `iframe sandbox=""` + `srcdoc`，**严禁同时开启 `allow-same-origin` 或 `allow-scripts`**）；独立打印路由强制头 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: blob:; form-action 'none'; frame-ancestors 'self'`；
- 可选 Scoped CSS 经 `csstree` AST 校验并重序列化，禁用一切 `url()` / `image-set()` / `@import` / `@font-face`，强制 `.resume-page` 作用域前缀；
- 离线 HTML 导出内嵌 `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;">`；
- 禁止上传 SVG (`image/svg+xml`) 与 HTML 作为头像或附件；所有附件响应带 `X-Content-Type-Options: nosniff`，非安全预览类型强制 `Content-Disposition: attachment`。

### 5.3 MCP、本地导入与提示注入防护
- **Remote MCP (`/api/mcp`)**：
  - 严禁接受 Web Session Cookie，仅认 `Authorization: Bearer ihub_ak_<prefix>_<secret>`（静态 PAT）或 `Authorization: Bearer ihub_oat_<prefix>_<secret>`（OAuth 2.1 Access Token）；数据库仅存 SHA-256 哈希与前缀 + `timingSafeEqual` 比对，`last_used_at` 按 5 分钟节流写库防 Neon 写放大；Tool 与 Resource 统一执行服务端 Scope 校验（`read-only` 严禁调用任何写入、归档或上传签名工具）；
  - **OAuth 2.1 安全不变量**：强制 PKCE `S256`、`resource`/audience 绑定、60 秒一次性授权码、Refresh Token 轮换与重放检测（**检测到重放时必须先提交全族吊销事务再抛错**）；所有 `oauth_*` 表、静态密钥、会话与幂等键严格排除于全部导出包之外；
  - 按 MCP Streamable HTTP 规范校验 `Origin`：允许无 `Origin` 的非浏览器客户端；若存在 `Origin` 头，则必须命中显式白名单（`APP_URL` + `MCP_ALLOWED_ORIGINS`），否则返回 `403`。
- **Local MCP `ingest_local_file`**：
  - 默认关闭，须显式配置 `LOCAL_INGEST_ALLOWED_DIRS` 开启，硬编码拒绝项目数据目录、`.env*`、`.ssh`、`.aws`、`.git`；
  - **在调用任何 `fs.*` API 之前**用字符串正则拦截 Windows UNC（`\\...`、`//...`）、设备路径（`\\?\`、`\\.\`）、ADS（`:`）及保留设备名，杜绝 Windows SMB 自动握手泄露 NTLMv2 哈希；之后 `lstat` 拒符号链接/Junction，校验 `realpath` 仍在允许目录内，并经魔数检验（仅真音频/PDF）。
- **间接提示注入（Indirect Prompt Injection）纵深防御**：
  - 外部来源内容（JD、沟通记录、PDF 提取文本、逐字稿）在 MCP 返回结构中明确标记为不可信内容块；
  - 敏感背景笔记默认不对 Agent 可见；分离只读/读写 Token；严禁 Agent 硬删除、读取凭据或导出全站快照；高影响覆写保留版本历史供用户审阅回滚。

### 5.4 限流、结构化审计与灾备认知
- **分层限流**：登录、presign、complete、导出与 `/api/mcp` 均接入限流（边缘/内存前置拦截畸形与高频请求，配合合理的短期前缀缓存，防止无效请求打穿 Neon Free Compute）。
- **结构化审计日志**：记录登录成功/失败、Token 签发/吊销、快照追加更正、资产转正失败、导入提交/清空覆盖；日志脱敏严禁输出密码、Cookie、Bearer、完整 Presigned URL 及简历正文。
- **备份与 RPO/RTO**：明确手工导出属于用户资产主权备份，不替代云端日常灾备；云端生产依赖 Neon 分支/时间点快照与 R2 持久性，破坏性数据库迁移前必须执行 Neon 快照备份。

---

## 6. 核心数据库 Schema 约束清单（PostgreSQL 16 通用子集）

所有可变业务表统一包含：`id uuid PRIMARY KEY`、`user_id uuid NOT NULL`、`created_at timestamptz NOT NULL DEFAULT now()`、`updated_at timestamptz NOT NULL DEFAULT now()`、`version integer NOT NULL DEFAULT 1`（整型乐观锁），且所有被引用表均建 `UNIQUE (user_id, id)` 供子表建组合外键。

| 表名 | 核心字段 | 关键约束与删除语义 |
| :--- | :--- | :--- |
| **`users`** | `id`, `email`(nullable), `display_name`, `role`, `password_hash`(nullable), `created_at`, `updated_at` | 多账户根表 |
| **`sessions`** | `id`, `user_id`, `token_hash`, `expires_at`, `user_agent`, `ip`, `created_at` | `ON DELETE CASCADE`（绝不导出） |
| **`mcp_tokens`** | `id`, `user_id`, `name`, `token_prefix`, `token_hash`, `scopes`, `last_used_at`, `revoked_at`, `created_at` | `UNIQUE (token_prefix)`；静态 PAT（绝不导出） |
| **`oauth_clients`** | `id`, `user_id`, `client_id`, `client_secret_hash`(nullable), `client_name`, `redirect_uris`, `grant_types`, `registration_source` (`dcr`\|`admin`), `revoked_at`, `created_at` | `UNIQUE (client_id)`；支撑 RFC 7591 DCR 与后台预注册客户端（绝不导出） |
| **`oauth_authorization_codes`** | `id`, `user_id`, `client_id`, `code_hash`, `redirect_uri`, `resource`, `scopes`, `code_challenge`, `code_challenge_method` (`S256`), `expires_at`, `consumed_at`, `created_at` | 60 秒一次性 PKCE 授权码（绝不导出） |
| **`oauth_tokens`** | `id`, `user_id`, `client_id`, `family_id`, `access_token_prefix`, `access_token_hash`, `refresh_token_hash`, `resource`, `scopes`, `access_expires_at`, `refresh_expires_at`, `rotated_at`, `revoked_at`, `last_used_at`, `created_at` | 支持 Refresh Token 轮换与 `family_id` 重放全族吊销（绝不导出） |
| **`mcp_idempotency_keys`** | `id`, `user_id`, `tool_name`, `idempotency_key`, `request_fingerprint`, `response_json`, `expires_at`, `created_at` | `UNIQUE (user_id, tool_name, idempotency_key)`；24h 自动清理 |
| **`file_assets`** | `id`, `user_id`, `category`, `storage_key`, `original_name`, `mime_type`, `byte_size`, `sha256`, `upload_status` (`pending`\|`ready`\|`rejected`), `created_at`, `updated_at` | `UNIQUE (user_id, id)`；物理删除前用实时 `NOT EXISTS` 检查所有引用表 |
| **`user_profiles`** | `user_id`(PK/FK), `full_name`, `phone`, `email`, `github_url`, `website_url`, `education_summary`, `honors_summary`, `photo_asset_id`, `timezone`, `extra_json`, `version`, `created_at`, `updated_at` | 全资料字段可空 |
| **`ai_context_notes`** | `id`, `user_id`, `title`, `category`, `content_md`, `visible_to_agent`, `sort_order`, `is_archived`, `version`, `created_at`, `updated_at` | 敏感类默认 `visible_to_agent = false` |
| **`resume_themes`** | `id`, `user_id`, `name`, `is_builtin`, `layout_variant`, `tokens_json`, `scoped_css`, `version`, `created_at`, `updated_at` | `UNIQUE (user_id, id)` |
| **`resumes`** | `id`, `user_id`, `title`, `source_type` (`markdown`\|`uploaded_pdf`), `markdown_content`, `intents`, `theme_id`, `pdf_asset_id`, `extracted_text`, `extraction_status`, `text_source`, `is_archived`, `version`, `created_at`, `updated_at` | `CHECK` 校验 `source_type` 对应必填列；`UNIQUE (user_id, id)` |
| **`companies`** | `id`, `user_id`, `name`, `industry`, `size`, `city`, `website`, `tags`, `notes_md`, `is_archived`, `version`, `created_at`, `updated_at` | `UNIQUE (user_id, id)` |
| **`applications`** | `id`, `user_id`, `company_id`, `role_title`, `status`, `channel`, `salary_range`, `applied_at`, `jd_raw_md`, `jd_structured_json`, `notes_md`, `is_archived`, `version`, `created_at`, `updated_at` | 组合外键至 `companies`；**无 `active_snapshot_id` 循环外键** |
| **`application_status_events`** | `id`, `user_id`, `application_id`, `from_status`, `to_status`, `note`, `occurred_at`, `created_at` | 追加式状态历史，支撑漏斗统计 |
| **`resume_snapshots`** | `id`, `user_id`, `application_id`, `source_resume_id`, `supersedes_snapshot_id`, `source_type`, `label`, `intent_selected`, `markdown_snapshot`, `theme_snapshot_json`, `html_snapshot`, `extracted_text_snapshot`, `extraction_status`, `text_source`, `is_active`, `correction_reason`, `created_at` | **冻结内容永不原地修改**；部分唯一索引 `UNIQUE (application_id) WHERE is_active = true`；组合外键 `ON DELETE SET NULL (source_resume_id)`；自引用组合外键 `supersedes_snapshot_id` |
| **`resume_snapshot_artifacts`** | `id`, `user_id`, `snapshot_id`, `asset_id`, `artifact_origin` (`actual_submitted_pdf`\|`master_uploaded_pdf`\|`derived_render_pdf`), `sha256`, `renderer_meta_json`, `user_verified`, `is_current`, `created_at` | 承载 PDF 补传与版本留痕；部分唯一索引 `UNIQUE (snapshot_id) WHERE is_current = true`；`asset_id` `ON DELETE RESTRICT` |
| **`communications`** | `id`, `user_id`, `application_id`, `occurred_at`, `channel`, `contact_role`, `contact_name`, `summary_md`, `is_archived`, `version`, `created_at`, `updated_at` | 附件经 `communication_assets` 组合外键表关联 |
| **`assessments`** | `id`, `user_id`, `application_id`, `kind`, `platform`, `taken_at`, `prompt_md`, `submission_md`, `repo_url`, `review_md`, `outcome`, `is_archived`, `version`, `created_at`, `updated_at` | 附件经 `assessment_assets` 组合外键表关联 |
| **`interviews`** | `id`, `user_id`, `application_id`, `round_number`, `round_name`, `scheduled_at`, `format`, `interviewer_info`, `notes_md`, `qa_items_json`, `reflection_md`, `rating`, `outcome`, `is_archived`, `version`, `created_at`, `updated_at` | `UNIQUE (user_id, application_id, round_number) WHERE is_archived = false` |
| **`recordings`** | `id`, `user_id`, `interview_id`(nullable), `asset_id`, `title`, `recorded_at`, `duration_sec`, `transcript_segments_json`, `transcript_md`, `transcript_revision`, `ai_summary_md`, `source_meta_json`, `is_archived`, `version`, `created_at`, `updated_at` | `asset_id` `ON DELETE RESTRICT`；有分段时以 `transcript_segments_json` 为真源 |
| **`prep_materials`** | `id`, `user_id`, `scope` (`application`\|`company`\|`general`), `application_id`, `company_id`, `title`, `kind`, `content_md`, `generated_by_agent`, `source_meta_json`, `tags`, `is_archived`, `version`, `created_at`, `updated_at` | `CHECK` 严格校验 `scope` 与外键组合 |
| **`question_bank`** | `id`, `user_id`, `question_md`, `answer_md`, `follow_ups_md`, `category`, `tags`, `difficulty`, `mastery`, `is_archived`, `version`, `created_at`, `updated_at` | `UNIQUE (user_id, id)` |
| **`question_occurrences`** | `id`, `user_id`, `question_id`, `company_id`, `interview_id`, `assessment_id`, `occurred_at`, `created_at` | `CHECK` 恰好绑定一种有效来源；`UNIQUE NULLS NOT DISTINCT (user_id, question_id, company_id, interview_id, assessment_id)` 防重复计数 |
| **`import_sessions`** | `id`, `user_id`, `status`, `mode` (`replace`\|`merge`), `staging_storage_key`, `manifest_json`, `conflict_plan_json`, `progress_json`, `error_message`, `created_at`, `updated_at` | 支撑 `.ihub.zip` 断点预检、分批转存与原子提交 |

---

## 7. MCP 协议与工具契约设计

### 7.1 协议基线与 V1 双模式认证（静态 PAT + OAuth 2.1）
- **Phase 0 锁定 ADR**：明确 `@modelcontextprotocol/sdk` 主版本线、目标 MCP 协议版本、每请求独立实例化 Stateless Streamable HTTP（`sessionIdGenerator: undefined`, `enableJsonResponse: true`，并在 `finally` 关闭）及错误码规范。
- **V1 双模式认证（权限边界 100% 对称）**：
  1. **Local `stdio`**：本地默认 Owner，无需配置密钥。
  2. **Remote 静态 Bearer PAT（`ihub_ak_...`）**：面向 Cursor、Claude Code、Antigravity、Windsurf、Cline 等支持自定义请求头的桌面/CLI 宿主。
  3. **Remote OAuth 2.1 + PKCE (`S256`)（`ihub_oat_...`）**：面向 **Gemini Web** 等仅支持 OAuth 2.1 的网页端 Agent 连接器，V1 完整提供：
     - 发现端点：`GET /.well-known/oauth-protected-resource`（**RFC 9728**）与 `GET /.well-known/oauth-authorization-server`（**RFC 8414**）；
     - 客户端注册：`POST /api/oauth/register`（**RFC 7591** DCR 动态注册）+ 后台预注册固定客户端（并兼容协议演进的 Client ID Metadata Documents）；
     - 授权与同意页：`GET/POST /oauth/authorize`（强制管理员登录态、展示应用名称与申请 Scope、校验 `redirect_uri` 与 `resource`/audience、签发 60 秒一次性授权码）；
     - 令牌与刷新端点：`POST /api/oauth/token`（校验 PKCE `S256`、签发可配有效期的 Access Token 与滑动窗口 Refresh Token，启用轮换及重放全族吊销）；
     - 后台管理：`/settings/mcp` 独立管理静态密钥与 OAuth 授权会话，支持一键吊销。

### 7.2 通用契约护栏
- **严格校验、4 注解与统一 Registry**：全部 Tool 定义由代码侧单一 Tool Registry 导出（文档不手工维护硬编码计数），入参一律顶层扁平 `z.strictObject`；全部工具显式声明 4 个标准 MCP 注解（`readOnlyHint`、`destructiveHint`、`idempotentHint`、`openWorldHint: false`），写操作返回精简回执（不回显大段原文），输出遵循统一结构化返回与标准错误码。
- **幂等与并发**：所有更新类工具支持 `expectedVersion`（整型乐观锁）；所有创建、追加（`append_section`）与题库沉淀工具支持可选 `idempotencyKey`（结合请求指纹防超时重试产生脏重复）。
- **分页与防上下文爆炸**：全部列表工具强制游标分页（`cursor` + `limit`，上限 50）与稳定排序；聚合查询（如 `get_application_bundle`）默认仅返回备考资料、面试笔记与逐字稿的元信息与字符数摘要，按需单独拉取正文；响应体设硬上限并返回 `truncated: true` 标记。

### 7.3 核心能力分组（由统一 Registry 生成）
1. **候选人上下文与简历**：`get_candidate_context`、`list_ai_context_notes`、`upsert_ai_context_note`、`list_resumes`、`get_resume`（含 `extraction_status` 告警，不死绑 Resource Blob）、`create_or_update_md_resume`、`get_resume_snapshot`（独立读投递冻结快照与 PDF 来源标识）。
2. **公司与投递**：`list_companies`、`upsert_company`、`list_applications`、`get_application_bundle`、`create_application`、`update_application`（自动记录状态事件）。
3. **全流程记录**：`add_communication_log`、`update_communication_log`、`upsert_assessment`、`get_interview_round`、`create_interview_round`、`update_interview_round`。
4. **录音与逐字稿**：`list_recordings`、`get_recording`、`update_recording_transcript`、`request_recording_upload_url` *(Remote)*、`ingest_local_file` *(Local Only, 需白名单显式开启)*。
5. **备考资料、题库与归档**：`list_prep_materials`、`get_prep_material`、`upsert_prep_material`（支持 `replace` / `append_section`）、`search_questions`、`upsert_question`（自动幂等写入 `question_occurrences`）、`archive_record`（仅软归档，严禁硬删除）。
6. **按需 Resources**：`interviewhub://resumes/{id}/pdf`、`interviewhub://snapshots/{id}/pdf`（与工具共享同一 Scope 鉴权）。

---

## 8. 信息架构、路由清单与 UI 设计规范

### 8.1 全站路由清单与主导航
左侧固定导航栏（移动端收起为抽屉）+ 顶栏全局搜索 + 模式轻徽标（`Local` / `Cloud`）：

- `/login`（仅 Cloud）与 `/oauth/authorize`（仅 Cloud，OAuth 2.1 授权同意页）
- `/dashboard`（漏斗统计、日程、可一键处理的行动提醒、空状态三选一引导）
- `/applications`（看板 / 表格切换）与 `/applications/[id]`（核心投递工作台）
- `/applications/[id]/interviews/[roundId]`（音频播放器 + 时间轴逐字稿 + Q&A 拆解与一键沉淀题库）
- `/companies` 与 `/companies/[id]`
- `/resumes`、`/resumes/[id]`（MD 左编右看 A4 画布 / 自传 PDF 与 AI 文本校对）、`/profile`（全可选基础资料 + AI 专属背景库）
- `/prep`、`/prep/[id]`（沉浸式 TOC 阅读器，显式标注 Agent 来源与更新时间）、`/questions`（全局题库 + 折叠答案刷题模式 + 溯源公司标签）
- `/recordings`（全量录音 + 未关联录音箱 + 吸底全局播放器）
- `/settings`（`mcp` 静态密钥与 OAuth 2.1 会话管理 / `export` 双模式迁移与归档 / `security` 改密与审计日志）

### 8.2 五项关键交互体验原则
1. **每个提醒都可立即行动**：待补传 PDF（弹窗三步引导，明确区分「实际投递 PDF」与「派生 PDF」）、未关联录音（级联选择公司→投递→轮次或就地新建）、低质量 PDF 文本（直接跳转文本校对框）、Token/OAuth 会话吊销与导入失败重试。
2. **简历工作台双模式无缝切换**：MD 简历支持右侧滑出 Theme Preset 调节抽屉与 A4 纸张高度红线预警（纸张画布在深色模式下锁定纯白底色）；自备 PDF 简历零门槛直传与文本校对。
3. **Agent 写入可审阅**：所有由 Agent 生成或修改的备考资料、逐字稿与题库均展示来源徽标、更新时间与修订号，支持安全审阅。
4. **导入导出中心清晰区分定位**：系统迁移包（预检统计 + 冲突逐项/策略确认 + 清空二次确认）与人类可读归档包（中文目录树预览 + 敏感笔记/录音独立勾选 + 明文安全提醒）双卡并列。
5. **视觉与交互风格（现代化、高级、易用）**：
   - **现代化与高级感**：克制的中性灰白/深邃炭黑双主题色板 + 极克制的单一低饱和强调色；细腻的 1px 边框层级、柔和微阴影与清晰的排版阶梯（中英文混排清晰，数字等宽对齐）；杜绝花哨霓虹渐变、堆砌卡片阴影和无意义的低效留白；
   - **极致易用**：高频操作零深层藏匿（一键新建投递、一键上传录音、快捷键全局检索 `Cmd/Ctrl+K`、表单合理默认值与清晰反馈状态），全站遵循 WCAG 2.2 AA 键盘导航与对比度标准；
   - **纸张与阅读保护**：深色模式下 A4 简历预览画布始终锁定纯白纸张底色；备考资料阅读器控制最佳阅读行宽并提供浮动目录与平滑滚动。

---

## 9. 垂直切片实施路线与验收矩阵

为尽早消除高风险假设，不采用「前期纯搭底座、后期集中集成」的大爆炸方式，改为**Phase 0 最高风险实证 + 后续每阶段双模式闭环验收**：

| 阶段 | 核心交付（垂直切片） | 必须产出的可运行验收证据 |
| :--- | :--- | :--- |
| **Phase 0：架构实证与工程底座** | 1. 锁定依赖与 MCP ADR；<br>2. 最小 Next.js 16 + Drizzle（PGlite PG16 / Neon 双驱动迁移）；<br>3. PGlite 跨进程锁与 Local MCP 桥接验证；<br>4. R2 Presign + Staging 验真转正 + 生命周期前缀验证；<br>5. Remote MCP 双模式鉴权（静态 PAT + OAuth 2.1 + PKCE/DCR/发现端点）+ `Origin` + Stateless 冒烟；<br>6. 单条记录 `.ihub.zip` 跨 Owner 导出恢复 + 最小云端部署 | 实测通过：`next dev/build/start` + HMR 无锁死；双 MCP 并发与「先开 IDE 后开 Web」压测通过；R2 `CopySourceIfMatch` 与 CORS 实测记录；**Gemini Web 完成 OAuth 2.1 真实授权握手与只读工具调用**；最小云端部署与单条迁移闭环跑通 |
| **Phase 1：核心档案与录音闭环** | 个人资料（全可选）& AI 背景库（敏感项默认关）、公司/投递/JD/状态事件、沟通/笔试/面试记录、录音直传与 Range 播放、逐字稿；同步开放最小 Web + MCP 读写 | 本地与云端均跑通核心录入与 50MB 音频回放；MCP 写入幂等、Scope 隔离与双驱动契约测试全绿 |
| **Phase 2：简历中心与不可变快照** | MD 安全解析器 + `csstree` AST 主题引擎 + A4 预览与离线 HTML/PDF 导出 + 自备 PDF 与文本质量分级 + `resume_snapshots` / `resume_snapshot_artifacts` 分离与纠错链 | 验证母版改删零影响快照；验证实际投递 PDF 与派生 PDF 严格区分；XSS/CSS 外联/SVG 阻断与浏览器打印矩阵测试通过 |
| **Phase 3：备考资料、题库与完整 MCP** | 公司/岗位/通用备考资料、全局题库与 `question_occurrences` 防重溯源、全套 Remote MCP（PAT + OAuth 2.1 管理界面与完整工具集）+ Local `stdio` MCP（白名单导入） | 实测桌面 Agent（Local / Remote PAT）与 **Gemini Web（Remote OAuth 2.1）** 均走通「读上下文与简历 → 生成备考资料 → 沉淀题库」；只读拒写、Refresh 重放全族吊销、UNC 拦截、非法 `Origin` 负面测试全过 |
| **Phase 4：完整迁移、可读归档与双仓上线** | `import_sessions` 全流程（大包直传 Range 预检、Owner 重映射、冲突保留与断点重试）、浏览器直拉大包流与非 Chromium 降级、人类可读归档、审计日志、公开仓/私有镜像仓发布 | 本地 ↔ 云端双向迁移与故障注入测试通过；公开仓零泄密扫描通过；全量单测 + 集成 + E2E + 无障碍门禁达标并正式上线 |

### 验收测试矩阵（贯穿各阶段持续执行）

| 风险域 | 必测用例组（含正面与负面用例） |
| :--- | :--- |
| **双数据库契约** | 同一 `drizzle/` 迁移在 PGlite 与 Neon 执行；组合外键、CHECK、`NULLS NOT DISTINCT`、部分唯一索引、乐观锁 `version`、转义 `ILIKE` 搜索结果完全一致 |
| **本地并发所有权** | 多 MCP 并发、IDE 先于 Web、Web 先于 IDE、HMR、`next build/start`、强杀残留锁恢复、重复请求 |
| **MCP 与安全** | 协议握手、PAT 与 OAuth 2.1（RFC 9728/8414/7591、PKCE S256、audience、Refresh 轮换与重放全族吊销）、只读 Token 写拒、非法 `Origin` 403、Cookie 拒收、幂等重放、分页与截断、UNC/符号链接/越界目录拦截、XSS/CSS 注入/SVG 阻断、跨租户 IDOR 负面测试 |
| **R2 文件闭环** | 精确大小拒超限、旧 URL 重放、同大小伪装魔数、并发 `complete` 幂等、转正失败对账、Range 206 拖拽、Multipart 上传取消、生命周期仅清 `staging/` 与 `tmp-imports/` |
| **快照与迁移** | 母版改删不影响历史、pending 补 artifact 不改冻结正文、实际件 vs 派生件标识、跨 Owner 双向迁移、ZIP64/Zip Slip/压缩炸弹拦截、故障注入断点重试、Chromium/Firefox/Safari 导出降级 |
