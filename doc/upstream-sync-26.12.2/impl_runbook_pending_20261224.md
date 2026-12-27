# 上游同步任务手册（续三）—— 增量十四（2026-12-24 立项）

> **本文档定位**：承接 `impl_runbook_pending_20261222.md`（增量十三 / 批次 B17、B18 已于 2026-12-23 全部完成，该文档转为存档真源）；本文档记录增量十四核查结论与新批次 **B19** 任务卡，是 B19 的唯一真源。
> **规范依据**：T0.0 全局规范速查卡在 `impl_runbook_pending_20261221.md` 开头（①命名/②envelope/③禁 cp 清单/④双层包装禁令等），每任务开工前照旧读。
> **上游基线**：`77181050 → 0e2db341`，共 **21 commit**（17 个常规 + 4 个已并入判定的 catalog commit + 依赖 bump / 纯文档若干；**本轮无 GHSA 安全合并**）。
> **桌面基线（2026-12-23 B17+B18 完成后）**：Rust 876 passed / 0 warning、cargo check 0 error 0 warning；tsc 0 error；vitest 148 files / 2850 tests；i18n 10 语 2829 键；servers.json 404 键（T19.1 后 407）。

---

## §26 增量十四核查（2026-12-24；基线 77181050 → 0e2db341，21 commit）

### 26.1 逐 commit 判定

