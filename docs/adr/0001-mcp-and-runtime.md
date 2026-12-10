# ADR 0001：桌面版 MCP 协议、Electron Standalone 打包与 PGlite 运行时策略

- **状态**：已采纳并完成全链路真机验证（2026-12-10 拆分独立桌面仓后更新）
- **日期**：2026-12-10

---

## 背景

DayDock 原先采用单仓库双模式架构；随着产品定位分化，现已拆分为两个独立仓库：

1. **`daydock-desktop`（本仓，开源本地桌面版）**：面向个人求职者的免配置桌面软件（Windows / macOS / Linux），基于 Electron + Next.js standalone + PGlite + Local FS + 本地 `stdio` MCP。
2. **闭源云端版（独立私有仓）**：负责多用户云端托管、Neon Postgres、Cloudflare R2 与 Remote HTTP MCP / OAuth 2.1。两个版本通过 [docs/portability-contract.md](../portability-contract.md) 定义的 `.daydock.zip` 保持数据 100% 双向互通。

本 ADR 记录 `daydock-desktop` 的核心运行时与打包决策。

---

## 核心架构决策

### 1. 本地 MCP 传输与免 Node 打包策略
- 锁定 `@modelcontextprotocol/sdk` 至 **v1.32.x** 主线，与 Zod v4 对齐。
- 本仓仅暴露本地 **`stdio` MCP**（不暴露公网 HTTP MCP 或 OAuth 2.1 端点），共享 `src/modules/mcp/registry.ts`（30 个业务工具）与 `src/modules/mcp/resources.ts`（PDF Resources）。
- `scripts/build-electron.mjs` 将 `scripts/mcp-stdio.ts` 编译为单文件并组装到 `.next/standalone/mcp-stdio.cjs`（打包阶段由 `scripts/electron-after-pack.cjs` 实体化复制到 `resources/standalone/mcp-stdio.cjs`），由应用内置 Node 运行时（`ELECTRON_RUN_AS_NODE=1`）直接执行，使最终用户无需在本机安装 Node.js 或 `pnpm` 即可接入 Cursor、Claude Code、Antigravity、Windsurf 等 AI 客户端。
- `src/db/client.ts` 中的 `getMigrationsFolder()` 按 `DAYDOCK_MIGRATIONS_DIR` → `__dirname/drizzle` → `process.cwd()/drizzle` 顺序解析迁移目录，确保外部 MCP 客户端从任意工作目录拉起 `mcp-stdio.cjs` 并在 GUI 关闭时独立打开 PGlite 均能精准命中 `drizzle/`。

### 2. PostgreSQL 16 通用子集与 PGlite 跨进程所有权
- 所有 Drizzle Schema 与查询严格限定在 **PostgreSQL 16 通用子集**，主键 UUID 在应用层经 `crypto.randomUUID()` 生成；保留全部 28 张表定义与 `drizzle/` 初始迁移，以确保与 `.daydock.zip` 跨版本迁移契约无缝兼容。
- `next.config.ts` 声明 `output: 'standalone'` 与 `serverExternalPackages: ['@electric-sql/pglite', 'archiver', 'unpdf', 'css-tree']`，确保 WASM 与外部依赖由 Node.js 直接按路径加载。
- PGlite 严格惰性挂载在 `globalThis.__daydockDbPromise`，读库页面统一声明 `export const dynamic = 'force-dynamic'`。
- 通过原子锁目录 `DAYDOCK_DATA_DIR/.pglite.owner.lock`（含心跳 mtime 与过期/死进程接管）配合原子写入的 `.runtime-bridge.json`，确保桌面窗口与多个并发 `stdio` MCP 进程不发生 PGlite 文件锁冲突。

### 3. Electron Standalone 托管、优雅停机与 `afterPack` 实体化打包
- **复用内置 Node**：主进程通过 `child_process.fork` + `ELECTRON_RUN_AS_NODE=1` 启动 `resources/standalone/standalone-entry.cjs`，绑定 `127.0.0.1` 随机空闲端口并轮询 `/api/health`，避免额外打包 `node.exe`。
- **跨平台优雅停机**：`electron/standalone-entry.cjs` 在加载 `server.js` 前设置 `NEXT_MANUAL_SIG_HANDLE=1`（防止 Next.js 默认 SIGTERM `143` 退出打断关库），收到主进程 IPC `{ type: 'daydock:shutdown' }` 后主动触发 `SIGTERM` 让 `closeDb()` 完成 PGlite 落盘并释放锁与桥接文件（子进程兜底 7000ms，主进程等待上限 8000ms）。
- **`afterPack` 替代 `extraResources`**：因为 `electron-builder` 的 `createFilter` 会默认丢弃根级 `node_modules` 且复制 pnpm Junction 时会保留构建机绝对路径，故在 `electron-builder.yml` 中从 `app.asar` 排除 `!node_modules/**`，改由 `scripts/electron-after-pack.cjs` 将 `.next/standalone` 及其 pnpm 兄弟依赖完整实体化复制到 `resources/standalone` 并硬校验零符号链接/Junction。

---

## 落地验收结果

- `pnpm typecheck`、`pnpm lint`、`pnpm test`（76/76）与 `pnpm desktop:prepare` 全绿通过。
- `pnpm desktop:pack` / `pnpm desktop:dist` 实测：`app.asar` 仅 77.7 KB，`resources/standalone` 约 90 MiB 且 0 symlink/Junction；Windows NSIS 安装包成功生成。
- 真机独立运行打包后的 `DayDock.exe` 与外部目录拉起内嵌 `mcp-stdio.cjs` 均验证通过，退出码为 `0` 且锁与桥接文件完全释放。
