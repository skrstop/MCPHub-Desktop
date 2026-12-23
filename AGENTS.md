# MCPHub Desktop (Tauri) — Agent 开发文档（精简版）

> 供 AI Agent / 开发者续接工作的核心参考。原完整版备份 `AGENTS.md.bak` 已不在仓库中（历史细节以 git log 与 doc/ 为准），本文只保留架构、关键差异、MUST FOLLOW 规则与同步基线。

> ⚠️ **核心约束（MUST FOLLOW）**
> 1. **禁止修改 `mcphub-origin/` 下任何原始源文件**（git 子模块，仅作参考与 diff 来源）。
> 2. 所有修改只能在 `frontend/`、`src-tauri/`、`locales/` 内进行。
> 3. 较大修改后必须更新本文档记录。
> 4. 涉及大量未提交改动时**严禁 `git checkout/stash` 丢弃工作树**（vite sourcemap `sourcesContent` 是应急恢复源，见 §3.6 教训）。

---

## 1. 项目概览

### 1.1 原项目（mcphub-origin）

| 属性 | 值 |
| --- | --- |
| 包名 | `@samanhappy/mcphub` |
| 技术栈 | Express.js + TypeScript ESM + React/Vite + Tailwind CSS |
| 认证 | JWT + bcrypt + Better-Auth（OAuth/OIDC） |
| 数据存储 | JSON 文件（`mcp_settings.json`）或 PostgreSQL |
| i18n | react-i18next，翻译在 `locales/` |

### 1.2 桌面端（mcphub-desktop）

| 属性 | 值 |
| --- | --- |
| Tauri v2，Rust crate | `src-tauri/`，应用标识 `app.mcphub.desktop` |
| 前端 | `frontend/`（origin frontend 的有改造副本） |
| 数据存储 | SQLite（`$APPDATA/mcphub.db`，sqlx 0.8，bundled libsqlite3 无条件启用 FTS5） |
| 认证 | jsonwebtoken 9 + bcrypt 0.15 |
| 异步 | tokio 1 full；HTTP 客户端 reqwest（rmcp-openapi 侧 0.13、项目主 0.13，gix-transport 0.48 blocking 共存） |

### 1.3 目录结构（关键路径）

```
mcphub-desktop/
├── frontend/                    # origin 副本（有改造，见 §4.2 清单）
│   └── src/{pages, components/{layout,ui,icons}, utils/, contexts/, services/}
├── locales/                     # en/zh/es/fr/tr/vi（六语言扁平 JSON）
├── mcphub-origin/               # git 子模块，仅参考
├── src-tauri/
│   ├── tauri.conf.json / Cargo.toml
│   ├── migrations/              # 0001~0040 sql（供 sqlx::migrate! 兼容）
│   ├── runtimes/skill/install.json   # 已知 agent catalog（include_str! 编译进二进制）
│   └── src/
│       ├── lib.rs               # 插件注册、setup、invoke_handler
│       ├── auth/ models/ db/{mod,migration}.rs
│       ├── mcp/                 # client, stdio/sse/http/openapi transport, pool,
│       │                        # session_pool（per-session 隔离）, on_demand（按需启动）,
│       │                        # progress（下载进度/更新检测）
│       ├── services/            # mcp_manager, server/user/group/config/log/bearer_key/
│       │                        # http_server（内置 Axum HTTP）, runtime_env, fts_service,
│       │                        # settings_import, market_service …
│       ├── commands/            # 各 Tauri command 模块（auth/servers/groups/config/logs/
│       │                        # runtime/rag/market/registry/cloud/http_server/cost …）
│       └── rag/                 # service.rs（核心）, git.rs（Git 数据源）,
│                                # chunker.rs, vectordb.rs, extract/{pdf,office,image,text,ocr}.rs
├── servers.json                 # 本地 MCP 市场数据
└── doc/upgrade/{version}.md     # changelog（CI 取为 latest.json 的 notes）
```

### 1.4 数据流

```
React (frontend) ── isTauri() ? invoke() : fetch() ──▶ Tauri IPC
  ──▶ commands/（= 原 controllers） ──▶ services/
        ├─▶ db/（SQLite via sqlx）        ├─▶ mcp/（stdio/sse/http/openapi 连接池）
        └─▶ runtime_env/（Node/Python 版本隔离）
```

---

## 2. 开发环境与命令

```bash
# 前端
cd frontend && npm run dev        # 开发
cd frontend && npm run build      # 构建
npx tsc --noEmit                  # 类型检查（基线 0 错误，任何新增错误即失败）

# Rust（sparse 协议已配置在 src-tauri/.cargo/config.toml）
cd src-tauri && cargo check
cd src-tauri && cargo test --lib

# Tauri
npm run dev                       # 开发模式（frontend dev server + Tauri 窗口）
npm run build                     # 生产构建
```

关键规则：

- **sqlx**：只用 `sqlx::query()` 非宏 API（禁 `query!` 宏，需 DATABASE_URL）；迁移走 `db::migration`（见 §3.4.2），不用 `sqlx::migrate!()` 运行时。
- **cargo 源**：`src-tauri/.cargo/config.toml` 强制 sparse registry（`registry = "sparse+https://index.crates.io/"`，末尾斜杠必需）。
- **本地工具命名（桌面端规则，MUST，2026-12-12 用户裁定）**：对外暴露的本地工具**按功能域划分前缀**，不跟随上游 `mcphub_*` 命名——技能域 `skill_list`/`skill_get`/`skill_get_file`（`skill_mcp_tools.rs` `SKILL_TOOL_NAMES`）、知识库 `rag_*`、智能路由 meta 为保留名。`skill_*` 是本地技能面的保留前缀：桥接 `call_tool` 在成员工具解析**之前**拦截同名工具（`is_skill_tool_name`），成员服务器若暴露同名工具会被本地技能工具遮蔽，需并存时用服务器前缀消歧。**禁止**把 `skill_*` "纠正"回上游 `mcphub_*`。
- **性能回归测试教训（MUST）**：测试桩与生产实现的成本特征必须同量级（桩 tokenizer µs 级 vs 真实 BPE ms 级差 1000 倍时，"测试绿"对生产无证明力）。真实模型 bench 需 `CARGO_PROFILE_RELEASE_PANIC=unwind`。

---

## 3. 桌面端自定义功能（与 origin 的差异，同步时不可覆盖）

> 实现细节以 git log 与 doc/ 目录为准；本节保留接口/落点/关键不变量。

### 3.1 前端基础差异

- **IPC 层**：`utils/tauriClient.ts`（isTauri/mapRestToCommand/invokeMapped + REST→invoke 路由映射）；`utils/fetchInterceptor.ts` 在 Tauri 下把请求路由到 invoke；`services/configService.ts` 的 `getPublicConfig` 用 `apiGet`。
- **免登录**：`AuthContext` skipAuth 模式自动创建 guest admin（默认启用）；`AuthState.skipAuth` 字段供 SettingsPage 等判断。
- **ServerForm**：hub-* 样式；上游 3 分区布局（#1034/#1055）；隐藏 visibility（桌面全部公开，默认 public）；保留 OAuth2 完整配置；不镜像 cookieSession UI；stdio 专属「按需启动」checkbox + idle timeout 输入。
- **ServerCard**：隐藏可见性列；下载进度条、更新角标 +「更新到」菜单项、版本号小字（见 §3.5.1）。
- **Header/LoginPage/Sidebar**：GitHub 链接指向 `skrstop/mcphub-desktop`、移除文档按钮、admin 只读 + 默认密码提示、Logo 用 `/assets/logo.png`。
- **SettingsPage**：隐藏未实现模块（Smart Routing/OAuth Server/Better Auth 等）；RuntimeVersionManager（Node/Python 版本管理）；HTTP 端口设置（`exposeHttp`/`httpPort` 默认 23333）；免登录下隐藏「修改密码」、导出 JSON 直接用 Rust 返回的 pretty 字符串、「下载 JSON」走 `invoke('save_settings_json')` 原生对话框。
- **Dashboard/ActivityPage**：隐藏 SMART/Docs/用户列。
- **Splash**：`frontend/index.html` 内嵌 CSS 动画 + 内联 i18n 脚本（`navigator.language`）；`main.tsx` 挂载后 300ms 淡出移除；StrictMode 已禁用（桌面 dev 不需要，且曾引发 updater effect 双调用问题）。
- **满视口查看器约定**（上游 #1944 docs/agents「Full-height viewers」桌面镜像）：专用满高查看器（日志页 LogsPage）填满视口、内部滚动——页面根给确定高度（`h-[calc(100dvh-96px)]` = 48px 顶栏 + 24px 顶距 + 24px 底距），滚动区 `flex-1 min-h-0`，`-mb-10` 抵消 Content 包裹层 `pb-16`；**禁止**用硬编码 `calc(100vh - Npx)` 或固定 vh 封顶滚动区（偏移失准，死区随视口增高）。内容页（表格/表单/网格）保持自然流不拉伸。技能文件阅读桌面为 modal（`max-h-[90vh]` + `flex-1 overflow-y-auto`），已符合约定。验收方式：在多个窗口高度量测死区（视口高 − 卡片底边），不靠目测。

### 3.2 自动更新（Tauri updater）

- **签名密钥直接明文存仓库**（开源项目，不用 GitHub Secrets）：`src-tauri/updater/mcphub.key`（base64 编码）+ `.key.pub`；公钥复制到 `tauri.conf.json` 的 `plugins.updater.pubkey`。CI（release.yml）用 Python 解码 base64 并 **`.strip()` 尾部空白**后设 `TAURI_SIGNING_PRIVATE_KEY`；Windows runner 需 `PYTHONIOENCODING: utf-8`。
- **bundles 配置（MUST GET RIGHT）**：macOS 必须 `app,dmg`（仅 dmg 不生成 updater 产物）；Windows 必须含 `nsis` + `msi`（msi 依赖版本号中间位 ≤255——版本号方案必须用月份作中间位，见 §4.4）；Linux `deb,rpm` 不支持自动更新。
- **平台策略**：macOS/Windows 走 Tauri updater（`canAutoUpdate=true`）；Linux 回退 GitHub `latest.json` 版本号提示手动下载。
- **启动更新检查**：根级 `UpdateCheckContext`（不依赖登录态），检测到新版本自动弹「关于」+ 红点；已移除「忽略此版本」；effect 故意不加 run-once 守卫（StrictMode 相关历史坑，StrictMode 现已禁用）。
- **安装进度可视化**（AboutDialog）：`DownloadEvent` 流驱动 `installPhase`（downloading/installing/done/error）+ 下载百分比/速度（EMA）；安装阶段无百分比事件，用 indeterminate spinner。
- **release notes**：`Markdown.tsx`（react-markdown + remark-gfm）渲染 `latest.json` notes（= `doc/upgrade/{version}.md` 全文）。
- **changelog 格式规范（MUST FOLLOW）**：`doc/upgrade/{version}.md`，分节固定「新功能 → 修复 → 限制（可选）→ 基线同步（仅含 origin 同步时）」，面向用户、关键特性名加粗。

### 3.3 内置 HTTP 服务器与安全端点

