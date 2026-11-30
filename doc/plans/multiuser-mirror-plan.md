# 多用户体系镜像上游 · 分批实施计划

> 2026-11-29 起草。目标：桌面端已开放多用户体系（可关闭），需同步上游 mcphub-origin 全部用户体系能力；
> 多用户关闭时用户体系对外功能同步关闭（内部数据保留）；系统中没有 guest 用户，免登录就是 admin，只是不需要登录。
> 上游基线：a4c3574（AGENTS.md §4.4 第四十轮）。

## 0. 上游模型 vs 桌面现状（差距总览）

| 能力 | 上游 | 桌面现状 | 差距 |
|---|---|---|---|
| 角色 | admin / user（免登录=不需要登录的 admin，无 guest 用户） | 相同 | ✅ |
| 可逆封禁 #1588 | suspendedAt + sessionVersion | 已镜像（DB v46） | ✅ |
| 权限模型 | 仅角色 + 数据归属，无权限树 | 桌面自建权限点树（超出上游） | 桌面超集，保留 |
| 服务器归属/可见性 | owner + visibility(private/group/public) + 分享给用户/组 | 全局共享 | ❌ P1 |
| 分组归属 | owner，非 admin 仅见自己的 | 全局共享 | ❌ P1 |
| 用户级 Bearer Key #874/#1580 | kind=system/user、owner、过期时间、隔离 last-used | 全局 system key | ❌ P2 |
| OAuth Client 归属 | owner，非 admin 只管自己的 | 全局 | ❌ P2 |
| 用户凭据 Credential Binding | 按 username 隔离，/credentials=我的 | 桌面无此功能 | ❌ P3（评估是否适用桌面） |
| Passkey 登录 #1500 | WebAuthn | 无 | ❌ P3（桌面价值低，暂缓） |
| 服务器/分组分享给用户组 #1429 | share-candidates + sharedWithUsers/UserGroups | 无 | ❌ P1（依赖归属） |
| 个人上游 OAuth #1503/#1546 | /servers/:name/oauth/personal | 无 | ❌ P3 |
| 用户偏好 user_configs | username 唯一，routing/additionalConfig（上游也是占位） | 无 | ❌ P3 |
| OAuth consent 记忆/撤销 #1461 | approvals 持久化 | 无 | ❌ P3 |
| 活动日志记录操作者 | Activity.username | 桌面 activity_log 无操作者 | ❌ P2（小） |
| 工具访问策略按用户/key 生效 #1399 | toolPolicies 五类选择器（username/keyId/groupId/serverId/tool） | 桌面有 ToolPolicyPanel，需核查是否支持 username/keyId 维度 | ⚠️ P2 核查 |
| Bearer key scopes | allowedGroups/allowedServers/excluded*（#1470/#1413/#1406），OpenAPI 路由同样强制（#1510） | 无 | ❌ P2 |
| key 哈希存储 | SHA-256（#1387） | 需核查桌面存储方式 | ⚠️ P2 核查 |
| 登录/注册/Passkey 速率限制 | authAttemptRateLimiter 等 | 无 | ❌ P3 |
| 密码策略 + 默认密码检测 | ≥8位字母数字特殊字符；admin123 检测提醒 | 需核查（登录响应已有 isUsingDefaultPassword 字段） | ⚠️ P3 核查 |
| 保留用户名 | system/admin/guest/root 硬名单 + 动态资源引用扫描 | 仅 admin 改名锁 | ❌ P3 |
| 用户删除级联清理 | 删 key/吊销 token/删 approval/passkey/移出分享/删凭据绑定 | 需核查 delete_user | ⚠️ P1 核查 |
| 禁用用户（disabled） | 与封禁并列的布尔；登录/会话双拦截 | 桌面仅 suspended | ⚠️ 评估是否合并 |
| 分组可见性/分享 | 与服务器同一套 owner/visibility/shared 模型 | 无 | ❌ P1（已含） |
| 用户组 userGroups | User 上的字符串数组（非独立实体），admin 在用户表单维护 | 无 | ❌ P1 |
| 管理员代管用户凭据 | /users/:u/credentials + 掩码预览 + 跨服务器复制 | 无 | ❌ P3 |
| 自助改密 + /auth/user 返回 permissions | changePassword 验旧密码 | 桌面已有改密 | ✅ 基本对齐 |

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

### P2 用户级 Bearer Key + 活动操作者
1. **DB v49**：bearer_keys 加 `kind`('system'|'user')、`owner`、`expires_at`、`last_used_at`、`last_used_by`、**scopes（allowedGroups/allowedServers/excludedGroups/excludedServers，#1470/#1413）**；核查并补齐 key 哈希存储（#1387）。
2. 命令：非 admin 只能 CRUD 自己的 user key；系统 key 仅 admin；HTTP 门禁逻辑保持「system+all 才能走 dashboard API」对齐上游；**scopes 在 MCP 与 OpenAPI REST 路由同时强制（#1510）**；组改名同步 key scopes（#1406）。
3. 过期校验：HTTP 中间件 + 命令入口检查 expires_at。**multiUser 关闭时个人 key 一律拒绝鉴权**（对外只认 system key），key 数据保留不动。
4. 活动日志：activity_log 加 `username`，写入点从 session 取操作者（免登录记 admin）；活动页详情显示操作者。
5. **工具访问策略核查（#1399）**：桌面 ToolPolicyPanel 是否支持 username/keyId 选择器维度，缺则补齐（deny 优先语义对齐）。
6. 前端：密钥分区显示 kind/owner/过期/scopes；用户只能看到自己的 user key（admin 全见）。

### P3 OAuth 归属 + 用户偏好 + 安全加固 + 其余
1. OAuth clients 加 owner（非 admin 只管自己的）；consent 记忆/撤销（#1461）。
2. user_configs 表（username 唯一）：先落库 + get/update 命令，前端接主题/语言等偏好（上游也是占位，桌面可先存 UI 偏好）。
3. **安全加固**：登录/注册速率限制（对齐上游 authAttemptRateLimiter）；密码策略（≥8 位字母+数字+特殊字符）与默认密码检测提醒；保留用户名（system/admin/guest/root 硬名单 + 资源引用动态扫描）。
4. **disabled 字段评估**：上游 disabled（布尔）与 suspended（时间戳）并列；桌面已有 suspended，评估是否需要补 disabled 或裁定合并（倾向合并，记录台账）。
5. 评估项（可能不适用桌面，做裁剪决定）：
   - Credential Binding（env 凭据按用户隔离）+ 管理员代管/掩码预览/跨服务器复制——桌面单机场景价值存疑
   - Passkey 登录——桌面本机登录价值低
   - 个人上游 OAuth（#1503/#1546）——依赖 OAuth client 体系
6. Better Auth SSO（#1568）——桌面无 SSO 场景，裁定不镜像（记录到台账）。

## 3. 验收口径（每批通用）
- multiUser 关闭：行为与现状完全一致（回归：admin/免登录全功能可用）。
- multiUser 开启：普通用户只见自己+public+被分享的数据；越权写命令返回 Permission denied。
- 权限树勾选 × 数据归属 双层验证矩阵（每批补 Rust 测试 + 前端测试）。
- 六语言 + changelog + AGENTS.md §4.4 基线推进。

## 4. 已修复的前置 bug（本轮，2026-11-29）
- 设置分区非 admin 不显示（内层旧权限模型）→ 旧 key→权限点映射。
- 日志/活动/技能路由守卫 admin-only → 权限点判定（菜单/路由同源）。
- 普通用户左下角角色标识缺失 → users.userRole 六语言。
