# 多用户体系镜像上游 · 分批实施计划

> 2026-11-29 起草。目标：桌面端已开放多用户体系（可关闭），需同步上游 mcphub-origin 全部用户体系能力；
> 多用户关闭时用户体系功能同步关闭，但「用户个人数据」类能力保持可用（admin/免登录本质是特殊用户）。
> 上游基线：a4c3574（AGENTS.md §4.4 第四十轮）。

## 0. 上游模型 vs 桌面现状（差距总览）

| 能力 | 上游 | 桌面现状 | 差距 |
|---|---|---|---|
| 角色 | admin / user（+guest 伪角色=免登录视为 admin） | 相同 | ✅ |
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

## 1. 总原则

1. **开关联动**：`routing.multiUser=false`（默认）时——
   - 登录钉死 admin（已实现）；用户管理页入口隐藏（已实现）；
   - 数据归属过滤全部短路为「全可见」（后端各 filter 入口先查 multiUser）；
   - 用户级 bearer key / OAuth client 归属判定退化为「全部属于 admin」。
2. **个人数据不随开关关闭**：bearer key 的 last-used/过期、用户偏好、活动日志「操作者」字段，
   对 admin/免登录同样有意义——这些是「真用户个人」的，multiUser 关闭也继续工作。
3. **权限树保持桌面超集**：上游无权限树，桌面树形权限点继续作为多用户开启时的细粒度门控；
   数据归属（owner/visibility）与权限点是两层：先权限点（能不能进功能），再归属（能看到哪些数据）。
4. **每批交付物**：Rust 迁移+命令门控+前端显隐+六语言+changelog+测试，遵循 AGENTS.md 同步 SOP。

## 2. 分批计划

### P1 数据归属基座（上游 #1429 + dataService 语义）
1. **DB v48**：servers 加 `owner`、`visibility`('public'|'private')、`shared_with_users`(JSON)、`shared_with_user_groups`(JSON)；groups 加 `owner`。
   （上游还有 'group' 可见性=按分组可见，桌面分组本身有 owner，先做 private/public+分享，group 级可见性随分享一起做）
2. **后端过滤层**：新建 `services/data_scope.rs`——`visible_server_filter(user)` / `visible_group_filter(user)`；
   admin/multiUser 关闭 → 不过滤；普通用户 → owner=self OR visibility=public OR shared_with_users 含 self OR shared_with_user_groups 含自己的组。
3. **命令接入**：list_servers/get_server/tools 等读路径走过滤；写路径（update/delete/install）要求 owner 或 admin（权限点 servers.manage 之外的第二道门）。
4. **分享 UI**：服务器/分组卡片加「分享」入口（选用户/选分组），admin 专属按钮（权限点 servers.manage）。
5. **前端**：列表自然收窄（后端过滤）；无新增权限点（归属是数据层）。

### P2 用户级 Bearer Key + 活动操作者
1. **DB v49**：bearer_keys 加 `kind`('system'|'user')、`owner`、`expires_at`、`last_used_at`、`last_used_by`。
2. 命令：非 admin 只能 CRUD 自己的 user key；系统 key 仅 admin；HTTP 门禁逻辑保持「system+all 才能走 dashboard API」对齐上游。
3. 过期校验：HTTP 中间件 + 命令入口检查 expires_at。
4. 活动日志：activity_log 加 `username`，写入点从 session 取操作者；活动页详情显示操作者。
5. 前端：密钥分区显示 kind/owner/过期；用户只能看到自己的 user key（admin 全见）。

### P3 OAuth 归属 + 用户偏好 + 其余
1. OAuth clients 加 owner（非 admin 只管自己的）；consent 记忆/撤销（#1461）。
2. user_configs 表（username 唯一）：先落库 + get/update 命令，前端接主题/语言等偏好（上游也是占位，桌面可先存 UI 偏好）。
3. 评估项（可能不适用桌面，做裁剪决定）：
   - Credential Binding（env 凭据按用户隔离）——桌面单机场景价值存疑
   - Passkey 登录——桌面本机登录价值低
   - 个人上游 OAuth（#1503/#1546）——依赖 OAuth client 体系
4. Better Auth SSO（#1568）——桌面无 SSO 场景，裁定不镜像（记录到台账）。

## 3. 验收口径（每批通用）
- multiUser 关闭：行为与现状完全一致（回归：admin/免登录全功能可用）。
- multiUser 开启：普通用户只见自己+public+被分享的数据；越权写命令返回 Permission denied。
- 权限树勾选 × 数据归属 双层验证矩阵（每批补 Rust 测试 + 前端测试）。
- 六语言 + changelog + AGENTS.md §4.4 基线推进。

## 4. 已修复的前置 bug（本轮，2026-11-29）
- 设置分区非 admin 不显示（内层旧权限模型）→ 旧 key→权限点映射。
- 日志/活动/技能路由守卫 admin-only → 权限点判定（菜单/路由同源）。
- 普通用户左下角角色标识缺失 → users.userRole 六语言。
