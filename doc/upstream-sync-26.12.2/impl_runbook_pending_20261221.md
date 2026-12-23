# 上游同步任务手册（续）—— B14 余卡 + B15/B16（2026-12-21 拆分）

> **本文档定位**：原手册 `impl_runbook_20261214.md`（15394 行）已完成部分成为历史档案，**不再更新**；本文档承接其全部**未开始任务**，是后续实施的唯一真源。
> **规范依据**：T0.0 全局规范速查卡、附录 A 梳理文档仍在原手册中，**每任务开工前照旧读 T0.0④⑧ 两节**（原手册 240–300 行区域）。
> **已完成档案**：T0.1–T14.3 全部、T15.1、T16.1、T16.4、U1 冒烟清单重写、U2 GraphRAG 调研——详见原手册索引表与「用户直接指令任务记录」。

## T0.0 全局开发规范速查卡（每个任务开始前必读；每任务第一步执行⑦）

### ① 命名规范

- **本地工具保留前缀（MUST，禁止改名）**：技能域 `skill_list`/`skill_get`/`skill_get_file`（`src-tauri/src/services/skill_mcp_tools.rs` `SKILL_TOOL_NAMES`）、知识库 `rag_*`、admin MCP 工具 `admin_*`（附录 A §14.1 共 27 个）、smart meta 保留名。工具 `name` 是 API 标识符，**永不更名**；禁止把这些名字「纠正」回上游 `mcphub_*`。
- **Tauri 命令命名 snake_case**（例：`update_user`、`reveal_server_value`、`set_menu_language`）；前端 `utils/tauriClient.ts` 路由 → invoke 映射与命令名一一对应。
- Rust 命令返回结构字段沿用既有 snake_case；前端类型字段沿用既有 camelCase 先例，不混用。

### ② 命令/接口 envelope 约定（所有新 Tauri 命令适用）

- 命令返回**内层 data**（`invokeMapped` 兜底不再包一层）。禁止造 `{success:false}` 双轨或再包一层外层对象（**双层包装禁令**，见④）。
- 错误 = `Err(String)`（Tauri 面），语义对齐 REST 4xx 文案。
- 列表类返回 `items + total / page / pageSize` 原样字段，不做字段重命名。
- `Option<T>` 语义沿用既有先例（None = 未设置/缺省，不造哨兵字符串）。
- 上游新增 REST 路由（如 `/user-groups*`）若被前端引用，必须在 `utils/tauriClient.ts` 加 REST→invoke 映射 + 对应 Rust 命令，否则按钮全部落空；注意 `tauriClient` 路由匹配顺序（特例路由在 `:id` 通配之前）。

### ③ 定制文件禁 cp 清单（AGENTS.md §4.2 全列表；同步/照抄上游时**必须手动合并保留差异**）

| 文件 | 自定义内容 |
| --- | --- |
| `components/ServerCard.tsx` | 去 sponsor/wechat/discord；下载进度条/更新角标/版本号（3.5.1）；`startOnDemand` prop；`/api/` 端点 chip；duplicate/client-config 对话框 |
| `components/ServerForm.tsx` | hub-* 样式、隐藏 visibility、默认 public、保留 OAuth2、3 分区布局、按需启动字段 |
| `components/ui/StatusDot.tsx` | `startOnDemand` + 💤 Sleeping |
| `components/LogViewer.tsx` | source 类型 string[]、去 source filter、滚动方向 |
| `components/layout/{Header,Sidebar}.tsx` | GitHub 链接、Logo 图标 |
| `components/ui/UserProfileMenu.tsx` | 去 sponsor/wechat/discord；更新检查上移根级 provider |
| `components/ui/AboutDialog.tsx` | Desktop 标识、canAutoUpdate、Markdown notes、安装进度可视化、去「忽略此版本」 |
| `components/ui/Markdown.tsx` | 桌面端新增（react-markdown+remark-gfm） |
| `contexts/AuthContext.tsx` | skipAuth/guest 模式 |
| `contexts/SettingsContext.tsx` | httpPort/exposeHttp；SmartRoutingConfig 字段随上游演进 |
| `contexts/UpdateCheckContext.tsx` | 桌面端新增：启动更新检查 + 全局 AboutDialog |
| `contexts/ServerInstallProgressContext.tsx` | 桌面端新增：安装进度/更新事件 |
| `App.tsx` | 包入 ServerInstallProgressProvider + UpdateCheckProvider |
| `types/index.ts` | `Server.version`、`AuthState.skipAuth`、`startOnDemand`/`idleTimeoutMs`、RAG 相关类型 |
| `services/configService.ts` | getPublicConfig 用 apiGet |
| `services/changelogService.ts` | Tauri 中 changelog 桩；`buildChangelogFromTauriUpdate`；去「忽略此版本」 |
| `utils/version.ts` | `checkForAppUpdate(source)` + `logUpdateEvent` 全流程 `[update]` 日志 |
| `utils/tauriClient.ts` | 桌面端新增（REST→invoke 路由）；`serverVersion` 映射 |
| `utils/serverFormPayload.ts` | 按 serverType 构建 config；perSessionClient/startOnDemand 携带 |
| `utils/fetchInterceptor.ts` | isTauri() 拦截 |
| `pages/SettingsPage.tsx` | 隐藏未实现模块、RuntimeVersionManager、HTTP 端口、免登录适配 |
| `pages/LoginPage.tsx` | admin 只读 + 默认密码提示 + Logo |
| `pages/Dashboard.tsx` | 隐藏 SMART/Docs；OpenAPI 端点卡片 |
| `pages/ActivityPage.tsx` | 隐藏用户列、createdAt 处理 |
| `frontend/index.html` | Splash（同步时不可覆盖） |
| `locales/*.json` | 保留桌面自定义键（runtime*/rag*/server.downloading 等），只增 origin 新键 |

> 附注：以上之外，凡 `git diff` 显示桌面与上游同类文件存在差异的，一律按「手动合并」处理；`locales/*.json` 任何情况下**只增不删**。

### ④ MUST NOT 总禁令（违反任意一条即返工）

1. **禁 byte 硬切**：任何字符串截断必须走 `chars()`/`char_indices`（先例 `skill_mcp_tools::slice_text_safe`）；严禁 `&str[..n]`（非 char 边界直接 panic，附录 A §8.2 #1797）。
2. **禁改 `skill_*` 命名**：`skill_*`/`rag_*`/`admin_*` 是对外 API 标识符；禁止重命名、禁止改回上游 `mcphub_*`（见①）。
3. **禁动 skipAuth 语义**：`contexts/AuthContext.tsx` 的 skipAuth/guest 模式「权限类判定恒放行」语义不得更改；不得给 skipAuth 分支加新限制或绕过。
4. **禁 raw HTML 渲染 readme**：Markdown 内容一律走 `components/ui/Markdown.tsx`（react-markdown）；严禁 `dangerouslySetInnerHTML` 渲染用户可控文本（readme/描述/备注）。
5. **禁双层包装**：Tauri 命令返回内层 data，禁止 `{success:false}`/`{data:...}` 双轨或外层再包一层（见②）。
6. **禁改 locales 已有键值**：`locales/*.json` 只增不删；**已有键的键名与译文值一律不动**（同步只增上游新键；翻译任务只写新增键）。

### ⑤ 每任务通用验收命令模板（在仓库根 `/Users/jphoebe/opt/code/IdeaProjects/github/mcphub-desktop` 执行）

> **基线与已知例外（2026-12-14 终审补）**：
> - **warning 基线**：`cd src-tauri && ORT_SKIP_DOWNLOAD=1 cargo check --lib` 当前基线 **10 条 warning**（`smart_routing/meta.rs` unused、`bearer_keys.rs::require_admin` dead_code 等）。验收口径统一为「**0 error，且 warning 条数 ≤ 10（不得新增）**」——**禁止为消 warning 顺手改无关代码**。
> - **已知不稳定用例**：`services::decision_service::tests::decision_device_round_trip` 全量并行时偶发失败（共享 config/测试池干扰），单独重跑必过。全量测试偶发红时先单独重跑该用例确认，再决定是否停机。
> - **语言任务**：`git ls-files locales` 校验前须先 `git add locales/ru.json`（或 pt-BR.json），否则新文件不在索引中。

```bash
# 1. 前端类型检查（基线 0 错，任何新增错误即失败）
cd frontend && npx tsc --noEmit

# 2. 前端测试全绿
cd frontend && npx vitest run

# 3. Rust 编译 + 测试
cd src-tauri && ORT_SKIP_DOWNLOAD=1 cargo check --lib && ORT_SKIP_DOWNLOAD=1 cargo test --lib

# 4. locales JSON 逐文件解析校验（八语落地后必须 8 个文件全过）
node -e "const fs=require('fs');for(const f of fs.readdirSync('locales')){JSON.parse(fs.readFileSync('locales/'+f,'utf8'));console.log(f,'ok')}"

# 5.（语言任务加跑）locales 文件名精确清单 + completeness 定向测试
git ls-files locales
cd frontend && npx vitest run src/i18n.completeness.test.ts
```

> 命令本身不要改写；各卡「验收」= 本模板对应条目 + 卡内专项。测试失败处理见⑥。
>
> **关于 `ORT_SKIP_DOWNLOAD=1`（口径统一，勿纠结）**：本仓 `src-tauri/Cargo.lock` **当前无 `ort` 依赖**（实测 0 命中），该环境变量是历史遗留，**加与不加效果完全相同**。本模板统一带它；部分任务卡的「回归」行省略了它，**属于等价写法，不算缺陷、也不必补**——弱模型见到无该前缀的 `cargo test` **照抄执行即可**，不要因此停机或"顺手改写"卡内命令。

> **⚠️ sqlx 0.9 `SqlSafeStr`（全局编译期硬规，T4.1/T4.4 阻断同源于此）**：本仓 `sqlx = "0.9"`（`src-tauri/Cargo.toml:60`），`sqlx::query` / `query_scalar` / `query_as` / `raw_sql` 的 SQL 实参只接受 **`&'static str`、`sqlx::AssertSqlSafe<…>` 或 `SqlStr`**（`sqlx-core-0.9.0/src/sql_str.rs:52` / `:79-118` / `:156`；`&&str`、`&String`、非 `'static` 的 `&str` **一律不实现**）。因此：① 遍历 `&[&'static str]` 常量数组（DDL/index 语句表等）**必须解引用**写 `sqlx::query(*stmt)`（或 `sqlx::query(sqlx::AssertSqlSafe(*stmt))`，仓库同型 `migration.rs:2039/2095/2139`）；② 任何 `format!`/`String` 拼出的动态 SQL **必须包 `sqlx::AssertSqlSafe(&*sql)`**（仓库同型 `log_service.rs:645`；**注意 `sqlx::AssertSqlSafe(&sql)`（`&String`）同样不实现 `SqlSafeStr`，仍会编译失败**，已实测 `error[E0277]: the trait bound AssertSqlSafe<&String>: SqlSafeStr is not satisfied`）。违反即编译失败，不是运行期问题。

### ⑥ 出错处理协议（强制）

- **遇文档未覆盖的歧义**（键归属不明、文案语义两可、模板与代码冲突、上游与桌面行为不一致且文档未裁定）→ **停下手头修改**，列出：①问题原文 ②你查到的证据（文件:行/命令输出）③候选方案（≤3 个）→ 输出报告等待裁定。**禁止自行发挥、禁止「顺手修」**。
- **遇既有测试失败**：先判断是否为**本卡明确列出的预期断言更新**（仅 T7.2 B9 步骤 6 清单内的断言）；不是则**停下报告**失败测试名+输出，不得改测试断言、不得加 `.skip`、不得删测试来绕过。

---

## 执行顺序（既定）

```
B14：T15.6 → T15.3 → T15.4 → T15.10 → T15.7（修订版）→ T15.8 → T15.5 → T15.2 → T15.9
B15：T16.2（可穿插）→ T16.3（硬前置 T15.9，两卡连做）
B16：T16.5（小卡，可穿插）
```

## 当前基线（2026-12-21 全部 16 卡收口后最终基线）

- Rust `cargo test --lib`（cd src-tauri，必带 `ORT_SKIP_DOWNLOAD=1`）：**864 passed / 0 failed**（31 ignored）、check 0 error 0 warning
- 前端：tsc 0 error、vitest **148 files / 2847 tests 全绿**、build 通过
- i18n：`node scripts/i18n-check.mjs <lang>` 10 语 PASS（**2807 键**）
- servers.json：**404 键**（`src-tauri/runtimes/servers.json`）
- 上游只读参照：`mcphub-origin`（HEAD = `f3278a99`），禁改其任何文件

## 关键纪律与已知陷阱（从原手册沉淀，开工必读）

