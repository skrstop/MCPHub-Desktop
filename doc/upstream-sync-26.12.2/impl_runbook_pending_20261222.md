# 上游同步任务手册（续二）—— 增量十三（2026-12-22 立项）

> **本文档定位**：承接 `impl_runbook_pending_20261221.md`（该文档仍是其未完成卡 T16.2/T16.5/T16.7/T16.8/T16.9 的真源，**继续有效**）；本文档记录增量十三核查结论与新批次 **B17** 任务卡，是 B17 的唯一真源。
> **规范依据**：T0.0 全局规范速查卡在 `impl_runbook_pending_20261221.md` 开头（①命名/②envelope/③禁 cp 清单/④双层包装禁令等），每任务开工前照旧读。
> **上游基线**：`f3278a99 → 77181050`，共 **17 commit**（11 个常规 + 6 个安全合并 PR，含 4 个 GHSA）。
> **桌面基线（2026-12-21 T15.9+T16.3 完成后）**：Rust 859 passed / 0 warning、前端 147 files / 2844 tests、i18n 10 语 2807 键、servers.json 404 键。

---

## §25 增量十三核查（2026-12-22；基线 f3278a99 → 77181050，17 commit）

### 25.1 逐 commit 判定

| # | commit | PR | 判定 | 说明（桌面落点/证据） |
| --- | --- | --- | --- | --- |
| 1 | 8ff570d3 | #1931 | ✅ 做 → **T17.1** | **UI 改版**：仪表盘滚动收容 + 窄屏换行。`layout/Content.tsx`（relative + 结构调整）、`index.css`（`@container (max-width:980px)` 的 `.hub-server-card-row` 换行规则）、Dashboard/ServersPage/UsersPage 类名调整。桌面 5 文件全部存在 |
| 2 | 4703a847 | #1913 | ⛔ 不做 | RFC 9728 `WWW-Authenticate` resource_metadata 解析——上游改的是自家 oauthClientRegistration.ts；桌面 oauth_upstream 委托 rmcp SDK 解析 challenge（模块注释①），**crate 内部面**（先例：#1902/#1895，随 SDK 升级吸收） |
| 3 | 72a1544c | #1928 | ⛔ 不做 | keepalive 陈旧健康检查结果忽略——桌面 servers 表有 enable_keep_alive/keep_alive_interval 列但 **mcp 层无 keepalive 循环实现**（grep 全库无消费方），无运行时面 |
| 4 | 5a5a8aa4 | #1921 | ✅ **已立项 B18**（2026-12-23 用户裁定补做 #281 镜像） | on-demand 服务器 prompts/get 保活。**复核记录**：上游 prompts 面确为「内置 + 上游代理」双源（#281 起：连接时 `listPrompts` 缓存进 `serverInfo.prompts`，`prompts/get` 内置未命中后 `server.client.getPrompt` 代理上游；#1931 时代又加 `withModernLists(['prompts'])` 请求期刷新）——桌面从未镜像 #281 的上游 prompt 代理面（证据：`src-tauri/src/mcp/` 0 处 prompt 引用；`ServerInfo.prompts` 注释明示仅 builtin 填充；bridge list/get 仅读 prompt_service；`list_freshness` 仅 "tools" kind）。**处置**：立批次 B18 两卡（T18.1 核心代理面 + on_demand 保活守卫同卡落地；T18.2 配置消费 + freshness + REST 收尾），见下方批次 B18；本备忘随 B18.1 落地解除 |
| 5 | 5a11c235 | 安全合并 | ✅ 做 → **T17.2** | 分组路由解析与命名冲突：①解析优先级 id 优先、name 受 enableGroupNameRoute 门控（上游 routeGroup.ts `findRouteGroup`）；②**建组/改名拒绝与路由命名空间冲突**（UUID 形名字 / 与既有 server 同名，`conflictsWithRoute`）。桌面 `validate_group_name` 只查空/`/`/`$`，**不查 server 同名与 UUID 形**；`find_by_name_or_id` 是 `name=? OR id=?` 无优先级。安全加固（授权与分发必须解析到同一分组） |
| 6 | 07a1fd4d | 安全合并 | ✅ 已对齐（2026-12-23 核查关卡） | **GHSA-qmg2-57qr-9pp3**：REST 工具会话按认证主体隔离。**核查证据**：①桌面全库 grep `x-session-id` **零命中**——上游漏洞根因是 REST 请求头可携带 MCP transport session id 复用他人会话，桌面 REST/openapi 路径（http_server `execute_openapi_impl`）无任何调用方可控会话头消费面；②REST 调用走 `principal_pool::call_tool_for_principal`——user key 按 (username, server) 隔离客户端，admin/系统 key 走共享 pool（网关单客户端设计，无会话恢复语义）；③`session_pool`（per-session 客户端）仅由 /mcp 端点的真实 transport session id 键控，REST 不可达。上游修复三件套（restToolSession hash 键 / routeKind 置空 sessionId / temporaryRestPrefix 一次性）桌面均无对应面 |
| 7 | e14c2653 | 安全合并 | ✅ 做 → **T17.4** | **GHSA-697w-x5jr-mvgv**：变更凭据目的地前先失效个人绑定——server url/openapi.url/type/credentialTemplate 变更时旧绑定值可能注入新目的地。桌面有 credential_template + 每用户绑定（user_prefs），**无失效机制**；桌面等价：server 目的地变更时清除该 server 的用户凭据绑定（+ 并入 a0ec9a72 的 oauth token 失效，见 #9） |
| 8 | 470ec4d9 | 安全合并 | ⛔ 不做 | **GHSA-9x6c-fg9p-pg72**：个人 OAuth dashboard 回调绑定发起浏览器（nonce cookie）——桌面 oauth_upstream 走 **RFC 8252 loopback listener**（无 dashboard 回调面），攻击面不存在 |
| 9 | a0ec9a72 | 安全合并 | ✅ 做 → **并入 T17.4** | **GHSA-q3f8-c892-6wcc**：OAuth refresh 授权绑定其记录的 issuer（防混合权威重放）。桌面 oauth token 存 `oauth_upstream_tokens` 表（按 server 键控）——**server URL 变更后旧 refresh token 仍可用**，与 #7 同类目的地变更风险；桌面等价 = 目的地变更时同时失效该 server 的 oauth token（与凭据绑定同一卡） |
| 10 | 597c2ea0 | 安全合并 | ✅ 做 → **T17.5** | **GHSA-52c5-p3v8-p9vm**：位置凭据不得引入命令行选项——`{{args.x}}`/`{{cred.x}}` 替换后以 `-` 开头 → 拒绝。桌面 `pool.rs resolve_credential_slots` 的 `replace_all` 对 args 逐项替换，**存在同一向量**（绑定值 `--evil` 可注入选项） |
| 11 | 06ae7439 | #1942 | ⛔ 不做 | 纯测试 CI 修复（group scope / file staging），无产品面 |
| 12 | 66675ccb | #1932 | ✅ 做 → **T17.6** | **UI 改版**：活动/用户/密钥表格容器查询化——ActivityPage（TH_STYLE 表头 + Eye 查看钮 + `@container` 网格）、UsersPage（447 行重排，`.hub-grid-users` 三档容器查询）、UserGroupsPanel（`.hub-grid-groups`）、BearerKeysSection、Dashboard（去 sticky/横向滚动）、index.css（容器查询网格 + 2 i18n 键 `call`/`source`）。桌面有 ActivityPage/UsersPage/UserGroupsPanel/BearerKeysSection/Dashboard/index.css（**无 AuditPage——该文件跳过**） |
| 13 | d36a69b8 | #1939 | ✅ 已对齐（无需改动） | 全局 Skills 在无分组路由暴露为 MCP 工具——核查桌面 `skill_mcp_tools.rs`：根路由 `visible_skills` 走 `visible_for_root`（enabled+global_publish+可见性），`should_expose_skill_tools`/`execute_skill_tool` 对无分组 scope **无 delivery 门**（仅分组路由有），全局发布技能在 `/mcp` 根已作为工具暴露；非分组非根 scope 返回空 → fail-closed。上游修复点桌面天然满足 |
| 14 | 02cb2f33 | #1940 | ✅ 做 → **T17.7** | 设置同步 reconcile userGroups——上游 settingsSync 声明式 `userGroups[{name,description?,members?}]`（members 缺省=他处管理，[]=撤销全部）+ `setUserGroupMembersForSource` 事务内重建 + 种子仅限被 membership 引用的组。桌面 settings_import **用户导入 user_groups 恒 None**，无用户组同步面 → 补齐 |
| 15 | 72e17db5 | #1844 | ✅ 做 → **T17.8** | servers.json +health-vietnam 官方版——桌面已有**早期远端贡献者版本**（e1ae575 并入），与上游官方版**内容有实质差异**（tools/examples/categories/homepage/author/description 等十余处；上游含 tools=[]、examples、is_archived 等新字段）→ 以上游官方版**逐字节替换** |
| 16 | 9315c12c | #1944 | ✅ 做 → **T17.9** | **UI**：日志/技能文件查看器满视口——LogsPage（`h-[calc(100dvh-96px)]` + `-mb-10` 抵消 Content pb-16 + flex 链）、LogViewer（去 `maxHeight:calc(100vh-300px)` 硬编码 → min-h-0）、SkillsPage/SkillFileBrowser（lg 断点满高）。桌面有 LogsPage/LogViewer/SkillsPage；**无 SkillFileBrowser.tsx**——技能文件阅读按桌面落点映射（SkillsPage 详情面板或等价组件），并附上游 docs/agents「Full-height viewers」约定 |
| 17 | 77181050 | #1943 | ⛔ 不做 | replicaLock 继承键锁重入失效——桌面无 replica/lock 服务，无面 |