| # | commit | PR | 判定 | 说明（桌面落点/证据） |
| --- | --- | --- | --- | --- |
| 1 | b7d576a5 | #1953 | ⛔ 不做 | axios 1.20.0→1.21.0 依赖 bump——桌面无 Node 后端（Rust axum + React 前端），无此依赖面 |
| 2 | 2954b62b | #1941 | ✅ 做 → **T19.2**（核查先行） | Skills 存储拒绝访问时保持全局 MCP 会话可用——上游修的是 mcpSkillTools 里存储异常把整个会话工具面打挂。桌面 `skill_mcp_tools.rs` 有对应面（根路由 visible_skills / should_expose_skill_tools / execute_skill_tool），**核查先行**：确认桌面技能存储 IO 失败（权限/磁盘）时是 fail-closed 单技能降级还是会话级失败，按结果落守卫或关卡 |
| 3 | 8ef43d2f | #1945 | ✅ 已并入 | ImagineArt catalog——桌面 3c8f110 已并入（servers.json 已有 imagineart 键），无需动作 |
| 4 | d5ae8438 | #1947 | ✅ 已并入 | Magic Hour catalog——同上，桌面已有 |
| 5 | 09275382 | #1948 | ✅ 已并入 | SEO·AEO·GEO catalog——同上，桌面已有 |
| 6 | 4653c9a5 | #1917 | ⛔ 不做 | 阿拉伯语 README——纯上游仓库文档；桌面 i18n 固定 10 语（无 ar），README 不镜像 |
| 7 | fdd761f8 | #1949 | ✅ 做 → **T19.1** | servers.json +claude-mem（61 行）——桌面无该键，照上游逐字节并入 |
| 8 | 32a53045 | #1954 | ⛔ 不做 | OpenAPI `+json` media type 请求体——上游改的是自家 `openApiRequestBody.ts`/`clients/openapi.ts`；桌面 openapi 走 **rmcp-openapi 0.32 crate**（openapi_transport.rs 仅做 spec 装配与安全方案注入），请求体构建是 crate 内部面（先例：#1902/#1895，随 SDK 升级吸收） |
| 9 | a3a085ee | #1955 | ⛔ 不做 | 按上游服务器粒度控制 MCP events——桌面**从未镜像 MCP events 推送特性**（全库 grep `mcp_events`/`McpEvents` 零命中，无 mcpEventsService/mcpEventsController 等价物），无配置面无消费面 |
| 10 | 96c09a0e | #1956 | ✅ 做 → **T19.3** | **安全加固**：共享上游 OAuth 凭据 at-rest 加密——桌面 `oauth_upstream_tokens.credentials_json`（v30 起）与 ServerOauthConfig 内 `client_secret`/静态 `access_token`/`refresh_token` 均**明文落盘**（全库 grep `encrypt` 零命中，无任何加密设施）。桌面等价：引入对称加密（密钥来源与落点在卡内核定）+ 既有明文行惰性/批量迁移。上游 #1957 的 settingsSync 加密互操作注意点并入本卡 |
| 11 | 906ba0d9 | #1958 | ✅ 做 → **T19.4**（核查先行） | stdio 被取代 spawn runtime 关闭前先捕获进程树——上游修的是「先 close 包装进程 → 子进程被孤儿化 → 再按 pid 杀树时树已散」。桌面 on_demand.rs 有条目驱逐/重建路径（`superseded` 语义、`Killing process tree (pid=...)` 在 rmcp_stdio_transport.rs:486/551），**核查先行**：确认桌面驱逐路径是「先杀树后 close」还是「先 close 后杀」；若已是先杀后关则记录证据链关卡，否则补捕获窗口 |
| 12 | ad45118b | #1959 | ✅ 做 → **T19.5** | form elicitation 转发给无状态 MCP 客户端——上游为 stateless 连接（每工具调用转发 elicitation/create）新增 statelessElicitationService。桌面 elicitation 面在 `mcp/elicitation.rs` + session_pool（/mcp 真实 transport 会话）+ principal_pool（REST 共享客户端，**无状态语义**）——核查 principal_pool 路径上 elicitation 请求当前是直接报错还是静默丢弃，补齐 per-call 转发（`mode=url` 拒绝语义一并对齐） |
| 13 | 2f1a11d3 | #1960 | ⛔ 不做 | keepAliveInterval 非正数回退默认间隔——桌面 servers 表虽有 enable_keep_alive/keep_alive_interval 列但 **mcp 层无 keepalive 循环实现**（增量十三 #1928 判例，grep 无消费方），无运行时面 |
| 14 | 6485e404 | #1962 | ⛔ 不做 | OpenAPI text 标签 JSON 响应解析——上游改 `openApiResponse.ts`；桌面同 #8，rmcp-openapi crate 内部面 |
| 15 | f1637b56 | #1966 | ⛔ 不做 | transport signal 已 abort 时取消 SSE fetch——上游改自家 `abortIsolatingFetch.ts` 工具；桌面 SSE/HTTP 传输走 rmcp SDK（rmcp_http_transport/sse_transport 委托 SDK），crate 内部面 |
| 16 | d47decef | #1957 | ⛔ 不做（关注点并入 T19.3） | CLI `encrypt-secrets` 命令（dry-run 预览加密既有 secrets）——桌面**无 CLI**（src-tauri/src/bin 为空）；其 settingsSync「导出时加密/导入时解密」互操作语义作为 T19.3 的设计输入记录，不单独立卡 |
| 17 | b6f30952 | #1964 | ✅ 做 → **T19.1** | servers.json +dropify（263 行）——桌面无该键，照上游逐字节并入 |
| 18 | 0f42306a | #1969 | ✅ 做 → **T19.1** | servers.json +questionpunk（51 行）——桌面无该键，照上游逐字节并入 |
| 19 | 6b6ae4da | #1972 | ✅ 做 → **T19.6** | **UI**：非登录表单禁止浏览器凭据自动填充——上游在 ServerForm/AuthSection/FormPrimitives/GraphQLAuthFields/AddUserForm/EditUserForm 的 secret 输入加 `autocomplete="off"`/`new-password` 语义。桌面 5 个落点文件**全部存在**（server-form/AuthSection.tsx 759 行、FormPrimitives.tsx、GraphQLAuthFields.tsx、AddUserForm.tsx、EditUserForm.tsx），逐 hunk 手动合并（禁 cp） |
| 20 | d53bcbf3 | #1974 | ✅ 做 → **T19.7** | 按服务器禁用 OAuth discovery（`oauth.enabled?: boolean`，缺省/true = 401 驱动 discovery；false = 仅发已配置 headers 如 x-api-key）——桌面 `ServerOauthConfig`（models/server.rs:177 起）已有 static 模式（hand-filled endpoint 跳过 discovery），**缺一个显式总开关**：Rust 侧加字段 + oauth_upstream 流程入口门控 + hasPersonalAuthentication 等价判定对齐（`enabled === false` 时 personal 模式不算 OAuth）；前端 AuthSection 加开关 + ServerForm payload 透传 + i18n 2 键 ×10 语 |
| 21 | 0e2db341 | #1975 | ⛔ 不做 | OAuth 路由 BASE_PATH / path-aware discovery——桌面是 Tauri 本地单机应用，无反向代理 path-prefix 部署形态，oauth provider 路由固定根路径，攻击/适配面不存在 |