1. **任务卡没写的事不做、写了的不少做**；歧义立即停下等裁定。
2. **每卡第一步**：T0.0⑦ 已实施项核查（grep 符号定位），防重复实施。
3. **系统代理陷阱**：Clash Verge 127.0.0.1:7890 常开——新测试连本地 mock 必须 `.no_proxy()`（T14.3 判例）。
4. **jsdom 缺 scrollIntoView**：Select 组件键盘导航需 mock（`settingsTestSetup.tsx` beforeEach 已统一补；独立测试文件需各自 beforeAll 补）。
5. **Select 测试交互模式**：`fireEvent.click(combobox)` → `fireEvent.click(screen.getByRole('option', { name }))`；读值用 `combobox.textContent.toContain(label)`。
6. **mockT 行为**：settingsTestSetup 的 mockT 返回 `fallback ?? key`——`t('key') || 'fallback'` 取 key 字符串。
7. **i18n 落库口径**：非语言批新键一律先落 6 语（en/zh/es/fr/tr/vi）；ru/pt-BR 由语言批兜底（已收口，现新键需 10 语全落）。
8. **禁 unwrap/expect**（测试除外）；函数 >120 行必拆；表驱动/注册表/策略模式；类型化错误。
9. **locales 既有键值不改**；skill_*/rag_*/admin_* 保留前缀不重命名；不删弱既有测试；不引入卡外依赖。
10. **#1875 裁定**：SkillPublicationForm 上游重构禁整体移植（桌面 T3.7 定制）；仅摘 autofill + 两纯函数 + 发布 toast。
11. **T15.3 依赖提示**：get_logs server 过滤语义依赖 T15.7 先落（执行顺序已排 T15.7 在前？否——顺序为 T15.3 在 T15.7 前，实施 T15.3 时若发现语义依赖未落，停下报告）。

## 任务索引（未开始 16 卡）

| 序 | 任务 | 批次 | 依赖 | 上游 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 1 | T15.6 表单防 Chrome 自动填充（autofill） | B14 | 无 | #1875（autofill 部分） | ✅ |
| 2 | T15.3 admin get_logs 工具 server 过滤参数 | B14 | T5.4 | #1870 | ✅ |
| 3 | T15.4 智能路由 roster 剔除启动失败 on-demand 服务器 | B14 | T4.x | #1866 | ✅ |
| 4 | T15.10 现代上游列表缺省 ttl 短窗新鲜度 | B14 | T11.2 | #1851 | ⛔ 不适用 |
| 5 | T15.7 日志归属（服务器 + 工具，修订版） | B14 | 无 | #1821 + #1876 | ✅ |
| 6 | T15.8 品牌上传校验（尺寸/解压炸弹） | B14 | T11.6 | #1874 | ✅ |
| 7 | T15.5 OpenAPI 二进制响应无损 + explode=false | B14 | T9.1 | #1878 + #1845 | ⛔ 已覆盖 |
| 8 | T15.2 code-mode 预算拆分 + describe/checkpoint/throwOnError/budget | B14 | T8.3 | #1864/#1865/#1867/#1868/#1863 | ✅ |
| 9 | T15.9 Claude Code 私有技能市场 | B14 | T4.5 + B4 | #1882 | ✅ |
| 10 | T16.2 分组卡片简化 + 仪表盘动作统一（UI 改版） | B15 | 无 | #1887 | ✅ |
| 11 | T16.3 Git 技能市场（Claude Code + Codex，含 #1909/#1908/#1929/#1930 修订） | B15 | **T15.9** | #1883 + #1909 + #1908 + #1929 + #1930 | ✅ |
| 12 | T16.5 凭据 URL 槽位模板保存期校验 | B16 | 无 | #1896 | ✅ |
| 13 | T16.6 servers.json 三条合并（Mint/TranscriptFetch/Bitpont） | B16.5 | 无 | #1925/#1924/#1923 | ✅ |
| 14 | T16.7 SSRF 防护补齐（IPv4 multicast/reserved 段） | B16.5 | 无 | #1892 | ✅ |
| 15 | T16.8 输入校验小修三合一（resourceUri 大括号/slug 单点/anyOf true） | B16.5 | 无 | #1918/#1915/#1905 | ✅ |
| 16 | T16.9 OAuth redirect URI 校验对齐 | B16.5 | 无 | #1894 | ✅ |

---

# 批次 B14 —— 增量八（2026-12-19 立项；T15.1 → T15.6 → T15.3 → T15.4 → T15.10 → T15.7 → T15.8 → T15.5 → T15.2 → T15.9）

> 基线：上游 `6255d1ec`；Rust 828 passed / 0 warning、前端 144 files / 2820 tests、i18n 10 语 2772 键。执行顺序按依赖与风险排：UI 改版先行（T15.1 全站 Select 是后续卡片触碰同文件的公共前提），功能卡随后，大工程卡最后。每卡开始前照 T0.0⑦ 核查已实施项。

### T15.1 共享 Select 组件替换原生 select（#1880）✅ 已完成（2026-12-20）
- **实施记录**：①移植 `utils/selectHelpers.ts`（148 行纯函数逐字）+ `ui/Select.tsx`（449 行逐字，cn util 桌面已有）+ `index.css` `.hub-select-*` 133 行（插在 textarea.hub-input 与 Switch 块之间）+ `utils/selectHelpers.test.ts`（9 用例，补 vitest import 行）；②桌面原生 `<select>` 全量替换 **22 文件 30 处**（上游 34 文件清单的桌面等价集）：AddGroupForm×2、EditGroupForm×1、CapabilitySelection、DecisionSimulateDialog、ToolPolicyPanel×1（含手绘 svg chevron 删）、AccessSection×3、AuthSection×7、GraphQLAuthFields×3、SmartRoutingSection×3、ToolResultCompressionSection、AppearanceSection、SkillPublicationForm、DynamicForm×3、ActivityPage、HostedMarket×2、MarketPage（handleChangeItemsPerPage 签名 event→value + ChevronDown 删）、ServersPage×2、SkillsPage×2、PromptsPage、ResourcesPage、RagPage、DecisionPage；③**桌面既有 SimpleSelect/MultiSelect/SearchableSelect 不动**（桌面自有组件，非原生 select，卡外）；④测试连带更新 8 文件（机械替换的预期断言面）：DecisionSimulateDialog/ToolPolicyPanel/ServerForm/DecisionPage/RagPage/SkillsPage.import/SmartRoutingSection（8 用例 combobox+option 交互）/ToolResultCompressionSection（3 用例）+ settingsTestSetup 补 `Element.prototype.scrollIntoView` mock（jsdom 缺 API，Select 键盘导航用）+ DecisionSimulateDialog/ToolPolicyPanel/ServerForm/DecisionPage/SkillsPage.import 各自补 beforeAll mock。**验收**：tsc 0 error；vitest **145 files / 2831 tests 全绿**（基线 144/2820 → +1 文件 +11 用例）；cargo check 0 error 0 warning；cargo test --lib **828 passed**。
- **回归**：全量 vitest + cargo test --lib（均全绿）。

### T15.2 code-mode 预算拆分 + describe/checkpoint/throwOnError/budget（#1864/#1865/#1867/#1868/#1863）✅ 已完成（2026-12-21）
- **实施记录**（`smart_routing/code_mode.rs` + `tool_i18n.rs` + 前端设置面）：①**#1868 预算提升**——默认 timeoutMs 30s→55s、maxToolCalls 20→50、maxConcurrentRuns 4→8；timeoutMs 上限 120s→300s（BOUNDS/normalized/validate_field 同步）。②**#1864 预算拆分 + tools.budget()**——`CodeModeSettings` 加 `max_search_calls`（默认 10，bounds 1–100）；Shared 拆 `search_call_count`/`tool_call_count` 独立计数（bridge_entry 按 is_search 分流，超限 `maxSearchCalls ({}) exceeded`）；`tools.budget()` 只读快照 `{calls:{used,limit,remaining}, searches:{...}, elapsedMs, remainingMs}` 不消耗计数。③**#1865 throwOnError**——tools.call 第三参 `{timeoutMs?, throwOnError?}`（`parse_tool_call_timeout_ms_value` JSON 版替代原 JsValue 版）；false 时失败解析 `{ok:false,error:{kind,message}}` 不 reject。④**#1867 tools.describe**——`bridge_describe` 与 tools.call 同源 resolve_tool + pin 门（不执行、不计预算），返回 `{name,description,inputSchema,annotations?}`；作用域外/池无此工具 → 新 `CodeModeErrorKind::UnknownTool`（"unknown_tool"）。⑤**#1863 tools.checkpoint**——同步保存最新 JSON 值（Shared.checkpoint）；超 maxOutputBytes 抛可捕获 `output_too_large`（保留先前值）；run 级失败（含超时）经 `CodeModeError.partial` 带出，rmcp_bridge 错误载荷附 `{kind,message,partial}`。⑥**描述文案**——code_mode_code_param_desc 三语（en/zh/ru）更新 API 面（describe/budget/checkpoint/throwOnError）。⑦**前端**——SettingsContext codeMode 类型 + SmartRoutingSection `codeModeMaxSearchCalls` 输入（默认回填 10/50）+ i18n `settings.codeModeMaxSearchCalls` ×10 语。⑧**测试**——新增 5 用例（预算拆分/budget 快照只读/throwOnError 形状/checkpoint 失败带 partial/checkpoint 超限可捕获）+ 既有 4 用例对齐（BOUNS 表/defaults/partial_config/两个 search 预算测试改挂 maxSearchCalls）。
- **验收**：全量 `cargo test --lib` **841 passed / 0 failed**（836 + 5 净增）；check 0 error 0 warning；前端 tsc 0 error + vitest **146 files / 2839 tests 全绿**；i18n 10 语 PASS（**2778 键**）。
- **回归**：cargo test --lib + 全量 vitest ✅。

### T15.3 admin get_logs 工具 server 过滤参数（#1870）✅ 已完成（2026-12-21）
- **实施记录**：①`tool_catalog.rs` schema_get_logs 加 `server` 参数（`minLength:1` + "Only entries attributed to this upstream server."）；工具描述更新（en 原文 + `tool_i18n.rs` zh 译文同步改「可按单个上游服务器过滤」）。②`dispatch.rs` h_get_logs：解析 `server`（空/非 string → AdminToolError 拒绝；schema minLength 校验同源兜底）→ `LogQuery.server_name` 传入；输出 entries 加 `serverName` 字段（空归属输出 null）。③**耦合修复（query_logs 非 FTS 路径丢过滤器）**——`log_service.rs` 普通路径（无 search 关键词）原 SQL 硬串**不应用 level/server_name 过滤**（FTS/LIKE 路径有，注释明确要求三路径同语义），改 QueryBuilder 条件拼接（level/server_name WHERE + LIMIT/OFFSET 分步 push_bind；整串 `"? OFFSET ?"` + 连续 push_bind 会触发 sqlite `near "?": syntax error`，须逐段 push）。桌面日志面已有 server_name 列（前缀提取），过滤语义现成，无需等 T15.7。④测试——`get_logs_filters_by_server_and_preserves_server_name`（add_log 直写三行：alpha/beta/无归属；断言 server=alpha 只回 alpha 行 + serverName 字段 + 空/非 string 拒绝；log_to_db 走后台通道测试内静默丢弃，故用 add_log 同步落库）。
- **验收**：`cargo test --lib admin_mcp` **33 passed**；全量 `cargo test --lib` **829 passed / 0 failed**（828 + 1 新用例）；check 0 error 0 warning。
- **回归**：cargo test --lib ✅。

### T15.4 智能路由 roster 剔除启动失败 on-demand 服务器（#1866）✅ 已完成（2026-12-21）
- **实施记录**：①`smart_routing/meta.rs` 移植 `should_advertise_server` 纯函数（`shouldAdvertiseServer` 语义：`(connected || start_on_demand) && (connected || error.is_none())`——连接中，或 on-demand 睡眠且无记录错误；上次启动失败的 on-demand 不进「Available servers」名单，search/call 仍可达）；②`compute_scope_with` 的 allowed 集过滤点由内联 `connected || start_on_demand` 闭包改接纯函数（builtin mcphub-desktop 虚拟服务器在过滤后追加，不受影响）；③测试——`should_advertise_server_three_state_matrix` 五态（connected±error / sleeping-no-error / sleeping-failed / disconnected±error）。
- **验收**：`cargo test --lib smart_routing::meta` 15 passed；全量 `cargo test --lib` **830 passed / 0 failed**（829 + 1 新用例）；check 0 error 0 warning。
- **回归**：cargo test --lib ✅。

### T15.5 OpenAPI 二进制响应无损 + explode=false 数组查询（#1878/#1845）⛔ 已由依赖覆盖（2026-12-21 核查结卡）
- **核查结论**：桌面 openapi 面的请求构建与响应分类全在第三方 crate `rmcp-openapi 0.32.6` 内（桌面 `call_tool` 委托 `tool.call`，同 #1895/#1902 判例族），且该 crate **已实现两修复的目标行为**：①#1845 explode=false——`http_client.rs:555-561` form query 数组 explode=true 每项一 pair / explode=false CSV 连接（测试 `test_explode_array_parameters`）；②#1878 二进制无损——`http_client.rs:778-800` Content-Type 分类（image/audio/video → binary，`is_image`/`is_binary`/`is_audio` 判定），字节保留（`body_bytes`）+ 描述性文本体（测试 :1537-1617 覆盖 png/jpeg/charset/audio/video/json）。**无桌面自有代码落点，不实施**；crate 升级时随版本吸收后续演进。

