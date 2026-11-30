# 全仓库 50 轮独立全量复核记录（2026-11-27）

复核面：全仓库当前状态（frontend/ + src-tauri/ + locales/ + AGENTS.md 一致性），含本轮未提交同步改动（metadata 链接 + bearer 过期 + changelog 合并）。
基线验证（R1 前实测）：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 538 passed (29 ignored)。
执行口径：每轮由全新上下文的独立复核代理执行全量审查（轮换重点域，无共享记忆），每轮串行跑 tsc + vitest 全量 + cargo test 全量；发现即亲核（真修复 / 实证否定假阳性 / 基线遗留记录不修），修复后全量测试复验。

## Round 1（2026-11-27，全新上下文全量复核）

重点域：本轮同步改动面（metadata 链接 + bearer 过期全链 + locales）。
逐文件结论：server.rs / bearer_key.rs / bearer_key_service.rs / server_service.rs / http_server.rs / migration.rs / serverMetadataLinks.ts / bearerKeyExpiry.ts / jsonImport.ts / serverFormPayload.ts / ServerForm / ServerCard / BearerKeysSection / BearerKeyRow 全部与 origin f2c0d99/a158dd4 语义对齐（三态 expires_in_days 绑定、fail-closed、常量时间比较、节流先占槽、宽松读取降级均实证核对）；Rust 13 + 前端 6 个相关单测实跑通过。

**新发现 1 项（已亲核修复）**：
- [M] `settings.bearerKeyExpirationDays` 键六语言均缺失——创建表单过期预设下拉（7/30/90/365）显示裸键名（origin 用 `bearerKeyExpirationDaysPreset`，桌面改用新键名未补翻译）→ 六语言补键（en "{{count}} days" / zh "{{count}} 天" / es/fr/tr/vi 对应复数形式）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 538 passed。

## Round 2（全新上下文全量复核）