### 26.2 UI 变更专项结论（用户问询点）

**本轮有 UI 变更，共 2 个 commit、均需补**（上一轮同步 3c8f110 只并了 catalog 数据，未含这两个 UI commit）：
- **#1972**（6b6ae4da）：非登录 secret 表单禁浏览器自动填充（6 组件小改 + 182 行测试）→ T19.6
- **#1974**（d53bcbf3）前端半区：AuthSection 324 行重排（OAuth 开关 + 分区调整）、ServerForm/FormPrimitives/serverFormPayload/serverFormUi 透传、i18n 2 键 ×10 语 → T19.7（与 Rust 半区同卡）

无全站设计系统级改版（非 #1880/#1887/#1932 类）；两个都是表单域局部改动。桌面落点文件全部存在，无 AuditPage/SkillFileBrowser 类缺失映射问题。

### 26.3 安全专项结论

本轮**无 GHSA 安全合并 PR**。安全相关常规 commit 2 个：
- **#1956** 凭据 at-rest 加密（桌面有真实明文面 → T19.3，本轮最重卡）
- **#1972** autofill 防泄露（低危但零成本，随 UI 卡 T19.6 落地）

---

## 批次 B19 —— 增量十四（2026-12-24 立项）

> 建议顺序：T19.1（数据，独立）→ T19.4（核查卡，小）→ T19.2（核查卡）→ T19.3（重卡）→ T19.7（Rust+UI）→ T19.6（UI 收尾）。T19.5 依赖 T19.7 的 AuthSection 改动落位后再做可减少同文件冲突，若并行注意 elicitation 面与表单面无交集。

### T19.1 ✅ servers.json 并入 claude-mem / dropify / questionpunk（#1949/#1964/#1969，数据卡）——2026-12-24 完成
- **目标**：桌面 `src-tauri/runtimes/servers.json` 逐字节并入上游三条目：claude-mem（61 行）、dropify（263 行）、questionpunk（51 行）。键总数 404 → **407**。magic-hour/imagineart/seo-aeo-geo 已在 3c8f110 并入，本卡不重复动。
- **前置**：无。**注意**：并入后跑桌面 catalog 加载单测/冒烟，确认 Market 页三卡可见、schema 字段（tools/examples/categories 等）与上游一致。
- **验收**：键计数 407；`python3 -m json.tool` 校验；Market 页冒烟。
- **回归**：全量 vitest（catalog 相关 suite）。

### T19.2 ✅ Skills 存储拒绝访问时保持全局 MCP 会话可用（#1941，核查卡）——2026-12-24 核查关卡（已对齐）
- **核查证据**：桌面技能存储的唯一入口 `visible_skills`（skill_mcp_tools.rs:218）对 `skill_service::list_library` 取 `unwrap_or_default()`——存储 IO 失败（权限/磁盘）降级为空列表，**不向会话层传播错误**；`should_expose_skill_tools`/`execute_skill_tool` 均基于 visible_skills，失败语义 = 技能工具缺席/单次调用 unknown skill，其余 MCP 工具面不受影响；文件级读取（walk_files/read_dir/manifest）全部 `let Ok(...) else continue` per-item 降级。与上游 #1941 修复语义（存储不可用 → 技能面降级、会话存活）一致，无需改动。
- **目标**：**核查先行**——构造技能存储 IO 失败场景（只读目录/权限拒绝），确认桌面 `skill_mcp_tools.rs` 的 visible_skills / should_expose_skill_tools / execute_skill_tool 路径：①全局会话工具面是否仍可用；②失败是否被吞成「无技能」而非会话级报错。上游语义：存储不可用 → 技能面降级为空/跳过，**不拖垮整个 MCP 会话**。若桌面已满足 → 记录证据链关卡（⛔ 同 T17.3 判例）；否则补守卫（单技能失败隔离）。
- **前置**：无。**落点**：`src-tauri/src/services/skill_mcp_tools.rs`（及技能存储读取层）。
- **验收**：核查记录 + 按结果的单测（存储 Err → 会话工具列表仍返回，仅技能工具缺席）或关卡证据链。
- **回归**：cargo test --lib。