### 25.2 UI 变更专项结论（用户问询点）

**本轮有 UI 变更，共 3 个 commit、全部需要补**：
- **#1931**（8ff570d3）：全局滚动收容 + 窄屏换行（Content/index.css/Dashboard/ServersPage/UsersPage）→ T17.1
- **#1932**（66675ccb）：活动/用户/密钥/用户组表格容器查询化改版（18 文件，+609/−457，本轮最大 UI commit）→ T17.6
- **#1944**（9315c12c）：日志/技能文件查看器满视口 → T17.9

无全站设计系统级改版（非 #1880/#1887 类）；三个都是布局/响应式修复域。桌面既有文件全部命中（除 AuditPage/SkillFileBrowser 不存在，按落点映射跳过）。

### 25.3 安全合并专项结论

6 个安全合并 PR 中 4 个 GHSA：**3 个桌面有对应面**（T17.3 cookie 会话隔离 / T17.4 凭据绑定+oauth token 目的地变更失效 / T17.5 位置凭据选项注入），1 个无面（#470ec4d9 loopback listener 架构差异）；另 #5a11c235 分组命名冲突为授权一致性加固（T17.2）。

---

## 批次 B17 —— 增量十三（2026-12-22 立项；**2026-12-23 全部完成 ✅**：T17.8 → T17.5 → T17.2 → T17.4 → T17.3（核查关卡）→ T17.7 → T17.1 → T17.9 → T17.6）

