# DayDock

**本地优先、数据完全自主、原生支持 AI 助手（MCP）的个人面试归档与备考桌面工作台。**

把每一次求职投递、岗位 JD、不可变简历版本、HR 沟通、笔试测评、多轮面试复盘、现场录音与逐字稿、备考笔记和个人面试题库，都稳稳收进你电脑里的同一个软件——**零账号、零订阅、零联网依赖**，同时能让你常用的 AI 工具直接读懂你的真实履历与面经，做真正量身定制的面试准备。

---

## 为什么做 DayDock？

求职季里，资料往往散落得一团糟：简历改了十几版忘了投 A 公司时用的哪一版；面试录音躺在手机里、复盘写在备忘录里、JD 截完图就找不到；想让 AI 帮自己做模拟面试或复盘，又不得不一遍遍粘贴经历，或者把高度敏感的薪资预期、项目细节传给不透明的第三方云服务。

**DayDock 就是为解决这些问题而生的开源本地桌面软件：**

- **双击安装、数据 100% 留在本机**：内置本地数据库与文件存储，无需注册账号、无需配置 Docker 或服务器，断网也能完整使用。
- **求职全流程一站式归档**：公司档案、投递看板与表格视图、岗位 JD、状态流转时间线、沟通记录与附件、笔试测评、多轮面试复盘，脉络一目了然。
- **投递简历「不可变快照」**：支持 Markdown 实时双栏 A4 排版与自定义主题，也支持直接上传自备 PDF（自动提取正文供检索）。投递时一键冻结当下简历快照——后续无论你怎么修改甚至删除母版简历，历史投递记录与实际投递的 PDF 始终保持原样。
- **面试录音与逐字稿闭环**：原声录音本地保存并支持拖拽回听，逐字稿按分段管理，方便对照复盘每一轮追问。
- **备考资料与个人面试题库**：按岗位、公司或通用主题沉淀备考文档（保留修订历史），在全局题库中折叠答案刷题、标记掌握度，并自动统计高频题目在不同公司面试中的出现溯源。
- **开箱接入本地 AI 助手（MCP）**：内置标准 `stdio` MCP 服务，一行配置即可接入 **Cursor、Claude Code、Antigravity、Windsurf** 等桌面 AI 客户端——无需在电脑上额外安装 Node.js 或命令行工具，AI 就能读取你的真实简历、JD、录音逐字稿，帮你准备针对性问题、整理面经并写入题库。
- **真正的数据主权，零锁定**：
  - **无损迁移包（`.daydock.zip`）**：完整打包全部业务数据与文件，支持换电脑恢复，也与云端版保持格式互通；
  - **人类可读归档（`DayDock-Archive-YYYYMMDD.zip`）**：导出结构清晰的中文文件夹（Markdown + 离线 HTML + PDF 原件），即使以后不用 DayDock，也能用任意编辑器和浏览器永久阅读。

---

## 下载与安装

前往本仓库的 **[GitHub Releases](../../releases)** 页面下载对应系统的安装包：

| 操作系统 | 安装包文件 | 安装方式 |
| :--- | :--- | :--- |
| **Windows (x64)** | `DayDock-<版本>-win-x64-setup.exe` | 双击运行安装向导，支持自定义安装目录 |
| **macOS (Apple Silicon / M 芯片)** | `DayDock-<版本>-mac-arm64.dmg` | 打开 DMG，将 `DayDock` 拖入「应用程序」 |
| **macOS (Intel)** | `DayDock-<版本>-mac-x64.dmg` | 打开 DMG，将 `DayDock` 拖入「应用程序」 |
| **Linux (x64)** | `DayDock-<版本>-linux-x64.AppImage` | 执行 `chmod +x DayDock-*.AppImage` 后双击或命令行运行 |

> **首次打开提示（未签名开源构建）**
> 本项目为免费开源软件，尚未购买商业代码签名证书，首次运行时操作系统可能会弹出安全提醒：
> - **Windows**：如遇 Windows SmartScreen 蓝色提示，点击 **「更多信息」→「仍要运行」** 即可。
> - **macOS**：如提示“无法验证开发者”或“已损坏”，将应用拖入 `/Applications` 后，在终端执行一次：
>   ```bash
>   xattr -cr /Applications/DayDock.app
>   ```
> - 每次下载后，可使用 Release 附带的 `SHA256SUMS.txt` 核对文件完整性。

---

## 3 步快速上手

1. **建立你的求职档案**：打开 DayDock 后，先在「个人资料」和「简历中心」录入一份 Markdown 简历（或直接上传现有 PDF 简历）。
2. **记录每一次投递与面试**：在「投递记录」中新建公司与岗位，绑定简历快照；面试结束后上传录音、整理 Q&A 复盘，把好题一键沉淀进「面试题库」。
3. **接入你的桌面 AI 助手（可选）**：
   - 进入左下角 **「设置 → 本地 MCP 接入」**；
   - 点击 **「复制配置」**；
   - 将复制的 `mcpServers` JSON 粘贴到 Cursor、Claude Code、Antigravity 或 Windsurf 的 MCP 配置文件中并重启客户端即可。
   - **无论 DayDock 窗口是否打开都能稳定使用**：窗口打开时自动通过本机桥接协同，窗口关闭时也会自动按需安全读写本地数据库。