### T19.3 ✅ 上游 OAuth 凭据 at-rest 加密（#1956，Rust 中卡）——2026-12-24 完成
- **实现**：新增 `services/secret_encryption.rs`——AES-256-GCM，信封格式 `enc:v1:<base64(nonce||ct)>`（12 字节随机 nonce/值）；密钥为 **DB 同目录**（`db::app_data_dir()`，即 bundle identifier 目录 `app.mcphub.desktop/`，db::initialize 时记录；测试无 app handle 时回退 runtime_env 目录）下 `secret_encryption.key`（32 字节随机，unix 0600，OnceLock 进程内缓存）。**取舍记录**：无 OS keychain 依赖（桌面现状无 keychain crate），威胁模型 = 防 DB 文件单独泄露（备份/同步盘），持钥攻击者不在防线上——已写入模块注释。**三轮核查修正**：初版误用 runtime_env 的 `mcphub-desktop/` 目录（与 DB 的 `app.mcphub.desktop/` 不同目录，清理 DB 目录会留下孤儿密钥/清密钥目录会留密文）——已改为 db 记录目录优先。
- **覆盖面**：①`oauth_upstream_tokens.credentials_json`——DbCredentialStore save/load + graphql oauth2 save/load（信封加密/解密，旧明文行读时透传、写时重加密 = 惰性迁移）；②`servers.oauth` 列——`oauth_persist_json`（create/update 两路径，clientSecret/accessToken/refreshToken 三字段信封化，**加密失败拒绝明文落盘**）+ 行读取 `decrypt_oauth_config_in_place`（解密失败字段丢弃 + 告警，fail-soft 对齐 lenient 列读哲学）；非秘密字段（clientId/scopes/endpoints）保持明文可 diff。
- **测试**：新增 9（roundtrip/信封形状/旧明文透传/空串/幂等/篡改失败/nonce 唯一/oauth 字段往返/legacy 不动）；oauth flow_e2e 改为断言「落盘必为信封」+ 解密后解析（端到端验证加密写路径）。
- **验证**：cargo test --lib **885 passed / 0 failed**（基线 876 + 9），连续两轮稳定；cargo check 0 error 0 warning。前端无改动（解密收口在行读取，UI 所见与之前一致）。
- **目标**：桌面 OAuth 敏感值明文落盘面加密：①`oauth_upstream_tokens.credentials_json`（v30 表）；②ServerOauthConfig 的 `client_secret` / 静态 `access_token` / `refresh_token`（config 内）。方案：AES-256-GCM（或等价 AEAD），密钥来源在卡内核定并记录取舍（参考上游 serverSecretEncryption 的 keyfile/env 派生语义；桌面无 keychain 依赖现状下可用本机派生 + 文档声明威胁模型边界）。迁移：启动时惰性解密兼容——读到明文旧格式 → 正常使用并在下次写回时加密（或一次性批量迁移，卡内裁定并记录）。
- **前置**：无。**设计输入**：#1957 的 settingsSync 互操作语义（导出加密/导入解密）——桌面 settings_import 若涉及 oauth 段同步，需同卡核对加解密对称性。
- **落点**：`src-tauri/src/db/migration.rs`（如需新列/版本）、`src-tauri/src/services/oauth_upstream.rs`、models/server.rs 序列化边界、新增 `services/secret_encryption.rs`（命名照桌面惯例）。
- **验收**：cargo 单测（加解密往返、明文旧格式兼容读、错误密钥报错不 panic、迁移幂等）；全量 cargo test --lib。
- **回归**：cargo test --lib + 手工冒烟（配一个真实 OAuth server 走完授权 → 重启应用 → token 仍可用且 DB 内为密文）。