- `services/http_server.rs`（Axum）：MCP Streamable HTTP（JSON-RPC）、Bearer Key 认证、`/mcp`、`/mcp/$smart`、`/mcp/{group}`、`/mcp/{server}`、`/rest/*`、`/health`、`/.well-known/oauth-protected-resource`。
- **OpenAPI 兼容端点（/api/*，2026-09-24）**：镜像 origin openApiController——`GET /api/openapi.json`、`/api/openapi/servers|stats`、`/api/{name}/openapi.json`、`GET|POST /api[/{name}]/tools/{server}/{tool}`；query 参数 origin 全量 parity（`title/description/version/serverUrl/includeDisabled/group/servers`）；简单参数走 GET query、复杂走 POST body；operationId 裸名 + 跨服务器同名冲突时 `{server}_{tool}` 消歧。桌面差异（有意）：bearer 鉴权更严格（`enableBearerAuth` 开启时 /api 全路由受控）、`.yaml` 返回 JSON、无限流、无 UI-only 工具过滤。Dashboard 有 OpenAPI 端点卡片。
- **安全语义**：禁用工具 gate（REST `/rest/*` 与 MCP JSON-RPC 路径同源，#1178 镜像）；活动日志记录客户端 IP（`source_ip`）；工具调用载荷 input/output/error_message 各截断 64KB。

### 3.4 Rust 后端关键机制

#### 3.4.1 免登录与鉴权

- `get_public_config` 返回 skipAuth/permissions；`require_admin`（config.rs）在 skipAuth 下直接放行（`is_skip_auth_enabled` 提为 `pub(crate)`）。（已修：`bearer_keys.rs` 的本地 `require_admin` 副本现含 skipAuth 放行，与 config 版一致。）
- `save_settings_json`：tauri-plugin-dialog 原生另存为 + 写盘；取消返回 `Err("cancelled")`，前端静默。
- Tauri webview 不支持 blob-URL 下载——下载类功能必须走原生对话框。

#### 3.4.2 DB 版本化迁移（MUST FOLLOW）

- `db/migration.rs`：`schema_version` 表 + `run_pending()` 幂等执行；兼容旧 `_sqlx_migrations`。当前 `TARGET_VERSION = 45`（v26 keepalive/passthrough、v27 builtin 唯一索引、v28 server pin、v29 全新装 bearer_keys token 形态修复、v30 servers.oauth + oauth_upstream_tokens、v31 OAuth Provider 三表、v32-v33 OAuth 战役后续迁移、v34 groups.instructions、v35 hidden_params、v36 protocolNegotiation、v37 capability_snapshots+fingerprint、v38 bearer_keys excluded_groups/excluded_servers（#1413）、v39 decision_history、v40 decision_history 复合排序索引、v41 decision model 列、v42 servers.tags、v43 cleanup_runs 表、v44 服务器 metadata 链接（repositoryUrl/documentationUrl，#1520）、v45 bearer_key_usage 表 + bearer 过期列（#1580）；另有 `repair_schema` 非版本门控自愈（v37 fingerprint 补列 / bearer-hash 残留回滚 + 会话内重跑 v38））。
- 新增迁移步骤：①递增 `TARGET_VERSION`；②新增 `migrate_v{N}`；③`apply_migration` 加 match 分支；④配套 `migrations/000N_xxx.sql`；⑤更新文档。
- 迁移前自动备份：有 pending 时 `VACUUM INTO` 生成 `mcphub.db.bak`（回滚：关应用 → .bak 覆盖 mcphub.db → 删 -wal/-shm → 重启）。
- 迁移保证 schema 完整后，service 层 SQL 直接引用全部列，**不需要运行时列检测**。

#### 3.4.3 Windows 打包与静默执行

- NSIS `installMode: "both"`（当前用户/所有用户）。
- 所有 `std::process::Command` / `tokio::process::Command` 在 Windows 加 `#[cfg(windows)] { c.creation_flags(0x0800_0000) }`（CREATE_NO_WINDOW）；需导入 `std::os::windows::process::CommandExt`（tokio 经 Deref 继承）。覆盖：stdio_transport、runtime_env、commands/runtime 全部子进程调用点。
- 捆绑运行时：Python/Node 动态取最新 LTS 的前一版本（网络失败回退内置保底列表）、uv 总是取最新版（releases/latest 重定向解析，兜底 0.13.7）（`scripts/download-runtimes.{sh,ps1}`）。

#### 3.4.4 SQLite 全文索引（FTS5，`fts_service.rs`）

- 7 张 FTS5 虚拟表 `fts_{servers,groups,rag_docs,skills,prompts,resources,app_log}`（`ref_id + zh + py + ini`）；分词 charabia（**严禁** `chinese-normalization-pinyin` feature）+ pinyin 0.10（`plain`）。
- 查询路由：CJK → zh 短语 OR；纯 ASCII → py/ini/zh 前缀 OR；token 转义 `"`→`""`；空/纯符号 → None。
- **一致性铁律**：源表写与 FTS 同步必须在**同一事务**（`*_tx` 版本函数）；`clear_logs` 曾因用 pool 版 clear_table 造成死锁（已删 pool 版，只剩 `clear_table_tx`）。
- 搜索：`search_ref_ids_weighted`（逐 token 命中数计数、稳定排序保留原生序 tiebreak）；FTS 零结果/空表/Err 一律降级 LIKE。命令层（如 `search_servers`）不得用按名重排覆盖 weighted 序。
- SQL 字符串经 OnceLock 缓存为 `&'static`，不得每次 `format!.leak()`（曾致真实内存泄漏）。

#### 3.4.5 其他后端机制

- **日志**：`app_logger::log_to_db` 是唯一收口（截断 4000 字符）；前端 `log_event` command 写 `[update]` 等前缀日志，日志页可按来源过滤。保留 15 天 + 定时（6h）/手动清理 + VACUUM。
- **上下文占用**：`get_server_costs`/`get_group_costs`（约 4 字符 = 1 token）。
- **stdio stderr**：`stderr_tail` 32KB 滚动缓存，连接失败拼进 error 便于排查；单行日志截断 2000 字符。

#### 3.4.6 RAG 模型下载体系（deploy.json downloadUrls，2026-10-13）

- **ready 判定（严格）**：size 目录（下载副本优先，否则 bundled）存在 **精确 `model.gguf`** 才算已下载；任意其他 `*.gguf` 名（如用户改名的 `model.gguf`）不算 → 只显示「下载」按钮。`detect_format`/`load_embedder`/`model_file_size` 全部收窄到 `model.gguf`。
- **downloadUrls**：deploy.json 对象 `{"源名":"地址"}`（serde_json Map = 字母序，首项为默认源，失败按序回退）；旧 `download.url` 机制已删除。
- **后台下载**：`mv::download_model(app, size, source)` spawn 后台任务立即返回（`source` 可选指定下载源名，缺省/未知=首项）；写 `model.gguf.downloadtemp`，成功后 rename `model.gguf`（防中断损坏）；进度存进程内存 `DOWNLOAD_STATE`（`rag_model_download_status` 查询，done 快照 10s 后过期）+ `rag://model-download` 事件；**取消 = 协作标志 + JoinHandle::abort 双保险**（连接停滞无 chunk 时也能立即停），abort 后由 cancel 线程清理临时文件并发 cancelled 事件。命令均 require_admin；tauriClient 映射 `/rag/download-status|download-cancel`。
- **下载源选择**：`RagModelInfo.downloadSources`（源名列表，默认源在前）暴露给前端；多源时点「下载」展开行内源选择弹层（默认源打标），单源直接下载。
- **bundle 打包**：deploy.json `bundle: true`（legacy `default: true` 兼容回退）才随安装包分发——**无 staging 目录**：`scripts/gen-model-resources.mjs` 扫描 deploy.json 生成 `src-tauri/tauri.models.json`（Tauri `--config` 合并片段，替换 `bundle.resources` 为「基础资源 + 全量 `deploy.json` glob + bundle 尺寸 `**` glob」），`npm run build` = `gen-model-resources.mjs && tauri build --config src-tauri/tauri.models.json`；非 bundle 尺寸只带 deploy.json（下拉可见、可下载；GGUF 自带 tokenizer 元数据，下载目录无需 aux 文件）。生成物已 gitignore。**CI 必须走 `npm run build` 唯一入口**（release.yml 用 `npm run build -- --target … --bundles …`，npm 把参数透传给脚本末尾的 tauri build；2026-11-05 修复：CI 曾直接 `npm run tauri build` 绕过裁剪，导致非 bundle 模型 gguf 全量打进安装包）。注意该步骤**不能**挪进 `beforeBuildCommand`——`--config` 在 tauri CLI 启动时读取，早于 before 钩子执行。
- **模型默认参数**：deploy.json `defaultScore`/`defaultWeightVector`/`defaultWeightKeyword`（默认 0/0.5/0.5）；`select_model` 切换模型时丢弃用户调参、重置为新模型默认值（`mv::model_defaults`）。
- **model_root 资源回退**：打包环境回退 `runtimes/rag/model/embedding` 资源目录（2026-11-12 起模型根下新增 `embedding` 分类层，下载目录同步为 `<app_data>/rag/models/embedding`，旧平铺下载目录自动迁移）（bundle 裁剪由 tauri.models.json 的 resources glob 控制，目录结构不变）。

### 3.5 MCP 连接机制（桌面端独有/镜像）

#### 3.5.1 stdio 包下载进度 / 更新检测 / 非阻塞连接

- 保存类命令（update/reload/reinstall/toggle）**后台 spawn 连接**，立即返回 `starting`，不被连接阻塞。
- `mcp/progress.rs`：`server://install-progress`（下载中/done/error，stderr 行匹配 + 300ms 节流）；`server://update-available`（**非定时巡检**；触发点：`pool::connect_server` 成功后、**on-demand 冷启动成功后**（2026-12-11 补，唤醒路径原本漏检）、手动入口 `check_stdio_updates`/`check_server_update`）。command 识别走 `package_manager_kind` 归一化（绝对路径、`.cmd/.exe/.ps1` shim、bunx→npx 均算 npx 族），**勿再用 `command == "npx"` 字面比较**。事件 payload 必须 `#[serde(rename_all="camelCase")]`（曾踩坑）。
- 更新检测对比**持久化的已安装包版本**（`config_json.packageVersions`），不用 serverInfo.version；每次成功检测结果另持久化到 `config_json.packageUpdateStates`，前端启动时经 `GET /servers/update-states`（`list_update_states`）**回放角标状态**（防启动自动连接抢在前端 listener 前 emit 丢事件）；registry 拉取失败会发带 `error` 字段的事件（前端 toast、**不清除角标**）；`mark_reinstalled` 防重装后重复提示。已记录版本可改 DB 模拟更新（详见 .bak §3.6.5）。
- 前端 `ServerInstallProgressContext` 监听两事件 + 启动回放（须在 `ToastProvider` 之内，检测失败 toast 用）；ServerCard 显示进度条/角标/菜单项；npx/uvx 判定统一走 `utils/packageManager.ts`。服务器页 header 的「stdio 更新检测」按钮是**单按钮双状态**：无待更新时点击跑批量检测；检测出 N 个 `hasUpdate`（且 `canManage`）后按钮变为「更新全部stdio(N)」（primary + Download 图标），点击 → ConfirmDialog 确认 → 逐个走 `handleServerReinstall`（复用单卡重装：清缓存+重连）。每个成功目标**立即 `dismissUpdate` 乐观清角标**（与单卡「更新到 X」一致），N 即时递减、按钮翻回检测态；`updatingNames` 在途名单保持按钮「更新中…（N）」禁用，防 apiPost 立即返回后重复触发，终态（重连检测 `hasUpdate=false`、connect error 进度、或 3 分钟兜底 timer）才释放。「更新全部stdio(N)」态右上角另有 **× 徽标**：点击忽略这批提示（`dismiss_update_states` 持久化清 `hasUpdate`，`servers.manage`）并翻回检测态，可重新检测；重检若仍有新版本会再次标出。

#### 3.5.2 per-session client 隔离（origin #985 镜像）

- `perSessionClient: true` 时仅 HTTP MCP `tools/call`（有 `mcp-session-id`）走 `mcp/session_pool.rs` 独立 client/进程；REST 与 Tauri 命令走共享 pool。DELETE session 时 `cleanup_session`。与 startOnDemand **互斥**（create/update 校验）。

#### 3.5.3 on-demand 按需启动（origin #1012 镜像）

- `startOnDemand: true`（仅 stdio）：启动插「睡眠」占位不连接；首调冷启动（`mcp/on_demand.rs`）；空闲超时（默认 5 分钟）自动关进程但保留工具缓存。自动重连循环跳过 on-demand。#1164 镜像：调用开始前 bump `last_used` + 重 arm idle timer。

#### 3.5.4 编辑服务器避免无谓重连（origin #1055 镜像）

- `update_server` 先 `has_connection_relevant_change` 比对（序列化 ServerConfig → 剔除 id/name/description → 60000 超时视为未设置 → strip nulls → 深比对；`enabled` 保留在比对内）；无连接相关变更仅持久化、保留实时连接。
- `proxy`（Proxychains4）已持久化（DB v20）作 round-trip，**运行时未消费**（未接 proxychains）。

### 3.6 RAG 功能族（桌面端独有，量大，此处为索引）

| 特性 | 关键落点 | 要点 |
| --- | --- | --- |
| MCP 文件工具（`rag_file_create`/`rag_file_update`） | `rag/service.rs`, http_server dispatch_mcp | create 用 `{docName}.{docType}` 命名、`content_path_for` 兼容多命名；update 对 symlink 只读 |
| 导入方式 symlink/copy + md5 更新检测 + 批量更新 | `DocMeta{method, original_path, md5, raw_ext}`（meta JSON，无 DB 迁移） | `classify_original` 兼容旧 meta；**META_LOCK 顺序锁**（锁序恒为 meta → runtime，严禁反向 ABBA）；`write_meta_atomic` tmp+rename；坏 meta skip 不拖垮列表 |
| 可提取格式双文件语义（md-仅缓存/直连源文件） | `raw_content_path_for`/`open_source_path_for`（service.rs） | PDF/Office/图片**不再强制 copy**——method 跟随用户选择；copy 落盘原始拷贝 `{id}{raw_ext}` + 提取缓存 `{id}.md`（仅分片/展示）；symlink 只有缓存。更新/重提取读内容源（symlink→original_path；copy→外部 original 优先、丢失回退归档拷贝）；「查看源文件」copy 打开归档拷贝（自包含）；`content_path_for` 可提取文档 {id}.md 缓存优先（否则解析到二进制）；reindex_all/MCP update_doc 的 symlink 可提取分支读缓存（外部 original 是二进制会被 text sniff 跳过/清空向量）；delete_doc symlink 也删 {id}.md 缓存；`raw_ext` 记录归档扩展防改名孤儿化 |
| 自动定时更新 + 文档/分片分页 | RagSettings{autoUpdateEnabled, interval(≥60s), docLoadChunkKb} | 自动 tick 与手动批量共用 `BATCH_UPDATE_RUNNING` CAS；空转放行条件含 added/removed；空转但有 lost 时发 `rag://docs-invalidated` 轻量刷新 |
| PDF/Office 提取 + 图片 OCR | `rag/extract/{pdf,office,image,text,ocr}.rs` | pdf_oxide + office_oxide；OCR 自研三平台（macOS Vision / Windows WinRT / Linux tesseract chi_sim+eng）；提取文档强制 `method=copy`；扫描件无文字层报 `EXTRACT_FAILED` |
| 树形虚拟滚动（2026-11-04） | `components/ui/RagDocTree.tsx`、`utils/ragTreeRows.ts`（+test） | 摊平纯函数层 `buildFlatRows`（可见行 = source/dir/doc/hint，稳定 key + 累计缩进 + 分类型估算行高）；组件内窗口虚拟化：绝对定位 + 前缀和偏移 + 二分找视口区间（overscan 6），行高按 key 实测缓存（layout effect 渲染后量一次，偏差>0.5px 才重算，收敛即停 + flatRows 变化时清理死 key）；滚动容器取最近可滚动祖先（Content 的 main.overflow-auto），document 捕获阶段监听 scroll（scroll 不冒泡）。行 JSX 与原实现逐字对齐（目录内直属文档在前/子目录在后、数据源分隔线由源块末行负责画）。**排序语义有单测钉死**（ragTreeRows.test.ts 10 用例） |
| 数据源统一 + Git 数据源 + 树形视图 | `rag/git.rs`（gix 0.73）、`RagDocTree.tsx` | 支持 https/http/SSH（含密码 askpass wrapper、BatchMode、setsid、stderr 过滤 wrapper）；凭证存 `<app_data>/rag/git-credentials.json` 0600（弃用 keyring——会弹授权框打断无人值守流程）；`canonicalize_url`（`.no_proxy()`，处理 http→https 重定向剥凭证）；数据源级同步（新增导入/删除移除，双重条件防误删）；删除后引用归零自动清 clone+凭证 |
| Git 失效提示 | `GitSourceError{url,branch,auth,message}` | auth=true → 引导重输账密；进度弹框仅在确有失败时显示 ⚠ |
| 文件排除 | `config_json.rag.excludedPaths`（目录条目前缀匹配） | 排除 ⇄ 勾选互斥；不阻断手动上传更新 |
| 数据源级手动更新/排除/别名 | `refresh_rag_source` / `preview_rag_source_update` / `set_rag_source_alias` | 树形数据源/目录行刷新按钮走批量同流程（确认框→进度弹框）；tauriClient 路由 `/rag/source-update` 分支须 `segs.length === 2` |
| 导入会话守卫 | `IMPORT_SESSION: AtomicBool` + `rag://import-cancel-requested` | 导入期间 git 刷新/自动 tick 全 defer；**关窗 = 取消剩余导入**（`CloseRequested` 请求取消，完成的文件保留） |
| 列表⟺向量一致性 | `vectordb.rs::count_rows` + `start()` 检查 | lancedb 空表但有已索引 meta → 判定向量丢失，重走 needs_reindex |
| **文档历史版本 + 文件夹化存储（2026-10-22）** | `rag/service.rs`（`doc_dir`/`meta_path_for`/`scan_doc_metas`/`migrate_files_layout`/`snapshot_history`/`prune_history`）、`commands/rag.rs` 4 命令、MCP 工具 ×4、`RagPage.tsx` HistoryDialog/DiffDialog | 布局：`files/{id}/`（meta.json + 内容 + raw + 缓存 + `history/v{n}.{json,ext}`）；`files_dir` 内置一次性幂等迁移（`LAYOUT_MIGRATED` 快速路径），三解析函数双轨（文件夹优先/平铺回退），`scan_doc_metas` 统一扫描（同 id 去重优先文件夹）；删除文档=整文件夹 remove_dir_all（symlink 外部原文件不动）。快照钩子三处覆写点（update_doc 补 version+1 / from_file / from_original←批量+自动 tick），覆写前 snapshot（同版本幂等）+ 惰性 prune（`history_retention` 默认 3 clamp 1-100，**改设置不删、下次更新才裁**）。Tauri 命令 `list/get/delete/diff_rag_doc_history`（delete 批量、部分成功语义）；MCP `rag_file_history_{versions,get,diff}` + `rag_file_diff`（两文档 id 对比）；diff=`similar` unified diff。前端：HistoryDialog（倒序/多选批量删/查看详情复用 ViewDialog 只读模式 onSaveTags Optional/行内对比+勾选 2 个对比）、DiffDialog（左右布局+上一处/下一处跳转，解析抽 `utils/diffParse.ts` 纯函数 100% 覆盖）；设置项滑条+tips（不实时生效）。测试：Rust `doc_history_tests` 15 个（抓出 HistoryRecord 缺 camelCase rename 真 bug）+ 前端 24 用例；lib 251 passed。计划/记录：`doc/rag_doc_history_plan_20261022.md` |
| 分片路由与防挂死 | `chunker.rs` | 路由：提取产物(md)→Markdown、`.md`→Markdown、代码→CodeSplitter、其余→Text；**无定长窗口、无降级、无外部格式化**（linthis 已撤回）。防挂死三件套：①`TokenChunkSizer` 快速否决（len > capacity×64）；②超长 chunk 安全阀硬切（`split_oversized_chunks`）；③CodeSplitter **AST 预分区**（>256KB 按最浅可分节点切分区，release 实测 mermaid.min.js 3.3MB 从数小时挂死 → 37s）。单条 `embed()` 与 `embed_batch` 均按 max_context 截断。**分片进度**：三策略全量上报 `on_progress`（Code=逐 AST 分区；Markdown/Text=逐 chunk 惰性扫描累计字符，`chunk_with_char_progress`，overlap 致字符和>total 用 min 封顶）→ `emit_chunking_progress` → `rag://upload-progress` 的 `chunkingDone/chunkingTotal`（RagPage「分片中…N%」+ ReindexDialog 分段处理条消费） |
| 嵌入性能 | `gguf.rs::embed_batch` 长度分桶 | 按长度排序分桶 forward（零语义变化），padding 浪费 6x→1.1x；`GIT_REFRESH_TTL_SECS=600` 防 git 刷新风暴 |
| 导入进度 UI | `ReindexDialog mode='import'`（统一重载框 UI） | 导入/单文档更新复用重载框设计（running/done 两阶段 + 三子条两行布局 + 大文件提示），仅文案不同（importDialogTitle/Lead/RowDocs/Running/DoneHint ×5 语言）；跳过确认阶段直接 running，父组件 `importFinished` 信号切 done；旧两条形浮层已删除；模型重载流程（reindexConfirm）由 switch/reload 模式自身负责，导入弹框以 `!reindexConfirm` 抑制避免双弹框 |
| 文件类型图标/查看 | `utils/fileIcon.tsx`、`FileTypeRenderer.tsx` | Markdown/代码高亮/纯文本按类型渲染；tree 渲染顺序 = 直属文件在前、子目录在后 |
| 前端勾选状态 | `RagPage.tsx` 统一 `applySelected` 入口 | **Set/Map state 必须不可变更新**（先 `new Set()` 复制再增删）——原地突变会被 React `Object.is` 吞掉更新（曾深挖钉死）；ref 同步 + 绝对写入双保险 |

**事故教训（MUST REMEMBER）**：曾因 `git checkout -- RagPage.tsx` 丢失 9 天未提交改动，靠 Vite sourcemap `sourcesContent` 恢复。大范围 JSX 重组应小步替换 + 每步 tsc 验证。

### 3.7 Skills / agents catalog

- `runtimes/skill/install.json`：65 条（对齐上游 vercel-labs/skills 77 agent，同路径合并复合名，含桌面自定义 `.agents/skills` 与 `.config/agents/skills`）。
- agents 列表持久化在 `config_json.skills.agents`，`list_agents` 仅在键缺失时回退 catalog——**catalog 变更需迁移回填**（migrate_v25 幂等追加缺失 id）。

### 3.8 Smart Routing 本地化移植（Phase 1-4，桌面端独有，2026-09-26）

> 复刻 origin Smart Routing 到本地模型栈（无 API provider/pgvector 依赖）。设计与五轮复核记录：`doc/smart_routing_port_plan_20260925.md`（§6 各 Phase 落地记录 + §10.4 复核表）。

- **mv 共享运行时**（`src/mv/`，Phase 2）：进程单例 GGUF 嵌入模型 + lancedb 连接，消费方注册制（`rag`/`smart`）——任一消费方开启即运行，全部关闭才 drop + mimalloc 归还。模型选择单写 `mv.model`（读取回退 `rag.model` 兼容存量）；`mv.device`（AUTO/GPU/CPU）经 `load_embedder_with_user_platform` 生效（env > user > deploy.json）。`rag::start/stop` 改为 mv 消费方化，`rag.indexedModel` 新键修复同维度换模型不重嵌缺口（reindex_all 完成后回写）。
- **smart_routing 模块**（`src/smart_routing/`，Phase 3）：lancedb `smart_tool` 表（每工具+每服务器一行，cosine）；toolSetHash **origin 逐参数复刻**（scrypt N=2048/r=8/p=1，上游描述免疫——`{name, inputSchema, description: null}` 归一形状）；skip-check 四条件（count+contentIds+hash+server 行）；生命周期钩子（connect→后台索引 / delete/rename/disable→清行 / update→re-save / boot→reindex_all）。混合检索 `merge_hits` 纯函数（vw+kw 加权、阈值、max_results；**不用** origin 动态阈值）。
- **$smart 端点**（Phase 4）：`/mcp/$smart(/{group})` 只暴露元工具 `search_tools`/`describe_tool`/`call_tool`（origin 逐字 description）；call 经共享 pool（on-demand 唤醒天然生效）；`/api/$smart/openapi.json` + `/search`、`/describe`、`/call` REST（bearer 鉴权）。`$smart` 范围 prompts/resources 返回空。RAG builtin server **入** smart 索引（桌面端行为，与 origin 不同——index.rs 对 builtin 保存 embeddings）。
- **前端**：设置页【模型和向量】卡片（真实维度 `RagStatus.embedDim`/`mvRunning`）+ Smart Routing 区块桌面化（检索设置滑条+权重联动、serverDescriptionMode、桌面隐藏 API provider/dbUrl/维度/MRL/嵌入前缀）+ Dashboard/AccessUrlDialog SMART 端点行 + SmartRoutingIndexPanel 经 tauriClient 映射接线。
- **相关度搜索对话框**（2026-11-11，`components/SmartSearchDialog.tsx` + `utils/smartSearchScope.ts`）：ServersPage 工具栏入口（`isTauri() && smartRoutingConfig.enabled` 门控），范围选择 all / `group:{id-or-name}` / `server:{name}`（deny-by-default——空/未知范围返回空集绝不静默降级全局，`resolve_search_scope` 纯函数单测钉死；禁用服务器不入范围列表）；对话框传 `threshold_override=Some(0.0)` 显示低于阈值匹配（人类浏览自行判断），`$smart` 元工具保持配置阈值——有意差异；空索引（toolRows=0）提示重建；Tauri 命令 `smart_routing_search`（require_admin）。
- **相关度搜索 UX 修复 + 仪表盘占用（2026-11-11 第三批）**：①SearchableSelect 下拉改 `position: fixed`（trigger rect 计算 + 向上翻转 + scroll/resize 捕获对齐）——逃出弹框 `overflow-y-auto` 裁剪（此前下拉被弹框边缘遮挡）；②相关度搜索弹框 `min-h-[480px]`；③智能路由设置弹框改 1 行 1 项布局（同 RAG 设置）；④`smart_routing_status` 新增 `metaToolsContextTokens`（根 scope meta 工具定义 JSON 字符数 ÷4 估算，enabled 才计算），Dashboard 智能路由开启时显示「智能路由上下文占用」Stat；⑤保底 LTS 列表补齐 10/10（动态拉取本就 10）；⑥uv 升级 0.13.7 且 download-runtimes 改为总是取最新版（releases/latest 重定向解析 tag，兜底 0.13.7）。
- **相关度搜索 UX 增强 + 中英文检索（2026-11-11 第二批）**：①范围选择器换 `SearchableSelect`（可搜索+分页，客户端过滤内存数据，`getOptionValue`/`selectedLabel` 泛化 props 向后兼容）；②搜索按钮统一 `hub-btn primary`；③新增 `SmartRoutingSettingsDialog`（向量/关键词权重联动 sum=1、最大返回数 clamp [1,200]、评分阈值，写 `config_json.smartRouting.*` 与 RAG 参数完全独立，保存失败不关框）；④**中英文检索**：`smart_routing/i18n_terms.rs`（~130 词对词典 + `expand_query_terms`：zh 子串匹配 / en 单词全词·短语子串，双向扩展 zh+en 独立词项，去重查询 token，上限 12 保护 merge_hits 配比）——仅关键词通道扩展（向量通道保留原查询，多语言嵌入模型自处理，混入翻译稀释 embedding）；⑤RAG 设置弹框标题「搜索设置」→「RAG设置」；⑥vite.config.ts `__dirname` → `import.meta.dirname`；⑦runtime fallback 列表更新至 2026-11 真实值 + download-runtimes 动态取 latest-1（Node nodejs.org/dist/index.json / Python endoflife.date，env 覆盖优先，网络失败回退硬编码 24.22.2/3.14）。测试：前端 144 passed（新增 dialog 5 + 范围过滤/陈旧选项 2），新代码三文件覆盖率 100%（stmts/branch/funcs/lines）；Rust smart 61 passed（i18n_terms +8）；tsc 0；cargo check 0 警。
- **Tauri 命令**：`smart_routing_status` / `smart_routing_reindex` / `smart_routing_performance`。
- **已知边界**：设备变更在模型下次启动时生效（与 UI 提示一致）；`replace_server` 非事务（失败自愈重建）；LIKE 通配符 %/_ 不转义（与 RAG keyword_search 一致）；12 项 RAG 冒烟 + MCP 客户端全链 E2E 待用户真机验证（清单在计划 §8.2）。

### 3.9 MCP 协议 2026-07-28 支持（策略模式新策略 + dispatcher 落点，桌面端独有，2026-09-26）

> 「现代（modern）」无状态修订版。规范核实来源：`modelcontextprotocol.io/specification/2026-07-28`（changelog / versioning / server/discover / patterns/subscriptions）。**类库评估结论**：桌面端下游 MCP 服务端（`http_server.rs` dispatch_mcp）为手写 JSON-RPC，无 rmcp 核心 SDK 可复用 → 按既有策略模式自实现。

- **策略**（`services/mcp_version.rs`）：新增 `V2026_07_28`（registry 第 5 个）。trait 新增 `is_stateless()` 钩子（默认 false，仅 2026 为 true）。capabilities：core tools/prompts/resources + **tasks 移入 `extensions["io.modelcontextprotocol/tasks"]`**（不再是核心 `tasks` 键）。`requires_version_header()` 返回 false——无 session 可约束，版本走每请求 `_meta`。
- **版本路由**（`http_server.rs::dispatch_mcp`）：请求 `params._meta["io.modelcontextprotocol/protocolVersion"]` 非空时——支持的版本（2026-07-28）路由到该策略（无状态，不查 session 策略表）；不支持的版本返回 **UnsupportedProtocolVersionError（-32022）**，`data` 带 `supported`/`requested`。legacy 客户端不会带该键，既有 session 路径零改动。
- **resultType 注入**：`jsonrpc_response_s(id, result, stateless)` 统一给无状态路径的**所有成功 result** 注入 `"resultType": "complete"`（幂等 `or_insert`）；dispatch_mcp 内全部成功响应改走 `ok()` 闭包。legacy 路径不注入。
- **`server/discover`**（规范强制）：返回 `supportedVersions`（全部注册版本）+ capabilities + `_meta["io.modelcontextprotocol/serverInfo"]`（MCPHub Desktop / CARGO_PKG_VERSION）+ `ttlMs: 3600000` + `cacheScope: "public"`（静态信息）。
- **CacheableResult**：`with_cache_hint()` 给 `tools/list` / `prompts/list` / `resources/list` / `resources/read` 成功结果加 `ttlMs: 30000` + `cacheScope: "private"`（内容随 bearer key/scope 变化；hub 不广播 listChanged，hint 偏保守）。
- **`subscriptions/listen`**（替代 GET server-push 流 + resources/subscribe）：最小实现——校验后先发 `notifications/subscriptions/acknowledged`（SSE `message` 事件，`_meta["io.modelcontextprotocol/subscriptionId"]` = 请求 id，honored filter 为空 `{}`——hub 未广播 listChanged、builtin 资源不变），随后流保持打开仅 25s keep-alive comment，客户端断开即结束。通知永不流动（能力未声明，合规退化实现）。
- **`ping`**：2026 已移除——无状态路径回 `-32601 Method not found`（legacy 保持空结果）。
- **initialize 兼容**：混合客户端仍可能发 initialize——`strategy_for` 正常协商出 2026 策略时正常回 capabilities/serverInfo，但**不 mint `mcp-session-id`**（无状态）。
- **语义边界**：无 session → `tools/call` 走共享 pool（perSessionClient 天然不适用）。
- **2026 扩展版 tasks（`io.modelcontextprotocol/tasks`，2026-09-27 补全）**：
  - **Server-directed 建任务**：2026 请求在 per-request `_meta["io.modelcontextprotocol/clientCapabilities"].extensions` 声明该扩展后，`tools/call` 一律返回 **CreateTaskResult（平铺**：`resultType:"task"` + `taskId/status/createdAt/lastUpdatedAt/ttlMs/pollIntervalMs`，ext-tasks v1 schema；⚠️ 须在 `ok()` 前预置 `resultType:"task"`，否则被 or_insert 默认 complete 覆盖——E2E 踩过）；未声明的 2026 客户端永不同步结果（规范：Never return a task to a client that did not declare support）。
  - **`tasks/get` 扩展形**：平铺 + `ttlMs`/`pollIntervalMs` 命名；终态 completed 内嵌 `result`（含 resultType:complete）、failed 内嵌 `error{code,message}`（`mcp_tasks::get_ext`）。
  - **`tasks/update`（新增）**：params 须带 `inputResponses`；hub 任务永不 input_required，按规范 ack 空 result + 忽略 payload；未知 id -32602。
  - **`tasks/cancel`**：2026 回空 result（cooperative ack）；2025-11 保持回 task 快照。
  - **代际门控**：2026 下 `tasks/result`/`tasks/list` → -32601（扩展重设计已删）；`tasks/update` 仅 2026（legacy -32601）。2025-11 核心版四方法完全不变。
- **十轮代码级复合复核（2026-09-28）**：R4 修复 NATIVE_PEERS 无界增长（Peer 无稳定 id，重连累积 clone——加 128 容量上限）；R9 全量回归 41/41（脚本补 json_response 解析兼容）。**新改进 `json_response=true`**：2026 modern 请求直接回 application/json（无 SSE keepalive 空帧），修复简化客户端（codemoss-ide）JSON.parse 崩溃；legacy 有状态会话仍 SSE（rmcp 硬编码），客户端须按 Content-Type 分流（规范要求）。详见测试报告 §12。
- **rmcp 迁移复核战役（第十~四十轮，2026-09-30~10-04，结果摘要）**：多轮独立代理逐行扫描 + E2E 矩阵（最终 24 套 1078/1078 全绿），累计修复 High/Medium/Low 数十项（stderr drain 失效、SEP-2243、scope 门控、on_demand 孤儿进程、chunker 深递归、skills 门控等），后期连续多轮零新发现收官。逐轮记录见 doc/review/ 与 doc/rmcp_review_*.md 归档。
- **OAuth 复核战役（第一~十七轮 + 基线同步复核 R18-R26，2026-10-08~10-12，结果摘要）**：累计修复 50+ 项（含 consent POST 绕过 scope、空白 scope 逃逸、clientTtl 误删、splitArgs 空引号、rag_file_delete BUS 孤儿行等），R25 正式收官（协议核心连续 8 轮零发现），75 套 E2E ~2000+ 断言全绿。逐轮记录见 doc/oauth_review_campaign_*.md 归档。
- **50 轮独立复核 + 分批复核批次（2026-09-28~09-30，结果摘要）**：全仓 commands/services/models/db/rag/mcp/前端逐行真读（约 3 万行），修复数十项真实缺陷（PATH 探测挂起、openapi 凭证未消费、zero_all_chunk_counts 裸写等），多套 E2E 套件沉淀。逐批记录见 git 历史与 doc/ 归档。
- **验证**：`cargo check --lib` 通过；`cargo test --lib mcp_version` 9 passed；tasks 扩展 E2E 12 项（A~I：CreateTaskResult 形状/轮询终态/update/cancel/未声明同步路径/删方法门控/2025-11 回归）+ 5 版本核心链路回归 12 项全过；详见 `doc/mcp_2026_protocol_e2e_test_report_20260927.md`。
- **2024 SSE 传输 + Bearer 矩阵补验（2026-09-27）**：2024-11-05 GET SSE 流 + /mcp/message POST 全链路 8/8（endpoint 事件 / 202 Accepted / message 推回 / 2024 形状剥离 / 真实 IP）；Bearer Key × 5 版本矩阵 19/19（负路径 401 ×4，正路径含 2025-06 版本头 400、2026 -32022、task-directed + 轮询透传全叠加）。详见测试报告 §5。

### 3.9.1 MCP 2026 剩余缺口全量补全（2026-09-27 第三轮）

> 用户要求「都要完整实现」→ 对 §3.9 盘点出的 A1~A4/B5~B9 全部落地（B8 任务持久化经用户裁定不做——任务内存态合理）。

- **A1 上游 modern 支持（`mcp/http_transport.rs`）**：connect 时先 POST `server/discover`（2026 `_meta`）探测——现代应答（resultType + supportedVersions）→ `modern=true` 无握手直连；legacy（-32601/400/形状不符）→ 原 2025-03-26 initialize 回退。modern 模式 `post_modern()`：每请求注入 `_meta`（protocolVersion/clientInfo/clientCapabilities），无 session-id，兼容 SSE 单响应。**tools/call 声明 tasks 扩展**并自适应上游多态结果：`resultType:"task"`（CreateTaskResult）自动 `tasks/get` 轮询到终态（10min 超时、pollIntervalMs 最小 200ms）解包 result/error；`input_required` 全形保留（见 A2）。stdio/sse 上游 transport 未 modern 化（stdio 探测需子进程交互协议改动，HTTP 是唯一 modern-relevant 上游形态；如上游以 stdio 实现 2026 可后续加）。
- **A2 MRTR 透传**：`ToolCallResult` 加 `raw_meta`（上游 `_meta` 原样，4 个 transport + smart_routing + rag 构造点补齐）；`parse_modern_result` 对 `input_required` 把 resultType/inputRequests 提升为 `_meta["io.modelcontextprotocol/{resultType,inputRequests}"]`；dispatch 下游侧检测后提升为响应顶层 `resultType:"input_required"` + `inputRequests`；下游重试的 `_meta["io.modelcontextprotocol/inputResponses"]` 经新 trait 方法 `call_tool_with_meta`（McpTransport/McpClient/pool 三层）转发上游。
- **A3 真实推送（`services/subscription_hub.rs` 新模块）**：订阅者注册表（ack filter + per-subscriber channel）；`subscriptions/listen` 改 channel 驱动（ack 后真实 SSE 推送 + 25s keep-alive）；`ServerCapabilities` 声明 `listChanged:true`（tools/prompts/resources）；变更点接线：prompt_service create/update/delete、resource_service（list-changed + per-URI updated）、server_service create/update/delete、server_tool_config upsert（tools）。**per-subscriber filter 严格过滤**（broadcast_filtered 按 opt-in 键投递；resource updated 按 URI 匹配）——单测覆盖（含「未请求类型必不到达」）。
- **A4 notifications/tasks**：任务终态时 `subscription_hub::notify_task_status`（仅 `taskIds` opt-in 的订阅者收到）。
- **B5 Mcp-Method/Mcp-Name 头**：2026 请求记录诊断日志（不 gate——老客户端合法缺省）。
- **B6 logLevel**：解析 `_meta["io.modelcontextprotocol/logLevel"]`（hub 无 notifications/message，仅诊断日志）。
- **B7 notifications/cancelled（`services/request_cancel.rs` 新模块）**：`notifications/cancelled` 登记 `(scope, requestId)`（scope=mcp-session-id 或 client_ip，10min GC）；dispatch wrapper 在响应前消费标记——被取消请求返回 202 空 body（结果与活动日志已产生但不再下发）。⚠️ 两个对称性坑（E2E 抓到）：①wrapper 与 inner 的 client_ip 推导必须逐字一致；②wrapper 的 session 绑定必须 `Option`（无 session 时 token=client_ip，与登记侧 `unwrap_or` 对称）。
- **B9 OTel trace**：`_meta` 的 traceparent/tracestate/baggage 提取，经 `call_tool_with_meta` 合入上游请求 `_meta`。
- **验证**：cargo check 0 警告；`cargo test --lib` 91 passed（+subscription_hub 1 / request_cancel 1；存量网络测试 canonicalize_upgrades_http_redirect 标 `#[ignore]`——git.haidaifu.net 当前不可达，环境性失败）；真机 E2E 用 Python mock 2026 modern 上游（discover/tools/call/task/MRTR/trace/cancel 全支持）验证：A1 探测连接 + 工具暴露 + 调用 + 任务自动轮询、A2 input_required 透传 + inputResponses 重试、B7 取消丢弃 + marker 消费、B9 trace 往返、B6 logLevel、legacy 四版本回归（ping/tools/call/tasks/result）——**16/16 全过**；测毕 mock/DB 行/enableSessionRebuild 全部还原。

### 3.9.4 rmcp 迁移实施：上游 stdio 切官方 rmcp client（2026-09-27，已完成）

> 完整测试报告：`doc/rmcp_migration_e2e_test_report_20260927.md`（22/22 下游 E2E + 上游场景矩阵 + Bearer 矩阵 + 回归修复记录）。

- **新文件 `mcp/rmcp_stdio_transport.rs`**（`RmcpStdioTransport`）：官方 rmcp client（`serve_client` + `Peer<RoleClient>`）跑协议层，桌面定制全保留——`runtime_env::resolve_command/env_overrides`、合并 env（PATH 优先级）、process_group(0)/CREATE_NO_WINDOW、stderr drain（下载进度事件/32KB tail/2000 字符行帽/300ms 节流，直接复用 `stdio_transport` 提为 `pub(crate)` 的 `looks_like_download_progress`/`parse_progress_pct`/`resolve_in_path`/`kill_process_tree`）、handshake 失败拼 stderr tail、`serverInfo.version` 捕获（走 `peer_info()`）。断连：先 `kill_process_tree(pid)`（npx wrapper 树）再 `service.cancel()`。
- **MRTR 原生化**：`Peer::call_tool` 内建 input_required→inputResponses 重试（替代手写）；`CallToolRequestParams.meta` 承接 `_meta` 透传。tools/list 经 `Peer::list_tools` + rmcp `Tool` → 自有 `Tool` 转换（annotations/output_schema 经 serde）。
- **`pool.rs::build_client` stdio 分支切到 `RmcpStdioTransport`**；HTTP/SSE/OpenAPI 分支**未动**（A1 modern 探测 + post_modern + tasks 轮询为深度定制；rmcp client streamable-http 被 initialize 握手绑定，对 2026 modern 上游反而退化——后续单独评估）。
- **rmcp features 扩为**：`["server","client","macros","transport-streamable-http-server","transport-child-process"]`；新增 `tower = "0.5"`。
- **🔴 测试抓出并修复的真实回归（Bearer 绕过）**：rmcp service 直挂后绕过旧 dispatch 的逐请求认证——`enableBearerAuth` 开启时 initialize 无 token 仍 200。修复：`/mcp` 路由组 `Router::merge` + `layer(axum::middleware::from_fn(mcp_bearer_middleware))`（复用 `check_bearer_auth`/`build_oauth_401`，401 语义与旧实现一致，覆盖 initialize/ping/notifications 全部方法）。修复后矩阵：无 token 401 / 有效 token 协商+102 工具 / 错误 token 401。
- **验证**：`cargo check` 0 错 0 警；`cargo test --lib` 91 passed；真机 playwright（npx）/codegraph（本地二进制）两台 stdio 服务器连接+调用+版本捕获+更新检查全通（日志 `(rmcp stdio)` 标记）；Bearer/分组/单服务器/$smart/RAG-builtin 场景矩阵全过；`enableBearerAuth` 测毕还原关闭。

### 3.9.3 rmcp 迁移实施：下游 `/mcp` 全切官方 SDK（2026-09-27，已完成）

> 用户拍板「按官方进度走，废弃旧版实现，不再负重前行」。官方 rmcp 说明确认 legacy HTTP+SSE 是有意不支持的支持面决策；本机 DB 流量实查（23 条 legacy-sse 记录全为测试客户端，零真实外部流量）支撑放弃 2024 双端点。

#### 已落地

- **依赖**：`Cargo.toml` 加 `rmcp = { version = "3.4", features = ["server", "macros", "transport-streamable-http-server"] }` + `http = "1"`。
- **新文件 `services/rmcp_bridge.rs`**（`HubBridge`，~470 行）：`ServerHandler` 实现桥接 MCP pool——
  - `get_info`：capabilities 声明 tools/prompts/resources；`supported_protocol_versions` 返回 `ProtocolVersion::KNOWN_VERSIONS`（全 5 版本，协商 POC 已验证精确回显）。
  - `list_tools`：scope 过滤（复用 `mcp_scope_server_filters`，提为 `pub(crate)`）+ Bearer 过滤（复用 `get_allowed_servers`/`check_bearer_auth`）+ 组 allow-list + disabled 跳过 + 多服务时 `{server}{nameSeparator}{tool}` 前缀 + RAG builtin + $smart meta tools（smart_route_search/describe/call 三分支）——与旧 dispatch `tools/list` 语义逐条对齐；wire JSON → rmcp `Tool`（builder：`Tool::new_with_raw` + `with_raw_output_schema`/`with_annotations`；struct non-exhaustive 禁字面量）。
  - `call_tool`：smart meta 拦截 → `resolve_target`（前缀剥离 + bare name fallback，镜像 dispatch 解析）→ RAG builtin 走 `call_builtin_tool` → disabled 检查 → perSessionClient（`mcp-session-id` 头）走 `session_pool::call_tool_isolated` → 其余 `pool::call_tool_with_meta`（`_meta` 透传上游，MRTR inputResponses/OTel 保留）。
  - **MRTR 原生映射**：上游 `_meta` 的 `resultType: "input_required"` → `CallToolResponse::InputRequired(InputRequiredResult::new(input_requests, request_state))`（rmcp 的 MRTR enum 与我们 A2 实现同构，`model::mrtr` 是私有模块但类型经 `model::*` re-export）。
  - **scope 动态解析**：不按路径每挂一个实例（scope 是通配路由），handler 内从 `context.extensions.get::<http::request::Parts>()` 读 `uri.path()` 剥 `/mcp` 前缀——P3 POC 验证的通道。
- **路由切换**（`http_server.rs::build_router`）：`/mcp` 与 `/mcp/{*path}` 改 `route_service(..., rmcp_service())`（`StreamableHttpService::new(|| Ok(HubBridge::new()), LocalSessionManager, Default::default())`，`legacy_session_mode=true` 默认）；`get`/`post` 两条 handler 挂载与 `/mcp/message`（2024 双端点 POST 端点）删除。
- **旧实现并存**：`dispatch_mcp` 全家桶（~1700 行）暂留文件内未删，文件顶部临时 `#![allow(dead_code)]` 注明 TEMP 注释——cleanup 阶段统一删除，回退窗口保留。

#### rmcp 3.4.1 实现细节踩坑（编译期逐条排掉）

- `ErrorData::new(code, message, data)` 的 message 是 `impl Into<Cow<'static, str>>`——`impl Into<String>` 泛型不传递，helper 收 `String`。
- `ListToolsResult` 等分页结果是宏生成的穷举 struct（含 `result_type/meta/next_cursor/ttl_ms/cache_scope`），用 `ListToolsResult::with_all_items(tools)` 构造。
- `CallToolResult` non-exhaustive：`CallToolResult::default()` + 字段赋值（或 `success(content)` builder）。
- `RequestMetaObject(pub MetaObject(pub JsonObject))` 双层 newtype：`m.0 .0` 拿 `JsonObject`。
- `CallToolRequestParams.arguments: Option<JsonObject>`（Map 非 Value）；`name: Cow<str>`。
- `#[tool_handler]`/`#[tool_router]` 未用——HubBridge 全手写覆写（动态工具不适用宏静态注册）。

#### 验证（全部通过）

- `cargo check` **0 错 0 警**（并存期 TEMP allow 后）；`cargo test --lib` **91 passed / 0 failed / 4 ignored**。
- 真机 E2E（`/tmp/rmcp_e2e.py`，留痕 `/tmp/rmcp_e2e_transcript.txt`）：**22/22**——
  - P0 共存（/health、/servers 原样可达）
  - P1 版本协商：2024-11-05 / 2025-03-26 / 2025-06-18 / 2025-11-25 initialize **精确回显**；未知版本 fallback 2025-11-25
  - P2 2026 modern：`server/discover` 返回全 5 版本
  - P3 全会话：session mint → notifications/initialized 202 → tools/list 聚合（102 工具、playwright 前缀、inputSchema 全带）→ tools/call **真实调用 playwright**（isError:false）→ 未知工具 -32602 → ping `{}` → DELETE 后复用 404
  - P4 2024 双端点退役：无 session GET → 400；`/mcp/message` → 422（不再有 endpoint 行为）
  - P5 2026 modern tools/call：`resultType: "complete"` 真实返回
  - P6 GET session SSE server-push 流：200 + `text/event-stream`
- **前端/既有客户端无感**：URL、认证头、scope 路径、协议版本协商行为全部不变。

#### 下一步（未做）

- 上游 transport 切 rmcp client（stdio → `transport-child-process`；http → `transport-streamable-http-client-reqwest`）；A1 modern 探测保留做回退；`sse_transport` 评估退役。
- cleanup：**已执行**（见 §3.9.5，`mcp_version.rs` 因 mcp_tasks 依赖保留）。

### 3.9.5 清理：旧 dispatch 全家桶退役（2026-09-27，已完成）

> 前提：§3.9.3/§3.9.4 全量迁移 + gap 补齐（prompts/resources/tasks/MRTR 字段/subscriptions）验证通过后，用户授权「在确保所有功能都迁移完毕的情况下，可以清理」。

#### 已删除

| 目标 | 处置 | 说明 |
| --- | --- | --- |
| `http_server.rs` dispatch 全家桶（~1220 行） | 删 | `dispatch_mcp`/`dispatch_mcp_inner`、`mcp_root_post/scope_post/message_post/root_get/scope_get/root_delete/scope_delete`、`MessageQuery`、`log_mcp_request`——全部仅旧路由引用 |
| `http_server.rs` 旧会话态 | 删 | `StrategyMap`/`SESSION_STRATEGY`/`strategy_for_session`/`remember_strategy`/`forget_strategy` + `ChannelMap`/`SSE_CHANNELS`/`sse_channels`/`register_sse_channel`/`sse_channel_for`/`drop_sse_channel`/`new_session_id`（2024 双端点 + 每会话策略机制的载体） |
| `http_server.rs` dead helpers | 删 | `jsonrpc_response`/`jsonrpc_error`/`jsonrpc_response_s`/`with_cache_hint`/`unsupported_protocol_version_error`/`extract_session_id`/`mcp_scope_servers`；TEMP `#![allow(dead_code)]` 头一并移除 |
| `mcp_tasks.rs::create_tool_task` + `snapshot_ext` | 删 | 仅旧 dispatch 调用；strategy 参数依赖随之消失；`TaskStatus::Completed` 保留（get_ext 终态分类仍读）加 `#[allow(dead_code)]` 注记 |
| `mcp/stdio_transport.rs` 旧本体（~500 行） | 删 | 文件 649→131 行，**仅保留 4 个 `pub(crate)` helpers**（`resolve_in_path`/`kill_process_tree`/`parse_progress_pct`/`looks_like_download_progress`）——被 `rmcp_stdio_transport.rs` 复用 |
| `services/request_cancel.rs` 整模块 | 删 | `notifications/cancelled` 结果级取消是旧 dispatch 的 wrapper 语义；rmcp 协议层原生处理（会话关闭时 in-flight 调用随 session 终止） |

#### 保留（评估后不动）

- `mcp_version.rs`：清理时一度保留（误判 mcp_tasks 依赖），**复查确认依赖已随 `create_tool_task` 删除而消失 → 整文件删除** + `mod.rs` 注销（`cargo test --lib` 82 passed——另 9 个测试为 mcp_version 单测随文件删除，合理减员）。
- `subscription_hub.rs` **保留**：`server_service`/`prompt_service`/`server_tool_config_service` 变更通知仍在用 `notify_*`；rmcp 原生 `notifications/*/list_changed` 接线**已补齐**（见下）。

**清理后补充：rmcp 原生 list_changed 通知接线（2026-09-27）**——`rmcp_bridge.rs` capabilities 加 `enable_tool_list_changed/prompts/resources` 三个声明；`NATIVE_PEERS` 注册表（`on_initialized` 记 `Peer<RoleServer>` handle，`fan_out_native_list_changed` 逐 peer 发原生通知、失败剪枝）+ `spawn_native_notify(kind)` 公开钩子；`subscription_hub` 三个 `notify_*_list_changed` 变更点同时驱动 ①2026 `subscriptions/listen` 自定义流 ②2025 标准客户端原生通知。验证：lib 内 in-process 集成测试（duplex 真握手 + 三类 fan-out 各收 1 次）通过，`cargo test --lib` 91 passed。测试坑：`Notify::notify_one` 许可不累积（3 连发丢 2 唤醒），断言改轮询计数器。
- `mcp::http_transport`/`sse_transport`/`openapi_transport`：上游 HTTP/SSE/OpenAPI 未 rmcp 化（A1 modern 探测定制保留）。

#### 清理后回归（全过）

- `cargo check` 0 错 0 警；`cargo test --lib` **90 passed / 0 failed**（-1：request_cancel 单测随模块删除）。
- tauri dev 重建后：E2E 22/22（`/tmp/rmcp_e2e_post_clean.txt`）；prompts/list / resources/list / tasks/list / 未知方法 -32601 全过；bearer-off initialize+tools/list（102 工具）；stdio 真机（playwright/codegraph 子进程存活 + 工具列表）。

### 3.9.6 rmcp 迁移收尾：StreamableHttp 上游切官方 client + 全量回归（2026-09-27，已完成）

> 测试报告：`doc/rmcp_migration_e2e_test_report_20260927.md`（§8 清理回归 / §9 原生通知 / §10 HTTP client / §11 全量 41 用例）。

- **新文件 `mcp/rmcp_http_transport.rs`**（`RmcpHttpTransport`，~420 行）：`ClientLifecycleMode::Auto{preferred_versions, legacy_version}`（discover 探测 10s 超时自动降级 legacy initialize）+ `RequestMetaObject`/MRTR 双路径（`call_tool` 原生重试 or `call_tool_once` 透传 inputResponses）+ tasks 轮询（`TaskPayload` match + `Task.poll_interval_ms`，`get_task`/TaskPayload 轮询至终态）+ `StreamableHttpClientTransportConfig`（`auth_header`/`custom_headers`/`allow_stateless`；#[non_exhaustive] 用 `::with_uri()` 后改字段）。
- **`pool.rs::build_client` StreamableHttp 分支切 `RmcpHttpTransport`**；SSE 分支保留手写 `SseTransport`（用户决策：rmcp 有意不提供 legacy client transport，SSE 上游客户端仍有用）+ 补 `raw_meta` 透传对齐 http/stdio；`http_transport.rs`（22KB 旧手写实现）删除（无引用）。
- **Cargo**：rmcp 加 `transport-streamable-http-client-reqwest`；reqwest 统一 0.13.5（rustls-native-certs→rustls 改名）。
- **原生 list_changed 通知**：`rmcp_bridge.rs` `NATIVE_PEERS` 注册表（on_initialized 记 Peer）+ `spawn_native_notify`；`subscription_hub` 三个 `notify_*_list_changed` 双路驱动（2026 subscriptions/listen 自定义流 + 2025 原生通知，失败剪枝）。
- **`mcp_version.rs` 删除**（依赖随 create_tool_task 消失）。
- **全量回归发现并修复 2 个真实问题**：①2026 discover capabilities 缺 tasks 扩展声明 → `get_info` 补 `ExtensionCapabilities`；②SEP-2549 CacheableResult（ttlMs/cacheScope）泄露到 legacy 会话 → `is_2026_session()` 版本门控三处 list handler。
- **验证**：`cargo check` 0 警；`cargo test --lib` 82 passed；全量协议回归 `/tmp/rmcp_full_regress.py` **41/41**（四版本 × 公网 IP 真实调用 + discover + scope + RAG builtin + 退役端点 + 错误路径）；Bearer 矩阵 5/5（测毕还原关闭）；rmcp 行为差异记录（2026 initialize 降级协商 / path-local 会话 / Mcp-Name 必头且 latin-1 限制中文工具名）。

### 3.9.2 官方 rmcp SDK 替换可行性 POC（2026-09-27，已验证）

> 用户方向：**两侧都用 rmcp**——上游连接用 rmcp client，下游 `/mcp` 接入点挂官方 rmcp server（`StreamableHttpService`），不影响 `/rest`、`/api`、`/health` 等其他接入点。POC 在 `/tmp/rmcp-poc`（rmcp 3.4.1，vendor 全依赖源码），全部实测通过。

#### 实测结论（curl 真机验证，非纸面分析）

| 验证点 | 结果 | 说明 |
| --- | --- | --- |
| P1 共存挂载 | ✅ | `route_service("/mcp", StreamableHttpService::new(...))` 直接嵌进自有 axum Router；`/health`、`/rest/test/call` 原样可达，互不影响 |
| P2 legacy 协商 | ✅ | `supported_protocol_versions()` 返回 `ProtocolVersion::KNOWN_VERSIONS` 后：2024-11-05/2025-06-18 请求**精确回显**同版本；未知版本 fallback 2025-11-25（规范行为） |
| P2 2026-07-28 initialize | ⚠️ 设计如此 | `negotiate_protocol_version` 把 ≥2026-07-28 视为 modern——**不走 initialize 协商**，fallback 返回 2025-11-25。modern 客户端走 `server/discover`（与我们 A1 上游探测逻辑同构） |
| P2 2026 modern 全链路 | ✅ | `server/discover` → `resultType:"complete"` + `supportedVersions` 全 5 版本 + `ttlMs/cacheScope`（CacheableResult 原生）+ `_meta.serverInfo`；`tools/call` → `resultType:"complete"`。**请求头要求**：`MCP-Protocol-Version: 2026-07-28` + `Mcp-Method: <method>`（+ `Mcp-Name` for tools/call）+ body `_meta` 内 `io.modelcontextprotocol/protocolVersion` + `clientCapabilities`——逐层报错提示（-32602 → -32020 逐步引导），与我们 B5 头记录/B 系列 _meta 路由语义一致 |
| P3 scope 注入 | ✅ | 手写 `call_tool`（`#[tool_handler]` 检测到手写实现即不生成默认）内 `context.extensions.get::<http::request::Parts>()` 拿到请求 path/headers → 可从路径派生 scope（`/mcp/group/...` vs `/mcp`），POC 已在响应里回注 scope 验证 |
| P4 2024-11-05 双端点 | ❌ 不支持 | 无 session 的 `GET /mcp`（2024 纯 SSE 客户端建流方式）→ **400 "Session ID is required"**。rmcp 支持 2025-03+ 的 GET server-push 流（legacy_session_mode）但不支持 2024 的 `endpoint` 事件 + `/mcp/message` 双端点 |

