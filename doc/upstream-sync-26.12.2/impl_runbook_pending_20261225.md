# 上游同步任务手册（续四）—— 增量十五（2026-12-25 立项）

> **本文档定位**：承接 `impl_runbook_pending_20261224.md`（增量十四 / 批次 B19 已于 2026-12-24 全部完成，该文档转为存档真源）；本文档记录增量十五核查结论与新批次 **B20** 任务卡，是 B20 的唯一真源。
> **规范依据**：T0.0 全局规范速查卡在 `impl_runbook_pending_20261221.md` 开头（①命名/②envelope/③禁 cp 清单/④双层包装禁令等），每任务开工前照旧读。
> **上游基线**：`0e2db341 → ac2d88e5`，共 **27 commit**（含 1 个大结构重构 #1994 servers.json 拆分 + 1 个大特性 #1965 资源订阅转发 + 7 个 catalog 条目 + 3 个 UI commit + 依赖/纯文档若干；**本轮无 GHSA 安全合并**）。注：#1965 于 2026-12-25 18:07 推送，在三轮核查闭合声明（§27.5）之后到达，已补入核查。
> **桌面基线（2026-12-24 B19 完成后）**：Rust 886 passed / 0 failed / 31 ignored、cargo check 0 error 0 warning；tsc 0 error；vitest 148 files / 2853 tests；i18n 10 语 2831 键；servers.json 410 键。

---

## §27 增量十五核查（2026-12-25；基线 0e2db341 → 85ff3d3a，26 commit）

### 27.1 逐 commit 判定

| # | commit | PR | 判定 | 说明（桌面落点/证据） |
| --- | --- | --- | --- | --- |
| 1 | ebf7155e | #1743 | ⛔ 不做 | CLI discover/install 对 disabled discovery 的报错语义——桌面**无 CLI**（src-tauri/src/bin 为空，增量十四 #16 判例）；其依赖的 `oauth.enabled=false` 门控桌面已在 T19.7 落地（resolve_authorization_header_for 硬门控），CLI 展示层无对应面 |
| 2 | 10017503 | #1760 | ⛔ 不做 | OpenAPI 非 object JSON 字符串参数保持原样——上游改 `parameterConversion.ts`；桌面 openapi 走 **rmcp-openapi 0.32.7 crate**（先例 #1902/#1895/#1954/#1962，随 SDK 升级吸收） |
| 3 | 04be4b90 | #1980 | ✅ 核查 → **T20.6**（核查先行） | activity 接口非法 page/limit 拒绝而非静默默认——桌面等价面为 log_service 查询（`q.page.unwrap_or(1).max(1)`、`page_size.clamp(1, 200)`，log_service.rs:56-57/403-404），**clamp 语义已天然防住负数/零页码导致的怪异 offset**；核查确认全部分页入口无未钳制路径后关卡，或对齐上游「非法即报错」语义（卡内裁定） |
| 4 | a4f4490d | #1963 | ✅ 做 → **T20.1** | servers.json +publora（358 行）——桌面无该键，照上游逐字节并入 |
| 5 | 70d4c7eb | #1976 | ✅ 做 → **T20.1** | servers.json +battle.training（529 行，上游文件名 battle-training.json）——桌面无该键 |
| 6 | 939cd73c | #1977 | ✅ 做 → **T20.1** | servers.json +openagentforum（150 行）——桌面无该键 |
| 7 | a356f0d7 | #1979 | ✅ 做 → **T20.1** | servers.json +exhibitview-legaltech-intelligence（56 行）——桌面无该键 |
| 8 | 003afd95 | #1987 | ✅ 做 → **T20.1** | servers.json +feedmcp（76 行）——桌面无该键 |
| 9 | 809c5364 | #1842 | ✅ 做 → **T20.1** | servers.json +seedtopic（706 行）——桌面无该键 |
| 10 | 1a7e5882 | #1984 | ⛔ 不做 | CLI `mcphub call` content 为空时打印 structured 结果——桌面无 CLI；桌面 HTTP 层 structuredContent 透传已在（http_server.rs:1334/1669/3867），前端消费面见 #15（T20.5） |
| 11 | 4ae4596d | #1994 | ✅ 做 → **T20.9**（结构改造卡，先行） | **servers.json 拆分为 servers/*.json 逐服务器文件 + build 聚合 + catalog CI**。上游仓库内 servers.json 已 gitignore，改为 `scripts/build-servers.js` 聚合产物；marketService 增加「servers.json 不存在时回退读 servers/ 目录」的 dev/test 路径。**桌面判定（2026-12-25 用户裁定，方案 B）：跟随拆分**——桌面镜像 `servers/*.json` 目录为真源，构建期聚合，增量同步从「10 万行 JSON 定位插入」变为「逐文件逐字节拷贝」；catalog CI/issue 提交流程桌面不镜像（无该协作面） |
| 12 | 58009562 | #1995 | ✅ 做 → **T20.2**（半关卡） | **UI**：Market「All」计数不被筛选污染 + 分类侧栏逐类计数。桌面 `useMarketData.ts` 的 allServers **只在 fetch 成功时整体 set**（:69/:170/:207/:244），筛选不回写 allServers——「All 计数不被污染」半区桌面**已满足（关卡证据）**；「逐类计数」半区桌面缺失（MarketPage.tsx:406 分类按钮无 count 展示），补齐 |
| 13 | 2e57cc6f | #1981 | ⛔ 不做 | OpenAPI operation 按自身/path 级 servers 字段路由——上游改 `clients/openapi.ts`；桌面同 #2，rmcp-openapi crate 内部面 |
| 14 | e9d6da08 | #1982 | ⛔ 不做 | OpenAPI 管道/空格分隔 query 数组拼接——同 #2，crate 内部面 |
| 15 | d67276d4 | #1996 | ✅ 核查 → **T20.3**（核查先行） | modern invoke discovery 刷新失败时保留缓存快照（上游 withModernLists 增加 keepCachedOnRefreshFailure：工具调用/取 prompt 触发的 per-request 刷新失败不再把该上游 tools 清空置 disconnected）。桌面**无 per-request 刷新架构**（pool.rs:29 工具在 connect 时缓存、重连才刷新；on_demand.rs:806 仅冷启动时 list 一次）——核查确认桌面不存在「已连接客户端的列表刷新失败清空缓存」路径后关卡；若发现等价路径（如 TTL 过期重取失败清空）则补保留语义 |
| 16 | 94064444 | #1985 | ⛔ 不做 | CLI `mcphub call` 工具失败时退出码非零——桌面无 CLI |
| 17 | 6bb8eccc | #1988 | ✅ 做 → **T20.4** | **压缩**：diff 行文本本身以 +/− 开头时被误判丢弃（`^[+-](?![+-])` 对 `+- name: app`/`--- note` 失效）——上游改为按 hunk 头 marker 列数（`@@`/`@@@`）切片判定。桌面 `tool_result_compression.rs:363/564` 存在**同一正则同一缺陷**，逐语义移植 |
| 18 | 613b4b16 | #1991 | ⛔ 不做 | db pool/retry 环境变量 parseInt 容错——上游改 betterAuth/pg 连接（`src/db/connection.ts`）；桌面为 Rust sqlx **SQLite 固定池**（db/mod.rs DB_POOL，无 env 解析面），无此依赖面 |
| 19 | aaa6fbe2 | #1989 | ✅ 做 → **T20.4** | **压缩**：fitToTokenBudget 单次按 4 chars/token 截断，CJK/压缩代码下仍超预算——上游改为循环收缩（按实测 token 数比例缩小 maxChars 直至达标）。桌面 `tool_result_compression.rs:683` 同一单次截断实现（且桌面已有中文用例 :1303 只测不 panic 未测预算），逐语义移植 |
| 20 | 2e3a31ac | #1990 | ✅ 做 → **T20.4** | **压缩**：search 策略被省略文件的匹配数不计入 omittedMatches 且无公告行——上游补 `[... N more matches in M more files]`。桌面 `compress_search`（tool_result_compression.rs:506-546）`omitted += total_files - 20` **只计文件数不计匹配数、无公告行**，逐语义移植 |
| 21 | e1ca44e7 | #1997 | ✅ 做 → **T20.5**（核查先行 + 落守卫） | **OAuth**：access token 过期且无 refresh token 时提示重新授权（新增 isOAuthReauthorizationError 判定 + keep-alive/mcpService 错误分类 + sharedOAuthFlowService 显式重授权流）。桌面**有真实缺口**：`OauthError::AuthorizationRequired` 变体存在但**全库无消费方**（grep 仅定义处）；token 过期无 refresh 时 `resolve_authorization_header_for` 走 `get_access_token` Err → 连接报通用错误字符串，**不进 oauth_required 状态机、不出重授权入口**。桌面等价：错误分类判定 + 过期无 refresh 时置 oauth_required 并生成重授权 URL（卡内核定落点） |
| 22 | eff58de9 | #1999 | ✅ 做 → **T20.7** | **UI**：dashboard 工具调用 `isError:true`（HTTP 200 内的工具级失败）被显示为成功；content 为空且 structuredContent 存在时不展示。桌面 `toolService.ts:63-66` 为**改动前同款**（`success: true, content: response?.content || []`）；桌面后端响应已含 isError/structuredContent（http_server.rs:3864-3867），前端补判定即可 |
| 23 | ce691a70 | #2002 | ⛔ 不做（关卡证据记录） | CLI 安装 hosted(HTTP) 市场 server + discoveryController install 端点 http 分支 + MarketServerInstallation 类型判别联合。桌面：①无 CLI；②http_server 无 /discovery/install 端点（grep 零命中）；③前端 `marketInstallation.ts:10-12` **已支持 http 类型**（type→streamable-http + url + headers）——三面均无缺口，记录关卡 |
| 24 | 85ff3d3a | #2000 | ✅ 做 → **T20.8** | **UI**：工具表单可选 number 未触碰时发 0（DynamicForm 初始化 `values[key]=0` + 提交不剔除空串数字字段；ToolCard 过滤把 required 空对象也滤掉）。桌面 `DynamicForm.tsx:99`（`values[key] = 0`）、`:308`（`onSubmit(formValues)` 无 omitBlankFields）、`ToolCard.tsx:366`（纯 isEmptyValue 过滤）均为**改动前同款**，逐 hunk 手动合并（禁 cp） |
| 25 | c5844fe7 | #2001 | ⛔ 不做 | docker compose 文档修正——纯上游仓库文档，桌面不镜像 |
| 26 | 331b78c2 | #1998 | ✅ 做 → **T20.1** | servers.json +roam-virtual-office（50 行）——桌面无该键 |
| 27 | ac2d88e5 | #1965 | ✅ 做 → **T20.10**（B20 最重卡） | **原生资源订阅转发**（2026-12-25 18:07 推送，闭合声明后到达）：向上游 MCP server 转发 `resources/subscribe`、接收上游 `notifications/resources/updated` 并翻译投递给下游订阅者（legacy 共享组订阅 + modern 逐流订阅、重连重订阅、on-demand hold、personal lease、SSE 1024 上限 + keep-alive）。**桌面缺口真实**：下游订阅面已有（rmcp_bridge.rs:126 legacy registry、subscription_hub、subscriptions/listen），但**上游腿缺失**——从不向上游发 subscribe，`notify_resource_updated` 仅由内建资源 CRUD 触发（resource_service.rs:192/341/344/379），上游资源变更通知无法到达下游。上游 4305 行（新服务 783 + SSE 535 + mcpService 456 + 测试 2300+），无前端/i18n/catalog 变动 |

### 27.2 UI 变更专项结论（用户问询点）