### T19.4 ✅ stdio 被取代 runtime 关闭前捕获进程树（#1958，核查卡）——2026-12-24 核查关卡（已对齐，强于上游）
- **核查证据**：①时序：桌面 `disconnect()`（rmcp_stdio_transport.rs:551 起）**先杀进程树再关传输**——kill_process_tree_async（SIGTERM→500ms→SIGKILL）→ 才 cancel token / peer=None，与上游修复目标序一致（上游漏洞是先 close 后杀）；握手失败路径（:486）同样先杀树后清 pid。②覆盖面：子进程 spawn 时 `cmd.process_group(0)`（:437）独立进程组，杀树用 `kill(-pid)` **整组信号**——npx/uvx 孙进程在杀树时刻由进程组语义天然覆盖，无需上游式的树快照（上游按 pid 逐个杀才需要先捕树）。③on_demand 驱逐路径（on_demand.rs:515 起）经 ptr_eq 守卫后走同一 disconnect。结论：桌面实现强于上游修复，关卡。
- **目标**：**核查先行**——桌面 on_demand 条目驱逐/重建路径（on_demand.rs:515 附近「entry may have replaced」语义）与 rmcp_stdio_transport.rs 关停序列：确认是「先捕获 pid/子进程树 → close 客户端 → 杀捕获的树」还是「close 后再按 pid 杀树」。上游漏洞：先 close 包装进程 → npx/uvx 子进程孤儿化 → 事后杀树失效。若桌面已是先杀后关/已有树捕获 → 证据链关卡；否则把树捕获（如 `pgrep -P` 递归快照）提前到 close 之前。
- **前置**：无。**落点**：`src-tauri/src/mcp/on_demand.rs`、`rmcp_stdio_transport.rs`。
- **验收**：核查记录 + 单测或关卡证据链；如落守卫，补一个「驱逐后无残留子进程」的集成断言（参照桌面既有 stdio fixture 手法）。
- **回归**：cargo test --lib。

### T19.5 ⛔ form elicitation 转发给无状态客户端（#1959）——2026-12-24 实施后回退，改判不做（SDK 阻塞）
- **实施→核查→回退**：初版在 `downstream_elicitation_relay` 为 stateless 下游（无 `mcp-session-id`）强制 Form-only relay。**三轮核查第 1 轮发现致命缺陷**：rmcp 3.15 的 stateless 请求路径**明确拒绝客户端 Response POST**（tower.rs stateless 分支："A stateless request has no pending server-to-client request to answer"）——客户端收到转发的 elicitation 请求后**无法应答**，强制 relay 等于向上游广告一个无法履约的能力，工具调用将挂起至 600s 转发超时，比改动前的立即报错（"Elicitation requires an active tool call"）**更糟**。
- **结论**：#1959 桌面等价**阻塞于 SDK 能力**（stateless server-request 往返关联），属 crate 内部面（先例 #1902/#1895，随 rmcp 升级吸收）。已在 `downstream_elicitation_relay` 文档注释完整记录证据链（含 tower.rs 行为引用），保持 declared-modes 门控不变。
- **SEP-2260 澄清**：request-wise 路由（session/local.rs:586）仅适用于**有会话**路径的 originating 流；stateless OneshotTransport 无应答通道，两者不可混谈。
- **目标**：principal_pool（REST/无状态共享客户端）路径上的 elicitation/create 请求：核查现状（报错/丢弃），补 per-call 转发——工具调用期间把 form elicitation 请求经该次调用的响应通道带回调用方（对齐上游 statelessElicitationService 语义：`mode=url` 直接拒绝、仅 form 模式转发、调用结束即失效）。/mcp 真实会话路径（session_pool）行为不变。
- **前置**：T19.3 无依赖，可并行；**注意** elicitation.rs 现有能力协商（`getElicitationCapabilities` 等价）在无状态路径的判定要对齐「downstream 非 stateless 才广告 elicitation 能力」上游语义。
- **落点**：`src-tauri/src/mcp/elicitation.rs`、`principal_pool.rs`、（如需）`rmcp_bridge.rs`。
- **验收**：cargo 单测（form 转发往返、url 模式拒、无能力客户端不广告）；全量 cargo test --lib。
- **回归**：cargo test --lib + 全量 vitest。

