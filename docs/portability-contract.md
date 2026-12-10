# DayDock 跨版本无损迁移契约（`.daydock.zip`）

本文件是 **`daydock-desktop`（开源本地桌面版）** 与 **DayDock 云端版（独立云端仓库，当前支持单管理员云端部署并演进向多用户模式）** 之间唯一的强数据契约。

两个仓库为**完全平等、独立演进的双产品仓**（无主从或先后之分）。无论各自运行时形态、认证体系、存储驱动或界面功能如何演进，只要双方严格遵守本契约，用户就可以在「本地桌面版 ↔ 云端版」之间**随时无损双向迁移数据，零厂商锁定**。

---

## 1. 归档命名与版本标识

- **完整无损迁移包**：`DayDock-Backup-YYYYMMDD.daydock.zip`
- **仅元数据备份（不可用于全量恢复）**：`DayDock-Backup-YYYYMMDD.metadata-only.daydock.zip`
- **人类可读离线归档（不纳入本导入契约）**：`DayDock-Archive-YYYYMMDD.zip`
- **协议版本**：
  - `SNAPSHOT_FORMAT_VERSION = 1`
  - `manifest.json` 必须包含 `formatVersion`、`minReaderVersion`、`appVersion`、`sourceUserId`、`exportedAt`、`counts`、`assets`（以及可选 `metadataOnly`）。
  - 向后兼容演进规则：
    - **新增可选字段**（带默认值）：保持 `formatVersion = 1`，`minReaderVersion = 1`。
    - **破坏性表结构或必填语义变更**：必须先同步更新双仓的本契约文档并升级 `formatVersion` 与对应迁移适配逻辑，严禁单仓静默破坏。

---

## 2. 压缩包结构与安全限制

```text
DayDock-Backup-YYYYMMDD.daydock.zip
├── manifest.json          # 版本、计数、资产 SHA-256 与归档路径清单
├── data.json              # 19 张业务表的完整结构化快照（单 REPEATABLE READ 事务抓取）
└── assets/                # 与 manifest.assets[].archivePath 一一对应的二进制原件（STORE 模式）
```

### 强制安全不变量（双仓一致）
- 严禁包含加密 ZIP 条目、符号链接、绝对路径、`..`（Zip Slip）或 Windows 保留文件名。
- 严格受限于 `src/modules/portability/zip-range.ts` 中的中央目录条目数、单资产字节数、总解压体积、压缩比（Zip Bomb 防护）与 CRC-32 校验。
- 导入资产写入永久存储前，必须统一执行 MIME 白名单、SVG/HTML 禁用与 `file-type` 魔数验真（`verifyMagicBytes`）。
- 导入简历主题与简历时，必须重新执行 `css-tree` Scoped CSS 净化与安全 `htmlSnapshot` 重渲染，绝不信任包内预渲染 HTML。

---

## 3. 覆盖表与严格排除表

### 3.1 必须严格排除的表（严禁进入 `.daydock.zip`）
任何认证、凭据、多租户计费、审计与运维表都**绝不允许**出现在迁移包中：
- `users`、`sessions`、`mcp_tokens`
- `oauth_clients`、`oauth_authorization_codes`、`oauth_tokens`
- `mcp_idempotency_keys`、`audit_logs`、`import_sessions`
- 以及云端版后续新增的第三方认证表、订阅/配额表、邀请码表与后台管理表

### 3.2 必须完整覆盖的 19 张核心业务表（按父 → 子外键依赖顺序）
1. `file_assets`
2. `user_profiles`
3. `ai_context_notes`
4. `resume_themes`
5. `resumes`
6. `companies`
7. `applications`
8. `application_status_events`
9. `resume_snapshots`
10. `resume_snapshot_artifacts`
11. `communications`
12. `communication_assets`
13. `assessments`
14. `assessment_assets`
15. `interviews`
16. `recordings`
17. `prep_materials`
18. `question_bank`
19. `question_occurrences`

### 3.3 允许的资产类别（`ASSET_CATEGORIES`）
- `recording`
- `resume_pdf`
- `snapshot_pdf`
- `profile_photo`
- `comm_attachment`
- `assessment_attachment`