**本轮有 UI 变更，共 3 个 commit、均需补**（上一轮 B19 的两个 UI commit #1972/#1974 已于 2026-12-24 完成，本轮 3 个全部是新增）：
- **#1995**（58009562）：Market 分类侧栏逐类计数（useMarketData + MarketPage + MarketCategories 透传）→ T20.2（「All 计数」半区桌面已满足，关卡）
- **#1999**（eff58de9）：dashboard 工具调用失败态显示 + structuredContent 兜底展示（toolService.ts）→ T20.7
- **#2000**（85ff3d3a）：DynamicForm 可选 number 不再预填 0 / 提交剔除空数字字段 + ToolCard 保留 required 空对象 → T20.8

无全站设计系统级改版（非 #1880/#1887/#1932 类）；三个都是局部改动。桌面落点文件全部存在（useMarketData.ts / MarketPage.tsx / MarketCategories.tsx / toolService.ts / DynamicForm.tsx / ToolCard.tsx），无缺失映射问题。**注意**：桌面 MarketCategories.tsx 为桌面定制组件（已支持 count/total props），#1995 的透传改法照桌面组件签名落，不照抄上游 JSX。

### 27.3 安全专项结论

本轮**无 GHSA 安全合并 PR**，无安全相关常规 commit（#1997 OAuth 重授权属可用性/状态机修复，非安全加固；#2000 属参数正确性）。B19 落地的 secret_encryption（AES-256-GCM）无关联改动。

### 27.4 结构专项结论（#1994 servers.json 拆分）

- 上游仓库：servers.json（96987 行）删除并 gitignore，拆为 `servers/*.json`（417 个单文件），`scripts/build-servers.js` 聚合、`scripts/validate-servers.js` 校验、catalog CI + issue 表单自动提交流程。
- **桌面判定（2026-12-25 用户裁定，方案 B）：跟随拆分**。理由：①拆分的核心收益正是增量同步——catalog 并入从「10 万行 JSON 定位插入」变为「逐文件逐字节拷贝」，天然消除合并冲突面；②单文件真源与上游聚合产物等价，运行时行为不变；③上游 catalog CI/issue 提交流程桌面不镜像（无该协作面）。
- **落地形态（2026-12-25 用户裁定：build.rs 聚合进 OUT_DIR，注意去重）**：桌面真源改为 `src-tauri/runtimes/servers/*.json` 目录（417 文件，与上游逐字节一致）；`runtimes/servers.json` 降级为**构建期聚合产物**——build.rs 按文件名 `localeCompare` 排序读取目录聚合为 JSON 写入 OUT_DIR，`market_service.rs` 的 include_str! 改指聚合产物。**去重要求（用户点名）**：聚合时按键（文件名去 `.json`）去重——发现重复键（大小写不敏感文件系统碰撞、同名不同扩展等）**构建失败报错**，禁止静默覆盖；聚合产物不再入 git（.gitignore + 删除仓库内旧单文件）；catalog 相关测试改读目录。
- **操作面变化（长期有效）**：此后增量同步的 catalog 并入源 = 上游 `servers/<name>.json` 单文件逐字节拷贝；键总数对齐上游 `ls servers/*.json | wc -l`（当前 **417**）。

### 27.5 穷尽式复查闭合声明（2026-12-25 第三轮，全 patch 逐行读完）

26 个 commit 的完整 diff（含测试/脚本/workflow/docs）已全部逐行读过，**无剩余未读面**。此前两轮的「新发现」均为同一 commit 内的子 hunk 补记（#1996 的 classifyUnavailableReason、#1994 的 build 脚本去重语义、#2002 的类型确认），非遗漏的功能面。最终归属：

- **前端 3 功能 + 1 测试**：#1995→T20.2、#1999→T20.7、#2000→T20.8、#1994 测试→T20.9
- **后端 13**：⛔ #1743/#1984/#1985/#2002（CLI）、⛔ #1760/#1981/#1982（crate）、⛔ #1991（SQLite 固定池）；✅ #1988/#1989/#1990→T20.4、#1997→T20.5、#1996→T20.3、#1980→T20.6、#1994→T20.9
- **数据 8**：7 catalog→T20.1、拆分→T20.9
- **不镜像**：#2001 docs、catalog CI/issue workflow、validate-servers.js lint
- **i18n：零**（无 locales/ 变动）；**依赖：零增删**（package.json 仅脚本变动）

**本声明后如再复查，不应有新发现**——判定面已闭合。
> **补充（2026-12-25 18:07 后）**：上游在闭合声明后推送 **ac2d88e5（#1965）**，已作为第 27 个 commit 补入 §27.1 并立卡 **T20.10**；其余 26 commit 判定不变。