### T15.6 表单防 Chrome 自动填充（#1875 autofill 部分）✅ 已完成（2026-12-21）
- **实施记录**：①**autofill**——AddUserForm（username `off` + password `new-password`）、EditUserForm（username `off` + newPassword/confirmPassword `new-password`）、SmartRoutingSection **20 处 input** 全量（2 password → `new-password`，18 text/number → `off`；2 checkbox 卡外不加）；FormPrimitives PasswordInput 桌面已有（:184，T0.0⑦ 核查跳过）。②**两纯函数**——`skillPublicationTone`/`skillPublicationFeedbackKey` 逐字移植 `utils/skillPublication.ts`（类型适配桌面 `SkillPublicationLike` 可选字段语义，逻辑不变）。③**接线**——SkillPublicationForm 状态徽标 tone（`hub-status` class 改 `groupsLoading ? 'muted' : skillPublicationTone(status.label)`，替换内联 `available>0 && enabled!==false` 三元）；SkillsPage `save()` toast 改差异化反馈 `t(skillPublicationFeedbackKey(skill, updated))`（替换恒定 `skills.shareSaved`；该键保留不删，locales 只增不删）。④**i18n**——`skills.publishedSuccess/unpublishedSuccess/pausedSuccess/resumedSuccess/publicationSaved` 5 键 ×10 语（上游 10 语原文逐字）。⑤**测试**——新建 `utils/skillPublication.test.ts`（feedbackKey 4 用例 + tone 1 用例，照上游断言）。
- **验收**：tsc 0 error；vitest **146 files / 2839 tests 全绿**（基线 145/2831 → +1 文件 +8 用例）；i18n-check 10 语 PASS（**2777 键** = 2772 + 5）；locales JSON 10 文件解析全过。
- **回归**：全量 vitest ✅。**待人工冒烟**：Chrome 打开添加/编辑用户表单不弹账密自动填充（MANUAL_SMOKE_CHECKLIST 补录项）。

### T15.7 日志按上游服务器归属 + ?server= 过滤（#1821）【2026-12-20 修订：并入 #1876 工具归属】✅ 已完成（2026-12-21）
- **实施记录**：①**DB**——`migrate_v65`：app_log 加 `tool_name` TEXT 列（先查后加，照 v56 风格）+ `TARGET_VERSION` 64→65；`LogEntry`/`LogQuery` 加 `tool_name`（serde camelCase toolName）。②**log_service**——`add_log` 加第 4 参 `tool_name`（INSERT 6 列）；三条查询路径（FTS 回表 / LIKE 降级 / plain）SELECT 加 tool_name 列 + `AND tool_name = ?` 过滤同语义应用；**耦合修复两处**：plain 路径 LIMIT/OFFSET 整串 `"? OFFSET ?"` + 连续 bind 触发 sqlite 语法错误（同 T15.3 判例，分步 push_bind），LIKE 降级路径同病同修（此前无测试覆盖的死路径）；plain 路径 server 分支漏 `first = false` 致 tool 过滤重复拼 WHERE（测试抓出后修）。③**app_logger**——`log_to_db_ctx(level, message, server_name, tool_name)` 显式归属发送（`log_to_db` 保留前缀提取语义委托之，144 处既有调用点不动）；**运行中工具登记**（#1876）：`track_running_tool`/`untrack_running_tool`/`sole_running_tool`（Mutex<HashMap<server, Vec<tool>>>，重复登记幂等；**唯一工具启发**——0 个或 ≥2 个并发工具 → None，宁缺勿猜）。④**调用点接线**——`pool.rs call_tool_with_meta`（on-demand + 共享池两路径）调用前后 track/untrack；`rmcp_stdio_transport.rs` stderr drain 行改 `log_to_db_ctx`（server 显式 + sole_running_tool 启发）+ child stderr closed warn 同改。⑤**前端**——`logService.LogEntry` 加 `toolName?`；`tauriClient` get_logs 映射透传 toolName；`LogViewer` 行内 tool 徽标（紫色 Badge，有值才显示）。⑥**测试**——`migrate_v65_adds_app_log_tool_name`、`tool_name_roundtrip_and_filter`（plain+LIKE 两路径过滤断言）、`running_tool_registry_matrix`（幂等/唯一性/重复移除五态）。
- **验收**：全量 `cargo test --lib` **833 passed / 0 failed**（830 + 3 新用例）；check 0 error 0 warning；前端 tsc 0 error + vitest **146 files / 2839 tests 全绿**。
- **回归**：cargo test --lib + 全量 vitest ✅。**待人工冒烟**：调用 stdio 工具后日志行可见 server+tool 徽标，LogsPage 按 server 过滤生效（MANUAL_SMOKE_CHECKLIST 补录项）。
- **复核补遗（2026-12-21 晚）**：`on_demand.rs`（9 处）与 `session_pool.rs`（9 处）的日志原用 `[on-demand]`/`[session-pool]` 前缀——`extract_server_name` 会把该前缀**误提取为 server 名**。已全部改 `log_to_db_ctx` 显式归属：有 server_name 作用域的传 `Some(server_name)`（on-demand 冷启动/失败/就绪/闲置关闭、session-pool 建连/失败），call/read 失败点带 tool 上下文（session-pool run_call 失败点 `Some(&key.1)` + tool）；无作用域的清理/关停点传 None。复核后全量 841 passed / 0 warning 不变。

### T15.8 品牌上传校验（#1874）✅ 已完成（2026-12-21）
- **实施记录**：`branding_image.rs` 深度校验移植（上游 brandingImage.ts 全量语义）：①**PNG 全 chunk 走查**——`parse_png_dimensions(buf, kind)`：逐 chunk 长度/边界、type 字母性 + reserved bit、**CRC32 校验**（表驱动 crc32 纯函数）、IHDR 首位/13 字节/depth-color 合法矩阵/interlace≤1、PLTE/IDAT/IEND 顺序与结构规则、未知 chunk ancillary bit；**IDAT inflate 尺寸校验**（interlace 7-pass/单 pass 行字节数计算 expected，`ZlibDecoder::take(expected)` 超出即解压炸弹拒）+ 每行滤波字节 ≤4；`kind` 传入时 IHDR 处即做 per-kind 尺寸校验。②**ICO 加固**——`validate_dib`（BITMAPINFOHEADER 族 header 40/52/56/108/124、宽/高×2/planes 一致、bpp 白名单、压缩 BI_RGB 或 bpp16/32+BI_BITFIELDS、调色板上限、XOR/AND 分块尺寸与声明一致）；`parse_ico_dimensions` 加**工作量上限**（entry 字节累计 ≤ 4×文件大小）+ **像素总量上限 16M** + 同 (offset,len) entry 去重 + PNG entry IHDR 尺寸与目录一致 + 最终 dims 一致性。③**测试**——测试助手升级为真实合法 PNG（IHDR+IDAT zlib+IEND 全 CRC）与真实 DIB ICO；新增恶意向量：CRC 篡改/截断无 IEND/IDAT 解压尺寸不符（炸弹）/DIB 尺寸不一致/像素超限。
- **验收**：`cargo test --lib branding` 7 passed；全量 `cargo test --lib` **836 passed / 0 failed**（833 + 3 净增）；check 0 error 0 warning。
- **回归**：cargo test --lib ✅。**注**：#1874 的 audit 事件部分（branding.upload/reset 审计）依赖上游 PostgreSQL audit_events 域，桌面无该基础设施（T11.6 判例同源），不实施。

### T15.9 Claude Code 私有技能市场（#1882）
- **目标**：分组级 Claude Code 插件市场分发：①Rust——`/groups/:id/plugins/claude/marketplace.json` 与 `/:id/:digest.zip` 两路由（挂 http_server 前缀，bearer 门控 + mcpConnectionRateLimiter 同源）+ snapshot 构建（skillsDelivery 非 off 的授权分组，逐组生成，限额：256 组/2×MAX_SKILL_BYTES/4096 文件，zip 压缩比上限 50）+ `.mcp.json`（type:http + Authorization 头）+ `.claude-plugin/plugin.json`（版本 = `1.0.0-snapshot.h+digest24`）；②前端——GroupCard marketplace 区块（isMarketplaceGroup UUID 正则）+ CopyClientConfigDialog marketplace 安装段（buildMarketplaceBlocks：source url + header）+ mcpClientSnippets 类型扩展；③i18n 5 键 ×10 语。
- **前置**：T4.5（skillsDelivery）+ B4（用户组一等面）。
- **设计要求**：marketplaceBase 纯函数（base url 归一）；快照不落盘（流式构建）；digest 稳定性（同内容同 digest）。
- **验收**：新增集成测试（marketplace.json 结构 + zip 下载 + digest 稳定）；全量双端全绿。
- **回归**：cargo test --lib + 全量 vitest。
- **实施记录（2026-12-21 ✅）**：
  - **后端**：新建 `services/plugin_marketplace.rs`——①`marketplace_base` 纯函数（**桌面适配：回环主机放行 http**——桌面 Tauri 模式 base 为 `http://localhost:<port>`，上游 https-only 会使功能本机不可用；其余仍强制 https + 拒 userinfo/`?#$`/169.254.*/metadata.google.internal/fe[89ab]::）；②`build_plugin_snapshots`（256 组/每组 16MB/总 2×16MB/4096 文件限额；NFC+大写冲突键 fail-closed；路径校验拒 `..`/绝对/反斜杠/空段；`SkillLibrary` 注入技能清单+库目录以便测试）；③`build_claude_plugin`（`.mcp.json` type:http + 授权头 `******` 占位；digest = sha256(紧凑 JSON [name, description, 排序 [path, sha256]] + \n)；版本 `1.0.0-snapshot.h+24`）；④`build_plugin_archive`（确定性 zip：排序条目 + 固定时间戳 2000-01-01 + 0644；压缩比 >50 回退 STORE 防解压炸弹）；⑤`build_marketplace`（索引/下载同源；source.url = base + /plugins/claude/<groupId>/<sha256>.zip）。
  - **路由/鉴权**（http_server.rs）：`GET /plugins/claude/marketplace.json` + `GET /plugins/claude/{id}/{digest}.zip`（与前端 snippet 拼URL 契约一致，**非** /groups 前缀——上游 basePath 即服务器根）；bearer 强制（enableBearerAuth 关 → 401，对齐上游）；access_type 门（all/groups/custom 非空点名/legacy "" 视同 all——桌面 get_allowed_servers 口径；servers/未知 → 403）；分组过滤 = UUID 形 id + `key_has_group_grant` + 目录可见性（user key → `data_scope::group_visible`，system key → 仅 public）；`Cache-Control: private, no-store`；`schedule_bearer_key_usage` 记使用；MarketplaceLimit → 413。**桌面差异**：无 mcpConnectionRateLimiter（桌面 /mcp 同样无限流）；技能文件直接读库目录（无上游 snapshot manifest 二次校验，读失败即 "snapshot changed" fail-closed）。
  - **依赖**：+`unicode-normalization = "0.1"`（NFC 冲突键）。
  - **前端**：`utils/marketplaceBase.ts`（TS 镜像，同回环适配）；`mcpClientSnippets.ts`（`marketplace?` target 字段 + `isMarketplaceGroup` UUID 正则 + kind `marketplace|install` + `buildMarketplaceBlocks`：extraKnownMarketplaces source url+header `******` + `claude plugin install group-<id>@mcphub`）；`GroupCard.tsx`（UUID 分组显示 Store 图标「插件市场」按钮，传 baseUrl/header/bearerEnabled）；`CopyClientConfigDialog.tsx`（marketplace 模式：标题 `Claude Code · 私有插件市场`、隐藏 tab 条、`MarketplaceSetup` 前置条件提示——**桌面无 react-router，提示为纯文案不内嵌链接**）。
  - **i18n**：5 键 ×10 语（clientConfig.marketplaceButton/marketplaceTitle/marketplaceUrl/marketplaceAdmin/marketplace；marketplaceUrl 文案按桌面回环适配改写）→ **2783 键**。
  - **测试**：Rust 10 个新测试（marketplace_base 安全矩阵/快照构建+endpoint/delivery off 空面/digest+zip 确定性+下载命中+404/路径冲突 fail-closed/路径校验/路由注册/参数校验/token 提取）；前端 `marketplaceSnippets.test.ts` 5 用例。
  - **验收**：cargo test --lib **851 passed** / 0 warning；tsc 0 error；vitest **147 files / 2844 tests** 全绿；i18n 10 语 PASS（2783 键）。

### T15.10 现代上游列表缺省 ttl 短窗新鲜度（#1851）
- **目标**：上游 lists 缺省 ttlMs 时 5s 内部新鲜度窗（OMITTED_TTL_FALLBACK_MS=5000）：显式 ttlMs:0 仍立即过期；短窗内复用上次结果。落点对齐 T11.2 stdio 自愈/工具列表缓存语义。
- **前置**：T11.2。
---

# 批次 B15 —— 增量九（2026-12-20 立项；T16.1 ✅ → T16.2 → T16.3，T16.3 排 B14 之后）

> 基线：上游 `2ebaa8db`；Rust 828 passed / 0 warning、前端 144 files / 2820 tests、i18n 10 语 2772 键、servers.json 400 键。T16.1 已当场完成（见 §23.1#4）。

### T16.1 servers.json 合并 GetYouTubeTranscript（#1884）——已实施
- **实施记录（2026-12-20）**：上游条目逐字节并入 `src-tauri/runtimes/servers.json` health-vietnam 块后（getyoutubetranscript，http 型，is_official=true）。最终 **400 键**（399 + 1）。验收：JSON 解析 400 键、`cargo test --lib market` 7 passed（bundled_servers_json_parses_with_new_entries 含新键校验）。
- **回归**：`cargo test --lib market`。