#### rmcp 3.4.1 关键 API（实测踩坑记录）

- `ProtocolVersion::LATEST = V_2025_11_25`（**不是 2026**）；`KNOWN_VERSIONS` 全 5 版本；`known_up_to(&max) -> Cow`。
- `ServerHandler::get_info` 返回 `ServerConfig`（=`InitializeResult` 别名；`ServerInfo` 同名别名已 **deprecated**）。构造：`ServerConfig::new(caps).with_server_info(Implementation::new(name, ver))`——struct 均 non-exhaustive，禁字面量。
- `supported_protocol_versions(&self) -> Cow<'static, [ProtocolVersion]>`（**带 &self**，不是关联函数）。
- `CallToolResponse` 是 **MRTR enum**（Complete/InputRequired/Task，对应我们 A2 实现）；tool 方法返回值经 `From<CallToolResult>` 包装。`Content` 改名 **`ContentBlock`**（`model::ContentBlock::text(...)`）。
- `#[tool_router]` 在 impl 块生成**关联函数** `fn tool_router() -> ToolRouter<Self>`（非字段方法）；`#[tool_handler]` 仅在无手写 `call_tool` 时生成默认实现（`has_method` 检测）。
- `StreamableHttpService::new(service_factory, session_manager, config)`：session_manager 是 `Arc<M>` 但 M 传 `LocalSessionManager` 本体（trait 只对本体实现，**不**对 `Arc<LocalSessionManager>`）；`StreamableHttpServerConfig::default()` 即 legacy_session_mode=true。
- tool 参数 `Parameters<T>`，T 需 `schemars::JsonSchema`（schemars 1 + http 1 依赖要显式加）。

#### 对迁移设计的直接结论（2026-09-27 更新：官方说明 + 流量证据已确认）

1. **下游 `/mcp` 换 rmcp 可行**：四版本（2025-03/06/11 + 2026 modern）rmcp 原生覆盖，行为与我们手写实现语义一致（含 MRTR/resultType/CacheableResult/discover）。
2. **2024-11-05 双端点无需保留双轨**（两项证据）：
   - **官方立场**（crates.io/crates/rmcp 说明）：legacy HTTP+SSE 是**有意不提供的支持面决策**（"deliberately not supported"），已被 2025-03-26 Streamable HTTP 取代；官方替代方案=新代码用 Streamable HTTP，或对 legacy 服务器前置 Streamable HTTP 代理。rmcp 不打算重新加入旧传输。
   - **流量证据**（本机 DB 实查）：`app_log` 中全部 `transport=legacy-sse` 连接记录（23 条）均来自测试客户端（e2e-suite / sse-e2e / 单字符探针 t/1、d/1），**无任何真实外部客户端**使用 2024 双端点形态。
   - 结论：下游全切 rmcp；手写 dispatch 中的 2024 双端点（endpoint 事件 + /mcp/message）随迁移退役。若未来真出现 legacy 客户端，再按官方建议加薄代理层。