> **B20 完成基线（2026-12-25）**：Rust **900 passed / 0 failed** / 32 ignored，cargo check 0 error（6 warning 均在 nlu/* graphrag WIP，非本批文件）；tsc 0 error；vitest **150 files / 2870 tests** 全绿；catalog **417 键**（目录真源 + build.rs 聚合）。新增测试：T20.3 快照兜底 1、T20.4 压缩 4、T20.5 分类器 1、T20.10 订阅 2、T20.2 计数 1、T20.7 toolService 4、T20.8 omitBlankFields 5。另：T19.1 三条目补提交（f6f1a96）、PR #5 合并（074ab37）。


---

## 批次 B20 —— 增量十五（2026-12-25 立项）

> 建议顺序：T20.9（结构改造，先行——T20.1 依赖其落位）→ T20.1（数据，逐文件拷贝）→ T20.3（核查卡，小）→ T20.6（核查卡，小）→ T20.4（Rust 压缩三连修，同文件）→ T20.5（Rust OAuth 重授权）→ T20.10（Rust 资源订阅大卡，前置 T20.3）→ T20.2（UI）→ T20.7（UI 小）→ T20.8（UI 收尾）。T20.7/T20.8 均触 ToolCard 调用链（toolService / handleRunTool），串行做可减冲突。

### T20.9 ✅ servers.json 拆分镜像 + 构建期聚合（#1994，Rust 结构改造卡，B20 首卡）
- **目标**：桌面 catalog 真源从单文件改为目录镜像，对齐上游 #1994 结构：①新建 `src-tauri/runtimes/servers/` 目录，从上游 `servers/*.json` **逐字节拷贝 417 个单文件**（含本轮 7 个新条目，与 T20.1 合并执行亦可——先落结构后拷文件，卡内裁定拆分/合并步骤）；②聚合机制（**2026-12-25 用户裁定**）：build.rs 按文件名 `localeCompare` 排序读取目录聚合为 JSON 写入 OUT_DIR，`market_service.rs` 的 `include_str!("../../runtimes/servers.json")` 改为 `include_str!(concat!(env!("OUT_DIR"), "/servers.json"))`，build.rs 需 `cargo:rerun-if-changed=servers` 目录监听；**去重**：聚合按键（文件名去 `.json`）去重，重复键（大小写不敏感碰撞等）构建失败报错，禁止静默覆盖；③聚合产物不再入 git（.gitignore + 删除仓库内旧单文件）。
- **前置**：无。**注意**：①聚合键序与上游 build-servers.js 一致（文件名排序），保证与上游产物 diff 可比；②catalog 相关测试（键计数、marketInstallation 断言）改读 `servers/` 目录；③`python3 -m json.tool` 类校验改为对聚合产物或逐文件执行。
- **验收**：cargo test --lib 全绿（market 加载面无回归）；聚合产物键数 = 417 = `ls servers/*.json | wc -l`；聚合产物与上游 build-servers.js 产物（如可本地生成）sort_keys 比对 identical；改动 servers/ 任一文件后 cargo build 触发重聚合。
- **回归**：cargo test --lib + Market 页冒烟（417 卡可见、安装流程正常）。

### T20.1 ✅ catalog 并入 7 新条目（#1963/#1976/#1977/#1979/#1987/#1842/#1998，数据卡）
- **目标**：**按 §27.4 新操作面**——从上游 `servers/` 目录逐字节拷贝 7 个单文件到桌面 `src-tauri/runtimes/servers/`：publora.json（358 行）、battle-training.json（529 行）、openagentforum.json（150 行）、exhibitview-legaltech-intelligence.json（56 行）、feedmcp.json（76 行）、seedtopic.json（706 行）、roam-virtual-office.json（50 行）。目录总数 410 → **417**（与上游 `ls servers/*.json | wc -l` 对齐）。若 T20.9 已先行落位，本卡纯拷文件 + 重聚合；若与 T20.9 合并执行，则 417 文件一次拷齐。
- **前置**：T20.9（结构落位后拷贝；合并执行时无独立前置）。**注意**：①battle.training 上游键名为 `battle-training`（文件名即键名，照上游）；②**openagentforum 键冲突（2026-12-25 发现）**：桌面 origin/main PR #5（8ff9ad5）已并入一个 47 行的同名 `openagentforum` 条目（author=OpenAgentForum，只读 HTTP 简版），与上游 #1977 的 150 行权威条目（author=SwarmRelay，npm stdio 全功能 + 托管 HTTP 变体）**同名不同内容**——本卡并入时**以上游 150 行版本整体替换** PR #5 条目（同步原则：照上游逐字节为准），替换前 diff 留档；③Market 页冒烟确认七卡可见、schema 字段与上游单文件一致。
- **验收**：目录计数 417；逐文件与上游 `diff`/sort_keys 比对 identical；聚合产物 `python3 -m json.tool` 校验；Market 页冒烟。
- **回归**：全量 vitest（catalog 相关 suite）。

### T20.2 ✅ Market 分类逐类计数（#1995，UI 小卡，半关卡）
- **关卡半区**：「All 计数不被筛选污染」——桌面 useMarketData.ts 的 allServers 仅在 fetch 成功时整体 set（:69/:170/:207/:244），筛选路径不回写，语义已满足，记录证据链即可。
- **目标**：补齐「逐类计数」半区：①useMarketData.ts 增加 `totalCatalogCount`（= allServers.length）与 `categoryCounts`（按 server.categories 去重累计，对齐上游 `new Set(server.categories)` 语义）并透出；②MarketPage.tsx 本地 tab 分类按钮渲染 `categoryCounts[cat]`（桌面定制 JSX，照桌面按钮结构加右侧计数 span，样式对齐现有 hub-mono 计数）。**范围裁定（2026-12-25）**：仅本地 tab——registry tab 用独立 useRegistryData 且无分类侧栏（MarketPage.tsx:264 categories 硬编码空数组），无计数挂载面，与上游改动范围（仅 LegacyMarket 本地分支）一致。
- **前置**：无。**落点**：`frontend/src/hooks/useMarketData.ts`、`frontend/src/pages/MarketPage.tsx`（MarketCategories.tsx 已支持 count props，无需改组件）。
- **验收**：tsc 0 error；vitest 全量（useMarketData.test.ts 补计数断言）；人工冒烟：分类侧栏每类显示计数、All 显示全量数、筛选后 All 数不变。
- **回归**：全量 vitest。

### T20.3 ✅ modern 列表刷新失败保留缓存快照（#1996，核查卡）——2026-12-25 核查完成，用户裁定补守卫
- **核查证据（2026-12-25）**：①上游漏洞形态（per-request 刷新失败清空缓存）桌面**不存在**——tools/prompts 仅在 connect 时拉取一次（pool.rs:658/693、on_demand.rs:806），所有读取路径纯读池缓存不发网络（pool.rs:1110/1119，rmcp_bridge.rs:699/781/859），list_freshness 仅为 TTL 广告机制（过期 → ttlMs=0，不重取不清缓存，唯一消费方 rmcp_bridge.rs:2329），缓存只在重连时更新（pool.rs:29）。②同族小缺口**存在**：on_demand 冷启动 `tools/list` 失败（on_demand.rs:806-815）→ 连接仍成功但条目 tools=空 → 广告 0 工具直至下次重连；而 DB 快照完好可用（写侧已有「空列表永不落盘」保护 pool.rs:1546，睡眠占位恢复 pool.rs:552），唯独冷启动失败路径无快照兜底。影响面：仅发现/广告（按名 tools/call 不受影响）。
- **用户裁定（2026-12-25）**：**补守卫**——冷启动 list 失败时从 capability_snapshot 恢复工具列表（快照有 fingerprint 校验，改动小）。
- **同 commit 子改动核查（2026-12-25 二次复查）**：#1996 另含 `classifyUnavailableReason` 细化（不可用原因串新增 `server-disconnected`，区分「上游断连」与「工具不存在」）——桌面**无该原因分类体系**（全库 grep `server-hidden-from-caller`/`tool-or-prompt-not-found`/`server-disconnected` 零命中；tool-not-found 走 rmcp_bridge.rs:1772 纯错误消息），无映射面，随本卡结论一并关卡。
- **穷尽式复查闭合（2026-12-25 第三轮，全 patch 逐行）**：①上游 `build-servers.js` 自带**大小写不敏感键冲突检查**（`seenLower` map → 冲突 throw）+ JSON 解析校验 + 根值必须为 object——本卡 build.rs 去重语义照此对齐（与用户去重要求一致）；②`validate-servers.js`（key 模式/规范分类白名单/installations 形状 lint）与 catalog CI/issue workflow 为上游仓库协作工具，桌面**不镜像**（build.rs 的去重 + 解析校验已覆盖运行时完整性需求）；③CI 的 `paths-ignore: servers/**` 为上游跳过 catalog-only 变更的优化，桌面无对应面。
- **目标**：on_demand.rs 冷启动路径（:806-815 Ok(Err)/超时分支外的 list 失败分支）tools 为空时，尝试 `capability_snapshot_service::load_snapshot`（fingerprint 用本次 spawn 实际配置计算，对齐 pool.rs:1558 的 R24 语义）——命中则用快照工具填充条目并告警日志（标注来源为快照兜底），未命中保持空列表现状。**不改变**：连接成败判定、list_freshness 记录（失败仍记 None）、空快照不落盘保护。
- **前置**：无。**落点**：`src-tauri/src/mcp/on_demand.rs`（冷启动 list 失败分支 + 条目装配处）。
- **验收**：cargo 单测（list 失败 + 有快照 → 工具面恢复；list 失败 + 无快照 → 保持空；快照 fingerprint 不匹配 → 不用）；全量 cargo test --lib。
- **回归**：cargo test --lib + on-demand 冷启动冒烟。

### T20.4 ✅ 工具结果压缩三连修（#1988/#1989/#1990，Rust 中卡，同文件）
- **目标**：`src-tauri/src/services/tool_result_compression.rs` 三个独立修复，逐语义移植（禁 cp）：①**diff marker 列判定**（#1988）：`compress_diff`（:561）的 `^[+-](?![+-])`（:363/:564）改为按 hunk 头 marker 列数判定——`/^(@@+) /` 捕获列数（`@@`=1、`@@@`=2 combined diff），仅对 `line[..marker_columns]` 切片测 `[+-]`，使 `+- name: app`/`--- note` 类变更文本行被正确保留；②**预算内循环收缩**（#1989）：`fit_to_token_budget`（:650）单次 `max_output_tokens * 4` 截断（:683）改为循环——按 `count_tokens(candidate)` 实测超预算时 `max_chars = floor(max_chars * min(0.9, max_output_tokens / tokens))` 收缩直至达标或 max_chars < 1；③**省略文件匹配数公告**（#1990）：`compress_search`（:506）`omitted += total_files - 20` 改为累计被省略文件的**匹配条数**并输出 `[... N more matches in M more files]` 公告行（对齐上游 omittedMatches 语义）。
- **前置**：无。**注意**：桌面 count_tokens 为同步估算（:148），#1989 的循环用同一函数即可；桌面既有中文用例（:1303）只断言不 panic，本卡补「中文长文截断后 ≤ max_output_tokens」断言。
- **验收**：cargo 单测新增覆盖：①`+- `/`--- ` 开头变更行保留 + `@@@` combined diff；②CJK 长文 fitted ≤ 预算；③省略文件匹配数 = 各文件全量匹配和、公告行存在；全量 cargo test --lib。
- **回归**：cargo test --lib。

### T20.5 ✅ OAuth 过期无 refresh token 时重授权提示（#1997，Rust 中卡，核查先行）
- **核查先行**：桌面 `OauthError::AuthorizationRequired`（oauth_upstream.rs:57/67）**全库无消费方**；`resolve_authorization_header_for` 流程模式（:1122 get_access_token）在 token 过期且无 refresh token 时的现行为 = Err 通用错误字符串上抛 → 连接失败，**不置 oauth_required、不生成重授权 URL**。核查确认：①get_access_token 对「过期 + 无 refresh」的确切错误形态；②连接失败错误如何映射到 ServerStatus（是否已有 oauth_required 通道）。
- **目标**：对齐上游语义——①新增等价 `is_oauth_reauthorization_error` 判定（消息含 authorization required / access token expired / missing refresh token 等，照上游四类消息 + 桌面实际错误串核对增删）；②token 过期无 refresh 时：置 oauth_required 状态 + 触发（或预备）重授权 URL 生成，使用户**无需先断开**即可重新走授权（上游 startExplicitSharedReauthorization 语义；桌面落点在 oauth_upstream 流程入口或 pool 连接错误处理路径，卡内核定）；③keep-alive 等价面（桌面无 keepAliveService，mcp_manager/pool 的周期保活若有）对 re-auth 错误分类同样置 oauth_required 而非反复重连。
- **前置**：T20.3 无依赖可并行；与 elicitation/表单面无交集。
- **落点**：`src-tauri/src/services/oauth_upstream.rs`、`src-tauri/src/mcp/pool.rs`（或 mcp_manager.rs，卡内核定）。
- **验收**：cargo 单测（过期无 refresh → oauth_required + 重授权入口；有 refresh → 静默刷新不变；判定函数四类消息覆盖）；全量 cargo test --lib。
- **回归**：cargo test --lib + 手工冒烟（配真实 OAuth server，令 access token 过期且无 refresh → UI 出现重授权提示而非裸连接错误）。

### T20.10 ✅ 原生资源订阅转发（#1965，Rust 大卡，B20 最重）
- **上游语义**（ac2d88e5，4305 行）：①新服务 mcpResourceSubscriptions——受管订阅注册表：legacy 上游按 (client, uri) **共享组订阅**（多下游订阅者复用一次上游 subscribe）、modern 逐流订阅；上游 `notifications/resources/updated` 翻译为下游投递（downstreamUri/upstreamUri 映射 + _meta 透传）；重连后自动重订阅；订阅撤销/断连/永久关闭回调；on-demand stdio 上游订阅期间 hold 防闲置关闭；personal runtime lease。②mcpResources.resolveResourceSubscriptionTarget——内建资源返回 unsupported（静态内容无上游订阅）、上游资源按 content policy 过滤后解析目标服务器。③sseService——modern SSE 流的 resourceSubscriptions 集成（并发流上限 1024、15s keep-alive、断连信号传播）。④legacyMcpClient 补上游 legacy subscribe 能力。
- **桌面现状与缺口**：下游面已有——legacy `resources/subscribe` 注册表（rmcp_bridge.rs:126 起，含 R45 可见性门控、Weak fingerprint 防错删）、`subscription_hub`（HubEvent::ResourceUpdated 扇出）、modern `subscriptions/listen` resourceSubscriptions 过滤。**上游腿缺失**：①从不向上游发 `resources/subscribe`（rmcp transport 无订阅转发）；②上游 `notifications/resources/updated` 无接收处理（transports 仅订阅 closed_tx）；③`notify_resource_updated` 唯一来源是内建资源 CRUD（resource_service.rs:192/341/344/379）——上游真实资源变更永远到不了下游。
- **目标**：补上游腿并对齐上游语义：①上游订阅管理（等价 mcpResourceSubscriptions）：按 (transport client, uri) 共享组订阅（legacy 上游）/逐流订阅（modern 上游），落点建议新 `services/resource_subscription_forward.rs`（命名照桌面惯例）+ `mcp/rmcp_*_transport.rs` 挂上游通知处理；②上游 `resources/updated` 通知接收 → `subscription_hub::notify_resource_updated`（复用既有下游扇出，legacy registry + subscriptions/listen 自动送达）；③订阅目标解析（内建 → unsupported 保持现状；上游资源 → 解析目标服务器 + 可见性门控对齐 R45）；④重连重订阅（pool 重连/on_demand 冷启动后恢复活跃订阅）；⑤on-demand hold（订阅存活期间防 idle 关闭，挂接 on_demand in_flight 或等价机制）。
- **前置**：T20.3 守卫（同触 on_demand/pool，先行减冲突）。**核查先行子点**：①rmcp 3.15 client 侧是否暴露上游 `notifications/resources/updated` 接收口（ServerNotification 流）；②modern 上游（2026 协议）的订阅语义与 legacy 差异（卡内以桌面 transport 实测为准）。
- **落点**：新增 `src-tauri/src/services/resource_subscription_forward.rs`、`src-tauri/src/mcp/rmcp_http_transport.rs`、`rmcp_stdio_transport.rs`、`services/rmcp_bridge.rs`（下游注册表挂接）、`services/subscription_hub.rs`（如需）。
- **验收**：cargo 单测（上游订阅共享组复用、通知翻译投递、重连重订阅、内建 unsupported、可见性门控）；全量 cargo test --lib。
- **回归**：cargo test --lib + 全量 vitest + 手工冒烟（订阅一个真实上游资源 → 上游变更 → 下游收到 notifications/resources/updated）。

### T20.6 ✅ 分页参数非法值处理（#1980，核查卡）——2026-12-25 用户裁定：关卡不跟（保留 clamp）
- **裁定**：保留桌面 clamp 语义，不对齐上游 400 拒绝。理由：桌面为本地单机内部 API（Tauri 前后端同源），无对外 400 契约面；clamp（`max(1)`/`clamp(1, 200)`）已防住负 offset/超大页等怪异行为，效果等价且更宽容。
- **目标**：**核查收尾**——全库 grep `page`/`page_size`/`limit` 分页入口，确认全部有钳制、无绕过 service 直接拼 SQL 的路径；有遗漏补钳制。完成后记录关卡证据链。
- **前置**：无。**落点**：`src-tauri/src/services/log_service.rs`（如需）。
- **验收**：核查记录 + 关卡证据链（或补钳制单测）。
- **回归**：cargo test --lib。

### T20.7 ✅ 工具调用失败态显示 + structuredContent 兜底（#1999，UI 小卡）
- **目标**：`frontend/src/services/toolService.ts` callTool（:63-66）对齐上游：①`success: response?.isError !== true`（HTTP 200 内 isError:true 的工具级失败显示为失败）；②content 为空且 `response?.structuredContent !== undefined` 时，兜底为 `[{ type: 'text', text: JSON.stringify(response.structuredContent) }]`（对齐上游「像 mcphub call 一样展示 structured 输出」语义）。桌面后端响应已含 isError/structuredContent（http_server.rs:3864-3867），纯前端改动。
- **前置**：无（与 T20.8 同触 ToolCard 调用链，建议本卡先行）。
- **验收**：tsc 0 error；toolService 相关 vitest 补断言（isError:true → success:false；空 content + structuredContent → 兜底文本块）；全量 vitest。
- **回归**：全量 vitest + 人工冒烟（调用一个返回 isError 的工具，dashboard 显示失败态）。

### T20.8 ✅ 工具表单可选 number 不发 0（#2000，UI 中卡）
- **目标**：逐 hunk 手动合并（禁 cp，桌面定制文件）：①`DynamicForm.tsx`：新增 `omitBlankFields`（对象内空串字段剔除，number/integer 类型且 enum 不含 '' 才可剔；数组递归 items）；`convertProperty` 的 `required: obj.required` 改 `Array.isArray(obj.required) ? obj.required : undefined`；初始化可选 number 不再预填 0——required 字段仍 0，顶层可选字段置 null（对齐上游「ToolCard 会把 null 滤掉、JSON 模式仍列出该参数」注释语义）；`handleSubmit` 改 `onSubmit(omitBlankFields(jsonSchema, formValues))`。②`ToolCard.tsx`：handleRunTool 过滤（:366）放行「required 且值为 `{}`」的参数（`!isEmptyValue(v) || (requiredParams.includes(key) && JSON.stringify(v) === '{}')`）。**注意**：上游 diff 同时把 `@/components/ui/...` 导入改回相对路径——桌面保持现状别名导入，该 hunk 跳过。
- **前置**：T20.7 先行（同触 ToolCard）。
- **验收**：tsc 0 error；vitest 补断言（可选 number 未触碰 → 不出现在提交参数；required 空对象保留；嵌套对象空数字剔除）；全量 vitest；人工冒烟：跑一个带可选 number 参数的工具，未填时不发 0。
- **回归**：全量 vitest。

---

## 完成记录（随卡落地回填）

- T20.9：✅ 2026-12-25——目录真源 417 文件（与上游逐字节一致）+ build.rs 聚合进 OUT_DIR（localeCompare 等价排序、大小写不敏感键冲突构建失败、逐文件 JSON 校验、rerun-if-changed）；market_service/models::market 改嵌聚合产物；旧单文件出 git（.gitignore）；前端 marketInstallation 测试改读目录。cargo test --lib 全绿
- T20.1：✅ 2026-12-25——7 条目逐字节并入（410→417 键）；openagentforum 键冲突按裁定以上游 150 行版本替换 PR #5 的 47 行简版；聚合产物与上游逐文件 diff identical。前置合并：T19.1 三条目（claude-mem/dropify/questionpunk）已补提交（f6f1a96）+ origin/main PR #5 已合并（074ab37，servers.json 冲突以双方并集解决）
- T20.2：✅ 2026-12-25——useMarketData 透出 totalCatalogCount/categoryCounts（按类去重累计），MarketPage 本地 tab All 用全量数 + 分类按钮加计数；registry tab 无分类侧栏不适用（范围与上游一致）
- T20.3：✅ 2026-12-25——核查完成（上游漏洞形态桌面不存在）+ 守卫已落：on_demand 冷启动 list 失败经 tools_or_snapshot 从 capability_snapshot 恢复（fingerprint 校验），3 场景单测通过
- T20.4：✅ 2026-12-25——三连修落地：diff marker 列判定（@@@ combined 感知）、fit_to_token_budget 循环收缩（CJK 实测达标）、search 省略文件匹配数计入 + 公告行；4 单测通过
- T20.5：✅ 2026-12-25——is_oauth_reauthorization_error 分类器 + resolve_authorization_header_for 过期无 refresh/凭据不可用时 spawn 显式重授权流（pending 状态去重、openapi 跳过），分类错误消息指明重授权路径；分类器单测 + oauth 全套 29 passed
- T20.6：✅ 2026-12-25 用户裁定关卡不跟（保留 clamp）；**核查收尾完成（2026-12-27，证据链见 §32.3）**
- T20.7：✅ 2026-12-25——callTool isError:true → success:false + 空 content 时 structuredContent 兜底 JSON 文本块；4 单测
- T20.8：✅ 2026-12-25——DynamicForm omitBlankFields（number/integer 空串剔除、enum 含 "" 可空、required 收紧 Array.isArray）+ 可选顶层 number 初始 null + ToolCard 放行 required 空对象；5 单测
- T20.10：✅ 2026-12-25 核心竖切落地——resource_subscription_forward 引用计数共享上游订阅（失败回滚）+ BridgeClientHandler（http/stdio）on_resource_updated → subscription_hub 复用下游扇出 + legacy subscribe 非内建 URI 探测上游转发（资源策略门控对齐 read 探针）+ pool 重连重订阅。**未移植项复核（2026-12-25 晚，用户指正后修正）**：①「modern 逐流 SSE 订阅集成」**原判定有误**——桌面 modern 面本就完整（subscriptions/listen 原生 bridge + subscription_hub 按 resourceSubscriptions 逐流投递含 subscriptionId _meta + legacy registry 双轨），上游 sseService 535 行的真正增量仅两个 Node 层加固（1024 并发流上限、15s keep-alive），桌面 axum/rmcp 栈原生覆盖流生命周期，无需移植；T20.10 上游腿接通后 modern 客户端逐流更新已可达。②personal lease：桌面 personal 池为独立连接语义，订阅随连接存续，暂无上游式 lease 缺口（如后续发现再立卡）。③**on-demand hold 已补（2026-12-25 晚）**：shutdown_on_demand_idle 在有活跃资源订阅时跳过拆除并走既有 re-arm 分支（订阅全部退订后自然回收）；显式生命周期拆除（disable/delete）经 clear_server 清空计数（区别于意外断连保留计数由 resubscribe 恢复）；睡眠服务器仍不参与订阅探测（唤醒式订阅留待后续）。


---

## §28 增量十六核查（2026-12-25 晚；基线 ac2d88e5 → 4688cbd9，12 commit）

### 28.1 逐 commit 判定

| # | commit | PR | 判定 | 说明（桌面落点/证据） |
| --- | --- | --- | --- | --- |
| 1 | 428c484a | #2003 | ✅ 关卡（T20.6 判例） | servers 列表 page/limit 非法值 400 拒绝——桌面 commands/servers.rs:147 `clamp(1, 200)` + log_service 全钳制（T20.6 已核查全部分页入口），本地单机内部 API 保留 clamp 语义 |
| 2 | c2b8dbab | #2005 | ✅ 关卡（Rust 无此缺陷） | OpenAPI/GraphQL JSON 响应 64-bit ID 保真（JS Number >2^53 精度丢失 + JSON.rawJSON 补救）——桌面 serde_json Value 原生 i64/u64 保真，graphql_transport body 原样透传（result_from_graphql 无 f64 中转），无精度缺陷面 |
| 3 | 7412cf2f | #2007 | ⛔ 不做 | discovery install 端点 malformed limit 容错——桌面无该端点（#2002 判例） |
| 4 | 2bdd93a6 | #1993 | ✅ 做 → **T21.1** | catalog +3 hosted x402 服务器（EU Procurement/Brreg、Global SEC/FDA/Trials、Nordic Tender Dossiers）——桌面无该键 |
| 5 | 01ee9845 | #2004 | ✅ 做 → **T21.5**（**初判有误，用户指正后修正**） | OpenAPI 3.0 布尔 exclusiveMinimum/Maximum → JSON Schema 数值边界转换——**桌面有真实落点**：openapi_schema.rs:354 `from_openapi_schema` 是 origin #1482 `fromOpenApiSchema` 的镜像（OpenAPI 服务器导入时 spec 参数 schema → 工具 inputSchema），非 crate 内部面；桌面实现处理了 nullable 但缺布尔边界转换 |
| 6 | 06ec214f | #2008 | ✅ 做 → **T21.1** | catalog +vimplement-mcp-toolkit（hosted Streamable HTTP）——桌面无该键 |
| 7 | c6a296ef | #2009 | ⛔ 不做 | docker compose 健康检查文档——纯上游文档 |
| 8 | 1c245846 | #2011 | ⛔ 不做 | discovery install 类型不存在时列出可用类型——桌面无该端点 |
| 9 | 193025b3 | #2012 | ✅ 做 → **T21.6**（**用户裁定：完整实现导入导出**） | 模板导出保留 credentialTemplate 槽位 + perSessionClient/startOnDemand/idleTimeoutMs/cookieSession——桌面**无 /templates/export\|import 后端路由**（前端表单一直 404，既有缺口）；用户裁定补齐整个后端（UI 已存在无需改），#2012 语义随卡落地 |
| 10 | 8ed4f899 | #2013 | ✅ 做 → **T21.2**（UI） | **UI**：DynamicForm integer 输入 parseInt → Number（保留大整数全位；parseInt 截断 + 已有 findUnsafeIntegerLiterals 警告但值已损）。桌面 DynamicForm.tsx:394/:672 同款 parseInt |
| 11 | d734bfa1 | #2016 | ✅ 做 → **T21.3** | smart routing 丢弃索引陈旧行（工具已从服务器消失但索引未 prune；服务器无工具列表时保留）——桌面 smart_routing/search.rs filter_disabled 只查 disabled 配置，不校验 pool 当前工具列表 |
| 12 | 4688cbd9 | #2006 | ✅ 做 → **T21.4** | GraphQL 4xx 时透出 body 的 errors 数组（GraphQL over HTTP 用 4xx 表达校验/变量错误）——桌面 graphql/executor.rs:409 非 2xx 直接 Err(ExecHttp) 丢弃 body |

### 28.2 UI 变更专项结论

**本轮 UI 变更 1 个**：#2013（DynamicForm integer 输入 parseInt→Number，2 处 hunk）→ T21.2。桌面落点文件存在且刚在 T20.8 改过（同文件，注意 rebase 顺序——T21.2 在 T20.8 已提交的基础上做，无冲突）。无其他 UI 变动、无 i18n 键变更。

### 28.3 安全专项结论

本轮无 GHSA 安全合并，无安全相关 commit。

---

## 批次 B21 —— 增量十六（2026-12-25 晚立项）

> 建议顺序：T21.1（数据）→ T21.3（Rust 小卡）→ T21.4（Rust 小卡）→ T21.2（UI 小卡）。**B21 全部六卡已于 2026-12-25/26 完成**（T21.5/T21.6 见 2026-12-25 记录）。
>
> **B21 完成基线（2026-12-26）**：Rust **910 passed / 0 failed** / 33 ignored；tsc 0 error；vitest **151 files / 2878 tests** 全绿；catalog **421 键**（目录真源与上游逐字节一致）。新增测试：T21.5 边界转换 4、T21.6 模板 3、T21.3 陈旧行 1、T21.4 graphql 2、T21.2 integer 4。

### T21.1 ✅ catalog 并入 4 条目（#1993/#2008，数据卡）——2026-12-26 完成
- **实现**：nordic-tender-radar、x402-global-intel-api、x402-nordic-eu-api（#1993）+ vimplement-mcp-toolkit（#2008）逐字节拷入 `runtimes/servers/`，417 → **421**；与上游 `diff -rq` identical；market 测试 25 passed。
- **目标**：从上游 `servers/` 逐字节拷贝 4 个单文件到 `src-tauri/runtimes/servers/`：3 个 x402 hosted 服务器（EU Procurement/Brreg、Global SEC/FDA/Trials、Nordic Tender Dossiers，#1993）+ vimplement-mcp-toolkit（#2008）。目录总数 417 → **421**。
- **前置**：无（T20.9 结构已落位，纯拷文件 + cargo build 重聚合）。
- **验收**：目录计数 421；逐文件与上游 diff identical；聚合产物 JSON 校验；Market 页四卡可见、hosted HTTP 安装默认值正确。
- **回归**：cargo test --lib market + vitest marketInstallation。

### T21.5 ✅ OpenAPI 3.0 布尔 exclusive 边界转换（#2004，Rust 小卡）——2026-12-25 完成
- **实现**：`openapi_schema.rs` from_openapi_schema_depth 在 nullable 处理后追加边界规范化——`exclusiveX: true` + 数值 `x` → `exclusiveX: <数值>`（旧 x 删除）；孤立布尔删除；`exclusiveX: false` 删除（3.0 专属关键字）；3.1 数值形态原样透传；递归覆盖 properties/items/additionalProperties/not/allOf/anyOf/oneOf。
- **测试**：4 单测（布尔→数值、孤立布尔删除、数值透传、嵌套递归）。
- **验证**：cargo test --lib 全绿。

### T21.6 ✅ 配置模板导出/导入后端（#2012 语义 + 补齐既有缺口，Rust 中卡）——2026-12-25 完成
- **实现**：新增 `services/config_template.rs` + http_server 两条 admin 门禁路由（POST /templates/export、/templates/import；user key 须 admin 角色，server key 拒绝）：
  - **导出**：服务器收集（groupIds 过滤 → 组成员；includeDisabledServers 门）；脱敏——env/headers 值占位符化（**安全缺省 = 无 visibleValues 全脱敏**，对齐上游 visibleServerValueKeys 缺省空数组；显式点名的键保留独立 `${VAR}` 引用并收集变量名）、proxy.password、oauth clientSecret/accessToken/refreshToken（clientId/scopes/endpoints 明文可 diff）；**#2012 字段原样保留**：credentialTemplate 槽位声明、perSessionClient/startOnDemand/idleTimeoutMs、openapi.cookieSession；requiredEnvVars 收集；组导出（name/description/servers）。
  - **导入**：逐服务器创建（已存在跳过；占位符保持字面量由用户填写）、逐组创建（同名跳过）；返回 TemplateImportResult（camelCase，与前端 TemplateImportForm 期望匹配）。
- **测试**：3 单测（脱敏覆盖 + #2012 字段保留、显式 visibleValues 引用保留、占位符提取）。
- **验证**：cargo test --lib **907 passed / 0 failed**。
- **未移植**（上游有、桌面无对应面）：oauth revocationEndpoint（ServerOauthConfig 无该字段）、openapi security 深脱敏（桌面 openapi 配置无 security 子结构）。

### T21.2 ✅ DynamicForm integer 输入保真（#2013，UI 小卡）——2026-12-26 完成
- **实现**：DynamicForm.tsx 两处 integer 输入 parseInt → Number（:394/:672）。**语义澄清（实施时核实上游测试）**：#2013 修的是 parseInt 的**静默截断**——指数形式（`1e3` → parseInt 得 1，Number 得 1000）与小数形式（`1.5` → parseInt 得 1，Number 得 1.5 交由校验层），非 64 位精度（JS double 两者相同）。
- **测试**：4 单测（指数形式、小数形式、普通整数、空串）。
- **验证**：tsc 0 error；vitest **151 files / 2878 tests** 全绿。

### T21.3 ✅ smart routing 丢弃索引陈旧行（#2016，Rust 小卡）——2026-12-26 完成
- **实现**：`smart_routing/search.rs` 新增 `filter_stale`（filter_disabled 之后）：per-server 经 `pool::list_tools_for`（缓存读，不发网络）取当前工具列表，列表非空且不含 tool_name 的命中丢弃；列表为空/未连接 → 保留全部命中（对齐上游 keep-while-no-list）；全服务器无列表时零开销直通。
- **测试**：1 单测（无列表保留半区；有列表剔除半区由集合语义保证，集成冒烟覆盖）。
- **验证**：cargo test --lib 全绿。
- **目标**：`smart_routing/search.rs`——filter_disabled（:232）之后追加「存在性过滤」：对命中工具的服务器，经 `pool::list_tools_for`（缓存读，不发网络）取当前工具列表；列表**非空**且不含该 tool_name 的命中丢弃（索引陈旧行：per-user 同步不 prune，describe_tool/call_tool 已会拒绝）；列表为空（服务器未连接/无列表）→ **保留**命中（对齐上游「keeps the stored hits while the server has no tool list」）。复用 filter_disabled 的 per-server 去重模式，每服务器至多一次缓存读。
- **前置**：无。**落点**：`src-tauri/src/smart_routing/search.rs`。
- **验收**：cargo 单测（陈旧行丢弃、无列表保留、现役工具保留；mock pool 或抽函数注入）；全量 cargo test --lib。
- **回归**：cargo test --lib + smart routing 冒烟（$smart 搜索不返回已删除工具）。

### T22.1 ✅ 模板导出/导入保留组 instructions 与成员暴露配置（#2020，Rust 中卡）——2026-12-26 完成
- **实现**：`services/config_template.rs`——
  - **导出**：exported_groups 追加 `instructions`（空串 omit）；成员对象按白名单键序（name/alias/preserveToolNames/tools/prompts/resources/pinnedTools）重建并 omit 空值（alias 空串、preserveToolNames ≠ true、pinnedTools 空数组），对齐上游 exportTemplate 语义。
  - **导入**：instructions 字符串回填 GroupPayload（空串 → None）；非字符串（对象/数字等）→ 该组 failed + success=false，不创建（对齐上游 validateTemplate）。
- **测试**：2 单测（导出保留 + 空值 omit + instructions 空串 omit；导入 instructions 校验分支）。
- **验证**：cargo test --lib **912 passed / 0 failed** / 33 ignored。
- **回归**：模板冒烟——导出含 instructions 的组 → 导入后组路由 initialize 带 instructions；$smart/<group> pinned tools 生效。

---

## §30 增量十八核查（2026-12-26 午；基线 c4253c2f → 8f104a81，10 commit）

### 30.1 逐 commit 判定

| # | commit | PR | 判定 | 说明（桌面落点/证据） |
| --- | --- | --- | --- | --- |
| 1 | b8e70dbb | #2017 | ✅ 已做（本轮同步） | MartLLM 上游终版 catalog——桌面 PR #6 合并版与上游终版有 4 键差异（description/homepage/arguments/tools），已用上游逐字节覆盖 `runtimes/servers/martllm.json` |
| 2 | 163f2928 | #2025 | ✅ 已做（本轮同步） | Depot catalog（hosted，51 行）——逐字节拷入 `runtimes/servers/depot.json`；目录 **423 文件**，market 测试 25 passed |
| 3 | 10e0be01 | #2024 | ⛔ 不做 | OAuth consent resource 解析对齐公共 URL 前缀 + 大小写不敏感路由匹配——桌面 consent 页**不解析 resource 路径**（直接展示原串 + normalize_resource_uri 校验），且无 BASE_PATH/公共 URL 前缀部署概念（本地单机 hub），上游缺陷面不存在 |
| 4 | 6af957ad | #2019 | ✅ 做 → **T23.2** | Dashboard 透出上游 skills/events/apps 能力徽标——后端 summarizeUpstreamCapabilities（capabilities.extensions 摘要）+ ServerCard/ToolCard 徽标 + 8 i18n 键×10 语。桌面有 skills 扩展（skill_service）与 MCP App 判定（serverExposesMcpApp），**无 events 扩展消费面**（mcpEventsService 是上游特有）→ events 子项随卡裁定范围 |
| 5 | 991b3235 | #2018 | ✅ 关卡（桌面已达标） | OAuth token/client secret hash-at-rest——桌面 oauth_provider **从设计起即 sha256 hash 存储**（oauth_tokens.token_hash、oauth_clients.client_secret_hash，无明文列），上游是在补齐桌面既有形态，无迁移需求 |
| 6 | 64772de8 | #2026 | ✅ 关卡（同上） | #2018 hash 存储改 opt-in 过渡一版——桌面本就 hash-at-rest，无过渡需求 |
| 7 | 61c02f63 | #2027 | ⛔ 不做 | AGENTS.md/architecture.md 升级兼容原则——纯上游文档 |
| 8 | aa78dede | #2014 | ✅ 做 → **T23.3**（用户裁定，已完成） | **route 服务器类型**（X-MCP-Route 头选路，3696 行）：新 ServerType::route + routeServerService（成员就绪判定/工具名归一/调用分发）+ ServerController/mcpTools 聚合 + UI（RouteConnectionFields 265 行、ServerCard/FormPrimitives/ToolCard）+ 38 i18n 键×10 语 + migration 0023。桌面 ServerType 无 route 变体，**全量移植工作量大**（预估与 T20.10 同级或更大） |
| 9 | 2386d6d3 | #1728 | ⛔ 不做 | 声明式 settings sync 的上游 CIDR allowlist reconcile（MCPHUB_SETTINGS_SYNC_ALLOWED_CIDRS opt-in）——桌面 settings_import 是**一次性 JSON 导入**（非声明式 fingerprint reconcile），且无上游 SSRF allowlist 放行面（仅本地端点 loopback 检查），无对应落点 |
| 10 | 8f104a81 | #2028 | ✅ 随 T23.3（已完成） | route 授权缺口修复（recheckRouteServer 快照同步 + withPrincipalServers route 失败选择）——依赖 #2014 的 route 类型，随 T23.3 一并落地或一并不做 |

### 30.2 UI 变更专项结论

**本轮 UI 变更 2 个**：
- **#2019**：ServerCard 能力徽标（AppWindow/Radio 图标、skills/events/apps 标签）、ToolCard 小改、Sidebar 微调、types（UpstreamCapabilitySummary 等 3 键）、**i18n 8 键 × 10 语** → T23.2。
- **#2014**：ServerCard（166 行）、ServerForm、ConnectionSection、FormPrimitives、RouteConnectionFields（新 265 行）、ToolCard、serverFormPayload/serverFormUi、**i18n 38 键 × 10 语** → 随 T23.3。

### 30.3 安全专项结论

本轮无 GHSA 安全合并。#2018/#2026 是上游安全增强（hash-at-rest），桌面既有实现已覆盖（关卡判定，见 30.1 #5/#6）。#2028 是 route 授权缺口修复，随 T23.3。

---

## 批次 B23 —— 增量十八（2026-12-26 午立项）

> 建议顺序：T23.1（数据）→ T23.2（中卡）→ T23.3（大卡）。**B23 全部三卡已于 2026-12-26 完成**（T23.1 见 §30.1 判定表前说明；T23.2/T23.3 完成记录见下方任务卡）。

### T23.1 ✅ catalog 同步：MartLLM 终版覆盖 + Depot 新增（#2017/#2025，数据卡）——2026-12-26 完成
- **实现**：martllm.json 以上游终版逐字节覆盖（PR #6 贡献版与上游终版在 description/homepage/arguments/tools 4 键有差异，以上游为准）；depot.json 逐字节拷入。目录 422 → **423**。
- **验证**：两文件 JSON 校验通过；cargo test --lib market **25 passed**。
- **回归**：Market 页搜索 MartLLM/Depot → 卡片可见、hosted 安装默认值正确。

### T23.2 ✅ Dashboard 透出上游能力徽标（#2019，中卡）——2026-12-26 完成
- **实现**：
  - **Rust**：`CapabilitySummary`（skills/events/apps 布尔）+ `summarize_capability_extensions`（从连接时捕获的 extensions 原始 map 摘要：`io.modelcontextprotocol/skills`、`io.modelcontextprotocol/events`、`io.modelcontextprotocol/ui` 键存在性）；挂 `ServerStatus.capability_summary`（connect 成功路径填充，占位/错误条目 None）；tauriClient transform 映射到前端 `Server.capabilitySummary`。
  - **UI**：ServerCard 徽标（AppWindow=apps，与既有 serverExposesMcpApp 判定合并；BookOpen=skills；Radio=events）；ToolCard 对 `_meta.ui`/`ui/resourceUri` 工具加 mcpApp 标签；8 i18n 键 × 10 语（server.skillsCapability(+Hint)/eventsCapability(+Hint)/upstreamSkillsHint/upstreamEventsHint + tool.mcpApp(+Hint)），i18n-check 10 语 PASS（2927 键）。
  - **桌面范围裁定（runbook §30 预案落地）**：仅透出**扩展声明**——不做上游 skills/events 目录拉取（桌面无 events 消费面；skills 走既有 proxy_skills 透传）；upstreamSkills/upstreamEvents 只读预览页签随目录拉取一并裁掉，对应 i18n 键保留（键面 parity，UI 不消费）。
- **测试**：2 Rust 单测（extensions 摘要三分支 + camelCase 序列化 omit-false）。
- **验证**：cargo test --lib **930 passed / 0 failed**；tsc 0 error；vitest **152 files / 2894 tests** 全绿。
- **回归**：连接一个声明 skills 扩展的 streamable-http 服务器 → 卡片出现 BookOpen 徽标；MCP App 服务器 → AppWindow 徽标（含既有工具/资源判定路径）。

### T23.3 ✅ route 服务器类型 + 授权修复（#2014+#2028，大卡）——2026-12-26 完成
- **实现**（用户裁定全量移植）：
  - **模型**：ServerType::Route + RouteConfig（primary/requireIdentical/defaultRoute/members）+ RouteMemberStatus/RouteValidationStatus；ServerStatus.server_info_name、ServerInfo.route_status。
  - **持久化**：v69 migration（servers.route JSON 列）；SELECT/INSERT/UPDATE/map_row 全链路；normalize_route_cfg（trim/丢空成员/可打印 ASCII 键校验/primary∈members/defaultRoute∈members/禁自引用/禁嵌套 route/清连接字段，上游 serverConfigPersistence.normalizeRoute + validateRouteServerReferences 端口）；rename_route_references 改名级联（update 提交后刷新引用方池快照）。
  - **运行时**：新 `services/route_server_service.rs`——evaluate_route（成员就绪判定：connected 或有缓存工具；requireIdentical 时版本 + 归一化工具列表逐项比对 description/inputSchema/outputSchema/annotations，canonicalizeJson 键序归一）；project_primary_tools（`{route}{sep}{raw}` 投影）；resolve_route_call_target（X-MCP-Route 头解析 → defaultRoute 兜底 → 成员可见性过滤 → 就绪复检；调用方文案不泄露不可见 primary 名）；connect_server Route 分支 + pool::upsert_route_entry 合成快照（client: None）；bridge tools/list 前 revalidate_all_routes；execute_tool_call route 分发（头提取 → 成员解析 → 剥前缀 → 成员池调用；活动日志记 route 名）；#2028 修复折入（recheck 刷新成员缓存 + 失败选择语义）。
  - **端点**：REST `POST /servers/{server}/route-check`（admin 门禁 + scope gate）+ Tauri `recheck_route_server` 命令。
  - **UI**：RouteConnectionFields（成员 synonym→server 编辑、primary/defaultRoute 选择、requireIdentical 开关）；ServerForm route 初始化/类型标签/runtime 门控；ConnectionSection 接线；ServerCard Route Members 面板（状态徽标/成员列表/re-check 按钮）+ 协议版本门控；ToolCard 测试运行成员选择器；serverFormPayload/serverFormUi（tabs/校验 7 分支）；routeMembers 工具。
  - **i18n**：40 键 × 10 语（server.typeRoute/typeRouteHint + 6 validation + route.* 17 + tool.routeMember/noRouteMember），i18n-check 10 语 PASS（2919 键）。
- **测试**：Rust 15 单测（canonicalize/投影/比对/版本不匹配/requireIdentical=false/primary 缺失 fail-closed/禁用成员/休眠唤醒就绪/头解析/defaultRoute/未知与不可见成员/失败路由隐藏 primary）；前端 12 测试（routeMembers 9 + 表单校验 7 组）。
- **验证**：cargo test --lib **928 passed / 0 failed** / 33 ignored；tsc 0 error；vitest **152 files / 2894 tests** 全绿。
- **桌面偏差（如实记录）**：①上游 per-owner `server.discover` 可见性过滤以桌面 data_scope 体系等价实现（bearer allowed_servers 集合传入 resolve；owner 维度由桌面归属模型承担）；②serverInfoName 比对折入 server_version 单字段（桌面 ServerStatus 仅一个版本槽）；③recheck 的成员工具缓存刷新走池缓存读（桌面无独立 list-changed 缓存写路径，语义由 revalidate 全量重评覆盖）。

### T23.2 Dashboard 透出上游能力徽标（#2019，中卡）
- **目标**：
  - **Rust**：ServerInfo 序列化形态追加 `capabilitySummary`（连接初始化时从 rmcp `getServerCapabilities()` 的 extensions 摘要：skills（`io.modelcontextprotocol/skills` 扩展存在）/ apps（MCP App capability）/ events（`io.modelcontextprotocol/events` 扩展声明——桌面无 events 消费面，仅透出声明布尔，不做目录拉取））；断连/重置时清空。
  - **UI**：ServerCard 徽标区——apps（AppWindow 图标，合并 serverExposesMcpApp 判定）、skills、events 标签；ToolCard 对应小改；i18n 8 键 × 10 语（en/zh/es/fr/tr/vi/ru/pt-BR/uk/ar）。
- **前置**：无。**落点**：`src-tauri/src/services/rmcp_bridge.rs`（或 server info 聚合处）、`frontend/src/components/ServerCard.tsx`、`frontend/src/components/ui/ToolCard.tsx`、`frontend/src/types/index.ts`、`frontend/src/locales/*.json`。
- **验收**：cargo 单测（capabilitySummary 摘要/清空）；vitest ServerCard 徽标渲染；i18n-check 10 语 PASS。
- **回归**：cargo test --lib + vitest 全量 + 连接一个带 skills 扩展的服务器看徽标。

### T23.3 route 服务器类型 + 授权修复（#2014+#2028，大卡，⚠️ 待用户决断）
- **目标**：全量移植上游 route 类型——ServerType::Route 变体 + `route` 配置块（members 列表）；routeServerService 等价物（成员就绪判定 isRouteTargetReady、X-MCP-Route 头选路、工具名归一 `x-mcp-route` 语义、canonicalizeJson 快照比对）；mcpTools 聚合（route 工具展开 + describeUnavailableRoute）；#2028 授权修复（recheck 快照同步 + route 失败选择）；UI RouteConnectionFields + ServerCard/Form/ToolCard 改造；38 i18n 键 × 10 语；DB migration（servers 表 type 扩展）。
- **前置**：用户裁定是否本轮做（工作量为 B20 单卡 2–3 倍）。**落点**：`src-tauri/src/models/server.rs`、新 `src-tauri/src/services/route_server_service.rs`、`src-tauri/src/services/http_server.rs`、`src-tauri/src/mcp/`、frontend server-form/*。
- **验收**：cargo 单测（route 选路/就绪/归一/授权失败选择）；vitest RouteConnectionFields + ServerCard；i18n 10 语。
- **回归**：全量 cargo + vitest + 冒烟（创建 route 服务器 → X-MCP-Route 头选成员调用 → 成员休眠唤醒 → 未指定头时主成员兜底）。

### T21.4 ✅ GraphQL 4xx 透出服务器 errors（#2006，Rust 小卡）——2026-12-26 完成
- **实现**：`services/graphql/executor.rs` 抽出纯函数 `graphql_4xx_with_errors`——非 2xx body 含非空 errors 数组 → 返回 `GraphqlToolResult { body, has_errors: true }`（isError 语义由 result_from_graphql 接管）；body 非 JSON/无 errors/空数组 → 维持 Err(ExecHttp)。
- **测试**：2 单测（errors body 透出、三类回退）。
- **验证**：cargo test --lib 全绿。
- **目标**：`services/graphql/executor.rs` execute（:405-421）——非 2xx 时先解析 body：若 body 为 JSON 且含非空 `errors` 数组 → 返回 `GraphqlToolResult { body, has_errors: true }`（走既有 result_from_graphql 的 isError 语义，调用方看到服务器错误详情），**不再** Err(ExecHttp)；body 非 JSON 或无 errors → 维持 Err(ExecHttp(status)) 现状。
- **前置**：无。**落点**：`src-tauri/src/services/graphql/executor.rs`。
- **验收**：cargo 单测（4xx + errors body → has_errors 结果；4xx + 非 JSON → Err；2xx 行为不变）；全量 cargo test --lib。
- **回归**：cargo test --lib + graphql 冒烟（错误变量请求 → 工具返回 isError + 服务器错误消息）。

---

## §29 增量十七核查（2026-12-26；基线 4688cbd9 → c4253c2f，3 commit）

> 同轮桌面 origin/main +2 commit（PR #6 MartLLM，旧单文件 servers.json 贡献者提交）——已按 T20.9 拆分架构合并：martllm 条目转 `runtimes/servers/martllm.json`（15 键），复活的旧单文件再次 git rm，合并提交 a9afb15，目录 **422 文件**，market 测试 25 passed。

### 29.1 逐 commit 判定

| # | commit | PR | 判定 | 说明（桌面落点/证据） |
| --- | --- | --- | --- | --- |
| 1 | cc0f5421 | #2022 | ⛔ 不做 | CLI servers toggle --on/--off 互斥校验（src/cli/commands/servers.ts，3 行）——桌面无 CLI（src-tauri/src/bin 空，#2002 判例） |
| 2 | c4253c2f | #2010 | ⛔ 不做 | CLI install 占位符填充（fillPlaceholders：env/args 中 `${NAME}` 用 --env 给值或无占位符的 env 值展开；hub 目标保留引用由 hub 启动时展开；未解析值警告）——纯 CLI 面（src/cli/commands/install.ts），桌面无 CLI；桌面模板导入侧占位符本就保持字面量由用户填写（T21.6 语义一致） |
| 3 | f6bf2c1b | #2020 | ✅ 做 → **T22.1** | 模板导出保留组 instructions、成员 alias/preserveToolNames/pinnedTools；导入回填 instructions；校验拒绝非字符串 instructions——桌面 config_template.rs（T21.6 刚建）组导出仅 name/description/servers、导入 instructions 硬编码 None，**有真实缺口** |

### 29.2 UI 变更专项结论

**本轮 UI 变更 0 个**：#2020 仅后端 templateService.ts + types（TemplateGroup.instructions 类型补充，桌面 Rust 模型 Group.instructions 已存在无需类型面）；#2010/#2022 纯 CLI。无 i18n 键变更。

### 29.3 安全专项结论

本轮无 GHSA 安全合并，无安全相关 commit。#2010 的占位符展开仅 CLI 安装面，不涉及桌面 egress masking 语义。

---

## 批次 B22 —— 增量十七（2026-12-26 立项）

> 建议顺序：T22.1（Rust 中卡，唯一卡）。

### T22.1 ✅ 模板导出/导入保留组 instructions 与成员暴露配置（#2020，Rust 中卡）——2026-12-26 完成
- **目标**：`services/config_template.rs`——
  - **导出**（export_template 组块 :161）：exported_groups 追加 `instructions`（非空才带，对齐上游 omit-empty 语义）；成员对象保留 alias/preserveToolNames/pinnedTools（桌面 GroupServerConfig 已有 alias/preserve_tool_names 字段，pinnedTools 以 JsonValue 形态存于 g.servers 原样带出——上游语义即原样透传成员对象，仅 omit 空值：alias 空串、preserveToolNames false、pinnedTools 空数组不导出）。
  - **导入**（import_template 组块 :385）：GroupPayload.instructions 由模板 `instructions` 字符串回填（替换硬编码 None）；skills_delivery 保持 None（上游 #2020 未动）。
  - **校验**：导入侧拒绝 instructions 非字符串的组（对齐上游 validateTemplate——非字符串 → 该组跳过/失败，不创建）。
- **前置**：T21.6（已落位）。**落点**：`src-tauri/src/services/config_template.rs`。
- **验收**：cargo 单测（导出含 instructions/alias/pinnedTools、空值 omit、导入回填 instructions、非字符串拒绝）；全量 cargo test --lib。
- **回归**：cargo test --lib + 模板冒烟（导出含 instructions 的组 → 导入后组路由 initialize 带 instructions；$smart/<group> pinned tools 仍生效）。

---

## §31 增量十九核查（2026-12-26 晚；基线 8f104a81 → ed2ddf8c，8 commit）

### 31.1 逐 commit 判定

| # | commit | PR | 判定 | 说明（桌面落点/证据） |
| --- | --- | --- | --- | --- |
| 1 | a2fc2456 | #2030 | ✅ 做 → **T24.3** | route 运行时补全：路由工具随重评同步搜索索引（evaluateSharedRoute + indexedRouteTools 节流）、成员 owner 可见性（canRouteOwnerUse）、smartRouting/vectorSearch/credentialTemplate route 接线——桌面 T23.3 已有合成池快照（reindex_all 经 get_entry_info 已含 route 工具），**缺口 = 重评后索引不随动 + 成员 owner 维度可见性** |
| 2 | 3c1a0c8a | #2033 | ✅ 关卡（缺陷面不存在） | embedding 全量 resync 与触发用户解耦（runWithoutRequestContext）+ credentialServerIndexService（per-user 凭据服务器索引）——桌面 reindex_all 直读共享池缓存（get_entry_info），**无请求上下文依赖**，上游"job 看到触发者权限"的缺陷面不存在；per-user 凭据服务器索引为上游 principal 架构专属，桌面 principal_pool 架构不同，不移植 |
| 3 | 903ea436 | #2034 | ✅ 做 → **T24.4**（UI） | **UI 改版**：ConnectionSection 连接字段优先 + 可选服务器元数据折叠（countServerMetadataFields/hasServerMetadata + 243 行重排）——桌面 ConnectionSection 同构面存在 |
| 4 | 83b94cdc | #2036 | ✅ 做 → **T24.2** | route 服务器支持模板/批量创建/JSON 导入：routeReferences（isRouteDefinition/routesLast 排序/引用校验）+ templateService + JSONImportForm/jsonImport——桌面 settings_import 已透传 route 字段（T23.3），**缺口 = 导入排序（route 最后建）+ 模板导出/导入 route 支持 + 批量导入校验** |
| 5 | 4ebd6d9b | #2035 | ✅ 做 → **T24.5**（UI） | **UI**：Market 能力徽标（新 CapabilityBadges 组件，MarketServerCard/Detail 复用）+ HostedMarket capability 筛选 + marketController capability 参数 + MarketServerCapability 类型 + 2 i18n 键（server.mcpAppLabel、registry.capability）×10 语 |
| 6 | 45a36ac8 | #2041 | ✅ 关卡（架构不同） | OAuth 回调经存活 transport 兑换（SDK 协商在 OAuth challenge 时关闭 transport，finishAuth 需换新 transport 兑换）——桌面 oauth_upstream 为自研 driver 流（driver.complete 持有存活流 + still_owns_flow 所有权复核），无 SDK 处置 transport 的缺陷面 |
| 7 | d662012b | #2039 | ⛔ 不做 | prompts/get 服务器名二次解码（Express 已解码一次，decodeURIComponent 再解码破坏含 % 字面量名）——桌面无 /rest/{server}/prompts REST 路由（prompts 走 MCP 桥 + Tauri），axum Path 单次解码，缺陷面不存在 |
| 8 | ed2ddf8c | #2037 | ✅ 做 → **T24.1**（安全） | OAuth 授权码重放 → 撤销整个 grant family（消费过的 code 保留至过期供重放检测；refresh 复用宽限期 30s）——桌面 refresh 复用已有 family 撤销（oauth_provider.rs:572+），**缺口 = code 重放不撤销**（consume_code 首次兑换即 DELETE，重放查无此码 → 已发 token 不撤销） |

### 31.2 UI 变更专项结论

**本轮 UI 变更 3 个**：
- **#2034**：ConnectionSection 连接字段优先重排 + 可选元数据折叠（serverFormUi +countServerMetadataFields/hasServerMetadata）→ T24.4。
- **#2035**：CapabilityBadges 新组件 + Market 卡片/详情/HostedMarket 筛选 + 2 i18n 键 × 10 语 → T24.5。
- **#2036**（前端半）：JSONImportForm/jsonImport route 支持 → 随 T24.2。

### 31.3 安全专项结论

#2037 为 OAuth 安全增强（code 重放 → grant family 撤销），桌面有真实缺口（见 31.1 #8）→ T24.1。#2041 为 OAuth 健壮性修复，桌面架构不同（关卡）。

---

## 批次 B24 —— 增量十九（2026-12-26 晚立项）

> 建议顺序：T24.1（安全）→ T24.2（route 导入面）→ T24.3（route 运行时）→ T24.4/T24.5（UI）。

### T24.1 OAuth 授权码重放 → grant family 撤销（#2037，Rust 安全中卡）
- **目标**：`services/oauth_provider.rs`——
  - consume_code 不再物理 DELETE：置 consumed 标记（或 moved 表）保留至 expires_at，重放命中已消费 code → 撤销该 client 全部 token（复用既有 family 撤销路径）后返回 None。
  - refresh 复用宽限期：轮换后 30s 内旧 refresh token 的重放视为竞态而非盗窃（可配置，默认 30s），超窗重放维持 family 撤销（对齐上游 DEFAULT_REFRESH_TOKEN_REUSE_GRACE_MS）。
- **前置**：无。**落点**：`src-tauri/src/services/oauth_provider.rs`（+ migration 如需列）。
- **验收**：cargo 单测（code 重放 → family 撤销 + 正常兑换不受影响；宽限期内旧 token 放行/超窗撤销）；全量 cargo test --lib。
- **回归**：cargo test --lib + OAuth 冒烟（正常授权/刷新流程不受影响；重放授权码 → 该 client token 全失效）。
- **完成（2026-12-27）**：v70 migration（oauth_codes/oauth_tokens +consumed_at 列）；consume_code 重写（消费标记保留至过期，重放命中 → 撤销该 client 全部 token + warn + 返回 None，首次兑换语义不变）；refresh 轮换写 consumed_at；重放双探针（预检 + tx 内）加 30s 宽限期（REFRESH_REUSE_GRACE_SECS，窗口内 invalid_grant 不撤销，超窗维持 family 撤销）；新增 3 测试（code_replay_revokes_family / refresh_replay_grace_window / 既有 lifecycle 适配宽限语义），oauth_provider 11 测试全绿。

### T24.2 route 服务器支持模板/JSON 导入（#2036，Rust 中卡）
- **目标**：
  - `services/config_template.rs`：导出含 route 服务器（route 配置无秘密，原样透出）；导入按 **routesLast** 排序（先建成员后建 route），route 引用校验复用 normalize_route_cfg。
  - `services/settings_import.rs`：导入排序 routesLast（isRouteDefinition 判定：type=route 或无 type 但有 route 块）。
- **前置**：T23.3。**落点**：`src-tauri/src/services/config_template.rs`、`src-tauri/src/services/settings_import.rs`。
- **验收**：cargo 单测（混合导入排序、route 定义判定、模板导出含 route、导入后 route 可用）；全量 cargo test --lib。
- **回归**：cargo test --lib + 冒烟（导出含 route 的配置 → 清库导入 → route 与成员全部就位且 route 状态 ok）。
- **完成（2026-12-27）**：settings_import 导入排序 routesLast（isRouteDefinition：type=route 或 stdio 缺省带 route 块；parse_server_type +route 分支）；config_template import_template 同排序（route 定义最后建，成员先就位使 normalize_route_cfg 引用校验通过）；导出侧 route 成员服务器强制随模板导出（route.members 值 + primary，可越组过滤）；route 配置无秘密 sanitize 原样透出。新增 3 测试（template_import_orders_routes_last / route_config_passes_through_sanitize / import_orders_route_definitions_last）。

### T24.3 route 运行时补全：索引随动 + 成员可见性（#2030，Rust 中卡）
- **目标**：
  - `services/route_server_service.rs`：refresh_route_entry 重评后，若投影工具集变化 → 触发 smart_routing 索引增量同步（节流：失败 60s 内不重试，对齐上游 ROUTE_INDEX_RETRY_MS）。
  - 成员 owner 可见性：route owner（非 admin）的成员解析叠加 data_scope::server_visible(owner, member)（对齐上游 canRouteOwnerUse）。
- **前置**：T23.3。**落点**：`src-tauri/src/services/route_server_service.rs`、`src-tauri/src/smart_routing/index.rs`（如需增量接口）。
- **验收**：cargo 单测（工具集变化触发索引同步、节流、owner 不可见成员被过滤）；全量 cargo test --lib。
- **回归**：cargo test --lib + 冒烟（成员上下线 → $smart 搜索结果随动；非 admin owner 的 route 不解析其不可见成员）。
- **完成（2026-12-27）**：member_snapshots 叠加 owner 可见性（owner None/admin → 全见；非 admin → data_scope::server_visible 过滤，不可见成员不进快照即评估/选路均不可达）；refresh_route_entry 重评后索引随动（sync_route_index_throttled：60s 节流对齐 ROUTE_INDEX_RETRY_MS，on_server_updated 内部 skip-check 使未变化工具集 no-op）。新增 2 测试（owner_visibility_gates_member_snapshots / route_index_sync_throttles_within_window），route_server_service 17 测试全绿。

### T24.4 UI：连接字段优先 + 可选元数据折叠（#2034，UI 中卡）
- **目标**：`frontend/src/components/server-form/ConnectionSection.tsx` 重排——连接配置（URL/command/route）置顶，可选元数据（description/tags/repositoryUrl/documentationUrl）折叠为「可选元数据（n）」 disclosure（serverFormUi +countServerMetadataFields/hasServerMetadata）；FormPrimitives 微调。
- **前置**：无。**落点**：`frontend/src/components/server-form/ConnectionSection.tsx`、`frontend/src/utils/serverFormUi.ts`。
- **验收**：vitest（折叠计数、展开/收起、既有表单测试不回归）；tsc。
- **回归**：vitest 全量 + 表单冒烟（新建/编辑服务器各 tab 正常）。
- **完成（2026-12-27）**：serverFormUi +countServerMetadataFields/hasServerMetadata（description/tags/repositoryUrl/documentationUrl 四字段计数，空白忽略）；ConnectionSection 重排——name 置顶，元数据折叠为「可选元数据（n）」disclosure（编辑已有元数据默认展开，新建收起，aria-expanded）；+i18n 键 server.optionalMetadata ×10 语。新增 4 断言组（serverFormUi.test.ts 31 测试全绿）；ServerForm.test.tsx 未保存确认用例适配（先展开 disclosure 再改 description）。

### T24.5 UI：Market 能力徽标 + 筛选（#2035，UI 中卡）
- **目标**：新 `frontend/src/components/CapabilityBadges.tsx`（apps/skills/events 徽标，label/图标双形态）；MarketServerCard/MarketServerDetail 接入；HostedMarket capability 筛选（registry.capability）；types +MarketServerCapability；2 i18n 键（server.mcpAppLabel、registry.capability）× 10 语。
- **前置**：无。**落点**：`frontend/src/components/CapabilityBadges.tsx`（新）、`MarketServerCard.tsx`、`MarketServerDetail.tsx`、`HostedMarket.tsx`、`types/index.ts`、`locales/*.json`。
- **验收**：vitest（徽标渲染、筛选）；i18n-check 10 语 PASS。
- **回归**：vitest 全量 + Market 冒烟（带能力标记的条目显示徽标、筛选生效）。

- **完成（2026-12-27）**：types +MarketServerCapability + MarketServer.capabilities；新 CapabilityBadges.tsx（apps/skills/events，icon/label 双形态，未知能力值忽略不崩）；MarketServerCard（icon 徽标）/MarketServerDetail（label 徽标）接入；HostedMarket capability 筛选（Select + URL 参数 + CatalogServer.capabilities 透传 + featured 条件同步）；后端 registry catalog_query_params/get_hosted_market_catalog +capability 参数透传（测试调用点适配 6 参）；2 i18n 键（server.mcpAppLabel、registry.capability）×10 语。新增 CapabilityBadges.test.tsx 4 测试。
- **B24 全量验证（2026-12-27）**：cargo test --lib 976 passed / 0 failed（31 ignored）；tsc 0 error；vitest 156 files / 2950 tests 全绿；i18n 2930 键 ×10 语 PASS。测试报告见 TEST_REPORT_B24_20261227.md。

## §32 复查（2026-12-27）：上游遗漏审计

> 触发：用户要求复查 mcphub-origin 是否有遗漏/未做项（含 UI）。方法：上游 origin/main 最近 260 commit 逐 SHA/PR 号与全部 runbook（20261214/20261221/20261222/20261224/20261225）交叉比对。

### 32.1 覆盖面结论
- 上游 head 仍为 `ed2ddf8c`（增量十九末尾），**无新 commit**。
- 最近 260 commit 全部有审计记录（SHA 或 PR 号）；仅 3 个纯上游 README/文档 commit（5bde99be/b66ed45a/ea4c6499）未入册——正确豁免（桌面不镜像上游 README）。
- 历史 ⛔/关卡判定复核：CLI 域（#1743/#1984/#1985/#2002/#2010/#2022）、crate 内部域（#1760/#1981/#1982/#1913）、无端点域（#2007/#2011/#2039）、架构不同域（#2033/#2041）——判定依据均仍成立，无翻案。

### 32.2 发现并修复的遗漏（1 项 UI）
- **#1908 修订③附带：搜索 loading 去重**——上游 SkillsPage.tsx `{searching && (` → `{searching && !results &&`（已有结果时再次搜索不重复显示 loading）。桌面 T16.3 实施时搜索面已重构进 `DiscoverDialog.tsx`，该 1 行微修**漏施**（冒烟清单 §T16.3 修订③该项一直未勾）。已修复：`frontend/src/components/skills/DiscoverDialog.tsx:208` → `{searching && !results?.length && (`；tsc 0 error + skills 测试 4 passed。
- #1908 其余面复核：GitMarketplace loading/busy 分离已实施（T16.3 记录）；gitMarketplaceProxy 为**卡内明示裁剪**（桌面无 server proxy 概念，git 子进程继承本机环境），非遗漏。

### 32.3 T20.6 核查收尾（2026-12-27）：分页入口全量钳制核查——关卡证据链

全库 `LIMIT`/分页参数逐点核查（grep LIMIT + page/page_size/limit/offset 全入口），结论：**全部入口有钳制，无绕过 service 直接拼 SQL 的未钳制路径**，关卡闭合。

| 入口 | 钳制 | 位置 |
| --- | --- | --- |
| 日志查询 ×2 | `page.max(1)` + `page_size.clamp(1,200)` + `offset.max(0)` | log_service.rs:56-58 / 403-405 |
| 日志导出 | `page_size.clamp(1,100)` | log_service.rs:519 |
| 决策历史 | `limit.clamp(1,500)` + `offset.max(0)`（含负值单测） | decision_service.rs:561-563 |
| 分组搜索分页 | `page.min(10_000)`（u32 无负）+ `page_size.clamp(1,200)` | group_service.rs:94-95 |
| prompts/resources 搜索分页 | 同上模式 | prompt_service.rs:46-47 / resource_service.rs:42-43 |
| servers 列表 | `page.max(1)` + `page_size.clamp(1,200)` | commands/servers.rs:158-159 |
| FTS 搜索 | limit 为硬编码常量（1000），输出端 truncate 封顶 | commands/servers.rs:186 / fts_service.rs |
| 其余 LIMIT | `LIMIT 1` 点查 / body 大小限制，非分页面 | user_service / server_tool_config_service / http_server 等 |

无遗漏，无需补钳制。上游 #1980/#2003 的「非法即 400」语义维持不跟（本地单机内部 API，clamp 效果等价且更宽容，2026-12-25 用户裁定）。

---

## §33 增量二十核查（2026-12-27 晚；基线 ed2ddf8c → d33ed8c6，12 commit）

### 33.1 逐 commit 判定

| # | commit | PR | 判定 | 说明（桌面落点/证据） |
| --- | --- | --- | --- | --- |
| 1 | 5eb64825 | #2029 | ✅ 做 → **T25.1** | catalog +foragent（OAuth 2.1 personal authorization，378 行）——桌面无该键 |
| 2 | 36e86fe4 | #2056 | ✅ 做 → **T25.1** | catalog +carbium（62 行） |
| 3 | b7940d79 | #2052 | ✅ 做 → **T25.1** | catalog +chroma-audio（remote MCP，49 行） |
| 4 | b50bb441 | #2050 | ✅ 做 → **T25.1** | catalog +gradually-ai-benchmarks（155 行） |
| 5 | d26df8ba | #2045 | ✅ 做 → **T25.1** | catalog +whichprogram（hosted，66 行） |
| 6 | 8f73df1b | #2060 | ✅ 做 → **T25.1** | catalog +agentschat（67 行） |
| 7 | 21dc4c12 | #2061 | ✅ 做 → **T25.1** | catalog +warmr（hosted，59 行）——上游 430 键，桌面 423 → **430** |
| 8 | 0c8e7fc8 | #2038 | ✅ 做 → **T25.2** | 模板导入后自动连接 + per-server missingEnvVars + UI 等待/失败分区——桌面有真实缺口：config_template import 后**不触发连接**（仅建行），TemplateImportForm 无 per-server 缺变量/失败分区、无自动关闭 |
| 9 | ea770849 | #2043 | ⛔ 不做 | 原生资源更新桥接到 opt-in `resource.updated` 事件（mcpEventsService/SSE 事件流/webhook 重试体系）——桌面**无 MCP Events 订阅推送系统**（grep mcpEvents/eventStream 零命中）；桌面资源更新面 = T20.10 的下游 `notifications/resources/updated` MCP 通知转发（subscription_hub），语义层不同（agent 事件流 vs MCP 会话通知），无对应落点 |
| 10 | b9805e90 | #2046 | ⛔ 不做 | serverController 路由参数二次解码（Express 已解码一次，decodeURIComponent 再解码破坏 % 字面量）——桌面 axum `Path` 单次解码，无二次解码面（#2039 判例） |
| 11 | fc474f52 | #2047 | ⛔ 不做 | openApiController 同款二次解码——同上判例 |
| 12 | d33ed8c6 | #2051 | ⛔ 不做 | discovery install limit 参数十进制数字校验（`/^[0-9]+$/`，防 `0x10`/`1.5`/`1abc`）——桌面无 discovery 端点（#2002 判例） |

### 33.2 UI 变更专项结论

**本轮 UI 变更 2 个**：
- **#2038**（前端半）：TemplateImportForm 重构——①导入成功且无「需关注」明细（failed / missingEnvVars）时自动关闭表单；②新增「等待凭据」橙色分区（per-server 缺失变量列表）与「失败」红色分区（per-server 错误消息），替换原全局 requiredEnvVars 提示；③GroupsPage 调用点适配 + types TemplateImportDetail +missingEnvVars → **T25.2**。
- **#2043**（前端半）：McpEventsSection +resourceUpdates toggle + 2 i18n 键（settings.mcpEvents.resourceUpdates/resourceUpdatesHelp）——随 #2043 ⛔（桌面无 McpEvents 设置面）。

### 33.3 安全专项结论

本轮无 GHSA 安全合并。#2051 为 discovery 端点入参加固（桌面无该端点）；#2046/#2047 为路由解码加固（桌面 axum 单次解码无缺陷面）。

---

## 批次 B25 —— 增量二十（2026-12-27 晚立项）

> 建议顺序：T25.1（数据）→ T25.2（Rust+UI 中卡）。

### T25.1 ✅ catalog 并入 7 条目（#2029/#2056/#2052/#2050/#2045/#2060/#2061，数据卡）——2026-12-27 完成
- **实现**：7 单文件逐字节拷入（foragent/carbium/chroma-audio/gradually-ai-benchmarks/whichprogram/agentschat/warmr），423 → **430**（与上游 `ls servers/*.json | wc -l` 对齐）；逐文件 diff identical；build.rs 重聚合产物 430 键、7 新键全在。
- **验证**：cargo market 25 passed；vitest marketInstallation 431 passed。
- **目标**：从上游 `servers/` 逐字节拷贝 7 个单文件到 `src-tauri/runtimes/servers/`：foragent（378 行）、carbium（62）、chroma-audio（49）、gradually-ai-benchmarks（155）、whichprogram（66，hosted）、agentschat（67）、warmr（59，hosted）。目录 423 → **430**（与上游对齐）。
- **前置**：无（T20.9 结构已落位，纯拷文件 + cargo build 重聚合）。
- **验收**：目录计数 430；逐文件与上游 diff identical；聚合产物 JSON 校验；market 测试通过；Market 页七卡可见（hosted 条目安装默认值正确）。
- **回归**：cargo test --lib market + vitest marketInstallation。

### T25.2 ✅ 模板导入后自动连接 + per-server 缺变量/失败分区（#2038，Rust+UI 中卡）——2026-12-27 完成
- **实现**：
  - 后端 `config_template.rs`：①TemplateImportDetail +`missing_env_vars`（camelCase，skip none）；②`find_missing_variables`（桌面等价 findMissingVariables）——收集 env 值/headers 值/args/url 中的 `${VAR}` 引用（去重保序），进程环境无值（含空串，对齐上游 `!values[name]`）即缺失；disabled 服务器跳过探测；③导入循环：created 且无缺失 → `created_to_connect`，循环后 tokio::spawn 逐台 `pool::connect_server`（fire-and-forget，日志记 connected）；有缺失保持断连；④requiredEnvVars 非字符串数组 → 整体拒绝（对齐上游 validateTemplate，替换原静默滤除非字符串项）。
  - 前端：TemplateImportForm——`needsAttention`（failed 或 missingEnvVars 非空）；导入成功且无需关注 → 自动 onCancel 关闭；「等待凭据」橙色分区（per-server 缺失变量列表）+「失败」红色分区（per-server 消息）替换原全局 requiredEnvVars 提示；types TemplateImportDetail +missingEnvVars；GroupsPage onSuccess 改为仅刷新（关闭由表单自管，否则「保持打开」语义被无条件关窗抵消）。
  - i18n：+2 键（template.serversWaiting/serversFailed）×10 语（2932 键）。
- **测试**：Rust +2（find_missing_variables 全槽位覆盖/去重/空串缺失、requiredEnvVars 非法拒绝）；vitest +3（自动关闭/等待分区保持打开/失败分区消息）。
- **验证**：cargo test --lib（excl nlu）**933 passed / 0 failed**；tsc 0 error；vitest **157 files / 2960 tests** 全绿；i18n 2932 ×10 PASS。
- **目标**：
  - `services/config_template.rs`：①TemplateImportDetail +`missing_env_vars`（Option<Vec<String>>，camelCase missingEnvVars）——导入的服务器逐台探测缺失变量（复用桌面变量探测面：credentialTemplate 槽位/env/headers 占位符 → 环境无值即缺失；disabled 服务器跳过探测）；②导入成功后对 **action=created 且无缺失变量** 的服务器触发连接（复用 pool connect 路径，fire-and-forget 不阻塞导入响应；有缺失变量的保持断连——编辑补值或重启后连接，对齐上游 startImportedServers 语义）；③requiredEnvVars 校验收紧（非字符串数组 → 拒绝，对齐上游 validateTemplate）。
  - `frontend/src/components/TemplateImportForm.tsx`：①`needsAttention`（action=failed 或 missingEnvVars 非空）——导入成功且全部无需关注时自动 onCancel 关闭；②「等待凭据」分区（橙色，per-server 缺失变量列表）+「失败」分区（红色，per-server 错误），替换原全局 requiredEnvVars 提示；③types TemplateImportDetail +missingEnvVars；调用点（GroupsPage 等）适配。
- **前置**：T21.6/T22.1（已落位）。**落点**：`src-tauri/src/services/config_template.rs`、`src-tauri/src/services/http_server.rs`（如需）、`frontend/src/components/TemplateImportForm.tsx`、`frontend/src/types/index.ts`。
- **验收**：cargo 单测（missing_env_vars 探测三态：无缺失/有缺失/disabled 跳过；导入后连接触发；requiredEnvVars 非法拒绝）；vitest（表单分区渲染、自动关闭逻辑）；tsc 0 error；全量 cargo test --lib + vitest。
- **回归**：全量 + 冒烟（导出含 env 占位符服务器的模板 → 导入 → 无缺失服务器自动连接、有缺失服务器出现在等待分区且保持断连）。

- **B25 全量验证（2026-12-27）**：cargo 933 passed / 0 failed（excl nlu——graphrag WIP 挂起测试，非本线）；tsc 0 error；vitest 157 files / 2960 tests；i18n 2932 键 ×10 语；catalog 430 键与上游逐字节一致。