> **完成基线（2026-12-23）**：Rust 869 passed / 0 failed / 31 ignored，cargo check 0 error 0 warning；tsc 0 error；vitest 148 files / 2847 tests 全绿；i18n 10 语 2829 键 PASS。新增测试：T17.5 位置凭据守卫 1、T17.2 分组解析/冲突 2、T17.4 目的地失效 1、T17.7 用户组 reconcile 1。
>
> **B18 完成基线（2026-12-23）**：Rust 876 passed / 0 warning；tsc 0 error；vitest 148 files / 2850 tests。新增测试：T18.1 on_demand in_flight 守卫 1 + pool prompts 缓存/路由 2 + **脚本化 E2E 3**（真实 Python MCP stdio fixture：传输层握手/prompts 往返、pool 聚合+配置门、bridge 双源组合+$smart 排除）、T18.2 prompt 配置消费 1。**卡内裁剪记录**：ServerCard 服务器面板的上游 prompt 行渲染（ServerInfo.prompts 仍为 builtin 专用类型）留作后续 UI 卡——写路径（toggle/description）已端到端可用，上游 prompt 经 MCP 面与 REST `GET /servers/:s/prompts`（新命令 list_server_prompts）可读。

> 基线：上游 `77181050`；桌面 Rust 859 passed / 0 warning、前端 147 files / 2844 tests、i18n 10 语 2807 键、servers.json 404 键。