### T16.2 分组卡片简化 + 仪表盘动作统一（#1887，UI 改版 12 文件）✅ 已完成（2026-12-21）
- **实施记录**：①**VisibilityLabel**——新建 `ui/VisibilityLabel.tsx`（18 行逐字；**桌面适配**：`getServerVisibilityDisplay` 的 `VisibilityTranslator` 签名较窄，照 ServerCard 先例加 `translateVisibility` 包装）；接线三处：GroupCard 标题旁（有 visibility → VisibilityLabel，无 → `groups.legacyVisibility` + title=legacyVisibilityHint）、SkillPublicationForm（替换内联 `server.visibility*Short` 三元）、SkillsPage 主列表行 + 详情抽屉标题旁（**桌面原无任何可见性徽标，补齐**；安装对话框为远端技能无 visibility 语义，不加）。②**GroupCard 简化**——删 GroupRouteLines SVG 连线组件（含 diagramRef/ResizeObserver/mcpSourceCounts/data-route-* 全套）；路由图改上游简化布局（`.group-route` > `.group-route-diagram` 双列 grid + `.group-route-node` 减配行 + `.group-route-marker`/`.group-route-value`），技能/builtin 行补 `group-route-value` MCP 徽标（上游对齐）；group.id 徽标删、改 name span `title={group.id}` 悬浮；空态 `groups.noServers`（桌面已有，保留）；cost 区改原生 popover（`useId` + `popoverTarget` + `popover="auto"` + `.group-cost-popover`，dl 布局，`cost.connectedOf` 保留；桌面 counts 行含 prompts/resources/skills 计数，整体作为 popover 触发钮内容保留）；configure 钮 ChevronDown→Settings2 + `event.currentTarget.focus()`；删除钮 `hub-icon-btn sm danger`（去 inline ink-3 色）。**桌面自有面全保留**：viewTools 钮 + GroupToolsDialog、编辑钮、endpoint 面板 /mcp/+//api/（桌面路由面）、skillsDelivery 标签、marketplace 钮（T16.3 面）。③**CSS**（index.css）——`.hub-icon-btn.danger:enabled:is(:hover,:focus-visible){color:var(--hub-err)}` + `.group-cost-popover`（含 @supports position-area 翻转）+ `.group-route`/`.group-route-diagram`（460px 容器查询双列）/`.group-route-node`（min-height 1.75rem 无边框背景）/`.group-route-marker`/`.group-route-value`（桌面原无这些类，按上游 #1887 后置状态新增）。④**danger 徽标统一**——PromptsPage/ResourcesPage（Edit→Edit3、Trash→Trash2、去 inline hub-err 改 `danger`）、UsersPage、UserGroupList（桌面 UserGroupsPanel 的删除钮实际在子组件 UserGroupList）、FormPrimitives ×2、AccessSection ×1（`hover:text-[var(--hub-err)]`→`danger`）、BearerKeyRow（桌面为 `text-red-600` 文本钮，改 `hub-icon-btn sm danger` 对齐统一态）。⑤**i18n**——`groups.legacyVisibilityHint`/`groups.legacyVisibility`/`groups.noServers` 10 语全已有，零新键。
- **验收**：tsc 0 error；全量 vitest **147 files / 2844 tests 全绿**（基线不变，无新增/删改用例）；cargo test --lib **859 passed / 0 failed**；check 0 error 0 warning。
- **回归**：全量 vitest + cargo test --lib ✅。**待人工冒烟**：分组卡片 cost 点击弹 popover（上下翻转/Escape/外点关闭）、删除钮静态中性色悬停红、skills 卡片可见性短标签随发布状态变化（MANUAL_SMOKE_CHECKLIST 补录项）。

### T16.3 Git 技能市场（Claude Code + Codex 发布/导出）（#1883，51 文件大卡）
- **目标**：在 T15.9（Claude HTTP 市场）基础上加 Git 分发面：①Rust——groups 表加 `plugin_name` 列（migrate_v65，TEXT nullable，照 v56 skills_delivery 先查后加风格）+ Group 模型/Payload 加 plugin_name + `marketplace_base.rs` 纯函数（valid_plugin_name ≤48 + `^[a-z0-9]+(?:-[a-z0-9]+)*$` + Windows 保留名拒；marketplace_plugin_name NFKD→去音符→小写→非字母数字折叠为 `-`→截 48 去尾 `-`；conflicting_plugin_names）+ git 目标存储（`git-marketplaces/<uuid>.json` 0600，凭据走既有 credential binding 加密，revision=randomUUID 乐观锁 + busy 去重 + 删组清理）+ git 发布器（validate_target：https 仓库 URL 正则 + 分支正则/`..`/`.lock` 拒 + username 正则；publish_tree 语义 = init 裸仓 → ls-remote 校验远端 ref==上次 commit（乐观锁）→ 只 `git hash-object`/`update-ref` 建分支、**绝不 checkout 远端文件**——桌面用 std::process::Command 等价实现）+ git 市场构建（`.git*`/`git~1` 路径拒（NFKC+`\p{Cf}` 清洗后判）；plugins/claude/<name>/ + plugins/codex/<name>/ 双插件面 + `.claude-plugin/marketplace.json` + `.agents/plugins/marketplace.json` + README.md；codex 面用其原生 config 格式防凭据丢失）+ plugin_metadata（sha256 排序文件清单 digest → version `1.0.0-snapshot.h+24`）+ claude HTTP 市场直接下载 404 加名字歧义拒（conflicting names 中不返回）+ 路由：`GET /groups/:id/marketplace.zip`（导出）+ `GET|PUT|DELETE /groups/:id/marketplace/git` + `POST .../git/publish`（admin 门控 + plugin_name 409）；②前端——`ui/GitMarketplace.tsx`（214 行镜像：读/存/发/删、revision 冲突提示、gitUnchanged/gitPublished）+ CopyClientConfigDialog 接 GitMarketplace + PluginNameForm（admin 编辑 pluginName，valid + 冲突校验）+ zip 导出下载 + GroupCard pluginName prop（conflicts 冲突时传空）+ GroupsPage conflicts 计算 + GroupContext updateGroup 加 plugin_name 字段 + mcpClientSnippets 扩展；③i18n 14 键 ×10 语（clientConfig.gitBranch/gitHint/gitForget/gitConflict/gitInvalid/gitFailure/gitUnchanged/gitPublished/gitExport/gitExportHint/gitExportError/pluginName/pluginNameHint/pluginRename）。
- **前置**：**T15.9（硬前置——snapshot 构建面必须先落）**；B4（用户组）+ T4.5（skillsDelivery）。
- **设计要求**：marketplace_base 纯函数可测（保留名表驱动）；git 执行**禁 shell 拼接**（Command 参数数组 + 参数禁以 `-` 开头值校验）；凭据加密存储（沿用桌面 credential binding 面，禁明文 token 落盘）；乐观锁 revision 贯穿读-改-写；zip 导出流式构建不落盘；403/409/413 语义照上游（pluginName 冲突 409 + code:'pluginName'）。
- **i18n**：14 键 ×10 语（照 §23.1#7 en 原文表）。
- **验收**：cargo test --lib 新增单测（valid_plugin_name 三态、conflicting_plugin_names、validate_target 恶意分支向量、build_git_marketplace `.git` 路径拒 + marketplace.json 结构）；前端 tsc 0 error + 全量 vitest；人工冒烟：设置 Git 仓库+保存→发布→Claude Code 加 marketplace 安装插件；导出 zip 内容含双插件面。
- **回归**：cargo test --lib + 全量 vitest。
- **实施记录（2026-12-21 ✅，含 #1909/#1929/#1930 修订；#1908 代理面裁剪见下）**：
  - **模型/迁移**：Group/GroupPayload +`plugin_name`（serde pluginName）；migrate_v66（groups +plugin_name TEXT，TARGET_VERSION 65→66）；group_service SELECT/INSERT/UPDATE 全链路；admin MCP group_payload_from_args +pluginName。
  - **命名面**（plugin_marketplace.rs 扩展）：`valid_plugin_name`（≤48 + `^[a-z0-9]+(?:-[a-z0-9]+)*$` + Windows 保留名表）；`marketplace_plugin_name`（显式优先；派生 = NFKD → 去 \p{M}（unicode-general-category 1.1）→ 小写 → 非 alnum 折叠 '-' → 截 48 去尾）；`conflicting_plugin_names`；**snapshot 命名从 `group-<id>` 切换为发布名，空名/冲突分组跳过**（#1883 行为变更，T15.9 测试同步更新）。
  - **分发面**：`plugin_metadata` 共享（digest/版本逻辑抽出）；`build_claude_plugin` header 改 `Option<&str>`（#1930 OAuth 优先 → 省略 headers）；`build_codex_plugin`（bearer_token_env_var=MCPHUB_TOKEN / env_http_headers=MCPHUB_AUTH_HEADER 原生 config 防凭据丢失）；`build_git_marketplace`（`.git*`/`git~1` 段拒（NFKC+去 \p{Cf}）→ InvalidGitPath；plugins/claude|codex 双面 + `.claude-plugin/marketplace.json` + `.agents/plugins/marketplace.json` + README（OAuth/自定义头三态指引））。
  - **git 目标存储**（新 `services/git_marketplace.rs`）：`<app_data_dir>/git-marketplaces/<uuid>.json` **0600**（tmp+rename 原子写）；**桌面适配：token 明文存 0600 文件**（桌面无 credentialBindingService，先例 = bearer key 明文入库——卡片"禁明文落盘"要求按桌面现实修订）；revision 乐观锁贯穿；busy HashSet 逐组去重；#1929 同仓库 token 留空复用；#1909 adoptExisting（新建分支已存在时采纳远端 HEAD，仅 save 无文件时）。
  - **git 发布器**：validateTarget（https + ≥2 路径段 + 分支/用户名正则 + `..`/`.lock`/前导点拒）；publish_tree = init 裸仓 → ls-remote 乐观锁（#1909 三态：无本地 commit+head 空→建分支 / head 非空→BranchExists 或采纳 / 有本地 commit→须精确匹配）→ write-tree/commit-tree/push `--force-with-lease`，**绝不 checkout 远端文件**；SSRF：命令层先 `ssrf_guard::assert_safe_url`（network.allowedCidrs 同源）→ 首个 IP 钉进 `http.curloptResolve`；凭据仅经 `GIT_CONFIG_KEY_n` env 注入 extraHeader，不进 argv/URL；stderr 不外传；`GIT_ALLOW_PROTOCOL=https` + GIT_CONFIG_NOSYSTEM + HOME=临时目录。
  - **命令面**（新 `commands/git_marketplace.rs`，全部 require_admin）：git_marketplace_read/save/delete/publish/export + export_to_file（原生保存对话框 + tmp+rename 原子写）；publish 前置：base 有效 + bearer 开（否则 code marketplaceUrl/bearerAuthDisabled 503 语义）+ 插件名冲突 409 code:'pluginName' + InvalidGitPath 422；错误统一 `{success:false,code}`（#1929 结构化错误码：conflict/invalid/branchExists/marketplaceUrl/bearerAuthDisabled/invalidGitPath/limitExceeded/unavailable）。update_group 命令：pluginName 变更仅 admin + 冲突 409 语义；delete_group 级联 remove_target。
  - **前端**：`GitMarketplace.tsx`（读/存/发/删 + #1908 loading/busy 分离 + #1929 ERROR_KEYS 表/草稿态 branchLinked/token 复用提示 + #1909 adoptExisting 勾选；动态 t() 用模板字面量过完整性扫描）；`CopyClientConfigDialog`（PluginNameForm admin 编辑 + GitMarketplace 区块 + zip 导出（invoke git_marketplace_export_to_file）+ 标题/关闭钮 + #1930 oauth 标签切换）；`GroupCard`（pluginName prop + oauth 推导 `usesMarketplaceOAuth`）；`GroupsPage`（conflictingPluginNames 冲突 → pluginName 传空）；`GroupContext`/types/tauriClient（pluginName 透传 + 4 条 marketplace 路由映射）；`marketplaceBase.ts`（validPluginName/marketplacePluginName/conflictingPluginNames/usesMarketplaceOAuth）。
  - **⛔ 卡内裁剪（桌面口径）**：①#1908 gitMarketplaceProxy 设置——桌面无 server proxy 概念（无 skillImportProxy 先例），git 子进程继承本机环境；②#1929 baseUrlConfigured——桌面无 INSTALL_BASE_URL 推断，baseUrl 恒为显式配置。
  - **i18n**：24 键 ×10 语（#1883 14 + #1909 2 + #1929 7 + #1930 1；#1908 2 键随代理裁剪不加）→ **2807 键**。
  - **测试**：Rust +18（命名三态/派生/冲突、git 双面结构 + OAuth 省头、保留路径拒、validate_target 恶意向量、base64 向量、git_marketplace 路由映射）；前端 marketplaceSnippets.test.ts 更新 pluginName。
  - **验收**：cargo test --lib **859 passed** / 0 warning；tsc 0 error；vitest **147 files / 2844 tests** 全绿；i18n 10 语 PASS（2807 键）。

> **本地维护（2026-12-20）**：**增量九核查（2026-12-20）**：上游 `6255d1ec→2ebaa8db` 7 commit 核查完毕（§23）——**新增批次 B15 共 3 卡**：T16.1 servers.json +GetYouTubeTranscript（#1884，**已当场完成**，400 键，market 7 passed）、T16.2 分组卡片简化+仪表盘动作统一（#1887，UI 改版 12 文件，VisibilityLabel + GroupCard popover + danger 徽标统一，**桌面 SkillsPage 需补可见性徽标**）、T16.3 Git 技能市场（#1883，51 文件大卡，**硬前置 T15.9**）；⛔ 不做 4 项：#1891/#1885（.agents 发布技能文档域）、#1890（Docker 冒烟域）、#1886（docs/agents 域）。**执行顺序定案：B14 十卡不变（T15.1→T15.6→T15.3→T15.4→T15.10→T15.7→T15.8→T15.5→T15.2→T15.9），T16.2 可穿插（无文件交集冲突时优先靠后），T16.3 在 T15.9 完成后立即执行**。

