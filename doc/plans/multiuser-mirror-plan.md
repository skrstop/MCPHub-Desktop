# 多用户体系镜像上游 · 分批实施计划

> 2026-11-29 起草。目标：桌面端已开放多用户体系（可关闭），需同步上游 mcphub-origin 全部用户体系能力；
> 多用户关闭时用户体系对外功能同步关闭（内部数据保留）；系统中没有 guest 用户，免登录就是 admin，只是不需要登录。
> 上游基线：a4c3574（AGENTS.md §4.4 第四十轮）。

## 目录

- [0. 功能总表（权威清单）](#0-功能总表全量核查后的权威清单)
- [1. 总原则](#1-总原则)
- [2. 阶段划分与进度](#2-阶段划分与进度)
  - [P1 数据归属基座](#p1-数据归属基座上游-1429--dataservice-语义)
  - [P2 密钥用户化 + 活动操作者](#p2-用户级-bearer-key--活动操作者)
  - [P3 账户与生态](#p3-oauth-归属--用户偏好--安全加固--其余)
  - [P4 UI/UX 镜像](#p4-uiux-镜像与用户体系无关可并行)
  - [P5 终验：50 轮串行全量测试](#p5-终验50-轮串行全量测试)
  - [P6 技能归属与分享（已完成）](#p6-技能归属与分享1608-镜像-已完成)
- [3. 验收口径](#3-验收口径每批通用)
- [4. 修改范围速查（按代码区域）](#4-修改范围速查按代码区域)
- [5. 进度记录规范（防中断）](#5-进度记录规范防中断)
- [6. 进度日志](#6-进度日志)
- [7. 已修复的前置 bug](#7-已修复的前置-bug本轮-2026-11-29)

## 进度总览

| 阶段 | 内容 | 状态 | 进度 | 预计涉及 |
|---|---|---|---|---|
| P1 | 数据归属基座（B1–B9） | ✅ 已完成 | 9/9 | DB v48、data_scope.rs、servers/groups 命令、分享 UI |
| P2 | 密钥用户化 + 活动操作者（C1–C8、D1） | ✅ 已完成 | 8/8 | DB v49、bearer_key 全链路、toolPolicies、activity_log |
| P3 | 账户与生态（A3–A6、C9–C11、D2–D3） | ✅ 已完成 | 10/10（P3-6 已于 2026-12-01 落地） | users 表、oauth_clients、credential_bindings、user_configs、principal_pool |
| P4 | UI/UX 镜像（5 项） | ✅ 已完成 | 5/5 | SkillsPage 发现安装、Server 表单、SettingsPage 布局 |
| P5 | 终验：50 轮串行全量测试 | ✅ 已完成 | 50/50（第 45 轮偶发失败已修复并归零重跑） | cargo test + vitest + tsc，串行 50 轮 |

> 状态图例：⬜ 未开始 ｜ 🔄 进行中 ｜ ✅ 已完成 ｜ ⏸️ 暂停

## 0. 功能总表（全量核查后的权威清单）

> 状态口径：✅ 已对齐 ｜ 🔧 待完善（已有基础）｜ ➕ 需新增 ｜ ⚖️ 待裁定 ｜ 🚫 裁定不镜像（记台账）

### A. 身份与账户

| # | 功能 | 上游行为 | 桌面现状 | 结论/批次 |
|---|---|---|---|---|
| A1 | 角色模型 | admin / user；免登录=不需要登录的 admin，无 guest 用户 | 相同 | ✅ |
| A2 | 可逆封禁 #1588 | suspendedAt（单调递增）+ sessionVersion 即时失效 | 已镜像（DB v46） | ✅ |
| A3 | 禁用用户 disabled | 与封禁并列的布尔；登录/会话双拦截 | 仅 suspended | ✅ 已实施（suspended 增强，2026-11-30）——不镜像冗余的 disabled，改为 **suspended 增强**——加可选 suspended_until（封禁截止时间，到点自动解封），UI 封禁时可选永久/7天/自定义（2026-11-30 确认） |
| A4 | 密码策略 | ≥8 位，字母+数字+特殊字符（注册/改密/建号强制） | 无强度校验 | ✅ 已实施（2026-11-30）|
| A5 | 默认密码检测 | admin123 登录时返回 isUsingDefaultPassword 提醒 | 登录响应已有该字段，需核查前端提醒链路 | ✅ 核查已有（LoginPage 提醒链路，2026-11-30）|
| A6 | 保留用户名 | system/admin/guest/root 硬名单 + 注册时动态扫描资源引用防抢占 | 仅 admin 改名锁 | ➕→✅ 已实施（2026-11-30）|
| A7 | 自助改密 | changePassword 验旧密码 | 已有 | ✅ |
| A8 | Passkey 登录 #1500 | WebAuthn | 无 | 🚫 不镜像（桌面本机登录价值低，2026-11-30 确认） |
| A9 | Better Auth SSO #1568 / forward-auth JWT | 外部 IdP 会话 | 无 | 🚫 桌面无 SSO 场景 |
| A10 | 登录/注册速率限制 | authAttemptRateLimiter 等 | 无 | 🚫 桌面本机 IPC 无暴露面 |

### B. 数据归属与可见性（核心）

| # | 功能 | 上游行为 | 桌面现状 | 结论/批次 |
|---|---|---|---|---|
| B1 | 服务器归属 | owner（创建者），admin 全见 | 全局共享 | ➕→✅ 已实施（2026-11-30）|
| B2 | 服务器可见性 #817/#1037 | private（默认）/group/public 三档 | 无 | ➕→✅ 已实施（存量迁移 owner=admin、visibility=public，2026-11-30） |
| B3 | 服务器分享 | sharedWithUsers + sharedWithUserGroups（#1429） | 无 | ➕→✅ 已实施（2026-11-30） |
| B4 | 分组归属+可见性+分享 | 与服务器完全同一套模型 | 全局共享 | ➕→✅ 已实施（2026-11-30）|
| B5 | 用户组 userGroups | User 上的字符串数组（非独立实体），admin 在用户表单维护；分享/key scopes 引用组名 | 无 | ➕→✅ 已实施（2026-11-30） |
| B6 | 归属过滤层 | DataService.filterData：admin 全见；user=owner OR public OR 被分享 | 无 | ➕→✅ 已实施（data_scope.rs，零开关特判，2026-11-30） |
| B7 | 写路径归属守卫 | config.read/manage = isAdmin-or-owner | 仅权限点 | ➕→✅ 已实施（权限点之外的第二道门，2026-11-30） |
| B8 | 用户删除级联清理 | 删 key/吊销 token+codes/删 approval/passkey/移出分享/删凭据绑定 | 需核查 delete_user | ✅ 已补齐（shared_with_users 级联移除，2026-11-30） |
| B9 | 最后管理员保护 | 不能禁用/降级/删除最后一个启用 admin；不能封禁/删除自己 | 已有 last-admin 守卫 | ✅ 已对齐（补「不能删除自己」，2026-11-30） |

### C. 密钥与调用面

| # | 功能 | 上游行为 | 桌面现状 | 结论/批次 |
|---|---|---|---|---|
| C1 | 用户级 Bearer Key #874 | kind=system/user；user key 属 owner，非 admin 只管自己的 | 全局 system key | ➕→✅ 已实施（2026-11-30）|
| C2 | key 过期时间 #1580 | expires_at，过期 fail-closed | 已有字段（is_expired） | ✅ 核查已有（鉴权链路已接入，2026-11-30） |
| C3 | key 隔离 last-used #1580 | last_used_at/last_used_by 隔离记录 | bearer_key_usage 表 | ✅ 核查已有（bearer_key_usage 表，2026-11-30）|
| C4 | key scopes #1470/#1413 | allowedGroups/allowedServers/excluded*；组改名同步（#1406） | 无 | ➕→✅ 已实施（2026-11-30）|
| C5 | scopes 全路由强制 #1510 | MCP 与 OpenAPI REST 路由同时生效；dashboard API 仅 system+all key | 需核查 | ✅ 核查已有（#1406/#1510 已实现，2026-11-30）|
| C6 | multiUser 关闭时个人 key | 对外鉴权一律拒绝（只认 system key），数据保留 | — | ➕→✅ 已实施（2026-11-30） |
| C7 | key 哈希存储 #1387 | SHA-256，明文列迁移后清空 | 明文存储 | 🚫 桌面单机 SQLite 威胁面不同 |
| C8 | 工具访问策略按用户/key #1399 | toolPolicies 五类选择器（username/keyId/groupId/serverId/tool），deny 优先，每次 tools/call 过滤 | 有 ToolPolicyPanel，需核查 username/keyId 维度 | ✅ 已激活（username 维度，2026-11-30）|
| C9 | OAuth Client 归属 | owner，非 admin 只管自己的 | 全局 | ➕→✅ 已实施（2026-11-30）|
| C10 | OAuth consent 记忆/撤销 #1461 | approvals 持久化 + 撤销端点 | 无 | ➕→✅ 已实施（2026-11-30） |
| C11 | 个人上游 OAuth #1503/#1546 | /servers/:name/oauth/personal | 无 | ➕→✅ 已实施（2026-12-01：DB v51 + principal_pool 按主体隔离连接） |

### D. 记录与偏好

| # | 功能 | 上游行为 | 桌面现状 | 结论/批次 |
|---|---|---|---|---|
| D1 | 活动日志操作者 | Activity.username（免登录记 admin） | activity_log 无操作者 | ➕→✅ 已实施（2026-11-30）|
| D2 | 用户偏好 user_configs | username 唯一，routing/additionalConfig（上游也是占位） | 无 | ➕→✅ 已实施（落库+命令+主题偏好，2026-11-30） |
| D3 | 用户凭据 Credential Binding | 按 username 隔离；/credentials=我的；admin 代管+掩码预览+跨服务器复制 | 无 | ➕→✅ 已实施（全链路+CredentialsSection UI，2026-11-30） |

### E. 权限模型

| # | 功能 | 上游行为 | 桌面现状 | 结论/批次 |
|---|---|---|---|---|
| E1 | 权限粒度 | 仅角色 + 数据归属（discover/invoke 走完整可见性模型） | 桌面自建权限点树 | ✅ 桌面超集，保留 |
| E2 | 权限点 × 归属两层 | 先角色/归属，再数据过滤 | 权限点已通（本轮修复） | ✅ 已实施（各批测试矩阵覆盖，2026-12-01） |
| E3 | 注册开关 | systemConfig.auth.allowRegistration（默认 false） | 桌面注册已禁用（固定 admin） | ✅（更严） |

## 1. 总原则

1. **开关联动（零特判）**：`routing.multiUser=false`（默认）时——
   - 登录钉死 admin（已实现）；用户管理页入口隐藏（已实现）；
   - **过滤层无需任何 multiUser 特判**：归属过滤只对非 admin 用户生效（admin/免登录恒全可见，
     这是过滤规则本身），而 multiUser 关闭时系统里只有 admin 和等效的免登录 admin——
     过滤自然放行全部，不存在「非 admin」这一状态；
   - **归属不改写**：用户级 bearer key / OAuth client / 服务器分组的 owner 保持原值不动。
     multiUser 关闭只是让非 admin 当前用不了（key/OAuth 失效不可用），绝不把归属改成 admin——
     否则重新开启多用户后归属已乱、无法恢复。admin 对全部数据仍有完全管理权（可代管/删除）。
2. **个人数据：保留但不对外**：bearer key 的 last-used/过期、用户偏好、活动日志「操作者」字段等
   内部数据**永不修改/清除**；但「对外功能面」随 multiUser 关闭——multiUser 关闭后个人 bearer key
   不再能用于 HTTP/MCP 端点鉴权（对外只认 system key），重新开启后原样恢复可用。
   即：数据跟着用户走（不删不改归属），功能跟着开关走。
3. **免登录身份口径**：系统中**没有 guest 用户**——免登录（skipAuth）就是 admin，只是不需要登录而已。
   数据全可见、全可管，其所有操作在活动日志/操作者记录中一律记为 admin。
4. **权限树保持桌面超集**：上游无权限树，桌面树形权限点继续作为多用户开启时的细粒度门控；
   数据归属（owner/visibility）与权限点是两层：先权限点（能不能进功能），再归属（能看到哪些数据）。
5. **每批交付物**：Rust 迁移+命令门控+前端显隐+六语言+changelog+测试，遵循 AGENTS.md 同步 SOP。
## 2. 分批计划

### P1 数据归属基座（上游 #1429 + dataService 语义）
0. **前置核查**：delete_user 的级联清理现状（上游删用户会级联删 key/吊销 token/移出分享），缺则随 P1 补齐。
> 已确认决策（2026-11-30）：照搬上游三档 visibility（默认 private）；**存量数据迁移时 owner='admin'、visibility='public'**（保持现网可见性不变，admin 后续可自行收紧）；
> **免登录（skipAuth）就是 admin，只是不需要登录**，与 admin 共用全部数据。
1. **DB v48**：servers 加 `owner`、`visibility`('public'|'private'|'group')、`shared_with_users`(JSON)、`shared_with_user_groups`(JSON)；groups 加 `owner`。
   迁移：存量行 owner='admin'、visibility='public'；新建默认 owner=创建者、visibility='private'（上游对齐）。
2. **后端过滤层**：新建 `services/data_scope.rs`——`visible_server_filter(user)` / `visible_group_filter(user)`；
   admin/免登录 → 全可见（规则本身，无开关特判）；非 admin（仅 multiUser 开启时存在）→ owner=self OR visibility=public OR shared_with_users 含 self OR shared_with_user_groups 含自己的组。
3. **命令接入**：list_servers/get_server/tools 等读路径走过滤；写路径（update/delete/install）要求 owner 或 admin（权限点 servers.manage 之外的第二道门）。
4. **分享 UI**：服务器/分组卡片加「分享」入口（选用户/选分组），admin 专属按钮（权限点 servers.manage）。
5. **前端**：列表自然收窄（后端过滤）；无新增权限点（归属是数据层）。

**详细修改点**：
- `src-tauri/src/db/migration.rs`：`migrate_v48`（4 列 servers + 1 列 groups + 存量回填 admin/public）
- `src-tauri/src/models/server.rs`：`ServerConfig` 加 `owner/visibility/shared_with_users/shared_with_user_groups`（serde camelCase，缺省兼容旧前端）
- `src-tauri/src/models/group.rs`：`Group`/`GroupPayload` 加 `owner/visibility/shared_*`
- `src-tauri/src/services/server_service.rs`：`map_row` 读新列；`create` 写 owner=当前用户、默认 private；`update` 归属守卫
- `src-tauri/src/services/group_service.rs`：同上
- `src-tauri/src/services/data_scope.rs`（新建）：`visible_servers()` / `visible_groups()` / `can_edit_server(user, cfg)` / `can_edit_group(...)`
- `src-tauri/src/commands/servers.rs` / `groups.rs`：list/search/get 读路径过滤；update/delete/toggle/install 写守卫
- `src-tauri/src/commands/users.rs`：`delete_user` 级联清理（B8）；last-admin/自我操作守卫对齐（B9）
- `frontend/src/components/ServerForm.tsx`（Add/Edit 共用）：可见性选择器 + 分享编辑（用户多选/组多选，admin 可见）
- `frontend/src/components/GroupCard.tsx` / `AddGroupForm.tsx` / `EditGroupForm.tsx`：同上
- `frontend/src/utils/tauriClient.ts`：新命令参数透传
- `locales/*.json` ×6：`servers.visibility.*`、`servers.share.*`
- 测试：Rust（data_scope 过滤矩阵、写守卫、迁移回填）、前端（表单显隐、列表收窄）

### P2 用户级 Bearer Key + 活动操作者
1. **DB v49**：bearer_keys 加 `kind`('system'|'user')、`owner`、`expires_at`、`last_used_at`、`last_used_by`、**scopes（allowedGroups/allowedServers/excludedGroups/excludedServers，#1470/#1413）**。~~key 哈希存储~~（裁定不镜像：桌面单机 SQLite 威胁面不同，记录台账）。
2. 命令：非 admin 只能 CRUD 自己的 user key；系统 key 仅 admin；HTTP 门禁逻辑保持「system+all 才能走 dashboard API」对齐上游；**scopes 在 MCP 与 OpenAPI REST 路由同时强制（#1510）**；组改名同步 key scopes（#1406）。
3. 过期校验：HTTP 中间件 + 命令入口检查 expires_at。**multiUser 关闭时个人 key 一律拒绝鉴权**（对外只认 system key），key 数据保留不动。
4. 活动日志：activity_log 加 `username`，写入点从 session 取操作者（免登录记 admin）；活动页详情显示操作者。
5. **工具访问策略核查（#1399）**：桌面 ToolPolicyPanel 是否支持 username/keyId 选择器维度，缺则补齐（deny 优先语义对齐）。
6. 前端：密钥分区显示 kind/owner/过期/scopes；用户只能看到自己的 user key（admin 全见）。

**详细修改点**：
- `src-tauri/src/db/migration.rs`：`migrate_v49`（bearer_keys 6 列 + activity_log.username）
- `src-tauri/src/models/bearer_key.rs`：`BearerKey`/payload 加 kind/owner/scopes
- `src-tauri/src/services/bearer_key_service.rs`：CRUD 归属过滤（非 admin 仅自己的 user key）、过期判定接入鉴权
- `src-tauri/src/services/http_server.rs`：bearer 鉴权中间件——个人 key 校验（multiUser 关闭拒绝、过期拒绝、scopes 匹配 MCP/OpenAPI 路由）
- `src-tauri/src/services/group_service.rs`：组改名时同步 key scopes（#1406）
- `src-tauri/src/services/app_logger.rs` / `log_service.rs`：写入点带操作者（session→username，免登录记 admin）
- `src-tauri/src/services/tool_policy_service.rs`（或现有 toolPolicy 落点）：核查 username/keyId 选择器维度，缺则补
- `frontend/src/components/settings/BearerKeysSection.tsx` / `BearerKeyRow.tsx`：kind/owner/过期/scopes 展示与编辑
- `frontend/src/pages/ActivityPage.tsx`：操作者列/筛选
- `locales/*.json` ×6、`doc/upgrade/26.11.25.md`、AGENTS.md §4.4
- 测试：Rust（key 归属 CRUD、scopes 路由强制、multiUser 关闭拒绝、过期）、前端（显隐）

### P3 OAuth 归属 + 用户偏好 + 安全加固 + 其余
1. OAuth clients 加 owner（非 admin 只管自己的）；consent 记忆/撤销（#1461）。
2. user_configs 表（username 唯一）：先落库 + get/update 命令，前端接主题/语言等偏好（上游也是占位，桌面可先存 UI 偏好）。
3. **安全加固**：密码策略（≥8 位字母+数字+特殊字符）与默认密码检测提醒；保留用户名（system/admin/guest/root 硬名单 + 资源引用动态扫描）。~~登录/注册速率限制~~（裁定不镜像：桌面本机 IPC 无暴露面，记录台账）。
4. **suspended 增强（替代上游 disabled，已确认）**：不加冗余的 disabled 布尔；users 加 `suspended_until`（可空时间戳），verify_token_fresh/login 检查到点自动解封；UsersPage 封禁操作支持「永久/7天/自定义截止时间」；六语言。
5. **用户凭据 Credential Binding（已确认镜像）**：DB 加 credential_bindings 表（username、server、name、value 加密存储）；命令 `/credentials`=我的 CRUD、admin 代管端点、掩码预览（只露尾4位）、跨服务器复制；multiUser 关闭时仅 admin 可用（数据保留）。
6. **个人上游 OAuth（已确认镜像）**：服务器 OAuth 授权按用户隔离——每个用户绑定自己的上游账号授权（/servers/:name/oauth/personal 语义），调用时用本人授权；依赖第 1 条（OAuth client 归属）先行。
7. Better Auth SSO（#1568）——桌面无 SSO 场景，裁定不镜像（记录到台账）。~~Passkey 登录~~（裁定不镜像：桌面本机登录价值低，记录台账）。

**详细修改点**：
- `src-tauri/src/db/migration.rs`：`migrate_v50`（users.suspended_until、user_groups；oauth_clients.owner；user_configs、credential_bindings 新表）
- `src-tauri/src/services/user_service.rs`：suspended_until 自动解封判定；密码强度校验；保留用户名（硬名单+资源引用扫描）
- `src-tauri/src/commands/users.rs` / `auth.rs`：封禁参数（永久/7天/自定义）、默认密码检测提醒透传
- `src-tauri/src/services/oauth_provider.rs` / `oauth_upstream.rs`：client owner 过滤；consent 持久化/撤销；个人上游 OAuth 授权隔离
- `src-tauri/src/services/credential_binding_service.rs`（新建）：我的凭据 CRUD、admin 代管、掩码预览、跨服务器复制
- `frontend/src/pages/UsersPage.tsx` / `EditUserForm.tsx`：用户组编辑、封禁截止时间选择
- `frontend/src/components/settings/OAuthClientsPager.tsx`：归属过滤展示
- `frontend/src/pages/CredentialsPage.tsx`（新建或并入设置）：我的凭据 + admin 代管视图
- `frontend/src/contexts/ThemeContext.tsx` 等：偏好读写走 user_configs
- `locales/*.json` ×6
- 测试：Rust（自动解封、密码策略、保留用户名、凭据隔离/掩码）、前端

### P4 UI/UX 镜像（与用户体系无关，可并行）
> 2026-11-30 新增。均为对照上游样式/布局/功能的体验镜像，不涉及权限与归属。
1. **技能发现与安装（skills.sh）**：对齐上游 hosted skills 的「发现」标签页——搜索（关键词/目录/GitHub 目录 URL/skills.sh 技能 URL）+ 预览（/skills/:id/file）+ 一键安装（上游 `hostedSkillController.ts`、`SkillsPage.tsx` discover tab）。桌面端技能页增加「发现」页签。
2. **添加/修改服务器表单字段样式**：名字、注释、标签、仓库地址、文档地址、服务器类型的控件样式与布局对齐上游 `AddServerForm.tsx`/`EditServerForm.tsx`。
3. **添加/修改服务器整体布局**：表单分区/分组方式对齐上游。
4. **设置页布局**：对齐上游设置页的分区布局风格（桌面保持自有分区权限显隐逻辑不变，仅调布局）。

**详细修改点**（先逐项对照上游截图/代码出差异清单再动手）：
- `frontend/src/pages/SkillsPage.tsx` + 新建 `SkillDiscoverPanel.tsx`：发现页签（搜索/预览/安装）
- `src-tauri/src/services/skill_service.rs` / `commands/skills.rs`：discover/preview/install 命令（对齐上游 hostedSkillController 语义，支持目录/GitHub URL/skills.sh URL）
- `frontend/src/components/AddServerForm.tsx` / `EditServerForm.tsx` / `ServerForm.tsx`：字段样式与布局对齐
- `frontend/src/pages/SettingsPage.tsx` + `components/settings/*`：分区布局调整
- `locales/*.json` ×6
- 测试：前端组件测试为主

### P5 终验：50 轮串行全量测试
> 2026-11-30 确认。全部批次（P1–P4）完成后执行，作为发布前最终门禁。
1. **执行方式**：串行单轮——每轮依次跑完 Rust 全量测试（`cargo test`）+ 前端全量测试（`vitest run`）+ `tsc --noEmit`，一轮结束才开始下一轮，**共 50 轮**。
2. **通过标准**：50 轮全部零失败、零 flaky（同一用例不得出现轮次间结果抖动）；任何一轮失败→修复后**轮次计数归零重跑**。
3. **记录**：每轮记录耗时/用例数/结果到 §进度日志（50 行表格）。
4. **收尾**：50 轮通过后更新 AGENTS.md §4.4 基线与 changelog，方可进入提交流程。

## 3. 验收口径（每批通用）
- multiUser 关闭：行为与现状完全一致（回归：admin/免登录全功能可用）。
- multiUser 开启：普通用户只见自己+public+被分享的数据；越权写命令返回 Permission denied。
- 权限树勾选 × 数据归属 双层验证矩阵（每批补 Rust 测试 + 前端测试）。
- 六语言 + changelog + AGENTS.md §4.4 基线推进。

## 4. 修改范围速查（按代码区域）

| 代码区域 | P1 | P2 | P3 | P4 |
|---|---|---|---|---|
| `src-tauri/src/db/migration.rs` | v48 | v49 | v50 | — |
| `src-tauri/src/models/`（server/group/bearer_key/user） | ✔ | ✔ | ✔ | — |
| `src-tauri/src/services/`（server/group/data_scope★/bearer_key/http_server/app_logger/oauth_*/credential_binding★） | ✔ | ✔ | ✔ | skill discover |
| `src-tauri/src/commands/`（servers/groups/users/auth/logs/skills） | ✔ | ✔ | ✔ | ✔ |
| `frontend/src/components/`（ServerForm/GroupCard/BearerKeys/ToolPolicy/OAuth） | ✔ | ✔ | ✔ | ✔ |
| `frontend/src/pages/`（Users/Activity/Settings/Skills/Credentials★） | ✔ | ✔ | ✔ | ✔ |
| `frontend/src/utils/tauriClient.ts` | ✔ | ✔ | ✔ | ✔ |
| `frontend/src/utils/domainAccess.ts`（权限树） | —（无新权限点） | — | — | — |
| `locales/*.json` ×6 | ✔ | ✔ | ✔ | ✔ |
| `doc/upgrade/26.11.25.md` + `AGENTS.md §4.4` | ✔ | ✔ | ✔ | ✔ |
| 测试（Rust + 前端） | ✔ | ✔ | ✔ | ✔ |

★ = 新建文件。每批完成后在本表打勾并更新 §进度总览。

## 5. 进度记录规范（防中断）

> **硬性要求**：每完成一个最小可验证单元（一个功能项/一个迁移/一组测试），**立即**更新本节对应批次的
> 逐项清单（⬜→✅ + 日期），并同步 §进度总览 的计数。中断后恢复时以本节清单为准，不依赖会话记忆。

### P1 逐项清单

| 项 | 内容 | 状态 | 完成日期 |
|---|---|---|---|
| P1-0 | delete_user 级联清理核查/补齐（B8）——已补 shared_with_users 级联移除 | ✅ | 2026-11-30 |
| P1-1 | DB v48 迁移（servers/groups 归属字段 + users.user_groups + 存量回填） | ✅ | 2026-11-30 |
| P1-2 | Rust models：Server/Group/User 归属字段 | ✅ | 2026-11-30 |
| P1-3 | data_scope.rs 过滤层（含 5 个单测） | ✅ | 2026-11-30 |
| P1-4 | 命令接入：读过滤 + 写守卫（servers/groups 全命令） | ✅ | 2026-11-30 |
| P1-5 | 分享 UI（服务器/分组表单可见性+分享编辑，六语言） | ✅ | 2026-11-30 |
| P1-6 | last-admin/自我操作守卫对齐（B9）——补「不能删除自己」 | ✅ | 2026-11-30 |
| P1-7 | Rust 测试（567 通过，含 data_scope 5 项）+ 前端测试（2195 通过） | ✅ | 2026-11-30 |
| P1-8 | 六语言 + changelog（AGENTS.md 待基线推进时统一更新） | ✅ | 2026-11-30 |

### P2 逐项清单

| 项 | 内容 | 状态 | 完成日期 |
|---|---|---|---|
| P2-1 | DB v49（bearer_keys.kind/owner + activity_log.username；expires/scopes 已有） | ✅ | 2026-11-30 |
| P2-2 | key 归属 CRUD（非 admin 仅自己的 user key；kind/owner 不可改写） | ✅ | 2026-11-30 |
| P2-3 | 过期校验（已有）+ multiUser 关闭拒绝个人 key（HTTP 鉴权路径） | ✅ | 2026-11-30 |
| P2-4 | scopes 强制 + 组改名同步（核查：桌面已有，#1406/#1510 已实现） | ✅ | 2026-11-30 |
| P2-5 | 活动日志操作者（key 请求回溯 owner，免登录记 admin） | ✅ | 2026-11-30 |
| P2-6 | 工具策略 username 维度激活（user key→owner，system/免登录→admin） | ✅ | 2026-11-30 |
| P2-7 | 前端：密钥「个人」徽标 + 活动页操作者列 | ✅ | 2026-11-30 |
| P2-8 | 测试（Rust 567 + 前端 2195 全过）+ 六语言 + changelog | ✅ | 2026-11-30 |

### P3 逐项清单

| 项 | 内容 | 状态 | 完成日期 |
|---|---|---|---|
| P3-1 | DB v50（suspended_until/oauth_clients.owner/user_configs/credential_bindings；user_groups 已随 v48） | ✅ | 2026-11-30 |
| P3-2 | suspended 增强（惰性自动解封 + 封禁时长 prompt + 标签显示截止日） | ✅ | 2026-11-30 |
| P3-3 | 密码强度策略 + 默认密码检测提醒（核查：LoginPage 已有 isUsingDefaultPassword 提醒链路） | ✅ | 2026-11-30 |
| P3-4 | 保留用户名（硬名单已有 + 服务器/分组名冲突扫描新增） | ✅ | 2026-11-30 |
| P3-5 | OAuth client 归属 + consent 记忆/撤销（oauth_approvals 表、已批准跳过同意页、revoke_oauth_consent 命令、撤销 client 清记忆） | ✅ | 2026-11-30 |
| P3-6 | 个人上游 OAuth（DB v51 username 维度 + start_authorization_for/disconnect_for/status_of_for + principal_pool 按主体隔离连接 + 3 命令 + ServerCard「连接我的账号」+ 级联清理） | ✅ | 2026-12-01 |
| P3-7 | user_configs 落库 + 命令 + 主题偏好同步（ThemeContext 读写 user_configs） | ✅ | 2026-11-30 |
| P3-8 | 用户凭据全链路（后端 CRUD/代管/掩码/复制/级联 + CredentialsSection UI + 2 测试，挂载设置页） | ✅ | 2026-11-30 |
| P3-9 | 测试 + 六语言 + changelog | ✅ | 2026-11-30（P4-1 一并落地六语言） |

### P4 逐项清单

| 项 | 内容 | 状态 | 完成日期 |
|---|---|---|---|
| P4-1 | 技能发现与安装（skills.sh 搜索/预览/安装） | ✅ | 2026-11-30 |
| P4-2 | 服务器表单字段样式对齐 | ✅ | 2026-12-01 |
| P4-3 | 服务器表单整体布局对齐 | ✅ | 2026-12-01 |
| P4-4 | 设置页布局对齐 | ✅ | 2026-12-01 |
| P4-5 | 测试 + 六语言 + changelog | ✅ | 2026-12-01 |

### P5 逐项清单（50 轮串行全量测试）

| 轮次 | 1-10 | 11-20 | 21-30 | 31-40 | 41-50 |
|---|---|---|---|---|---|
| 状态 | 1-10✅ | 11-20✅ | 21-30✅ | 31-40✅ | 41-50✅ |

> 每轮完成后在对应格标注 ✅+日期；失败归零重跑时清空后续格并记入进度日志。

### P6 技能归属与分享（#1608 镜像，✅ 已完成）

> 2026-12-02 立项并完成。P1 数据归属模型延伸到技能域。

1. **DB v52**：skills 表加 `owner`（存量回填 admin）、`visibility`('private'|'group'|'public')、`shared_with_users`(JSON)、`shared_with_user_groups`(JSON)；users 加 `allow_user_skill_import`(bool，默认 false)。
2. **后端**：skill_service 读路径按 data_scope 过滤（admin 全见；非 admin = owner OR public OR 被分享）；写路径归属守卫；`allow_user_skill_import=false` 时非 admin 导入/发现安装拒绝；删用户级联 `removeUserFromSkillShares`。
3. **命令门控**：skills.manage 类命令从 require_admin 放开为「admin OR (owner 且本人技能)」；skills.view 保持权限点。
4. **前端**：SkillsPage 归属 UI（可见性选择器 + 分享编辑，复用 ServerForm 模式）；用户表单加「允许导入技能」开关；canManageSkills 路由守卫放开到登录用户（页面内按权限点+归属显隐写按钮）。
5. **六语言 + 测试**（过滤矩阵 + 级联 + 门控）。

## 6. 进度日志

| 日期 | 事项 |
|---|---|
| 2026-11-29 | 计划起草；上游第一轮调研；修复权限显隐 3 个前置 bug |
| 2026-11-30 | 上游全量核查（+15 项发现）；用户裁定全部收敛（不镜像：速率限制/哈希存储/SSO/Passkey；确认镜像：凭据隔离/个人上游 OAuth/suspended 增强）；新增 P4 UI 批次；文档结构化（目录/进度/详细修改点/范围速查） |
| 2026-11-30 | **P3 前端+consent 完成（9/10）**：CredentialsSection UI（挂设置页，掩码/新增/删除/跨服务器复制）；主题偏好同步 user_configs；consent 记忆（已批准 client+scope 跳过同意页）+ revoke_oauth_consent 撤销命令；默认密码提醒核查已有。P3-6 个人上游 OAuth 发现架构冲突（共享连接池 vs 按用户选 token）待裁定 |
| 2026-11-30 | **P3 后端完成（6/10）**：DB v50（suspended_until/oauth owner/user_configs/credential_bindings）；suspended 增强（自动解封+UI）；密码强度策略；保留用户名扫描；OAuth client owner；用户偏好/凭据命令组（含 reveal 完整值口）；Rust 569 + 前端 2195 全过 |
| 2026-11-30 | **P2 密钥用户化完成**：DB v49（bearer_keys.kind/owner + activity_log.username）；个人 key 归属 CRUD（非 admin 仅自己的，kind/owner 不可改写）；multiUser 关闭时个人 key 拒绝对外鉴权；工具策略 username 维度激活；活动页操作者列；Rust 567 + 前端 2195 全过 |
| 2026-11-30 | **P1 数据归属基座完成**：DB v48（servers/groups 归属+可见性+分享+users.user_groups，存量回填 admin/public）；data_scope 过滤层（admin/免登录全可见，非 admin 按 owner/public/分享）；servers/groups 全命令读过滤+写守卫；owner 注入（创建者）；删除用户级联移出分享；补「不能删除自己」守卫；前端 ServerForm/Group 表单可见性+分享编辑；六语言；Rust 567 + 前端 2195 测试全过 |
| 2026-11-30 | **P4-1 技能发现与安装完成**：后端 `services/skill_discover.rs`（skills.sh 搜索 API + GitHub/skills.sh URL 下载 tarball 抽取，拒绝符号链接防逃逸，2 单测）；命令 discover_skills/install_remote_skill/cleanup_remote_skill；前端 DiscoverDialog + SkillsPage「发现技能」入口；六语言；Rust 571 + 前端 2197 全过 |
| 2026-12-01 | **P4-2/3/4 UI 镜像完成**：服务器表单 SectionCard 卡片布局 + 卡片式服务器类型选择器（FormPrimitives 对齐上游）；设置页两列布局（左 sticky 分区导航 + 右内容，锚点滚动）；六语言；前端 2197 全过 |
| 2026-12-01 | **P5 终验 50 轮串行全量测试完成（50/50 ✅）**：每轮 cargo test + tsc + vitest run 串行执行；第 45 轮 1 例偶发失败（并发门竞态测试等待窗口耗尽），修复后退避重试模式后归零重跑，45-50 轮全过；最终基线 Rust 571 / tsc 零错误 / 前端 2197 |
| 2026-12-01 | **P3-6 个人上游 OAuth 完成（用户裁定：实施）**：DB v51（oauth_upstream_tokens 加 username 维度，存量回填 admin=全局授权）；oauth_upstream 全链按用户（stores/flows/has_credentials/status_of/disconnect/resolve_authorization_header 的 _for 变体）；`mcp/principal_pool.rs` 按 (username, server) 键控隔离客户端（复用 session_pool 模式，仅「非 admin + 有本人授权」路由，admin/免登录/无授权走共享池=现状）；路由接入 bridge tools/call + 3 个 REST 调用点；命令 personal_oauth_connect/status/disconnect；ServerCard「连接我的账号/断开我的授权」菜单（非 admin 登录用户 + OAuth 远程服务器）；级联清理（服务器断开/删除、用户删除）；六语言；Rust 574 + 前端 2197 全过 |
| 2026-12-01 | **收尾文档**：changelog 补 P4-1/P4-2/3/4 条目；AGENTS.md §4.4 增「多用户体系镜像 P1–P5 收口」条目；§0 功能总表状态标记刷新为已实施 |
| 2026-12-02 | **P6 技能归属与分享完成（origin #1608 镜像）**：DB v52（skills 加 owner/visibility/shared_with_users/shared_with_user_groups，users 加 allow_user_skill_import）；skill_service 全 SELECT/构造扩展 + skill_ownership helper + update_skill_sharing（owner-or-admin 守卫）+ cascade_remove_skill_share；data_scope.skill_visible/can_edit_skill 谓词；命令门控（import 需 allow_user_skill_import、delete owner 守卫、list/search/get 归属过滤、update_skill_sharing 命令注册）；用户删除级联移出技能分享；前端 SharingEditor（ViewDialog 内可见性+分享编辑，admin/owner 可见）+ EditUserForm「允许导入技能」开关 + tauriClient/skillService 映射；六语言；Rust 575 + tsc 0 错 + 前端 2197 全过 |
| 2026-12-03 | **origin 增量核查第三轮（17 commit）**：feat/fix 5 个（#1620 staging 契约提示→不镜像、#1643 group 路由 builtin 暴露→先核查再裁定、#1645 BASE_PATH 只读→不镜像、#1631 cache hints 容错→随 recovery 域核查、#1628 per-user allowStdioInstall→建议评估）；chore/docs 12 个→不镜像。无阻塞项 |
| 2026-12-03 | **三项镜像实施完成（用户裁定：#1627 完整移植 + #1600 + #1604）**：**#1627**——DB v53（server_tool_config.disable_result_compression，NULL=继承）；压缩引擎 `services/tool_result_compression.rs`（五策略 auto/json/log/search/diff/text 完整移植 + minTokens/maxOutputTokens + 标记行 + 活动日志记原始输出）；tools/call 三链路接入（隔离/主体隔离/共享池，日志后返回前）；`set_tool_result_compression` 命令 + tauriClient 路由 + ToolCard「跳过结果压缩」开关 + apply_tool_filters 投影；设置卡接通真实引擎。**#1600**——`mcp/mcp_apps.rs`（常量 + 双字段 insert + has_mcp_apps_capability 检测，3 测试）；rmcp_bridge get_info 广告 ui 扩展（extensions+experimental）；BridgeClientHandler（http+stdio）双字段声明；tools/list 工具 _meta 透传。**#1604**——OpenApiConfig.specSecurity（模型+传输+pool 转换，None=匿名/专用凭据覆盖用户头）；fetch_spec 三语义；ServerForm「规范下载鉴权」选择器 + 凭据子表单 + payload 贯通。六语言；Rust 596 + tsc 0 错 + 前端 2198 全过；AGENTS.md §4.4 基线推进 e54aad8c |

## 7. 已修复的前置 bug（本轮，2026-11-29）
- 设置分区非 admin 不显示（内层旧权限模型）→ 旧 key→权限点映射。
- 日志/活动/技能路由守卫 admin-only → 权限点判定（菜单/路由同源）。
- 普通用户左下角角色标识缺失 → users.userRole 六语言。




### 2026-12-01 origin 增量核查（a4c3574 → origin/main，15 commit）✅
- ✅ 已等价 3：#1599 dashboard 不重连空闲个人服务器（principal_pool 惰性建连天然规避）、#1602 capability discovery 失败恢复（recovery.rs backoff 域已有）、#1603 分组可移除禁用服务器（ServerToolConfig 已保留禁用成员可见）
- 🔧 已镜像 1：**#1607 活动日志按用户隔离**——get_tool_activities 加 owner_username 归属过滤（admin/免登录全量，非 admin 只见自己的记录，工具调用参数明文不外泄）；ActivityQuery 加 owner_username 字段
- ✅ 已镜像（2026-12-01 第二轮）：#1612 `oauth.authorizationParams` 透传（ServerOauthConfig 加字段 + 校验仅 access_type/prompt + authorize URL 拼接冲突检测 + 前端 round-trip）；#1619 查询 embedding 缓存（**用户裁定做成配置**：`systemConfig.mv.queryEmbeddingCache` 默认关、开启默认 300s 可调 [10,3600]，置于向量模型设置卡；LRU 256 + TTL + 在途去重；接入 smart_routing/rag 查询路径；模型切换/重建索引自动清空）
- ⚖️ 后续评估 2：#1587 分组技能暴露为 MCP 工具（native/tools/both）、#1606 SEP-2640 技能目录 resources
- 🚫 不镜像 7：#1591（SSO 域）、#1600（无 MCP Apps UI 域）、#1604（无对外 spec 下载端点）、#1605（Rust 日志域不同）、#1611（上游仓库脚本）、#1616（docs）、#1618（staging 域裁定不镜像）

### 2026-12-02 origin 增量核查第二轮（e154ad6 → origin/main，3 commit）✅

| # | commit | 内容 | 桌面现状 | 裁定 |
|---|---|---|---|---|
| 1 | 6200c127 #1608 | **技能归属与分享**（feat，大）：Skill 加 owner/visibility(private\|group\|public)/sharedWithUsers/sharedWithUserGroups（与服务器/分组同一套 P1 模型）；用户加 `allowUserSkillImport` 标志（非 admin 可导入）；canManageSkills 从 admin-only 放开到登录用户（配合可见性过滤）；技能工具/发布按 canUserSeeSkill 过滤（走 DataService.filterData）；删用户级联移出技能分享 | 技能是 admin 管理的本地库，无归属概念 | 🔧 **建议镜像（P6 批次）**——P1「数据跟着用户走」原则的直接延伸；工作量中-大（DB v52 skills 表加列 + skill_service 过滤 + 命令门控 + SkillsPage 归属 UI + 用户表单标志 + 级联） |
| 2 | 62cf63be #1627 | **每工具结果压缩豁免**（feat，小）：工具级 `disableResultCompression` 配置，压缩服务跳过该工具 | ⚠️ **重要发现**：桌面的工具结果压缩只有前端 SettingsContext 配置面，**Rust 后端零消费者**——压缩本体在桌面未实现（config-only 占位） | ⚖️ **暂缓（MIRROR-LATER）**——前置（压缩本体）不存在；若要补需先实现压缩引擎再加 per-tool 豁免，独立立项评估 |
| 3 | 49c58e81 #1626 | OIDC logout redirect 可配置（fix，Better Auth 域） | 桌面无 Better Auth/SSO | 🚫 不镜像（既定裁定） |

> **附带发现（2026-12-02）**：桌面 `toolResultCompression` 配置自始为前端占位（SettingsContext 持有 + 设置分区渲染，但 src-tauri 无任何读取/消费点）。上游的压缩是真实生效的（toolResultCompressionService 在工具调用链上拦截）。后续若镜像 #1627 或压缩本体，需先核实桌面该功能的产品意图。

### 2026-12-03 origin 增量核查第三轮（49c58e81 → origin/main，17 commit）✅

| # | commit | 内容 | 桌面现状 | 裁定 |
|---|---|---|---|---|
| 1 | e54aad8c #1620 | feat(staging)：staged 工具标注 mcpfile 契约提示（fileStaging/toolHints.ts，staging 域） | 桌面无 file staging 域 | 🚫 不镜像（既定裁定：staging 域，#1618 同批） |
| 2 | 730ed003 #1643 | feat(groups)：内置 prompts/resources 绑定到 MCP group 路由（BuiltinPromptDao/BuiltinResourceDao 扩展 + GroupBuiltinPublication UI + publicationGroup.ts） | 桌面 group 已有 tool/prompt/resource 选择（ServerToolConfig prompts/resources "all" 或列表），需核查 group 路由是否真正暴露 builtin prompts/resources | ✅ 已等价（2026-12-03 核查）——桌面 bridge 已有 builtin_in_scope（group 含 builtin 成员才暴露）+ builtin_prompt_selection/builtin_resource_selection（读 group ServerToolConfig 选择）+ bearer 门控 + GHSA-vgj6-pm6x-8g97 parity，且比上游更完备 |
| 3 | 0bfcb172 #1645 | fix(auth)：BASE_PATH 设置时允许只读 tool calls（middlewares/auth.ts 3 行） | 桌面无 BASE_PATH 部署形态（本机应用） | 🚫 不镜像（部署域，桌面无反向代理场景） |
| 4 | 9da403a9 #1631 | fix：容忍省略的 2026-07-28 cache hints + 隔离 secondary discovery 错误（legacyMcpClient.ts 新建 132 行 + mcpService.ts） | 桌面 recovery.rs backoff 域已有（第一轮 #1602 已等价）；cache hints 容错需核查桌面 client.rs 是否已容忍 | ✅ 已等价（2026-12-03 核查）——rmcp 3.4.1 的 ttl_ms/cache_scope 均为 #[serde(default)] Option（原生容忍省略 hints）；桌面连接期只做 tools 发现（失败降级 0 工具告警），prompts/resources 按需请求域隔离，secondary discovery 隔离天然等价 |
| 5 | 9f06a360 #1628 | feat(auth)：per-user allowStdioInstall 权限与 admin 解耦（users.allow_stdio_install + servers.requires_stdio_owner_grant + 用户表单开关 + serverPermissions.ts） | 桌面权限树已有细粒度权限点；stdio 安装门控需核查是否已有对应权限点/归属守卫 | ✅ 已镜像（2026-12-03 实施，DB v54）——users.allow_stdio_install + servers.requires_stdio_owner_grant + add/update_server 门控（admin-only 选项始终拒绝）+ connect/on_demand 运行时资格检查 + 用户表单开关 + ServerForm 资格放行 + 六语言 |
| 6-14 | 669fa763 #1644 等 9 个 | chore(deps)：dependabot 依赖/CI action 版本维护 | — | 🚫 不镜像（依赖维护域） |

> **第三轮小结**：17 commit 中 feat/fix 5 个（#1620/#1643/#1645/#1631/#1628）、chore/docs 12 个。桌面相关域：stdio 安装权限（#1628，已镜像 DB v54）、group 路由 builtin 暴露（#1643，核查后已等价）、cache hints 容错（#1631，核查后已等价）。无阻塞项。
>
> **2026-12-03 实施（用户裁定三项全做）**：#1627 **完整移植落地**（压缩引擎五策略 + DB v53 per-tool 豁免 + tools/call 三链路 + ToolCard 开关 + 设置卡接通，前置「压缩本体」随本轮补齐，第二轮 MIRROR-LATER 裁定撤销）；#1600 **落地**（mcp_apps 模块双字段广告 + 桥接客户端双字段声明 + 工具 _meta 透传，第二轮「无 MCP Apps UI 域」裁定撤销——桥接透传语义下广告有价值）；#1604 **落地**（specSecurity 缺省继承/none 匿名/专用凭据 + 表单选择器，第二轮「无对外 spec 下载端点」裁定撤销——规范抓取侧鉴权配置有价值）。Rust 596 + tsc 0 错 + 前端 2198 全过。#1643/#1631 核查裁定**已等价**（bridge builtin 暴露链路完备 / rmcp serde default 容忍 + 按需请求域隔离），无需改码；#1628 **完整移植落地**（DB v54 users.allow_stdio_install + servers.requires_stdio_owner_grant + add/update_server 门控 + connect/on_demand 运行时资格检查 + 用户表单开关 + ServerForm 资格放行 + 六语言）。Rust 596 + tsc 0 错 + 前端 2198 全过。

### 2026-12-03 origin 增量核查第四轮（e54aad8c → origin/main，6 commit）✅

| # | commit | 内容 | 桌面现状 | 裁定 |
|---|--------|------|----------|------|
| 1 | 68958cb0 #1647 | feat(runtime)：多策略 request-scoped 运行时 SPI（requestScopedRuntime.ts 339 行新服务 + Forward Auth 策略授权 + 每请求临时上游凭据 + 凭据回显阻断 + mcpService/sseService 接入 + ServerCard 运行时徽标） | 桌面无 Forward Auth / request-scoped 凭据域；已有 principal_pool（P3-6 per-user OAuth 按主体建连，长驻池）——语义不同：上游是「请求在飞才存在的临时连接」，桌面是「按用户长驻连接」 | 🚫 不镜像（2026-12-04 用户裁定）——Forward Auth 为服务器部署形态（反向代理+外部认证服务），桌面单机无此架构；桌面等价需求（按用户凭据连上游）已由 principal_pool 覆盖 |
| 2 | 21c45500 #1650 | fix(authz)：REST 路由 scope/policy 强制 + 会话所有权（DB 持久化会话属主）+ 副本 parity + smartRouting/sseService/openApiController 加固（authz-route-parity.test.ts 1196 行） | 桌面无对外 REST 路由面（tauri 命令 + bridge bearer 门控 + http_server group-scoped policy 已有）；会话所有权：桌面会话 token 本地签发/校验，无多副本 | ✅ 已等价（2026-12-04 核查）——桌面 HTTP 面全部路由经 check_bearer_auth（fail-closed，DB 读失败拒绝）+ get_allowed_servers 作用域过滤；admin 路由走 hub_admin_gate；POST 由 rest_post_bearer_middleware 兜底（含 oauth/connect 预缓冲规避）；12 个 REST handler 逐一确认均有鉴权引用。会话所有权/副本域桌面不适用（单实例、无多副本） |
| 3 | 87dc6f51 #1646 | feat：默认隐藏已保存的 server env/header 值（servers.visibleValues 列 migration 0016 + visibleValues/hiddenValues/retainValues/removeValues/expectedVisibleValues 五字段 + ServerForm 值可见性编辑 + presenter 出口脱敏 + templateService 改造） | 桌面无值可见性域（env/header 明文存储，非 admin 由 per-server visibility 控制整服务器可见性，非字段级） | ✅ 已镜像（2026-12-04 实施，DB v55）——servers.visible_values（JSON ServerValueKeys）+ ServerConfig visibleValues + 入口 retain/remove/expected/echoed 四字段（skip_serializing）+ `services/server_value_visibility.rs`（present/apply 语义完整移植，7 测试）+ 命令出口 mask_egress（list/search/get/add/update 全覆盖，ServerInfo.hiddenValues）+ update_server 存量合并 + ServerForm 值级眼睛开关（opt-in 默认隐藏、savedHidden 重填语义）+ serverFormPayload 可见性构建 + 六语言 |
| 4 | d9083f64 #1652 | fix(ui)：ServerCard/ToolCard 高级设置默认折叠 | 桌面 ToolCard/ServerForm 自有布局，无对应折叠域 | ⚪ 不镜像（纯 UI 布局偏好，桌面卡片结构不同；如需可后续单独做） |
| 5 | 0485ab91 #1649 | feat(audit)：PostgreSQL 事务性配置审计轨迹（audit_events 表 migration 0016 + AuditDao/Controller + AuditPage 779 行 + 全配置写路径埋点 + bearerKey/group/server/template/user controller 埋点） | 桌面 SQLite + 已有 activity log（工具调用域）；无 PostgreSQL 事务性审计域 | 🚫 不镜像（2026-12-04 用户裁定）——PostgreSQL 事务性审计域，桌面 SQLite 无此依赖 |
| 6 | 012972a0 #1651 | fix(authz)：template config / cloud tool / builtin prompts-resources 读隔离（filterVisibleBuiltinItems：非 admin 仅见 enabled 且发布到可见 group 的项，不可见 groupId 剥离；cloudController/templateService 导出鉴权加固） | 桌面 bridge 已有 builtin_visible_for_bearer（MCP 暴露面，#1643 已等价）；但 Dashboard 读取面（list_builtin_prompts/resources 命令）未见按发布 group 过滤 | ✅ 已等价（2026-12-04 核查，含一处已知小差异）——桌面 builtin prompts/resources 无 groupIds 发布概念（模型无该字段，全局暴露，MCP 面已由 #1643 的 builtin_visible_for_bearer 门控），上游「未发布/私有组项泄漏」前提不存在；管理页写操作 prompts.manage/resources.manage 门控。已知小差异：非 admin 在管理列表可见 enabled=false 的项（上游会过滤）——仅元数据可见，无调用面泄漏，暂不处理 |

> **第四轮小结（2026-12-04 全部裁定收口）**：#1650/#1651 核查后**已等价**（HTTP 面全路由 fail-closed 鉴权 + 作用域过滤；builtin 无发布概念无泄漏前提）；#1647/#1649 用户裁定**不镜像**（Forward Auth 部署域 / PostgreSQL 域）；#1646 后续评估（值可见性，字段级延伸）；#1652 **已镜像**（2026-12-04 实施）——ToolCard「参数可见性 + 跳过结果压缩」包进 `<details>` 折叠（默认收起）+ tool.advancedSettings 六语言；桌面 ServerCard 无 staging 域无需折叠。

### 2026-12-04 origin 增量核查第五轮（012972a0 → origin/main，2 commit）✅

| # | commit | 内容 | 桌面现状 | 裁定 |
|---|--------|------|----------|------|
| 1 | 5f2027e8 #1655 | feat(authz)：统一授权引擎 + 多策略 SPI（authorization/ 引擎 505 行 + legacyEvaluator + subjectResolver + types 251 行，3198 行改动；把 dashboard_jwt/better_auth/forward_auth/oauth_server/bearer_key/skip_auth 等认证策略统一进引擎，路由 parity 测试 353 行） | 桌面 HTTP 面仅 bearer+oauth 双轨（#1650 已核查 fail-closed 等价），无多策略 REST 鉴权面；本 commit 是上游 #1650/#1651 路由加固的架构重构延续 | 🚫 不镜像（架构重构域——桌面无多认证策略路由面可统一；上游引擎服务的域桌面已由 bearer/oauth 双轨 + hub_admin_gate 覆盖） |
| 2 | 9d990fc9 #1656 | fix：GroupCard 内置项计数只统计 group 关联项（countPublished → countGroupBuiltins：去掉 `groupIds == null` 视为已发布的分支） | 桌面 GroupCard 的 prompts/resources 计数来自**服务器成员**的 ServerToolConfig 选择（cfg.prompts/cfg.resources 列表过滤），无「builtin 发布项 + groupIds」概念 | ✅ 不适用（桌面无 builtin 发布计数域，该 bug 前提不存在；桌面计数逻辑语义正确） |

> **第五轮小结**：2 commit 均 feat/fix 域明确——#1655 不镜像（授权引擎架构域）、#1656 不适用（无对应域）。无阻塞项。至此上游 e54aad8c → 9d990fc9 共 8 commit 全部处置完毕：已等价 3（#1650/#1651/#1656-不适用）、不镜像 4（#1647/#1649/#1655 + #1652 待实施镜像）、后续评估 1（#1646）。

> **2026-12-04 用户裁定（四项全做）→ 全部实施完成**：**#1587**——桌面技能完全没有 MCP 暴露面（bridge 无 skills/list handler、无技能工具），需从零建技能 MCP 面（skills/list + 技能工具 + groups.skillsDelivery 开关 DB v55 + GroupForm/SkillPublicationForm UI），工作量大；**#1606**——SEP-2640 resources/directory/read + directoryRead capability 声明，依赖 #1587 建立的技能 MCP 面（skills/list 先行），工作量中；**#1646**——DB v55 + 值可见性字段 + ServerForm 值级开关 + 出口脱敏，工作量中；**#1652**——ToolCard `<details>` 折叠两块 + 六语言 key，工作量小。实施记录：**#1652** ToolCard 折叠（小）；**#1646** DB v55 + 值可见性全链（中）；**#1587** DB v56（groups.skills_delivery + skills.group_ids）+ `services/skill_mcp_tools.rs`（三只读工具 mcphub_list_skills/get_skill/get_skill_file，库目录遍历 + 分页 + 路径穿越守卫 + 代理对安全分页）+ bridge list_tools 追加 + call_tool 本地拦截 + 分组表单投递模式选择器（native/tools/both/off）+ SharingEditor 分组发布勾选 + 投递缓存（get_info 同步广告不 block_on）；**#1606** resources/directory/read（on_custom_request 路由 + bearer 门控 + 20/页游标分页）+ skills 扩展 directoryRead 声明。Rust 603 + tsc 0 错 + 前端 2198 全过。

### 2026-12-04 origin 增量核查第六轮（9d990fc9 → origin/main，1 commit）✅

| # | commit | 内容 | 桌面现状 | 裁定 |
|---|--------|------|----------|------|
| 1 | 63ee387e #1658 | feat(frontend)：可选仪表盘模块的前端扩展注册表（extensions/registry.ts 214 行：registerFrontendExtension + 路由/侧栏项/翻译注册 + 保留路径防劫持 + loadExtensions glob 构建期发现 + App 扩展路由 + Sidebar 扩展项 + navigationRegistry 合并 + 238 行测试） | 桌面侧栏为组件内联菜单（无中央 navigationRegistry），路由集中在 App.tsx——注册表模式可直接适配 | ✅ 已镜像（2026-12-04 实施）——`extensions/registry.ts` 完整移植（保留路径集按桌面路由定制：activity/cloud/decision/groups/login/logs/market/prompts/rag/resources/servers/settings/skills/users）+ `loadExtensions.ts` glob 发现 + main.tsx 渲染前注册 + App.tsx 扩展路由（ProtectedRoute canAccess）+ Sidebar 扩展项追加（内置路径冲突过滤 + Puzzle 默认图标 + 自定义图标组件）+ registry.test.ts 19 测试。前端 2217 全过 |

> **第六轮小结**：1 commit（feat）已镜像。上游 a4c3574 → 63ee387e 共 44 commit 全部处置完毕。




### 2026-12-04 #1547 追补镜像（服务器表单分段导航重设计）✅

用户反馈桌面服务器添加/编辑表单仍是旧单列样式（截图对比上游分段页签）。定位：上游 #1547（ba911edf，4116 行）从未镜像（早于第四轮扫描基线 e54aad8c）。

| 项 | 内容 | 裁定/实施 |
|---|------|----------|
| #1547 主体 | ServerForm 重写为导航 rail + 四页签（connection/auth/access/runtime；openapi 无 runtime）+ configuredTabs 圆点 + isDirty 关闭确认 + 校验按 tab 跳转聚焦 | ✅ 已镜像——ServerForm.tsx 重写（28.7KB）+ server-form/ 四 Section + FormPrimitives + serverFormUi.ts + shareUserSelection.ts + UserGroupSelection + hub-server-modal/nav CSS + serverFormUi.test.ts 11 测试 |
| 桌面剥离域 | authorization relay、identityMode/personal OAuth 表单、credentialTemplate、OpenAPI 安全自动检测/tool-stats、cookieSession、staging | 桌面无后端域，UI 一并剥离（避免可开关但后端丢弃的假功能） |
| #1646 对齐 | EnvVar 由 visible/savedHidden 对齐为上游 visible/retain/hidden/missing 四标志；payload 改 originalKeys 推导 removeValues；expectedVisibleValues 由 handleSubmit 注入 | ✅ 后端 server_value_visibility.rs 语义本就按上游 #1646 实现，前端对齐后无需 Rust 改动 |
| #1628 接入 | canInstallStdio 加入 serverPermissions.ts（admin 或 allowStdioInstall）；ServerTypeSelector stdio 选项禁用门控 | ✅ |
| 分享候选 | 上游走 `/servers/:name/share-candidates`；桌面无该端点 | 改为 `/users` 列表过滤（排除 admin 与当前用户）；用户组选择器仅在存量配置带 sharedWithUserGroups 时渲染 |
| 六语言 | valueVisible/valueSaved/valueVisibleAfterSave ×6 补齐；tabConnection 等已有 | ✅ |

验证：tsc 0 错 + 前端 2228 全过（Rust 无改动）。

### 2026-12-04 20 项验证问题处置 ✅

用户逐项验证后提出 20 项问题。修复 5（providerDefault 六语言、压缩分区桌面早退、凭据卡折叠、discover 路由顺序、env 回显语义重做 + reveal_server_value 命令）；新增 3（group_tools 命令 + 分组查看工具弹窗、分组卡统计行、分组表单三页签）；测试补齐 7 组 21 例（技能工具连通/bearer 门控/stdio 资格门/G1-G10 回归/13 路由保留/ServerForm 行为）；入口澄清 3（stdio 开关在用户表单、折叠区在工具卡、投递模式在分组表单技能页签）。Rust 610 + tsc 0 + 前端 2244 全过。

### 2026-12-05 第六轮扫描（63ee387e → ad661d34，5 commit）✅

| # | Commit | 内容 | 桌面核查 | 裁定 |
|---|--------|------|---------|------|
| 1 | 612bc9be #1661 | fix(authz)：prompt/resource 操作权限——mcpContentPolicy（discover/get/read 逐项 authorize/filter）+ builtin 控制器接入 + legacyEvaluator 扩展 | 初判不镜像（#1655 引擎域）；**用户复核纠正**：桌面确有多用户体系，但 prompts/resources 读/执行命令后端无门控（仅前端隐藏菜单，IPC 敞开）——真实缺口 | ✅ 已镜像（2026-12-05 结果等价实施）——不引入引擎，用桌面权限点模型：7 个读/执行命令补 require_access(prompts/resources) 读级门控 + require_access_with_skip 注入拆分 + 8 例门控测试（8e4cf35）。Rust 618 + tsc 0 + 前端 2251 全过 |
| 2 | bcc256b7 #1654 | feat：Google Cloud Gemini embeddings（ADC）+ provider 枚举 + SmartRoutingSection UI | 用户裁定：桌面用本地模型（mv/gguf_gemma 本地 GGUF 嵌入），无云端 provider 需求 | 🚫 不镜像（用户裁定） |
| 3 | 25616847 #1665 | fix(authz)：legacy 内容缓存不比权限活得久（mcpService 缓存失效） | 依赖 #1661 的引擎缓存结构 | 🚫 不镜像（随 #1661） |
| 4 | 68b75ca5 #1666 | fix(routes)：dashboard tools/call 路由移到 OpenAPI 通配前 | 桌面 HTTP 面无 /api/tools/call/:server REST 路由（仪表盘调用走 Tauri call_tool 命令）；tauriClient.ts 中 /tools/call/:server 先于通配匹配且通配显式排除 call；Rust axum 静态段优先 + router_builds_with_openapi_routes 测试守护 | ✅ 已等价（前提不存在） |
| 5 | ad661d34 #1662 | feat(auth)：个人 bearer key 限定选定服务器（personalKeyServerScope + 可见服务器过滤 + legacy ID pin + UI） | 桌面无 personal key 域（kind 恒 system，无用户自建 key 流程）；admin key 的 allowed_servers 限定已完整：DB 列 + bearer_key_service 读写 + http_server.rs get_allowed_servers 调用时过滤 + BearerKeysSection 服务器多选 UI | ✅ 已等价（机制已有，personal 域不存在） |

> **第六轮小结（修订）**：5 commit 全部处置——已镜像 1（#1661 结果等价，用户复核纠正后实施）、已等价 2（#1666/#1662）、不镜像 2（#1665 随 #1661 缓存域不存在、#1654 用户裁定本地模型）。无阻塞项。至此上游同步点推进至 ad661d34。