重点域：RAG（rag/service、git、chunker、vectordb、extract/*）+ smart_routing（models/store/search/index/meta/code_mode）+ 前端 RAG/SR 组件 + EmbeddingSyncContext。
逐文件结论：extract 五模块（括号嵌套防护/解压炸弹防护/COM 配对/临时文件清理）、git.rs（凭据脱敏/askpass 转义/原子持久化）、chunker/vectordb（维度先校验/过滤器转义）、service.rs 路径安全（validate_doc_id 全入口统一）、smart_routing 五模块（salvage/ESCape 顺序/EMBED_WRITE_LOCK 防重入/ghost 清理 re-fetched/meta 工具防递归）全部 OK；前端 8 组件竞态防护（stale-scope 令牌/runId/unmount 退订）全部 OK；i18n 键 0 缺失；测试断言抽查无恒真。

**新发现 1 项（记录不修——固有取舍）**：
- [L] code_mode.rs:660-680 `run_code` 外层超时后 `spawn_blocking` 任务不可 abort，`ActiveRunGuard` 槽位最坏延迟至 bridge call 超时（120s）才释放——有界非泄漏；tokio spawn_blocking 无 abort 语义，槽位释放绑定脚本真实终止是平台约束，外层 timeoutMs（30s）与槽位释放时间的不一致记录为已知行为。

验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 538 passed。

## Round 3（全新上下文全量复核）

重点域：MCP 连接与传输（mcp/ 全部 13 文件 + rmcp_bridge + capability_snapshot_service）。
逐文件结论：client/time/stdio_transport/pool/session_pool/recovery/progress/elicitation/rmcp_stdio_transport/rmcp_http_transport/openapi_transport（SSRF fail-closed 守卫）/rmcp_bridge（bearer 先行/catch_unwind/能力协商/SEP-2322 降级/legacy ttl 改名）/capability_snapshot（scrypt 常时比较/条件 upsert/BTreeMap 指纹稳定）全部 OK；锁序、代际守卫、僵尸进程防护逐项实证。

**新发现 2 项（均已亲核修复）**：
- [M] sse_transport.rs `post_request` 回退分支（no-background-reader）发送失败与非 2xx 均不翻 `connected`——#1385 恢复调度器永不播种，服务器永久假活（修复只落在本来有 reader 兜底的分支）→ 两出口补 `connected.store(false)`，与后台 reader 分支对齐。
- [L] on_demand.rs `run_call`/`run_read` 计数块：entry 被 lifecycle 拆除（disable/reload/delete 赢得 connect-lock 竞态）且未重建时 `get_mut` 为 None 直落——对已断开客户端调用必然失败 → 补 else 分支透明重入冷启动路径（与 ptr_eq-mismatch 分支同型）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 538 passed。



## Round 4（全新上下文全量复核）

重点域：services/ A–M（app_logger/bearer_key_service/capability_snapshot/config/decision/fts/group/http_server/list_freshness/log/market/mcp_manager/mcp_tasks/mcpb/oauth_provider/oauth_upstream/prompt/resource）。
逐文件结论：http_server 鉴权分层/OAuth authorize nonce 单次消费/refresh token 家族吊销、oauth_provider SHA-256 存储/code 原子消费/CRLF 拒绝、oauth_upstream flow 所有权 ptr_eq、fts 事务内回填、log 动态 WHERE 全参数绑定、mcpb zip 防护（enclosed_name/实际字节计数）等全部 OK；SQL 注入面全量核查无用户输入拼接。

**新发现 2 项（均已亲核修复）**：
- [M] bearer_key_service::update `COALESCE(?, expires_at)` 吞掉显式 null——「清除过期时间」与「缺省保留」都绑定 SQL NULL，已过期 key 无法通过编辑恢复（本轮同步引入的回归）→ 改为三态在 Rust 侧解析（absent 先读旧行值），SQL 改纯 `expires_at = ?`；新增 `update_expiry_three_states` 回归测试。
- [L] mcpb_service::cleanup_old_mcpb_server 前缀 `starts_with` 误删互为前缀的兄弟 bundle 目录（装 `fs` 删 `server-fs-extra`，真实数据丢失）→ 改为仅精确匹配 `server-{name}` 目录（`-` 是名字合法字符，无后缀边界可用）；新增 `cleanup_respects_name_boundary` 回归测试（首版 `-` 边界方案被该测试否定后改为精确匹配）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 540 passed（+2 回归测试）。

## Round 5（全新上下文全量复核）

重点域：services/ N–Z（runtime_env/server_service/settings_import/subscription_hub/tool_call_guard/tool_policy/tool_i18n/user_service/ssrf_guard/skill_service/mcpb/mcp_tasks/mcp_manager/market/list_freshness/log/oauth_provider/oauth_upstream/openapi_schema/rmcp_bridge 抽查）。
逐文件结论：user_service 最后管理员守卫 BEGIN IMMEDIATE、ssrf_guard IP 黑名单+DNS pin、skill_service 路径复检/symlink 不 remove_dir_all、oauth_provider refresh 家族撤销、oauth_upstream CSRF/loopback 端口匹配、openapi_schema 递归深度上限等全部 OK；SQL 注入面无新发现。

**新发现 1 项（已亲核修复）**：
- [M] runtime_env.rs `resolve_command` 对 `python`/`python3`：用户选择的版本（`get_active_python() != "system"`）从不查用户安装目录 `uv_python_install_dir()`，无条件落到内置 cpython-3.14——版本选择仅对 `uv`/`uvx` 服务器生效，直接 python 服务器被内置版本遮蔽 → 新增 `find_user_python(active)`（cpython-{ver} 前缀匹配，'.'/'-' 边界防 3.1 误配 3.14，最高 patch 胜出），命中优先返回；新增 `find_user_python_tests` 回归测试（含 3.1 vs 3.14 前缀碰撞用例）。

验证备注：修复后首轮 vitest 出现 1 例偶发失败（本轮仅改 Rust，判定 flaky），复跑全绿。
修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed（+1 回归测试）。

## Round 6（全新上下文全量复核）

重点域：src-tauri commands/ 全部 + auth/ + db/（mod+migration 幂等性）+ models/ + tauriClient.ts REST→command 映射抽查。
逐文件结论：auth（dummy bcrypt 防用户名枚举/session_version 即时失效）、全部 command admin 门控完整性、runtime 下载（300MB 上限/SHASUMS 校验/zip-slip+符号链接两步逃逸防护）、updater 单飞 slot、rag/smart_routing deny-by-default scope、db 迁移 v39–v45 幂等重放安全、models camelCase 序列化与前端消费一致、tauriClient 映射逐条与 Rust 签名匹配（分页基数/Option 语义/参数名转换）——全部 OK。

**本轮 0 项新发现。**

验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 7（全新上下文全量复核）

重点域：frontend pages/（14 页）+ contexts/（14 个）+ layouts/。
逐文件结论：全部 Context 的定时器/监听器/AbortController 清理、页面级竞态守卫（fetchSeqRef/reqId/B1 单调 requestId）、LoginPage returnUrl open-redirect 防护、Dashboard/DecisionPage/ServersPage 等全部 OK；i18n 键脚本比对 0 缺失。

**新发现 2 项（均已亲核修复）**：
- [L] LogsPage:15 / ActivityPage:727 硬编码英文 "entries" 未走 i18n → 新增 `common.entries` 键（六语言）并替换两处字面量。
- [L] DecisionPage/RagPage 的 ToolsDialog 与 ActivityPage 两个 portal 弹框遮罩缺 `role="dialog"`/`aria-modal`/可访问名称（同文件详情弹框已有，行为不一致）→ 四处补齐（ActivityPage 响应弹框复用既有 `activity.viewResponse` 键）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 8（全新上下文全量复核）

重点域：frontend utils/ 全部 + hooks/ 全部 + components/ui/ 全部 + components 根目录（settings/ 除外）。
逐文件结论：tauriClient/fetchInterceptor/jsonImport/mcpConfig/serverFormPayload/mcpClientSnippets（shell 转义/TOML 引用）/toolChanges（hasOwnProperty 守卫）/DynamicForm（__proto__ 拦截）/Markdown（无 raw HTML）/externalLink（scheme 白名单）等全部 OK；hooks 清理纪律一致。

**新发现 2 项（均已亲核修复）**：
- [H] MermaidDiagram `securityLevel: 'loose'` 完全跳过 mermaid 内置 DOMPurify 消毒（mermaid 11.16.1 源码实证），而 RAG 文档可来自 git 克隆等第三方可控内容——节点标签内嵌 HTML 经 dangerouslySetInnerHTML 直达 DOM，Tauri webview 下可触达 IPC 面 → 改 `securityLevel: 'strict'`（注释同步更正「本地可信内容」的错误前提）。
- [L] users PUT/DELETE 路由未 decodeURIComponent、调用侧未 encodeURIComponent（同文件其余 39 处路由均有编解码）——特殊字符用户名路由错乱 → 路由侧补 decode、useUserData 两处调用补 encode（grep 确认无其他裸插值调用点）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 9（全新上下文全量复核）

重点域：lib.rs（invoke_handler 注册表双向 diff：194 命令零差异）/tray.rs/main.rs/tauri.conf.json/capabilities/Cargo.toml/package.json 脚本链/release.yml/密钥处理。

**新发现 7 项（4 项已亲核修复，3 项记录缓办）**：
- [H] release.yml `classify()` 把 `.dmg` 与 `.app.tar.gz` 映射到同一平台 key，sorted .sig 循环中 dmg.sig 后写覆盖——latest.json 的 macOS url 指向 dmg（Tauri v2 无法静默安装），macOS 自动更新必败；Windows `.exe.sig` 同理被 `.msi.sig` 覆盖 → classify 收窄：macOS 仅 `.app.tar.gz`、Windows 仅 NSIS `.exe`、Linux 移出 updater map。
- [M] tray.rs Windows 分支把单 `%` 列入黑名单——百分号编码链接（`a%20b`）全部被拒（`cmd /C start` 危险仅在成对 `%VAR%` 展开）→ 改为仅拒绝成对 `%` + 原 metacharacter 集。
- [L] tauri.conf.json 窗口级 `"devtools": true` 使 release 包带调试器入口 → 改 false（Cargo devtools feature 仍保留开发态可用）。
- [L] release.yml 签名私钥全文 xxd/cat/回显进 CI 日志（当前私钥本在仓库无增量泄露，但迁移 Secrets 方案时即泄）→ 移除全部密钥材料输出，仅保留长度诊断。
- [M] 记录缓办：`csp: null`（前端渲染不可信内容无第二道防线）——收窄 CSP 需运行时逐功能验证（内联脚本/资源加载面大），留待专项。
- [M] 记录缓办：capabilities `fs:scope-home-recursive` + 写/删权限组合授予 webview 整个 $HOME——收窄需逐功能确认实际路径需求（skills/RAG/日志），留待专项。
- [M] 记录缓办：updater 签名私钥无密码提交进公开仓库 + 运行时下载脚本无校验和——前者为 AGENTS.md §3.2 明文记录的用户裁定（README 自述），后者涉及三平台脚本改造与官方 SHASUMS 接入，均留待用户决策。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 10（全新上下文全量复核，脚本化审计）

重点域：locales 六语言全量一致性（键集合 diff / 空值 / 占位符一致性 / 死键扫描）。
**新发现 3 项（均已亲核修复）**：
- [M] es/fr/tr/vi 缺失全部 34 个 `settings.dataCleanup.*` 键（26.11.24 数据清理功能只补了 en/zh，四语言界面显示裸键名）→ 按 en 语义补全四语言翻译（含 `cleanupDone`/`lastCleanup` 占位符），复验六语言键集合与占位符完全一致。
- [L] es 多出 10 个 `auth.error.*` 键（上游 Better Auth 残留，桌面无此域）→ 删除对齐。
- [L] `market.clearCategoryFilter`/`clearTagFilter`/`moreTags` 三键值为空串且前端无引用（死键）→ 六语言删除。

验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 11（全新上下文全量复核）

重点域：App.tsx/main.tsx/index.html/index.css + settings/ 目录回归核查（上次战役 6 项修复逐项实证在位：纪元守卫/可见性过滤/权限预检/AND 匹配/空态/aria-label）+ 测试基建（0 个 skip 测试，唯一 .not.toThrow 语义合理）+ vite/tsconfig/package.json。

**新发现 1 项（已亲核修复）**：
- [L] index.html splash 背景硬编码亮色且无主题检测——暗色用户每次启动闪白（ThemeContext 挂载后才加 `.dark`）→ 新增 `#splash-loader.dark` 样式 + 首帧前同步内联脚本（localStorage.theme / prefers-color-scheme，与 ThemeContext 解析逻辑一致）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 12（全新上下文全量复核）

重点域：decision 全栈（mv/ 运行时五家族 + decision_service + commands/decision + DecisionPage + DecisionSimulateDialog）。
逐文件结论：mv 运行时单例/引用计数、softmax 减 max 防溢出、budget 截断 marker 重算、statim temperature clamp、embedder L2 eps、DecisionPage 状态机/分页/焦点恢复全部 OK。

**新发现 5 项（均已亲核修复）**：
- [M] DecisionSimulateDialog `run()` 发送原始 `options` 数组（含空白项时后端 non-empty 校验拒绝，与 canRun 的 filledOptions 口径分裂）→ 改发 `filledOptions`。
- [L] gguf_jev `render` 缺 tokenize 前字符上限（其余三家族均有 64k/128k）——Tauri 命令路径超大 state 先付完整 tokenize 成本 → 补齐同款上限。
- [L] gguf_jev argmax 对 NaN `partial_cmp().unwrap()` panic（其余家族均 `unwrap_or(Equal)`）→ 对齐防御（两处）。
- [L] noul 选项对校验按模型家族行为不一致（modernbert/statim 硬报错 vs ggmlc/jev 静默替换固定对但回显用户原文）→ 上提单一执行点至 `decide_and_record`（全家族统一契约）。
- [L] decision_history 同秒写入排序不稳定（created_at 秒级精度 + UUID tie-break，分页边界漂移）→ 改 `ORDER BY rowid DESC`（插入序单调）。

验证备注：过滤运行 `cargo test --lib decision` 出现 4 例 PoolTimedOut（单连接测试池在过滤子集下的并行调度伪象），全量套件复跑全绿。
修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 13（全新上下文全量复核）

重点域：http_server.rs 5609 行深读（JSON-RPC 分发/REST 端点逐个/SSE 流式/CORS/DoS 面/bearer scope 端点一致性）。
逐区块结论：中间件顺序（鉴权先于 leniency 解析预算）、leniency 防伪造头、route_gate fail-closed、会话 reaper 竞态、REST 全端点 scope 检查无遗漏、smart_rest 交集语义、SSE shutdown 3s grace、client_ip 不读 XFF——全部 OK。

**新发现 3 项（均已亲核修复）**：
- [H] `CorsLayer::permissive()` + 默认 guest（bearer/OAuth 双关）+ skipAuth 管理放行 + 0.0.0.0 绑定——任意网页可跨域枚举服务器/执行 MCP 工具/调管理路由并读取响应（无需 DNS rebinding）→ 移除 CORS 层（webview 走 invoke 不跨源 fetch，非浏览器 MCP 客户端不受 CORS 约束，无 ACAO 即关闭浏览器攻击面且零功能损失）。
- [M] `/mcp` 面 8MB 硬下限静默覆盖配置的 jsonBodyLimit（默认 1MB）——未鉴权请求内存放大 8 倍 → rmcp SDK cap 与 leniency parse cap 均改为精确跟随 router DefaultBodyLimit（三者一致，无 413 语义错位）。
- [L] `/oauth/register` 动态注册无速率限制可无限膨胀 client 表 → 每 IP 每分钟 10 次滑动窗口配额（内存 HashMap，毒锁 fail-open）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 14（全新上下文全量复核）

重点域：OpenAPI 域（openapi_transport 认证注入/spec 拉取、openapi_schema 递归 $ref 防环/深度上限/nullable 双向）+ 市场/Registry 前端 8 组件 + MarketPage 数据流。
逐文件结论：认证注入逐分支、schema 30+ 用例、远端描述全文本插值无注入面、游标分页防重入、安装流竞态、McpbUpload override 路径——全部 OK。

**新发现 2 项（均已亲核修复）**：
- [L] MarketPage 详情加载竞态（无取消机制，A→B 快速导航时 A 迟到响应覆盖 B 详情）→ effect 级 `cancelled` 守卫。
- [L] MarketServerDetail `server.repository.url` 未做存在性防御（同组件其他"必填"字段均防御性编码，单条缺 repository 的远端条目整页白屏）→ 可选链 + 条件渲染。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 15（全新上下文全量复核）

重点域：用户/权限/技能域（auth/mod JWT+session_version、commands auth/users/skills、skill_service 路径逃逸/提权 helper、前端 AuthContext/ProtectedRoute/PermissionChecker/UsersPage/SkillsPage/LogsPage）。
逐文件结论：JWT secret 进程内随机 244bit、session_version 绑定凭证改密即失效、login dummy bcrypt 防时序枚举、skill_service valid_dir_name 全 join 点复检/symlink 不 remove_dir_all/canonicalize 防环/Windows 提权结构化传参、前端门与后端门逐一对齐（无「前端隐藏后端漏门」）、exitGuestMode 时序正确——全部 OK。

**本轮 0 项新发现。**（备注：SessionState 单槽为多账号可用性限制，方向 fail-closed 不构成漏洞。）

验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 16（全新上下文全量复核）

重点域：自动更新链路（updater.rs 状态机、UpdateCheckContext、AboutDialog、release.yml latest.json 生成段（R9 classify 修复后现状复核）、tauri.conf updater 配置、版本号四源一致性）。
逐文件结论：单飞槽/install_id 错标防护/abort 语义/watchdog/终端事件恰好一次、AboutDialog 状态机各路径有终态、classify 修复现状正确（macOS 仅 app.tar.gz/Windows 仅 NSIS exe/Linux 排除）、notes 双处一致、四源版本号全部 26.11.25 且前端显示与 updater 同源——全部 OK。

**新发现 1 项（已亲核修复）**：
- [L] version.ts `installAppUpdate` 在 invoke 拒绝路径（admin 门/无效 rid）不清理 `updater://install-result` 监听器，每次失败尝试泄漏一个 → invoke 包 try/catch，拒绝路径 unlisten 后 rethrow。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 17（全新上下文全量复核）

重点域：分组域全栈（group_service 级联/FTS/事务、commands/groups、models/group、GroupsPage、Group 三表单、GroupContext、tauriClient groups 映射面）。
逐文件结论：group_service 改名/删除对 bearer_keys 双列级联（#1413）+ FTS 同事务、LIKE 转义、GroupCard 端点编码/SMART_META 剔除、GroupImportForm 解析健壮性、GroupContext 指纹失效——全部 OK。

**新发现 6 项（4 项已亲核修复，2 项 [L] 记录）**：
- [H] tauriClient PUT /groups/:id 映射丢 `instructions`——serde default None → UPDATE 绑 NULL，**任何分组编辑（哪怕只改名）静默清空已存 instructions** → payload 补字段。
- [H] tauriClient POST /groups 同样丢弃——新建分组 instructions 永不落库（UI 有完整输入框，#1340 功能经 UI 完全不可用）→ 补字段。
- [H] `__batch_groups__` 把 `{name,tools,prompts,resources}` 高级成员配置坍缩为纯名字——导入后全部静默变「暴露所有工具」（权限反向扩大 + 真实数据丢失，GroupImportForm 预览明确宣传该格式）→ 透传完整对象（Rust Vec<JsonValue> 本就接受）。
- [M] `__group_add_server__`/`__group_remove_server__`/`__group_update_servers__` 合成 update_group 同样丢 instructions（当前无 UI 调用方，GroupContext 暴露即触发）→ 补字段。
- [L] 记录不修：group_service.rs:171 函数签名与首语句同行（纯格式）；分组名后端校验错误消息英文硬编码未 i18n（需错误码管道，缓办）。
- 同步更新 `tauriClient.invokeMapped.test.ts` 对旧坍缩行为的断言（改为透传断言）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 18（全新上下文全量复核）

重点域：Prompts/Resources/模板域（prompt_service/resource_service FTS 与模板渲染、commands、两页面、模板导入导出组件）。
逐文件结论：FTS 参数绑定 + token 转义 + LIKE 降级转义、render_template 单遍扫描、改名/删除 FTS 同事务、URI 双通知、页面 reqId 竞态守卫、导出文件名白名单——全部 OK。

**新发现 1 项（已亲核修复）**：
- [M] TemplateImportForm 预览对畸形 JSON 崩溃（白屏）：校验只查四字段 truthy，缺 `requiredEnvVars`（旧版导出/手写模板）→ `undefined.length` TypeError；`groups` 为 truthy 非数组 → `.map is not a function`；前端是唯一格式防线（后端在外部服务）→ 校验补 `Array.isArray(groups/requiredEnvVars)` + 缺失默认 `[]` + createdAt 兜底。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 19（全新上下文全量复核）

重点域：Dashboard/Activity/成本域（Dashboard 刷新联动、ActivityPage 竞态/时区闭环、contextCost、useCostData、commands/cost、app_logger/log_service 记录→查询→清理闭环）。
逐文件结论：fetchSeqRef 三处守卫、越界页码回退、本地时间存取闭环、token 估算口径（与 origin 一致）、64KB payload 截断、LIKE 转义三处一致、筛选列白名单——全部 OK。

**新发现 1 项（已亲核修复）**：
- [M] 桌面模式每页条数选择器完全失效：activityService 发 `limit`，tauriClient activities 映射只读 `pageSize`/`page_size`——用户选 10/50/100 均无效，默认 10 时实际渲染 20 行且「showing 1–20」与选择器自相矛盾 → 映射补 `qs.get('limit')` 回退。

次要观察（记录不修）：>64KB payload 截断串非合法 JSON 致详情弹框显示为空（体验问题）；activity_log 秒级精度同秒排序不稳定（与 R12 decision_history 同类，量级更小）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 20（全新上下文全量复核）

重点域：服务器管理前端生命周期（ServersPage 深读、useServerData/useNewTools/serverPolling/groupCache、ServerToolConfig、JSONImportForm、Mcpb/Dxt 上传、AccessUrl/CopyClientConfig 弹框、ServerForm OAuth/代理/on-demand 分区）。
逐文件结论：B1 编辑/复制竞态守卫、表单按 name key 重挂载、URL tag 状态同步、上传状态机、OAuth 不可编辑子字段 round-trip、args 引号感知往返——全部 OK。

**新发现 3 项（均已亲核修复）**：
- [M] JSONImportForm 批量导入部分成功时失败明细随弹窗卸载丢失（setError 后立即 onSuccess 关闭弹窗 + 清空输入，用户无法得知哪些失败/原因）→ 仅全成功时关闭；部分成功保留弹窗展示明细。
- [L] JSONImportForm 预览页 Back 按钮清空已输入 JSON（返回修改语义下用户输入全丢）→ Back 仅退回编辑页保留输入。
- [L] ServersPage 后端搜索失败被静默吞掉（空列表 + "no servers" 与真实状态矛盾）→ 补 toast（新增 `errors.failedToSearchServers` 六语言）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 21（全新上下文全量复核，密钥泄露专项）

重点域：密钥/敏感值全链审计（492 处 log 调用、导出脱敏面、前端 console/localStorage、FTS 索引面、activity 日志）。
逐区块结论：export_settings 脱敏面完整（env/headers/proxy/openapi security 递归/args 内联形态/oauth 三字段）、oauth 日志只记状态、openapi header 日志已脱敏、fts_servers 不含敏感字段、loggingInterceptor 仅 DEV——全部 OK。

**新发现 4 项（3 项已亲核修复，1 项记录缓办）**：
- [M] 传输层连接日志/错误把 URL userinfo（user:token@host）明文写进 app_log + FTS 索引 + ServerStatus.error 回显 UI（sse_transport 两处、rmcp_http_transport 一处；git.rs 已有同风险类处理而 MCP 传输层没有）→ 四处统一复用 `rag::git::scrub_credentials`（含 openapi spec URL 的 ?api_key= 场景归并项 [L]）。
- [M] DynamicForm 工具表单值（可能含 API key）每次按键明文写 localStorage，失败/崩溃后跨会话残留 → 三处读写 + ToolCard 清理改 sessionStorage（应用关闭即清除）。
- [L] 记录缓办：activity 日志 tool call 参数默认原样入库无密钥脱敏——已有 storeToolPayload 开关缓解且属审计记录取舍，启发式脱敏留待专项。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## Round 22（全新上下文全量复核）

重点域：前端状态核心（ServerContext/SettingsContext 深读、Auth×Settings 启动时序、其余 5 个 Context、Provider 树/循环依赖）。
逐文件结论：ServerContext 轮询闭环（无双循环/无泄漏）、OAuth batch 深合并、Toast/Theme/Branding/BuiltinData/InstallProgress 清理纪律、Provider 顺序无环——全部 OK。

**新发现 5 项（1 项 [M] 已亲核修复，4 项 [L] 记录）**：
- [M] SettingsContext 全局同步 effect 以 `routingConfig` 对象身份为依赖，无条件覆盖 `tempRoutingConfig`——用户未提交的 jsonBodyLimit 草稿被同页任意 routing 开关切换静默回滚（httpPortDraft 已用组件本地 state 规避同类问题，此路径未规避）→ 改为仅在 `settingsLoaded` 完成时同步一次。
- [L] 记录不修 ×4：ServerContext `refreshIfNeeded` 残留生产 console.log（噪音）；SettingsContext 登出时 in-flight fetch 竞态（桌面单用户影响有限）；loadUser 依赖 `[t]` 语言切换触发重鉴权（幂等多余请求）；已认证用户挂载时 settings 双重首取（幂等）。

修复后验证：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed。

## R23（2026-11-27）
**重点域**：code-mode guard 豁免三面一致性 + ToolPolicyPanel username selector 死代码
**逐文件结论**：
- src-tauri/src/commands/tools.rs：Tauri 面此前无 code-mode 豁免，sandboxed JS 模板字面量会误触 shell-injection guard → 补 `is_code_mode_tool` 豁免（sandbox 内层 tools.call 仍严格检查）。
- src-tauri/src/services/http_server.rs：/mcp 与 REST 两面同样缺失 → 两处补豁免（~L950、~L3071）。
- frontend/src/components/ToolPolicyPanel.tsx：username selector 为静默 no-op（后端不消费）→ 移除 selector/options/users prop；SettingsPage.tsx 调用处同步删除 users={users}。
- frontend/src/pages/SettingsPage.tsx：/users 拉取保留（BearerKeysSection L435 仍消费 users 做范围筛选）。
**发现与修复**：
- [M] code-mode guard 豁免仅覆盖 /mcp 面，Tauri/REST 两面缺失 → 三面补齐。
- [M] ToolPolicyPanel username selector 静默 no-op → 移除。
- [L] 修复中引入 let-chains（Rust 2021 edition 不支持）导致 cargo 编译失败 → 改嵌套 if。
- SettingsPage.test.tsx 3 个断言 users 透传的测试 → 改为断言 ToolPolicyPanel 不再接收 users（toBeUndefined）。
**验证**：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed (29 ignored)。全绿。

## R24（2026-11-27）
**重点域**：on_demand 生命周期 + capability_snapshot 一致性
**逐文件结论**：on_demand.rs / pool.rs / capability_snapshot_service.rs / mcp_manager.rs / server_service.rs / rmcp_bridge.rs / migration v37/v45 / ServerCard.tsx 等逐文件核过；capability_snapshot_service、mcp_manager、server_service、rmcp_bridge 无问题。
**发现与处置**：
- [M]（代理报）store 写锁与 idle_handle 锁序倒置可死锁 → **亲核为误报**：idle_handle 全仓库仅两处加锁（on_demand.rs:704/735），两处均为先持 store 锁再锁 idle_handle，顺序一致，无反向锁点，不构成环。记录不改。
- [L] 冷启动期间配置编辑可落库"新 fingerprint + 旧工具"快照（pool.rs mark_on_demand_awake 重读 DB 算指纹，而 tools 来自旧 cfg；update_server 先写库后断连）→ **已修**：mark_on_demand_awake 增加 launch_fingerprint 参数，由 on_demand.rs 冷启动侧用实际 spawn 的 cfg 计算；删除 DB 重读（条件 upsert WHERE EXISTS 仍防 delete/rename）。
- [L] on-demand 冷启动失败在前端状态点显示为 "Sleeping"（StatusDot 不读 error）→ **已修**：ServerStatusDot 增加 error prop，sleeping 分支有 error 时改 kind="err" + title 带错误；ServerCard 透传 server.error。
- [L] on_demand.rs 并发核心零单元测试 → 记录缓办（需 mock MCP client 基建，建议后续补：并发首调不双 spawn / in_flight 阻止 idle 拆除 / generation 守卫 / idle re-arm）。
**验证**：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 541 passed (29 ignored)。全绿。

## R25（2026-11-27）
**重点域**：openapi_transport 深读（spec 解析/SSRF/凭据泄漏）
**逐文件结论**：openapi_schema.rs、ssrf_guard.rs、pool.rs OpenAPI 分支无问题；openapi_transport.rs 防护总体成熟但 5 处缺口。
**发现与修复**（全部亲核成立）：
- [H] scrub_credentials 不清洗 query 参数——R21 声称防 "?api_key=..." 泄漏实际无效（redact 只处理 authority userinfo，query 原样拼接进 app_log+FTS）→ **已修**：redact 增加 query 段处理（含路径后 `?`），新增 redact_query_pairs 按 key 子串匹配脱敏（key/token/secret/password/passwd/credential/auth/signature），+5 单元测试。
- [M] spec 抓取错误信息携带未脱敏原始 URL（3 处 anyhow + reqwest error log，经 pool last_error → log_to_db 持久化）→ **已修**：4 处均过 scrub_credentials。
- [M] spec 声明的 base_url 完全绕过 SSRF 校验（fetch_spec 有 guard，spec 内容里的 servers[0].url 直连内网/IMDS）→ **已修**：connect() 对 base_url 执行 assert_safe_url（与 fetch_spec 共用新提取的 ssrf_allowed_cidrs()），失败拒绝连接。
- [L] 相对 servers URL 回退 http://localhost（打本机任意端口）→ **已修**：改为相对 spec_url 的 scheme+host 解析；inline schema + 相对 URL 无法解析时返回 None → connect 报 "no base URL" fail-closed。测试改写 + 新增 fail-closed 用例。
- [L] to_openapi_schema 的 $ref 链无深度上限（无环长链可栈溢出，恶意 server 可触发）→ **已修**：walk/convert_children 加 depth 参数，上限 128（与 FROM_OPENAPI_MAX_DEPTH 一致），超限返回空 schema；+1 链长 192 的回归测试。
**验证**：tsc 0 错；vitest 2190 passed (108 files)；cargo test --lib 548 passed (29 ignored，+7 新测试)。全绿。

## R26（2026-11-27）
**重点域**：tauriClient.ts 全量映射复核（~120 条映射 vs Rust command 签名）
**逐域结论**：Auth/Servers/Server items/Groups/Activities/Users/Logs/Settings/Bearer keys/Prompts/Resources/Skills/Decision/RAG/Smart Routing/Stub 域全部核对一致，无功能性 bug。快扫：code_mode 豁免不外溢、on_demand 竞态自洽、bearer 节流无 stampede、DataCleanupSection 重复字段已顺带修掉、temp 草稿 keyed 同步属有意取舍。
**发现与修复**（3 [L] 全修）：
- [L] activities `limit` 回退（R19）无回归测试 → routes.test.ts 补 `?page=2&limit=7` → pageSize:7 断言。
- [L] groups `instructions` 透传（R17）无有效断言 → routes.test.ts 补 POST/PUT instructions 透传断言；invokeMapped.test.ts 补 `__group_update_servers__` 回填 instructions 用例。
- [L] http_server.rs 遗留 unused import `tower_http::cors::CorsLayer`（R13 移除 CORS 后死导入）→ 删除。
**验证**：tsc 0 错；vitest 2191 passed (108 files，+1)；cargo test --lib 548 passed (29 ignored)。全绿。

## R27（2026-11-27）
**重点域**：并发与锁视角第二轮（pool/session_pool/rmcp_bridge/http_server/recovery/on_demand/sse/oauth_upstream/mcp_tasks/subscription_hub + 前端 effect）
**逐文件结论**：全部 ✅ 无 [H]/[M] 发现。pool 全局锁均为短临界区、锁序全局一致；session_pool 无嵌套锁、eviction 带 ptr_eq 守卫；http_server 限流器/nonce/reaper 状态机原子性成立、start 状态机串行化属有意设计；各 select! 分支 cancel-safe；前端 StrictMode 已禁用、ServerContext 轮询 effect 清理完整。代码库经 26 轮前置复核后防御密度（ptr_eq 身份守卫、幂等 spawn 守卫、文档化权衡）显著高于常规水平。
**发现与修复**：
- [L]（疑似，亲核成立且比报告更严重）server_service.rs rename 路径用 detached `tokio::spawn` 执行 forget_connect_lock，且 spawn 点在事务提交**之前**——与提交无先后保证，并发恢复调度可读到旧名重新 mint 孤儿锁条目 → **已修**：改为收集 `forget_after_commit` 向量，事务提交后同步调用。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 548 passed (29 ignored)。全绿。

## R28（2026-11-27）
**重点域**：错误处理与降级路径（unwrap/panic 盘点、let _ = 丢弃、敏感数据外泄、fail-open/closed 方向、前端吞错）
**逐域结论**：unwrap/expect 1040 处绝大多数在测试内，非测试残留均为不可能不变式；`let _ =` 丢弃点均为合理 best-effort；降级方向全部与安全语义匹配（bearer/过期 key/skipAuth/spec base_url 均 fail-closed，唯一 fail-open 是 oauth register 限流毒锁，有注释论证）；前端 101 处 catch 逐一扫描无静默吞错，AppErrorBoundary 覆盖根级。
**发现与修复**（2 [M] + 2 [L] 全修）：
- [M] 错误值（error value）未脱敏直通 activity_log + 外部客户端响应——R21/R25 只脱敏了日志字面量，reqwest 错误 Display 内嵌完整 URL（https://user:token@host）→ **已修**：sse_transport.rs 两处 `anyhow!(e)`、http_server.rs call_server_tool/call_group_tool 两处 `msg`、rmcp_bridge `Self::err()`（覆盖全部 MCP 错误→客户端路径）+ 两处 write_activity，统一过 scrub_credentials。
- [M] find_user_python 字典序比较选"最高 patch"，patch ≥ 10 时选错版本（3.14.9 > 3.14.10 字符串序）→ **已修**：新增 parse_version_triple，(major,minor,patch) 数值元组比较；测试内联 scan 同步更新 + 新增进位回归测试。
- [L] Windows open_external_url "成对 %" 判定误伤编码字面 %（a%25b）→ **已修**：收窄为 `%[A-Za-z0-9_]%` 可展开变量语法才拒绝（仍 fail-closed）。
- [L] 手动清理 decision 子步骤失败时 unwrap_or(0) 吞错仍记录成功时间戳 → **已修**：失败时记录 "PARTIAL FAILURE" summary 并返回 Err，不再伪造成功。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 549 passed (29 ignored，+1)。全绿。

## R29（2026-11-27）
**重点域**：性能与资源视角（clone/N+1/无界内存/阻塞 async/前端重渲染/启动路径）
**逐域结论**：clone/collect、阻塞 async（MCPB 解压与 rquickjs 均已 spawn_blocking）、启动路径均无问题；日志/历史均有 retention + 行数上限。
**发现与修复**（1 [M] + 2 [L] 全修）：
- [M] 3s 轮询每次以全新对象身份 setState，所有 ServerCard（~1500 行重型组件，未 memo）全量重渲染 → **已修**：ServerContext.applyServerResponse 增加 reconcile（按值 JSON 比较复用旧对象引用，无变化跳过 setState，pagination 独立追踪）；ServerCard 导出包 memo（context handlers 均 useCallback 稳定）。
- [L] oauth 动态注册限流器 per-IP HashMap 永不淘汰（扫描 IP 永久残留）→ **已修**：表 >64 条时全局清扫窗口已空的 IP。
- [L] 工具解析 miss 路径逐候选 DB 查询，404 刷请求可制造 DB 压力 → **已修**：resolve_on_demand_candidate 增加 30s 负结果 TTL 缓存（含表清扫），主体拆为 _inner。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 549 passed (29 ignored)。全绿。

## R30（2026-11-27）
**重点域**：安全视角第二轮（Tauri capabilities/命令注入/路径遍历/SQL 注入/反序列化 DoS/HTML 注入残留/随机数）
**逐域结论**：命令注入（Command::new+args 数组）、路径遍历（enclosed_name/zip slip 防护/白名单）、SQL（全参数化+白名单列名+LIKE 转义）、反序列化 DoS（serde 128 层+32MB 双上限）、前端 HTML 注入（仅 MermaidDiagram 一处且已 sanitize）、随机数（uuid v4/bcrypt/constant_time_eq）全部无问题。
**发现与修复**（1 [H] + 1 [L] 全修）：
- [H] capabilities/default.json 授予 webview 整个家目录 fs 读写删权限（fs:default + 7 项 allow + scope-home-recursive），而前端零使用 plugin-fs——纯攻击面，叠加 csp:null 时任何 XSS 可升级为家目录任意文件操作 → **已修**：移除全部 fs 权限条目（插件注册保留，Rust 内部不受影响；JSON 不支持注释故记录写在此处——若未来前端有真实 fs 需求，须窄 scope 重加且不含 remove）。
- [L] R28 引入的 Windows %VAR% 检测用 windows(3) 滑窗只匹配单字符变量名，%PATH%/%TEMP% 漏网 → **已修**：改为 %…% 配对扫描（体非空且全为 env-name 字符才判危险），+2 单元测试（多字符变量拒绝 / 百分号编码放行）。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 551 passed (29 ignored，+2)。全绿。

## R31（2026-11-27）
**重点域**：i18n 与 UI 一致性（六语言键/占位符/t() 引用完整性/硬编码残留）
**逐项结论**：六语言键集合与占位符完全一致（脚本验证）；t() 引用 0 缺失键（含动态键 clientConfig/runtimePhase/httpFailCause/mvDevice 全覆盖）；新功能（dataCleanup/decision/bearer 过期/metadata 链接）六语言齐全译文质量良好；15 个六语言同值键均为专有名词，合理。
**发现与修复**（1 [M] + 3 [L] 全修）：
- [M] ToolResultCompressionSection 校验 toast 硬编码英文拼接（`${label} must be a positive number`，非英文用户看到中英混排）→ **已修**：新增 settings.mustBePositiveNumber（{{label}} 占位符）六语言，改 t(..., { label })；4 个测试断言同步更新。
- [L] AppErrorBoundary 硬编码 "Something went wrong" → **已修**：新增 common.somethingWentWrong 六语言，class 组件经 i18n.t 使用。
- [L] dataCleanup 决策历史保留天数前端 max=365 与后端 clamp [1,3650] 不一致（UI 静默收窄）→ **已修**：numberField 传 3650。
- [L] OAuthClientsPager 硬编码 "Client ID" → **已修**：新增 settings.oauthClientId 六语言。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 551 passed (29 ignored)；六语言键集合脚本验证 ALL CONSISTENT。全绿。

## R32（2026-11-27）
**重点域**：构建、打包与 CI/CD（workflows/tauri.conf/依赖清单/构建脚本）
**逐文件结论**：tauri.conf.json、四源版本（26.11.25 一致）、gen-model-resources.mjs、build.rs、vite.config、tsconfig 均无问题；R9 的 classify() 修复核验完整正确。
**发现与处置**：
- [H] **更新器签名私钥 mcphub.key 提交进公开仓库且空密码保护**（git 跟踪，任何 clone 者可签恶意更新包）→ **代码侧无法自行修复，需用户立即处置**：①轮换密钥对（新 pubkey 写入 tauri.conf.json）②新私钥移入 GitHub Secrets ③从 git 历史清除（history rewrite）④仓库内只留 .pub。本轮未改动该文件（删除会破坏现有 CI 签名流程）。
- [H] release.yml:444 echo 打印签名私钥首行（R9 漏网）→ **已修**：删除该 echo，仅保留长度/行数诊断。
- [M] 第三方/主要 action 未 pin commit SHA（setup-protoc fork/rust-toolchain/rust-cache/action-gh-release，持 contents:write）→ 记录缓办（pin SHA 需在合并时逐一核实，建议 Dependabot 维护）。
- [M] CI 用 npm install 而非 npm ci（产物不可复现）→ **已修**：两处改 npm ci。
- [M] download-runtimes.sh/.ps1 运行时无校验和 + 版本动态解析（构建不可复现）→ 记录缓办（需版本钉死策略决策）。
- [L] workflow 级 contents:write 过宽 → **已修**：默认 contents:read，写权限仅授予 release job。
- [L] latest.json notes 兜底为历史版本文案（误导用户）→ **已修**：改为通用文案。
**验证**：release.yml YAML 解析通过；tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 551 passed (29 ignored)。全绿。

## R33（2026-11-27）
**重点域**：文档与代码一致性（AGENTS.md/changelog/复核记录抽查/README）
**逐文件结论**：doc/upgrade/26.11.25.md 抽查通过（bearer 三态/metadata 链接/v44/v45 与实现一致）；review50 记录抽查 8 条全部属实；README/doc/README 无过时描述。
**发现与修复**（2 [M] + 2 [L] 文档修复 + 1 [M] 流程提示）：
- [M] AGENTS.md TARGET_VERSION=40 与实际 45 不符（后续 agent 会漏 5 个迁移）→ **已修**：更新为 45 并补 v41-v45 清单（decision model 列/tags/cleanup_runs/metadata 链接/bearer_key_usage）。
- [M] AGENTS.md 三处引用不存在的 AGENTS.md.bak → **已修**：改为指向 git log 与 doc/。
- [M] git 索引存在 26.11.19→26.11.20 的 staged rename 而工作树已删 26.11.20.md——直接 commit 会复活重复 changelog → **提示项**：提交前须 `git add -A` 使删除入索引（未擅自改索引）。
- [L] AGENTS.md tsc 基线"24 个存量错误"过时（实际 0）→ **已修**。
- [L] AGENTS.md 环境描述过时（gix-transport 0.12→0.48、locales 4 语言→6 语言扁平 JSON、migrations 0025→0040）→ **已修**。
- [L] MermaidDiagram.tsx 注释仍写 "we use 'loose'" 与 R8 修复矛盾（误导改回 loose 重引入 XSS）→ **已修**：注释改为 strict 理由 + 禁止回退说明。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 551 passed (29 ignored)。全绿。

## R34（2026-11-27）
**重点域**：决策系统与智能路由深读第二轮（code_mode 沙箱/meta 工具/store/decision/mv/前端）
**逐文件结论**：code_mode 沙箱面（全局对象/四层限制/重入授权栈）、meta.rs scope 一致性、store LIKE 转义与 scope 语义、search/index/models、gguf_jev 数值稳定性、SmartRoutingSection 统一保存、tauriClient 映射均无新问题。
**发现与修复**（1 [H] + 2 [M] + 1 [L] 全修）：
- [H] bearer key「清除过期时间」在 JSON 路径不可达——serde 默认对 Option<Option<T>> 把 null 反序列化为外层 None，与字段缺席不可区分，UI Clear 按钮静默 no-op（过期 401 的 key 无法清除恢复）→ **已修**：expires_in_days 加 deserialize_with = "double_option"（手写 helper），+3 单元测试（缺席=保留/null=清除/值=设置）。
- [M] code_mode 墙钟超时后 spawn_blocking 沙箱线程继续运行（不可 abort），仍可发起最多 maxToolCalls 次真实上游调用（含写操作）且占住并发槽 → **已修**：Shared 增加 cancelled AtomicBool，超时路径置位，bridge_entry 每次 dispatch 前检查并拒绝（残余窗口压缩到一次在途调用，受 BRIDGE_CALL_TIMEOUT 界）。
- [M] DecisionSimulateDialog 允许 noul + 任意选项，与后端 noul=["false","true"] 精确契约冲突必然报错 → **已修**：选 noul 时锁定选项区为固定 false/true（禁编辑/增删）。
- [L] tool_call_guard 豁免仅按工具名判断，未限定 builtin 服务器——上游服务器命名 smart_code_execute 即可跳过 shell-injection 守卫 → **已修**：三处豁免条件加 server_name == BUILTIN_SERVER_NAME。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 554 passed (29 ignored，+3)。全绿。

## R35（2026-11-27）
**重点域**：RAG 与向量检索深读（chunker/vectordb/service/git/extract/前端 hooks）
**逐文件结论**：chunker（迭代 AST/多字节边界）、vectordb（embedding 长度预校验/LIKE 转义）、git（原子交换/.old 回滚）、extract（PDF 括号预扫描/OCR 隔离）、RagPage 均无新问题；RAG 模块经 34 轮打磨防御密度很高。
**发现与修复**（1 [M] + 3 [L] 全修）：
- [M] search 标题通道对 merged 池（最多 ~4800 条）逐条阻塞文件读 + JSON 解析同一 doc 的 meta（无缓存，async fn 内阻塞 tokio worker）→ **已修**：title_bonus_of 增加 per-doc Mutex<HashMap> 缓存，每 doc 只读一次。
- [L] useRagData.search 无请求序号，慢的旧响应可覆盖新结果 → **已修**：searchEpochRef 递增序号守卫（对齐 loadMoreView 的既有模式）。
- [L] maxResults 无上界钳制（手改 config 超大值直通 lancedb .limit()）→ **已修**：clamp(1, 100)，对齐兄弟字段防御风格。
- [L] prune 期间到达的删除丢失 CAS 后永不重武装（注释描述的机制实际不存在）→ **已修**：新增 PRUNE_MISSED 旗标，CAS 失败置位，prune 结束（含 RAG disabled 分支）检查并重新 schedule。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 554 passed (29 ignored)。全绿。

## R36（2026-11-27）
**重点域**：MCP 协议层深读（client/time/stdio/rmcp_stdio/rmcp_http/sse/openapi/session_pool/on_demand/pool/elicitation/progress/recovery/rmcp_bridge/mcp_tasks）
**逐文件结论**：全部 ✅ 无问题。帧解析（字节级缓冲/多字节不撕裂/id 配对/未知字段不冲刷）、握手与版本协商、取消传播（Drop guard 全覆盖）、会话隔离（双检+ptr_eq+enabled 复检）、入站面校验（auth-first/fail-closed 门/畸形降级）、分页自洽、任务状态机终态不可逆——防御密度极高，均有测试锚定。
**发现**：无。
**观察（不构成缺陷）**：① SSE 传输 60s 硬性请求超时 vs stdio/HTTP 600s——time.rs 注释声明为有意设计，超 60s 的慢工具走 SSE 会失败；② stdio 与 HTTP 的 MRTR retry 路径 _meta 透传微小不对称（仅 trace 键，无功能后果）。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 554 passed (29 ignored)。全绿（本轮无代码改动，复验基线）。

## R37（2026-11-27）
**重点域**：认证、授权与会话管理深读（auth/user_service/bearer_key_service/http_server gates/oauth_provider/oauth_upstream/前端 AuthContext）
**逐文件结论**：全部核心路径 ✅ 无 [H]/[M]。JWT 仅 HS256+强制 exp、session_version 绑定凭据、bcrypt 12、登录 dummy hash 防枚举时序；bearer 常量时间全量比对+撤销即时生效；全部 gate get_strict fail-closed、未知 access_type deny-all、中间件层序正确；OAuth provider code 哈希+原子单次消费+PKCE S256+refresh 轮换重放撤销；oauth_upstream csrf 校验+https 强制；前端路由守卫三段结构正确。
**发现与处置**（4 [L]）：
- [L] exitGuestMode 静默吞 skipAuth 写失败后照常登出——用户以为已启用认证，刷新后 loadUser 又重建 guest admin 会话 → **已修**：写失败时设置 auth.error（errors.failedToUpdateSystemConfig）并保持当前状态不登出；测试断言同步反转。
- [L] 上游 OAuth 凭据明文存 SQLite → 记录缓办（与 bearer token 明文一致，属既定本地威胁模型；收紧需接 OS 钥匙串，文档宜明示取舍）。
- [L] issuer_from_headers 恒 http://（TLS 代理后元数据 scheme 不匹配）→ 记录缓办（需 TRUST_PROXY 联动决策）。
- [L] login/change_password 无速率限制 → 记录（HTTP 面无 /auth/* 路由，当前不可远程利用；未来暴露登录端点时须先加限流）。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 554 passed (29 ignored)。全绿。

## R38（2026-11-27）
**重点域**：前端状态管理与数据流深读（contexts/hooks/services/表单/事件监听）
**发现与处置**：
- [H]（代理报 Authorization 头损坏）→ **亲核驳回（误报）**：od -c 字节级验证真实内容为 `` `Bearer ${localStorage.getItem('mcphub_token')}` ``，完全正确；"******" 是工具展示层的密钥脱敏伪影（与 R36 的 openapi_transport 误报同源）。代码未改动（误加的 import 已撤销）。
- [M] useCloudData：fetchCloudServers 闭包捕获 stale currentPage（翻页后触发 fetch 静默跳回第 1 页）+ 全部 list 请求无序（慢响应覆盖新结果）+ 空查询分支外层 finally 提前清 loading → **已修**：currentPageRef + listEpochRef 序号守卫（fetch/search/filterByCategory/filterByTag 四函数，epoch 不匹配丢弃响应与 loading 清理）。
- [M] useMarketData：同源响应乱序竞态 → **已修**：同 listEpochRef 模式（四函数）。
- [L] useCostData refetchForce 覆盖 inFlight 后旧 promise finally 误清新请求引用 → **已修**：finally 仅当 inFlight.current === 本 promise 时置 null。
- [L] RuntimeVersionManager 两个 listen effect 无 cancelled 守卫（卸载早于 promise resolve 时监听器泄漏）→ **已修**：补 cancelled 标志（对齐 ServerCard 既有模式）。
- [L] 7 个 Provider context value 未 memo（Group/Theme/Toast/Auth/BuiltinData/Server/HttpServerStatus）→ 记录缓办（性能非正确性；对齐 UpdateCheckContext 的 useMemo 即可，改动面大留待专项）。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 554 passed (29 ignored)。全绿。

## R39（2026-11-27）
**重点域**：数据导入/导出与配置迁移（settings_import/export 脱敏/导入表单/repair_schema/mcpb）
**逐文件结论**：export 脱敏面完整（env/headers/args/oauth/proxy 全覆盖）；jsonImport 白名单校验完整；repair_schema 无数据丢失风险；mcpb cleanup 修复有测试。
**发现与修复**（3 [M] + 2 [L] 全修）：
- [M] 导出→导入回写把 "***REDACTED***" 字面量写进配置（env/headers/args/oauth 无占位符识别，导入后静默认证失败）→ **已修**：strip_redacted_entries/strip_redacted_args 过滤占位符值并计数；oauth 块含占位符整体丢弃（提示重新授权）；ImportSummary 新增 redactedValuesSkipped；+2 单元测试。
- [M] groups 导出→导入循环丢失且仅到日志层 → **已修**：ImportSummary 新增 groupsSkipped（按组计数），UI 可呈现。
- [M] TemplateImportForm 文件上传路径缺 R18 归一化（畸形模板文件预览白屏）→ **已修**：handleFileSelect 复用 handlePaste 的校验/归一化。
- [L] GroupImportForm 预览对真值非数组 servers 崩溃 → **已修**：校验阶段要求 Array.isArray。
- [L] 桌面模式模板导入/导出按钮可见但功能为 stub → **已修**：isTauri() 时隐藏两按钮。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 556 passed (29 ignored，+2)。全绿。

## R40（2026-11-27）
**重点域**：应用更新、窗口/托盘/生命周期管理（updater/tray/lib.rs/UpdateCheckContext/AboutDialog）
**逐文件结论**：updater（单飞 slot/watchdog/R16 修复完整）、UpdateCheckContext、AboutDialog 状态机、disconnect_all、tauri.conf.json 均无问题。
**发现与修复**（3 [M] + 1 [L] 全修）：
- [M] R30 的 %VAR% 扫描误伤多段百分号编码 URL（`a%20file%20name.pdf` 的 body `20file` 被当变量名，Windows 上打不开）→ **已修**：body 须全大写字母/数字/下划线且含至少一个字母（%20file 含小写放行，%PATH% 仍拦截）；测试 helper 同步 + 新增多段编码用例。
- [M] macOS 自定义 Quit 菜单项无 Cmd+Q 加速键（键盘退出失效）→ **已修**：with_id 第 5 参传 Some("Cmd+Q")。
- [M] 除托盘 quit 外所有退出路径（Dock 退出/更新 relaunch/OS 注销）不清理 MCP 子进程（npx/uvx 孙进程孤儿化）→ **已修**：.run 改 .build + run callback，RunEvent::Exit 时 block_on(disconnect_all())（仅 Exit——ExitRequested 可被阻止，避免误断连）。
- [L] compareVersions 对预发布后缀（1.2.3-beta）返回 NaN→0，Linux fallback 更新检测永久漏报 → **已修**：parsePart 用 parseInt 剥离非数字后缀。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored，+1)。全绿。

## R41（2026-11-27）
**重点域**：Skills 系统与内置数据（skill_service/commands/install.json/migrations/前端）
**逐文件结论**：commands 全部 admin 门控一致；install.json 解析降级安全；skill 内容无任何执行面（仅文件复制/软链 + frontmatter 解析）；useSkillData/BuiltinDataContext/SkillsPage 状态管理正确。
**发现与修复**（1 [M] + 2 [L] 修复 + 1 [L] 缓办）：
- [M] export_to_agents 对 source agent 执行 INSERT OR REPLACE 会把溯源记录（method='copy'，永不文件清理）替换为真实拷贝记录——之后 delete_skill 不清理该真实拷贝目录（永久残留）→ **已修**：export 到技能自身 source agent 视为 no-op 成功（技能本就在那里），保留溯源记录。
- [L] export symlink 不校验库拷贝存在，可产生悬空软链并标记 ok → **已修**：symlink 前检查 target_lib.exists()（双平台），缺失按失败处理。
- [L] strip_redacted_args 对分离式 flag-value（"--key ***REDACTED***"）只删值留 flag，spawn 时 flag 吞后续位置参数 → **已修**：裸 redacted 值连同前置 flag 一并丢弃；测试更新（计数 5、断言 flag 已删）。
- [L] Windows 提权 helper manifest TOCTOU（本地攻击者竞写可借提权进程建任意 symlink）→ 记录缓办（需 helper 侧校验 link 父目录属已配置 agent 路径或 manifest HMAC，涉及提权进程设计）。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored)。全绿。

## R42（2026-11-27）
**重点域**：HTTP 服务面深读第二轮（路由表全量/中间件链/请求体解析/响应头/SSE 泄漏/静态资源）
**逐域结论**：路由表 ~30 条逐条核对认证门完整 fail-closed；中间件链顺序与声明一致无绕过；body limit 三处对齐；SSE/session 清理路径完备；无静态文件服务（无路径穿越面）。
**发现与修复**（1 [M] + 1 [L] 全修）：
- [M] openapi_spec_response 残留 `ACAO: *`（早于 R13 的遗漏）——重新打开 R13 关闭的跨源 server/tool 枚举面（bearer 关闭时任意网页简单 GET 可读完整 spec）→ **已修**：删除该头（OpenAPI 消费方为服务端 fetch，不依赖浏览器 CORS）。
- [L] OAuth 同意页（唯一 text/html 响应，内嵌一次性 nonce）缺 Cache-Control: no-store 与 nosniff → **已修**：补两头部（与 token 端点对齐）。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored)。全绿。

## R43（2026-11-27）
**重点域**：日志、活动记录与可观测性（log_service/app_logger/commands/logs/activity 完整性/前端日志页）
**逐文件结论**：app_logger 无循环日志、截断 char-boundary 对齐；commands/logs admin 门控完整、R28 修复确认有效；工具调用各面 activity 记录无漏记无重复；敏感信息死角复查无新泄漏；retention 全覆盖。
**发现与修复**（1 [H] + 2 [M] 修复 + 3 [L] 记录）：
- [H] activity_log 的 group_name/key_id/key_name 三列从未被写入（唯一 INSERT 缺三列，write_activity 签名不收）——按组/按密钥筛选恒 0 行、下拉候选恒空、bearer-key 审计维度整体失效 → **已修**：新增 ActivityCtx + write_activity_ctx（INSERT 补三列，write_activity 委托兼容）；call_server_tool/call_group_tool/REST smart/execute_openapi_impl/rmcp_bridge log_call_activity 共 8 个调用点传入 group_name 与 bearer key id/name。
- [M] Logs 页时间戳 WKWebView（macOS）解析 Invalid Date（空格分隔非 ISO 串，JSCore 不宽容）→ **已修**：解析前 replace(' ','T') + NaN 回退 Date.now()。
- [M] 非 Tauri SSE 路径日志数组无上限增长 → **已修**：append 后裁剪至 1000 条。
- [L] DualWriter 死代码（env_logger 输出实际不进 DB，模块注释误导）→ 记录缓办（接入需整行缓冲改造）。
- [L] FTS 搜索候选上限 5000 静默截断 → 记录缓办。
- [L] code_mode 内层 tools.call 无独立 activity（外层单条覆盖，副作用型内层调用无法按调用审计）→ 记录缓办（审计粒度取舍）。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored)。全绿。

## R44（2026-11-27）
**重点域**：MCPB 安装与运行时管理（mcpb_service/runtime_env/commands/runtime/前端安装流）
**逐文件结论**：zip-slip 双重防护/1GB 增量上限/manifest 校验/名字白名单均健壮；runtime PATH 注入与版本管理正确；node 下载 SHA-256 对照官方 SHASUMS；前端安装流状态机完整；MCPB 清单无外部校验和字段（bundle 内部，不适用）。
**发现与修复**（1 [M] + 2 [L] 全修）：
- [M] MCPB 服务器删除不清理解压目录与 per-server 缓存（uploads/mcpb/server-{name} + npm-cache/uv-cache/uv-tools-{name} 永久残留，反复装卸无限累积磁盘）→ **已修**：server_service::delete 提交后 best-effort 清理四类目录（名字经 validate_server_name 白名单，join 安全；失败 warn 不阻塞）；app_local_dir 改 pub。
- [L] MCPB 并发上传 temp 目录 TOCTOU（exists 检查 + 同进程 pid 兜底无区分度）→ **已修**：原子 create_dir EXCL 语义 + attempt 递增重试。
- [L] install_python_version 缺安装后健康校验（uv 偶发 exit 0 但产物不完整时标记 installed 而解释器不可用）→ **已修**：find_user_python 定位解释器执行 --version 校验（与 node 路径对齐），失败清理 cpython 目录并报错；find_user_python 改 pub。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored)。全绿。

## R45（2026-11-27）
**重点域**：Prompts / Resources / 内置服务器数据面（prompt_service/resource_service/bridge 转发/FTS/前端页面）
**逐文件结论**：prompt_service（模板单遍扫描防交叉展开）、resource_service（双去重/通知对称）、bridge prompts/resources 门控三层对称、fts_service（白名单+转义）、commands（admin 门控）、前端两页竞态守卫——全部无 [H]/[M]。
**发现与处置**（2 [L]）：
- [L] legacy resources/subscribe 不做可见性校验（受限 key 可订阅无权读取的 builtin 资源 uri，探测"何时被修改"元信息）→ **已修**：subscribe 对非 ui:// uri 复用 read_resource 的可见性判定（scope/bearer/selection 三层），不可见返回 not-found；ui:// 与上游转发路径保持不变。
- [L] builtin prompts/resources 的 MCP 可见性与 RAG/decision 开关耦合（两者全关时内容对所有 MCP 客户端静默消失）→ **记录待维护者确认意图**（若为有意设计建议 UI 提示；若非有意应解耦 builtin_server_active）。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored)。全绿。

## R46（2026-11-27）
**重点域**：前端页面层深读（pages/components/layouts 全量，排除已核文件）
**逐文件结论**：Dashboard/LogsPage/SkillsPage/GroupsPage/ServerForm（quoteArg 引号往返严谨）/AddGroupForm/EditGroupForm/JSONImportForm/BearerKeyRow/DataCleanupSection/SmartRoutingSection/McpRouterSection/SystemSettingsSection/ExportConfigSection/RouteConfigSection/InstallConfigSection/OAuthClientsPager/MainLayout/Sidebar/ProtectedRoute/logService 全部无问题。
**发现与修复**（3 [M] + 2 [L] 全修）：
- [M] GroupImportForm 部分失败时错误详情被立即销毁（onSuccess 关闭对话框，与 JSONImportForm R20 同源漏修）→ **已修**：仅全成功才关闭。
- [M] Bearer Key 创建按钮无在途防重（双击并发 POST 产生两条同名密钥）→ **已修**：creatingKey 状态 + finally 复位 + 按钮禁用。
- [M] Activity 页"清空全部活动记录"无确认框且无防重（全仓库唯一无确认的全量删除入口）→ **已修**：ConfirmDialog（activity.confirmCleanup 键已存在）+ cleaning 状态。
- [L] Market 列表卡片用数组索引作 key → **已修**：改 server.name / server.server?.name。
- [L] Prompts/Resources/Skills 空筛选提示复用 market.noServers（语义错位）→ **已修**：新增 common.noResults 六语言，三页替换；键集合 ALL CONSISTENT。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored)。全绿。

## R47（2026-11-27）
**重点域**：FTS 全文索引与搜索一致性（fts_service 全量/各表写路径同步/搜索查询/前端防抖竞态查漏）
**逐文件结论**：servers/skills/prompts/resources/rag/log 六表写路径 FTS 同步全部同事务且文本构造与白名单一致；rebuild BEGIN IMMEDIATE 并发安全；前端搜索页防抖+reqId 模式全仓库一致无漏网。
**发现与修复**（1 [M] + 1 [L] 全修）：
- [M] groups 的 instructions 字段写进 FTS 文本但 rebuild 白名单不含该列——每次启动 rebuild_all 把 instructions 从索引抹掉（重启后按指令内容搜不到分组，直到下次编辑）→ **已修**：text_columns Groups 分支加入 "instructions"（与 tags 同理非敏感）。
- [L] FTS weighted 搜索 per-token LIMIT 截断使高频 token（如 "error"）超限命中彻底消失（非排名靠后），深分页丢条目且多 token 命中数被低估 → **已修**：去掉 per-token LIMIT（候选集由源表 retention 界定），最终 truncate 仍封顶输出。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored，含 group instructions FTS 回归测试)。全绿。

## R48（2026-11-27）
**重点域**：桌面集成与系统交互（notification/dialog/剪贴板/自启动/主题语言跟随/window 事件全量盘点）
**逐文件结论**：single_instance 回调正确；clipboard 全部调用点有结果反馈；externalLink 拦截器单例+协议白名单；全部 addEventListener 逐一核对 add/remove 对称（capture 标志一致）；notification 插件注册但无发送点（无敏感数据面）；无 deep-link/文件关联；无 beforeunload/visibilitychange 监听。
**发现与修复**（1 [M]）：
- [M] RAG 文件/文件夹选择器在 async 命令线程直接阻塞（blocking_pick_files/folder 阻塞 tokio worker，对话框开多久阻塞多久；同仓库其余 3 处对话框均 spawn_blocking，skill_service 注释明确该约定）→ **已修**：两命令改 spawn_blocking 包裹（对齐 mcpb_service 模式）。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored)。全绿。

## R49（2026-11-27）
**重点域**：数据模型与 DB 层（db/mod.rs/迁移 v26-v45 逐个/models 全部/索引覆盖/大 JSON 列/级联）
**逐文件结论**：连接池配置合理（WAL/5s busy_timeout/FK 关闭有注释）；v26-v45 逐个核过全部幂等无数据丢失；models serde 命名一致；索引覆盖主体到位；动态 SQL 无注入面。
**发现与修复**（1 [H] + 1 [M] + 1 [L] 修复 + 2 [L] 记录）：
- [H] 删除/重建同名 server 继承旧 OAuth 凭据（oauth_upstream_tokens name-keyed 但 delete/rename 不级联——重建同名指向不同上游时把旧上游 token 发给新上游，凭据跨主机泄漏；rename 后孤儿行滞留 refresh token）→ **已修**：delete 事务内 DELETE 该表；rename 事务内 UPDATE 到新名（同服务器同上游，保留授权）。
- [M] servers 行任一 JSON 列（args/env/headers/options/openapi/proxy/passthrough_headers/oauth）损坏 → 整个服务器列表不可用（map_row 严格 `?` 与 tags/metadata 的宽容策略不一致）→ **已修**：新增 lenient_json_col helper，8 列统一降级为 None + warn。
- [L] 删除 bearer key 不清理 bearer_key_usage 行 → **已修**：delete 同事务级联。
- [L] activity_log group_name/key_name 筛选无索引 → 记录缓办（桌面规模影响有限）。
- [L] keep_alive_interval 负值回绕（实际不可达）→ 记录在案。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored)。全绿。

## R50（2026-11-27，收尾轮）
**重点域**：交叉验证（前 49 轮修复相互影响）+ 未覆盖角落 + 整体收口判断
**逐项结论**：7 组跨轮交叉点（R43×R28 脱敏、R34×R49 级联、R23/R34×guard 豁免、R25×SSRF 双跳、R24×on_demand 指纹、R39×导出脱敏、R35×R47 prune/FTS）全部自洽；build.rs/scripts/tauri.conf.json/测试基建/契约脚本全部通过；编译零警告、四源版本一致、fs 权限移除无功能回归。
**发现与处置**（1 [M] + 3 [L]）：
- [M] doc/upgrade 的 staged rename 半完成（26.11.19→26.11.20 已 staged 但 worktree 已删 20、25 未跟踪）→ **已修**：索引修正为 26.11.19→26.11.25（与合并意图一致）。
- [L] tower-http 依赖死代码化（R13 移除 CORS 后无引用）→ **已修**：从 Cargo.toml 删除。
- [L] tray r30_tests 复制生产逻辑（漂移风险）→ **已修**：提取 chars_meta（cfg any(windows,test)），测试委托生产函数。
- [L] Windows %7BPATH%7D 类大写编码段误报（fail-closed 方向，概率极低）→ 记录，收到误报再收紧。
**收口判断**：可以收口——三套验证全绿、交叉点自洽、无 [H] 遗留。
**验证**：tsc 0 错；vitest 2191 passed (108 files)；cargo test --lib 557 passed (29 ignored)。全绿。