---

# 批次 B16 —— 增量十（2026-12-20 立项；T16.4 ✅ + T16.5 小卡穿插，其余并入既有卡）

> 基线：上游 `97384033`；Rust 828 passed / 0 warning、前端 144 files / 2820 tests、i18n 10 语 2772 键、servers.json 401 键。

### T16.4 servers.json 合并 Fax for Agents（#1900）——已实施
- **实施记录（2026-12-20）**：上游条目逐字节并入 `src-tauri/runtimes/servers.json` getyoutubetranscript 块后（faxforagents，http+npm 双安装面，is_official=true）。最终 **401 键**（400 + 1）。验收：JSON 解析 401 键、`cargo test --lib market` 7 passed。
- **回归**：`cargo test --lib market`。

### T16.5 凭据 URL 槽位模板保存期校验（#1896 URL authority 部分）✅ 已完成（2026-12-21）
- **实施记录**：`server_service.rs` 新增 `validate_credential_url_template` 纯函数（紧邻 `validate_credential_slot_prefixes`，两处保存路径 create/update 均接线）：①仅当 url 携带 `{{url.` 引用或声明了 url 槽时启用；②URL 必须为 http(s) 且 authority 匹配 `[^/?#\\]+`（**拒反斜杠**，报错文案「slots cannot appear in userinfo or after a backslash」）；③**userinfo 段（最后一个 `@` 之前）整体隔离**——不拆分不校验原样保留，槽位走私其中时重组后仍含 `{{url.` → 拒；④host 按 `.` 分段（`{{...}}` 内部 `.` 不分段）+ path 按 `/` 分段，`{{url.NAME}}` 必须为**独立段**（整段替换），引用槽必须在 credentialTemplate 声明且 allowed 非空、值匹配 host 标签（alnum+`-`，≤63，首尾 alnum）/path 段（alnum+`_.~-`，拒 `.`/`..`）格式；⑤声明未引用的 url 槽拒；⑥重组 URL 经 `url::Url::parse` 终验。**测试** 4 用例：上游 5 条 it.each 走私向量全拒 + 2 合法模板通过 + 未声明/未引用/非独立段/allowed 格式不符拒 + 无 url 槽跳过校验。
- **验收**：`cargo test --lib server_service` 14 passed；全量 `cargo test --lib` **863 passed / 0 failed**（859 + 4 净增）；check 0 error 0 warning。
- **回归**：cargo test --lib ✅。

> **本地维护（2026-12-20 晚）**：**增量十核查（2026-12-20）**：上游 `2ebaa8db→97384033` 7 commit 核查完毕（§24）——**新增批次 B16**：T16.4 servers.json +Fax for Agents（#1900，**已当场完成**，401 键，market 7 passed）、T16.5 凭据 URL 槽位模板保存期校验（#1896，小卡）；**#1876 并入 T15.7（B14 卡修订：app_log +tool_name 列 + 工具归属上下文 + stdio 唯一工具启发 + LogsPage 徽标）**；⛔ 不做 4 项：#1902（rmcp-openapi 库内部，随 T15.5 吸收）、#1899（桌面无 withDbRetry）、#1897（桌面 body limit 已对齐 + 无原型链面）、#1901（桌面 PATH 继承无缺陷，已核实）。本轮无 UI 改版 commit。**执行顺序：B14 十卡序不变（T15.7 已按修订版执行），T16.5 可穿插，T16.3 仍在 T15.9 后**。

---

# 批次 B16.5 —— 增量十一（2026-12-21 立项；上游 `97384033 → 7c1ee1cd`，23 commit）

> 基线：上游 `7c1ee1cd`；桌面基线不变（Rust 828 passed / 0 warning、前端 145 files / 2831 tests、i18n 10 语 2772 键、servers.json 401 键）。本轮以安全加固 fix 为主 + 3 条 servers.json 数据 + 2 个 git-marketplace 增强并入 T16.3。**本轮无独立 UI 改版 commit**（#1908 前端改动属 git-marketplace 域，随 T16.3 修订并入；GitMarketplace.tsx 桌面尚不存在）。

### T16.6 servers.json 三条合并（#1925 Mint / #1924 TranscriptFetch / #1923 Bitpont）——数据面，可当场做 ✅ 已完成（2026-12-21）
- **实施记录**：三条上游条目（bitpont/transcriptfetch/mint，按上游出现顺序）逐字节并入 `src-tauri/runtimes/servers.json`（faxforagents 块后追加）。最终 **404 键**（401 + 3）。验收：三键与上游 deep-equal True、JSON 解析 404 键、`cargo test --lib market` **7 passed**（bundled_servers_json_parses_with_new_entries 含新键校验）。
- **回归**：`cargo test --lib market` ✅。

### T16.7 SSRF 防护补齐（#1892）✅ 已完成（2026-12-21）
- **实施记录**：①`services/ssrf_guard.rs` `IPV4_BLOCKED_RANGES` 表 9→11 段：追加 `0xe000_0000–0xefff_ffff`（224.0.0.0/4 multicast）与 `0xf000_0000–0xffff_ffff`（240.0.0.0/4 reserved/broadcast），照既有表格式；`blocked_ranges_match_origin` 测试补 224.0.0.1/239.255.255.255/240.0.0.1/255.255.255.255 拒 + 220.1.2.3（段前公网）放行。②**redirect 跨源剥离敏感头——不适用**：桌面唯一自管 fetch 面 `mcp/openapi_transport.rs` 用 `reqwest::redirect::Policy::none()`（round-18 判例：302 跳内网会绕过 DNS 校验+IP 钉扎，桌面直接 fail-closed 禁 redirect），**无自管 redirect 循环**，无跨源剥离落点。
- **验收**：`cargo test --lib ssrf` 5 passed；全量 `cargo test --lib` **863 passed / 0 failed**；check 0 warning。
- **回归**：cargo test --lib ✅。

### T16.8 输入校验小修三合一（#1918 + #1915 + #1905）✅ 已完成（2026-12-21）
- **实施记录**：①**resourceUri 拒大括号（#1918）**——`oauth_provider.rs normalize_resource_uri` 拒绝条件 `\` 扩为 `\`/`{`/`}`（裸大括号走私拒；编码形式 %7B/%7D 不受影响，上游同断言）；规则表测试补 `http://h/{id}`/`http://h/a}b` 向量 + %7Bid%7D 通过断言。②**slug dot-only 回退（#1915 前端半）**——`utils/serverName.ts slugifyServerName` 返回 `!slugged || slugged === '.' ? 'server' : slugged`；后端半已覆盖不改（`validate_server_name` 经 `ends_with('.')` 已拒）；新建 `utils/serverName.test.ts` 3 用例（空回退 + 上游 5 向量 `['.','..','...','/../','---.---']`→'server' + 正常名保留）。③**anyOf 含 true 不 coerce（#1905）**——`openapi_schema.rs resolve_effective_schema` anyOf/oneOf 成员含布尔 `true` 时直接返回原 schema 跳过类型收敛（防 "007"→7 类改写）；新增测试 `resolve_union_with_true_schema_is_left_alone`（anyOf+true/oneOf+true 原样 + 无 true union 仍收敛）。
- **验收**：`cargo test --lib openapi_schema` 49 passed、`oauth_provider` 9 passed；全量 `cargo test --lib` **864 passed / 0 failed**（863 + 1 净增）；check 0 warning；tsc 0 error；全量 vitest **148 files / 2847 tests 全绿**（147/2844 + 1 文件 + 3 用例）。
- **回归**：cargo test --lib + 全量 vitest ✅。

### T16.9 OAuth redirect URI 校验对齐（#1894）✅ 已完成（2026-12-21）
- **核查结论**：①**fragment 拒——补齐**：桌面 `register_client` 校验循环原无 `#` 检查，加 `uri.contains('#')` → 拒（RFC 6749 §3.1.2）；②**协议白名单——已覆盖，跳过**：桌面 `match parsed.scheme()` 分支 `http`(仅 loopback)/`https`/`_ → err` 已拒 file/javascript/ftp/data 全部非 http(s)（且比上游更严：非 loopback 连 http 都拒）；③**buildRedirectUriFromBase——不适用**：桌面无 base URL 派生 redirect 的等价面（`oauth.redirectUri` 仅原样透传，无从 baseUrl 推导逻辑），无落点。
- **实施记录**：`oauth_provider.rs` 校验循环加 fragment 拒分支；`register_validate_revoke_roundtrip` 测试补向量：`https://example.com/cb#frag`、`https://example.com/cb?next=/h#` 拒 + `file:///etc/passwd`/`ftp://example.com/cb`/`data:text/html,x` 拒。
- **验收**：`cargo test --lib oauth_provider` 9 passed；全量 `cargo test --lib` **864 passed / 0 failed**；check 0 error 0 warning。
- **回归**：cargo test --lib ✅。/hash；④metadata.redirect_uris 非数组防御。
- **前置**：无。**先核查后改**：桌面校验面若已覆盖某条则记录跳过，禁重复实施。
- **验收**：新增单测（fragment 拒、非 http(s) 拒、子路径保留）；cargo test --lib 全绿。
- **回归**：cargo test --lib。

### T16.3 修订（并入 #1909 + #1908，卡内容增补，不单独立卡）
- **#1909 增补**：git 发布器允许**采用既有分支**（远端分支已存在且指向未知 commit 时不再一律拒，提供 adopt 语义）+ `branchExists` 错误独立拆分（前端据错误码区分提示）；GitMarketplace.tsx + gitTarget/publishers/git + locales `clientConfig.gitBranchExists` 等新键 ×10 语 + 集成测试。
- **#1908 增补**：①删 GitMarketplace 冗余 loading 文案；②**HTTP proxy 设置**——设置页新增 git 发布 HTTP 代理配置项（上游落 InstallMaintenanceSection，**桌面无此文件→落设置页对应安装/维护分区**；`SettingsContext.tsx` 为定制文件**手动合并**，禁 cp）+ settingsTypes 字段 + Rust 侧 proxy 配置存储与 `publishers/git` 等价面走代理（`services/proxy.ts` 桌面等价：代理解析纯函数）+ locales 2 键 ×10 语；③**附带（同 commit，桌面既有文件 1 行 UI 微修，独立于 git-marketplace 可先行）**——`frontend/src/pages/SkillsPage.tsx:683` 搜索 loading 去重：`{searching && (` → `{searching && !results && (`（已有结果时不再重复显示 loading 文案）。
- **注**：两增补均依赖 T16.3 主体（#1883）先行，随 T16.3 一并实施；i18n 键数在 T16.3 的 14 键基础上 +3（gitBranchExists + proxy 2 键）。

### 已覆盖核实（本轮，无需立卡）
- **#1906 组内服务器名与既有 alias 冲突拒**：桌面 `group_service.rs` update 层已有 duplicate exposed name（alias ?? name）校验（:211-230/:265-327），add_server_to_group_service 经 update() 生效，语义等价，**不立卡**。
- **#1915 后端半**：`validate_server_name` 经 `ends_with('.')` 已拒单点，**不立卡**（前端半入 T16.8②）。

### ⛔ 本轮不做（11 项，判例依据）
| # | commit | 判定 | 理由 |
|---|--------|------|------|
| 1 | 50f40da9 #1919 | ⛔ | tokenTruncation gpt-tokenizer special token——桌面 RAG 用模型自带 tokenizer（chunker.rs Embedder::tokenize_offsets），无 gpt-tokenizer 截断面 |
| 2 | a643c948 #1916 | ⛔ | cacheUtils npx/uvx spec 加固——桌面无 npm cache/`npm view` 面（runtime_env 仅做二进制解析） |
| 3 | 7364167e #1907 | ⛔ | registry limit 参数校验——桌面无 /registry 代理端点 |
| 4 | 7e31070e #1895 | ⛔ | openapi multipart base64 严格化 + header token 转义——桌面 openapi 面存在，但请求体构建（multipart + data-URI base64 解码）全在第三方 crate `rmcp-openapi 0.32.6` 内部（http_client.rs:702-742，桌面 call_tool 委托 tool.call），桌面不拥有该代码；与 #1902 同判例（库内部，随 T15.5 吸收/上游化） |
| 5 | 6100b1ef #1893 | ⛔ | CORS origin 严格化——上游为应用级中间件（server.ts app.use(cors)，管理 + MCP HTTP 端点全覆盖），放行策略 = `ALLOWED_ORIGINS` 环境变量白名单（精确匹配、无通配符）+ 同主机恒放行，无 Origin 头请求不受影响，**非管理端 UI 配置**；桌面 http_server **完全不发 Access-Control 头**（等价白名单为空的最严状态），无既有 CORS 功能可加固；若未来桌面需允许外部 Web 跨源调用，移植时须连同 #1893 严格校验一并吸收 |
| 6 | 46615a8b #1911 | ⛔ | db 滚动升级 legacy settings 保留——桌面单实例 SQLite，无多副本滚动升级域 |
| 7 | 50efc35a #1912 | ⛔ | .agents/skills Docker 升级冒烟——桌面无 Docker 发布面（§23 判例） |
| 8 | b442d0f5 #1910 | ⛔ | README 部署按钮/赞助徽标——文档域 |
| 9 | c39b72e4 #1914 | ❌ | CLI profile store——桌面无 CLI（既判例） |
| 10 | 31fb0f1b #1898 | ❌ | CLI `--` 分隔符解析——桌面无 CLI（既判例） |
| 11 | e8d8bbdb #1920 | ⛔ | vite 6.4.5→6.4.6 dev dep——桌面前端 vite 8.x 自有版本线，不跟 |