### T17.1 ✅ 仪表盘滚动收容 + 窄屏换行（#1931，UI 5 文件）——2026-12-23 完成
- **目标**：①`layout/Content.tsx`：main 加 `relative`，内层 div 结构对齐上游；②`index.css`：`@container (max-width:980px)` 下 `.hub-server-card-row` flex-wrap 规则（首列 100%、状态/可见性 cell 自适应、末列右靠）；③Dashboard/ServersPage/UsersPage 对应类名调整（去固定 gridTemplateColumns 内联、改容器查询类）。
- **前置**：无。**落点**：桌面 5 文件全部存在，逐 hunk 对齐；ServerCard 相关行类名在桌面定制文件中**手动合并**（禁 cp）。
- **验收**：tsc 0 error + 全量 vitest；人工冒烟：窄窗口（<980px）服务器卡片行换行不溢出、仪表盘无双重滚动条。
- **回归**：全量 vitest。

### T17.2 ✅ 分组路由解析优先级 + 命名冲突校验（安全合并，Rust）——2026-12-23 完成
- **目标**：①解析优先级：scope 解析（rmcp_bridge / skill_mcp_tools::route_group / skills_delivery_of_scope / http_server 各 find 点）统一 **id 精确匹配优先，name 匹配受 enableGroupNameRoute 门控**（上游 findRouteGroup 语义；桌面现 `name=? OR id=?` 单 SQL 无优先级——UUID 形 scope 不得走 name 分支）；②建组/改名拒绝路由命名空间冲突：名字为 UUID 形（`is_group_route_id`）或与既有 **server 名**相同 → 报错（`validate_group_name` 扩展，create/update 两路径）。
- **前置**：无。**注意**：桌面 `find_by_name_or_id` 被 bearer allowed_groups、$smart、admin MCP 等多处复用——改优先级须全链路核查（grep 全部调用点），不得破坏 legacy 同名分组。
- **验收**：cargo 新增单测（UUID 形名字拒、server 同名拒、id 优先解析矩阵）；全量 cargo test --lib。
- **回归**：cargo test --lib + 全量 vitest。

### T17.3 ✅ REST 工具会话按认证主体隔离（GHSA-qmg2-57qr-9pp3，Rust）——2026-12-23 核查关卡（已对齐）
- **目标**：核查桌面 REST/OpenAPI exec 面（`openapi_exec_*` → pool/openapi_transport）上游 cookie 会话键控：①若存在跨调用方共享会话键（合成 id / 无键）→ 会话键改为按认证主体派生（route + user/bearerKey/principal + `x-session-id` 头，hash）；匿名 → 一次性键（用后释放）；②有界复用（临时客户端用完释放）。
- **前置**：**核查先行**——先确认桌面 openapi 上游 cookie 会话是否按请求/按主体隔离（openapi_transport.rs cookie jar 生命周期），把核查结论写进实施记录再动刀；若桌面架构（共享 pool 客户端、无 per-session cookie jar）天然无此泄漏，则记录证据链后关卡（⛔ 同 T15.10 判例）。
- **验收**：核查记录 + 按结果的单测/关卡证据链。
- **回归**：cargo test --lib。