3. **上游方向同理**：rmcp client 连不上仅支持 2024 双端点的上游 MCP 服务器——现有 `sse_transport` 保留即等价于官方建议的"支持 Streamable HTTP 的代理"兼容层；若确认上游池无此类服务器也可一并退役。
4. **scope 路由**：P3 证明 context 可拿 path；每-scope 工具集动态聚合需在 `call_tool` 内按 path 查询动态工具表（rmcp 的 ToolRouter 是静态注册，动态工具需手写 `list_tools`/`call_tool` 桥接到 pool——与我们现有 dispatch 聚合逻辑对接，而非逐工具注册）。
5. **上游 client 替换**：rmcp client（transport-child-process/transport-streamable-http-client-reqwest）可替换 stdio/http transport；A1 modern 探测逻辑可保留做回退。

---

- **复核第十一轮（2026-09-30，R108-R157，结果摘要）**：修复 16 项（meta 工具绕过 bearer allow-list、REST listing 泄漏/门控缺失、smart_route_call 无超时、导出丢连接字段等 H×1 M×8 L×7），18 套 635/635 全绿。详见 `doc/review/rmcp_review_r108_r157_20260930.md`。

### 3.10 OAuth（v1.1.1004，2026-10-08）

> 计划与 spike 结论：`doc/oauth_plan_20261008.md`。登录 SSO 明确不做（本地单用户）。