### 3.4 跨账户与跨环境语义
- 导出时保留源用户的业务记录 ID（UUID）并在 `manifest.sourceUserId` 记录源用户 ID。
- 导入时**强制将全部记录的 `userId` 重映射为当前目标操作用户 `ctx.userId`**，并检测是否存在跨租户主键碰撞（若目标库中其他租户已占用同一 UUID，必须返回 `409 CROSS_TENANT_ID_CONFLICT` 拒绝导入）。
- 合并导入模式遇同 ID 冲突时必须显式决策（`skip | overwrite`），绝不静默按时间戳覆盖；清空覆盖模式必须经过显式二次确认。

---

## 4. 双仓同步与验收规范

### 4.1 跨仓同步分类矩阵

| 类别 | 具体路径 / 范围 | 同步策略 | 说明 |
| :--- | :--- | :---: | :--- |
| **强数据契约** | `docs/portability-contract.md` | **必须保持完全一致** | 双仓唯一强契约，改表字段或导出格式前先同步 |
| **19 张业务表 Schema** | `src/db/schema.ts`（仅 19 张业务表定义） | **仅同步表定义；各自独立生成迁移** | 严格限定在 PostgreSQL 16 通用子集；**严禁直接复制对方的 `drizzle/` 目录或 `_journal.json`**，双方改完表定义后须在各自仓库独立运行 `pnpm db:generate` |
| **公共领域、基础库与 UI** | `src/modules/{profile,resumes,applications,recordings,prep,portability,audit}/`、`src/modules/storage/{keys.ts,assets.ts}`、`src/modules/mcp/{registry.ts,idempotency.ts}`、`src/lib/*`、公共业务 API 路由与通用工作台页面/组件 | **按需双向同步** | 双仓平等独立开发，任意一仓完成公共功能、Bug 修复或 UI 迭代后，均可按 commit diff 同步至另一仓 |
| **含环境差异的共享模块** | `src/modules/mcp/resources.ts`、`src/app/api/assets/[id]/stream/route.ts`、`tests/phase0.test.ts`–`phase4.test.ts` | **同步核心逻辑，保留各仓适配** | 例如云端 PDF MCP Resource 限制 ≤ 3 MB 且资产流式路由走对象存储 302 跳转，桌面版直出本地文件流；测试套件各自适配本仓鉴权与存储驱动 |
| **运行时/部署独有代码与文档** | 桌面独有（Electron 壳、打包脚本、PGlite 锁/桥接、本地 `stdio` MCP、本地白名单导入）<br>云端独有（云端认证/OAuth/Remote HTTP MCP、对象存储与托管 Postgres 驱动、配额/RLS/管理后台与部署配置）<br>各仓专属文档（`README.md`、`AGENTS.md`、`docs/architecture.md`、`docs/adr/`） | **严禁跨仓同步** | 具体文件路径清单见各自仓库的 `AGENTS.md` |

### 4.2 同步操作流程与验收门槛

当在任意一仓修改公共领域逻辑、19 张业务表字段或导入导出模块并准备同步至另一仓时：

1. **先同步契约**：若改动涉及表字段、枚举值或归档结构，先同步本文件（`docs/portability-contract.md`）至另一仓库。
2. **业务 Schema 独立生迁移**：仅移植 `src/db/schema.ts` 中 19 张核心业务表的变更，再在目标仓库独立执行 `pnpm db:generate`，绝不直接覆盖目标仓的 `drizzle/` 迁移历史。
3. **严守运行时边界**：跨仓同步绝不把桌面专属运行时（Electron/PGlite 锁/Local FS/stdio）带入云端仓，也绝不把云端专属运行时（云端认证/Neon/R2/OAuth/Remote MCP/配额/RLS）带入桌面仓。
4. **自动化验收门槛**：同步完成后必须在目标仓库跑通：
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm test`（确保 `.daydock.zip` 跨 Owner ID 导出 → 导入闭环测试全部通过）
   - `pnpm build`（验证目标仓生产构建零报错）