### T17.4 ✅ 凭据绑定 + OAuth token 目的地变更失效（GHSA-697w + GHSA-q3f8，Rust）——2026-12-23 完成
- **目标**：server 更新时若 `url` / `openapi.url` / `server_type` / `credential_template` 任一变更（非改名）：①清除该 server 的全部用户凭据绑定（user_prefs credentials_for_connection 存储面——查其表结构后删行）；②清除该 server 的 oauth_upstream_tokens 行（refresh token 不得跨目的地重放，GHSA-q3f8 桌面等价）。参照上游 suspendForUpdate 语义：写失败且原配置未变则可容忍（桌面单机 sqlite 可简化为更新成功后删除，记录取舍）。
- **前置**：无。**落点**：commands 层 update_server（或 server_service::update）成功路径后置清理；前端无需改（绑定面板下次读取自然为空）。
- **验收**：cargo 单测（url 变更 → 绑定+token 清空；仅改名/描述变更 → 保留）；全量 cargo test --lib。
- **回归**：cargo test --lib。

### T17.5 ✅ 位置凭据禁止引入命令行选项（GHSA-52c5-p3v8-p9vm，Rust 小卡）——2026-12-23 完成
- **目标**：`pool.rs resolve_credential_slots` 的 args 替换：替换后若 arg 以 `-` 开头且原文含 `{{args.*}}`/`{{cred.*}}` 占位（即位置凭据变成了选项）→ 返回错误（拒绝启动该连接），对齐上游 credentialTemplate.ts 守卫。env/headers 替换不受限。
- **前置**：无。
- **验收**：单测（绑定值 `--evil` + args 模板 `{{args.TOK}}` → Err；值 `plain` → Ok；env 槽值 `--x` → Ok）；全量 cargo test --lib。
- **回归**：cargo test --lib。

### T17.6 ✅ 活动/用户/密钥表格容器查询化（#1932，UI 改版 8 文件桌面子集）——2026-12-23 完成
- **目标**：①`index.css`：`.hub-grid-users`（三档 @container 580/780px）+ `.hub-grid-groups`（700px）+ ActivityPage 表头/行样式类；②ActivityPage：TH_STYLE 表头、Eye 查看钮、`@container` 网格、去 sticky/横向滚动；③UsersPage：447 行重排对齐（容器查询网格 + 结构）；④UserGroupsPanel/BearerKeysSection：同类网格化；⑤Dashboard：recent servers 块去内联 gridTemplateColumns + sticky；⑥i18n 2 键（`call`/`source`，按上游命名空间落位）×10 语。
- **前置**：无（与 T17.1 同文件 index.css/Dashboard/UsersPage——**T17.1 先行**）。**落点**：桌面无 AuditPage（跳过）；UsersPage/UserGroupsPanel/BearerKeysSection 为桌面定制面，**逐 hunk 手动合并**。
- **验收**：tsc 0 error + 全量 vitest + i18n 10 语 PASS；人工冒烟：用户页/活动页窄容器下列列渐进隐藏、查看钮可见。
- **回归**：全量 vitest + i18n-check。

### T17.7 ✅ 设置同步 reconcile 用户组（#1940，Rust 中卡）——2026-12-23 完成
- **目标**：settings_import 增加声明式 `userGroups[{name, description?, members?}]`：①导入/同步事务内 upsert 用户组（findByName → create/update description）；②members 语义：缺省 = 不动（他处管理），`[]` = 撤销该来源全部成员，非空 = 重建（`setUserGroupMembersForSource` 等价）；③种子顺序：仅创建被 membership 行引用的组（失败不留孤儿）；④与既有 users 导入（user_groups: None）打通。
- **前置**：核查桌面 user_group_service 现有 API（create/update/成员设置函数名）。
- **验收**：cargo 单测（声明建组/描述更新/members 三态/孤儿防护）；全量 cargo test --lib。
- **回归**：cargo test --lib。

