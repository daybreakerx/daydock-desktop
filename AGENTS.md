# AGENTS.md — DayDock 桌面版工程规范与 Agent 协作指南

本仓库托管 **DayDock 开源本地桌面版（`daydock-desktop`）**：一个开源、数据资产自主、MCP 优先（MCP-first）的个人面试归档与备考工作台。采用精简 `pnpm workspace` 组织共享核心包与 Electron 桌面壳。

---

## 1. 开源与隐私红线

1. **公开仓库清洁**：严禁将真实个人信息、真实域名、账号 ID、数据库连接串、API Key、令牌或本机私有文件路径提交到受 Git 跟踪的文件。
2. **私有运维隔离**：个人备份、密钥与本机专属记录放在 `.local/`（已忽略）或仓库外目录 / 环境变量中。
3. **双层隐私防线**：
   - 内置 `.githooks/pre-commit` 与 `.githooks/pre-push`，统一调用 `scripts/privacy-guard.mjs`，并在 CI 中运行 `pnpm privacy:check`。
   - 公开脚本只保留通用结构规则；个人敏感词表放在仓库外 `~/.config/daydock/privacy-denylist.json`（或通过 `DAYDOCK_PRIVACY_RULES` / `.local/privacy-denylist.json` 注入）。
4. **仅使用合成测试数据**：测试夹具与示例统一使用合成占位符（`Acme Corp`、`owner@example.com`、`https://example.test`）。
5. **构建产物不入库**：`dist-electron/`、`release/` 与 `.next/` 严禁提交。

---

## 2. 产品定位与技术架构

DayDock 是**纯本地、单用户、零 Docker** 的桌面应用：

- **Electron 桌面壳**（`apps/desktop/electron/`）：单实例锁、主窗口、系统托盘、白名单 IPC、安全导航守卫，以及本地 Next.js standalone 子进程生命周期管理。
- **Next.js 16 standalone**（`apps/desktop/`）：App Router + React 19 + TypeScript + Tailwind CSS v4，由 Electron 在 `127.0.0.1` 随机空闲端口托管。
- **PGlite（嵌入式 PostgreSQL 16）**：数据保存在 `DAYDOCK_DATA_DIR/pglite`，执行 `apps/desktop/drizzle/` 迁移。
- **Local FS**：简历 PDF、录音与附件保存在 `DAYDOCK_DATA_DIR/storage`。
- **本地 `stdio` MCP**：`@modelcontextprotocol/sdk` 提供本地 AI 客户端集成；Web 运行时持有 PGlite 所有权锁并发布回环桥接，Web 未启动时 MCP 独占锁直连数据库。

```text
packages/
├── core/               # @daydock/core：PG 16 Schema、领域服务、MCP 注册表/资源、.daydock.zip 迁移引擎与共享 API 处理器
└── ui/                 # @daydock/ui：共享设计系统、AppShell 与工作台组件
apps/desktop/
├── electron/           # 主进程、preload、standalone-entry.cjs 与图标资产
├── scripts/            # build-electron、dev-electron、electron-after-pack、mcp-stdio、migrate、verify-runtime-bridge
├── src/
│   ├── config/         # 本地环境变量与数据目录解析
│   ├── db/             # PGlite 客户端、跨进程锁与回环桥接
│   ├── runtime/        # 注册桌面 CoreRuntimeProvider 与页面 Actor
│   ├── modules/        # 本地 Owner、Local FS 适配器、local-ingest 白名单导入
│   ├── components/     # 桌面专属设置面板
│   └── app/            # Next.js App Router 页面、共享 API 薄壳与本地专属端点
├── drizzle/            # PostgreSQL 16 SQL 迁移
└── tests/              # Vitest 集成测试、privacy-guard 测试与 Playwright E2E
scripts/                # privacy-guard.mjs、install-git-hooks.mjs
docs/                   # portability-contract.md、architecture.md、adr/
```

---

## 3. 硬性工程不变量

- **PostgreSQL 16 通用子集**：严禁使用 PG 17/18 独占语法；主键 UUID 由 `crypto.randomUUID()` 生成；通过 `pnpm db:generate` 生成迁移至 `apps/desktop/drizzle/`。
- **PGlite 单所有权与优雅停机**：PGlite 惰性挂载于 `globalThis.__daydockDbPromise`；保留 `standalone-entry.cjs` 的 `NEXT_MANUAL_SIG_HANDLE=1` 与 IPC → `SIGTERM` → `closeDb()` 握手（7000ms / 8000ms 超时）。
- **构建资产完整性**：`electron-builder.yml` 通过 `afterPack: scripts/electron-after-pack.cjs` 实体化复制 `.next/standalone` 并校验零符号链接/Junction、`server.js`、`standalone-entry.cjs`、`mcp-stdio.cjs`、`drizzle/`、`.next/static` 与 PGlite WASM/data。
- **本地存储与 `ingest_local_file` 安全**：上传采用 staging → 校验（大小/MIME/魔数/禁用 SVG 与 HTML）→ 原子转正；`ingest_local_file` 默认关闭，仅在配置 `LOCAL_INGEST_ALLOWED_DIRS` 时开启并拦截 UNC/设备路径/ADS/保留名/`DAYDOCK_DATA_DIR`。
- **简历沙箱与无损迁移**：零脚本执行；Scoped CSS 经 `css-tree` 白名单 AST 净化并限制 `.resume-page` 作用域；`resume_snapshots` 不可原地修改；`.daydock.zip` 覆盖 19 张业务表并经 Range 预检与 CRC-32/Zip Slip 校验；深色模式 A4 预览画布锁定纯白 `#ffffff`。

---

## 4. 常用开发与验收命令

```bash
pnpm install          # 安装依赖（含 Electron 二进制）
pnpm dev              # 启动本地 Web 开发服务
pnpm desktop:dev      # Next dev + Electron 桌面联调
pnpm build            # Next.js standalone 生产构建
pnpm desktop:prepare  # 构建并组装 Electron / standalone / MCP 资产
pnpm desktop:start    # 生产模式启动桌面应用
pnpm desktop:pack     # 生成未压缩桌面目录到 apps/desktop/release/
pnpm desktop:dist     # 生成平台安装包
pnpm typecheck        # 全工作区 TypeScript 严格检查
pnpm lint             # ESLint 检查
pnpm privacy:check    # 全量扫描密钥与隐私泄露
pnpm test             # Vitest 集成测试
pnpm test:e2e         # Playwright E2E 与 WCAG 2.2 AA 门禁
pnpm verify:bridge    # PGlite 所有权锁与 stdio MCP 并发桥接验证
pnpm db:generate      # 生成 Drizzle PostgreSQL 16 SQL 迁移
pnpm db:migrate       # 执行本地数据库迁移
pnpm mcp:stdio        # 以源码方式启动本地 stdio MCP
```