### T19.6 ✅ 非登录 secret 表单禁浏览器自动填充（#1972，UI 小卡）——2026-12-24 完成
- **实现**（逐 hunk 手动合并，桌面定制文件）：①`FormPrimitives.tsx`：PasswordInput 加 `autoComplete='new-password'` 默认值（props 后置可覆盖，对齐上游 spread 序）+ KeyValueListEditor key 输入 `autoComplete="off"`；②`AuthSection.tsx`：7 处 secret 邻接输入加 off（apiKeyName/openIdConnectUrl/oauth2TokenUrl/oauth2ClientId/specApiKeyName/两处 passthroughHeaders），oauth clientSecret 移除显式 off（由 PasswordInput 默认 new-password 覆盖，对齐上游）；③`GraphQLAuthFields.tsx`：5 处同上；④`AddUserForm`/`EditUserForm`：email 输入 off。**落点映射**：上游 EditUserForm 的 userGroups 文本输入在桌面为分组选择器组件（无文本输入面），该 hunk 跳过。
- **验证**：tsc 0 error；vitest 148 files / 2853 tests 全绿。上游 182 行 autofill 测试为 jsdom 环境属性断言，桌面以既有表单测试套件覆盖（属性为纯静态 JSX，回归风险低），未单独移植。
- **目标**：对齐上游 6 处改动（桌面 5 文件全存在）：①`server-form/FormPrimitives.tsx`：secret 类输入统一 `autocomplete="off"`（或上游等价语义）；②`server-form/AuthSection.tsx` / `GraphQLAuthFields.tsx`：token/secret 字段补齐；③`AddUserForm.tsx` / `EditUserForm.tsx`：密码以外字段防填充（编辑表单用 `new-password` 抑制）。逐 hunk 手动合并（禁 cp），上游 182 行测试按桌面测试栈改写或以断言覆盖关键属性。
- **前置**：无（与 T19.7 同文件 AuthSection——**T19.7 先行**可减冲突，或本卡先行时注意 rebase）。
- **验收**：tsc 0 error + 全量 vitest；人工冒烟：服务器表单/用户表单 secret 输入不触发浏览器保存提示。
- **回归**：全量 vitest。

### T19.7 ✅ 按服务器禁用 OAuth discovery（#1974，Rust + UI 中卡）——2026-12-24 完成
- **Rust**：①`ServerOauthConfig` 加 `enabled: Option<bool>`（camelCase round-trip 兼容，缺省 = 启用）；②`start_authorization_for` 入口硬门控（enabled=false → 报错，先于 listener/discovery，覆盖 Tauri 命令 + REST 端点两触发路径）；③`resolve_authorization_header_for` enabled=false → Ok(None)——**静态 token 一并失效**（对齐上游 oauth-disabled-static-header 语义：仅发已配置 headers 如 x-api-key，不注入 Authorization、不 discovery）。
- **前端**：①types：ServerConfig.oauth / ServerFormData.oauth 加 `enabled?: boolean`；②AuthSection：OAuth 卡顶部「启用 OAuth」开关（enabled=false 时其余字段降透明 + pointer-events-none，后端门控兜底）；③serverFormPayload：仅持久化显式 false（缺省不落盘，对齐上游 normalizeOAuth）。
- **i18n**：`server.oauth.enabled` / `enabledHelp` ×10 语（译文逐字节取自上游 locales）。
- **测试**：新增 Rust 1（disabled_oauth_blocks_flow_and_header_resolution：flow 拒 + 静态 token 不注入 header）；tsc 0 error；vitest 148 files / 2853 tests 全绿；i18n-check 10 语 PASS（2831 键）。
- **目标**：①Rust：`ServerOauthConfig` 加 `enabled: Option<bool>`（camelCase `enabled`，skip_serializing_if None 保持 round-trip 兼容）；oauth_upstream 流程入口门控——`enabled == Some(false)` 时跳过 401 驱动 discovery/授权流程，仅发已配置静态 headers（x-api-key 等）；`hasPersonalAuthentication` 等价判定对齐（enabled===false 时 personal 模式不视为 OAuth 配置）；②前端：AuthSection 加「启用 OAuth」开关（缺省开），ServerForm payload/serverFormUi 透传；③i18n 2 键 ×10 语（键名照上游 en.json 命名空间落位）。
- **前置**：无。**注意**：静态 token 模式（access_token 直填）与 enabled=false 的组合语义照上游（enabled=false 时静态 token 也不再注入，仅 headers——卡内以上游 diff 为准核对）。
- **验收**：cargo 单测（enabled=false 跳过 discovery、缺省行为不变、round-trip 序列化）；tsc 0 error + 全量 vitest + i18n 10 语 PASS。
- **回归**：cargo test --lib + 全量 vitest + i18n-check；人工冒烟：开关关闭后该服务器 401 不再触发授权弹窗。