### T17.8 ✅ servers.json health-vietnam 官方版替换（#1844，数据卡）——2026-12-23 完成
- **目标**：桌面 `src-tauri/runtimes/servers.json` 的 health-vietnam 条目（早期远端贡献者版本）**逐字节替换**为上游官方版（含 tools=[]/examples/is_archived/新 categories/homepage/author 等）。键总数不变（404）。
- **前置**：无。
- **验收**：与上游 `git show 72e17db5:servers.json` 该条目 deep-equal；`cargo test --lib market` 7 passed。
- **回归**：`cargo test --lib market`。

### T17.9 ✅ 日志/技能文件查看器满视口（#1944，UI 4 文件）——2026-12-23 完成
- **目标**：①LogsPage：页根 `h-[calc(100dvh-96px)]` + `-mb-10`（抵消 Content pb-16）+ flex 链（hub-card `flex min-h-0 flex-1 flex-col`）；②LogViewer：去 `maxHeight:calc(100vh-300px)` 硬编码 → `min-h-0`（滚动交给父级）；③SkillsPage 技能文件阅读区：lg 断点满高（`lg:min-h-0 lg:flex-1` + 阅读容器 `lg:max-h-none lg:flex-1`）——桌面无 SkillFileBrowser.tsx，按桌面技能详情落点映射；④附上游 docs/agents「Full-height viewers」约定到桌面 AGENTS.md（若存在对应章节）。
- **前置**：T17.1（Content.tsx 结构先行）。
- **验收**：tsc 0 error + 全量 vitest；人工冒烟：日志页在不同窗口高度下卡片底边贴近视口底部、内部滚动、无死区。
- **回归**：全量 vitest。

---

## 批次 B18 —— 上游 prompt 代理补齐（#281 镜像，2026-12-23 立项）

> **背景**：§25.1#4 复核确认——上游 prompts 面自 #281（6020611f，2025-08-20）起为「内置 + 上游服务器代理」双源，桌面从 init 起从未镜像上游代理面（mcp 层 0 处 prompt 引用；`ServerInfo.prompts` 仅 builtin 填充；前端 togglePrompt 为无服务端消费的残留 UI）。经用户裁定**补做**，拆两卡。#1921 的 on_demand 保活守卫**必须随 B18.1 同卡落地**（备忘解除）。

### T18.1 ✅ 上游 prompt 代理核心面（#281 核心，Rust 大卡）——2026-12-23 完成
- **目标**：①`mcp/client.rs` transport trait +`list_prompts()`/`get_prompt(name, args)`（stdio/sse/streamable-http 各实现，rmcp 原生支持）；②`mcp/pool.rs` PoolEntry +`prompts` 缓存字段（对齐 tools 模式），+`list_prompts_for`/`call_prompt_for`，连接成功时随 tools 一起填充；③`mcp/on_demand.rs` +`get_prompt_on_demand`——**复用 `run_call` 的 RAII `in_flight` 守卫**（与 tool/resource 同语义，#1921 桌面等价物，禁止后补）；④`services/rmcp_bridge.rs` `list_prompts`（:2556）builtin 后追加各可见服务器 prompt（scope/bearer/分组可见性过滤对齐 tools 链），`get_prompt`（:2614）builtin 未命中分支改为定位持有服务器→常驻走 pool、on-demand 走 on_demand 路径；⑤`models/server.rs` :599 `ServerInfo.prompts` 注释与语义更新。
- **边界（卡内必须保持）**：$smart scope 继续**排除** prompt（bridge 现有 list/get 双短路不动）；prompt 参数为 LLM-bound 内容，过与 tool call 相同的凭据注入面；多服务器同名 prompt 解析优先级对齐上游 group 内解析规则（#1931 时代语义）。
- **前置**：无（与 B17 无文件交集，可穿插）。
- **验收**：cargo test --lib 全绿 + 新增测试（pool prompts 缓存、on_demand 守卫与 idle 竞态、bridge 双源 list/get、$smart 排除、同名优先级）；cargo check 0 warning。
- **回归**：全量 cargo test --lib。