---

## 数据存放、备份与隐私安全

### 你的数据存在哪里？
所有数据库记录、简历 PDF 与面试录音全部仅存储在你本机的标准应用数据目录中（可在软件内「设置 → 本地 MCP 接入」点击 **打开目录** 直接查看）：

- **Windows**：`%LOCALAPPDATA%\DayDock`
- **macOS**：`~/Library/Application Support/DayDock`
- **Linux**：`~/.local/share/daydock`

> 高级用户也可以通过环境变量 `DAYDOCK_DATA_DIR` 指定自定义数据目录。

### 如何备份或跨设备迁移？
在软件内打开 **「设置 → 迁移与导出中心」**：
- **换电脑 / 版本升级前备份**：导出 **`.daydock.zip` 系统无损迁移包**（包含全部 19 张业务表与媒体文件，导入时支持冲突逐项选择，绝不静默覆盖）。
- **长期离线留存 / 分享阅读**：导出 **`DayDock-Archive-YYYYMMDD.zip` 人类可读归档**（默认排除原始录音与高敏感背景笔记，按需手动勾选）。

### 隐私与安全边界
- **纯单机运行**：软件内置服务仅绑定本机回环地址（`127.0.0.1`），不向局域网或公网暴露端口，不上传任何遥测或个人数据。
- **AI 权限可控**：你可以在「个人资料 → AI 私密背景库」中自由决定哪些经历对 AI 可见（涉密细节与薪资预期默认隐藏）；AI 仅支持软归档，无法硬删除你的记录。
- **本地文件导入默认关闭**：AI 助手默认无法读取你磁盘上的任意文件；仅当你在系统环境变量或 MCP 客户端配置的 `env` 中显式指定 `LOCAL_INGEST_ALLOWED_DIRS` 白名单目录后，才允许导入该目录内的录音或 PDF（且自动禁止访问 DayDock 内部数据目录）。
- **简历沙箱安全**：拒绝上传可执行脚本或恶意伪装文件；自定义简历 CSS 经 AST 严格白名单净化，杜绝脚本注入。

---

## 从源码开发与打包（开发者指南）

如果你希望参与贡献、定制功能或自行构建安装包：

### 环境要求
- Node.js `>= 22`
- `pnpm` `>= 10`

### 常用命令

```bash
pnpm install          # 安装依赖（含 Electron 运行时二进制）
pnpm dev              # 仅启动 Next.js Web 开发服务器（http://localhost:3000）
pnpm desktop:dev      # 桌面开发模式（Next.js 热更新 + Electron 窗口）
pnpm desktop:prepare  # 构建 Next.js standalone、Electron 与内嵌 mcp-stdio.cjs
pnpm desktop:start    # 以生产模式在本机直接启动 Electron 桌面版
pnpm desktop:pack     # 输出未压缩桌面目录至 release/（用于快速验包）
pnpm desktop:dist     # 生成当前平台安装包（Windows NSIS / macOS DMG+ZIP / Linux AppImage）
pnpm typecheck        # TypeScript 严格类型检查
pnpm lint             # ESLint 代码规范检查
pnpm test             # Vitest 全量集成测试
pnpm test:e2e         # Playwright E2E 与 WCAG 2.2 AA 无障碍检查
```

### 版本号体系与自动化发版
本仓库遵循 **SemVer 2.0**，以 `package.json` 的 `version` 为唯一真源：
- **`0.x.y`**（公开演进期，当前起点 `0.1.0`）：`y` 为修复与细节优化，`x` 为重要功能更新，`-beta.N` / `-rc.N` 为预发布版；
- **`1.0.0`**：跨平台体验与 `.daydock.zip` 迁移契约完全稳定后的正式版。

GitHub Actions 拆分为两条流水线：
- **日常 CI**（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）：每次 `push main` 或 PR 仅运行 `typecheck`、`lint`、`test` 与 `build`，**不打 Release**；
- **桌面发版**（[`.github/workflows/release.yml`](.github/workflows/release.yml)）：
  - 手动触发（`workflow_dispatch`）：三平台试跑打包并上传 Artifact 验包，不建 Release；
  - 推送版本标签（如 `git tag v0.1.0 && git push origin v0.1.0`）：强校验 tag 与 `package.json` 版本号一致并跑通测试门禁，自动构建 Windows / macOS（`arm64` + `x64`）/ Linux 安装包与 `SHA256SUMS.txt`，统一写入 **Draft Release** 供确认后发布。

### 延伸技术文档
- [跨版本无损迁移契约（`.daydock.zip`）](docs/portability-contract.md)
- [系统架构、数据模型与安全设计参考](docs/architecture.md)
- [ADR 0001：MCP 协议、桌面运行时与 PGlite 策略](docs/adr/0001-mcp-and-runtime.md)
- [工程规范与 Agent 协作指南](AGENTS.md)