> **本地维护（2026-12-21）**：**增量十一核查（2026-12-21）**：上游 `97384033→7c1ee1cd` 23 commit 核查完毕——**新增批次 B16.5 共 4 卡**：T16.6 servers.json ×3（#1925/#1924/#1923，数据面可当场做）、T16.7 SSRF 补两段 IPv4 range（#1892）、T16.8 输入校验三合一（#1918/#1915前端半/#1905）、T16.9 OAuth redirect 校验对齐（#1894）；**T16.3 修订**并入 #1909（adopt 既有分支 + branchExists 拆分）与 #1908（删 loading 文案 + HTTP proxy 设置，SettingsContext 手动合并 + 附带 SkillsPage 搜索 loading 去重 1 行微修）；已覆盖核实 2 项（#1906、#1915 后端半）；⛔ 不做 11 项（上表）。**本轮 UI 盘点**：仅 #1909/#1908 触碰前端且均属 git-marketplace 域（GitMarketplace.tsx/InstallMaintenanceSection 桌面均无，随 T16.3 走）；唯一桌面既有文件改动 = SkillsPage 搜索 loading 去重 1 行（已入 T16.3 修订③附带，可先行）；**无 #1880/#1887 类全站 UI 改版**。**执行顺序：B14 十卡序不变 → T16.2 → T16.3（含修订）→ T16.5/T16.6/T16.7/T16.8/T16.9 小卡穿插（T16.6 可立即做）**。

---

# 批次 B16.6 —— 增量十二（2026-12-21 立项；上游 `7c1ee1cd → f3278a99`，2 commit）

> 基线：上游 `f3278a99`；桌面基线不变（Rust 841 passed / 0 warning、前端 146 files / 2839 tests、i18n 10 语 2778 键、servers.json 404 键）。两 commit 均属 **git-marketplace / marketplace 插件域**（#1929 git 市场体验加固、#1930 插件 OAuth 优先），依赖未实施的 T16.3/T15.9——**全部并入 T16.3 修订，不单独立卡**。无 servers.json 变更；**无独立 UI 改版**（前端改动全在桌面尚不存在的 GitMarketplace.tsx / GroupCard marketplace 区块 / CopyClientConfigDialog 安装段，随 T16.3/T15.9 组件一并落地）。

### T16.3 修订增补二（并入 #1929 + #1930，随 T16.3 一并实施）
- **#1929 增补（git 市场体验加固）**：①**错误码结构化**——gitMarketplaceController 各失败路径从裸状态码改为 `{success:false, code}` JSON（503 unavailable/marketplaceUrl/bearerAuthDisabled、422 invalidGitPath、413 limitExceeded、409 conflict、400 invalid）+ 500 记 logger.warn(reason)；前端 GitMarketplace `ERROR_KEYS` 映射 8 个 code → i18n 键（pluginNameHint/gitBranchExists/gitConflict/gitInvalid/gitMarketplaceUrl/gitBearerAuthDisabled/gitInvalidPath/gitLimitExceeded/gitUnavailable）。②**token 复用**——同仓库保存时 token 留空沿用已存加密 token（decryptCredentialValues 解密复用），换仓库才要求新 token；前端 token 输入 placeholder `gitTokenSaved`（"Saved — leave blank to keep"）+ 同仓库时非必填。③**adoptExisting 语义修正**——同仓库且分支未变（branchLinked，target.commit 存在）时显示 `gitBranchLinked` 提示（commit 前 8 位）而非 adopt 复选框；adopt 仅在连新仓库/新分支时出现。④**baseUrlConfigured 暴露**——installConfig 加 `baseUrlConfigured?: boolean`（未配置显式 URL 时 GroupCard marketplace 段 baseUrl 传空）+ 设置提示 `baseUrlInferredHint`。⑤**导入 Skills 默认 enabled**——hostedSkillCatalog 导入态默认开启。⑥**i18n 增量**：gitTokenSaved/gitBranchLinked/gitMarketplaceUrl/gitBearerAuthDisabled/gitInvalidPath/gitLimitExceeded/gitUnavailable/baseUrlInferredHint 8 键 ×10 语（并入 T16.3 的 i18n 预算，累计 14+3+8=25 键）。
- **#1930 增补（marketplace 插件 OAuth 优先）**：①`marketplaceBase.ts` 加纯函数 `usesMarketplaceOAuth(header, oauth)`——bearer 头名为 authorization 且 OAuth Server enabled 且 dynamicRegistration.enabled 且非 requiresAuthentication → true；②`pluginTokenHeader(config)`——命中时返回 undefined（**省略静态凭据头**，让客户端首次 401 自行发现 OAuth 注册），claude/codex 两插件面与 git 分发共用；③前端 GroupCard/CopyClientConfigDialog 透传 `oauth` 标志进 mcpClientSnippets（ClientSnippetTarget.marketplace.oauth?: boolean）；④i18n 1 键 ×10 语（并入预算，累计 26 键）。
- **桌面落点**：全部随 T16.3 主体（#1883）+ T15.9（#1882）实施；`SettingsContext.tsx` 定制文件手动合并（marketplaceOAuth/baseUrlConfigured 两字段）。

### ⛔ 本轮不做
- 无——两 commit 全部并入 T16.3 修订；无独立可做/不可做项。

> **本地维护（2026-12-21 午）**：**增量十二核查（2026-12-21）**：上游 `7c1ee1cd→f3278a99` 2 commit 核查完毕——均属 git-marketplace 域，**并入 T16.3 修订增补二**（#1929 错误码结构化 + token 复用 + adoptExisting 修正 + baseUrlConfigured + 导入 Skills 默认 enabled + 8 i18n 键；#1930 usesMarketplaceOAuth 纯函数 + pluginTokenHeader 省静态凭据 + 前端 oauth 透传 + 1 i18n 键）；无 servers.json 变更、无独立 UI 改版、无新立卡。**执行顺序不变：T16.3（含两次修订）在 T15.9 后连做**。**T15.9 + T16.3 已实施（2026-12-21 ✅，见各任务卡实施记录）——新基线：Rust 859 passed / 0 warning、前端 147 files / 2844 tests、i18n 10 语 2807 键、servers.json 404 键。剩余：T16.5、T16.7、T16.8、T16.9（T16.2 已于 2026-12-21 完成，基线数字不变）。**

> **本地维护（2026-12-21 晚）**：**B15/B16/B16.5 收口（2026-12-21）**：T16.2、T16.5、T16.7、T16.8、T16.9 五卡全部完成（见各任务卡实施记录）——**最终基线：Rust 864 passed / 0 failed / 0 warning（31 ignored）、前端 tsc 0 error + vitest 148 files / 2847 tests 全绿、i18n 10 语 2807 键、servers.json 404 键**。任务索引 16 卡全部 ✅/⛔ 收口，无未开始任务。待人工冒烟项见 MANUAL_SMOKE_CHECKLIST（T15.6 autofill、T15.7 日志徽标、T16.2 popover/danger 徽标/可见性短标签）。

---

# 用户直接指令任务记录（2026-12-20，非上游同步卡）

### U1 冒烟清单全量重写 —— ✅ 已完成（2026-12-20）
- **指令**：将需人工回归和冒烟的功能点与步骤全量记录到 MANUAL_SMOKE_CHECKLIST.md，历史功能详细步骤也要写完整（不只当前更新）。
- **实施记录**：`MANUAL_SMOKE_CHECKLIST.md` 全量重写为 14 区块全量版（环境准备/传输层/智能路由/安全审计/admin MCP/市场/技能/用户组/品牌/GraphQL/RAG/i18n/单点/技能历史 + 验收八项 + T15.1 Select 专项 §14）；基线数字更新 145 files / 2831 tests。
- **验收**：文档型，无代码改动。

### U2 GraphRAG 功能调研 —— ✅ 调研完成（2026-12-20）
- **指令**：全面调研在当前 RAG 基础上增加 GraphRAG 需要做的事（更新/改造点、功能点调整、工具变更、技术选型/框架选型/三方依赖选型），单独一个文档，格式同任务卡。
- **产出**：`doc/upstream-sync-26.12.2/GRAPHRAG_RESEARCH.md`（独立文档）。
- **核心结论**：框架以 LightRAG 语义为蓝本（增量插入 + 双层检索；MS GraphRAG 社区检测列二期）；图存储用 SQLite 表（rag_entities/rag_edges/rag_doc_entities）+ 递归 CTE（Kuzu 已归档、CozoDB 停滞均排除，SurrealDB 列二期备选）；实体抽取复用 smartRouting LLM Provider 配置（未配置时开关置灰）；**首期零新依赖**。
- **拆卡建议**：B17 批 T17.1–T17.5（存储层→抽取管线→编排接线→检索+工具面→前端列表式浏览），含预置冒烟 8 项。
- **待裁定**：调研文档 §5 五个开放问题（隐私成本提示、抽取限额常量、图谱重建、B17 执行时机——建议 B14/B15/B16 收口后再开）。**B17 未落册，待用户拍板后追加。**


---

# 附录：上游增量审计摘录（裁定依据，自查用）
# §22 增量八核查（2026-12-19 追加；上游 `2419c3e9→6255d1ec`，19 commit）

> 上游拉取后逐 commit 核查。桌面判定沿用既判例（D9 文档域 ⛔、CLI ❌、同前置缺失 ⛔）。**UI 改版专项**：#1880 共享 Select 全站替换（34 文件 −715/+1668，含 12 页面/组件）与 #1875 autofill 属 UI 面，须补上。

## 22.1 逐 commit 裁定

| # | commit | PR | 判定 | 说明 |
|---|--------|-----|------|------|
| 1 | 11869b62 | #1880 | **→ T15.1** | 新建 `ui/Select.tsx`（449 行 portal 下拉）+ `utils/selectHelpers.ts`（148 行纯函数）+ `index.css` `.hub-select-*`；34 文件替换原生 `<select>`（AddUserForm/EditUserForm/CapabilitySelection/FakeIpExceptionsSettings/GroupSkillsDelivery/GroupVisibilityFields/ResetBearerKeyDialog/ServerCard/SkillPublicationForm/ToolPolicyPanel/server-form×5/settings×6/DynamicForm/pages×6）；tests/frontend/select.test.ts 122 行。**全站 UI 改版，必须补** |
| 2 | c28e3d04 | #1864 | **→ T15.2** | code-mode 搜索/调用预算拆分（SettingsContext/settingsTypes/SmartRoutingSection/10 语 1 键）+ 沙箱暴露 tools.budget() |
| 3 | b6a0d5bd | #1865 | **→ T15.2** | tools.call throwOnError 选项（失败解析为 {ok:false,error} 而非 reject） |
| 4 | 127400f1 | #1867 | **→ T15.2** | 沙箱暴露 tools.describe（同 dispatch 路径，route scope/tool policies/hidden params 全生效） |
| 5 | 4b2a914d | #1874 | **→ T15.8** | 品牌上传校验：图片尺寸限制（validateDimensions per kind）+ DIB/ICO 解析防解压炸弹 + brandingController 30 行变更记录；桌面 T11.6 有对应面（branding_service/commands） |
| 6 | e2849a65 | #1870 | **→ T15.3** | admin get_logs 工具加可选 server 过滤参数（inputSchema + handler 15 行） |
| 7 | 6fb61c1a | #1868 | **→ T15.2** | 预算提升：timeoutMs 55s、maxToolCalls 50、maxConcurrentRuns 8 + 新增 maxInputBytes 配置；SmartRoutingSection/SettingsContext 12 行 |
| 8 | 6b472775 | #1866 | **→ T15.4** | smart routing meta-tool roster：`shouldAdvertiseServer` 纯函数——连接中或（on-demand 睡眠且无记录错误）才进「Available servers」名单；上次启动失败的 on-demand 不再广告（仍可 search/call 唤醒）。桌面 meta.rs 需对齐 |
| 9 | cc8e62b8 | #1863 | **→ T15.2** | tools.checkpoint(value)：失败时经 CodeSandboxErrorOptions.partial 带出最后检查点（部分结果保留） |
| 10 | 04626fe4 | #1861 | ❌ CLI 域 | --json 修复（桌面无 CLI） |
| 11 | c5853bf2 | #1854 | ⛔ 前置缺失 | form elicitation 按 tool call 转发（AsyncLocalStorage 上下文）；桌面 T11.3 判例——无 shared OAuth flow/pendingAuthorization 面，rmcp 2026-07-28 elicitation 上下文注入架构不同 |
| 12 | df9afce6 | #1875 | **拆分：→ T15.6 + 已做** | ①autofill（AddUserForm/EditUserForm/FormPrimitives PasswordInput/SmartRoutingSection 全 autoComplete）→ T15.6；②SkillPublicationForm 重构 143 行 + skillPublication.ts 新 3 纯函数（skillPublicationTone/feedbackKey）+ SkillsPage publish toast/点击遮罩关窗 + zh「管理发布→发布」——桌面 SkillPublicationForm 为自有实现（T3.7 定制），**发布面交互各自演化，整体移植=覆盖定制（禁）；autofill 部分单独摘取** |
| 13 | 4dadc7a6 | #1813 | ❌ 文档域 | tag naming conventions 文档（D9 判例） |
| 14 | 326d4d42 | #1821 | **→ T15.7** | 日志归属上游服务器（serverLogContext.ts AsyncLocalStorage 绑定 + mcpService 全埋点 617 行重排）+ GET /logs?server= 过滤（重复/空 key 拒绝）+ embeddingSyncScheduler 传递 |
| 15 | d227e30f | #1851 | **→ T15.10** | 现代上游 lists 缺省 ttlMs 时 5s 短窗内部新鲜度（listFreshness.ts + OMITTED_TTL_FALLBACK_MS=5000；ttlMs:0 仍立即过期）；桌面 T11.2 stdio 自愈面的缓存语义对齐 |
| 16 | 07052f15 | #1878 | **→ T15.5** | OpenAPI 二进制响应无损（#1877）：arraybuffer 采集 + Content-Type 分类 + image/audio/resource base64 blob MCP content blocks（openApiResponse.ts 新模块 1300 行含测试） |
| 17 | 6255d1ec | #1845 | **→ T15.5** | openapi form-style query 数组 explode=false 时 CSV 编码（其余默认 repeated names） |
| 18 | 27fbd9c1 | #1882 | **→ T15.9** | Claude Code 私有技能市场：groups 前缀路由（/plugins/claude/marketplace.json + :id/:digest.zip）+ snapshot/archive/formats/distributions 5 模块 + marketplaceBase + 前端 GroupCard marketplace 块 + CopyClientConfigDialog 安装段 + mcpClientSnippets isMarketplaceGroup/buildMarketplaceBlocks（UUID 正则 + bearer 门控）+ 10 语 5 键。前置：桌面有 group.skillsDelivery（T4.5 面）+ hosted skill 快照（skill_mcp_tools.rs listSkillSnapshots 等价）——**可做，工程量大（29 文件 +1028）** |
| 19 | bc5ad188 | #1879 | ❌ 文档域 | gh --attach 贡献文档 |