### T18.2 ✅ prompt 配置消费 + freshness + REST 收尾（#281 周边，Rust 中卡）——2026-12-23 完成
- **目标**：①`server_tool_config_service.rs` serve 路径消费 `item_type="prompt"` config（enabled/disabled + 自定义 description，对齐上游 `serverConfig.prompts`）——激活前端 togglePrompt/updatePromptDescription 残留 UI，**无需新前端**；②`list_freshness` +`"prompts"` kind；③REST 面：prompt 列表/详情端点（对齐上游 promptController，桌面路由映射进 tauriClient/http_server 按桌面惯例裁剪）。
- **前置**：T18.1。
- **验收**：tsc 0 error + 全量 vitest（前端 toggle 链路打通）；cargo test --lib 全绿；i18n 若有新键按 10 语纪律。
- **回归**：全量 vitest + cargo test --lib。

---

## 执行顺序定案

**B17**：T17.8（数据卡，当场可做）→ T17.5（小卡）→ T17.2 → T17.4 → T17.3（核查先行）→ T17.7 → T17.1 → T17.9 → T17.6（UI 三卡连续，同文件序）。
**B18**：T18.1 → T18.2（T18.1 与 B17 无文件交集，可穿插；T18.2 严格后置）。
**并行遗留**：`impl_runbook_pending_20261221.md` 的 **T16.2 / T16.5 / T16.7 / T16.8 / T16.9** 继续有效，可与 B17 小卡穿插（无文件交集时）。

---

## §26 增量十四核查（2026-12-23；基线 77181050 → 2954b62b，4 commit）

### 26.1 逐 commit 判定

| # | commit | PR | 判定 | 说明（桌面落点/证据） |
| --- | --- | --- | --- | --- |
| 1 | 2954b62b | #1941 | ✅ 已对齐（无需改动） | Skills 存储拒绝访问时保持全局 MCP 会话可用——上游 `shouldExposeSkillTools` 对 `listSkillSnapshots` 抛出的 EACCES/EPERM 容错（组路由仍 fail-closed 抛出，仅全局路由降级为不广告技能工具）。桌面 `skill_mcp_tools.rs` `should_expose_skill_tools`（:261）→ `visible_skills`（:218）→ `list_library(app).await.unwrap_or_default()`：**错误路径天然降级为空 Vec**（含 library_dir 权限错误、DB 错误、`verified_exports_by_skill` 错误），`walk_files` 对不可读目录 `continue` 跳过——上游修复点桌面 Rust 错误处理天然满足，无 throw 路径。语义差异核对：上游组路由（group 非空）仍抛错=fail-closed，桌面组路由走 `published_skills`（DB 读，错误同样降级空）+ 前置 `key_has_group_grant` 门，授权语义不受影响 |
| 2 | b7d576a5 | #1953 | ⛔ 不做 | axios 1.20→1.21 依赖 bump——上游 Node 服务端依赖，桌面 Tauri/Rust 无此依赖面 |
| 3 | 53c61a07 | #1952 | ⛔ 不做 | hono 4.13.16→4.13.26 依赖 bump——上游 HTTP 框架依赖，桌面用 axum（http_server.rs），无面 |
| 4 | 8922f3a5 | #1950 | ⛔ 不做 | better-auth 1.7.7→1.7.16 依赖 bump——上游认证框架依赖，桌面认证为自研 bearer/session 体系，无面 |

### 26.2 UI 变更专项结论（用户问询点）

**本轮无 UI 变更**：4 commit 中唯一产品 commit #1941 仅改 `mcpSkillTools.ts`（15 行容错逻辑）+ 集成测试，无任何前端文件。无需补 UI 卡。

### 26.3 结论

