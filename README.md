# DayDock 桌面版（`daydock-desktop`）

DayDock 是一个**开源、本地优先、数据自主**的个人面试归档与备考工作台。它把公司、投递、不可变简历快照、沟通记录、笔试、面试轮次、录音逐字稿、备考资料与全局面试题库收进同一个桌面应用，并通过本地 `stdio` MCP 让桌面 AI 客户端安全读取和写入这些个人上下文。

当前仓库是 **DayDock 开源本地桌面版**：Electron 承载 Next.js 本地服务，PGlite 与本地文件系统保存全部数据。无需 Docker、外部数据库或对象存储；应用不依赖 DayDock 托管服务。

---

## 技术栈与运行架构

| 层级 | 技术 |
| :--- | :--- |
| 桌面壳 | **Electron**（单实例、原生系统托盘、白名单 IPC、安全导航守卫） |
| Web 运行时 | **Next.js 16 App Router**（standalone 构建） + **React 19** + **TypeScript** |
| 样式与组件 | **Tailwind CSS v4** + Lucide Icons |
| 数据层 | **PGlite（嵌入式 PostgreSQL 16）** + **Drizzle ORM** |
| 本地存储 | **Local FS**（`DAYDOCK_DATA_DIR/storage`，不经过对象存储） |
| MCP | **本地 `stdio` MCP**（`@modelcontextprotocol/sdk`，跨进程 PGlite 所有权锁 + 本机回环桥接） |
| 打包 | **electron-builder** + Next.js standalone 资源 |

```text
┌──────────────────────────────────────────────────────────┐
│ Electron 主进程                                           │
│  · 单实例锁 / 主窗口 / 系统托盘 / 白名单 IPC               │
│  · fork standalone-entry.cjs                              │
│  · 127.0.0.1 随机端口 + /api/health 就绪探测               │
│  · before-quit → IPC shutdown → 等待 PGlite closeDb()      │
└───────────────┬───────────────────────────────┬──────────┘
                │ BrowserWindow                  │ child_process.fork
                ▼                                ▼
┌──────────────────────────────┐   ┌──────────────────────────────┐
│ Next.js standalone           │   │ 本地 MCP 客户端               │
│  · React 工作台              │   │  · Electron 内置 mcp-stdio.cjs│
│  · App Router / API          │◄──┤  · 或 pnpm mcp:stdio          │
│  · PGlite                    │   │  · 本机桥接或独占锁直连       │
│  · Local FS                  │   └──────────────────────────────┘
└───────────────┬──────────────┘
                ▼
    DAYDOCK_DATA_DIR/
      ├── pglite/                 # PGlite PostgreSQL 16 数据
      ├── storage/                # 简历 PDF、录音等本地资产
      ├── .pglite.owner.lock/     # 跨进程数据库所有权锁
      ├── .runtime-bridge.json    # 本地 Web ↔ MCP 回环桥接
      └── desktop.log             # Electron 轻量运行日志
```

---

## 核心能力

- **本地优先的面试档案闭环**：公司、投递看板、岗位 JD、状态流转、沟通记录与附件、笔试测评、多轮面试复盘全部落在一个本地数据库中。
- **不可变简历快照**：Markdown 简历编辑、A4 实时预览、Scoped CSS 白名单净化、自备 PDF 上传与文本提取、投递时冻结快照，并区分实际投递 PDF、母版 PDF 与系统派生 PDF。
- **录音与逐字稿**：原始录音本地保存，支持 HTTP Range 播放；逐字稿分段为真源，可回听校对。
- **备考与题库**：岗位级、公司级、通用级备考资料，修订历史，全局面试题库与跨公司出现溯源。
- **本地 `stdio` MCP**：在设置页一键复制 MCP 客户端配置。打包版直接复用应用内置的 `mcp-stdio.cjs`，不需要另装 Node 或 pnpm。
- **系统托盘**：关闭主窗口默认驻留托盘；可随时重新打开 DayDock、打开本地数据目录或完全退出。
- **无损迁移与可读归档**：支持 `.daydock.zip` 系统迁移包与人类可读归档，适合跨版本、跨设备迁移和长期留存。

---

## 环境要求

- Node.js **>= 22**
- pnpm **>= 10**
- 首次执行 `pnpm install` 时，`electron` 会下载当前平台所需的 Electron 二进制。

```bash
pnpm install
cp .env.example .env.local   # 可选：调整本地数据目录等环境变量
```

---

## 本地开发

### 浏览器模式