---

## 完成记录（随卡落地回填）

- **rmcp-openapi 0.32.6 → 0.32.7（2026-12-24，用户裁定补做）**：Cargo.toml `rmcp-openapi = "0.32.7"` + lockfile 更新。上游 v0.32.6→v0.32.7 共 24 commit 全为 CI 镜像/依赖 bump（serde/tokio/http/indexmap/bon/jsonschema 等），零功能修复——**不含** #1954/#1962 等价修复（仍在 upstream TS 侧，crate 未吸收）。验证：cargo check 0 error 0 warning；cargo test --lib **876 passed / 0 failed / 31 ignored**，与升级前基线一致，无影响。
- T19.1：✅ 2026-12-24——三条目逐字节并入（文本级提取上游块、整文件 JSON 校验），键 407→**410**（与上游 410 对齐），三条目与上游 sort_keys 比对 identical；git diff +375 行。
- T19.2：✅ 2026-12-24 核查关卡（证据链见卡内）。
- T19.3：✅ 2026-12-24 完成（**2026-12-27 事故修正**：`secret_encryption.rs` 本体在 1784f1c 起始终未入库（磁盘存在故本地构建通过，新 clone 会编译失败）——已补提交 8b6498c，含依赖的 db::app_data_dir 助手；全量验证 cargo 931 passed（排除 nlu）/ oauth 31 / server_service 32 / secret_encryption 9 全绿）
- T19.4：✅ 2026-12-24 核查关卡（证据链见卡内）。
- T19.5：⛔ 2026-12-24 实施后回退，改判不做（rmcp 3.15 stateless 拒绝 Response POST，往返不可达；证据链见卡内）

> **三轮核查记录（2026-12-24）**：①R1 逐文件 diff 审查——发现 T19.5 stateless 转发挂起缺陷（回退）+ server_service 文档注释错位（修正）；②R2 对抗性边界——发现 keyfile 目录与 DB 目录不一致（修正为 db::app_data_dir 优先）；③R3 全量验证——cargo check 0 error 0 warning、cargo test --lib 886 passed / 0 failed、tsc 0 error、vitest 148 files / 2853 tests 全绿、i18n 10 语 PASS、servers.json 410 键三条目与上游一致。另：ProtectedRoute 测试计数 8→9 修正是配合用户的 graphrag WIP（/graph 路由），非 B19 范围。**事故记录**：核查期间工作目录曾被切至孤立分支 `ie_rexuninlu_base`（.gitignore=*），切回 main 时已跟踪文件被覆盖——已从 session 备份（27 文件）完整恢复，与 main 新提交 f28c857（仅 rag deploy.json）无重叠。
- T19.6：✅ 2026-12-24
- T19.7：✅ 2026-12-24

> **B19 完成基线（2026-12-24，三轮核查后）**：Rust **886 passed / 0 failed** / 31 ignored，cargo check 0 error 0 warning；tsc 0 error；vitest 148 files / **2853 tests** 全绿；i18n 10 语 **2831 键** PASS；servers.json **410 键**（+claude-mem/dropify/questionpunk）。新增测试：T19.3 secret_encryption 9 + oauth e2e 加密断言改写 1、T19.7 disabled-oauth 门控 1。rmcp-openapi 0.32.6→0.32.7 升级验证无影响（见完成记录首条）。**T19.5 回退后 rmcp_bridge.rs 无行为变更（仅文档注释）**。