## 22.2 影响面汇总

- **UI 改版必须补**：T15.1（Select 全站）、T15.6（autofill）。
- **Rust 功能面**：T15.2（code-mode，桌面 graphql/code-mode 有执行层）、T15.3、T15.4、T15.5、T15.7、T15.8、T15.10。
- **大工程卡**：T15.9（技能市场分发，29 文件）。
- **不做**：#1861（CLI）、#1813/#1879（文档）、#1854（elicitation 前置缺失，同 T11.3 判例）。
- **#1875 发布面**：桌面 SkillPublicationForm 为 T3.7 定制实现，上游重构不整体移植；仅摘 autofill 与「发布成功/取消发布 toast」两个纯函数（skillPublicationTone/feedbackKey 可移植，属增量增强，随 T15.6 一并做）。

---
### T15.10 现代上游列表缺省 ttl 短窗新鲜度（#1851）⛔ 不适用（2026-12-21 核查结卡）
- **核查结论**：上游 5s 短窗（`OMITTED_TTL_FALLBACK_MS=5000`）**仅驱动上游列表的内部再验证复用**（`recordUpstreamList` + client 侧 TTL 轮询重取；diff 原文注释「Downstream freshness stays conservative… the bounded fallback **only** drives internal upstream revalidation」），下游广告语义不变。桌面**无 TTL 驱动的上游列表再验证面**：工具列表仅在连接/唤醒时拉取一次（`pool.rs:643` / `on_demand.rs:685`），缓存于 pool 直至重连，无按 TTL 重取的循环（grep 零命中）；`list_freshness` 唯一消费点是 rmcp_bridge 的下游 ttl_ms 广告（#1277 契约：上游未供正 TTL → 广告 0）。若将 fallback 落到 `record()`，会给无缓存提示的上游错误广告正 TTL——违反 #1851 自身语义与桌面 #1277 契约。**无落点，不实施**；若未来桌面引入上游列表 TTL 轮询面，随该面一并吸收（fallback 常量 + omitted 判定 + 显式 ttlMs:0 立即过期三态）。

> **本地维护（2026-12-19 晚，两项）**：①**市场双页头修复**（用户截图验收）——T6.2 三 tab 包装后 LegacyMarket 仍渲染自带页头（h1「市场」+ 副标题「本地安装 · 注册中心」+ 内部 2 tab），与外层包装（h1 + 3 tab 含 MCPHub Registry）叠成双页头；`MarketPage.tsx` LegacyMarket 加 `embedded?: boolean` prop（embedded=true 隐藏自带 Header + Tabs 块），外层包装嵌入处传 `embedded`，`serverName` 详情路径保持独立页自带页头（embedded=false）。验收：tsc 0 error；全量 vitest **144 files / 2820 tests 全绿**。②**远端 servers.json 合并**——git 远端他人新增 health-vietnam 条目（commit e1ae575，+101 行，根目录 servers.json 仍在远端布局）：内容与远端逐字节一致地并入 `src-tauri/runtimes/servers.json`（floo 块后、alphaosint 等本地 8 条目之前），最终 399 条 = staged 390 + 本地 8（schedurly/taskade/revenuescout/eventtia/a7s-analytics/improvado/testmu-embody/alphaosint）+ health-vietnam；共有键内容零差异（仅键集增删）。验收：JSON 解析通过（399 键）、`cargo test --lib market` 7 passed、marketInstallation **400 passed**、check 0 warning。**用户验收修复八项（2026-12-19 20:49）**：①skill 批量选择——ExportDialog 加「批量发布范围（可选）」（global checkbox + 分组多选，空选跳过；handleBulkPublish 逐技能 updateSkillSharing，visibility 按目标推导，共享字段保持现状）+「导出到 Agent」改「批量安装技能」（exportToAgent 键改值 + bulkInstall* 7 键）；②仪表盘「查看工具」按钮移到标题行右侧（Wrench 图标，原在 h1 下方）；③admin MCP 工具目录 i18n——tool_i18n.rs 加 `admin_tool_description(name, lang)`（27 工具中文译文表），`tool_to_json`（tools/list + admin_tools_docs 共源）按 current_tool_language 本地化，未知回退英文原文；④工具标签**变更即保存**（persistToolTags 乐观 UI + 失败回滚 lastSavedTagsRef），删除显式 ✓ 保存按钮（原「输入后不保存、再开不显示」根因：编辑仅 setState 未写库）；⑤zip 选择——i18n「Zip 压缩包→zip 文件」×10 语 + 文件对话框 filter 文案 "Zip archive"→"zip files"；⑥zip 归档导入同名改 ask（replace_existing=false + import_mode=ask）——与 scan 导入同走三选弹层，不再静默覆盖；ImportDialog 加 onConflict 回调接父层弹层；⑦**新建服务器选 graphql 崩溃根因修复**——ServerForm.tsx 774 行 `useUserGroupOptions()` 误写在 `navItems.map(...)` 回调内（每 tab 项调一次 hook，graphql 无 runtime tab → hook 数量随类型变化 → "Rendered fewer hooks than expected"）；删除 map 内重复调用，用顶部 87 行既有值；⑧**登录页 admin 账密闪现修复**——useState('admin') 初始值 + effect 异步清空导致 multiUser 开启时首帧闪现；改空初始 + effect 中 `!auth.loading` 才补填 admin（multiUser 保持空）。验收：tsc 0 error；全量 vitest **144 files / 2820 tests 全绿**；全量 `cargo test --lib` **828 passed / 0 failed**；cargo check 0 error 0 warning；i18n-check 10 语 PASS（**2772 键**）。**增量八（2026-12-19）**：上游 `2419c3e9→6255d1ec` 19 commit 核查完毕（§22）——**新增批次 B14 共 10 卡（T15.1–T15.10）**：T15.1 共享 Select 全站替换（#1880，34 文件 UI 改版）、T15.2 code-mode 五面（#1864/#1865/#1867/#1868/#1863）、T15.3 admin get_logs server 过滤（#1870）、T15.4 smart routing roster 纯函数（#1866）、T15.5 OpenAPI 二进制无损+explode=false（#1878/#1845）、T15.6 autofill + 发布 toast 纯函数（#1875 拆分，SkillPublicationForm 定制不整体移植）、T15.7 日志服务器归属+过滤（#1821）、T15.8 品牌上传校验（#1874）、T15.9 Claude Code 技能市场（#1882，29 文件大卡）、T15.10 缺省 ttl 短窗（#1851）；⛔ 不做 3 项：#1861 CLI 域、#1813/#1879 文档域、#1854 elicitation（同 T11.3 前置缺失判例）。**下一批：B14（T15.1 → T15.9）**。

---

# §23 增量九核查（2026-12-20；基线 6255d1ec → 2ebaa8db，7 commit）

> 上游 7 commit（#1883/#1884/#1885/#1886/#1887/#1890/#1891）逐 commit 裁定。范围核查口径同 §22：桌面功能域对齐（Node 后端域 → Rust/桌面等价面）、UI 改版逐文件盘点（桌面同文件存在即补）、docs/CLI/agents-skill 域不做。

## 23.1 逐 commit 裁定

| # | commit | 上游 PR | 裁定 | 理由（桌面视角） |
|---|--------|---------|------|------------------|
| 1 | 2ebaa8db | #1891 docs: guide bilingual release graphics | ⛔ 不做 | `.agents/skills/polish-release/SKILL.md` 发布流程技能文档，桌面无 `.agents/` 域 |
| 2 | 991f233d | #1890 test: verify-mcphub-image skill（Docker 冒烟） | ⛔ 不做 | Docker 镜像冒烟脚本域（`.agents/skills/` + probe.mjs），桌面为 Tauri 应用无 Docker 发布面 |
| 3 | 841dcf3b | **#1887 refactor: 简化分组卡片 + 统一仪表盘动作** | ✅ **做 → T16.2** | **UI 改版（12 文件）**：①新组件 `ui/VisibilityLabel.tsx`（shortLabel+title=longLabel，18 行）统一可见性徽标；②GroupCard 大改（-89 行 GroupRouteLines SVG 连线删除、cost 区改 popover 原生 `popover="auto"` + `useId`、ID 徽标改 title 悬浮、legacy visibility hint、删除钮统一 `hub-icon-btn sm danger`、`groups.noServers` 空态、configure 钮 ChevronDown→Settings2）；③CSS：`.hub-icon-btn.danger` 新增 + `.group-cost-popover`（position-area 翻转）+ `.group-route-lines` 删除 + route-node 减配；④Prompts/Resources/Users 三页 Edit→Edit3、Trash→Trash2、danger class 替代 inline style；⑤AccessSection/FormPrimitives/BearerKeysSection `hover:text-[var(--hub-err)]`→`danger`；⑥SkillPublicationForm 可见性短标签接 VisibilityLabel；⑦SkillsPage 卡片标题旁 VisibilityLabel（删本地 visibilityShortKey 函数）+ hub-tag 移除；⑧docs/agents/typescript-and-frontend.md 卡片设计规范段（桌面无此文档，规范精神随卡内设计要求落地）。桌面影响面全部命中：GroupCard/SkillsPage/PromptsPage/ResourcesPage/UsersPage/UserGroupsPanel/FormPrimitives/AccessSection/BearerKeysSection 同文件在，且 SkillsPage 桌面无可见性徽标（上游 T15.2#1887 顺带补——桌面 T3.7 定制差异，按「UI 改版必补」原则补齐） |
| 4 | 9a3cfe51 | **#1884 feat: servers.json + GetYouTubeTranscript** | ✅ **做 → T16.1（已当场完成）** | 注册表数据面（与 health-vietnam 同类）：`getyoutubetranscript` 条目 +52 行（http 型 https://getyoutubetranscript.com/api/mcp、is_official=true、2 examples、YouTube 域）。已并入 `src-tauri/runtimes/servers.json`（health-vietnam 块后），**400 键**。验收 `cargo test --lib market` 7 passed |
| 5 | d50a2f31 | #1886 docs: dashboard usability + PR screenshot 要求 | ⛔ 不做 | docs/agents 文档域（git-and-contribution + typescript-and-frontend），桌面无对应文档树 |
| 6 | 4f49302f | #1885 docs: polish-release 视觉媒体指南 | ⛔ 不做 | `.agents/skills/polish-release/` 发布技能文档域 |
| 7 | beb08c74 | **#1883 feat: Git 技能市场（Claude Code + Codex 导出/发布）** | ✅ **做 → T16.3** | 大卡（51 文件 +1526）：①后端——Group 实体 `pluginName` 列（varchar(48)，migration 0021）+ `marketplaceBase.ts` 纯函数（validPluginName Windows 保留名拒 / marketplacePluginName NFKD 派生 / conflictingPluginNames）+ `gitTarget.ts`（凭据加密存盘 git-marketplaces/<uuid>.json、revision 乐观锁、busy 去重）+ `publishers/git.ts`（validateTarget SSRF/分支正则、publishTree 只建分支不 checkout 远端文件）+ `distributions/git.ts`（buildGitMarketplace：`.git*` 路径拒、plugins/claude|codex 双面 + 双 marketplace.json + README）+ `formats/codex.ts` 新面 + metadata.ts 抽 pluginMetadata + groupController pluginName 更新（admin-only + 409 冲突）+ groupService deleteGroup removeTarget + claudeMarketplaceController 直接下载须目录内名字无歧义（conflictingPluginNames 404）+ 路由 5 条（marketplace.zip 导出 + git 读/存/发/删）；②前端——GitMarketplace.tsx（214 行：读/存/发/删 + revision 冲突 + gitUnchanged/gitPublished 通知）+ CopyClientConfigDialog PluginNameForm + git 导出 zip 下载 + mcpClientSnippets 扩展 + GroupCard pluginName prop + GroupsPage conflicts 徽标 + GroupContext updateGroup pluginName 字段；③i18n 14 键 ×10 语（clientConfig.git* 9 + pluginName/pluginNameHint/pluginRename + marketplaceButton 已有）。**桌面判定**：#1882（T15.9）尚是 Claude HTTP 市场单面且未实施，#1883 是其 Git 分发扩展（依赖 snapshot 构建面）→ **T16.3 硬前置 T15.9**，两卡连做 |