```bash
pnpm dev
```

打开 `http://localhost:3000`。该模式只启动 Next.js 开发服务器，适合日常 UI 与 API 开发；数据按 `DAYDOCK_DATA_DIR` 解析，未配置时使用操作系统应用数据目录。

### 桌面开发模式

```bash
pnpm desktop:dev
```

`desktop:dev` 会：

1. 用 esbuild 编译 `electron/main.ts` 与 `electron/preload.ts` 到 `dist-electron/`；
2. 优先使用 `127.0.0.1:3000`，端口被占用时自动申请空闲端口；
3. 运行 `pnpm exec next dev -H 127.0.0.1 -p <port>` 并等待 `/api/health` 返回 200；
4. 以 `DAYDOCK_DEV_URL` 拉起 Electron 窗口；
5. Electron 退出或脚本收到 `SIGINT` / `SIGTERM` 时终止开发服务器。

桌面开发默认使用仓库下的 `data/` 作为共享数据目录（已被 `.gitignore` 忽略），也可通过 `DAYDOCK_DATA_DIR` 覆盖。

---

## 构建与打包

| 命令 | 说明 |
| :--- | :--- |
| `pnpm desktop:icons` | 从 `electron/assets/icon.svg` 重新生成 512×512 PNG 与多尺寸 PNG-in-ICO |
| `pnpm build` | 生成 Next.js standalone 产物 |
| `pnpm desktop:prepare` | 执行 `next build`，编译 Electron / MCP，并补齐 standalone、PGlite WASM 与本地外部运行时包 |
| `pnpm desktop:start` | 先准备产物，再在本机以生产模式直接启动 Electron |
| `pnpm desktop:pack` | 生成未压缩安装目录，输出到 `release/`，用于快速验收打包结果 |
| `pnpm desktop:dist` | 生成当前平台安装包（Windows NSIS、macOS DMG/ZIP、Linux AppImage） |

推荐的本地验收顺序：

```bash
pnpm typecheck
pnpm lint
pnpm desktop:prepare
pnpm desktop:pack
```

产物检查：

- `dist-electron/main.cjs`、`dist-electron/preload.cjs`、`dist-electron/mcp-stdio.cjs`
- `.next/standalone/server.js`
- `.next/standalone/standalone-entry.cjs`
- `.next/standalone/mcp-stdio.cjs`
- `.next/standalone/drizzle/`
- `.next/standalone/node_modules/@electric-sql/pglite/dist/pglite.wasm` 与 `pglite.data`

Windows 配置显式关闭了 `signAndEditExecutable`，便于在没有代码签名工具链的环境中完成本地打包；因此生成的安装包未签名，首次运行时可能出现系统安全提示。

### 版本号体系与 GitHub Release 发布

本仓库遵循 **SemVer 2.0**（以 `package.json` 的 `version` 为唯一真源）：

- `0.x.y`：公开演进期（当前起点 `0.1.0`），`y` 为缺陷修复与细节优化，`x` 为新功能里程碑，`-beta.N` / `-rc.N` 为预发布版本；
- `1.0.0`：跨平台体验与 `.daydock.zip` 契约完全稳定后的正式版。

GitHub Actions 拆分为两条工作流：

- **日常 CI**（`.github/workflows/ci.yml`）：每次 `push main` 或 PR 仅运行 `typecheck`、`lint`、`test` 与 `build`，**不会**自动打 Release；
- **桌面发版**（`.github/workflows/release.yml`）：
  - 手动触发（`workflow_dispatch`）：并行构建 Windows / macOS（`arm64` + `x64`）/ Linux 安装包并上传为 Workflow Artifact 供验包，**不创建 Release**；
  - 标签触发（推送 `v*.*.*`）：校验 tag 与 `package.json` 版本号严格一致并跑通测试门禁，三平台构建完成后自动生成 `SHA256SUMS.txt` 并写入 **Draft Release**，确认无误后手动发布：

```bash
# 示例：发布 v0.1.0
git tag v0.1.0
git push origin main --tags
```

---

## 数据、日志与迁移

### 数据目录

- **打包运行**：默认使用操作系统标准本地数据目录（Windows `%LOCALAPPDATA%\DayDock`、macOS `~/Library/Application Support/DayDock`、Linux `~/.local/share/daydock`），与命令行模式保持一致。
- **桌面开发**：默认使用仓库下 `data/`。
- 可通过环境变量 `DAYDOCK_DATA_DIR` 显式指定固定路径。
- 设置页的「本地 MCP 接入」展示当前数据目录；在 Electron 中可直接点击 **打开目录**。
- Electron 运行日志写入 `DAYDOCK_DATA_DIR/desktop.log`。

