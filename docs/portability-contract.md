# DayDock 跨版本无损迁移契约（`.daydock.zip`）

本文件是 **`daydock-desktop`（开源本地桌面版）** 与 **`DayDock-Cloud`（闭源云端多用户版，https://dock.daybreaker.cn）** 之间唯一的强数据契约。

无论两个仓库的运行时形态、认证体系、存储驱动或界面功能如何演进，只要双方严格遵守本契约，用户就可以在「本地桌面版 ↔ 云端 SaaS 版」之间**随时无损双向迁移数据，零厂商锁定**。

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
- 以及 `DayDock-Cloud` 后续新增的 Better Auth 表、订阅/配额表、邀请码表与后台管理表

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
- 导入时**强制将全部记录的 `userId` 重映射为当前目标登录用户 `ctx.userId`**，并检测是否存在跨租户主键碰撞（云端多用户模式下发现其他租户已占用同一 UUID 时必须返回 `409 CROSS_TENANT_ID_CONFLICT` 拒绝导入）。
- 合并导入模式遇同 ID 冲突时必须显式决策（`skip | overwrite`），绝不静默按时间戳覆盖；清空覆盖模式必须经过显式二次确认。

---

## 4. 双仓同步与验收规范

### 4.1 文件与文档同步矩阵

| 类别 | 具体路径 | 是否跨仓同步 | 说明 |
| :--- | :--- | :---: | :--- |
| **强数据契约** | `docs/portability-contract.md` | **必须同步（保持一致）** | 双仓唯一强契约，改表字段或导出格式前先同步 |
| **核心业务 Schema** | `src/db/schema.ts`（19 张业务表）、`drizzle/` | **必须同步（业务表）** | 保持 PG 16 通用子集；云端未来新增的 Better Auth / 配额 / 计费表归属云端独有且严禁进入 `.daydock.zip` |
| **公共领域与 UI** | `src/modules/{profile,resumes,applications,recordings,prep,portability}/`、`src/modules/mcp/registry.ts`、通用工作台页面与组件 | **按需单向同步** | 通常在 `daydock-desktop` 开发完成后，按 commit diff 同步至 `DayDock-Cloud` |
| **各自独立（严禁同步）** | 桌面：`electron/`、`electron-builder.yml`、`scripts/*-electron*`、`src/db/pglite-lock.ts`、`src/modules/mcp/local-ingest.ts`、`.github/workflows/release.yml`<br>云端：`src/modules/storage/r2.ts`、`src/modules/oauth/`、`src/app/api/mcp/`、`src/app/login/`、`docs/backlog.md`、未来 Better Auth / RLS / 配额代码 | **严禁同步** | 两个仓库的运行时、鉴权、存储与打包边界彻底隔离 |
| **仓专属文档** | `README.md`、`AGENTS.md`、`docs/architecture.md`、`docs/adr/` | **各自独立维护** | 分别准确描述桌面版与云端版的真实架构与使用方式 |

### 4.2 同步操作流程与验收门槛

当在 `daydock-desktop` 或 `DayDock-Cloud` 中修改领域逻辑、表字段或导入导出模块并准备跨仓同步时：

1. **先同步契约**：若改动涉及表字段、枚举值或归档结构，先同步本文件（`docs/portability-contract.md`）至另一仓库。
2. **明确同步边界**：跨仓同步仅迁移领域业务模块、Schema 变更与通用 UI，**严禁**把本地驱动（Electron/PGlite/Local FS/stdio）同步进云端仓，也**严禁**把云端驱动（Better Auth/single-admin/Neon/R2/OAuth/配额）同步进桌面仓。
3. **自动化验收门槛**：同步完成后必须在目标仓库跑通：
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm test`（确保 `.daydock.zip` 跨 Owner ID 导出 → 导入闭环测试全部通过）
   - `pnpm build`（验证目标仓生产构建零报错）