- **A. 服务器级 OAuth（上游客户端，`services/oauth_upstream.rs` ~800 行）**：直接采用 rmcp 3.4.1 `auth` feature（`AuthorizationManager`：挑战式发现 RFC 9728 → CIMD/预注册/RFC7591 注册三级 → PKCE S256）。桌面驱动层：临时 loopback 监听（RFC 8252，**AbortOnDropHandle 必须存结构体字段——函数局部 guard 在 bind() 返回即 drop，回调端口秒死**）、`FlowDriver::State/Session` 双模式（静态手填端点必须走 `AuthorizationSession::new` 直建——`OAuthState::start_authorization` 无条件重新发现、丢弃 preset metadata）、FLOWS 注册表只存 cancel Notify（完成 task 持有 flow 所有权，重启 flow 不偷条目）、`MCPHUB_OAUTH_NO_BROWSER=1` 测试钩子。LegacyEndpointFallback（从 base URL 合成 /authorize）→ `NoOauthSupport` 拒绝；`allowInsecureTokenEndpoint` 门控对发现+手填双路径生效。`build_client` 改 async，三 HTTP 传输分支注入 Authorization（用户手填头优先）。命令 `oauth_connect/oauth_disconnect/get_server_oauth_status`（require_admin）+ `server://oauth-connected/error` 事件 + tauriClient 3 路由映射 + StatusDot/ServerCard 接入。DB **v30**（servers.oauth 列 + oauth_upstream_tokens 表）。
- **B. OAuth Provider（`services/oauth_provider.rs` + http_server /oauth/* 路由）**：`oauthServer.enabled` 配置门控（关=404）。端点：`/.well-known/oauth-authorization-server`（issuer=Host 头）、`POST /oauth/register`（RFC 7591，redirect scheme 白名单 http loopback/https）、`GET|POST /oauth/authorize`（自包含 consent HTML，Approve 302 带 code+state；Deny → access_denied）、`POST /oauth/token`（authorization_code PKCE 强制 + refresh 轮换）。**token/secret 只存 SHA-256 hash**（区别于 bearer 明文存量债）；授权码 60s 单次使用（先删后验）。DB **v31**（oauth_clients/oauth_tokens/oauth_codes 三表 + fresh-DB 单测）。
- **双轨鉴权**：`check_bearer_auth` 改 oauth-first——OAuth access token 命中 → 合成 BearerKey（scope `mcp:all`=无限制；否则服务器/组名映射 allowed_servers，组名展开）**零改动复用既有门控全链**（组 gate/pin/$smart 过滤）；name=`oauth:{client}` 落活动日志。均未命中 401（WWW-Authenticate 带 resource_metadata）。`.well-known/oauth-protected-resource` enabled 时 authorization_servers 指向自身。
- **前端**：SettingsPage OAuth Server 区块解除隐藏（桌面提示依赖 exposeHttp）+ **启用联动**：OAuth Server 开关打开时自动开启 exposeHttp（外部客户端要能到达 /oauth/*，避免「开了 provider 但 HTTP 服务关着」的静默不可用）+ 已注册客户端列表/撤销（`list_oauth_clients/revoke_oauth_client` 命令 + tauriClient 映射 GET/DELETE /oauth-clients）+ locales ×4（9 键）。
- **测试**：lib 115 passed（+provider 单测：PKCE RFC7636 附录 B 向量、注册/撤销/token 生命周期、配置默认值；flow E2E：mock AS + mock 上游 + 浏览器重定向链模拟跑通 discovery→注册→PKCE→token 全链）；新套件 `oauth_provider_e2e.py` 35/35（负路径：disabled 404×3、坏 redirect scheme、deny、未注册 redirect、缺 nonce、PKCE 重放、refresh 轮换 + 重放吊销、revoke 401）。**54 套 E2E 全绿零回归**；cargo check 0 错 0 警；tsc 0 错；build ✓。
- **OAuth 复核轮（2026-10-08 晚，独立 code-review 代理 + 亲核）**：修复 3 项——①[H] redirect_uri 白名单**前缀匹配**（`http://localhost.evil.com` 可注册）→ `url::Url` 精确 host 校验（loopback= localhost/127.0.0.1/::1 允许 http，其余强制 https）+ CRLF/反斜杠拒收；②[M] consent 表单无 CSRF（任意网页可跨站 POST approve 直取授权码）→ 一次性 nonce（内存 Map，5min TTL，GET 渲染 POST 必验）；③[M] refresh 重放无检测（旧 token 轮换后可静默重放，BCP 违规）→ 轮换改 `refresh_used` 标记制（1h 保留 + cleanup_expired 清理），重放检测 → **整族吊销**（含 successor access，E2E N7b 钉死）+ 轮换时同步删同族旧 access；④[M] `oauth_authorize_submit` 误用 `validate_client(None)` → secret 客户端永远无法同意授权 → 改 find_client + revoked 检查（authorize 端点不做 client 认证，OAuth 语义）；⑤ cleanup_expired 接入 6h 日志清理循环（原为死代码）。**游客模式确认**：`require_admin` 在 skipAuth 下放行系全仓统一设计——游客模式可操作全部 OAuth 命令（本地单用户工具语义）。

### 3.12 决策支持 / 决策模型（2026-11-12）

> 测试报告：`doc/decision_support_report_20261112.md`。决策运行时（Julia-1 结构化决策输出）前置工作见 commit 8b84c9c（模型运行时机制详见 §3.4.6）。

- **DB v39+v40**：`decision_history` 表（12 列 + created_at DESC 索引；v40 补 (created_at DESC, id DESC) 复合索引——单列索引无法满足 id tiebreak，每页查询/行数 prune 全表 temp B-tree 排序）；TARGET_VERSION 38→40。
- **`services/decision_service.rs`（新）**：`DECISION_ACTIVE` AtomicBool（启动 `sync_enabled_flag` 回填 `decision.enabled`）；模型缓存（tokio Mutex 按 size 键，**缓存键含 (mtime,len) 指纹**——下载完成无需显式失效，stat-before-lock + open-after-lock + 原子 rename = 永不服务陈旧权重）；`decide_and_record`（决策+历史落库，历史写失败不拖垮决策）；历史 list/get/clear/cleanup（15 天保留 + **HISTORY_MAX_ROWS=100_000 行数 prune**，挂 lib.rs 6h 清理循环，失败记 warn）；`builtin_decision_tools()` + `parse_decision_tool_args`（2-20/非空/64k 单字段+128k 总量 cap；校验失败带 `[invalid params] ` 哨兵，bridge 映射 -32602）。
- **命令**：`commands/decision.rs` 12 条（11 条 require_admin：status/set_enabled/list_models/select_model/download_model/download_status/download_cancel/decide/history_list/history_get/history_clear；`decision_tools` 无门控恒返目录）。
- **模型管理 kind 化**：`mv/models.rs` `ModelKind {Embedding, Decision}`——`*_kind` 变体（root/download_root/list/resolve/download/ensure_ready），旧签名保留为 embedding 包装；决策布局 `decision/<family>/<size>/`（julia/1 + deploy.json bundle:true）；下载进度结构加 `kind` 字段，`download_status_kind`/`cancel_download_kind` 跨 kind 消歧（单槽状态共享）；决策选择 `decision.model` 独立于 `mv.model`；**决策运行设备 `decision.device`（2026-11-16，auto/gpu/cpu 默认 auto）**——决策与嵌入是**两份独立资源实例**（DECISION_MODEL 缓存 vs mv 消费方注册制），设备设置互不影响；优先级 `DECISION_GGUF_DEVICE` env > `decision.device` > AUTO（GPU-first CPU 回退，复用 mv `pick_device`——macOS Metal / Linux&Windows CPU）；设备写入触发 `invalidate_model_cache`（热生效，下次 decide 重载，无需重启）；权重经 dequantize 加载、GPU 可用；`pick_default_size` 纯函数。`gen-model-resources.mjs` 扫描双 kind 目录。**`valid_model_size_name()` 路径穿越门控**（`:` + 22 Windows 保留名 + 尾点/尾空格）接入 3 个解析器（解析器对非法名返回 Ok(None)——启动回退默认而非硬失败）；下载 tail 同步 std::fs unlink 进单锁临界区（tokio::fs 在 blocking pool 排队，abort 后任意时刻执行）；cancel 路径不 unlink；Arc::ptr_eq 所有权门控。
- **MCP 工具**：`decision_decide` 挂 builtin `mcphub-desktop`（`builtin_tools()` 追加 + `call_builtin_tool` 顶部 decision 分支）；**可见性门控统一 `builtin_server_active()`**（= RAG 开 || 决策开）——替换 pool/rmcp_bridge/http_server×4/smart meta×3 共 9 处 RAG-only 门控（决策开+RAG 关时 $smart/HTTP/REST 全面可达）；**builtin 索引写入统一 `sync_builtin_index()`（`BUILTIN_INDEX_SYNC_LOCK` 静态 tokio Mutex）**——RAG/决策 toggle + smart reindex builtin 段三写入点串行化（锁序恒 SYNC→EMBED_WRITE_LOCK）。
- **前端**：`DecisionPage.tsx`（**标题旁决策开关 + 状态文字 + 「查看工具」按钮（镜像 RagPage header 布局，按钮恒可用——决策未开启也能查看工具）** + 历史倒序 + 详情弹框 + 清空，isTauri 门控；**前缀重取分页 mergeHistoryPage 纯函数**（prev+页内去重+稳定排序）+ loadError/retry + Escape topmost-first + mounted guards；**Beta 标签 + ToolsDialog**（`decision_tools` 命令无门控、恒返回工具目录））；决策模型设置**合并进 ModelVectorSettings【本地模型】卡片**（border-t 分段：决策运行状态行「运行中：{model}」三态（`decisionStatusKey` 纯函数）+ 决策模型 ModelSelector；**无启用开关**——唯一入口在决策支持页标题旁；头部「决策支持」标签；原独立 DecisionModelSettings.tsx 已删除；**下载状态身份哨兵快照**——原地突变被 Object.is 吞更新）<small>（2026-12-11 起该卡拆为【本地模型设置】/【向量模型】/【决策模型】三个设置分区，决策段独立成卡，见轮次日志）</small>；设置改名【模型和向量】→【本地模型】、【模型配置】→【向量模型】；tauriClient `/decision/*` 12 映射（limit/offset 必须 Number()——serde Option<i64> 拒字符串）；`rag://model-download` 事件监听按 `kind` 分流防跨 kind 串扰；Sidebar `/decision` 带 Beta 标签；locales ×6。
- **复核战役（10 波 × 10 独立代理 = 100 轮，结果摘要）**：累计修复 1C+8H+34M+30L（12 项记录不修），关键修复含 tokenizer 回退、ConfirmDialog Enter 冒泡、缓存失效时机、DECIDE_SEMAPHORE 串行化、迁移 v40 复合索引等；能力边界 demo 探针 `mv::decision::tests::julia_demo_probe`（ignored）可一键实证管线与域内/域外边界。详见测试报告 §3。
- **out_ln 位置 bug 修复 + 官方代码金标准对照（2026-11-16）**：用户质疑 1+1 选 "3" 概率 0.96 反常 → 用**官方仓库自带推理包**（julia/model.py + transformers 内置 ModernBertModel + fp32 权重）跑金标准：官方对 1+1 同样选 "3" @ 0.903——模型本身行为（README 明确声明算术是能力边界）。**真 bug [H]：out_ln（output_norm）被放在 head 之后/type_emb 之后，官方顺序是 encoder 内 final_norm → +type_emb → head → gather → scorer**——移到 encoder 循环后、type_emb 前（两条 decide 路径），1+1 scores [-4.70,-0.81,-4.74]→[-3.89,-0.69,-4.02]，与同权重 python 参考 [-3.79,-0.67,-3.92] 对齐到 ~0.1（纯 Q8 量化误差）。证伪记录：RMSNorm 假设（transformers modeling_modernbert.py 实为 bias-free LayerNorm，已回滚）、tokenizer（逐 token 一致）、token 序列（逐位一致）、权重反量化（手写 GGUF Q8_0/BF16 解析与 candle 逐位一致）、encoder 逐层 hidden（逐位一致——分歧精确定位 head 段）。报告：doc/decision_model_investigation_20261116.md。
- **验证**：lib **451 passed**（决策服务 18 单测 + commands 3 单测（serde 契约/decision_tools 命令/decision_status_view 纯核）/迁移 v39+v40/pick_default_size/路径穿越/截断边界/工具定义 JSON 形状/哨兵链路/try_begin_decide 双路径/prune no-op/设备链路 3）；vitest **195 passed**（+15 decisionFormat【覆盖率 100%】含 pageSlice 6 用例 + decisionStatusKey 三态 + decisionService 8 + tauriClient.decision 10 + DecisionToolsDialog 组件 8）；tsc 0 错；cargo check 0 错 0 警；build ✓。
- **UI 调整轮（2026-11-15，结果）**：决策开关+查看工具移至 DecisionPage 标题旁（按钮恒可用）；本地模型设置去掉启用开关；决策运行状态行三态 + 分段区分；`decision_tool_catalog()` 拆出（未开启也能查看工具）。locales +9/-5。详见 doc/decision_support_report_20261112.md §6。
- **UI 合并轮 + 第二复核战役（2026-11-12，结果）**：四项 UI 变更（决策模型合并进【本地模型】卡片、DecisionPage 查看工具按钮 + ToolsDialog、Beta 标签 ×2、RagPage Beta pill 对齐）+ 契约脚本扩展 + 7 个新测试；战役修复 1M+4L（Switch aria 错键、契约覆盖缺口、Beta pill 不一致等）。详见 doc/decision_support_report_20261112.md §5。
- **W6-W8 机制补充**：`DECIDE_SEMAPHORE(1)` + `try_acquire` 忙碌快速失败（decision_service.rs）；`selected_model` 就绪检查回退默认尺寸（持久化名失效不再硬失败）；`sync_builtin_index` 失败 rag_log warn（rag/service.rs）；历史持久化截断（state/question 16KB + options 1KB，char-boundary 安全）；REST invalid-params → 400（http_server.rs）；单槽下载拒绝消息含 kind（mv/models.rs）；迁移 v40 复合排序索引；前端 statusGenRef 代际守卫 / viewTriggerRef 焦点恢复 / Switch aria-label / clearConfirmAll 文案 / decideDecision 包装器。

### 3.13 MCP 工具语言 + 工具查看恒可见（2026-11-15）

- **`services/tool_i18n.rs`（新）**：内置工具（rag_* 10 个 / decision_decide / smart_route_* 3 个含 progressive×standard 变体）的**描述（工具级 description + inputSchema 参数级说明，31 个参数文案）**六语本地化（en/zh/fr/tr/vi/es；en 与历史字节一致）。`resolve_tool_language(tool, ui)` 纯函数（"auto"→跟随 `mcp.uiLanguage`，未知→en）；解析结果缓存进程内 RwLock（tools/list 同步热路径）。
- **配置**：`system_config.mcp.toolLanguage`（默认 `"en"`，可选 `"auto"`/6 语言）+ `mcp.uiLanguage`（前端 `utils/uiLanguageSync.ts` 启动时与 `languageChanged` 时同步写入；admin-only 端点，失败静默——auto 模式回退英文）。`update_system_config` 触及任一键即 `refresh_from_config_and_report_change()`（REFRESH_LOCK 串行化读-改-比窗口）；**解析语言实际变化**时（无论 toolLanguage 还是 uiLanguage 通道触发）`sync_builtin_index` 重建 builtin 行（不先 remove：skip-check 哈希含 inputSchema（内嵌本地化参数文案）⇒ 语言变化哈希必变 ⇒ save 自身原子 delete+insert 覆盖；先 remove 反而在 save 失败时丢行）。启动路径同样消费 changed 报告触发重建。
- **UI**：设置【本地模型】卡片体**最上方**（本地模型级配置，分段线与向量/决策段隔开）「MCP 工具语言」下拉（跟随界面语言/English/中文/Français/Türkçe/Tiếng Việt/Español，SimpleSelect）。生效面 = tools/list + 知识库/决策「查看工具」弹框。
- **全语言遍历不变量测试**：6 语言分别构建全部内置工具 JSON 递归收集每个 `description` 与 `annotations.title`（工具级+参数级+标题）断言非空且非英≠英——未接线的残留硬编码必红。
- **工具查看恒可见**：`rag_tools` 命令去 is_enabled 门控（与 `decision_tools` 同语义——弹框是文档面，enable 门控只作用 MCP `builtin_tools()`）；RagPage 查看工具按钮不再 `disabled={!enabled}`，ToolsDialog 带「未开启暂不暴露给 MCP 客户端」提示（`enabled === false` 才显示——`statusKnown` 三态，未知不妄断）；`pages.rag.toolsEmpty` 文案中性化。
- **测试**：tool_i18n 11 单测（schema_note 六语 + 解析矩阵/rag en 锚+非英/decision/smart 模板+标题/set-current/prop en 锚/全语言遍历不变量（含 en 非空 + title 收集）/PROP_KEYS×TOOL_LANGS 机械对齐/en 全表面 FNV 字节钉死）+ `rag_tools_command_returns_catalog_regardless_of_flag` + RagToolsDialog 组件 5 用例 + uiLanguageSync 3 用例；`lang_test_lock()` 提为 pub(crate) 供 decision 恒等测试持锁（跨模块 TOOL_LANG 竞态 ~2% flake 根治）；工具语言下拉保存显式 `res.success` 检查（apiRequest 不抛错）。

### 3.11 MCPB（.mcpb 文件安装，2026-10-19）

> 计划：`doc/mcpb_implementation_plan_20261018.md`（含 origin 逐处扫描结论）。DXT 无独立逻辑（origin dxtController 仅 1 行 shim）。

- **Rust**：`services/mcpb_service.rs` + `commands/mcpb.rs`，命令 `upload_mcpb`——原生文件选择器（`.mcpb` 过滤，spawn_blocking）→ 解压到 `app_data_dir()/uploads/mcpb/temp-extracted-{ms}` → manifest 校验（`manifest_version`/`name`/`version`/`server` 四必填，JS-truthiness 语义）→ 名称校验（origin charset `[A-Za-z0-9._-]`/≤128/拒 `..`，文案 "Invalid manifest: name contains unsafe characters"）→ `server-{name}` 目录（path-escape 复查）→ `cleanup_old_mcpb_server`（删前缀目录，warn 不阻断）→ rename 前 exists 复查（Windows EPERM）→ 返回 `{ manifest, extractDir }`（serde camelCase）；取消返回 `Ok(None)` 前端静默。
- **安全加固（origin 无，桌面标准）**：500MB 文件帽（metadata 预检）+ **1GB 累计解压尺寸帽（逐 entry 实际写入字节计数，防 zip bomb/谎报 header）** + zip-slip 双守卫（`enclosed_name()` + 拒绝任何 ParentDir/RootDir/Prefix 组件，对齐 runtime.rs tar 守卫）；解压/校验失败清理 temp 目录。
- **类型校验（origin 无，2026-10-19 补）**：`validate_server_section`——`server.type` 存在时必须 ∈ `{node, python, binary, uv}`（未知类型上传即拒，明确文案 "Unsupported server type '{x}' (supported: ...)"，非字符串 type 同拒）；node/python/binary 必须有非空 `mcp_config.command`（替代 origin 静默 `|| 'node'` 默认值——那会启动挂死的 node REPL）；uv 类型 mcp_config 可选（规范如此）但须有 `entry_point`；无 type 但有 command 放行（origin parity）。
- **uv 类型自动合成（桌面增强）**：前端 `convertMcpbToMcpConfig` 对 `type=uv` 且无 mcp_config 的包合成 `uv run --directory {extractDir} {extractDir}/{entry_point}`（桌面捆绑 uv 0.13.7，uv 包开箱即用）。
- **门控（桌面差异，用户裁定）**：**登录用户（任意角色）+ 游客均可用**——`require_authenticated`（skipAuth 放行 / 否则验 JWT 任意角色），非 origin 的 admin-only。
- **前端**：`McpbUploadForm.tsx` 仅改 `handleUpload`（FormData fetch → `invoke('upload_mcpb')`，null 静默）+ Upload 按钮 disabled 去掉 `!selectedFile`（选择动作移到原生对话框，拖拽区保留作预览）；其余流程（manifest 展示/服务器名输入/重名 ConfirmDialog/apiPost·apiPut /servers）零改动——tauriClient 已透明路由到 create_server/update_server。tauriClient:461 mcpb stub 保留作防御兜底。
- **桌面差异**：不删除用户原始 .mcpb（origin 删的是服务端 upload 目录副本）。
- **测试（2026-10-19 补齐每类型覆盖）**：**Rust 15 个单测**——每类型端到端安装（node/python/binary 各 1 + uv 双形态：显式 mcp_config / entry_point-only）+ 重装覆盖旧文件 + 缺 manifest + 缺必填 ×4 + 非法名称 ×9 + zip-slip 实证（writer 接受 `../evil.txt`、读取侧拒绝且不落盘）+ manifest truthiness + escape check + 未知类型拒绝（含大小写与非字符串）+ 缺 mcp_config.command（node·python·binary + 空白 command）+ uv 三态 + 无 type 有 command 放行 + 端到端未知类型上传即拒；**前端 vitest 11 个**（`utils/mcpbConvert.test.ts`，转换逻辑抽为纯函数 `utils/mcpbConvert.ts`）——node/python/binary/uv(显式)/uv(合成)/uv(空 command+entry_point)/origin parity 默认 node ×2/env 非字符串值不替换/env 浅拷贝不突变/`${__dirname}` 仅首现替换（String.replace 语义）——**覆盖率 100%（12/12 语句、16/16 分支、3/3 函数、12/12 行）**；`npm test` 脚本接入（vitest + @vitest/coverage-v8 devDeps）。未覆盖（不可 headless 单测）：Rust 原生对话框 glue（pick_mcpb_file/upload_mcpb/upload_root_dir 需 AppHandle/HOME）。cargo check 0 错 0 警；lib **193 passed**；tsc 0 错；build ✓。

## 4. 上游 mcphub-origin 同步记录（重要）

### 4.1 同步策略

1. `mcphub-origin/` 是 git 子模块，仅作参考与 diff 来源，**永不修改子模块内容**。子模块必须保持**分支模式**（`main` 跟踪 `origin/main`）——禁止 `git checkout origin/main`（detached HEAD，指针游离）；同步后需在父仓库 `git add mcphub-origin` 记录新 SHA。
2. `frontend/`、`locales/` 是 origin 的**有改造副本**：大部分文件与 origin 一致；desktop 改造文件（§4.2 清单）同步时**必须手动合并保留差异**。
3. Rust 后端不直接同步 Node 代码，但需逐 commit 评估安全/重要 fix 是否镜像。
4. `package.json`、lockfile、docs/、Docker/docker-compose 等不同步。

### 4.2 桌面端自定义文件清单（同步时不可直接覆盖）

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

### 4.3 同步操作 SOP

```bash
# 1. 更新子模块（分支模式跟踪 main，禁止 checkout origin/main——会 detached）
cd mcphub-origin && git fetch origin && git checkout main && git pull --ff-only && cd ..
# 2. 列出待同步提交（基线 = §4.4 的 SHA）
cd mcphub-origin && git --no-pager log --oneline <last-sync-sha>..HEAD
# 3. 生成 patch + dry-run
git --no-pager diff <last-sync-sha>..HEAD -- frontend/ locales/ > /tmp/origin_frontend.patch
patch -p1 --dry-run --batch --forward --no-backup-if-mismatch -F 5 < /tmp/origin_frontend.patch
# 4. 逐文件处理（禁止批量覆盖！无自定义 → cp；有自定义 → 手动合并；locales 只增不删桌面键）
# 5. 评估 Node 后端 commit 是否需 Rust 镜像
# 6. 验证：npm run build / npx tsc --noEmit（24=基线）/ cargo check / locales json 校验
# 7. 更新 §4.3 基线 + §4.4 条目（末尾写「影响功能点与结果」，MUST）
```

### 4.4 最近同步基线

> **版本号规则（2026-11-05 起）**：`2位年.月份.迭代号`（如 `26.11.1`，**26 = 2026 年**，中间位=月份 1-12），**不再跟随 origin tag**。
> - **迭代号**：同月内每次发布/同步递增；跨月则年.月份更新、迭代号重置为 1。
> - **WiX MSI 兼容**：中间位必须 ≤255——旧「月日」方案（如 26.1104.1，minor=1104）会导致 `app version minor number cannot be greater than 255` 打包失败，2026-11-05 起废弃。
> - **semver 约束**：Cargo/Tauri 拒绝前导零——迭代号写 `7` 而非 `007`（实测 `invalid leading zero in patch version number`）。
> - **同步时**：每次基线同步收口即递增迭代号并更新四源 + 双 lockfile + `Cargo.lock`；changelog 文件名用新版本号（`doc/upgrade/{版本}.md`，CI 取为 latest.json notes）。
> - **历史规则（已废弃）**：~~跟随 origin 最新 tag `{{version}}`，桌面端 `{{version}}xxx`~~（1.1.5007 及之前）。

| 项 | 值 |
| --- | --- |
| **当前已同步到 origin commit** | `ad661d34`（origin/main，自 `a4c3574` 后 49 commit：#1608/#1612/#1619/#1607/#1627/#1600/#1604/#1628/#1652/#1646/#1587/#1606/#1658/#1661 已镜像、#1599/#1602/#1603/#1643/#1631/#1650/#1651/#1666/#1662 评估已等价、#1647/#1649/#1655/#1661/#1665/#1654/#1620/#1645/#1632/#1644/#1621/#1618 等不镜像，见第四十/四十一/四十二/四十三轮） |
| **对应 origin tag** | `v1.1.10`（后 143 commit，未发布新 tag） |
| **桌面端版本号** | `26.12.1`（**新规则 2026-11-05**：`2位年.月份.迭代号`（26=2026 年，中间位=月份 1-12，≤255 兼容 WiX MSI）；同月内发布迭代号递增，跨月重置为 1；Cargo semver 拒绝前导零；历史 changelog 已合并：1.1.5001~5007 → 26.1027.7，26.1027.7~29.1030.1 → 26.1030.1，26.11.14~26.11.16 → 26.11.16，26.1027.7~26.1104.1 旧方案（月日中间位）因 WiX minor≤255 限制废弃） |
| **同步执行日期** | 2026-12-04（9d990fc9，43 commit：7 评估已等价 + 12 已镜像 + 24 不镜像/依赖维护） |

> 下次同步以 `63ee387e` 为基线起点（`git log --oneline 63ee387e..HEAD`；上文台账所列 PR 均已裁定，勿重复评估）。

> **changelog 合并（2026-11-03）**：`doc/upgrade/26.1103.1~3.md` 已合并为 `doc/upgrade/26.1103.4.md`（新功能/修复/基线同步三分节），旧三个文件已删除；下文历史条目中的 26.1103.1/2/3.md 引用系当时动作记录。
> **changelog 合并（2026-11-04）**：`doc/upgrade/26.1103.4.md` 已并入 `doc/upgrade/26.11.1.md`（基线同步节追加 #1455 评估条目；2026-11-05 随版本号方案改为年.月.迭代号由 26.1104.1.md 重命名），26.1103.4.md 已删除。
> **changelog 合并（2026-11-23）**：`doc/upgrade/26.11.14.md`、`doc/upgrade/26.11.15.md` 已并入 `doc/upgrade/26.11.17.md`（新功能/修复/基线同步/升级说明四分节，基线同步按第三十/三十一轮分列），旧两个文件已删除；下文历史条目中的 26.11.14/15.md 引用系当时动作记录。
> **changelog 合并（2026-11-27）**：`doc/upgrade/26.11.20.md` ~ `26.11.24.md` 五个文件已并入 `doc/upgrade/26.11.25.md`（新功能/修复/基线同步/升级说明四分节，按轮次分列），旧五个文件已删除；下文历史条目中的 26.11.20~24.md 引用系当时动作记录。
> **记录精简（2026-11-23）**：同步记录只保留最近 3 次（第二十九/三十/三十一轮）+ 桌面功能条目（2026-10-30 Git 下载源，非同步）；更早轮次（≤第二十八轮）已删除，逐 commit 评估见 git 历史。
> **第四十一轮（2026-12-03，a4c3574 → e54aad8c，35 commit）**：**已镜像 8**——#1607 活动日志按用户隔离（get_tool_activities owner_username 过滤）、#1612 oauth.authorizationParams 透传、#1619 查询 embedding 缓存（systemConfig.mv.queryEmbeddingCache 可配置）、#1608 技能归属与分享（P6，DB v52）、#1627 工具结果压缩+每工具豁免（2026-12-03 完整移植：DB v53 server_tool_config.disable_result_compression + 五策略引擎 + tools/call 三链路接入 + ToolCard 开关 + 设置卡接通）、#1600 MCP Apps capability 广告（mcp_apps 模块 extensions+experimental 双字段同播 + 桥接客户端双字段声明 + 工具 _meta 透传）、#1604 OpenAPI 规范下载鉴权（specSecurity 缺省继承/none 匿名/专用凭据 + 表单选择器）、#1628 per-user allowStdioInstall（DB v54 users.allow_stdio_install + servers.requires_stdio_owner_grant + add/update_server 门控 + connect/on_demand 运行时资格检查 + 用户表单开关 + ServerForm 资格放行）；**评估已等价 4**——#1599（principal_pool 惰性建连）、#1602（recovery.rs backoff）、#1603（ServerToolConfig 禁用成员保留）、#1643（bridge builtin_in_scope + prompt/resource selection + bearer 门控已完备）、#1631（rmcp serde default 容忍省略 hints + 按需请求域隔离）；**后续评估 2**——#1587 分组技能暴露为 MCP 工具（native/tools/both）、#1606 SEP-2640 技能目录 resources；**不镜像 21**——#1620 staging 契约提示、#1645 BASE_PATH 只读（部署域）、#1632 Docker attest/SBOM（CI 域）、#1644 日文 README（docs）、#1621 staging fail-closed（staging 域）、#1618 staging 指南（staging 域）、#1626 OIDC logout redirect（Better Auth 域）、#1611 triage 队列（上游仓库脚本）、#1616 docs、#1605 Rust 日志域、#1591 BASE_PATH social 回调（SSO 域）、9 个 dependabot 依赖/CI action 维护。
> **历史「已评估不镜像」台账**（防重复评估，按轮次序）：#1586 servers 空 JSON 列容错（2026-11-29 评估，桌面 `lenient_json_col`/tags 读取对空串与坏 JSON 已统一 warn+置空，等价实现）、#1588 可逆用户封禁（2026-11-29 **裁剪镜像**：users.suspended 列 DB v46 + 登录拒绝 + verify_token_fresh 即时失效 + UsersPage 封禁/解封 + 六语言；上游 Better Auth/OAuth/passkey/SSE 踢出域桌面不存在未镜像）、#1572 Code Mode JS 沙箱 Phase 1（2026-11-26 评估 → **2026-11-27 桌面自有实现落地**，rquickjs 路线见第三十七轮，上游 Node quickjs 实现不镜像）、#1574 加载态 UI 打磨（2026-11-26 评估 → **2026-11-27 轻量摘取落地**，Dashboard 骨架屏桌面已有等价）、#1581 passkey HTTPS/域名提示（2026-11-27 评估，无 passkey/WebAuthn 域，#1500 同族）、#1579 embedding 同步调度集中化（2026-11-27 评估，Node 侧架构重构，桌面 Rust 自有同步实现）、#1584 prompt 替换加固 + proxychains 临时配置清理（2026-11-27 评估，桌面 prompt 替换已单遍扫描加固、proxychains 仅存储未运行时消费无临时文件）、#1578 agents 文档收紧（2026-11-27 评估，纯文档）、#1576 Code Mode 并发测试同步（2026-11-26 评估，纯上游测试文件，Code Mode 域已自有实现）、#1575 GitHub 队列只读巡检脚本（2026-11-26 评估，纯 scripts/docs）、#1573/#1571 github 协调 skills/docs（2026-11-26 评估，纯文档不同步）、#1570 staging 面板编辑器（2026-11-26 评估，staging 域 #1491/#1471 同族 MIRROR-LATER）、#1568 Better Auth ssoUserId 会话绑定（2026-11-26 评估，桌面无 Better Auth）、#1552 OAuth refresh token 事务外持久化（2026-11-26 评估，桌面无 per-user OAuth（#1546 同族）且无 PG 请求事务包装，token 直写 DB 无同型缺陷）、#1566 Docker CVE 修复（2026-11-26 评估，桌面无 Docker 构建域，依赖调整针对 origin 服务端）、#1564/#1561/#1560/#1559/#1554/#1553 issue/github 协调工作流文档与 skills（2026-11-26 评估，纯 docs/agents 文档不同步）、#1557 file-staging 指南对齐（2026-11-26 评估，纯文档）、#1551 capability snapshot 继承 HOSTNAME（2026-11-25 评估，桌面 Rust 指纹只含声明 env，缺陷域不存在）、#1546 个人上游 OAuth 登录补全（2026-11-25 评估，桌面无 per-user 凭证体系，同族 #1455/#1434/#1394）、#1547 ServerForm 分区重构（2026-11-25 评估，纯 UI 重构，桌面 ServerForm 重度定制不镜像结构，已摘取 isSubmitting 防重复提交修复）、#1521 SettingsPage 大重构（2026-11-23 评估，纯前端重构无行为修复，桌面 SettingsPage 重度定制不镜像；**三个想法已当日自行落地**：设置页原子拆分/设置内搜索/draft 草稿机制，见第三十二轮）、#1519 Market 默认目录切 Registry（2026-11-23 评估，HostedMarket 属托管面板预览域，#1056/#1513 同族；桌面市场为内嵌 servers.json）、#1508 Agent Skills 托管发布（2026-11-22 评估，桌面 skills 为本地库无托管发布语义）、#1513 staging 上传链接（2026-11-22 评估，宿主 #1056 staging 域不镜像）、#1510 OpenAPI 路由 bearer scope（2026-11-22 评估，桌面无对外 OpenAPI HTTP 面）、#1512 staging 共享凭证解析（2026-11-21 评估，宿主 #1491 未镜像）、#1500 passkey/WebAuthn（2026-11-21 评估，无 Better Auth）、#1498 OpenAI 兼容工具名（2026-11-21 评估，无 /v1 端点）、#1505 PG 串行化（2026-11-21，SQLite）、#1485 PG 重连（2026-11-21，sqlx 无重连循环）、#1503 per-user OAuth OpenAPI（2026-11-21，历史裁定同族）、#1501 mcpService 拆分（2026-11-21，纯重构）、#1465 OAuth pending 并发（2026-11-21，单实例单用户）、#1480 endpoint URL（2026-11-21，loopback 恒可达）、#1478 MCPHUB_HOST（2026-11-21，双监听更完备）、#1483 列表变更循环（2026-11-21，无反馈环）、#1488 hono（2026-11-21，Axum）、#1479 POSIX 测试（2026-11-21，无同型断言）、#1487 分页发现（2026-11-21，已全页拉取）、#1472 资源模板路由（2026-11-21，不暴露模板）、#1491/#1471 file staging（2026-11-21，本机 stdio 问题域不存在，MIRROR-LATER）、#1470 个人密钥限制分组（2026-11-10 评估，桌面无 user-kind 密钥体系）、#1460 陈旧向量写入防护（2026-11-10 评估，桌面 lancedb 版 skip-check+EMBED_WRITE_LOCK 已等价）、#1461 OAuth 记住授权/应用撤销（2026-11-10 评估，桌面单用户无 consent 记忆需求，revoke 已覆盖）、#1463 动态注册凭证持久化（2026-11-10 评估，rmcp Rust SDK 无同型缺陷）、#1467 个人运行时会话恢复（2026-11-10 评估，无 per-user 体系）、#1469 工具发现报告个人 OAuth（2026-11-10 评估，无 per-user 体系）、#1455 个人凭证跨服务器复制（2026-11-04 评估，无 per-user 凭证体系）、#1453 Authorization 透传 opt-in（2026-11-03 评估，桌面无调用方头转发路径）、#1446 Fake-IP 异常（2026-11-03 评估，无 Fake-IP 机制）、#1454 Docker 文档（docs 不同步）、#1447 OpenAPI 可空/联合参数（2026-11-03 已镜像）、#1451 重装后版本刷新（2026-11-03 已镜像）、#1449 配置变更保持连接（桌面架构已等价，2026-11-03 评估）、#1437 Better Auth OIDC、#1435 上游 OAuth 过期持久化/个人 token 续期、#1434/#1428 个人凭证预览/掩码、#1433 HA 文档、#1431 PG 副本、#1430 Node 22 要求、#1429 用户组共享、#1427 分组服务通知、#1416 事件总线、#1422/#1407 凭证 broker、#1412 CI 脚本、#1406 分组改名密钥 scope（桌面已有等价）、#1405 resolvedLanguage、#1404 i18n 检测顺序（已镜像）、#1401 密钥编辑器可访问性（已镜像）、#1400 导入 BOM（已镜像）、#1398 嵌入编码协商（无链路）、#1396 重置密钥、#1394/#1393 per-user 凭证绑定、#1387 bearer 哈希（用户裁定维持明文）。

> **第四十二轮（2026-12-04，e54aad8c → 9d990fc9，8 commit）**：**已镜像 4**——#1652 高级设置折叠（ToolCard `<details>` 默认收起「参数可见性 + 跳过结果压缩」+ tool.advancedSettings 六语言）、#1646 隐藏已保存 env/header 值（DB v55 servers.visible_values + server_value_visibility.rs present/apply 完整移植 + 命令出口 mask_egress + update_server 存量合并 + ServerForm 值级眼睛开关 opt-in 语义）、#1587 分组技能暴露为 MCP 工具（DB v56 groups.skills_delivery + skills.group_ids + skill_mcp_tools.rs 三只读工具 + bridge list/call 接入 + 分组表单投递选择器 + SharingEditor 分组发布 + 投递缓存）、#1606 SEP-2640 技能目录 resources（resources/directory/read on_custom_request 路由 + bearer 门控 + 20/页游标分页 + skills 扩展 directoryRead 声明）；**评估已等价 2**——#1650（HTTP 面全路由 fail-closed 鉴权 + 作用域过滤逐一核查）、#1651（builtin 无发布概念无泄漏前提）；**不镜像 2**——#1647（Forward Auth 部署域，用户裁定）、#1649（PostgreSQL 审计域，用户裁定）；**不适用 1**——#1656（GroupCard builtin 计数，桌面无该域）；**不镜像 1**——#1655（统一授权引擎架构域，桌面无多策略 REST 鉴权面）。Rust 603 + tsc 0 错 + 前端 2198 全过。

> **第四十二轮补记（2026-12-04，9d990fc9 → 63ee387e，1 commit）**：**已镜像 1**——#1658 前端扩展注册表（extensions/registry.ts：registerFrontendExtension 路由/侧栏/翻译注册 + 保留路径防劫持 + loadExtensions glob 构建期发现 + App 扩展路由 + Sidebar 扩展项 + 19 测试；保留路径集按桌面路由定制）。前端 2217 全过。

> **第四十二轮补记二（2026-12-04，#1547 追补镜像）**：**已镜像 1**——#1547 服务器添加/编辑弹窗分段导航重设计（ba911edf，上游 4116 行）：ServerForm 重写为左侧导航 rail（hub-server-nav 四页签 connection/auth/access/runtime，openapi 无 runtime）+ 右侧独立滚动面板 + configuredTabs 配置圆点 + isDirty 关闭确认 + validateServerForm 按 tab 跳转聚焦；移植 server-form/ 四个 Section 组件（Connection/Auth/Access/Runtime）+ FormPrimitives（PasswordInput/KeyValueListEditor 眼睛开关/ServerTypeSelector）+ serverFormUi.ts（tab 可用性/配置判定/校验）+ shareUserSelection.ts + UserGroupSelection + hub-server-modal/nav CSS + serverFormUi.test.ts（11 测试，locale 路径/键集按桌面调整）。**桌面适配剥离**（无后端域）：authorization relay、identityMode/personal OAuth 表单域、credentialTemplate 槽位、OpenAPI 安全自动检测与 tool-stats 面板、cookieSession、staging；**桌面适配保留**：#1646 值可见性（EnvVar 对齐上游 retain/hidden/missing 四标志，payload 改 originalKeys 推导 removeValues + expectedVisibleValues 由 handleSubmit 注入）、#1628 stdio 资格（canInstallStdio 加入 serverPermissions）、分享候选改由 `/users` 列表过滤（桌面无 share-candidates 端点）、proxy/perSessionClient/protocolNegotiation/keepAlive 往返。六语言补 valueVisible/valueSaved/valueVisibleAfterSave。tsc 0 错 + 前端 2228 全过（Rust 无改动）。

> **第四十二轮补记三（2026-12-04，20 项验证问题修复）**：用户逐项验证 #1547 镜像与近期功能提出 20 项问题，处置如下——**修复 5**：①`server.oauth.providerDefault` 六语言缺失（访问类型/授权提示默认选项显示原始 key）；②设置页「工具结果压缩」分区 `isTauri() return null` 导致桌面无内容（数据链路本就经 /system-config 通用映射可用，移除早退 + 测试改判）；③「我的凭据」卡片补折叠开关（对齐其他设置卡伸缩行为）；④技能发现报错 `skill 'discover' not found`——tauriClient 路由匹配顺序缺陷，`GET /skills/:id` 通配先于 `/skills/discover` 命中，调整顺序 + 去重；⑤环境变量回显语义重做（用户裁定）：移除「可显示」开关，回显展示全部 env/headers，隐藏值显示 •••• 占位，新增 `reveal_server_value` 命令（owner/admin 门控）供小眼睛按需揭示明文，payload 侧 retain/removeValues 语义保持、visibleValues 原样往返。**新增功能 3**：分组卡片「查看工具」按钮 + GroupToolsDialog（新 `group_tools` 命令聚合 /mcp/{group} 同语义工具目录，含 #1587 技能工具）；分组卡片统计行补提示词/资源/技能投递徽标（#13）；分组表单页签化（基本/服务器/技能三页签，#12 镜像上游分段导航）。**测试补齐 7**：技能工具连通 4（定义前缀/schema、fail-closed、read_skill_directory 未知 uri、URI 前缀保留）、bearer 门控 fail-closed 1（#15）、stdio 运行时资格门 1（#17）、G1-G10 回归 10（proxy/perSessionClient/keepAlive/protocolNegotiation/specSecurity/元数据/OAuth 往返/#1646 retain-remove/reveal 替换/复制流）、13 内置路由保留 2（#19）、ServerForm 行为 4（页签渲染/取消确认/立即关闭/眼睛揭示）。**入口澄清 3**（功能已存在）：#1628「允许安装 stdio」在用户管理的新建/编辑用户表单；#1652 折叠区在服务器卡片→展开工具→「高级设置」；分组投递模式在分组表单「技能」页签。Rust 610 + tsc 0 错 + 前端 2244 全过。

> **第四十二轮补记四（2026-12-05，50 轮串行全量测试）**：20 项问题修复后 50 轮串行全量（每轮 cargo test --lib + tsc + vitest run）**50/50 PASS，通过率 100%**（Rust 610 × 50 + 前端 2244 × 50 = 142,700 例次零失败，报告 `doc/test_report_50rounds_20261205.md`）。测试期间修复两项环境型偶发：bearer 配置切换测试加全局锁（17ea1c2，第 17 轮发现）、RagPage 重型测试文件超时提至 20s（d2a3435，第 23 轮发现）；两项修复后从第 1 轮重新起跑。

#### 2026-12-01（桌面功能）：多用户体系镜像 P1–P5 收口（版本 26.12.1，非 origin 同步）

- **范围**：桌面多用户体系全量镜像上游用户能力（计划见 `doc/plans/multiuser-mirror-plan.md`，34 项功能总表）。P1 数据归属基座（DB v48：servers/groups owner/visibility/shared_* + users.user_groups，存量回填 admin/public；`services/data_scope.rs` 过滤层——admin/免登录恒全可见，非 admin 按 owner/public/分享；servers/groups 全命令读过滤+写守卫+owner 注入；删用户级联移出分享；「不能删除自己」守卫）。P2 密钥用户化（DB v49：bearer_keys.kind/owner + activity_log.username；个人 key 归属 CRUD、multiUser 关闭拒绝对外鉴权、工具策略 username 维度激活、活动页操作者列）。P3 账户与生态（DB v50：users.suspended_until 惰性自动解封 + oauth_clients.owner + user_configs + credential_bindings；密码强度策略、保留用户名扫描、OAuth consent 记忆/撤销、用户凭据全链路 + CredentialsSection UI、主题偏好同步 user_configs）。P4 UI 镜像（技能发现安装 skills.sh + GitHub/skills.sh URL 下载；服务器表单 SectionCard 卡片布局 + 卡片式类型选择器；设置页两列布局 sticky 分区导航）。P5 终验 50 轮串行全量测试（cargo test + tsc + vitest，50/50 通过；第 45 轮并发门竞态偶发失败已修复退避重试模式）。
- **裁定不镜像**（记台账）：Passkey/WebAuthn、Better Auth SSO、登录速率限制、key 哈希存储。P3-6 个人上游 OAuth 已于 2026-12-01 落地（用户裁定实施）：DB v51 username 维度 + principal_pool 按主体隔离连接（仅非 admin+有本人授权路由，其余走共享池=现状）。
- **测试**：Rust 571 passed、tsc 0 错、前端 2197 passed（50 轮全量串行验证）。
- **影响功能点与结果**：多用户体系（可关闭）全链路——数据归属/可见性/分享、个人密钥、用户凭据、封禁增强、OAuth 归属与 consent、活动操作者、技能发现安装、表单与设置页布局。**用户需重启生效**。

#### 2026-11-29（第四十轮）：`f2c0d99` -> `a4c3574` 收口（版本 26.11.25，1 裁剪镜像 + 1 评估已等价）

- **`a4c3574` #1588（可逆用户封禁，裁剪镜像）**：迁移 **v46**（`users.suspended INTEGER NOT NULL DEFAULT 0`，TARGET_VERSION 46）；`user_service::set_suspended`（BEGIN IMMEDIATE 事务内 last-admin 守卫——封禁 admin 前校验「未封禁 admin 数 >1」；拒绝封禁自己/未知用户）；`login` 凭证校验后拒绝封禁账号（「Account is suspended」）；`verify_token_fresh` 校验封禁状态——**现有 token 即时失效、解封后原 token 自动恢复**（可逆，复用 session_version 机制旁路）；新命令 `set_user_suspended`（require_admin + 从会话 token 取 actor）；`User`/`UserInfo` 加 `suspended` 字段（读取宽松：列不可读视为未封禁）；前端 `PUT /users/:name` 带 `{suspended}` 路由到新命令、`useUserData.setUserSuspended`、UsersPage 封禁/解封按钮（Ban/CircleCheck 图标，自己不显示）+「已封禁」红标 + locales ×6；Rust 测试 2 个（封禁→token 失效→解封→恢复；自封/未知用户守卫）。上游 Better Auth 会话/OAuth/passkey/SSE 踢出/转发认证域桌面不存在，未镜像。
- **`cb76d4a` #1586（servers 空 JSON 列容错，评估桌面已等价）**：上游 TypeORM `simple-json` 列遇空串抛错致服务器列表消失；桌面 `lenient_json_col` + tags 读取对空串/坏 JSON 统一 warn + 置空，等价实现无需改动。
- **验证**：cargo check --lib 0 错；cargo test --lib auth:: 9 通过；前端 vitest 108 文件 2191 用例全绿；tsc 无错误。

#### 2026-11-27（第三十九轮）：`90ff230` -> `f2c0d99` 收口（版本 26.11.24 → 26.11.25，2 镜像 + 2 评估不镜像）

- **`f2c0d99` #1520（服务器 repository/documentation 链接，已镜像）**：Rust `ServerConfig` 新增 `repository_url`/`documentation_url` + `normalize_metadata_url` 校验（绝对 http(s)、≤2048 字符），迁移 v44 两列，server_service 读写贯通（读取宽松告警丢弃），settings_import 贯通；前端类型/`serverMetadataLinks.ts` 种子/ServerForm 输入/ServerCard 链接行/jsonImport/serverFormPayload + locales ×6 + 测试。
- **`a158dd4` #1580（bearer key 过期 + last-used 隔离，已镜像）**：Rust `expires_at`/`last_used_at` + `expires_in_days`（缺省保留/null 清除/N 天解析，1–3650）+ `is_expired` fail-closed，迁移 v45（`bearer_keys.expires_at` + `bearer_key_usage` 隔离表），http_server 拒绝过期键 + 60s 节流/15s 退避 last-used 记录；前端 `bearerKeyExpiry.ts`（排序助手省略，桌面表格无排序 UI）+ 创建预设/编辑 keep-set-clear/两新列 + locales ×6 + 前后端测试。
- **`6d82028` #1579（embedding 同步调度集中化，评估无需镜像）**：上游 Node 侧 `embeddingSyncScheduler.ts` 架构重构；桌面 embedding 同步为 Rust 自有实现，无对应调度层。
- **`579f51c` #1584（prompt 替换加固 + proxychains 临时配置清理，评估无需镜像）**：桌面 prompt 替换已是单遍扫描加固实现；proxychains 配置仅存储回传未运行时消费，无临时文件清理问题。
- **验证**：cargo test --lib 538 通过；前端 vitest 108 文件 2190 用例通过；tsc 无错误。

#### 2026-11-27（第三十八轮）：`e21e9ee` -> `90ff230` 收口（版本 26.11.23 → 26.11.24，2 commit 评估不镜像）

- **`90ff230` #1581（passkey HTTPS/域名要求提示，评估无需镜像）**：上游新增 `frontend/src/utils/passkeyAvailability.ts`（isSecureContext/IP 主机分类）+ `PasskeysPage` 提示文案 + 服务端 `resolveRelyingParty` 拒绝 IP 主机（`isIP`）。桌面无 passkey/WebAuthn 域（无 Better Auth，本地 JWT 进程内 secret，#1500 同族历史裁定），无镜像落点。
- **`4d0cf6f` #1578（agents 文档收紧，评估不同步）**：`.agents/skills/github-worker/SKILL.md` owner:decision 门收紧 + `docs/agents/` 三文件 PR 审批规则扩充，纯上游协作流程文档。
- **验证**：无代码改动；四源版本号 + 双 package-lock + Cargo.lock 已更新至 26.11.24。

#### 2026-11-27（第三十七轮）：`1425f03` -> `e21e9ee` 收口（版本 26.11.22 → 26.11.23，#1574 摘取 + #1572 桌面自有实现）

- **#1574 加载态摘取（轻量部分）**：新增 `components/ui/AppLoading.tsx`（cp，主题色卡片 + Loader2 + `role="status"`）；`App.tsx` RouteFallback / `MainLayout.tsx` PageFallback / `ProtectedRoute.tsx` 三处裸文本 fallback 替换（ProtectedRoute 去除 useTranslation 依赖）；`index.css` 新增 `hub-skeleton` + shimmer keyframes（亮暗两态 + prefers-reduced-motion 降级）。Dashboard 骨架屏桌面已有等价实现（showSkeleton + animate-pulse），未重复引入；MainLayout 测试断言更新（role=status + i18n mock key）。
- **#1572 Code Mode 桌面自有实现（rquickjs 路线，非镜像）**：设计文档 `doc/code_mode_plan_20261127.md`。
  - **引擎**：`Cargo.toml` 新增 `rquickjs 0.14`（futures feature，捆绑 QuickJS-NG C 源，无 parallel/bindgen）。`smart_routing/code_mode.rs`（~1100 行含测试）：每 run 独立 Runtime 于 `spawn_blocking`，`Context::full`，内存帽 `set_memory_limit` / 栈帽 512KB / CPU 累计切片中断（`set_interrupt_handler` + 桥入口 settle，origin 同语义）/ 墙钟外层 tokio timeout；guest 面 = `tools.search/call` + `console`（Object.freeze 成员级），无任何 ambient API；脚本包 `(async () => {...})` 求值（return/await 均可），`Promise::finish` 驱动微任务队列（桥值经 block_on 为纯值，无外部事件源）。
  - **桥接**：`tools.call` 先 `resolve_tool` → pin 对齐门控 → 只读变体注解门控（readOnlyHint && !destructiveHint）→ 内层 `assert_safe`（外层 code 字段豁免，内层参数严格）→ `handle_call_tool` 全链（allowed/group gate/policy/禁用门控）；`tools.search` 走 `handle_search_tools`；单桥调用 120s 墙钟帽；结果 `unwrap_tool_call_result`（isError→throw / structuredContent / 单 text JSON 解析）+ maxToolResultBytes 帽。
  - **配置**：`SmartRoutingSettings.code_mode: Option<CodeModeSettings>`（serde camelCase default，读时 `normalized()` 钳制 11 项限额，origin bounds 全镜像）；并发门 = 进程级 AtomicUsize CAS（配置容量）。
  - **MCP 面**：`rmcp_bridge` listing `$smart` 分支追加 `build_listing_tools`（enabled + readOnlyVariant 门控；builtin listing/REST/Tauri 面不暴露，origin 同语义；**第三十九轮更正**：builtin 面已暴露（builtin_meta_tools 追加 + pool::call_tool 新增 code-mode 臂 + call_code_mode_builtin））；dispatch `smart_group_direct` 排除 code-mode 名 → meta lane 新增 `smart_code_execute|smart_code_execute_read` 分支（2026-11-27 重命名，原 execute_code*）（构造 CodeModeRequestContext{allowed, group_gate, pinned_set, policy(Arc, ToolPolicy 加 Clone)}）；guard 豁免仅限 $smart 上的 code-mode 调用；`meta.rs` 新增 `is_reserved_smart_name`（meta + code-mode）替换 4 处 pin/preserve/组名校验点防泄漏。
  - **UI**：SettingsContext `SmartRoutingCodeModeConfig` 类型；SmartRoutingSection 新增「代码模式（Beta）」卡片（开关 + 只读变体开关 + 4 数值项，draft/dirty 机制复用，Tauri-only）；locales ×6 各 +8 键。
  - **测试**：code_mode 23 单测（配置钳制/validate_field/unwrap 矩阵/只读注解矩阵/并发门/真实沙箱：hello world、await 透传、console 捕获、guest 错误分类、语法错误、**CPU 死循环打断**、**内存耗尽分类**、输出帽、无 ambient globals、frozen 成员、**工具调用预算 typed error**、并发拒绝）。
- **验证**：cargo check 0 错 0 警；cargo test --lib **494 passed**；tsc 0 错；vitest **105 文件 / 2172 用例**全过；vite build ✓；四源版本号 + 双 package-lock + Cargo.lock 已更新至 26.11.23。
- **影响功能点与结果**：$smart 路由新增代码模式编排能力（默认关）；加载态视觉统一。**用户需重启生效**。

#### 2026-11-26（第三十六轮）：`1425f03` -> `e21e9ee`（1 commit，版本 26.11.21 → 26.11.22，评估轮）

- **`e21e9ee` #1576（Code Mode 并发测试同步，评估无需镜像）**：上游仅改 `tests/services/codeModeSandbox.test.ts`（20/-13），同步 Code Mode 沙箱并发测试与实现节奏；Code Mode 域已裁定 MIRROR-LATER（#1572 同族），桌面无 Node 测试域，无镜像落点。
- **验证**：无代码改动；四源版本号 + 双 package-lock + Cargo.lock 已更新至 26.11.22。
- **影响功能点与结果**：无功能变更（纯基线推进）。

#### 2026-11-26（第三十五轮）：`65b5712` -> `1425f03`（9 commit，版本 26.11.20 → 26.11.21，1 镜像 + 8 评估不镜像）

- **`a483f9d` #1569（空缓存 on-demand 服务器 tools/call 唤醒，已镜像）**：origin 修复——从未连接过的 on-demand 服务器工具缓存为空，callTool 按工具名解析不到目标即报 ToolUnavailable，永不唤醒；现当候选无歧义时（单服务器 apps 路由/显式服务器/单成员组/唯一前缀匹配）先唤醒再重解析。桌面镜像：`http_server.rs` 新增 `on_demand_wake_candidate`（enabled + stdio + start_on_demand + pool entry 存在且 disconnected + 工具缓存空）与 `resolve_on_demand_candidate`（单 filter 直取 / 多 filter 唯一 `{name}{sep}` 前缀命中，bare name 多服务器不唤醒，尊重 sf.tools allow-list）；`rmcp_bridge::resolve_target` 缓存解析失败后追加该回退（命中后由既有 `pool::call_tool` → `on_demand::call_tool_on_demand` 冷启动，无需额外唤醒代码）；REST `call_group_tool` 同域修复（仅单成员分组，bare name 直传）。$smart pin 路径已有 `resolve_pinned_target` 回退，不重复。
- **评估无需镜像 8 项**（详见台账）：#1572 Code Mode JS 沙箱（MIRROR-LATER）、#1570 staging 编辑器（staging 域同族）、#1574 加载态 UI 打磨、#1568 Better Auth、#1552 OAuth 事务、#1575/#1573/#1571 文档脚本。
- **验证**：cargo check 0 错 0 警；cargo test --lib 471 passed；四源版本号 + 双 package-lock + Cargo.lock 已更新至 26.11.21。
- **影响功能点与结果**：按需启动服务器首次工具调用可正常唤醒执行（此前报「工具未找到」）。**用户需重启生效**。

#### 2026-11-23（第三十二轮）：`addaed3` -> `7321763`（2 commit，版本 26.11.16 → 26.11.17，评估轮 + 3 想法落地）

- **评估无需镜像 2 项**：
  - `f4aad3d` #1519 **Market 默认目录切 MCPHub Registry**——origin 新增 HostedMarket 页（700 行）+ Node 端 `getHostedMarketCatalog` 控制器（服务端代理 `www.mcphub.app/api/v1/registry/`，slug 校验/8s 超时/502 兜底），托管面板默认市场切 Registry 预览。桌面核查：无 Node 后端；市场数据源为编译期内嵌 `servers.json`（#1517 刚刷新）；HostedMarket 属托管面板预览域（#1056/#1513 同族裁定），无镜像落点。
  - `7321763` #1521 **SettingsPage 大重构**——origin 将 SettingsPage 5417 行拆为 11 个 settings/* 分区组件 + `SettingsPrimitives` + `settingsRegistry`（6 分类×17 分区）+ SettingsContext 拆分 + `useSettingsDraft` 草稿机制 + 设置内搜索；+7611/-6268，纯前端重构无行为修复。桌面核查：SettingsPage 重度定制，完整镜像成本与风险不成比例。**用户裁定：不镜像实现，采纳三个想法自行落地（当日完成，见下）**。
- **想法落地（桌面自有实现，非镜像）**：
  - **设置页原子拆分**：SettingsPage 5101 → 645 行；10 个分区组件（BearerKeys/SmartRouting/OAuthServer/RouteConfig/InstallConfig/SystemSettings/Password/ExportConfig/McpRouter/ToolResultCompression）+ 4 个自包含子组件（BearerKeyRow/OAuthClientsPager/SrSlider/embeddingPresets）抽至 `components/settings/`；各分区专属 state/handler 随组件内聚，共享配置经 props 传递。
  - **设置内搜索**：`settingsRegistry.ts`（10 分区元数据：标题/图标/中英文关键词/webOnly）+ 设置页顶部搜索框——按标题/关键词过滤分区，命中分区强制展开，清空恢复手动展开状态；六语言 `settings.searchPlaceholder`。
  - **draft 草稿机制**：`hooks/useSettingsDraft.ts`（草稿只记显式编辑字段，远端刷新不冲掉未保存输入；dirty/dirtyFields/discard/commit），已应用于 McpRouter/ToolResultCompression 分区；SmartRouting/OAuth/Install 保留既有 dirty-ref 机制（语义等价），后续渐进迁移。
- **验证**：tsc 0 错；vitest 229 passed；vite build 通过；cargo 侧无改动。
- **影响功能点与结果**：设置页新增站内搜索；设置页架构原子化（可维护性）；未保存编辑保护。**用户需重启生效**。

#### 2026-11-25（第三十四轮）：`1217ef2` -> `b2e7741`（2 commit，版本 26.11.18 → 26.11.19，1 镜像 + 1 评估不镜像）

- **`a3bfc09` #1522（新工具发现高亮，已镜像）**：新增 `hooks/useNewTools.ts` + `utils/toolChanges.ts`（cp，各补 100% 覆盖率单测 40 用例）；`ServerCard.tsx` 手动合并 4 处（capability stat 高亮/tab +N 徽标/tools tab 确认条/ToolCard isNew，保留桌面 useSettingsData/baseUrl/下载进度等全部定制）；`ToolCard/ServersPage/index.css` 手动合并；locales 6 语言各 +4 键（server.newTools* + tool.new）。
- **`b2e7741` #1551（capability snapshot 指纹忽略继承 HOSTNAME，不镜像）**：上游缺陷源于 Node 端指纹合并了继承的进程环境变量；桌面 Rust `launch_config_bytes` 只对声明的 `cfg.env` 指纹、从不合并进程环境，缺陷域不存在（免疫）。
- **附带修复**：上轮覆盖率战役新增测试文件的 211 个 tsc 类型错误清零（仅类型层修复，断言未弱化）。
- **验证**：tsc 0 错；vitest 101 文件 / 2123 用例全过；新文件 toolChanges/useNewTools 覆盖率 100%；locales JSON 校验通过。
- **影响功能点与结果**：服务器列表新增工具发现高亮（+N 徽标/确认条/工具卡 NEW 标）。**用户需重启生效**。

#### 2026-11-25（第三十三轮）：`7321763` -> `1217ef2`（5 commit，版本 26.11.17 → 26.11.18，2 镜像 + 3 评估/摘取）

- **`c703ff2` #1545 + `1217ef2` #1549（Market 分页持久化 + Registry 卡片打磨，已镜像）**：`useMarketData/useRegistryData/RegistryServerCard` 无自定义直接 cp；`MarketPage/MarketServerCard/ui/Pagination/index.css` 手动合并（保留桌面自绘 tabs/分类侧栏/div+onClick 卡片/ResizeObserver 响应式页码，合入 marketPagination、hub-market-* 样式类、Pagination className prop）；新增 `utils/marketPagination.ts` + 测试（jest→vitest 适配，落位 src/utils/*.test.ts）；`HostedMarket.tsx` 跳过（桌面无托管面板，#1519 同族）。
- **`51a9b16` #1546（个人上游 OAuth 登录时补全，不镜像）**：PersonalOAuthControls 桌面不存在，桌面无 per-user 凭证体系（#1455/#1434/#1394 同族裁定）；Node 端 oauthCallback/oauthRelay 改动无 Rust 镜像落点；index.css personal-oauth 类无引用方。
- **`ba911ed` #1547（ServerForm 分区重构，不镜像结构、摘取行为修复）**：上游 2544 行纯 UI 重构（拆 server-form/* 5 分区 + serverFormUi.ts），桌面 ServerForm 重度定制（1660 行，差异 1773 行），完整镜像风险不成比例（#1521 同族裁定）；摘取唯一行为修复——**提交防抖 isSubmitting**（Add/Edit 确认弹窗防重复提交），ServerForm 加可选 isSubmitting/onClearFormError props；locales 6 语言各 +37 缺失键（只增不删）。
- **`de01ffd` #1548（nav 重构，镜像）**：详见下方第三十三轮镜像明细（navigationRegistry 不引入、GroupContext 抽取采纳、UserProfileMenu popover 采纳并去 sponsor/wechat/discord、路由 canAccess 守卫、AboutDialog portal 化）。
- **验证**：tsc 0 错；vitest 573+15 passed；6 locale JSON 校验通过；四源版本号 + 双 lockfile + Cargo.lock 已更新至 26.11.18。
- **影响功能点与结果**：市场/Registry 分页偏好持久化与卡片打磨；服务器表单防重复提交；侧栏移动端抽屉/折叠持久化、用户菜单 popover 化、路由权限守卫、分组状态上提 GroupContext。**用户需重启生效**。

#### 2026-11-25（第三十三轮镜像明细：#1548 nav 重构）

- **`de01ffd` #1548 refactor(nav)**——上游将 Sidebar/Header 菜单抽至 `navigationRegistry`、GroupContext 从 useGroupData 抽出、UserProfileMenu 重做 popover、路由权限守卫、弹框 portal 化。桌面逐文件裁定：
  - **直接采用（无自定义）**：`components/index.ts`、`constants/permissions.ts`（新增 `USERS_MANAGE:'x'`）、`utils/groupCache.ts`（新增）、`utils/navigationPermissions.ts`（新增 canViewActivity/canManageSkills/canManageUsers + NavigationUser）、`layouts/MainLayout.tsx`（侧栏折叠 localStorage 持久化 + 移动端抽屉 + Esc 关闭）。
  - **手动合并**：`App.tsx`（GroupProvider 包入 ServerProvider 内；skills/users/logs/activity 四路由加 `ProtectedRoute canAccess` 守卫；保留桌面 providers/路由/无 OAuth 页差异）；`ProtectedRoute.tsx`（canAccess/unauthorizedRedirectPath，保留桌面 loading 样式）；`PermissionChecker.tsx`（'x' → `PERMISSIONS.USERS_MANAGE`，保留 Array.isArray 守卫）；`EditServerForm.tsx`（改名后 refreshGroups，保留 enabled 注入/isSubmitting）；`AboutDialog.tsx`（createPortal + 遮罩点击关闭，其余桌面定制全保留）。
  - **桌面语义重写（不镜像 registry）**：`Sidebar.tsx`——采纳上游结构（mobileOpen/onCloseMobile props、isCompact、aria、activity effect 守卫、UserProfileMenu onNavigate、移动端 fixed 抽屉），但**不引入 navigationRegistry**（桌面菜单含 rag/decision/beta/内置数据徽标，与上游 registry 项集不合），保留桌面本地菜单数组/Logo/无版本号；`UserProfileMenu.tsx`——采纳上游 popover UX（键盘导航/Esc/aria/hub 样式/admin 副标题/ChevronsUpDown），**去 sponsor/wechat/discord/credentials/passkeys/oauth 项**（桌面无此语义），保留 UpdateCheckContext openAbout + guest 退出语义；`Header.tsx` 不动（桌面 GitHub 链接/无文档按钮/rag 面包屑定制保留，registry 面包屑不适用）。
  - **GroupContext 抽取（受益采纳）**：新增 `contexts/GroupContext.tsx`（上游结构 + 桌面 API 签名：createGroup 第 4 参 instructions、updateGroup 桌面 data 形状、保留桌面 console.log）+ `useGroupData` 改薄包装（refreshOnMount 选项）；GroupsPage/SettingsPage/ServersPage 加 `refreshOnMount: true`（ServersPage 为桌面等益扩展，上游未改该文件）。skipAuth 下 guest `isAuthenticated:true`，GroupContext 拉取正常。
  - **不镜像**：`SponsorDialog/WeChatDialog`（桌面存在但零引用，去 sponsor/wechat 语义，保持不动）；`navigationRegistry.ts` 及其测试（桌面导航项集不合，未引入）；Header registry 面包屑。
  - **locales**：6 语言只增 `nav.capabilities/account/breadcrumb` + `header.github/documentation`（header.* 当前无消费点，随上游键集补齐）。
- **验证**：tsc 0 错；vitest 573 passed（44 files）。未 commit（子模块指针待收口时一并提交）。

#### 2026-11-24（第三十二轮收口）：设置页拆分 50 轮全量复核战役 + 全量组件测试

- **50 轮全仓独立复核战役·第二轮**（2026-11-27，复核面=全仓库当前状态，逐轮记录见 `doc/review50_all_rounds_20261127.md`，总报告见 `doc/review50_all_summary_20261127.md`）：50/50 轮全绿收口（cargo 538→557、vitest 2190→2191、tsc 恒 0 错）。修复 79 项（H×8：Mermaid XSS/release dmg classify/CORS permissive/groups instructions 丢失/fs capability 家目录权限/bearer 清除不可达/activity_log 三列未写/同名 server OAuth 凭据继承；M×32；L×39），亲核驳回误报 4 项（含 2 次工具密钥脱敏伪影），缓办 13 项（清单在总报告）。**待用户处置**：更新签名私钥 mcphub.key 已入公开仓库，需轮换+移入 Secrets+清历史。
- **50 轮独立全量复核**（每轮全新上下文代理，逐轮记录见 `doc/review50_full_rounds_20261124.md`，报告见 `doc/review50_full_summary_20261124.md`）：确认修复 11 项（M×3：draft epoch 守卫/搜索权限门/clientTtl i64 上限；L×8：toolPolicies 受控展开/搜索 aria-label/零命中空态/不可见命中判定/注释重复/installConfig touched 失败保留/多词 AND 搜索/OAuth 数字上限），假阳性否定 1 项，基线遗留裁定不修 10 项（清单在报告中）。
- **全量组件测试**：新增 17 个测试文件（14 分区组件 + SettingsPage 壳 + ToolPolicyPanel/SrSlider/OAuthClientsPager/BearerKeyRow 的 RTL 测试 + useSettingsDraft/settingsRegistry/embeddingPresets 单测 + `src/test/settingsTestSetup.tsx` 共享 mock 基建），改动面**行覆盖 100%（1056/1056）**、通过率 100%（529/529）。
- **验证**：tsc 0 错；vitest 529 passed（40 files）；vite build 通过。

#### 2026-11-22（第三十一轮）：`874b72a` -> `addaed3`（5 commit，版本 26.11.15 → 26.11.16，评估轮 + 2 项镜像）

- **镜像 2 项**：
  - `addaed3` #1517 **内置市场目录刷新（镜像）**：`servers.json` 整体刷新至 origin 最新版（编译期 include_str! 嵌入，market 数据源）；origin 同提交移除 Dockerfile 构建期下载，桌面无 Docker 构建面不适用。
  - `16df861` #1515 **LanguageSwitch 下拉单行标签（镜像）**：下拉容器 `w-24` → `w-max min-w-24`。
- **评估无需镜像 3 项**：`c1806f1` #1508 Agent Skills 托管与 MCP 发布（核心为服务端多用户/group 体系下 skills 托管快照 + MCP extension/resource 对外发布 + REST 导入；桌面 skills 为本地文件库，skill_service.rs 已有等价管理，无托管发布语义）、`4988d40` #1513 staging 浏览器上传链接与设置 UI（宿主 #1056 staging 域历史裁定不镜像）、`44ea383` #1510 OpenAPI 路由 bearer key scope 鉴权（全部位于 origin 服务端 HTTP API 鉴权层，桌面无对外 OpenAPI HTTP 路由面，openapi_transport.rs 为出站 transport 方向不同）。
- **验证**：cargo check 0 错 0 警；cargo test --lib 469 passed（--test-threads=4）；tsc 0 错；vitest 229 passed。**用户需重启生效**（servers.json 编译期嵌入）。

#### 2026-11-21（第三十轮）：`14d599e` -> `874b72a`（21 commit，版本 26.11.4 → 26.11.15，评估轮 + 4 项镜像）

- **镜像 4 项**：
  - `3edd3ba` #1507 **服务器标签 + 标签筛选（完整镜像）**：DB 迁移 v42（servers.tags TEXT JSON 数列，幂等）；Rust `ServerConfig.tags` + `normalize_tags`（trim/空白折叠/大小写去重/≤64 chars，空→None）+ `tags_normalized_json`（create/update，规范化结果同时供 FTS 文本与列写入）+ map_row/7 处 SELECT 补 tags + like_search 加 tags LIKE + search_servers 新增 `tag` 参数（`server_matches_tag` 大小写不敏感精确匹配，分页前过滤）+ token 计数 hay 含 tags + settings_import 导入 tags（非法告警丢弃）；前端 TagInput（Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229 防抖、datalist 建议）、serverTags.ts、serverFilters tag 参数（搜索 haystack 含 tags）、serverFormPayload/jsonImport 校验（非数组/非字符串/超长拒绝）、ServersPage `?tag=` URL 持久化 + tabCounts 联动 + 后端搜索透传 + tag 失效自动清除、ServerCard 标签展示、JSONImportForm 预览；六语言文案。
  - `6f9b1ca` #1482 **OpenAPI nullable schema 规范化（镜像）**：`openapi_schema.rs` 新增 `from_openapi_schema`（`nullable:true`+string type → `type:[T,"null"]`/`["null"]`，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 内 schema 形数据不改写，与 origin fromOpenApiSchema 逐语义对齐）；`openapi_transport.rs` list_tools 输出前规范化（rmcp-openapi 透传的 `nullable` 关键字对 MCP 客户端非法）。
  - `8758fb4` #1492 **LanguageSwitch/ThemeSwitch 样式统一（镜像）**：`hub-icon-btn` + 图标 h-4 w-4（桌面 CSS 已有该类，无需新增）。
  - `3ca8eb0` #1504 **零值计数中性色（镜像）**：Dashboard `value === 0 ? 'var(--hub-ink)' : toneColor`；ActivityPage 零值分支提前。
- **评估无需镜像 17 项**：`874b72a` #1512（staging 修复，宿主 #1491 未镜像）、`273cebc` #1491 file staging PR1（桌面本机 stdio，客户端路径即 hub 路径，问题域不存在，MIRROR-LATER）、`7cf2dc6` #1471 staging ADR（纯文档）、`f8e3e57` #1500 passkey/WebAuthn（无 Better Auth，本地 JWT 进程内 secret）、`6776839` #1498 OpenAI 兼容工具名（桌面无 /v1 端点）、`d988c7f` #1505 PG QueryRunner 串行化（桌面 SQLite）、`7a47a11` #1485 PG 重连加界（sqlx 池无自定义重连循环）、`94f44c1` #1503 per-user OAuth（历史裁定同族，单用户已覆盖）、`7a06a5c` #1501 mcpService 拆分（纯重构，无独立行为修复）、`bf2ce56` #1465 OAuth pending 并发（单实例 + per-server slot）、`d68755a` #1480 dashboard endpoint URL（桌面 loopback 恒可达）、`5b86316` #1478 MCPHUB_HOST（桌面已 0.0.0.0+loopback 双监听更完备）、`ae0571e` #1483 列表变更循环（桌面无 hub 自连/无 upstream 通知监听）、`842b43c` #1488 hono 升级（桌面 Axum）、`dd464fb` #1479 POSIX 测试（无同型断言）、`e8a268c` #1487 分页全量发现（桌面 rmcp transport 已 cursor 全页拉取+去重+页数上限）、`8f13817` #1472 资源模板路由（桌面不暴露 upstream 资源模板，前提不存在）。
- **验证**：cargo check 0 错 0 警；cargo test --lib **469 passed**（--test-threads=4）；tsc 0 错；vitest **229 passed**（新增 serverTags 10 + serverFilters 7 + jsonImport/payload 12 测试）；改动面覆盖率：serverTags.ts/serverFilters.ts 行覆盖 100%、openapi_schema.rs 98.3%。复核战役（100 轮单代理 + 3 交叉代理 + 161 轮全量复核）最终结果：合计发现 4H+7M+16L，修复 4H+7M+8L、记录不修 8L，后期连续多轮零新发现收敛；逐轮记录归档 doc/review100_20261121.md、doc/review100_full_rounds_20261122.md、doc/review100_full_summary_20261122.md。遗留 1 项待下轮同步修复：F-1 OpenAPI nullable 规范化未覆盖调用校验路径 [M]。
- **影响功能点与结果**：服务器管理新增标签编辑/展示/筛选；OpenAPI nullable spec 导入修复。**用户需重启生效**。

#### 2026-11-10（第二十九轮）：`d8aeaaf` -> `14d599e`（1 commit，版本 26.11.3 → 26.11.4，评估轮）

- `14d599e` #1470 **个人 API 密钥限制到允许的分组（评估无需镜像）**——origin 收紧 user-kind（个人）bearer key 的 scope：创建/更新仅允许 `all`/`groups`（groups 强制非空且持久化分组 ID 防改名重定向）、SSE 鉴权对 user-kind key 不再无条件放行（groups scope 逐组校验、仅按 ID 匹配）、前端个人密钥 UI 收窄为分组选择器。桌面核查：桌面**没有 user-kind 密钥体系**——Rust `BearerKey`/`BearerKeyPayload` 无 `kind`/`owner` 字段（bearer_keys 表无该列），SettingsPage 注释明示「Desktop has no user/key-type system, every key is effectively system-level」；收紧对象在桌面不存在，无镜像落点。
- **验证**：cargo check 0 错 0 警；cargo test --lib 388 passed；tsc 0 错；vitest 74 passed。
- **影响功能点与结果**：无（纯版本号推进）。**用户需重启生效**。

#### 2026-10-30（桌面功能）：模型下载支持 Git 仓库源（版本 26.1030.1，非 origin 同步）

- **需求**（用户）：`downloadUrls` 支持 git 地址 `https://<host>/<repo>.git?useGit=true&branch=xxxx`——`useGit=true` query 是唯一判定（http 直链可能自带 query/以 .git 结尾，无法靠形态区分）；`branch` 指定分支（percent-decode）；仓库工作树根放 `model.gguf`；下载要支持进度展示。
- **实现**（`src/mv/models.rs` + `src/rag/git.rs`）：
  - `parse_git_source`：query 解析 `useGit`（true/1）/`branch`（percent-decode），剥离整个 query 得 repo_url（gix 不接受 query）；无 `useGit=true` 一律按 HTTP 直链。
  - `download_from_git`：per-attempt 唯一临时目录浅克隆（depth=1，复用 `rag::git::clone_blocking`）→ 工作树根 `model.gguf` 分块复制进共享 `.downloadtemp` 槽 → 复用既有 rename 发布；`CloneDirCleanup` Drop 兜底清理（成功/失败/取消）。
  - **进度**：clone 阶段 spawn 进度泵（200ms 轮询 `CloneByteCounters` → downloaded/speed，total 未知 percent=0）；复制阶段真实文件大小 → percent/eta 正常推进；前端进度条零改动。
  - **取消/超时**：`clone_blocking` 新增 `interrupt: &AtomicBool` 参数（gix fetch/checkout 两处轮询，协作式取消）——既有调用点传恒 false；下载取消标志置 interrupt + 3600s 超时后同样置位。
  - **失败回退**：git 源失败 `continue 'sources` 走下一源（与 HTTP 源一致）。
  - **LFS 内置支持（2026-10-30 补，用户指出「用户电脑不可能安装 git-lfs」）**：gix **无内置 LFS**（纯 Rust git 实现，无 smudge filter；此前 live 测试通过系本机装了 git-lfs，gix 调外部 git-lfs）→ 检测到指针文件（<1KB 且 `version https://git-lfs` 开头）后**自己解析 oid/size，调 LFS batch API**（`{repo}.git/info/lfs/objects/batch`，公开仓库免认证）拿真实下载地址，reqwest 流式下载（复用进度/取消链路，`on_progress` 回调注入共享状态）。`parse_lfs_pointer`/`lfs_batch_url`/`download_lfs_object`（进度回调参数化，测试传 no-op）+ 4 单测；live 测试改验证内置 LFS 路径（`#[ignore]`）。私有仓库 LFS 需认证暂不支持（回退下一源）。
  - **三平台真机测试（2026-10-30，用户指定 atomgit/gitee F2LLM_v2_160M 分支）**：①**修复 [M] Content-Type**——LFS 规范要求 `application/vnd.git-lfs+json`，atomgit 对 application/json 直接 406（GitHub 宽容两种）→ 补显式头；②**修复 [M] error-first 解析**——atomgit 返回「href 空 + objects[0].error」形态，原实现先取 href 得空串 → 改先查 objects[0].error（code+message）再取非空 href；③**atomgit**：batch API 可达但对象 404（"The requested resource is not available"）——**官方 git-lfs 同样 404**（LFS 对象推送时未上传到 atomgit，非代码问题）→ 优雅报错回退下一源；④**gitee**：batch API 403 付费墙（"LFS only supported repository in paid or trial enterprise"）→ 优雅报错回退；⑤**GitHub 正向对照**：同 oid（76ac98a4…，175MB F2LLM_v2_160M）batch API 返回预签名 href 可下载——同一仓库三平台，只有 GitHub 的 LFS 对象真实存在。**结论：git 源 + 内置 LFS 在 GitHub 全链路可用；atomgit/gitee 失败系平台侧对象缺失/付费墙，代码行为正确（明确报错 + 回退）**。
  - **ModelScope 支持（2026-10-30 补，用户要求支持指定文件下载）**：`downloadUrls` 支持 `https://modelscope.cn/models/{org}/{model}?useModelScope=true&file=<必填，支持子目录 percent-encode>&revision=<可选默认 master>&token=<可选，私有仓库>`——解析为单文件直链 `resolve/{revision}/{file}` 复用既有 HTTP 下载路径（进度/取消/回退全复用）；**file 必填**（缺省报错回退，绝不下载整个仓库）。调研结论：无可用 Rust crate（crates.io modelscope 0.1.5 仅 435 下载、薄封装、无进度/取消/回退能力）→ 手写。**真机验证（用户私有仓库 skrstop4086824/MCPHub-Desktop-Embedding）**：①匿名 404（私有仓库）→ `token` query 参数以 `Authorization: Bearer` 发初始 resolve 请求（302 后 CDN URL 自带时效 auth_key 签名，无需再认证）；②**修复 [M] CDN UA 黑名单**——reqwest 默认 UA 被阿里 CDN 拒（`denied by UA ACL = blacklist`，官方 Python SDK 同样因此发 Chrome UA）→ `MODELSCOPE_UA` 常量（Chrome UA）仅对 modelscope 源附加；③**修复 [M] total 回退**——modelscope HEAD 无 Content-Length → GET 响应（重定向后）content_length 兜底（惠及所有 HTTP 源）；④live 测试全链路通过（91MB F2LLM-v2-80M.gguf，4.5s，字节校验 + GGUF 魔数断言）。**安全注意**：token 明文写在 deploy.json（随应用分发），仅用于用户自有私有仓库场景。
- **真机验证**：live 测试（`#[ignore]`，gitee→GitHub）——gitee 免费版 **LFS batch API 报付费错误**（"LFS only supported repository in paid or trial enterprise"，model.gguf 119MB 超 gitee 非 LFS 单文件限制才被迫 LFS）；**GitHub 同内容分支全链路通过**（gix + git-lfs smudge 拉到真实 113MiB GGUF，1248s，字节计数推进、model.gguf 在根、>1MB 断言过）。deploy.json `bekko/v1-a8m` 追加 `git` 源（指向 GitHub 分支）作演示，默认源保持原直链。
- **deploy.json 全量接入 ModelScope 源（2026-10-30，用户要求放第一位）**：全部 5 个 size 目录（F2LLM/v2-160M、F2LLM/v2-80M、bekko/v1-a25m、bekko/v1-a8m、granite/97m-r2）的 `downloadUrls` 首位插入 `modelscope` 源（指向用户私有仓库 skrstop4086824/MCPHub-Desktop-Embedding 的对应 gguf 文件 + token），5 个 URL 全部实测 302 可下载；原 github/huggingface/hf-mirror 源保持为回退。**末位追加 `atomgit-git` 源**（`https://atomgit.com/skrstop/MCPHub-Desktop.git?useGit=true&branch=embedding-{模型名}`，分支名与模型一一对应）——当前 atomgit 侧 LFS 对象未上传（`lfs_objects_size: 0`），该源在用户补传 `git lfs push` 前会失败并回退，补传后自动可用。
- **测试**：+14 单测（useGit=true/1、branch decode、无 useGit 各形态不算 git、无 branch 用默认、query 剥离、LFS 指针解析/拒绝/坏 oid、batch URL 形态、modelscope 解析/revision+编码 file/token/负形态）+ 2 live（ignored：内置 LFS 全链路 + modelscope 私有仓库 token 全链路）；cargo test --lib **319 passed**；cargo check 0 错 0 警。
- **影响功能点与结果**：模型下载新增 Git 仓库源形态（useGit=true 判定 + branch 分支 + 进度/取消/回退/LFS 防御）。**用户需重启生效**；使用 git 源需本机 git-lfs（LFS 仓库）。

## 5. 已知问题与解决方案

| 问题 | 解决 |
| --- | --- |
| Cargo 访问 crates.io 慢/卡 | sparse 协议（`src-tauri/.cargo/config.toml`） |
| sqlx `query!` 宏需 DATABASE_URL | 全部用 `sqlx::query()` 非宏 API |
| SSE 连接失败 | sse_transport 正确跟踪 event 类型，支持多种 endpoint 格式 |
| MCP 用系统 Node/Python | runtime_env 版本隔离 + `resolve_command()` |
| FTS 同事务 / clear_logs 死锁 | 只用 `clear_table_tx` 同事务版本（pool 版已删） |
| React state 原地突变被 Object.is 吞更新 | Set/Map 不可变更新（复制后增删） |

---

## 6. 当前状态与待办

### 已完成（节选，全量见 [agent_20260924.md](doc/agent_20260924.md) §7）

基础架构 / 全部 Tauri 命令 / 前端适配器 / 托盘 / 免登录 / 运行时版本管理 / 内置 HTTP 服务器 / Bearer Keys / Prompts & Resources / Activity Log / Market / Registry & Cloud Proxy / SSE 改进 / DB 版本化迁移 / OpenAPI 传输 / starting 状态 / 日志清理 / 工具禁用同步 / Context Footprint / 系统日志面板 / Splash / stdio 下载进度与更新检测（3.5.1）/ 启动更新检查 + Markdown release notes + 安装进度可视化（3.2）/ 版本号四源同步 / on-demand 按需启动（3.5.3）/ stderr 诊断（3.4.5）/ 无谓重连避免 + proxy 持久化（3.5.4）/ FTS5 全文索引 + 活动日志筛选 + 日志检索（3.4.4）/ RAG 全功能族（3.6）/ OpenAPI 兼容端点（3.3）/ agent catalog 补齐（3.7）/ OAuth 上下游（3.10）

### 待办

- [x] ~~Smart Routing（智能路由）~~（已于 2026-09-26 Phase 1-4 完成，见 §3.8）
- [x] OAuth（服务器级上游客户端 + MCPHub 作为 OAuth Provider，3.10；登录 SSO 不做）
- [ ] Better Auth 登录集成（不做——本地工具维持账密 + skipAuth）
- [ ] Tool Result Compression
- [x] ~~MCPB/DXT 文件安装~~（已于 2026-10-19 完成，见 §3.11）
- [ ] Templates（配置模板）
- [ ] proxy（Proxychains4）运行时接入
- [x] ~~RAG 树形虚拟滚动~~（已于 2026-11-04 完成，见 §3.6 虚拟滚动行）

### 版本号四源（发布时必须一致）

`src-tauri/tauri.conf.json`（也是 `import.meta.env.PACKAGE_VERSION` 来源）、`src-tauri/Cargo.toml`、根 `package.json`、`frontend/package.json`（+ `Cargo.lock`）。当前 **26.12.1**。

**规则（2026-11-05 起，详见 §4.4）**：`2位年.月份.迭代号`，不跟随 origin tag；同月多次发布迭代号递增，跨月重置为 1；中间位=月份（1-12）保证 ≤255 兼容 WiX MSI（旧「月日」方案 26.1104.1 因 minor=1104>255 打包失败已废弃）；semver 禁前导零（迭代号 `7` 非 `007`）；每次同步/发布收口时四源 + 双 lockfile + `Cargo.lock` 一起更新，changelog 建同名 `doc/upgrade/{版本}.md`。当前 **26.12.1**。

> **第四十三轮（2026-12-05，63ee387e → ad661d34，5 commit）**：**已镜像 1**——#1661（用户复核纠正初判：桌面多用户体系下 prompts/resources 读/执行 IPC 命令无后端门控是真实缺口；结果等价实施——7 个读命令补 require_access(prompts/resources) 读级门控 + require_access_with_skip 注入拆分避免测试翻转共享配置 + 8 例门控测试，8e4cf35；Rust 618 + 前端 2251 全过）；**已等价 2**——#1666（dashboard tools/call 路由优先级：桌面 HTTP 面无该 REST 路由、tauriClient 映射顺序安全 + axum 静态段优先有测试守护）、#1662（个人 bearer key 服务器限定：桌面无 personal key 域，admin key 的 allowed_servers 限定机制已完整——DB 列 + 服务层 + get_allowed_servers 调用时过滤 + UI 多选）；**不镜像 2**——#1665（#1661 引擎 memo 缓存失效，桌面无该缓存）、#1654（Google Cloud Gemini embeddings，用户裁定桌面用本地模型）。另：第二轮 50 轮 UI 全量测试期间修复第 6 个偶发缺陷家族——OAuth clients 列表测试在满载下点击落在状态 flush 间隙（按钮 disabled 点击无效 → waitFor 1000ms 超时），8 处同模式改为等待 `(N)` 数量后缀渲染后再点击（9f006f3）。

> **第四十四轮（2026-12-06，100 轮串行全量测试达成 100/100）**：第 9 次迭代达成，累计修复 7 个新缺陷家族（全部根因修复后从第 1 轮重计）：① vitest 超时余量 20s→60s + VITEST 阶段超时 1200s（负载尖峰，cc1f65b）；② sandbox 并发测试 TOCTOU——断言仅认安静窗口内的拒绝 + 有界重试（b5eb568/fb04002）；③ 文件级 testTimeout 覆盖全局（b615742）；④ **产品缺陷**——Toast id `Date.now()+Math.random()` 浮点精度碰撞（13 位时间戳量级 double 精度 ~0.0005，~0.1%/轮），改单调计数器（c407a5b）；⑤ 终态清除 sleep 余量 100ms→1400ms（52bf6bf）；⑥ 全局 waitFor 超时 5s（setupFiles，250ms 防抖链满载超 1s 默认值，6a1c688/461daec）；⑦ deferred promise 卸载后 reject 记为 Unhandled Rejection——预挂 no-op catch（3128ecb）。报告见 [test_report_100rounds_20261206.md](doc/test_report_100rounds_20261206.md)。

> **2026-12-11 UI 三项（非 origin 同步）**：①启动 splash 配色对齐主题 token——`index.html` splash/`html,body` 底色由硬编码 `#f3f4f6`/`#111827`（深蓝灰、与主题不符）改为 `--hub-bg` 的 oklch 值（`oklch(0.985 0.002 250)`/`oklch(0.18 0.005 250)`，含 oklch-less 回退），预绘制脚本同步给 `<html>` 加 `.dark`（与 ThemeContext 幂等一致）；②ModelSelector 下拉面板 `minWidth: max(374px,100%)` → `width` + `maxWidth: calc(100vw - 24px)`——shrink-to-fit 让长 description 撑爆面板导致页面横向滚动条，定宽后 `truncate` 生效；③设置页【本地模型】单卡拆为三分区（**本地模型设置**（工具语言+消费方徽章）/**向量模型**（运行状态/模型切换/查询缓存/设备/重载）/**决策模型**（状态/模型切换/决策设备/丢失提示））：`ModelVectorSettings` 改 `part: general|vector|decision` 单组件按段渲染（逻辑零改动）+ 三个具名导出（`LocalModelSettingsSection`/`VectorModelSection`/`DecisionModelSection`，`expanded/onToggle` 与其他分区一致）；`settingsRegistry` id `modelVector` → `localModelSettings|vectorModel|decisionModel`（分区 14→16，DESKTOP_ONLY ×3）；SettingsPage 导航/展开/搜索接线；文案 `settings.localModelSettings`/`settings.vectorModelTitle` ×6（决策复用 `settings.decisionTitle`）。

> **2026-12-11 UI 七项 + 查询向量缓存核查**：①「更新全部stdio」× 徽标红色 → 主题中性灰（`--hub-ink-3`）；②服务器卡工具数蓝边框根因 = `.hub-server-capability-stat.has-new`（#1496 新工具高亮）用 accent 边框——改为边框中性、图标/数值 accent 高亮；③卡片行上下文占用是固定轨道 grid 的一项，`cost` 为 null（MCP 未开）时整项不渲染导致开关/菜单左移一列——现渲染 `visibility:hidden` 占位保列对齐；④消费方徽章（智能路由/知识库）从【本地模型设置】移到【向量模型】卡标题行；⑤决策徽章移除，【决策模型】卡标题行直接显示「已激活/未激活」（`settings.decisionActive/Inactive` ×6）；⑥ModelSelector 模型描述 truncate → 换行（`break-words`，配合面板定宽）；⑦**查询向量缓存核查**（`mv/query_cache.rs`）：配置链路正确（root `mv.queryEmbeddingCache`，前端读写一致）、缓存 key=实际嵌入文本（RAG 渲染前缀后、smart 原文，天然不冲突）、模型切换/reindex 均 `clear()`；**修复 2 个缺陷**——embed 失败路径泄漏 `in_flight` 锁槽（无界增长，现恒释放）、`clear()` 与在途嵌入竞态会把旧模型向量存入新缓存（新增 generation 计数，invalidate 后丢弃过期向量）；核心抽出 `embed_with_cache` 供测试直测（避开共享测试 DB 的配置互扰），4 测试含 2 回归、按 key 断言防并行互扰。

> **2026-12-11 晚间补（数据清理 + 联动 + upgrade 文档）**：①【数据清理】新增【查询向量缓存】冗余入口（仅 `mv.queryEmbeddingCache.enabled` 时显示 TTL 编辑，与【向量模型】卡共用同一配置）——跨分区联动走 `utils/queryCacheSync.ts` 自定义事件（CustomEvent 双向广播，两卡同时挂载也实时同步）；②「最近清理时间」显示 bug：`formatLastCleanup` 原来固定偏好 manual 记录（旧手动时间永远遮蔽新定时记录），改为取 manual/periodic **最新**一条；③定时清理调度加固：`lib.rs` 周期任务从 MCP 启动链尾**前置**到链头（链上挂起不再饿死调度），每轮清理放进子任务 `tokio::spawn` + join（panic 容器化，单轮崩溃不再杀死循环）；④× 徽标再调（灰在白色 primary 按钮上不协调）→ `hub-surface` 底 + `hub-line` 边 + `hub-bg` 描环的随主题反色 chip；工具数 has-new 高亮数值去蓝（仅图标 accent）。新增 `doc/upgrade/26.12.2.md`（43 未推送 commit + 90 未提交文件的完整升级说明）。

> **2026-12-12 三轮全量回归核验（43 未推送 commit + 91 未提交文件，串行「核验→修复→复检」×3）**：三轮均全量（前端 vitest 2262 + tsc + cargo check + cargo test 636）+ 全方位代码/UI 交互/逻辑/配置/接口审查（疑点对照 mcphub-origin 上游串行核查）。共核实修复 **22 处缺陷**（另有 1 项「技能工具命名」初判为回退缺陷、经用户裁定确认 `skill_*` 是桌面端「按功能域划分前缀」的正确命名（已入 §2 关键规则），最终全链统一为 `skill_*` 并核对一致）：①**#1646 值可见性三连**——search SELECTs 缺 `visible_values` 列（语义翻转后成泄露通道）、ServerForm 合并基线把「未设置=全可见」当全隐藏（未触碰值二次保存被静默删除）、hiddenValues 挂 ServerInfo 顶层被 toFrontendServer 丢弃（隐藏键无 retain 行→保存即丢）；②**credentialTemplate 安全四连**——url 槽空 allowed 绕 SSRF 白名单、URL 任意占位符替换可被自定义绑定重定向劫持（改上游 resolveCredentialUrl 语义：URL 仅替换已声明且过白名单的 `{{url.NAME}}`，fail-closed）、服务器改名级联漏 `credential_bindings`（绑定永久失联注入静默失效）、per-session 隔离客户端以 admin 身份构建（把 admin 绑定值注入用户连接，session_pool 线程化 user 身份修复）；③**技能域八连**——tar `..` 路径穿越任意写、`skill_detail` 把 source 的 `/` 编 %2F（详情永败）+ 失败不降级 + 20k 字节切片跨界 panic（release `panic=abort` 直接崩应用，改字符边界截断）、非 admin 保存静默解绑他人链接分组（preserve-unmutable 改快照并集）、关联 id/name 双形态保存即丢（前端归一化）、`update_skill_sharing` 不通知 tools/list、`list_skill_files` 缺 skill_visible 门控、发现页模糊匹配误删/删先于导入/双 toast、远程导入全失败报成功/导入后列表不刷新；④**UI/交互四连**——URL 占位符光标插入失效（缺 `data-insert-target`）、凭据编辑改名产生双绑定、传输切换槽位 target 显示与存储失配、header 槽大小写重复注入；⑤**统计/配置四连**——`get_group_costs` smart 通道空 servers 列表每组同值（改按 `$smart/{group}` compute_scope）、group_tools/list_group_tools 策略作用域 `(None,None)` 与调用面不一致、settings 导出/导入丢 credentialTemplate、版本四源漂移（frontend 26.11.25/26.11.23 vs 26.12.1）+ 文档版本说明错误。附回归测试 6 例（pool 凭据 3：url fail-closed/URL 占位符限定/header 大小写覆盖；ServerForm 2：可见性合并基线/隐藏键 retain 往返；skill_discover 1：截断字符边界）。三轮终态：前端 2262/2262、Rust 637/637、tsc 0、cargo check 0 错。
> **2026-12-12 第二轮五轮全量回归核验（S1–S5，串行「核验→修复→复检」×5）**：每轮全量（前端 vitest 2263 + tsc + cargo check + cargo test 640）+ 换视角分区审查（并发/资源、数据完整性、协议一致性、安全授权、UI 状态机、上游 parity、配置/i18n、修复自检）。共核实修复 **13 处缺陷**：①**S1（6）**——凭据轮换/删除不驱逐 principal 客户端（旧值持续注入，set/delete/copy 三命令补 evict）；`resources/read` 无 `skill://` 分支（SEP-2640 核心链路断裂，补 read_skill_resource：文本/blob + visible_skills 门禁）；分组改名/删除不级联 `skills.group_ids`（name 形态被同名新分组静默继承发布=跨属主泄露、id 形态残留致后续保存硬失败，补双形态迁移/清理）；skills 扩展受限路由 -32602（get_info 广告无 scope 感知，改空成功应答=上游 getPublicationFilter 语义）；meta 通道 alias 缺失（search/describe/call 与桥接面命名不一致，resolve_tool_with_aliases 最长前缀 + alias→server 映射）+ alias 歧义无校验（tools/list 校验扩到 alias 成员）；改名级联 credential_bindings 无回归测试 + 4 条新路由无测试（补 1 Rust + 1 前端）。②**S2（3）**——**builtin 通道技能工具跨用户越权读**（Internal 全库面 + viewer=None，非 admin 经 Tauri call_tool/$smart meta 通道可读他人私有技能；call_tool_for_principal 透传 viewer + Internal 带 viewer 仍按 skill_visible 过滤 + resolve_tool 排除 skill_* 于 BUILTIN 解析）；EditGroupForm 技能保存错误只在技能页签渲染（Save 跨页签共享，改全局 banner）；DataCleanup 配置拉取失败时无条件写回 mv.queryEmbeddingCache（默认值覆盖真实配置静默关缓存，qCacheLoaded 门控）。③**S3（6）**——**settings 导入绕过 stdio 门控**（非 admin 可导入 command/args 形配置以应用权限执行，import_from_json_with_principal 逐服务器套 #1628 门控）；**spec 下载不继承 security 凭据**（spec URL 与 API 同凭据场景 401，缺省 arm 补 apply_spec_credential）；oauth2 空 token fail-closed + apiKey query/cookie 位置支持（上游 parity）；压缩 log 正则缺 (?m)（纯栈帧输出误判 text）+ CRLF 行分割（5 处改 text.lines()）；部分发布更新清空共享列表（快照 cur_swu/cur_swg 回填）；凭据编辑重名覆盖保护（前端拦截）。④**S4（3）**——技能关联变更（发布编辑器/分组表单）不刷新共享技能库（GroupCard 徽章/GroupsPage chips 停留旧态，补 triggerRefresh ×2）；自编辑用户后 auth.user 停留旧值（域权限门控/归属判断/knownTools 存储键全派生自它，补 reloadAuth）；**resources/list 不聚合上游资源**（Apps 宿主按协议发现 widget 永远为空=能读不能列，补 pool::list_upstream_resources + transport 层 list_resources + strip_mcp_apps_meta）。⑤**S5（1）**——S4 聚合遗漏分组成员资源白名单/每资源禁用门控（list/read 矛盾+越界泄露，补双门控与读取路径同口径）。终态：前端 2263/2263、Rust 640/640、tsc 0、cargo check 0 错。
> **2026-12-12 第三轮五轮全量回归核验（T1–T5，串行「核验→修复→复检」×5，每轮全量测试 + 换视角审查）**：共核实修复 **24 处缺陷**。①**T1（3）**——query 凭据全局静态暂存区（首次 fetch 丢凭据 + 跨服务器污染，改 apply_spec_credential 返回值传递）；DiscoverDialog 重导入先删后导（失败即永久丢失，改后端 `replace_existing` 原子替换：备份 `.{name}.reimport-bak` → copy → 成功删备份/失败恢复）；handle_search_tools 忽略 aliases 参数（分组 scope 下 display name 与 tools/list 不一致，alias 感知映射）。②**T2（12）**——后端门控四连（list_tools 无 servers.view、smart_routing_search 私有分组越权搜索、smart_routing_status/performance、get_http_server_status）；exposeHttp 键缺失 fail-open（改 fail-closed，与 DB 列默认 0 一致）；release 构建启用 devtools feature（移除）；macOS bundle targets 缺 `app`（updater 产物缺失）；DiscoverDialog 四连（详情弹窗 backdrop 冒泡连带关闭、挂载重复请求、installError 跨搜索残留、matchLibrary 宽松匹配误标）；SkillsPage 搜索失败静默吞掉（补 pageError 横幅）+ 部分导入失败静默（补 importPartialFailure toast ×2）；zh/vi/tr 复数键缺失致英文回退（补 `_other` 族 + 6 语言 importPartialFailure）；skill_mcp_tools 陈旧 mcphub_ 注释。③**T3（5）**——disconnect/evict 无界 client Mutex 等待（慢工具调用期间禁用/删除/换凭据命令挂起最长 600s；pool/principal_pool/session_pool/on_demand 四处改 5s 有界等待 + 超时转后台 disconnect）；skill 导入/导出 mark-ok 失败被吞（行停留 pending 被下次启动 reconcile 连同已装目录删除，改失败分支 + 恢复备份）；re-import 备份恢复失败静默（错误信息附备份路径）；分组名不 trim 入库（scope 不可达/同名歧义）；库目录创建失败被吞（改传播）。④**T4（7）**——HTTP Basic 凭据未 base64（上游 #1079 parity，补 basic_auth_value 预编码判定）；CredentialSlot 缺 `prefix` 字段（上游 parity，前后端补齐 + 幂等守卫防双重前缀）；search_tools limit 钳制随 max_results 收缩（改上游 [1,100]）；连接初始化超时 120s→300s（冷启动 stdio parity）；前端 401 重定向忽略 basePath（子路径部署 404 + 登录页反复刷新）；DeleteDialog 无 Esc/aria/busy（对齐 ConfirmDialog）；ServerForm Esc 与放弃确认双重响应（绕过确认丢编辑）。⑤**T5（6，修复自检轮）**——replace_existing 撞 skills.dir_name UNIQUE 必然失败（补旧行级联删除 + FTS）；mark-ok 失败分支不恢复备份（补恢复 + 备份路径提示）；session_pool/on_demand 前置清理仍无界锁（补同模式有界等待）；前导 `.` 目录名可撞备份名（导入校验拒绝隐藏目录）；前端 CredentialSlot 类型补 prefix。**记录为刻意差异（不修）**：tools/call、prompts/get、resources/read 的 not-found 返回协议错误而非 isError 结果（桌面端 REST 层依赖 `[tool-not-found]` sentinel 做 404 分类，改动破坏 REST 契约）；oauth2 client-credentials 动态取 token、API 调用路径 query/cookie apiKey（rmcp-openapi 库限制，已文档化）；相似度阈值启发式（上游注释标注 pending decision）。终态：前端 2263/2263、Rust 640/640、tsc 0、cargo check 0 错。
> **2026-12-14 第六轮三轮全量回归核验（X1–X3，串行「核验→修复→复检」×3）**：共核实修复 **14 处缺陷**。①**X1 前端渲染/数据展示（7）**——BearerKeyRow 暗色模式文字不可读（text-gray-900/700 无 dark 色，改 --hub-ink 变量 ×12）；滑杆数字框无法键入小数（受控 toFixed 回写吞 "0."，三组件改编辑期草稿 state + blur 提交，测试补 blur 断言）；搜索/过滤不重置页码（4 页面补 setPage(1)，此前落点页错误+无效请求）；DynamicForm number NaN 传播（渲染 "NaN"、JSON.stringify 序列化为 null，补 NaN 守卫）；registry 非法日期渲染 "NaN/NaN/NaN"（new Date 不抛异常，try/catch 是死代码，补 getTime 检查）+ "vundefined"（version 缺失守卫）；SkillsPage 错误横幅硬编码深红暗色低对比（改 --hub-err）。②**X2 智能路由 $smart 通道（4）**——客户端 limit 被服务端 max_results 静默截断且与过滤路径行为不一致（改 origin parity 钳 [1,100]，两路径统一）；字符串型 limit 静默落默认值（补数字串解析，上游 parseInt parity）；meta 通道多 server scope 接受裸工具名（list/call 面不一致+同名工具错路由，多候选时要求前缀名）；describe 输出名未走 alias 映射（与 search 广告标识不一致，三面统一）。③**X3 终局自检+parity（3）**——X2 改动后过期注释误导维护（search.rs + SmartSearchDialog 三处更新）；activity_log 三个单列索引成复合索引严格前缀（repair_schema 幂等 DROP，与 decision_history 同标准）；builtin prompt/resource 创建校验弱于上游（空 template/uri/content 直连 IPC 可建脏数据，补非空校验）。**自检通过项**：滑杆 draft 与 range 拖动无冲突路径、搜索复位页码全站一致、oauth consent loopback 守卫不破坏本机流程、repair_schema 幂等、user delete 事务锁序、CSP img-src https: 影响面、describe alias 名回填 call 闭环。终态：前端 2263/2263、Rust 640/640、tsc 0、cargo check 0 错。
> **2026-12-13 第五轮十轮全量回归核验（W1–W10，串行「核验→修复→复检」×10，每轮全量测试 + 换视角审查）**：共核实修复 **38 处缺陷**。①**W1 错误处理（1）**——卸载活跃 runtime 版本后 DB 持久化失败被吞（补 log::warn）。②**W2 Tauri IPC 面（4）**——CSP null（webview 无 script-src 限制，markdown 渲染链一旦 XSS 即可调用全部 217 个 IPC 命令，改严格 CSP + devCsp 分离）；死通知插件（Cargo+lib.rs+capability 移除）；dialog capability 冗余收敛；tray 4 处 Mutex 中毒恢复。③**W3 构建/打包（3）**——vite 生产 sourcemap 泄漏全部前端源码进安装包（改 false）；Windows Authenticode timestampUrl 空置（补 digicert RFC3161）；（记录不修：runtimes/rag 基线打包靠约定防护、updater 单 endpoint、tauri.models.json 生成物入库）。④**W4 文件系统/路径（7）**——Python 健康检查清理前缀误删全部同 major 版本（`cpython-3` 命中 `cpython-3.9-*`，改 `-`/`.` 边界精确匹配）；远程技能临时目录 pid 命名可被同机用户抢占（供应链篡改，改 UUID+独占创建+0700+错误即清）；rag git 临时根固定名可投毒（OnceLock 进程随机根）；ssh wrapper 目录 create→chmod 窗口世界可读（独占创建+立即 0700）；技能导入跟随源内 symlink 把 `notes→~/.ssh` 拷入库（逃逸根即拒绝）；settings 导出非原子+0644（tmp+rename+0600）；Windows 保留设备名/尾随点空格（valid_dir_name+validate_server_name 拦截）+ 服务器名大小写折叠唯一性（macOS/Win FS 碰撞互删提取目录）。⑤**W5 技能域（9）**——re-import 绕过归属守卫可劫持/摧毁他人技能（import_skills_for_principal + can_edit_skill）；启动不刷新 delivery 缓存（skills 扩展宣告失效直到首次技能操作）；全链路无体积上限（导入 512 文件/16MiB、读取 8/32MiB 预检、tarball 64MiB，上游 parity）；reconcile 库目录缺失时全量清空技能（lib_exists 守卫）；uninstall 无 export 行也动 FS（precheck）；skill uri 前缀不匹配静默回退 SKILL.md（改报错）；远程 URL 坐标字符集校验（%2F/.. 改写 api 路径）；下载失败泄漏临时目录；stale-exports 把路径解析失败当已删。⑥**W6 RAG 域（5）**——外部文件先整读后校验（GB 级 original 经 batch update 自动触发 OOM，三处读前 metadata 预检）；reindex 非原子（delete 成功 add 失败=静默不可检索，补旧 chunks 回滚+双失败清零 chunk_count）；meta 写失败留永久孤儿向量（补偿 delete_by_doc）；search 无查询长度上限（CJK bigram 展开数十万 LIKE，截 8KB）；md5 同步全量读占住 executor（block_in_place）。⑦**W7 认证/会话（4）**——降权 admin 旧 token 续持 admin 权限 24h（verify_token_fresh 复核 DB role）；默认密码强制改密弹窗是死代码（LoginResponse 从不携带 isUsingDefaultPassword，补检测）；自助改密跳过强度校验；改密后当前会话被静默踢出（重签 token 写回 SessionState）。（记录不修：登录限流——IPC-only 面。）⑧**W8 DB（3）**——用户删除的分享级联在事务外读-改-写（并发分享编辑被旧快照整体覆盖，移入 BEGIN IMMEDIATE + conn 变体）；idx_decision_history_created 冗余索引写放大（repair_schema 幂等 DROP）；activity_log 过滤+深分页复合索引（server/group/key_name+created_at DESC）。⑨**W9 HTTP 面（3）**——OAuth consent 无本地身份验证（0.0.0.0 绑定时 LAN 任意主机自助 approve 换全权限 token，page+submit 双 loopback 守卫 + ConnectInfo）；consent 页缺 clickjacking 防护（X-Frame-Options: DENY）。（记录不修：per-connection 超时/慢速攻击、尾随斜杠 404 语义、`group` 字面量遮蔽、REST 限流。）⑩**W10 终局自检（4）**——W5 两项修复因脚本断言中断未落盘（gone-scan 守卫/uninstall precheck 重新应用）；check_import_size 跟随 symlink 可被环形链接挂死（symlink_metadata）；CSP img-src 挡掉 registry 远程图标（补 https:）；reindex 回滚丢 tags（read_chunks_by_doc 回读 tags 列）+ repair_schema 索引失败静默（补 warn）。**记录为刻意差异（不修）**：500 响应体 anyhow 链透传（本地桌面泄露面有限）、refresh_persistent 错误路径目录删除竞态（sweep 兜底）、模型下载无 hash 校验（上游未发布 sha256）。终态：前端 2263/2263、Rust 640/640、tsc 0、cargo check 0 错。
> **2026-12-13 第四轮五轮全量回归核验（U1–U5，串行「核验→修复→复检」×5，每轮全量测试 + 换视角审查）**：共核实修复 **47 处缺陷**。①**U1 安全深查（12）**——授权矩阵补全：list_tools/call_tool 加 server_visible、toggle/reload/reinstall_server 加 can_edit_server（fail-closed not found）、export_skills_to_agents/uninstall_skill 加 can_edit_skill（导出他人 private 技能=带出全文）、server_tool_config 6 写命令加归属守卫、get_server_costs/get_group_costs 加门控+可见性过滤、list_server_item_configs 加 servers.view、log_event 加 activity.view（防日志伪造）、open_path_in_explorer 加 canonicalize 白名单（防 `..` 绕过浏览 ~/.ssh）；get_settings 非 admin 脱敏（bearerKeys=[] + llmProviderApiKey=***REDACTED***——settings.* 子权限点可授予非 admin，此前可越权读全局机密）、export_settings 改 require_admin；activity stats/filters 补 owner scope（非 admin 可见全用户服务器/工具/bearer key 名分布）；HTTP 无认证绑定 0.0.0.0 时显著告警（日志+DB）。②**U2 协议+回归自检（9）**——list_tools 全量分支补归属过滤（U1 修复不完整，Some 分支有 else 无）；replace_existing DB 旧行先删后失败不恢复（DB 孤儿：FS 完好 DB 无行，补旧行快照+失败重插 restore_old_row）；get_group_costs 补 group_visible；is_openable_path canonicalize（词法 starts_with 可被 `..` 绕过）；disconnect_all 关机路径 5s 有界（原串行无界，慢调用挂关机 10 分钟×N）；守卫对「服务器不存在」统一 fail-closed；tools/list 补 Tool.title 透传（规范 2025-06-18 §Tools，此前静默丢弃）+ pinned 分支补 title/_meta（MCP Apps ui hints 经 $smart 丢失）；mcp_manager 两个后台循环（session rebuild 30s + #1385 backoff 1s）tick 子任务 panic 隔离（一次 panic 永久杀死自动重连且无日志）；app_logger 写线程 catch_unwind（panic 后所有 DB 日志静默丢失）；kill_process_tree SIGTERM 后 500ms 升级 SIGKILL（忽略 SIGTERM 的 Node 进程残留）；httpPort 写侧校验 1-65535 + 读侧字符串容忍（"3000" 此前静默绑 23333 而 UI 显示 3000）；前端 exposeHttp 默认 true→false（与后端 fail-closed 对齐，全新安装 UI 谎报暴露状态）。③**U3 启动/i18n（10）**——ReindexDialog 进度单位硬编码「块」+ RagPage「部分选中」tooltip（补 6 语言 chunksUnit/partialSelected）；locale 复数键漂移（tr 补 _one、en 补 _many）；清理 21 处生产 console.log（含启动配置全量 dump、完整分组载荷）；（记录不修：全局后端错误串翻译层——大重构，userErrors.ts 模式待推广；崩溃后 stdio 子进程孤儿清扫——需 pid 文件机制）。④**U4 渲染安全+REST（8）**——safeExternalUrl 协议白名单（registry/market/更新源远端可控 URL 直入 `<a href>`，javascript: 不被 document 拦截器覆盖，点击即在应用 origin 执行；5 个 href 点 + openExternal web 回退 + AboutDialog changelog + ServerCard 空 href 跳过渲染）；scrub_credentials 补 execute_openapi_impl/smart_rest_call 两处错误路径（R28 对齐，错误串含带凭据 URL）；**REST user-key 归属守卫**（IPC 与 REST 授权不同口径：user bearer key 可对他人 private 服务器 call_tool/枚举工具面/断连 OAuth——补 rest_data_principal + server_visible/can_edit_server 于 call_server_tool/call_group_tool（含 on-demand 唤醒回退路径）/execute_openapi_impl/list_servers/list_server_tools/oauth connect+disconnect）。⑤**U5 修复自检（8）**——copy 失败分支 restore_old_row 在 pending 行未删时调用（INSERT OR IGNORE 撞 UNIQUE 静默失效，调整顺序先删后恢复）；session_rebuild tick 的 for 内 continue 误改 return（一台 on-demand/remote 服务器中断整轮 rebuild，改回 continue）；call_group_tool 回退路径绕过归属守卫（补同口径过滤）；REST list 面补守卫+fail-closed；interceptors 残留 console.log 打印含 Authorization 的 config（DEV 门控）。**记录为刻意差异（不修）**：legacy 协商版本 batch 请求拒绝（注释记录）、2025-03-26 会话收越版本字段、ui:// subscribe 无存在性校验、hub_admin_gate 匿名放行（skipAuth 语义）、全局错误翻译层、子进程孤儿清扫。终态：前端 2263/2263、Rust 640/640、tsc 0、cargo check 0 错。
> **2026-12-13 第五轮五轮全量回归核验（V1–V5，串行「核验→修复→复检」×5，每轮全量测试 + 换视角审查）**：共核实修复 **21 处缺陷**。①**V1 性能+依赖（12）**——tool_result_compression 每行重编译 fancy_regex（搜索类 1000 行输出 ≈3000 次编译，静态 REGEX_PATTERNS + OnceLock 缓存 re()）；write_activity_ctx bearer_key_service::list_all() 全表扫（改 get_owner_by_id 单查）；rmcp_bridge log_call_activity 内联 await 阻塞工具返回路径（改 tokio::spawn 异步落库）；activity_log 补 group_name/key_name（v21）+ username（v49，列同轮添加）索引；tauri-plugin-fs 死插件移除（Cargo.toml + lib.rs init）；image-ico 未用 feature 移除；pnpm-lock.yaml 双锁文件删除；root package-lock 版本同步；前端 6 个未用依赖删除（zod/@radix-ui/react-accordion/class-variance-authority/tailwind-scrollbar-hide/@tailwindcss/line-clamp；autoprefixer 为误报保留——postcss.config.js 实际使用）；AGENTS.md 移除 ORT_SKIP_DOWNLOAD 化石；registered.txt 死文件删除。**记录不修**：updater 私钥入库（需用户轮换密钥对，🔴）、config_service::get() 热路径无缓存（大改动）。②**V2 前端交互（5）**——**window.confirm/prompt 在 wry/WKWebView 恒失效**（confirm 恒 false → 凭据/bearer key 永远无法删除、prompt 恒 null → 复制/封禁功能死；改应用内 ConfirmDialog + 新建 InputDialog，4 处接线 + 测试改造）；ImportDialog 手选目录 selection key 用 dirName（两个文件夹同名技能串选/静默丢弃，改 path 唯一键 + indexOf 解析）；CredentialsSection 取消不清编辑字段（明文密钥残留跨服务器误存）；DiscoverDialog 提交与 300ms 防抖双发（submit 清 timer）；EditGroupForm skillSaveError 不随重试清除。③**V3 并发/一致性（4+1）**——kill_process_tree 在 async 上下文阻塞 500ms/worker（补 kill_process_tree_async：tokio sleep + Windows taskkill wait，disconnect 改用）；**删除用户不吊销其个人 bearer key**（已删账号 key 仍可认证，delete_by_username 同事务 DELETE + usage 级联）；cleanup_all 关机路径忙超时转后台任务随 runtime drop 丢弃（孙进程孤儿，补 8s 有界 join 宽限）；user_service::delete(user_id) 无守卫死代码删除。④**V4 上游 parity（4）**——GET query boolean 强转吞非法值（`?draft=yes` 静默传 false，改 origin parity 未识别串原样保留）；array/object 分支缺 JSON 串解析（`?tags=["a","b"]` 包成单元素字符串数组、`?opts={"a":1}` 传字符串；补 parseJsonArray + JSON.parse parity）；bearer token 熵 122bit（uuid v4）低于上游 256bit（改 32 字节随机 hex）；groups create/update 缺重复暴露名/服务器存在性校验（alias 冲突延迟到 tools/list -32603，补 validate_group_servers）。**记录为刻意差异（不修）**：resources/templates/list 未实现（桌面端 resources/list 本身 builtin-only 范围决策，templates 与之一致）；openapi group/servers 过滤已实现（审查误报）。⑤**V5 修复自检+交叉缝隙（5）**——**分组成员校验无主体可见性**（非 admin owner 可写入他人 private 服务器经 group scope 越权访问 + update 整体替换静默丢弃不可见成员；补 merge_servers_for_principal：server_visible 过滤 + 不可见成员保留 + 暴露名查重，commands create/update 接线）；JSON array 分支 filter_map 丢非字符串元素（`?tags=[1,2,3]` 落入逗号分支被破坏，改原样保留 + 空数组返回 []）；object 分支放宽为任意合法 JSON（upstream JSON.parse parity）；bearer key 吊销移入 BEGIN IMMEDIATE 事务 + 补 bearer_key_usage 级联；InputDialog Enter 挂遮罩层冒泡误提交（焦点在取消按钮按 Enter 变确认，改仅 input 响应 Enter）。终态：前端 2263/2263、Rust 640/640、tsc 0、cargo check 0 错。