### `.daydock.zip` 跨版本迁移

在「设置 → 迁移与导出中心」导出/导入 `.daydock.zip`。该格式：

- 覆盖 19 张业务表及相关本地资产；
- 严格排除会话、凭据、审计与导入运维表；
- 支持冲突处理、断点状态机与 Owner ID 重映射；
- 不承诺静默覆盖，危险操作会要求明确确认。

迁移前请同时备份 **当前应用版本** 与整个数据目录。格式的兼容规则、字段范围与限制以
[跨版本无损迁移契约](docs/portability-contract.md) 为准。

---

## 本地 MCP 接入

1. 启动桌面版或 `pnpm dev`；
2. 打开「设置 → 本地 MCP 接入」；
3. 复制面板生成的 `mcpServers` 配置到 Cursor、Claude Code、Windsurf 等支持 stdio MCP 的桌面客户端；
4. 打包版会展示应用内置的 `mcp-stdio.cjs` 绝对路径，开发版展示 `pnpm mcp:stdio`。

本地 MCP 的安全边界：

- 不暴露公网 HTTP MCP 端点，也不依赖远程账号系统；
- Web 运行时优先通过已鉴权的 `127.0.0.1` 回环桥接执行；Web 未启动时以单次独占锁打开 PGlite，完成后立即释放；
- `ingest_local_file` 默认关闭，必须显式配置 `LOCAL_INGEST_ALLOWED_DIRS`，并在访问文件系统前拦截 UNC、设备路径、ADS、符号链接与危险扩展名。

---

## 开发与验收命令

```bash
pnpm dev              # Next.js 16 本地 Web 开发服务器
pnpm desktop:dev      # 桌面开发模式（Next dev + Electron）
pnpm build            # Next.js standalone 生产构建
pnpm desktop:prepare  # 编译 Electron/MCP 并组装 standalone
pnpm desktop:start    # 生产模式启动桌面应用
pnpm desktop:pack     # 生成未压缩桌面目录
pnpm desktop:dist     # 生成平台安装包
pnpm typecheck        # TypeScript 严格类型检查
pnpm lint             # ESLint 规则检查
pnpm test             # Vitest 集成测试
pnpm test:e2e         # Playwright E2E 与 WCAG 2.2 AA 无障碍检查
pnpm verify:bridge    # PGlite 所有权锁与 stdio MCP 桥接验证
pnpm db:generate      # 生成 Drizzle SQL 迁移
pnpm db:migrate       # 执行 PGlite 数据库迁移
pnpm mcp:stdio        # 从源码启动本地 stdio MCP
```

---

## 项目结构

```text
electron/                 # Electron 主进程、preload、standalone 停机包装器与图标
scripts/                  # 图标生成、桌面构建/开发、MCP stdio、迁移与桥接验证
src/app/                  # Next.js App Router 页面与 API
src/components/           # 工作台 UI 与设置面板
src/db/                   # Drizzle 客户端、PGlite 锁与桥接
src/modules/              # 档案、简历、录音、备考、MCP、迁移等领域逻辑
drizzle/                  # PostgreSQL 16 SQL 迁移
docs/                     # 架构、迁移契约与 ADR
tests/                    # Vitest 与 Playwright 测试
dist-electron/            # 构建产物（忽略）
release/                  # 安装包与解包产物（忽略）
```

---

## 安全与隐私

- 所有业务数据默认留在本机；仓库禁止提交真实个人信息、密钥、连接串或本机私有路径。
- 主窗口启用 `contextIsolation`、`sandbox` 并关闭 `nodeIntegration`；渲染进程仅能调用白名单 IPC。
- 主进程拦截跨源导航；同源打印页与快照预览可在受同等保护的子窗口中打开，外部 `http(s)` 链接交给系统浏览器。
- 本地服务只监听 `127.0.0.1` 的随机空闲端口，不暴露到局域网。
- 上传资产执行 MIME/魔数校验；简历自定义 CSS 经 `css-tree` AST 白名单净化；系统不执行用户提交的 JS/Python 脚本。

---

## 延伸文档

- [跨版本无损迁移契约（`.daydock.zip`）](docs/portability-contract.md)
- [系统架构、数据模型与安全设计参考](docs/architecture.md)
- [工程规范与 Agent 协作指南](AGENTS.md)