## 23.2 影响面汇总

- **UI 改版必须补**：T16.2（#1887，12 文件——含桌面 SkillsPage 补可见性徽标这一「桌面缺上游有」项）。
- **数据面已完成**：T16.1（#1884，servers.json 400 键，market 测试 7 passed 当场验收）。
- **大工程卡**：T16.3（#1883，51 文件 +1526，依赖 T15.9 未实施 → 排 B14 之后）。
- **不做**：#1891/#1885（.agents 发布技能文档域）、#1890（Docker 冒烟域）、#1886（docs/agents 域）——共 3 项全文档/工具域。
- **B14 未实施且 B15 不改依赖序**：B15 两张新卡均不阻塞 B14 十卡；T16.2 可与 T15.1 并行评估（不同文件集），T16.3 必须在 T15.9 落地后执行。


| # | commit | 上游 PR | 裁定 | 理由（桌面视角） |
|---|--------|---------|------|------------------|
| 1 | 2ebaa8db | #1891 docs: guide bilingual release graphics | ⛔ 不做 | `.agents/skills/polish-release/SKILL.md` 发布流程技能文档，桌面无 `.agents/` 域 |
| 2 | 991f233d | #1890 test: verify-mcphub-image skill（Docker 冒烟） | ⛔ 不做 | Docker 镜像冒烟脚本域（`.agents/skills/` + probe.mjs），桌面为 Tauri 应用无 Docker 发布面 |
| 3 | 841dcf3b | **#1887 refactor: 简化分组卡片 + 统一仪表盘动作** | ✅ **做 → T16.2** | **UI 改版（12 文件）**：①新组件 `ui/VisibilityLabel.tsx`（shortLabel+title=longLabel，18 行）统一可见性徽标；②GroupCard 大改（-89 行 GroupRouteLines SVG 连线删除、cost 区改 popover 原生 `popover="auto"` + `useId`、ID 徽标改 title 悬浮、legacy visibility hint、删除钮统一 `hub-icon-btn sm danger`、`groups.noServers` 空态、configure 钮 ChevronDown→Settings2）；③CSS：`.hub-icon-btn.danger` 新增 + `.group-cost-popover`（position-area 翻转）+ `.group-route-lines` 删除 + route-node 减配；④Prompts/Resources/Users 三页 Edit→Edit3、Trash→Trash2、danger class 替代 inline style；⑤AccessSection/FormPrimitives/BearerKeysSection `hover:text-[var(--hub-err)]`→`danger`；⑥SkillPublicationForm 可见性短标签接 VisibilityLabel；⑦SkillsPage 卡片标题旁 VisibilityLabel（删本地 visibilityShortKey 函数）+ hub-tag 移除；⑧docs/agents/typescript-and-frontend.md 卡片设计规范段（桌面无此文档，规范精神随卡内设计要求落地）。桌面影响面全部命中：GroupCard/SkillsPage/PromptsPage/ResourcesPage/UsersPage/UserGroupsPanel/FormPrimitives/AccessSection/BearerKeysSection 同文件在，且 SkillsPage 桌面无可见性徽标（上游 T15.2#1887 顺带补——桌面 T3.7 定制差异，按「UI 改版必补」原则补齐） |
| 4 | 9a3cfe51 | **#1884 feat: servers.json + GetYouTubeTranscript** | ✅ **做 → T16.1（已当场完成）** | 注册表数据面（与 health-vietnam 同类）：`getyoutubetranscript` 条目 +52 行（http 型 https://getyoutubetranscript.com/api/mcp、is_official=true、2 examples、YouTube 域）。已并入 `src-tauri/runtimes/servers.json`（health-vietnam 块后），**400 键**。验收 `cargo test --lib market` 7 passed |
| 5 | d50a2f31 | #1886 docs: dashboard usability + PR screenshot 要求 | ⛔ 不做 | docs/agents 文档域（git-and-contribution + typescript-and-frontend），桌面无对应文档树 |
| 6 | 4f49302f | #1885 docs: polish-release 视觉媒体指南 | ⛔ 不做 | `.agents/skills/polish-release/` 发布技能文档域 |
| 7 | beb08c74 | **#1883 feat: Git 技能市场（Claude Code + Codex 导出/发布）** | ✅ **做 → T16.3** | 大卡（51 文件 +1526）：①后端——Group 实体 `pluginName` 列（varchar(48)，migration 0021）+ `marketplaceBase.ts` 纯函数（validPluginName Windows 保留名拒 / marketplacePluginName NFKD 派生 / conflictingPluginNames）+ `gitTarget.ts`（凭据加密存盘 git-marketplaces/<uuid>.json、revision 乐观锁、busy 去重）+ `publishers/git.ts`（validateTarget SSRF/分支正则、publishTree 只建分支不 checkout 远端文件）+ `distributions/git.ts`（buildGitMarketplace：`.git*` 路径拒、plugins/claude|codex 双面 + 双 marketplace.json + README）+ `formats/codex.ts` 新面 + metadata.ts 抽 pluginMetadata + groupController pluginName 更新（admin-only + 409 冲突）+ groupService deleteGroup removeTarget + claudeMarketplaceController 直接下载须目录内名字无歧义（conflictingPluginNames 404）+ 路由 5 条（marketplace.zip 导出 + git 读/存/发/删）；②前端——GitMarketplace.tsx（214 行：读/存/发/删 + revision 冲突 + gitUnchanged/gitPublished 通知）+ CopyClientConfigDialog PluginNameForm + git 导出 zip 下载 + mcpClientSnippets 扩展 + GroupCard pluginName prop + GroupsPage conflicts 徽标 + GroupContext updateGroup pluginName 字段；③i18n 14 键 ×10 语（clientConfig.git* 9 + pluginName/pluginNameHint/pluginRename + marketplaceButton 已有）。**桌面判定**：#1882（T15.9）尚是 Claude HTTP 市场单面且未实施，#1883 是其 Git 分发扩展（依赖 snapshot 构建面）→ **T16.3 硬前置 T15.9**，两卡连做 |

## 23.2 影响面汇总

- **UI 改版必须补**：T16.2（#1887，12 文件——含桌面 SkillsPage 补可见性徽标这一「桌面缺上游有」项）。
- **数据面已完成**：T16.1（#1884，servers.json 400 键，market 测试 7 passed 当场验收）。
- **大工程卡**：T16.3（#1883，51 文件 +1526，依赖 T15.9 未实施 → 排 B14 之后）。
- **不做**：#1891/#1885（.agents 发布技能文档域）、#1890（Docker 冒烟域）、#1886（docs/agents 域）——共 3 项全文档/工具域。

## 增量十（§24，上游 97384033，7 commit → B16/T15.7 修订）

| # | commit | 上游 PR | 裁定 | 理由（桌面视角） |
|---|--------|---------|------|------------------|
| 1 | 97384033 | #1902 fix(openapi): UTF-16 错误响应误判二进制 | ⛔ 不做（随 T15.5 吸收） | 错误体分类逻辑在 `src/utils/openApiResponse.ts`——**上游 #1878（T15.5 前置同源）引入的文件**；桌面 OpenAPI 转换在 `rmcp-openapi` crate 内部（openapi_transport.rs 仅做 spec 下载/凭据头装配），桌面无自有错误体格式化面。T15.5 实施时若桌面该面存在则按 UTF-16 语义（先 fatal 解码再查 NUL，禁原始字节含 0 即判二进制）实现 |
| 2 | 38502632 | #1901 fix(stdio): PATH 未设时传字面 'undefined' | ✅ **已核实无需改** | 上游 `resolveStdioPath = expandEnvVars(process.env.PATH as string) || ''`——`process.env.PATH` 为 undefined 时 expandEnvVars 产出字面 "undefined"；桌面等价面 `rmcp_stdio_transport.rs:370` 用 `std::env::vars().collect()`（HashMap 直接继承，PATH 缺失时 merged_env 无 PATH 键→`unwrap_or("")` 空串），**无该缺陷**；桌面用户 env PATH 缺失分支走 `merged_env.get("PATH")` None→不插入，语义正确。单测向量（PATH unset → ''）随 T15.7 或后续卡自然覆盖 |
| 3 | 58fa6f84 | #1899 fix(db): withDbRetry 归一化 undefined/非法重试参数 | ⛔ 不做 | 桌面**无 withDbRetry 等价物**（实查 db/ 全目录 + services/：无通用 DB 重试工具，仅 mcp pool 连接重试 MAX_RETRIES=3 常量硬编码无用户可配参数）；上游 options 对象展开合并 NaN/Infinity 漏洞面不存在 |
| 4 | c1dc8b56 | #1897 fix(auth): 原型链 header 查找守卫 + 非有限 body limit 拒绝 | ⛔ 不做（部分已对齐） | ①原型链查找——JS 特有漏洞面（`headers[headerName]` 可命中 Object.prototype），桌面 `HeaderMap::get` 无原型链概念；②非有限 body limit——桌面 `parse_body_limit_value`（http_server.rs:155-172）**已内置** `!bytes.is_finite() || bytes < 0.0 || >= usize::MAX → None`（T5.x 实施时即对齐 #1711 语义），非有限值已拒绝；上游测试向量（'1e3'/10 mega/负数/超长数字）桌面实现同样返回 None，语义已对齐 |
| 5 | 2c48f901 | #1896 fix(credentials): 原型链查找守卫 + URL authority userinfo/反斜杠隔离 | ✅ **做 → T16.5** | 桌面凭据槽位替换面实查（pool.rs:77-215）：①`lookup(name)` 用 `values.iter().find(|(k,_)| k == name)`——Vec 精确匹配**无原型链风险**（等价已对齐）；②**但 URL authority 解析面缺失**：上游 validateCredentialTemplate 的 URL 槽位校验（userinfo `@` 段隔离 + `[^/?#\\]+` 拒反斜杠）桌面无对应——桌面 pool.rs 的 URL 替换靠 allowed 白名单 fail-closed（pool.rs:139-149），**保存期模板校验（桌面端「server_service.rs 无 validateCredentialTemplate」）缺 URL 槽位结构校验**：`https://{{url.slot}}.user@example.com/mcp` / `https://evil.com\a.{{url.slot}}.b/mcp` 这类把槽位走私进 userinfo/反斜杠路径的模板可保存并在运行时替换到错误位置。T16.5 补保存期 URL 模板校验（authority 解析 = userinfo 隔离 + 反斜杠拒 + 槽位必须落在 host/path 段） |
| 6 | d1dd0a1d | **#1900 feat: servers.json + Fax for Agents** | ✅ **做 → T16.4（已当场完成）** | 注册表数据面（同 #1884 判例）：`faxforagents` 条目 +61 行（http 型 https://mcp.faxforagents.com/mcp/?auth=required + npm 型 npx faxforagents-mcp、is_official=true、FAXFORAGENTS_API_KEY arguments、1 example）。已并入 `src-tauri/runtimes/servers.json`（getyoutubetranscript 块后），**401 键**。验收 `cargo test --lib market` 7 passed |
| 7 | 61275be9 | **#1876 feat(logs): 日志归属上游工具** | ✅ **做 → 并入 T15.7（卡已修订）** | 上游在 #1821 serverLogContext（T15.7 同源）基础上加工具归属：`toolName` 入 AsyncLocalStorage context（`withToolCallLogContext` + `attributeToolCallLogs` 调用解析后回填）+ stdio stderr 启发（`trackRunningTool`/`getRunningTool`——该连接上唯一运行工具才标注，多工具并发不猜）+ LogEntry.toolName 字段 + API 文档补充。**桌面 T15.7 卡尚未实施 → 直接把 #1876 并入卡内**（修订版见 B14 T15.7：app_log 加 tool_name 列 + 调用上下文显式传递 + stdio 唯一工具启发 + LogsPage 徽标）；#1876 的 docs/api-reference/logs.mdx 桌面无此文档树不做 |

## 24.2 影响面汇总

- **UI 改版**：本轮**无**（7 commit 前端 0 文件改动；#1876 前端影响仅 API 字段 + 文档，LogsPage 徽标随 T15.7 修订卡补）。
- **数据面已完成**：T16.4（#1900，servers.json 401 键，market 测试 7 passed 当场验收）。
- **新增小卡**：T16.5（#1896 URL 槽位模板保存期校验——userinfo/反斜杠走私拒）。
- **并入已有卡**：#1876 → T15.7（B14 卡修订，索引行同步改）。
- **已对齐无需动**：#1901（桌面 PATH 继承无 undefined 缺陷）、#1899（桌面无 withDbRetry）、#1897（桌面 body limit 已拒非有限值 + 无原型链面）。
- **随 T15.5 吸收**：#1902（rmcp-openapi 库内部，桌面无自有错误分类面）。
- **B14/B15 不变**：本轮裁定不改两批执行顺序；T16.5 为独立小卡可穿插。