增量十四 **0 张新卡**：1 项已对齐（#1941，桌面错误降级语义天然覆盖）、3 项依赖 bump 无面。待做盘不变：**B17 九卡 + B18 两卡 + T16 遗留五卡 = 16 张**。


---

## §27 增量十五核查（2026-12-23；基线 2954b62b → 09275382，3 commit）

### 27.1 逐 commit 判定

| # | commit | PR | 判定 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | 8ef43d2f | #1945 | ✅ 做 → **T17.10**（数据卡，当场完成） | servers.json +imagineart（ImagineArt MCP，媒体生成，无 tools/arguments 字段，examples 2 条） |
| 2 | d5ae8438 | #1947 | ✅ 做 → **T17.10** | servers.json +magic-hour（Magic Hour，视频创作，tools=[]，examples 2 条） |
| 3 | 09275382 | #1948 | ✅ 做 → **T17.10** | servers.json +seo-aeo-geo（SEO·AEO·GEO 优化，tools=[]，examples 2 条） |

### 27.2 UI 变更专项结论（用户问询点）

**本轮无 UI 变更**：3 commit 全部只改 servers.json（纯目录数据），无前端文件。

### 27.3 额外发现与修正（核查疏漏回补）

**floo / getyoutubetranscript 两条目遗留漂移**：T17.8 只对 health-vietnam 做了逐字节替换 + 键集校验，未做全文件 per-entry deep-equal——本次核查发现这两个条目桌面版与上游存在实质差异（floo：author/display_name/examples 3→1/installations 结构/license/repository 等；getyoutubetranscript：description/installations 描述）。**已一并以上游官方版修正**，并完成全文件 407 条目 deep-equal 校验（origin/main 逐条目相等）。后续 servers.json 同步一律以「全文件 deep-equal」为验收标准，不再单条目替换。

### T17.10 ✅ servers.json 增量十五合并（#1945/#1947/#1948 + 漂移修正，数据卡）——2026-12-23 完成
- **结果**：+magic-hour/imagineart/seo-aeo-geo 三条目（verbatim）；修正 floo/getyoutubetranscript 漂移；404→407 键，全文件与 origin/main deep-equal。
- **验收**：market 25 passed；键集与逐条目均与 `origin/main:servers.json` 相等。

### T17.11 ✅ 桌面远程仓库 servers.json 社区更新合并（2026-12-23 完成）
- **来源**：`origin/main`（skrstop/MCPHub-Desktop）根路径 servers.json 两笔社区 PR：db3f832（health-vietnam v1.2.0：12 tools/60 calculators/52 quizzes，同作者 claude@healthvietnam.com）、0c660e2（+magic-hour）。
- **比对结论**：magic-hour 与上游 #1947 完全一致（T17.10 已并入，无操作）；**health-vietnam v1.2.0 采纳**——同作者比上游官方版（tools=[]）更新的实质内容（12 个真实工具定义 + arguments）；floo 远程为旧版**不采纳**（本地已是上游最新）；远程 392 键 ⊂ 本地 407 键，无远程独有条目。
- **结果**：407 键 = 上游 main 406 条目 + health-vietnam v1.2.0（桌面目录对上游的唯一有意偏离，来源为桌面社区 PR）。market 25 passed。
- **注意**：远程 PR 改的是根路径 servers.json（旧目录位置），桌面应用实际消费 `src-tauri/runtimes/servers.json`（market_service include_str!）——合并已落到消费路径。

### T17.11 补充（2026-12-23）：分支级合并完成
- 本地工作先以 `3c8f110` 提交（B14–B17 全量 + 目录合并 + 冒烟文档），随后 `git merge origin/main`——git 沿 servers.json 重命名（根路径 → src-tauri/runtimes/）产生唯一冲突，取 ours（本地 407 键已含远程全部内容）解决；根路径 servers.json 随重命名删除，**双目录并存问题就此消除**，后续远程目录 PR 将直接改 runtimes 路径。
- 已推送：`9ed8638..1529329 main -> main`。合并后 market 25 passed。
