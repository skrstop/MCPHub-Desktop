## Round 1（2026-11-21，全量复核 Round 1/100，全新上下文）

复核面：`git diff` 38 修改文件 + 8 未跟踪新文件；上游参照 mcphub-origin 3edd3ba(#1507 tags)/6f9b1ca(#1482 nullable)/8758fb4(#1492 icon-btn)/3ca8eb0(#1504 零值中性色)。逐文件读取 diff 全文 + 与 origin 对应 commit 逐 hunk 比对；验证：vitest 3 个新测试文件 32 passed、cargo test tag 9 passed / openapi 55 passed。

### 逐文件结论

**Rust（9 文件）**
- `src-tauri/src/db/migration.rs`：TARGET_VERSION 41→42；migrate_v42 用 pragma_table_info 幂等加 `servers.tags TEXT`；新增 v42 测试（NULL 直插/JSON 读写/重跑幂等）。✅ 正确，origin 0009-server-tags.sql parity。
- `src-tauri/src/models/server.rs`：`ServerConfig.tags: Option<Vec<String>>`（serde default+skip_serializing_if）；`normalize_tags` trim/空白折叠/大小写去重/UTF-16 长度≤64（对齐 JS String.length）/空→None；4 个单测含 serde 往返。✅ 与 origin normalizeServerTags 语义逐条对齐（类型校验由反序列化承担，等价）。
- `src-tauri/src/services/server_service.rs`：7 处 SELECT 补 tags 列；like_search 加第三 bind（COALESCE(tags,'[]') LIKE）；server_fts_text 拼 tags（与列写入同源规范化 tags_normalized_json）；create/update INSERT/UPDATE 补 tags bind 且占位符计数正确（22/22）；map_row 防御读（坏 JSON warn→untagged，不炸整表，origin readStoredServerTags parity）。✅
- `src-tauri/src/services/openapi_schema.rs`：`from_openapi_schema`（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ `normalize_spec_nullable`（schema/schemas/definitions 节点转换，其余递归）+ 深度上限 128（超限原样返回，防 Rust 栈溢出 abort）；11 个新测试含深嵌套不 abort。✅ 与 origin fromOpenApiSchema 逐语义对齐，深度上限为合理的桌面端加固。
- `src-tauri/src/services/settings_import.rs`：RawServerConfig.tags + 导入时 normalize（非法 warn 丢弃，不 fail 整机，create() 再兜底）。✅ 刻意宽松于前端导入，注释已说明理由。
- `src-tauri/src/mcp/openapi_transport.rs`：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（幂等，双重规范化无害）。✅ origin #1482 在 openapi.ts 的同位镜像。
- `src-tauri/src/commands/servers.rs`：`server_matches_tag`（空 key 全匹配/大小写不敏感精确/无 tags 不匹配）；search_servers 新增 tag 参数，分页前过滤；token 计数 hay 拼 tags；to_connection_relevant 剥离 "tags"（编辑标签不触发重连，origin comparable() 剥 tags parity）；3 个 tag_filter 测试。✅
- `src-tauri/src/commands/config.rs`：get_server_config_for_copy / export_settings 输出 tags（untagged 为 null）。✅ 前端 jsonImport 已容忍 null（有测试覆盖往返）。
- `src-tauri/src/rag/service.rs`：builtin_server_info 补 `tags: None`。✅ 编译必需，正确。

**前端（16 文件）**
- `utils/serverTags.ts`（新）：与 origin 3edd3ba 版逐字节一致（仅多镜像注释）。✅
- `components/ui/TagInput.tsx`（新）：与 origin 逐字节一致（仅多注释）；Enter/逗号/IME isComposing+keyCode 229/Backspace 删尾/datalist/maxLength。✅
- `utils/serverFilters.ts`：filterServers/selectServerPage 加 tag 参数，haystack 含 tags；与 origin hunk 一致。✅
- `utils/serverFormPayload.ts`：`tags: normalizeTags(formData.tags)`，与 origin 一致；空数组经 Rust 归一为 NULL。✅
- `utils/jsonImport.ts`：KNOWN_KEYS 加 'tags'；校验非数组/非字符串/超长拒绝；桌面用 `!= null`（origin 用 `!== undefined`）——刻意更宽以容忍 export 的 `"tags": null` 往返，有专门测试（cross-review A #1）。✅ 合理偏差。
- `utils/tauriClient.ts`：servers/search 映射补 `tag: b?.tag ?? ''`。✅ 唯一调用方。
- `types/index.ts`：ServerConfig.tags / ServerFormData.tags。✅
- `components/ServerForm.tsx`：TagInput 集成 + 初始 tags normalize + 建议来自 allServers。✅
- `components/ServerCard.tsx`：标签展示（hub-tag），与 origin hunk 一致。✅
- `components/JSONImportForm.tsx`：预览显示 tags，与 origin 一致（缩进差异为桌面既有格式）。✅
- `contexts/ServerContext.tsx`：hasLoadedServers（成功才置 true，失败/未登录置 false——避免瞬时失败误清 tag 筛选），与 origin 语义一致。✅
- `pages/ServersPage.tsx`：`?tag=` URL 持久化（replace）、tabCounts 联动、tagOptions（不含 search 收窄，与 origin 同）、后端搜索透传 tag、shouldClearTagFilter 自动清除。✅ 与 origin 逐 hunk 对齐（桌面额外把 tag 传入 Rust 搜索路径，属桌面架构必需扩展）。
- `pages/Dashboard.tsx` / `pages/ActivityPage.tsx`：零值 → var(--hub-ink)，与 origin 3ca8eb0 一致；非数值 value（'—'、字符串）不受影响。✅
- `ui/LanguageSwitch.tsx` / `ui/ThemeSwitch.tsx`：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致；hub-icon-btn 类在 index.css 已存在。✅

**locales / 版本 / 文档**
- locales 六语言（en/zh/es/fr/tr/vi）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 更新，六语言键完整无缺漏。✅
- 版本 26.11.15 四源一致：package.json、frontend/package.json、Cargo.toml、tauri.conf.json（lock 文件同步）。✅
- `doc/upgrade/26.11.15.md`：四镜像 + 17 不镜像条目与 AGENTS.md §4.4 第三十轮记录一致。✅
- `AGENTS.md` §4.4：基线 874b72a、台账追加 17 项、验证数据（cargo 469/tsc 0/vitest 229）。✅
- `README.md`：与 tags 无关的文档刷新（智能路由/本地模型描述），属改动集内既有变更，无错误。
- 新测试文件 serverTags.test.ts / serverFilters.test.ts / serverTagsImport.test.ts：32 用例全过，覆盖规范化/筛选/导入校验/null 容忍。

### 新发现

- [L] src-tauri/src/services/openapi_schema.rs:398（normalize_spec_nullable）：该函数自身递归无深度上限（与 from_openapi_schema_depth 不同）。实际不可达：spec 均经 serde_json 解析获得，其默认 128 层递归限制已封顶；但若未来 spec 来源改为手工构造 Value 则失去保护。建议：给 normalize_spec_nullable 加同款 depth 参数（防御性，非缺陷）。
- [L] src-tauri/src/services/server_service.rs:118（like_search）：tags 以原始 JSON 文本参与 LIKE，搜索键含 `[`/`"`/`]` 等标点可假阳性命中所有带 tags 行（如搜 `["`）。桌面特有降级路径，origin 无同型代码；影响仅限相关度降级搜索的假阳性，建议后续对 JSON 标点转义或仅匹配 tag 文本。

除上述 2 条 [L] 观察外，全量审查无新发现：无 [H]/[M] 问题；origin parity、serde 往返、i18n 键完整性、迁移幂等性、连接相关性剥离均验证通过。

## Round 2（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + 相关 origin 源码对照 + 定向测试运行）：

**Rust（9 文件）**
- db/migration.rs：v42 迁移幂等（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、fresh-DB 测试含直插/直查/重跑幂等 — 正确，与 origin 0009-server-tags.sql 语义一致。✅
- models/server.rs：`tags: Option<Vec<String>>`（default+skip_serializing_if none，serde 往返测试覆盖）；`normalize_tags` trim/空白折叠/大小写去重/UTF-16 长度≤64（对齐 JS String.length）/空→None，4 个单测 — 与 origin serverConfigPersistence.normalizeServerTags 逐语义对齐。✅
- services/server_service.rs：7 处 SELECT 补 tags 列、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列写入，单一事实源）、server_fts_text 追加 tags、like_search 第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御性读（坏 JSON warn+untagged，不炸整表）— 正确。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable+string type→[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写、非对象透传）；深度上限 128 为对 JS 的安全加固（Rust 栈溢出不可捕获），测试验证超限片段原样保留。✅
- services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非法 warn 丢弃而非拒绝整服务器，注释已说明与前端 JSON 导入的宽严差异系有意）— 合理。✅
- services/rmcp_bridge.rs：本轮 diff 无改动（任务清单列入但 git diff 未含此文件；tags 经 ServerConfig serde 自动透传）。✅
- commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/无标签不匹配）、search_servers 新增 tag 参数分页前过滤、token 计数 hay 含 tags、to_connection_relevant 黑名单加 "tags"（对齐 origin CONNECTION_RELEVANT_CONFIG_FIELDS 白名单不含 tags 的效果）— 正确，3 个单测。✅
- commands/config.rs：copy/export 两处 json! 加 "tags"（None 序列化为显式 null，导入侧两侧均容忍）— 可用。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输出前 from_openapi_schema 双保险 — 与 origin #1482 意图一致且更完备（覆盖 rmcp-openapi 调用时 jsonschema 校验）。✅
- （rag/service.rs：builtin_server_info 补 tags: None — 编译必需，正确。）

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin frontend/src/utils/serverTags.ts 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags — 与 origin 一致。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags) — 与 origin 一致。✅
- utils/jsonImport.ts：非数组/非字符串拒绝、超长拒绝、normalize 后空则不设 — 与 origin 一致；唯一微差：`config.tags != null` vs origin `!== undefined`（null 时桌面静默跳过、origin 报 issue），见 [L-1]。
- utils/tauriClient.ts：servers/search 映射补 tag 参数 — 正确。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags — 正确。✅
- components/ui/TagInput.tsx（新）：与 origin TagInput.tsx 逐字节一致（IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist、maxLength=64）。✅
- components/ServerForm.tsx：TagInput 集成 + 初始 tags normalize + 建议来自 allServers — 正确。✅
- components/ServerCard.tsx：getServerTagList 展示标签 — 正确。✅
- components/JSONImportForm.tsx：预览展示 tags — 正确。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true、无服务器 false）— 正确，供 tag 失效自动清除门控。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集+选中保留）、后端搜索透传 tag、失效自动清除 effect — 正确；typeFilteredServers（桌面特有 typeFilter）替代 origin 的 allServers 属合理适配；切 tag 不重置页码与既有 search/filter 行为一致（safePage 钳制兜底）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色与 origin 3ca8eb0 逐行一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4 与 origin 8758fb4 逐行一致。✅

**其他**
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六语言键路径齐全（es 的 searchPlaceholder 亦在 server.* 下，已用 JSON 解析验证）。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）一致。✅
- doc/upgrade/26.11.15.md、AGENTS.md 第三十轮记录与实际改动面相符。✅
- 新增测试 3 文件 32 用例 vitest 全过；Rust 定向 22 用例（tag/normalize/from_oapi/spec_normalization/v42）全过。

**新发现**
- [L-1] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 与 origin `config.tags !== undefined` 存在微差：tags 显式为 null 时桌面静默跳过校验，origin 会报 "must be an array of strings" issue。建议改为 `!== undefined` 以完全对齐（或保留并记录为有意放宽）。
- [L-2] src-tauri/src/services/openapi_schema.rs:383 normalize_spec_nullable — 递归无深度上限（from_openapi_schema 有 128 上限）。实际风险极低：spec 来自 serde_json 解析（默认 128 层嵌套限制），栈深有界；但若未来 spec 来源改为流式/手工构造则失去保护。建议给 normalize_spec_nullable 加同样的 depth 参数以对称防御。
- [L-3] src-tauri/src/commands/config.rs:408,526 — 导出时 untagged 服务器输出显式 `"tags": null`（origin presenter 经 undefined 省略键）。两侧导入均容忍 null，仅导出文件观感差异；如需逐字节对齐可在 json! 前对 None 省略。

除上述 3 条 [L] 外，全量审查无 [H]/[M] 级新发现。

## Round 3（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对照）：

- src-tauri/src/db/migration.rs — v42 幂等加列（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、fresh-DB 测试含 NULL 读写与重跑幂等。✅ 正确。
- src-tauri/src/models/server.rs — tags 字段 skip_serializing_if=None；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（对齐 origin String.length 语义）/空→None；4 个单测含 serde 往返。✅。
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags 列；create/update 同事务写 tags_json + FTS 文本（同一规范化结果，单一事实源）；like_search 第三 bind COALESCE(tags,'[]')；map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅。
- src-tauri/src/services/openapi_schema.rs — from_openapi_schema 与 origin #1482 逐语义对齐（nullable 无条件剥离、type:[T,"null"]/["null"]、properties/items/additionalProperties/not/allOf/anyOf/oneOf 递归、example/default/enum 不改写）；128 深度上限防 Rust 栈溢出（origin JS RangeError 可捕获，Rust abort 不可，加帽合理）；normalize_spec_nullable 覆盖 schema/schemas/definitions；测试覆盖含深嵌套不 abort。✅。
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入时 normalize，非法告警丢弃（lenient，注释已说明与前端严格路径的取舍）。✅。
- src-tauri/src/mcp/openapi_transport.rs — fetch_spec 后先 normalize_spec_nullable 再生成工具；list_tools 输出再过 from_openapi_schema（幂等双保险）。✅。
- src-tauri/src/rag/service.rs — builtin ServerConfig 补 tags:None（结构体新字段必填）。✅。
- src-tauri/src/commands/servers.rs — server_matches_tag（空 key 全匹配、大小写不敏感精确、untagged 不匹配）；search_servers 新增 tag 参数、token 计数 hay 含 tags、分页前过滤；to_connection_relevant 剥离 tags（对齐 origin comparable() 去 tags，编辑标签不触发重连）；3 个 tag_filter 测试。✅。
- src-tauri/src/commands/config.rs — copy/export 两处 json! 补 "tags"（None→null，见 L-3）。✅ 功能正确。
- frontend/src/utils/serverTags.ts（新）— 与 origin 逐行等价（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- frontend/src/utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，haystack 含 tags；与 origin diff 完全一致。✅。
- frontend/src/utils/serverFormPayload.ts — buildServerPayload tags: normalizeTags(formData.tags)（空数组→Rust 端归一 None→NULL）。✅。
- frontend/src/utils/jsonImport.ts — KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝、空列表不写；`!= null` 与 origin `!== undefined` 微差（L-1，桌面有意放宽）。✅。
- frontend/src/utils/tauriClient.ts — servers/search 映射补 tag 参数（默认 ''）。✅。
- frontend/src/types/index.ts — ServerConfig.tags / ServerFormData.tags。✅。
- frontend/src/components/ui/TagInput.tsx（新）— 与 origin 99 行逐行一致（Enter/逗号/IME isComposing+keyCode 229/Backspace 删尾/datalist/onBlur 提交）。✅。
- frontend/src/components/ServerForm.tsx — TagInput 接入 + 初始 tags normalize + 建议来自 allServers。✅。
- frontend/src/components/ServerCard.tsx — 标签展示（getServerTagList 过滤非字符串，key=tag 唯一）。✅。
- frontend/src/components/JSONImportForm.tsx — 预览展示 tags。✅。
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers 状态（加载成功 true、无服务器 false），与 origin 同构。✅。
- frontend/src/pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（typeFilteredServers 为桌面特有 typeFilter 的合理适配）、shouldClearTagFilter 自动清除、后端/客户端双路径透传 tag。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色，与 3ca8eb0 逐行一致。✅。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4，与 8758fb4 一致。✅。
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，en/zh/es/fr/tr/vi 全部齐备。✅。
- 版本四源 — package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.15，Cargo.lock 同步。✅。
- doc/upgrade/26.11.15.md — 四镜像 + 17 评估条目与 AGENTS.md §4.4 第三十轮记录一致。✅。
- AGENTS.md §4.4 — 基线 874b72a、台账追加、验证数据记录完整。✅。
- README.md — 智能路由/决策模型文档扩充，属本轮前已积累的未提交内容，纯文档无代码影响。

新发现（本轮独立复核，与前轮结论相互印证）：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 比 origin `!== undefined` 宽松：显式 null 静默跳过校验而非报 issue。建议改 `!== undefined` 或记录为有意放宽。
- [L] src-tauri/src/services/openapi_schema.rs:383 — normalize_spec_nullable 递归无深度上限；当前由 serde_json 解析 128 层限制兜底，建议加对称 depth 参数防御未来 spec 来源变化。
- [L] src-tauri/src/commands/config.rs:408,526 — 导出 untagged 服务器输出显式 `"tags": null`（origin 省略键）；两侧导入均容忍，仅文件观感差异。

无 [H]/[M] 级新发现。

## Round 4（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 全文 + origin 对照 + 测试运行）：

**Rust（9 文件）**
- db/migration.rs：v42 加 servers.tags TEXT 列，pragma_table_info 幂等守卫 + 幂等测试；TARGET_VERSION 41→42、apply_migration 分发齐全。✅
- models/server.rs：tags 字段 serde default+skip_serializing_if(None)；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（与 JS String.length 对齐）/空→None；4 个单测含 serde 往返。✅
- services/server_service.rs：7 处 SELECT 补 tags 列；create/update 经 tags_normalized_json 规范化后同事务写列+FTS（server_fts_text 含 tags）；like_search 加 COALESCE(tags,'[]') LIKE 第三绑定；map_row 对坏 JSON tags 降级为 untagged（warn 不失败）；create/update 返回经 get_by_name 回读（规范化一致）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable 剥离、type:[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）；新增 128 层深度帽防原生栈溢出（origin JS RangeError 的 Rust 等价防护）；normalize_spec_nullable 全文档遍历（schema/schemas/definitions 特判）；12 个新测试全过。✅
- services/settings_import.rs：RawServerConfig.tags + 导入时 normalize_tags，非法 warn 丢弃（与前端严格拒绝的有意差异，注释已说明，DB 不变量由 create 再兜底）。✅
- services/rmcp_bridge.rs：本轮无改动（其 get_info 用的是 rmcp 的 ServerConfig，与 models::ServerConfig 无关，无需补字段）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/未打标不匹配）；search_servers 新增 tag 参数、分页前过滤、相关度计数 hay 纳入 tags；to_connection_relevant 剥离 "tags"（编辑标签不触发重连，与 origin comparable() 一致）；3 个过滤单测。✅
- commands/config.rs：get_server_config_for_copy 与 export_settings 均输出 tags（null=未打标，与前端导入 null 容忍形成往返闭环，有测试覆盖）。✅
- mcp/openapi_transport.rs：list_tools 前 normalize_spec_nullable(spec) + 每工具 input_schema 再过 from_openapi_schema（双重应用幂等），广告与调用时校验一致。✅
- rag/service.rs：builtin_server_info 补 tags: None（唯一手工构造点，编译完整性）。✅

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 逐行等价（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 过滤先于 search，haystack 含 tags；与 origin 相同。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 归一 None→NULL）。✅
- utils/jsonImport.ts：tags 校验（非数组/非字符串/超长拒绝）；`!= null` 容忍 null（origin 为 `!== undefined` 会拒绝 null）——有意偏差，export_settings 输出 "tags": null 的往返需要它，测试注明 cross-review A #1。✅（记录为有意偏差）
- utils/tauriClient.ts：servers/search 映射补 tag 透传。✅
- types/index.ts：ServerConfig/ServerFormData 补 tags?: string[]。✅
- components/ui/TagInput.tsx（新）：与 origin 等价（Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229、datalist、onBlur 提交、重复标签静默清 draft——origin 同行为）。✅
- ServerForm.tsx：tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 挂载、建议来自 allServers。✅
- ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）。✅
- JSONImportForm.tsx：预览显示 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（加载成功 true / 无 token false），供 tag 失效自动清除。✅
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 随标签联动、tagOptions/shouldClearTagFilter 自动清除、后端搜索路径透传 tag、客户端路径 selectServerPage 带 tag；与 origin 结构一致（适配桌面双搜索路径）。✅
- Dashboard.tsx / ActivityPage.tsx：零值中性色（origin #1504 等价镜像）。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin #1492 等价镜像）。✅

**其他**
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全，searchPlaceholder 更新；JSON 可解析。✅
- 版本四源（package.json / frontend/package.json / tauri.conf.json / Cargo.toml）均 26.11.15。✅
- doc/upgrade/26.11.15.md：四项镜像 + 17 项不镜像裁定 + 验证数据，与实际改动一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加本轮裁定，与 doc/upgrade 一致。✅
- 新增测试文件（serverTags.test.ts 10 / serverFilters.test.ts 8 / serverTagsImport.test.ts 14）：断言真实行为，非空转。✅

**验证**：cargo test --lib tag 9 passed；openapi/from_oapi 55+7 passed；vitest 三个标签测试文件 32 passed。

**新发现**：
- [L] src-tauri/src/commands/servers.rs:64-70 — search_servers 的原有多行 doc 注释（"Tag filter predicate" 之前的段落）现在附着在 server_matches_tag 上而非 search_servers，属注释错位（纯文档性，无行为影响）。建议：把 search_servers 的 doc 注释移回 #[tauri::command] 上方。
- [L] src-tauri/src/services/server_service.rs:114-118 — like_search 对 tags JSON 列做子串 LIKE，会命中标签的子串（如搜 "ront" 命中 "Frontend"）及 JSON 结构字符；与 name/description 的 LIKE 语义一致且仅为 FTS 降级路径，可接受，仅记录。
- 其余为有意偏差（jsonImport null 容忍、settings_import 宽松导入），均有注释与测试背书。

除上述 2 条 [L] 外，全量审查无新发现。

## Round 5（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + origin 对照 + 测试运行）：

Rust：
- db/migration.rs — v42 迁移幂等（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分派、fresh-DB/重跑测试齐全。✅ 无问题。
- models/server.rs — tags 字段 serde(default/skip_serializing_if)、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64 与 origin JS String.length 语义对齐/空→None）、4 个单测。✅ origin parity。
- services/server_service.rs — 7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 与列，单一事实源）、server_fts_text 追加 tags、like_search 第三 bind + COALESCE(tags,'[]')、map_row 防御读（坏 JSON → warn + untagged，不炸整表）。✅。
- services/openapi_schema.rs — from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable 剥离恒发生、string type 才转数组、properties/items/additionalProperties/not/allOf/anyOf/oneOf 递归、example/default/enum 不改写）；深度帽 128 防原生栈溢出（origin JS RangeError 可捕获，Rust abort 不可，加帽是正确适配）；normalize_spec_nullable 覆盖 schema/schemas/definitions。测试 9+2 全过。✅。
- services/settings_import.rs — RawServerConfig.tags + 导入宽松规范化（非法 warn 丢弃，注释说明与前端严格路径的刻意差异）。✅。
- services/rmcp_bridge.rs — 无 diff；grep 确认其仅用 mcp SDK 的 ServerConfig::new，与本轮 tags 改动无交集，无需改动。✅。
- commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、search_servers 新增 tag 参数（status 后、分页前过滤，total 正确）、haystack 含 tags、to_connection_relevant 剥离列表正确加入 "tags"（该函数为 strip 列表语义，已核实上下文）。3 个 tag_filter 测试过。✅。
- commands/config.rs — get_server_config_for_copy 与 export_settings 均补 "tags"（未脱敏，tags 非敏感，与 origin presenter SAFE_FIELDS 一致）。✅。
- mcp/openapi_transport.rs — fetch_spec 后 normalize_spec_nullable（调用时 jsonschema 校验与 list_tools 广告一致）+ list_tools 输入 schema from_openapi_schema 双重规范化。✅。
- rag/service.rs — builtin_server_info 补 tags: None（编译必需）。✅。

前端：
- utils/serverTags.ts（新）— 与 origin 3edd3ba 版本逐行 diff：仅多 2 行注释，逻辑逐字节一致。✅。
- utils/serverFilters.ts — tag 参数默认 ''（旧调用方不受影响）、tag 过滤在 search 之前、haystack 含 tags。与 origin hunk 一致。✅。
- utils/serverFormPayload.ts — tags: normalizeTags(formData.tags)（空数组→后端归一 None）。与 origin 一致。✅。
- utils/jsonImport.ts — KNOWN_KEYS 加 tags、非数组/非字符串拒绝、超长拒绝（对规范化后长度检查，与 origin 同）。唯一微差：origin 用 `!== undefined`，桌面用 `!= null`（null tags 跳过而非报错）——更宽松，无行为风险。[L] 记录。
- utils/tauriClient.ts — search_servers 映射补 tag（默认 ''），与 Rust 新签名匹配。✅。
- types/index.ts — ServerConfig.tags / ServerFormData.tags。✅。
- components/ui/TagInput.tsx（新）— 与 origin 逐字节一致（Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、onBlur commit）。✅。
- ServerForm.tsx — TagInput 接入、初始 tags normalizeTags、建议来自 allServers。与 origin hunk 一致。✅。
- ServerCard.tsx — 标签展示（getServerTagList 过滤非字符串）。与 origin 一致。✅。
- JSONImportForm.tsx — 预览 tags。与 origin 一致。✅。
- contexts/ServerContext.tsx — hasLoadedServers（成功置 true、空列表早退置 false、错误保持原值）。与 origin 一致。✅。
- pages/ServersPage.tsx — ?tag= URL 持久化（tagKey 归一）、tabCounts 联动、tagOptions/shouldClearTagFilter 自动清除、后端搜索路径透传 tag、依赖数组齐全。桌面在 origin 基础上正确适配了双路径（后端搜索/客户端过滤）。✅。
- Dashboard.tsx / ActivityPage.tsx — 零值中性色，与 origin 3ca8eb0 逐行一致。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅。

locales：六语言均补 5 键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 更新；代码中引用的 i18n 键全部存在，{{tag}} 插值占位符各语言均在。✅。

版本/文档：26.11.15 四源一致（package.json、frontend/package.json、Cargo.toml、tauri.conf.json；lock 文件同步）；doc/upgrade/26.11.15.md 存在且内容与实际改动吻合；AGENTS.md §4.4 第三十轮台账完整（4 镜像 + 17 不镜像裁定 + 验证数据）。README 改动为本轮之前积累的文档工作，与本轮同步无冲突。

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag/from_oapi/spec_normalization/v42 共 19 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 比 origin 的 `!== undefined` 宽松：tags 显式为 null 时静默跳过而非报 issue。无行为风险（null 本就不可用），仅 parity 微差。建议：如追求严格 parity 可改回 `!== undefined`，否则维持。
- [L] src-tauri/src/services/server_service.rs:749-760 — map_row 防御读在 JSON 解析失败时丢弃整个 tags 列，而 origin readStoredServerTags 是逐条过滤（保留合法条目、仅丢非法条目）。桌面列由自身写入、恒为合法 JSON 字符串数组，实际不可达；且桌面读路径不做长度复查（origin 读时会丢超长条目）。理论 parity 微差，实际无影响。建议：维持现状（防御语义已注释），或如需严格 parity 可改为逐条过滤。
- [L] src-tauri/src/mcp/openapi_transport.rs:397-400 — normalize_spec_nullable 遍历整个 spec 文档，任何嵌套在任意位置、键名为 "schema"/"schemas"/"definitions" 的对象都会被 from_openapi_schema_depth 处理（包括 example 内嵌的 schema 形数据）；origin #1482 只对生成的 input schema 应用。范围更宽但方向一致（只把 nullable 转为合法 JSON Schema），对校验一致性无害。建议：维持，已有测试背书。

除上述 3 条 [L] 外，全量审查无新发现。前轮遗留 2 条 [L]（servers.rs doc 注释错位、like_search tags LIKE 子串语义）本轮复核确认仍为纯文档性/可接受，不升级。

## Round 6（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + origin 对照 + 定向测试验证）：

Rust：
- db/migration.rs — v42 迁移幂等（pragma_table_info 防重）、fresh-DB 测试含 NULL 读写与重跑；✅ 无问题。
- models/server.rs — normalize_tags：trim/空白折叠/大小写去重/UTF-16 长度≤64（与 origin JS String.length 语义一致）/空→None；serde skip_serializing_if 往返测试齐；✅。
- services/server_service.rs — 7 处 SELECT 补 tags、create/update 写 tags_json 且 FTS 文本同源规范化、like_search 加 tags LIKE（COALESCE '[]'）、map_row 防御读（坏 JSON 告警降级为 untagged，map_err→ok→flatten 正确）；⚠️ [L] 读路径不逐条校验（origin readStoredServerTags 逐条过滤保留合法项，桌面整列丢弃），语义更粗但安全。
- services/openapi_schema.rs — from_openapi_schema 与 origin #1482 逐语义对齐（nullable 剥离、type 数组、properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）；深度帽 128 + 越界透传测试；normalize_spec_nullable 覆盖 schema/schemas/definitions；⚠️ [L] 递归遍历所有键，example/default 内若含 "schema" 键会被改写（桌面自有扩展，origin 无此全 spec 遍历，极端边界）。
- services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法告警丢弃，lenient 与 origin 存储读路径一致，DB 不变式由 create() 再保证）；✅。
- services/rmcp_bridge.rs — 未改动（其 ServerConfig 为 rmcp 类型，与本轮 models::ServerConfig 无关）；验证无编译影响；✅。
- commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、search_servers 新增 tag 参数分页前过滤、hay 计数含 tags、to_connection_relevant 剥离 tags（origin comparable 同义）；测试齐；✅。
- commands/config.rs — get_server_config_for_copy 与 export_settings 均补 "tags"；serde 往返 null/数组兼容 settings_import 的 Option<Vec<String>>；✅。
- mcp/openapi_transport.rs — fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema；✅。
- rag/service.rs — builtin_server_info 补 tags: None；✅。

前端：
- utils/serverTags.ts（新）— 与 origin 逐行一致（除 mirror 注释）；✅。
- utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，haystack 含 tags；与 origin diff 一致；✅。
- utils/serverFormPayload.ts — tags: normalizeTags(formData.tags)；✅（[L] TS 侧不强制 64 上限，超长仅由 Rust 保存时报错拦截；TagInput maxLength=64 已缓解键入路径）。
- utils/jsonImport.ts — tags 数组/字符串校验 + 超长拒绝 + 空不写；⚠️ [L] `config.tags != null` 使 `tags: null` 被静默接受，origin（`!== undefined`）会报 issue——轻微 parity 偏差。
- utils/tauriClient.ts — servers/search 映射补 tag 默认 ''；✅。
- types/index.ts — ServerConfig/ServerFormData 补 tags；✅。
- components/ui/TagInput.tsx（新）— 与 origin diff 仅差 mirror 注释；Enter/逗号/IME/Backspace/datalist 逻辑一致；✅。
- components/ServerForm.tsx — TagInput 接入、初始 tags 规范化、建议来自 allServers；与 origin 一致；✅。
- components/ServerCard.tsx — 标签展示与 origin 一致；✅。
- components/JSONImportForm.tsx — 预览 tags 与 origin 一致；✅。
- contexts/ServerContext.tsx — hasLoadedServers 生命周期（成功置 true、空列表置 false）与 origin 一致；✅。
- pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts 联动、tagOptions、shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组完整；桌面在 origin 基础上正确适配双路径（后端搜索/客户端分页）；✅。
- pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色与 origin 3ca8eb0 逐字符一致；✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4 与 origin 8758fb4 一致，CSS 类已存在；✅。

其他：
- locales 六语言 — 5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 更新，六语言齐全；✅。
- 版本四源（package.json / frontend/package.json / tauri.conf.json / Cargo.toml）均 26.11.15；✅。
- doc/upgrade/26.11.15.md 存在且内容与实际改动一致；AGENTS.md §4.4 台账/轮次记录更新；✅。

验证：cargo test --lib tag 9 passed；openapi_schema 44 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现（均 [L]，无 [H]/[M]）：
1. [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 使 `tags: null` 静默通过，origin 会以 issue 拒绝。建议改为 `config.tags !== undefined` 以对齐 origin。
2. [L] src-tauri/src/services/server_service.rs:749（map_row tags 防御读）— 坏 JSON 时整列丢弃且不逐条过滤超长/非字符串项；origin readStoredServerTags 逐条过滤保留合法项。建议逐条过滤以对齐（现状安全，仅语义偏差）。
3. [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — 遍历所有对象键，example/default 内嵌 "schema" 键会被改写。建议跳过 example/default/enum 子树。
4. [L] frontend/src/utils/serverFormPayload.ts:185 — TS normalizeTags 不强制 64 字符上限，超长标签仅由 Rust 保存时报错（错误信息为原始英文）。建议在 ServerForm 提交前校验并给出本地化提示。

## Round 7（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + 源文件 + origin 对照；cargo check 0 错；vitest 新增 3 文件 32 测试通过；cargo test tag/oapi/v42 共 17 测试通过）：

- src-tauri/src/db/migration.rs：v42 TARGET_VERSION 41→42、幂等 ALTER（pragma_table_info 预检）、fresh-DB 直插/直查/重跑测试。✅ 正确，与 origin 0009-server-tags.sql 语义一致。
- src-tauri/src/models/server.rs：tags 字段（serde default/skip_serializing_if）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64 对齐 JS String.length/空→None）、4 个单测含 serde 往返。✅ parity 正确。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags 列、create/update 经 tags_normalized_json（规范化结果同时喂 FTS 与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅ bind 数与占位符数核对一致。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable:true+string type→[T,"null"]/["null"]，恒剥 nullable，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐；深度帽 128 为文档化偏差（Rust 栈溢出 abort 不可捕获）；normalize_spec_nullable 覆盖 schema/schemas/definitions。✅ 测试覆盖含深嵌套不 abort。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema 再过 from_openapi_schema；双重规范化幂等（nullable 已剥）。✅ 广告与调用时校验一致。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非法告警丢弃不拒整服务器，注释已说明与前端严格路径的刻意差异）。✅。
- src-tauri/src/services/rmcp_bridge.rs：仅 builtin ServerInfo 补 tags:None（rag/service.rs 同）。✅ 编译面完整（其余 ServerConfig 构造点为 rmcp::model 命名空间，不受影响）。
- src-tauri/src/commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（hay 计数含 tags、状态过滤后分页前过滤）、to_connection_relevant 剥 tags（编辑标签不触发重连，对齐 origin comparable()）。✅ 3 个过滤单测通过。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 "tags": server.tags（非敏感，无需脱敏）。✅。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 逐行 diff 一致（verbatim mirror）。✅。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅多镜像注释；Enter/逗号/IME(isComposing+keyCode 229)/Backspace/datalist/maxLength 语义全同。✅。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。✅ 与 origin 同构。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→[]，Rust 侧归一为 NULL）。✅。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 'tags'；非数组/非字符串拒绝、超长拒绝、空归一不落盘。⚠️ [L] 桌面用 `config.tags != null` 而 origin 用 `!== undefined`：tags:null 在桌面被静默跳过、origin 报 issue——极小偏差，建议对齐 origin 改为 `!== undefined`。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅ 旧调用方兼容。
- frontend/src/types/index.ts：ServerConfig.tags?/ServerFormData.tags?。✅。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。✅。
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 初始 normalizeTags + 建议来自 allServers。✅。
- frontend/src/components/ServerCard.tsx：getServerTagList 展示（非字符串过滤）。✅。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true/无 token 置 false），供 tag 失效自动清除门控。✅。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions 基于 typeFilteredServers（桌面适配：builtin 无标签）、shouldClearTagFilter 自动清除、后端搜索路径透传 tag、依赖数组完整。✅ 与 origin 同构 + 桌面后端搜索适配正确（tag-only 时走客户端路径，search+tag 时走后端路径，两路径语义一致）。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支），对齐 origin 3ca8eb0。✅。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，对齐 origin 8758fb4；hub-icon-btn/hub-tag 类在 index.css 已存在。✅。
- locales 六语言：5 新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 改写，en/zh/es/fr/tr/vi 全部核对在位。✅。
- 版本四源 26.11.15：package.json/frontend/package.json/Cargo.toml/tauri.conf.json 一致。✅。
- doc/upgrade/26.11.15.md：四镜像 + 17 评估条目与 AGENTS.md §4.4 台账一致。✅。
- AGENTS.md §4.4：基线 874b72a、防重复评估台账扩充。✅。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 与 origin `!== undefined` 语义偏差：导入 JSON 中 `"tags": null` 桌面静默忽略，origin 报 "tags must be an array of strings"。建议改为 `!== undefined` 以保持 parity（行为影响极小）。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — "schema" 键在文档任意位置都被当作 schema 节点转换（含 example 数据内恰好含 "schema" 键的极端情况会被改写）；origin 无 spec 级预规范化（桌面为 rmcp-openapi 调用时校验的必要扩展），实际 spec 中 example 内嵌 "schema" 键概率极低，可接受，建议注释标注该假设。

除上述 2 条 [L] 外，全量审查无新发现。

## Round 8（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + 关键上下文 + origin 对照；cargo test tag/openapi_schema 9+44 passed、vitest serverTags/serverFilters/serverTagsImport 32 passed 实测）：

- src-tauri/src/db/migration.rs — v42 幂等加列（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分派、fresh-DB 测试含 NULL 读写与重跑幂等。✅ 无问题。
- src-tauri/src/models/server.rs — tags 字段 serde(default/skip_serializing_if) 往返测试覆盖；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64/空→None，与 origin normalizeServerTags 逐语义对齐。✅。
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags 列、create/update 写入 tags_normalized_json（规范化结果同时喂 FTS 文本与列，单一事实源）、like_search 第三 bind + COALESCE(tags,'[]')、map_row 防御读（坏 JSON 告警降级为 untagged，不炸整表）、测试 cfg 补 tags:None。✅。
- src-tauri/src/services/openapi_schema.rs — from_openapi_schema 与 origin #1482 逐语义对齐（nullable 剥离无条件、type:"null"→["null"]、example/default/enum 不改写）；深度帽 128 双侧（from/normalize）；normalize_spec_nullable 覆盖 schema/schemas/definitions，数组与标量透传；深嵌套测试验证超帽片段原样保留不 abort。✅。
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法告警丢弃，lenient 与 origin 存储读路径一致，create() 再规范化兜底，幂等）。✅。
- src-tauri/src/services/rmcp_bridge.rs — 本轮无 diff（其 get_info 返回的是 rmcp 的 ServerConfig，非本模型，无需补 tags）。✅。
- src-tauri/src/mcp/openapi_transport.rs — fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema 再过 from_openapi_schema；两次转换幂等（nullable 已剥、type 已数组则不再变）。✅。
- src-tauri/src/commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers 新 tag 参数（hay 含 tags、分页前过滤）、to_connection_relevant 剥离列表加 "tags"（与 origin Pick 语义等价：tags 不参与重连比较）；3 个新测试。✅。
- src-tauri/src/commands/config.rs — copy/export 两处 json! 补 "tags": s.tags（None→null，导出侧可接受）。✅。
- src-tauri/src/rag/service.rs — builtin_server_info 补 tags:None（唯一其他 ServerConfig 字面量，编译完整）。✅。
- frontend/src/utils/serverTags.ts（新）— normalizeTags/tagKey/getServerTagList/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter，与 origin frontend 同名文件对齐。✅。
- frontend/src/utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数（默认 ''，旧调用点兼容），haystack 含 tags，tag 过滤先于 query。✅。
- frontend/src/utils/serverFormPayload.ts — buildServerPayload 加 tags: normalizeTags(formData.tags)（超长由 Rust 侧报错兜底）。✅。
- frontend/src/utils/jsonImport.ts — tags 非数组/非字符串拒绝、超长拒绝（JS .length=UTF-16 与 origin 一致）、KNOWN_KEYS 加 'tags'。✅。
- frontend/src/utils/tauriClient.ts — servers/search 映射补 tag: b?.tag ?? ''，与 Rust 命令签名匹配。✅。
- frontend/src/types/index.ts — ServerConfig.tags?/ServerFormData.tags?。✅。
- frontend/src/components/ui/TagInput.tsx（新）— Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、onBlur 提交、maxLength=64、datalist 建议排除已选。✅。
- frontend/src/components/ServerForm.tsx — tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 allServers。✅。
- frontend/src/components/ServerCard.tsx — 标签展示（getServerTagList 过滤非字符串）。✅。
- frontend/src/components/JSONImportForm.tsx — 预览展示 tags。✅。
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers（加载成功 true / 空配置 false），供 tag 失效自动清除防误清。✅。
- frontend/src/pages/ServersPage.tsx — ?tag= URL 持久化（tagKey 归一）、tabCounts 联动、后端搜索透传 tagFilter、client 路径透传、shouldClearTagFilter effect、tag 下拉（buildTagFilterOptions 含选中项兜底 count 0）。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色（value===0 提前分支），与 origin #1504 对齐。✅。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4，与 origin #1492 对齐。✅。
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 5 键全部存在（grep 实测 6/6），searchPlaceholder 更新；zh 抽查译文合理。✅。
- 版本四源 — package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.15。✅。
- doc/upgrade/26.11.15.md — 四项镜像 + 17 项不镜像裁定 + 升级说明，与实际改动一致。✅。
- AGENTS.md §4.4 — 基线 874b72a、台账追加本轮 17 项裁定、第三十轮记录含验证数据。✅。
- README.md — 功能描述扩充（决策/智能路由/文件历史），与代码现状一致，非本轮行为改动。✅。
- 未跟踪测试文件 serverTags.test.ts / serverFilters.test.ts / serverTagsImport.test.ts — 32 测试全过，覆盖规范化/过滤/导入校验/payload。✅。

新发现：
- [L] src-tauri/src/services/server_service.rs:749 map_row 防御读在 tags 列 JSON 整体解析失败时丢弃全部标签，而 origin readStoredServerTags（serverConfigPersistence.ts:83）是逐条过滤保留合法项。桌面侧列值只由 normalize 后写入产生，该分歧仅在 DB 被外部改坏时出现，且降级方向安全（untagged）。建议：可后续改为逐条过滤以完全对齐，非必须。
- 其余无新发现。全量审查通过。

## Round 9（2026-11-21，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取 diff + 相关上下文 + origin 对照）：

Rust：
- db/migration.rs — v42 迁移：pragma_table_info 幂等守卫 + tags TEXT 列 + 直插/回读/重跑测试。✅ 无问题。
- models/server.rs — tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 逐语义对齐；serde 往返测试覆盖。✅。
- services/server_service.rs — 7 处 SELECT 补 tags、create/update 写入 tags_normalized_json（规范化单源供列+FTS）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御读（map_err→warn→ok→flatten，坏 JSON 降级 untagged）、FTS 文本含规范化 tags。✅（逐条过滤 vs 整体丢弃的 [L] 分歧沿用前轮记录，不重复计）。
- services/openapi_schema.rs — from_openapi_schema（nullable 剥离无条件、type:[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）与 origin 6f9b1ca fromOpenApiSchema 逐语义一致；normalize_spec_nullable 覆盖 schema/schemas/definitions；双 128 深度帽 + 深嵌套测试。✅。
- services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法 warn 丢弃，lenient 于前端，create() 再兜底）。✅。
- services/rmcp_bridge.rs — 本轮无改动（diff 0 行），任务清单列入但实际未触碰。✅。
- commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、search_servers 新增 tag 参数（hay 含 tags、分页前过滤）、to_connection_relevant 剥离 tags（与 origin comparable() 去 tags 一致，编辑标签不触发重连）。✅。
- commands/config.rs — copy/export 两处导出 tags。✅。
- mcp/openapi_transport.rs — fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出再过 from_openapi_schema（幂等双保险）。✅。
- rag/service.rs — builtin_server_info 补 tags: None。✅。

前端：
- utils/serverTags.ts（新）— normalizeTags/tagKey/getServerTagList/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter，与 origin serverTags.ts 对齐。✅。
- utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，haystack 含 tags。✅。
- utils/serverFormPayload.ts — tags: normalizeTags(formData.tags)（空数组→后端归一 None）。✅。
- utils/jsonImport.ts — tags 非数组/非字符串拒绝、超长拒绝（JS .length=UTF-16 与 Rust 一致）、空数组不写入。✅。
- utils/tauriClient.ts — search_servers 映射补 tag 默认 ''。✅。
- types/index.ts — ServerConfig/ServerFormData 补 tags。✅。
- components/ui/TagInput.tsx（新）— Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、onBlur 提交。✅（[L] 见下）。
- ServerForm.tsx — TagInput 集成 + 建议 from allServers + 初始 normalizeTags。✅。
- ServerCard.tsx — 标签展示（key=tag，去重后唯一）。✅。
- JSONImportForm.tsx — 预览 tags。✅。
- contexts/ServerContext.tsx — hasLoadedServers 状态（加载成功 true、空配置 false）。✅。
- pages/ServersPage.tsx — ?tag= URL 持久化（tagKey 小写）、tabCounts 联动、后端/客户端双路径透传、tag 失效自动清除（shouldClearTagFilter 用 allServers 判定，不受当前筛选影响）。✅。
- Dashboard.tsx / ActivityPage.tsx — 零值中性色（value===0 分支；字符串值不受影响）。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4（origin #1492 镜像）。✅。

文档/版本：
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全 + searchPlaceholder 更新，i18n 键完整。✅。
- 版本四源 26.11.15（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）+ 双 lockfile + Cargo.lock。✅。
- doc/upgrade/26.11.15.md — 4 镜像 + 17 不镜像 + 升级说明。✅。
- AGENTS.md §4.3/§4.4 — 基线 874b72a、台账新增 17 项裁定。✅。

验证：vitest 3 个新测试文件 32 passed；cargo test --lib（tag/v42/from_oapi/spec_normalization）18 passed。

新发现：
- [L] frontend/src/components/ui/TagInput.tsx:31 commit() — maxLength 仅约束键入；粘贴/建议路径产生的超长（>64）标签不被前端拦截，直到保存时后端 normalize_tags 报错。建议：commit() 内对超长片段给出即时校验提示（与 jsonImport 行为对齐），非阻塞。
- 其余全量审查无新发现。

## Round 10（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/全文 + origin 对照）：

Rust：
- src-tauri/src/db/migration.rs — v42 幂等加列（pragma_table_info 防重）、TARGET_VERSION=42、apply_migration 分派、fresh-DB 测试含 NULL 读写与重跑幂等。✅ 无问题。
- src-tauri/src/models/server.rs — tags 字段 serde default/skip_serializing_if 往返正确；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度帽（对齐 origin String.length）/空→None；4 个单测覆盖。✅。
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags、create/update 写 tags_json（规范化后单源）+ FTS 文本同步、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性坏 JSON→untagged（map_err+ok+flatten 正确）、测试 fixture 补 tags:None。⚠️ 但见新发现 R10-1（FTS rebuild 路径不含 tags）。
- src-tauri/src/services/openapi_schema.rs — from_openapi_schema 与 origin #1482 逐语义对齐（nullable 恒剥离、仅 string type 转 [T,"null"]/["null"]、递归键集合一致、example/default/enum 不改写）；深度帽 128 防原生栈溢出（origin JS RangeError 的 Rust 等价防护）；normalize_spec_nullable 覆盖 schema/schemas/definitions；测试含深嵌套不 abort 验证。✅（spec 全文走查的过度转换风险见 R10-2 [L]）。
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入时 normalize（非法告警丢弃，lenient 与前端严格导入的偏差已在注释中说明理由，create() 会再规范化兜底）。✅。
- src-tauri/src/mcp/openapi_transport.rs — connect 时 spec 预规范化 + list_tools 输出前 from_openapi_schema，广告与调用时校验一致。✅。
- src-tauri/src/commands/servers.rs — server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不命中）、search_servers 新增 tag 参数并在分页前过滤、hay 计数含 tags、to_connection_relevant 剥离 tags（对齐 origin comparable()）；3 个 tag_filter 测试。✅。
- src-tauri/src/commands/config.rs — copy/export 两处 json! 补 "tags"（None 序列化为 null，导入侧 Option 容忍）。✅。
- src-tauri/src/rag/service.rs — builtin_server_info 补 tags:None。✅。

前端：
- frontend/src/utils/serverTags.ts（新）— 与 origin 3edd3ba 版逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- frontend/src/utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数（默认 ''，旧调用点兼容），haystack 含 tags，tag 过滤先于 query。✅。
- frontend/src/utils/serverFormPayload.ts — buildServerPayload 写入 normalizeTags(formData.tags)（空→[]，后端归一为 None）。✅。
- frontend/src/utils/jsonImport.ts — KNOWN_KEYS 加 tags；非数组/非字符串拒绝整个 server、超长拒绝（与 origin 严格导入一致）；length 为 UTF-16 与 Rust encode_utf16 对齐。✅。
- frontend/src/utils/tauriClient.ts — search_servers 映射补 tag（默认 ''），与 Rust 命令参数名一致。✅。
- frontend/src/types/index.ts — ServerConfig.tags / ServerFormData.tags。✅。
- frontend/src/components/ui/TagInput.tsx（新）— 与 origin 逐行一致（Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、onBlur commit）。✅。
- frontend/src/components/ServerForm.tsx — tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 接线、建议来自 allServers（origin 同）。✅。
- frontend/src/components/ServerCard.tsx — 标签展示（getServerTagList 过滤非字符串，key 用 tag 无重复风险）。✅。
- frontend/src/components/JSONImportForm.tsx — 预览展示 tags。✅。
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers（成功置 true、空服务器早退置 false），对齐 origin。✅。
- frontend/src/pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tagKey 归一、tabCounts 联动、tagOptions（visible+selected 兜底）、shouldClearTagFilter 自动清除、后端搜索路径透传 tag、client 路径 selectServerPage 传 tag、debounce deps 补 tagFilter。与 origin 结构一致（desktop 用 typeFilteredServers 替代 allServers 属桌面 builtin 排除语义，合理）。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色（value===0 提前分支），对齐 origin 3ca8eb0。✅。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4（index.css:189 类存在），对齐 origin 8758fb4。✅。

locales：en/zh/es/fr/tr/vi 六语言均补 tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 改写，键完整一致。✅。
版本：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 四源均 26.11.15。✅。
doc/upgrade/26.11.15.md — 四项镜像 + 17 项不镜像裁定 + 升级说明，与 AGENTS.md §4.4 第三十轮条目一致。✅。

新发现：
- [M] src-tauri/src/services/fts_service.rs:760（FtsTable::Servers text_columns）— 启动时 rebuild_all() 用白名单列 ["name","description"] 重建 fts_servers，而 create/update 写入的 fts_text 已含 tags（server_service.rs:198 server_fts_text）。结果：每次重启后 tags 从 FTS 索引被抹掉，按标签搜索只在 FTS 零结果降级到 LIKE 时才命中；混合查询（名称命中存在时）标签匹配的候选会被漏掉。建议：rebuild_one 对 Servers 的 tags 列做 JSON 解析后拼接（或 server_fts_text 与 text_columns 二选一统一口径），并同步更新 fts_service.rs:1055 的测试注释。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — 对整个 spec 递归，任何名为 "schema" 的键（包括 example/示例 payload、vendor 扩展里的同名键）都会被当作参数 schema 转换。origin 只在客户端构建时对提取出的 input schema 转换，无此过度转换面。实际风险低（example 内 "schema" 键罕见且转换幂等于合法 JSON Schema），建议：仅在 paths/components 子树内应用 "schema" 键转换，或接受现状并注释说明。

## Round 11（2026-11-21，全量复核，全新上下文）

Rust：
- src-tauri/src/db/migration.rs — TARGET_VERSION 41→42、apply_migration 分派、migrate_v42（pragma_table_info 幂等守卫 + ALTER ADD tags TEXT）；新增 v42 测试（NULL 直插/JSON 读写/重跑幂等）实际运行通过。✅。
- src-tauri/src/models/server.rs — ServerConfig.tags（serde default/skip_serializing_if，None 往返不出现键，测试验证）；normalize_tags（trim/空白折叠/大小写去重/encode_utf16≤64 对齐 JS length/空→None）；4 个单测通过。✅。
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags 列、create/update 写 tags_normalized_json（规范化结果同时供列与 FTS 文本，单一口径）、like_search 第三 bind COALESCE(tags,'[]')、map_row 防御读（坏 JSON warn→untagged，不炸整表）。✅。
- src-tauri/src/services/fts_service.rs — Servers text_columns 补 "tags"（Round 10 [M] 已修复）：rebuild 读原始 JSON 列，tokenizer 剥离括号/引号后与写路径 server_fts_text 空格拼接 token 一致，重启不再抹掉标签索引。✅。
- src-tauri/src/services/openapi_schema.rs — from_openapi_schema 与 origin #1482 逐语义对齐（nullable 恒剥离、仅 string type 转 [T,"null"]/["null"]、递归键集合一致、example/default/enum 不改写）；深度帽 128 防原生栈溢出；normalize_spec_nullable 覆盖 schema/schemas/definitions；55 个 openapi 测试通过（含深嵌套不 abort）。✅（spec 全文 "schema" 键过度转换面见下 [L]，与 R10-2 同项）。
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入 normalize（非法告警丢弃，lenient 与前端严格导入的偏差已在注释说明，create() 再规范化兜底）。✅。
- src-tauri/src/mcp/openapi_transport.rs — connect 时 spec 预规范化 + list_tools 输出前 from_openapi_schema；对已规范化 spec 二次应用幂等（type 数组非 string 不再转换）。✅。
- src-tauri/src/commands/servers.rs — server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数分页前过滤、hay 计数含 tags、to_connection_relevant 剥离 tags（对齐 origin comparable()）；3 个 tag_filter 测试通过。✅。
- src-tauri/src/commands/config.rs — copy/export 两处 json! 补 "tags"（None→null，导入侧 Option 容忍）。✅。
- src-tauri/src/rag/service.rs — builtin_server_info 补 tags:None。✅。

前端：
- frontend/src/utils/serverTags.ts（新）— 与 origin 3edd3ba 逐行一致（本轮 diff 比对确认）。✅。
- frontend/src/utils/serverFilters.ts — tag 参数（默认 '' 旧调用点兼容）、haystack 含 tags、tag 过滤先于 query。✅。
- frontend/src/utils/serverFormPayload.ts — normalizeTags(formData.tags)。✅。
- frontend/src/utils/jsonImport.ts — KNOWN_KEYS+tags、非数组/非字符串/超长拒绝与 origin 一致；唯一偏差：`config.tags != null` vs origin `!== undefined`（tags:null 桌面静默忽略、origin 报 issue），见下 [L]。✅。
- frontend/src/utils/tauriClient.ts — search_servers 映射补 tag（默认 ''），参数名与 Rust 命令一致。✅。
- frontend/src/types/index.ts — ServerConfig.tags / ServerFormData.tags。✅。
- frontend/src/components/ui/TagInput.tsx（新）— 与 origin 逐行一致（Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、onBlur commit、去重后长度不变不触发 onChange）。✅。
- frontend/src/components/ServerForm.tsx — tags 初始 normalizeTags、TagInput 接线、建议来自 allServers。✅。
- frontend/src/components/ServerCard.tsx — getServerTagList 过滤非字符串后展示。✅。
- frontend/src/components/JSONImportForm.tsx — 预览 tags。✅。
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers（成功 true/空早退 false），与 origin 逐行一致。✅。
- frontend/src/pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（visible+selected 兜底）、shouldClearTagFilter 自动清除、后端搜索与 client 分页双路径透传 tag、debounce deps 补 tagFilter；desktop 用 typeFilteredServers 替代 origin allServers 属 builtin 排除语义，合理。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色提前分支，对齐 origin 3ca8eb0。✅。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4，对齐 origin 8758fb4。✅。

locales：六语言均补 tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 改写，键集一致。✅。
版本：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 四源 26.11.15。✅。
doc/upgrade/26.11.15.md + AGENTS.md §4.4 — 四镜像 + 17 不镜像裁定 + 升级说明，两处一致。✅。

验证（本轮实测）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed；cargo test --lib openapi 55 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — tags 显式为 `null` 时桌面静默忽略（`!= null` 短路），origin（`!== undefined`）会报 "tags must be an array of strings" issue。行为偏差极小（null 本就无意义），如需严格 parity 可改为 `config.tags !== undefined`。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — 全 spec 递归中任何名为 "schema" 的键（含 example/vendor 扩展内同名键）都会被当参数 schema 转换；origin 仅对提取出的 input schema 转换无此面。转换对合法 JSON Schema 幂等、且规范化结果不持久化，实际风险低（与 R10-2 同项，维持记录不修）。

## Round 12（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + origin 对照 + 目标测试运行）：

**Rust**
- db/migration.rs：v42 迁移幂等（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、fresh-DB 测试含 NULL 读写与重跑幂等 — 正确，origin 0009-server-tags.sql parity ✓
- models/server.rs：tags 字段 serde(default/skip_serializing_if) 往返测试覆盖；normalize_tags 与 origin normalizeServerTags 逐语义对齐（trim/空白折叠/大小写去重/UTF-16 长度≤64/空→None）✓
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本与列，单一事实源）、like_search 第三 bind、map_row 防御读（坏 JSON 告警降级 untagged）— 正确；见 [L-1] 读路径不过滤超长标签
- services/fts_service.rs：Servers 白名单加 tags，修复 rebuild 抹除标签（Round 10 发现，本轮确认 rebuild 路径读原始 JSON 列与写路径 server_fts_text 经 tokenizer 产生相同 token）；见 [L-2] 无 token parity 测试
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 剥离/type 数组/递归键集/example-default-enum 不改写），深度帽 128 防 native 栈溢出（origin JS RangeError 可捕获，Rust 需显式帽，合理增强）；normalize_spec_nullable 覆盖 schema/schemas/definitions；9 个新测试全过 ✓
- services/settings_import.rs：RawServerConfig.tags + 宽松导入（告警丢弃）→ create() 再规范化兜底，注释说明与前端严格路径的刻意差异 — 正确
- services/rmcp_bridge.rs：无 diff（任务清单列入但本轮改动集不含此文件），确认未改动
- commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感/untagged 不命中）、search_servers tag 参数在分页前过滤、hay 含 tags、to_connection_relevant 剥离 tags（不触发重连，origin comparable() parity）+ 3 个新测试 ✓
- commands/config.rs：get_server_config_for_copy/export_settings 输出 tags（untagged → null，前端导入已容忍，测试覆盖往返）✓
- mcp/openapi_transport.rs：connect 时 normalize_spec_nullable 预规范化 spec + list_tools 输出 from_openapi_schema — 广告与调用时校验一致，超出 origin（仅 input schema）但理由充分（rmcp-openapi 调用时用原始 spec 校验）✓
- rag/service.rs：builtin_server_info 补 tags: None ✓

**前端**
- utils/serverTags.ts（新）：与 origin 逐字节一致 ✓
- components/ui/TagInput.tsx（新）：与 origin 逐字节一致（IME/keyCode 229/datalist/Backspace）✓
- utils/serverFilters.ts：tag 参数 + haystack 含 tags，与 origin 一致 ✓
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致 ✓
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；`!= null` 容忍 null 与 origin `!== undefined` 的差异系桌面 export_settings 输出 null 的往返适配（测试注释已说明），行为合理
- utils/tauriClient.ts：mapRestToCommand servers/search 透传 tag ✓
- types/index.ts：ServerConfig/ServerFormData 加 tags ✓
- components/ServerForm.tsx：TagInput 集成 + tagSuggestions，与 origin 同构 ✓
- components/ServerCard.tsx：标签展示，与 origin 一致 ✓
- components/JSONImportForm.tsx：预览 tags，与 origin 一致 ✓
- contexts/ServerContext.tsx：hasLoadedServers 状态（加载成功 true/未登录 false），与 origin 同构 ✓
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions/shouldClearTagFilter 自动清除、后端搜索路径透传 tag、依赖数组完整 — 桌面双路径（searchActive 后端 / 客户端）适配正确 ✓
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致 ✓
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 逐行一致；CSS 类在 index.css 已存在 ✓

**文档/版本/i18n**
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 更新，六语言齐全 ✓
- 版本四源 26.11.15（package.json/frontend/package.json/Cargo.toml/tauri.conf.json + 两 lock）✓
- doc/upgrade/26.11.15.md：4 镜像 + 17 评估条目与 AGENTS.md §4.4 台账一致 ✓
- AGENTS.md §4.4：第三十轮记录、基线 874b72a、不镜像台账扩充 ✓
- README.md：功能描述刷新（doc-only，与本轮同步无冲突）

**验证**：vitest 3 个新测试文件 32 passed；cargo test --lib（tag/v42/from_oapi/spec_normalization）18 passed。

### 新发现
- [L] src-tauri/src/services/server_service.rs:749（map_row tags 防御读）：读路径仅容忍坏 JSON（→untagged），不过滤/不再规范化超长（>64 UTF-16）或未 trim 的标签；origin readStoredServerTags 读时会过滤超长项。仅影响手改 DB/旧数据的极端行，写路径已规范化。建议：读时对每项做 normalizeTagText + 长度过滤（丢弃并告警），与 origin 读语义完全对齐。
- [L] src-tauri/src/services/fts_service.rs:758（text_columns 加 tags）：rebuild 路径（原始 JSON 列）与写路径（server_fts_text 空格拼接）token 一致性仅靠注释断言，无测试锁定；若 tokenizer 标点处理变化会静默回归（rebuild 抹标签）。建议：加一个 rebuild_one 后按 tag 词查询命中的回归测试。

除上述 2 项 [L] 外，全量审查无新发现。

## Round 13（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取；origin 对照 3edd3ba/6f9b1ca/8758fb4/3ca8eb0）：

Rust：
- db/migration.rs：v42 幂等加 servers.tags TEXT（pragma 防重入）、TARGET_VERSION=42、apply_migration 分发、fresh-DB 直插/直查/重跑测试——正确，origin 0009 parity ✓
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致（UTF-16 计数对齐 JS String.length）、serde 往返测试 ✓
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写入 tags_normalized_json（规范化结果同供 FTS 文本与列，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）——正确 ✓
- services/fts_service.rs：Servers 白名单加 tags；rebuild_one 按 text_columns 动态 SELECT，tokenizer 剥离 JSON 括号/引号后与 server_fts_text 空格拼接 token 一致（Round 10 缺口已闭合）✓
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable+string type→[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写、非对象透传）；深度帽 128 防原生栈溢出（origin JS RangeError 的 Rust 等价防护）；normalize_spec_nullable 覆盖 schema/schemas/definitions + 任意递归；测试齐全 ✓
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃、create() 再规范化兜底）——与 origin 存储读路径同样宽松，合理 ✓
- services/rmcp_bridge.rs：本轮改动集中无此文件 diff（任务清单列入但无改动），无需复核 ✓
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（幂等双规范化）✓
- commands/servers.rs：search_servers 新增 tag 参数、server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不命中）、候选源 search_configs 已含 tags（FTS+LIKE 双路径）、tag 过滤在分页前、to_connection_relevant 剥离 tags（编辑标签不触发重连，origin comparable parity）、测试 3 例 ✓
- commands/config.rs：get_server_config_for_copy/export_settings 输出 tags；导出→settings_import RawServerConfig.tags 往返闭合 ✓
- rag/service.rs：builtin_server_info 补 tags: None（结构体新字段全调用点覆盖）✓

前端：
- utils/serverTags.ts（新）：与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）✓
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 过滤先于搜索、haystack 含 tags——origin parity ✓
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust None→DB NULL，清空标签生效）✓
- utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝、空列表不写入——与 origin 逐行一致 ✓
- utils/tauriClient.ts：servers/search 映射补 tag；search_servers 结果经 toFrontendServer 透传 config.tags ✓
- types/index.ts：ServerConfig/ServerFormData 加 tags ✓
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur 提交）✓
- ServerForm.tsx：TagInput 集成 + tagSuggestions（App.tsx 全局 ServerProvider 包裹，useServerContext 安全）✓
- ServerCard.tsx：标签展示（hub-tag CSS 类存在）✓
- JSONImportForm.tsx：预览 tags ✓
- contexts/ServerContext.tsx：hasLoadedServers（加载成功置 true、无 auth 置 false）✓
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions、shouldClearTagFilter 自动清除、后端搜索透传 tag、safePage effect 兜底页码越界——origin 语义一致（desktop 以 typeFilteredServers 替代 allServers，合理适配）✓
- Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity；Dashboard value 为 string 时（'—'/formatTokens）不等于 0，不误染）✓
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（CSS 类存在，origin 8758fb4 parity）✓

locales/文档/版本：
- 六语言（en/zh/es/fr/tr/vi）：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全 + searchPlaceholder 更新 ✓
- 版本 26.11.15 四源一致（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）✓
- doc/upgrade/26.11.15.md、AGENTS.md 第三十轮记录（基线 874b72a、4 镜像 17 不镜像台账）✓

验证：cargo test --lib（tag/v42/from_oapi/spec_normalization）18 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] src-tauri/src/services/server_service.rs:118（like_search）— tags 以原始 JSON 文本参与 LIKE 子串匹配，含 JSON 标点的搜索键（如 `","`）可假阳性命中；与 description LIKE 同为子串语义，origin parity 可接受，无需修复。
- [L] src-tauri/src/services/openapi_schema.rs:394（normalize_spec_nullable_depth）— 文档中任意名为 "schema" 的键（含非 schema 数据如内嵌 example）都会被 from_openapi_schema 处理，可能剥掉示例数据里的 nullable；该全 spec 遍历为桌面端特有增强（origin 无此路径），实际无害（OpenAPI 示例中 nullable 本就非法），无需修复。
- [L] src-tauri/src/models/server.rs:276（normalize_tags）— 去重键用 Rust to_lowercase()，与 origin JS toLowerCase() 在极端 Unicode 大小写（如特定 locale 敏感字符）理论上有差异；两者均为全 Unicode 小写，实际影响可忽略，无需修复。

除上述 3 条 [L] 观察外，全量审查无新发现（无 [H]/[M]）。

## Round 14（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对照 + cargo check/test + tsc/vitest 实测）：

- db/migration.rs — TARGET_VERSION 41→42，migrate_v42 用 pragma_table_info 幂等加 servers.tags TEXT，注释指向 origin 0009；新增 v42 直升/幂等测试（NULL 读写 + 重跑 run_pending）。✅
- models/server.rs — ServerConfig.tags（serde default/skip_none，往返测试覆盖）；normalize_tags：trim/空白折叠/空丢弃/大小写去重/encode_utf16 ≤64（对齐 JS String.length）/空→None，超长 Err（与 origin normalizeServerTags throw 语义一致）；4 个单测。✅
- services/server_service.rs — 7 处 SELECT 补 tags 列；like_search 第三 bind COALESCE(tags,'[]') LIKE；server_fts_text 加 tags 参数且与 tags_normalized_json 同源规范化（写列与 FTS 文本一致）；create/update INSERT/UPDATE 补 tags bind；map_row 防御读（坏 JSON warn→untagged，对齐 origin readStoredServerTags 宽松语义）；测试 cfg 补 tags: None。✅
- services/fts_service.rs — Servers text_columns 加 "tags"（非敏感列）；本轮核实 rebuild 路径（原始 JSON 列）与写路径（空格拼接）经 tokenizer 产生相同 token，含连字符标签（"data-etl" 两路径均为连续文本，JSON 标点为分隔符）亦一致。✅
- services/openapi_schema.rs — from_openapi_schema 与 origin 逐语义对照（nullable:true+string type→[T,"null"]/["null"]，恒剥 nullable 键，properties 需 object、items/additionalProperties/not 任意值、allOf/anyOf/oneOf 需数组，example/default/enum 不改写）；128 深度帽（超帽原样返回，防原生栈溢出，测试验证全链存活+帽内未转换）；normalize_spec_nullable 全 spec 遍历（schema/schemas/definitions 分支）。✅
- services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法 warn 丢弃，宽松于前端 JSON 导入，注释已说明与 origin 存储读路径对齐）；规范化结果再经 create() 二次规范化，幂等。✅
- services/rmcp_bridge.rs — 本轮确认：不在改动集内（无 ServerConfig 字面量构造，无需补 tags 字段），cargo check 通过佐证。✅（任务清单列入但实际无改动）
- commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）；search_servers 新增 tag 参数，haystack 加 tags.join，过滤在 total 计数与分页之前；to_connection_relevant 剥离清单加 "tags"（语义核实为 strip 列表，编辑标签不触发重连，对齐 origin comparable()）；3 个 tag_filter 测试。✅
- commands/config.rs — copy/export 两处 json! 补 "tags"（None→null，settings_import Option 容忍，往返闭合；历轮已记录的 [L] 导出 null 观察维持不修）。✅
- mcp/openapi_transport.rs — list_tools 前 normalize_spec_nullable(spec) + 每工具 input_schema 再过 from_openapi_schema；双重规范化幂等（转换后 type 为数组，二次 pass no-op）。✅
- rag/service.rs — builtin_server_info 补 tags: None。✅
- utils/serverTags.ts（新）— 与 origin 逐字节一致（本轮全文对照）。✅
- components/ui/TagInput.tsx（新）— 与 origin 逐字节一致；IME isComposing/keyCode 229、Backspace 删尾、onBlur 提交、datalist。✅
- utils/serverFilters.ts — 与 origin 一致（tag 参数、haystack 加 tags）。✅
- utils/serverFormPayload.ts — tags: normalizeTags(formData.tags)，与 origin 一致；空数组→Rust 端归一 None。✅
- utils/jsonImport.ts — KNOWN_KEYS 加 tags；数组/字符串校验+超长拒绝+空不写；`!= null` 与 origin `!== undefined` 对 null/undefined 行为等价（历轮 [L] 维持）。✅
- utils/tauriClient.ts — servers/search 映射补 tag（默认 ''）。✅
- types/index.ts — ServerConfig.tags / ServerFormData.tags。✅
- components/JSONImportForm.tsx — tags 预览，与 origin 一致。✅
- components/ServerCard.tsx — hub-tag 展示（CSS 类存在于 index.css），与 origin 一致。✅
- components/ServerForm.tsx — tagSuggestions（getServerTagOptions(allServers)）、formData.tags 初始化、TagInput 字段；EditServerForm 复用 ServerForm，编辑往返闭合。✅
- contexts/ServerContext.tsx — hasLoadedServers（成功置 true、未登录重置 false），与 origin 一致。✅
- pages/ServersPage.tsx — ?tag= URL 持久化（tagKey 归一、replace）、tabCounts/tagOptions/allTagOptions/自动清除 effect；桌面双路径适配正确：后端 search_servers 透传 tag（deps 含 tagFilter），客户端 selectServerPage 传 tag；safePage 钳制覆盖后端路径。✅
- pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色，与 origin 3ca8eb0 逐行一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致，CSS 类已存在。✅
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，en/es/fr/tr/vi/zh 全齐，i18n 键完整。✅
- 版本四源 — package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.15。✅
- doc/upgrade/26.11.15.md — 四镜像 + 17 评估条目 + 升级说明（重启生效），与 AGENTS.md 第三十轮记录一致。✅
- AGENTS.md §4.4 — 基线 874b72a、台账扩充、第三十轮记录完整。✅
- README.md — 文档性改动（项目简介/能力描述），与本轮同步无耦合，无问题。

验证：cargo check 0 错 0 警；cargo test --lib 468 passed + 1 failed（bearer_exclude DB-lock 偶发，--test-threads=1 单跑 5/5 通过，与本轮改动无关，AGENTS.md 已记录）；tsc 0 错；vitest 229 passed。

新发现列表：
1. [L] src-tauri/src/commands/servers.rs:131（search_servers haystack）— Rust normalize_tags 不剥离逗号，经 API 直写可产生含逗号标签（如 "a,b"），haystack join 后仅前逗号片段可被搜索命中（TagInput UI 路径按逗号切分不会产生此类标签）。建议：normalize_tags 可选剥离逗号，或维持现状（仅 API 直写可达，影响极小）。
2. [L] src-tauri/src/commands/config.rs:408/526 — 导出/复制中 untagged 服务器输出 "tags": null（json! 宏对 Option::None 序列化为 null），与 ServerConfig serde skip_none 的省略风格不一致；导入侧 Option 容忍故往返无损。历轮已记录，维持不修。

除上述 2 条 [L]（1 条新增观察、1 条历轮确认）外，全量审查无 [H]/[M] 新发现。

## Round 15（2026-11-21，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取 diff + origin 对照 + 测试运行）：

Rust：
- db/migration.rs — v42 迁移幂等（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、fresh-DB/重跑测试；与 origin 0009-server-tags.sql 语义一致。✅
- models/server.rs — tags 字段 serde default/skip_none 往返测试；normalize_tags trim/空白折叠/大小写去重/encode_utf16≤64（对齐 origin JS String.length）/空→None；4 个单测全过。✅
- services/server_service.rs — 7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加 COALESCE(tags,'[]') LIKE 第三绑定、map_row 防御读（serde 失败告警降级 untagged，transpose/map_err/ok/flatten 链正确）。✅
- services/fts_service.rs — Servers 白名单加 tags（JSON 列分词后与写路径空格拼接 token 一致，修复 rebuild 抹除）；非敏感列确认。✅
- services/openapi_schema.rs — from_openapi_schema 与 origin #1482 逐语义对齐（nullable 无条件剥离、仅 nullable===true+string type 转换、example/default/enum 不改写、非对象透传）；深度帽 128 防原生栈溢出（对 JS RangeError 的合理加固）；normalize_spec_nullable 覆盖 schema/schemas/definitions；测试含深嵌套边界。✅
- services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法告警丢弃，lenient 与 origin 存储读路径一致；create() 二次规范化兜底）。✅
- services/rmcp_bridge.rs — 本改动集无 diff（任务清单列入但实际未改）。✅
- commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥离 tags（对齐 origin comparable()）；3 个 tag_filter 测试全过。✅
- commands/config.rs — 复制/导出补 tags（untagged 输出 null，历轮已记录 [L] 不修）。✅
- mcp/openapi_transport.rs — fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 经 from_openapi_schema（双重保障，call-time jsonschema 校验与广告一致）。✅
- rag/service.rs — builtin_server_info 补 tags: None（编译完整性）。✅

前端：
- utils/serverTags.ts（新）— 与 origin 逐行 diff 仅差注释；normalizeTags/tagKey/getServerTagOptions/buildTagFilterOptions/shouldClearTagFilter 全对齐。✅
- components/ui/TagInput.tsx（新）— 与 origin diff 仅差注释；IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist、onBlur 提交。✅
- utils/serverFilters.ts — 与 origin diff 为空；tag 参数 + haystack 含 tags。✅
- utils/serverFormPayload.ts — tags: normalizeTags(formData.tags)；其余 diff 为桌面既有分叉。✅
- utils/jsonImport.ts — tags 数组/字符串校验 + 超长拒绝 + KNOWN_KEYS 加 tags；与 origin 差异均为桌面既有分叉。✅
- utils/tauriClient.ts — servers/search 映射补 tag 透传（唯一调用方，无遗漏）。✅
- types/index.ts — ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx — TagInput 集成 + tagSuggestions 来自 allServers；tags 相关 hunk 与 origin 一致。✅
- components/ServerCard.tsx — 标签展示 hunk 与 origin 一致。✅
- components/JSONImportForm.tsx — 预览 tags hunk 与 origin 一致（缩进差异系桌面既有）。✅
- contexts/ServerContext.tsx — hasLoadedServers（成功置 true/未登录重置 false），语义对齐 origin。✅
- pages/ServersPage.tsx — ?tag= URL 持久化、tabCounts 联动、tagOptions（typeFiltered 而非 allServers，桌面 builtin 过滤的合理适配）、shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组完整。✅
- pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色与 origin #1504 逐字符一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4 与 origin #1492 一致。✅

文档/版本/i18n：
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全 + searchPlaceholder 更新（es 键位置不同但完整）。✅
- 版本 26.11.15 四源一致（package.json / frontend/package.json / tauri.conf.json / Cargo.toml）。✅
- doc/upgrade/26.11.15.md — 四镜像 + 17 不镜像裁定 + 升级说明，与 AGENTS.md §4.4 台账一致。✅

验证：cargo test --lib（tag/v42/oapi/spec 过滤）18 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现列表：全量审查无新发现（历轮 2 条 [L] 维持：normalize_tags 不剥离逗号仅 API 直写可达；导出 untagged 输出 "tags": null 往返无损）。

## Round 16（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 关键上下文 + origin 对照）：

- src-tauri/src/db/migration.rs：v42 迁移幂等（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、新增 v42 测试（NULL 直插/JSON 读写/重跑幂等）——正确，无问题。
- src-tauri/src/models/server.rs：tags 字段 serde(default+skip_serializing_if)、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 语义一致；4 个单测覆盖——正确。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时喂 FTS 文本与列，单一事实源）、like_search 加第三 bind、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）——正确。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（修复 rebuild 抹标签）——正确。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca 逐语义对齐（nullable/type 数组/递归键集/example-default-enum 不改写），深度帽 128 防原生栈溢出（origin JS RangeError 可捕获，桌面必须自加帽，合理）；normalize_spec_nullable 全 spec 遍历 + 8 个新测试（含深嵌套不 abort）——正确。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃，宽松于前端导入，注释已说明理由）——正确。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感/untagged 不命中）、search_servers 新 tag 参数（hay 含 tags、分页前过滤）、to_connection_relevant 白名单加 tags（编辑标签不触发重连，origin comparable parity）+ 3 个单测——正确。
- src-tauri/src/commands/config.rs：get_server_config_for_copy / export_settings 两处导出 tags——正确。
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化（normalize_spec_nullable）+ list_tools 输出前 from_openapi_schema（双重转换幂等：nullable 已剥离）——正确。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None——正确。
- frontend/src/utils/serverTags.ts（新）：normalizeTags/tagKey/getServerTagList/serverHasTag/getServerTagOptions/buildTagFilterOptions/shouldClearTagFilter/isTagCommitKey，与 origin 同名文件语义一致——正确。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——正确。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 恒写 tags: normalizeTags(...)，空数组经 Rust 归一为 NULL——正确。
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串拒绝、normalizeTags 后再查超长（normalizeTags 不抛错，长度检查有效，UTF-16 语义与 Rust 一致）、KNOWN_KEYS 补 tags——正确。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''，与 Rust 命令签名对齐——正确。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags?——正确。
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist 建议、maxLength 64——正确（remove 为精确匹配，父级均传规范化值，安全）。
- frontend/src/components/ServerForm.tsx：tags 初始 normalizeTags(initialData)、TagInput 接入、建议来自 allServers——正确。
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）——正确。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags——正确。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 与 origin 3edd3ba 逐行一致（空列表置 false、成功置 true）——正确。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、后端搜索透传 tag、tag 失效自动清除（shouldClearTagFilter + hasLoadedServers 防加载期误清）——正确。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity，ActivityPage 分支嵌套正确）——正确。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 parity）——正确。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键六语齐全，searchPlaceholder 同步更新——键完整。
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）：26.11.15 一致；Cargo.lock/package-lock 同步。
- doc/upgrade/26.11.15.md：四项镜像 + 17 项评估记录完整，与 AGENTS.md 第三十轮条目一致。
- AGENTS.md §4.4：基线 874b72a、台账扩充、验证数据（cargo 469/tsc/vitest 229）记录完整。
- README.md：功能描述更新，但发现重复标题（见下）。

新发现：
- [L] README.md:65-66 —— `### 本地模型管理（向量 + 决策）` 标题连续重复两行。建议删除第 66 行重复标题。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth —— 递归遍历整份 spec，example/default 等数据节点内若恰有名为 "schema" 的键也会被 from_openapi_schema_depth 改写（origin 无 spec 级规范化，无 parity 基线；仅影响极端构造的示例数据展示，不影响校验正确性）。可接受，记录不修。
- [L] frontend/src/components/ui/TagInput.tsx remove() —— 按 `item !== tag` 精确匹配删除；若父级传入未规范化的含大小写变体的 value 会漏删。当前所有父级（ServerForm 初始 normalizeTags、onChange 恒规范化）均保证值已规范化，实际不可达。记录不修。

验证：cargo test --lib tag（9 passed）/ openapi（55 passed）；vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed。除上述 3 条 [L] 外，全量审查无新发现。

## Round 17（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：

- src-tauri/src/db/migration.rs — v42 迁移：pragma_table_info 幂等守卫 + ALTER ADD tags TEXT + fresh-DB/幂等测试。与 origin 0009-server-tags.sql 语义一致（NULL=untagged）。✅ 无问题。
- src-tauri/src/models/server.rs — ServerConfig.tags（serde default/skip_serializing_if none，往返不泄漏空字段）；normalize_tags：trim/空白折叠/UTF-16 长度≤64（对齐 JS String.length）/大小写去重/空→None，4 个单测覆盖。✅。
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags 列；create/update 经 tags_normalized_json（规范化结果同时喂 FTS 文本与列写入，单一事实源）；like_search 加第三 bind（COALESCE(tags,'[]') LIKE，转义一致）；map_row 防御读（坏 JSON warn+untagged，不炸整表）。✅。
- src-tauri/src/services/fts_service.rs — Servers 白名单加 tags；rebuild_one 走 text_columns 动态拼 SELECT，tags 原始 JSON 经 lindera tokenize（括号/引号为 separator 被剥离），与 create/update 的空格拼接 fts_text token 一致。✅（Round 10 发现的 rebuild 抹除问题确已修复）。
- src-tauri/src/services/openapi_schema.rs — from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type 才转数组、"null"→["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）；双深度帽 128 + 深嵌套不 abort 测试。✅。
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入时 normalize（非法 warn 丢弃，lenient 于前端 JSON 导入，注释已说明理由；create() 会再规范化兜底）。✅。
- src-tauri/src/services/rmcp_bridge.rs — 本轮 diff 无该文件改动（任务清单列入但 git diff 未含）；rag/service.rs 补 tags: None 字段（builtin ServerInfo 字面量，编译必需）。✅。
- src-tauri/src/commands/servers.rs — server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不匹配）+ search_servers 新 tag 参数（status 过滤后、分页前）+ hay 加 tags + to_connection_relevant 剥离 tags（对齐 origin comparable() 剥 tags，编辑标签不触发重连）+ 3 个 tag_filter 测试。✅。
- src-tauri/src/commands/config.rs — get_server_config_for_copy 与 export_settings 均加 "tags"（Option 序列化，null→导入端 None）。✅。
- src-tauri/src/mcp/openapi_transport.rs — fetch_spec 后整份 normalize_spec_nullable（call-time jsonschema 校验与 list_tools 广告一致）+ list_tools 每工具 input_schema 再过 from_openapi_schema（幂等双保险）。✅。
- frontend/src/utils/serverTags.ts（新）— 与 origin 3edd3ba 同名文件逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- frontend/src/utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，haystack 含 tags；与 origin diff 一致。✅。
- frontend/src/utils/serverFormPayload.ts — tags: normalizeTags(formData.tags)（空数组→Rust 端归一 None）。与 origin 一致。✅。
- frontend/src/utils/jsonImport.ts — tags 校验（非数组/非字符串 issue、超长 issue、空不写）。唯一偏差：桌面用 `!= null` 而 origin 用 `!== undefined`（显式 null 时桌面静默忽略、origin 报 issue）——[L]，无害。
- frontend/src/utils/tauriClient.ts — search_servers 映射补 tag（默认 ''）。✅。
- frontend/src/types/index.ts — ServerConfig.tags / ServerFormData.tags。✅。
- frontend/src/components/ui/TagInput.tsx（新）— 与 origin 逐行一致（IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist、maxLength 64）。✅。
- frontend/src/components/ServerForm.tsx — tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 allServers。✅。
- frontend/src/components/ServerCard.tsx — 标签 chips 展示（getServerTagList 过滤非字符串）。[L] key={tag}：DB 读回不重规范化，理论大小写重复键 React 警告，实际写路径已去重，不可达。
- frontend/src/components/JSONImportForm.tsx — 预览展示 tags。✅。
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers（成功加载 true / 无 tauri false / 失败保持），与 origin 一致；失败不清 tag 筛选是正确行为。✅。
- frontend/src/pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集+选中保留）、shouldClearTagFilter 自动清除、后端搜索透传 tag、client 路径透传、分页 clamp 兜底。桌面用 typeFilteredServers 替代 origin 的 allServers 是合理的桌面适配（builtin 过滤）。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色，与 origin 3ca8eb0 diff 逐行一致。✅。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅。
- locales 六语言 — en/zh/es/fr/tr/vi 均补齐 server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 更新，键完整一致。✅。
- 版本四源 — package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.15，两份 lock 同步。✅。
- doc/upgrade/26.11.15.md — 四项镜像 + 17 项不镜像裁定 + 升级说明，与 AGENTS.md §4.4 第三十轮记录一致。✅。
- AGENTS.md §4.4 — 基线 874b72a、台账追加 17 项、验证数据（469 cargo / 229 vitest）记录完整。✅。
- 新增测试文件（serverTags.test.ts / serverFilters.test.ts / serverTagsImport.test.ts）— 断言与实现语义对应（含非字符串过滤、大小写去重、超长拒绝、URL key 等）。✅。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — 桌面 `config.tags != null` vs origin `!== undefined`：显式 `"tags": null` 时桌面静默忽略、origin 报 issue。行为差异极小（null 语义上即未打标），可接受；如需严格 parity 可改为 `!== undefined`。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — 整份 spec 共享 128 深度预算：spec 嵌套接近 serde_json 128 上限时，深处 "schema" 节点可能因 depth 耗尽被跳过（降级安全、不崩溃；真实 spec 不可达）。可接受，记录不修。
- [L] frontend/src/components/ServerCard.tsx:810 — tag chips `key={tag}`：map_row 读回不重规范化，若 DB 中存在大小写变体重复标签会产生重复 React key（仅警告）。写路径已去重，实际不可达。记录不修。

除上述 3 条 [L] 外，全量审查无新发现。前轮已记录的 [L]（README 重复标题、normalize_spec example 内 "schema" 键、TagInput remove 精确匹配）本轮复核确认仍然成立且均为不可达/纯文档问题。

## Round 18（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + origin 对照 + 测试运行）：

- src-tauri/src/db/migration.rs — v42 迁移：pragma_table_info 幂等守卫、NULL=untagged 语义、v42_servers_tags_column 测试（直升+幂等重跑）通过。✅ 无新发现。
- src-tauri/src/models/server.rs — tags 字段 serde(default/skip_serializing_if)、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64 对齐 origin String.length、空→None）与 origin serverConfigPersistence.throw 语义一致；serde 往返测试通过。✅ 无新发现。
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时喂 FTS 文本与列，单一事实源）、like_search 加 tags LIKE（COALESCE '[]'）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅ 无新发现。
- src-tauri/src/services/fts_service.rs — Servers 白名单加 tags：rebuild 路径（原始 JSON 列拼接，分词器剥括号/引号）与增量路径（server_fts_text 空格拼接）token 一致，修复 Round 10 发现的 rebuild 抹标签问题。✅ 无新发现。
- src-tauri/src/services/openapi_schema.rs — from_openapi_schema 与 origin #1482 逐语义对齐（nullable 剥离、type:[T,"null"]/["null"]、递归键集、example/default/enum 不改写）；128 深度帽防原生栈溢出（文档化偏差，serde_json 128 解析限内不可达）；normalize_spec_nullable 覆盖 schema/schemas/definitions。测试全过。✅ 无新发现。
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入时 normalize_tags，非法告警丢弃（对齐 origin serverConfigPersistence 宽松读路径），DB 不变量由 create() 再强制。✅ 无新发现。
- src-tauri/src/services/rmcp_bridge.rs — 本轮 diff 无该文件改动（任务清单列入但 git diff 不含）；其消费的 ServerConfig 经 serde 兼容新字段。✅ 无新发现。
- src-tauri/src/commands/servers.rs — search_servers 新增 tag 参数（分页前过滤）、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、haystack 加 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连，对齐 origin comparable）。测试通过。✅ 无新发现。
- src-tauri/src/commands/config.rs — get_server_config_for_copy 与 export_settings 均含 tags；导入侧 settings_import 已覆盖，导出/导入往返闭合。✅ 无新发现。
- src-tauri/src/mcp/openapi_transport.rs — connect 时 normalize_spec_nullable 后才传入 OpenApiServer（call-time 校验与 list_tools 广告一致）；list_tools 输出再过 from_openapi_schema（幂等，无害）。✅ 无新发现。
- src-tauri/src/rag/service.rs — builtin ServerConfig 补 tags: None（编译必需）。✅ 无新发现。
- frontend/src/utils/serverTags.ts（新）— 与 origin 逐行等价（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅ 无新发现。
- frontend/src/utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，haystack 加 tags，与 origin 逐行等价。✅ 无新发现。
- frontend/src/utils/serverFormPayload.ts — buildServerPayload 恒写 tags: normalizeTags(...)；空数组经 Rust normalize_tags 归一为 NULL，往返正确。✅ 无新发现。
- frontend/src/utils/jsonImport.ts — tags 校验（非数组/非字符串/超长拒绝）与 origin 等价；`!= null` vs origin `!== undefined` 的 null 容忍差异（前轮已记 [L]，本轮确认：与 Rust serde null→None 容忍语义一致，属有意对齐后端）。✅ 无新发现。
- frontend/src/utils/tauriClient.ts — search_servers 映射补 tag 默认 ''；REST fallback body 透传。✅ 无新发现。
- frontend/src/types/index.ts — ServerConfig.tags / ServerFormData.tags 补齐。✅ 无新发现。
- frontend/src/components/ui/TagInput.tsx（新）— Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist 建议、maxLength=64、onBlur 提交；与 origin 等价。✅ 无新发现。
- frontend/src/components/ServerForm.tsx — TagInput 接入、初始 tags normalizeTags(initialData?.config?.tags)（非数组安全）、建议来自 allServers。✅ 无新发现。
- frontend/src/components/ServerCard.tsx — 标签 chips 展示（hub-tag 类存在）。✅ 无新发现。
- frontend/src/components/JSONImportForm.tsx — 预览展示 tags。✅ 无新发现。
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers 状态（成功加载 true、清空 false），供 shouldClearTagFilter 使用。✅ 无新发现。
- frontend/src/pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts 联动、后端搜索透传 tagFilter、tag 失效自动清除、tagOptions 与 origin 同构（不含 search）。✅ 无新发现。
- frontend/src/pages/Dashboard.tsx — value===0 中性色，与 origin #1504 逐字等价（数值型 stats 命中，字符串值回落 toneColor 与 origin 同）。✅ 无新发现。
- frontend/src/pages/ActivityPage.tsx — 零值分支提前，与 origin 等价。✅ 无新发现。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4（CSS 类存在），origin #1492 parity。✅ 无新发现。
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键六语言齐全，searchPlaceholder 更新一致。✅ 无新发现。
- 版本四源 — package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.15。✅ 无新发现。
- doc/upgrade/26.11.15.md — 四项镜像 + 17 项不镜像裁定记录完整，与实际改动一致。✅ 无新发现。
- AGENTS.md §4.4 — 基线 874b72a、台账新增 17 项裁定、验证数据（cargo 469/tsc/vitest 229）记录完整。✅ 无新发现。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib（tag/v42/from_oapi/spec_normalization）18 passed。

新发现：全量审查无新发现（前轮 3 条 [L] 均复核确认仍成立且不可达/纯文档级）。

## Round 19（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 相关上下文 + origin 对照）：

**Rust（10 文件）**
- db/migration.rs：v42 加 servers.tags TEXT，pragma 幂等守卫 + 幂等重跑测试；fresh-DB 直插/直查/NULL=untagged 均验证。✅ 无问题。
- models/server.rs：tags 字段 serde(default+skip_serializing_if) 往返测试覆盖；normalize_tags 用 encode_utf16().count() 对齐 origin String.length 语义，trim/空白折叠/大小写去重/≤64/空→None，与 origin normalizeServerTags 逐语义一致。✅。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]')）、map_row 防御性读（坏 JSON warn→untagged，不炸整表）。✅。
- services/fts_service.rs：Servers 白名单加 tags；rebuild_one 逐列空格拼接 + tokenize，与写路径 server_fts_text token 一致（分词器剥括号/引号）；白名单机制防 env/headers 泄露未被破坏。✅。
- services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts 逐语义对齐（nullable 无条件剥离、string type 才转数组、example/default/enum 不改写、非对象透传）；128 深度帽防原生栈溢出（origin JS RangeError 可捕获，Rust abort 不可，加帽合理）；normalize_spec_nullable 覆盖 schema/schemas/definitions 键 + 通用递归；测试含深嵌套有界性。✅。
- services/settings_import.rs：RawServerConfig.tags + 导入宽松丢弃（warn），与 create() 的严格规范化分层一致，注释说明与前端 JSON 导入（拒绝）的差异是有意的。✅。
- services/rmcp_bridge.rs：本轮 diff 无该文件改动（任务清单列入但改动集不含）；相邻 rag/service.rs builtin_server_info 补 tags: None 编译完整性。✅。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）+ tag 参数在分页前过滤（total 正确）+ hay 含 tags + to_connection_relevant 剥离 tags（对齐 origin mcpService.ts:2886 解构丢弃）。✅。
- commands/config.rs：copy/export 两处加 "tags"（None→null，settings_import RawServerConfig 与前端 jsonImport 均容忍 null）。✅。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools 输入 schema 再过 from_openapi_schema（幂等双重规范化）；修复 rmcp-openapi 调用时 jsonschema 拒绝 null 的 F-1。✅。

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin frontend/src/utils/serverTags.ts 逐行一致（本轮并排比对）。✅。
- utils/serverFilters.ts：tag 参数默认 ''、serverHasTag 先于 search、haystack 含 tags；selectServerPage 透传。✅。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。[L] 无超长前端预校验，>64 旧数据保存时由后端报错兜底（TagInput maxLength 阻止新增）。
- utils/jsonImport.ts：tags 入 KNOWN_KEYS；非数组/非字符串拒绝、超长拒绝（JS length=UTF-16 与 Rust 一致）、空数组不写入。✅。
- utils/tauriClient.ts：mapRestToCommand 与 invoke 结果映射均补 tag；search_servers 结果映射未受影响。✅。
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅。
- components/ui/TagInput.tsx（新）：与 origin TagInput 逐语义一致（IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、onBlur 提交、datalist、maxLength=64）；commit 的 length 相等判重逻辑经推演正确（next 恒为 value∪draft 的规范化超集）。✅。
- ServerForm.tsx：初始 tags 规范化、TagInput 接线、建议来自 allServers。✅。
- ServerCard.tsx：hub-tag 展示（CSS 类存在于 index.css:110）。✅。
- JSONImportForm.tsx：预览 tags。✅。
- contexts/ServerContext.tsx：hasLoadedServers 成功置 true/空列表置 false；useServerData 返回整个 context，ServersPage 可取到。✅。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、后端搜索透传 tag、shouldClearTagFilter 自动清除；typeFilteredServers 替代 origin 的 allServers 是桌面 builtin 过滤的有意适配。✅。
- Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity）。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（CSS 类存在 index.css:189）。✅。

**文档/版本/i18n**
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言全齐（grep 验证）。✅。
- 版本 26.11.15：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 四源一致。✅。
- doc/upgrade/26.11.15.md：四镜像 + 17 评估条目与 AGENTS.md §4.4 台账一致。✅。
- AGENTS.md §4.4：基线 874b72a、防重复评估台账扩充。✅。

新发现：
- [L] frontend/src/utils/serverFormPayload.ts:185 — buildServerPayload 对 tags 只 normalize 不做 ≤64 校验；DB 中已存在的超长标签在编辑保存时才由后端 create/update 报错（错误信息为后端字符串）。建议：前端 payload 构建或 ServerForm 提交前预校验并给出本地化错误（与 jsonImport 的超长拒绝对齐）。低危：TagInput maxLength=64 已阻止新输入，仅影响历史脏数据路径。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — 通用递归会进入 example/default 等非 schema 数据，若其中恰好含名为 "schema"/"schemas" 的键会被误当 schema 规范化（理论上可改写示例数据中的 nullable 字样）。origin 无 spec 级规范化（在 client 层转换），此为桌面端新增路径的理论边界；实际 OpenAPI 文档中 example 内含 "schema" 键且带 nullable:true 的概率极低。建议：可接受不改，或在递归中跳过 example/examples/default 键。

除上述 2 条 [L] 外，全量审查无新发现（无 [H]/[M]）。

## Round 20（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：

**Rust（10 文件）**
- db/migration.rs：v42 幂等加 servers.tags TEXT（pragma_table_info 防重入）；fresh-DB 直升测试含 NULL 读写 + 重跑幂等。✅ 无问题。
- models/server.rs：tags 字段 skip_serializing_if=None（serde 往返不污染旧配置）；normalize_tags trim/空白折叠/大小写去重/encode_utf16 计长（对齐 origin JS String.length）/空→None，4 个单测覆盖。✅。
- services/server_service.rs：7 处 SELECT 补 tags 列；create/update 经 tags_normalized_json（规范化结果同时喂列与 FTS 文本，单一事实源）；like_search 加第三 bind（COALESCE(tags,'[]')）；map_row 防御读（坏 JSON → warn + untagged，不炸整表）；测试构造补 tags:None。✅。
- services/fts_service.rs：Servers 白名单加 tags——rebuild 读原始 JSON 列经 tokenizer 剥括号/引号，与写路径空格拼接产生相同 token（已核对 tokenize_fields 分词行为），修复 Round 10 发现的 rebuild 抹标签问题。✅。
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable+string type→type 数组、递归键集合一致、example/default/enum 不改写）；新增 128 层深度帽（Rust 栈溢出 abort 不可捕获，合理偏离）；normalize_spec_nullable 覆盖 schema/schemas/definitions 键，泛走不误伤 example 数据；9 个新测试含深嵌套不 abort。✅。
- services/settings_import.rs：RawServerConfig 补 tags；导入规范化，非法告警丢弃（lenient，注释已说明与前端严格路径的刻意差异，DB 不变量由 create() 重申）。✅。
- services/rmcp_bridge.rs：本轮无 diff（任务清单列入但实际未改）；其 get_info 的 ServerConfig 构造经编译+全量测试验证无需 tags 字段改动。✅。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/未打标不匹配非空键）；search_servers 新增 tag 参数、hay 计数含 tags、分页前过滤；to_connection_relevant 剥离 tags（对齐 origin CONNECTION_RELEVANT_CONFIG_FIELDS 不含 tags）；3 个 tag_filter 测试。✅。
- commands/config.rs：copy/export 两处 JSON 加 tags（None 序列化为 null，导入侧 RawServerConfig Option 容忍，往返无损）。✅。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验与 list_tools 广告一致，桌面特有修复，注释充分）+ list_tools 输出再过 from_openapi_schema（幂等）。✅。
- rag/service.rs：builtin_server_info 补 tags:None（编译必需）。✅。

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 逐行一致（diff 仅注释）。✅。
- components/ui/TagInput.tsx（新）：与 origin 逐行一致；IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist。✅。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。✅。
- utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)（空→[]，Rust 侧归一为 NULL）。✅。
- utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝（UTF-16 length 与 Rust 一致）、KNOWN_KEYS 加 tags——与 origin jsonImport 逐语义一致。✅。
- utils/tauriClient.ts：servers/search 映射补 tag 透传。✅。
- types/index.ts：ServerConfig/ServerFormData 加 tags?: string[]。✅。
- components/ServerForm.tsx：TagInput 接入，初始值 normalizeTags(initialData?.config?.tags)，建议来自 getServerTagOptions(allServers)。✅。
- components/ServerCard.tsx：getServerTagList 防御渲染（非数组/非字符串过滤）。✅。
- components/JSONImportForm.tsx：预览显示 tags。✅。
- contexts/ServerContext.tsx：hasLoadedServers 标志（成功置 true、未登录分支置 false），供 tag 失效自动清除守卫。✅。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 联动、后端搜索透传 tag、shouldClearTagFilter effect；typeFilteredServers 替代 origin 的 allServers 为桌面 builtin 过滤的合理适配。✅。
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin #1504 逐字一致（含 formatTokens 字符串 "0" 不命中的同款 quirk——parity 忠实，非新缺陷）。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，CSS 类已存在（index.css:189）。✅。

**locales / 版本 / 文档**
- 六语言（en/zh/fr/tr/vi/es）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全 + searchPlaceholder 更新，i18n 键完整。✅。
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）一致 26.11.15；lock 文件同步。✅。
- doc/upgrade/26.11.15.md：四项镜像 + 17 项不镜像裁定记录完整；AGENTS.md 基线表/台账/轮次记录更新一致。✅。

**验证**：cargo test --lib 468 passed（1 例 group_service "database is locked" 为并发 flake，单跑通过，与 tags 无关）；前端 vitest 新增 3 套件 32/32 通过；tsc --noEmit 0 错。

新发现列表：全量审查无新发现。
（观察项，非缺陷：① commands/config.rs 导出未打标服务器时 tags 序列化为 null 而非省略——导入侧容忍，往返无损；② doc/upgrade/26.11.14.md 与 doc/review100_20261121.md 为未跟踪的历史轮产物，与本改动集正确性无关。）

## Round 21（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 关键上下文 + origin `git show 3edd3ba/6f9b1ca/8758fb4/3ca8eb0` 对照）：

- src-tauri/src/db/migration.rs：v42 迁移幂等（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、新增 v42 测试（NULL 直插/JSON 读写/重跑幂等）——正确，origin 0009-server-tags.sql parity。
- src-tauri/src/models/server.rs：`tags: Option<Vec<String>>`（skip_serializing_if None）、`normalize_tags`（trim/空白折叠/UTF-16 长度≤64 对齐 origin `String.length`/大小写去重/空→None）、4 个单测含 serde 往返——正确。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写入 `tags_normalized_json`（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加第三 bind（LOWER(COALESCE(tags,'[]'))）、map_row 防御读（坏 JSON 告警降级为 untagged，不炸整表）、server_fts_text 三参——正确；测试 helper 补 tags: None。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags（JSON 数组经分词器剥括号/引号后与写路径空格拼接 token 一致，避免 rebuild 抹标签）——正确且必要。
- src-tauri/src/services/openapi_schema.rs：`from_openapi_schema`（nullable:true+string type→[T,"null"]/["null"]，恒剥 nullable 键，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）与 origin #1482 逐语义对齐；深度帽 128（origin JS RangeError 可捕获 vs Rust abort，合理偏离）；`normalize_spec_nullable` 覆盖 schema 键/schemas/definitions 注册表+通用递归；9 个新测试含深嵌套不 abort——正确。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组 tags，不炸服务器）；畸形 tags（非数组）会使整个 settings 反序列化失败——与 origin settingsSync zod `z.array(z.string())` 行为一致，非缺陷。
- src-tauri/src/mcp/openapi_transport.rs：connect 前对 fetch_spec 结果 normalize_spec_nullable（调用时校验与 list_tools 广告一致）；list_tools 输出前 from_openapi_schema——正确，双端一致。
- src-tauri/src/commands/servers.rs：`server_matches_tag`（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥 tags（对齐 origin comparable()）——正确；3 个过滤测试。
- src-tauri/src/commands/config.rs：get_server_config_for_copy/export_settings 补 tags 字段——正确（未打标序列化为 null，导入侧容忍，往返无损）。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None——正确（编译必需）。
- src-tauri/src/services/rmcp_bridge.rs：任务清单列出但本轮 diff 无改动（其 get_info 返回的是 rmcp trait 的 ServerConfig，非本地模型），无需改动——确认无遗漏。
- frontend/src/utils/serverTags.ts（新）：与 origin 同名文件逐行一致（SERVER_TAG_MAX_LENGTH/normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）——parity 完整。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——正确，默认值不破坏既有调用。
- frontend/src/utils/serverFormPayload.ts：payload 恒带 normalizeTags 结果（空→[]，Rust 侧归一为 NULL）——正确。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；校验非数组/非字符串拒绝、超长拒绝、空不写——与 origin 基本一致，唯一偏差见新发现 [L-1]。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag（默认 ''）——正确，其他 /market、/cloud search 端点不受影响。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 加 tags——正确。
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing/keyCode 229 防抖、Backspace 删尾、blur 提交、datalist 建议、maxLength 64、aria-label removeTag——与 origin 对齐，正确。
- frontend/src/components/ServerForm.tsx：tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 allServers——正确。
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）——正确。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags——正确。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无服务器置 false）——与 origin 一致，正确。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tagFilter 经 tagKey 归一、后端搜索透传、tabCounts 联动、tagOptions（可见集+选中回退 allServers）、shouldClearTagFilter 自动清除（hasLoadedServers 守卫）——与 origin 对齐（desktop 用 typeFilteredServers 替代 allServers 属桌面类型筛选差异，合理）；tag 下拉计数不含搜索词与 origin 相同。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin #1504 parity）——正确。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin #1492 parity）——正确。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 更新，六文件 JSON 均可解析、键完整——正确。
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）26.11.4→26.11.15 + lock 文件——一致。
- doc/upgrade/26.11.15.md、AGENTS.md §4.4（第三十轮记录、台账扩充、基线 874b72a）——与实际改动面一致。
- README.md：功能描述扩充（决策/智能路由/文件历史），文档性质，与代码现状相符。

验证（本轮实测）：cargo test --lib tag 9 passed；cargo test --lib openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 3 套件 32 passed；tsc --noEmit 0 错。

新发现列表：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 与 origin `config.tags !== undefined` 存在偏差：导入 JSON 中显式 `"tags": null` 时桌面端报 issue 拒绝该服务器，origin 视为缺省接受。建议改为 `!== undefined` 以完全对齐（或保留并记录为有意收紧）。

## Round 22（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + origin 对照 + 测试运行）：

- src-tauri/src/db/migration.rs：v42 迁移（pragma_table_info 幂等加 servers.tags TEXT）、TARGET_VERSION 41→42、apply_migration 分派、新增 v42 测试（NULL 直插/JSON 读写/重跑幂等）——正确，与 origin 0009-server-tags.sql 语义一致。✅
- src-tauri/src/models/server.rs：ServerConfig.tags（serde default/skip_serializing_if）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/UTF-16 长度对齐 JS String.length/大小写去重/空→None）+ 4 测试——与 origin normalizeServerTags 逐语义对齐。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags 列、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本与列写入，单一事实源）、server_fts_text 加 tags、like_search 加 COALESCE(tags,'[]') LIKE、map_row 防御读（坏 JSON 告警降级为 untagged，不炸整表）——正确。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 "tags"（JSON 括号/引号被分词器剥离，与 server_fts_text token 一致；rebuild_all 不再抹掉标签）——修复成立，非敏感列白名单安全。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写、深度帽 128）+ normalize_spec_nullable（schema/schemas/definitions 节点定向转换）+ 10 测试——与 origin #1482 fromOpenApiSchema 逐语义对齐，深度帽防原生栈溢出合理。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输出前 from_openapi_schema 双保险（幂等）——广告与调用时校验一致。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃，宽松于前端导入，注释已说明理由；create() 再规范化兜底）——正确。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（hay 含 tags、分页前过滤）、to_connection_relevant 剥离 tags（编辑标签不触发重连）+ 3 测试——正确。✅
- src-tauri/src/commands/config.rs：get_server_config_for_copy / export_settings 输出 tags（None 经 skip_serializing_if 省略，导入端兼容）——正确。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None——编译完整性。✅
- frontend/src/utils/serverTags.ts（新）：normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter——与 origin 同名文件对齐。✅
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、blur 提交、datalist 建议、maxLength=64——正确。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数（haystack 含 tags、tag 先于 query 过滤）——正确，向后兼容默认 ''。✅
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 加 tags: normalizeTags——空数组经 Rust 归一为 NULL，无副作用。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags、非数组/非字符串拒绝、超长拒绝（JS length=UTF-16，与 origin 一致）、空列表不写入——正确。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 参数——与 Rust 命令签名一致。✅
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags——类型完整。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无认证置 false、失败保持 false）——供 tag 失效自动清除使用，语义正确。✅
- frontend/src/components/ServerForm.tsx：TagInput 集成 + tagSuggestions（getServerTagOptions(allServers)）+ 初始 normalizeTags——正确。✅
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）——正确。✅
- frontend/src/components/JSONImportForm.tsx：预览展示 tags——正确。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（含选中项失效保留 count 0）、后端搜索透传 tag、shouldClearTagFilter 自动清除——与 origin 逐行对齐（origin 多出的 edit/duplicate B1 守卫桌面已有）。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色——与 origin 3ca8eb0 逐行一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 8758fb4 一致，CSS 类已存在（index.css:189）。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 更新，六语言键完整无缺。✅
- 版本四源 26.11.15（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）+ lock 文件同步。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4（第三十轮记录、台账扩充、基线 874b72a）——与实际改动一致。✅
- README.md：功能描述刷新（决策支持/智能路由/本地模型），非本轮镜像项但为文档性补充，无代码影响。

验证：vitest 新增 3 测试文件 32 passed；cargo test --lib tag 9 passed、openapi 55 passed。

新发现：
- [L] src-tauri/src/services/server_service.rs:749（map_row tags 防御读）：origin readStoredServerTags 是逐条过滤（丢弃非法/超长条目、保留合法条目），桌面端是整列丢弃（JSON 解析失败才降级，JSON 合法但含超长条目会原样保留）。桌面写路径恒规范化所以实际不可达，仅手改 DB 场景行为有差异。建议：可接受，如追求逐条 parity 可在 map_row 内复用 normalize_tags 过滤。
- [L] src-tauri/src/services/openapi_schema.rs（normalize_spec_nullable_depth）：文档级递归会进入 example/default 等非 schema 子树，若示例数据内恰有名为 "schema" 的对象键会被误转换（origin 无 spec 级规范化，不存在此面）。实际 OpenAPI 文档中 example 内嵌 "schema" 键极罕见，且转换是幂等无害方向。建议：可接受；如要收紧可在 example/default/enum 键处剪枝。

## Round 23（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：

Rust：
- db/migration.rs(v42)：TARGET_VERSION 41→42、apply_migration 分发、migrate_v42 幂等（pragma_table_info 预检）、v42 测试（NULL 直插/JSON 读写/重跑幂等）——正确，origin 0009-server-tags.sql parity ✓。
- models/server.rs：tags 字段 serde default+skip_serializing_if、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度/空→None）与 origin normalizeServerTags 逐语义对齐；4 个单测覆盖 ✓。
- services/server_service.rs：7 处 SELECT 补 tags 列、like_search 第三 bind + COALESCE(tags,'[]')、server_fts_text 拼接规范化后 tags、tags_normalized_json 单一规范化源、create/update INSERT/UPDATE 列序与 bind 序一致（tags 在 oauth 后 enabled 前，两处一致）、map_row 防御读（坏 JSON 降级 untagged 不炸列表）、测试夹具补 tags:None——正确 ✓。
- services/fts_service.rs：Servers text_columns 加 tags；rebuild_one 按白名单列 SELECT（非 SELECT *，无密钥泄露面）；JSON 括号/引号经分词器与写路径空格拼接产生同 token，注释已论证 ✓。
- services/openapi_schema.rs：from_openapi_schema（nullable 剥离无条件、type 数组转换、递归键集与 origin fromOpenApiSchema 一致、example/default/enum 不改写）+ 128 深度帽（防原生栈溢出，origin JS RangeError 的 Rust 等价防护）+ normalize_spec_nullable（schema/schemas/definitions 键定向转换，其余递归）；13 个新测试全过 ✓。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整表，lenient 与 origin 存储读路径同向；create() 再规范化兜底）✓。
- services/rmcp_bridge.rs：本轮无 diff、无 tags 引用——tags 经 ServerConfig serde 自动透传，无需改动 ✓。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/未打标不匹配）、search_servers 新增 tag 参数（hay 含 tags、状态过滤后分页前过滤）、to_connection_relevant 剥离列表加 "tags"（strip 语义，与 origin pick-list 排除 tags 等价）✓。
- commands/config.rs：get_server_config_for_copy/export_settings 均加 "tags"（None 序列化为 null，导入端 Option 容忍）✓。
- mcp/openapi_transport.rs：connect 时 fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输出前 from_openapi_schema——广告与调用时校验一致（F-1 修复）✓。
- rag/service.rs：builtin_server_info 补 tags:None（编译必需）✓。

前端：
- utils/serverTags.ts（新）：与 origin 逐行等价（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）✓。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 search ✓。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 端 None→untagged，往返正确）✓。
- utils/jsonImport.ts：tags 非数组/非字符串元素拒绝、normalizeTags 后超长检查（规范化后长度判断正确）、空列表不写入 ✓。
- utils/tauriClient.ts：servers/search 映射补 tag 参数（默认 ''）✓。
- types/index.ts：ServerConfig.tags / ServerFormData.tags ✓。
- components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist 建议、maxLength=64——与 origin TagInput 语义一致 ✓。
- ServerForm.tsx：tags 初始 normalizeTags(initialData)、TagInput 接入、建议来自 allServers ✓。
- ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）✓。
- JSONImportForm.tsx：预览展示 tags ✓。
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true、空列表 false）供 tag 失效清除判定 ✓。
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、tagOptions/allTagOptions、shouldClearTagFilter 自动清除、后端搜索透传 tagFilter、依赖数组完整 ✓（与 origin #1507 ServersPage 逐块对齐，typeFilteredServers 为桌面 builtin 差异的合理适配）。
- Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504 parity）✓。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492 parity）✓。

locales：六语言均补 server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 5 键 + searchPlaceholder 更新，键集一致 ✓。
版本：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 四源均 26.11.15 ✓。
doc/upgrade/26.11.15.md、AGENTS.md §4.4（第三十轮记录、台账更新、基线 874b72a）：与实际改动一致 ✓。

验证（本轮实测）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi 55 passed。

新发现：
- [L] src-tauri/src/services/settings_import.rs:141（tags 导入）：注释称"invalid entries are warned and dropped"，实际是任一条目非法（如超长）时整表 tags 丢弃而非逐条过滤；且与前端 jsonImport 的"拒绝整个服务器"策略不同（注释已自述 deliberate）。行为 lenient、有告警、create() 兜底，可接受。建议：如追求注释准确性可改为逐条过滤或修正注释措辞。
- 全量审查无其他新发现（无 [H]/[M]）。

## Round 24（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + origin 对照 + 测试运行）：

- src-tauri/src/db/migration.rs：v42 迁移幂等（pragma_table_info 预检）、TARGET_VERSION 41→42、dispatch 分支、新增 v42 测试（NULL 直插/写读/重跑幂等）——正确，与 origin 0009-server-tags.sql 语义一致。✅
- src-tauri/src/models/server.rs：ServerConfig.tags（default+skip_serializing_if）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64 对齐 JS String.length/空→None）、4 个单测——正确，serde 往返验证通过。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写入 tags_normalized_json（规范化单源）、server_fts_text 含 tags、like_search 加第三 bind（COALESCE(tags,'[]')）、map_row 防御读（坏 JSON→warn+untagged，flatten 链正确）——正确。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags，修复 rebuild 抹标签问题；JSON 列分词与写路径 token 一致性论证成立。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable:true+string type→[T,"null"]/["null"]、无条件剥 nullable、递归键集合相同、example/default/enum 不改写）；深度帽 128 防原生栈溢出（origin JS RangeError 的 Rust 等价防护）；normalize_spec_nullable 覆盖 schema/schemas/definitions；测试含深嵌套不 abort。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整个列表，lenient 有注释说明与前端严格路径的刻意分歧）——正确。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 一致性，桌面特有修复）+ list_tools input_schema 再过 from_openapi_schema（幂等，与 origin #1482 openapi.ts 客户端侧包裹等价）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥 tags（对齐 origin comparable() 剥 tags）——正确，3 个单测过。✅
- src-tauri/src/commands/config.rs：copy/export 两处加 "tags"——None 序列化为 null，导入侧（settings_import raw.tags Option / 前端 jsonImport != null 判断）均容忍，无害。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None——编译完整性。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——与 origin 相同。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags) 恒写数组，空数组→Rust 归一 None，清标签可落库。✅
- frontend/src/utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空不写）与 origin 逐行一致（!= null vs !== undefined 差异无害）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag（默认 ''），唯一调用方已覆盖。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 加 tags?。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行一致（IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur commit、重复 tag 不触发 onChange 的 origin 行为保留）。✅
- frontend/src/components/ServerForm.tsx：tags 初始化 normalizeTags(initialData?.config?.tags)、TagInput 接线、建议来自 allServers——与 origin 相同。✅
- frontend/src/components/ServerCard.tsx：标签展示 hub-tag（CSS 类存在）——与 origin 相同。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags——与 origin 相同。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（加载成功 true/无服务器 false）——与 origin 相同。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions/allTagOptions、shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组完整——与 origin 语义一致（typeFilteredServers 为桌面既有适配）。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色——与 origin 3ca8eb0 逐字符一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 8758fb4 逐字符一致，CSS 类已存在。✅
- locales 六语言：en/zh/es/fr/tr/vi 均补 server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 更新，键完整一致。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）：26.11.4→26.11.15 一致，lock 文件同步。✅
- doc/upgrade/26.11.15.md：四项镜像 + 17 项不镜像记录与实际改动吻合。✅
- AGENTS.md §4.4：基线 874b72a、台账追加、第三十轮记录完整。✅
- 未跟踪测试文件（serverTags/serverFilters/serverTagsImport.test.ts）：vitest 32 passed；Rust tag/v42/from_oapi/spec_normalization 测试全部通过（本轮实跑验证）。

新发现：
- [L] README.md:65-66 —— 本次 diff 引入重复标题「### 本地模型管理（向量 + 决策）」连续两行。建议删除第 66 行重复行。

## Round 25（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + origin 对照 + 测试验证）：

**Rust（10 文件）**
- db/migration.rs：v42 加 servers.tags TEXT，pragma 幂等守卫 + 幂等重跑测试；fresh-DB 直插/直查/NULL 语义均有测试。✅
- models/server.rs：tags 字段 skip_serializing_if=None（serde 往返不污染旧配置）；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（与 JS String.length 对齐）/空→None，4 个单测覆盖。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时喂 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]')）、map_row 防御性坏 JSON→warn+untagged（不炸整表）。✅
- services/fts_service.rs：Servers text_columns 加 tags；FTS 表列为固定 zh/py/ini，rebuild 回填 SELECT 拼接 tags 列与写路径 server_fts_text token 一致（Round 10 发现的 rebuild 抹标签问题已闭环）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type→[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）；128 深度帽防原生栈溢出（origin JS RangeError 可捕获，Rust abort 不可，加帽合理），深嵌套测试验证帽下片段原样保留。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化，非法整组丢弃+warn（与前端拒绝整服务器不同，注释已声明为有意宽松）；create() 二次规范化兜底。✅
- services/rmcp_bridge.rs：本轮无 tags/nullable 相关改动面（未触及）。✅
- commands/servers.rs：server_matches_tag（空 key 全匹配、大小写不敏感精确、untagged 不匹配非空 key，3 测试）；search_servers 新增 tag 参数、hay 含 tags、过滤在分页前（total 正确）；to_connection_relevant 剥离 tags（改标签不触发重连）。✅
- commands/config.rs：copy 与 export_settings 两处导出均含 tags，导入侧 settings_import 可读回，serde 往返闭环。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（修 rmcp-openapi 调用时 jsonschema 拒 null）+ list_tools input_schema 过 from_openapi_schema；两次规范化幂等（nullable 已剥离则无操作）。✅
- rag/service.rs：builtin_server_info 补 tags: None（编译完整性）。✅

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，与 origin diff 一致。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；校验非数组/非字符串/超长拒绝。与 origin 唯一微差：`config.tags != null`（null 静默跳过）vs origin `!== undefined`（null 报 issue）——[L]，桌面更宽松但无害。✅
- utils/tauriClient.ts：mapRestToCommand servers/search 补 tag 透传，默认 ''。✅
- types/index.ts：ServerConfig/ServerFormData 加 tags?: string[]。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229、datalist、maxLength）。✅
- ServerForm.tsx：tagSuggestions 来自 allServers、初始 normalizeTags、TagInput 挂载，与 origin 一致。✅
- ServerCard.tsx：标签展示 hub-tag，与 origin 一致。✅
- JSONImportForm.tsx：预览 tags join，与 origin 一致。✅
- contexts/ServerContext.tsx：hasLoadedServers 成功置 true/无 token 置 false，与 origin 一致（失败路径不清 tag，正确）。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions/allTagOptions、shouldClearTagFilter 自动清除、后端搜索路径透传 tag、依赖数组完整；与 origin 结构一致（桌面额外 typeFilteredServers 前置为既有差异）。✅
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅

**其他**
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 更新，6/6 齐全，i18n 键完整。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）均 26.11.15，Cargo.lock 同步。✅
- doc/upgrade/26.11.15.md：四镜像 + 17 评估条目与 AGENTS.md 第三十轮记录一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加、验证数据记录完整。✅

**验证**：vitest 3 个新测试文件 32 passed；cargo test --lib（tag/v42/from_oapi/spec_normalization 过滤）18 passed。

**新发现**：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 与 origin `!== undefined` 存在微差：导入 JSON 中显式 `"tags": null` 桌面端静默忽略，origin 报 issue。建议改为 `!== undefined` 以完全对齐（或保留并记录为有意宽松）。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — 文档级递归会进入 `example`/`examples`/`default` 等**文档级**示例值，schema 形示例数据中的 `nullable:true` 会被改写（origin 无 spec 级规范化，无 parity 冲突；仅影响 spec 内示例展示数据，非校验路径）。建议对 example/examples/default 键跳过递归。

除上述 2 条 [L] 外，全量审查无新发现。

## Round 26（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照 + 测试运行）：

**Rust（10 文件）**
- db/migration.rs — v42 幂等加列（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发、fresh-DB 直插/直查/重跑测试；与 origin 0009-server-tags.sql 语义一致。✅ 无问题。
- models/server.rs — `tags: Option<Vec<String>>`（serde default+skip_serializing_if=None 往返不吐 "tags":null，测试覆盖）；`normalize_tags` trim/空白折叠/大小写去重/UTF-16 长度≤64（与 JS String.length 对齐）/空→None；4 个单测全过。✅。
- services/server_service.rs — 7 处 SELECT 补 tags 列、create/update 写 tags_normalized_json（规范化结果同时喂 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御性解析（坏 JSON 告警降级为 untagged，不炸整表）。✅。
- services/fts_service.rs — Servers text_columns 加 "tags"：create/rebuild 共用该白名单，修复 Round 10 发现的 rebuild 抹标签问题；tags 为 JSON 数组文本，分词后与 server_fts_text 空格拼接 token 一致。✅。
- services/openapi_schema.rs — `from_openapi_schema` 与 origin #1482 逐语义对齐（nullable 剥离、type:[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写、非对象透传）；新增 128 深度帽（Rust 栈溢出=abort，比 JS RangeError 严重，帽合理）+ 深嵌套测试；`normalize_spec_nullable` 文档级遍历（schema/schemas/definitions 分支）。55 个 openapi 测试全过。⚠️ 2 条 [L] 见下。
- services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，宽松设计有注释说明）；走 server_service::create() → FTS 同步写入。✅。
- services/rmcp_bridge.rs — 本轮 diff 无该文件改动（任务清单列入但 git diff 未含）；tags 经 ServerConfig serde 自动透传，无遗漏。✅。
- commands/servers.rs — `server_matches_tag`（空键全匹配/大小写不敏感精确/untagged 不匹配非空键）、search_servers 新增 tag 参数（状态过滤后、分页前应用，total 正确）、token 计数 hay 含 tags、`to_connection_relevant` 白名单加 "tags"（编辑标签不触发重连，对齐 origin comparable() 剥 tags）；3 个 tag_filter 测试全过。✅。
- commands/config.rs — get_server_config_for_copy 与 export_settings 均输出 tags（导出→导入 serde 往返闭合）。✅。
- mcp/openapi_transport.rs — fetch_spec 后先 normalize_spec_nullable（call-time jsonschema 校验与 list_tools 广告一致，rmcp-openapi 0.32 特有修复）；list_tools 输出前再过 from_openapi_schema（对齐 origin #1482 挂点）。双重规范化幂等无冲突。✅。

**前端（16 文件）**
- utils/serverTags.ts（新）— 与 origin 3edd3ba 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数；tag 过滤在 query 短路前（空 query 也生效）；haystack 含 tags。与 origin 一致。✅。
- utils/serverFormPayload.ts — config.tags = normalizeTags(formData.tags)。✅。
- utils/jsonImport.ts — tags 校验（非数组/非字符串拒绝、超长拒绝、空不写）；`!= null` 比 origin `!== undefined` 宽松（null 容忍，前轮已记 [L]，维持）。✅（1 条已知 [L]）。
- utils/tauriClient.ts — servers/search 映射补 tag 透传（默认 ''）。✅。
- types/index.ts — ServerConfig.tags / ServerFormData.tags。✅。
- components/ui/TagInput.tsx（新）— 与 origin 逐行一致（IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist、maxLength=64）。✅。
- ServerForm.tsx — tags 初始化 normalizeTags(initialData?.config?.tags)、TagInput 接线、建议来自 allServers；与 origin 结构一致（桌面无 UserGroupSelection/OpenApiToolStats，属既有差异）。✅。
- ServerCard.tsx — 标签展示块与 origin 一致。✅。
- JSONImportForm.tsx — 预览 tags（缩进层级随桌面文件略有差异，语义一致）。✅。
- contexts/ServerContext.tsx — hasLoadedServers（成功置 true、无 token 置 false）与 origin 一致。✅。
- pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集+选中保留）、shouldClearTagFilter 自动清除、后端搜索路径透传 tag、客户端路径 selectServerPage 透传；桌面适配（typeFilteredServers/typeFilter）合理。✅。
- Dashboard.tsx — value===0 中性色，与 origin 3ca8eb0 逐字一致。✅。
- ActivityPage.tsx — 零值分支提前，与 origin 一致。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致；hub-icon-btn 类在 index.css:189 存在。✅。

**文档/版本/i18n**
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全，searchPlaceholder 更新；en/zh/fr/tr/vi/es 逐个核对无缺键。✅。
- 版本四源 — package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.15。✅。
- doc/upgrade/26.11.15.md — 四镜像 + 17 评估条目与 AGENTS.md 台账一致。✅。
- AGENTS.md §4.4 — 基线 874b72a、21 commit 评估、新台账 17 条、第三十轮记录完整。✅。
- README.md — 功能描述更新（非本轮镜像范围，一致性可接受）。

**验证**：cargo test --lib tag → 9 passed；cargo test --lib openapi → 55 passed；vitest serverTags/serverFilters/serverTagsImport → 32 passed。

**新发现**：
- [L] src-tauri/src/services/openapi_schema.rs:404（normalize_spec_nullable_depth）— 文档级递归会进入 `example`/`examples`/`default` 等**文档级**示例值：若示例数据恰为 schema 形且含 `nullable:true`，会被改写（origin 无 spec 级规范化，无 parity 冲突；仅影响 spec 内示例展示数据，不在校验路径）。建议对 example/examples/default 键跳过递归。
- [L] src-tauri/src/services/openapi_schema.rs:398 — "schema" 分支用 from_openapi_schema_depth 转换后不再向转换结果内递归查找嵌套 "schema" 键（如 `not:{"schema":…}` 等非标准嵌套）；from_openapi_schema_depth 自身不识别 "schema" 键。极端边角，实际 OpenAPI/Swagger 不出现。建议在 from_openapi_schema_depth 的递归键集中补 "schema" 或忽略。

除上述 2 条 [L]（均为前轮已记录问题的同源确认，非新缺陷类别）外，全量审查无新发现。

## Round 27（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：

**Rust（10 文件）**
- db/migration.rs：v42 幂等加列（pragma_table_info 预检）、TARGET_VERSION 42、apply_migration 分派、fresh-DB 测试含 NULL 读写与重跑幂等 — 正确，origin 0009-server-tags.sql parity ✓
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if none）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试覆盖 — ✓
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时喂 FTS 文本与列，单一事实源）、like_search 第三 bind COALESCE(tags,'[]')、map_row 防御读（坏 JSON → warn + untagged，不炸整表）— map_row 的 map_err→ok→flatten 链验证正确 ✓
- services/fts_service.rs：Servers text_columns 加 tags；FTS 表为通用 zh/py/ini 列结构，text_columns 驱动拼接，与 server_fts_text 空格拼接 token 一致，rebuild 不会抹标签 — ✓
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type 才转数组、example/default/enum 不改写）；双深度帽 128 防 native 栈溢出（origin JS RangeError 可捕获，Rust abort 不可，加帽合理）；normalize_spec_nullable 跳过 example/examples/default — ✓（见 L-1 小瑕疵）
- services/settings_import.rs：RawServerConfig.tags + 导入规范化，非法整组丢弃并 warn（lenient，与前端 JSON 导入拒绝语义不同，注释已声明为有意设计）— ✓
- services/rmcp_bridge.rs：本轮 diff 无该文件改动（任务清单列入但 git diff 未含），无需复核 — N/A
- commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数在分页前过滤、hay 计数含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连，origin comparable parity）— ✓
- commands/config.rs：copy/export 两处导出 tags — ✓
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ Tool 构造时 from_openapi_schema（对已规范化 spec 幂等：type 数组非 string 不再转换）— ✓

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行 diff 仅差 2 行注释 — 完全 parity ✓
- components/ui/TagInput.tsx（新）：同上，仅注释差异；IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur 提交 — ✓
- utils/serverFilters.ts：tag 参数 + haystack 含 tags，与 origin diff 为空 — ✓
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空→[]，Rust 侧归一为 NULL）— ✓
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；校验块与 origin 逐行同（除 != null vs !== undefined，见 L-2）— ✓
- utils/tauriClient.ts：search_servers 映射补 tag — ✓
- types/index.ts：ServerConfig.tags / ServerFormData.tags — ✓
- components/ServerForm.tsx：TagInput 集成 + 初始 normalizeTags(initialData?.config?.tags)（undefined 安全）+ 建议来自 allServers — 与 origin hunk 一致 ✓
- components/ServerCard.tsx：标签展示 hunk 与 origin 一致 ✓
- components/JSONImportForm.tsx：预览 tags hunk 与 origin 一致 ✓
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false），供 tag 失效清除防误清 — ✓
- pages/ServersPage.tsx：?tag= URL 持久化、tabCounts/tagOptions/allTagOptions、shouldClearTagFilter 自动清除、后端搜索透传 tag；用 typeFilteredServers 替代 origin 的 allServers 是桌面 typeFilter 特有的正确适配 — ✓
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致 ✓
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致 ✓

**其他**
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 全部齐备；es/fr/tr/vi 措辞与 origin 略异但语义等价（桌面自有翻译风格），键完整无缺失 — ✓
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）均 26.11.15 — ✓
- doc/upgrade/26.11.15.md：4 项镜像 + 17 项不镜像裁定与 AGENTS.md 台账一致 — ✓
- AGENTS.md §4.4：基线 874b72a、台账追加本轮 17 项裁定、验证数据（cargo 469 / vitest 229）记录完整 — ✓

**验证（本轮实测）**：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test tag 9 passed、openapi_schema 44 passed。

**新发现**：
- [L] src-tauri/src/services/openapi_schema.rs:404（normalize_spec_nullable_depth）："schemas"/"definitions" 键在任意深度都被当作 schema 注册表处理——若某 schema 的属性恰好名为 "schemas" 且值为对象，其条目会被 from_openapi_schema_depth 改写（数据被误当 schema）。实际 OpenAPI 文档中该形状罕见且改写仅影响 nullable 关键字，风险极低。建议：仅在 paths/components 顶层（或 depth 较浅处）匹配注册表键，或加 key 上下文判断。
- [L] frontend/src/utils/jsonImport.ts:188：`config.tags != null` 与 origin 的 `!== undefined` 存在微小 parity 偏差——导入 JSON 中显式 `"tags": null` 时桌面静默忽略，origin 会报 "must be an array of strings"。行为更宽松，无功能危害。建议：如追求严格 parity 改为 `!== undefined`。
- 其余全量审查无新发现。

## Round 28（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/全文 + origin `git show 3edd3ba/6f9b1ca/8758fb4/3ca8eb0` 对照 + 测试实跑验证）：

**Rust（10 文件）**
- db/migration.rs：v42 迁移（pragma_table_info 幂等守卫 + ALTER ADD tags TEXT）、TARGET_VERSION 41→42、apply_migration 分发、新增 v42 测试（直升/NULL 读写/重跑幂等）。正确，与 origin docs/migrations/0009-server-tags.sql 语义一致。✅
- models/server.rs：`tags: Option<Vec<String>>`（serde default + skip_serializing_if none）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/UTF-16 长度上限对齐 JS String.length/大小写去重/空→None）+ 4 个单测。与 origin normalizeServerTags 逐语义对齐（origin 抛 ValidationError，桌面返回 Err → create/update 拒绝，等价）。✅
- services/server_service.rs：7 处 SELECT 补 tags 列、create/update 写入 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、server_fts_text 追加 tags、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御读（坏 JSON 告警降级为 untagged，不炸整表）、测试 cfg 补 tags: None。✅
- services/fts_service.rs：Servers 白名单加 tags。本轮实读 tokenizer 确认：列内 JSON `["a","b"]` 与写路径空格拼接产生相同 token（标点切段），rebuild 与 create/update 索引一致，Round 10 发现的抹除缺陷确已修复。✅
- services/openapi_schema.rs：from_openapi_schema（nullable 剥离无条件、string type→[T,"null"]/["null"]、仅递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 数据不改写）与 origin fromOpenApiSchema 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 转换 + example/examples/default 跳过）为桌面特有补充（rmcp-openapi 用原始 spec 做调用期校验），双端规范化幂等；深度帽 128 双侧 + 溢出测试。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整个列表，lenient 设计已注释说明，与前端 JSON 导入拒绝语义的差异是有意为之）。✅
- services/rmcp_bridge.rs：本轮 diff 无改动（任务清单列入但实际未变更；get_info 为 rmcp ServerConfig，无关）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤 + hay 含 tags）、to_connection_relevant 剥离列表加 "tags"（实读确认该列表为 remove 语义，与 origin comparable() 剥 tags 对齐）+ 3 个 tag_filter 测试。✅
- commands/config.rs：get_server_config_for_copy 与 export_settings 均补 "tags"（与 origin serverConfigPresenter/templateService/settingsSync 补 tags 对齐，导出-导入往返闭合）。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema 经 from_openapi_schema（镜像 origin openapi.ts 的 fromOpenApiSchema 调用点）。✅
- rag/service.rs：builtin_server_info 补 tags: None（唯一非测试 ServerConfig 字面量补齐点，已 grep 全量核对无遗漏）。✅

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 逐字节一致（diff 为空）。✅
- components/ui/TagInput.tsx（新）：与 origin 仅差 2 行注释；Enter/逗号/IME(keyCode 229)/Backspace/datalist/maxLength=64 全对齐。✅
- utils/serverFilters.ts：与 origin 逐字节一致（diff 为空）；tag 参数默认 ''，全部调用点（ServersPage 2 处 + 内部 1 处）已更新。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：tags 校验块与 origin 逐行一致（KNOWN_KEYS 差异为桌面既有分叉）；`!= null` vs origin `!== undefined` 的微小偏差前轮已记录，本轮确认维持。✅
- utils/tauriClient.ts：servers/search 映射补 tag: b?.tag ?? ''，命令签名与 Rust 对齐。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags 补齐。✅
- components/ServerForm.tsx：TagInput 集成 + tagSuggestions（getServerTagOptions(allServers)）+ 初始 normalizeTags，与 origin 结构一致。✅
- components/ServerCard.tsx：标签展示块与 origin 逐行一致。✅
- components/JSONImportForm.tsx：预览块与 origin 逐行一致。✅
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true / 未登录置 false）与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（visible+selected 兜底）、shouldClearTagFilter 自动清除、后端搜索透传 tag；与 origin 逻辑一致（typeFilteredServers 替代 allServers 为桌面 typeFilter 既有分叉，自洽）。origin 同 commit 的 searchPlaceholder 键切换桌面已就位。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色与 origin 3ca8eb0 逐字符一致（含 formatTokens 返回字符串时同样不触发的共享边界）。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4 与 origin 8758fb4 一致。✅

**locales / 版本 / 文档**
- 六语言（en/zh/es/fr/tr/vi）：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 改写全部就位，键名与 origin 一致。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）均 26.11.15，lock 文件同步。✅
- doc/upgrade/26.11.15.md：4 项镜像 + 17 项不镜像裁定记录完整，与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、防重复评估台账扩充、验证数据（cargo 469/tsc 0/vitest 229）记录完整。✅

**验证实跑**：vitest serverTags/serverFilters/serverTagsImport 3 文件 32 测试全过；cargo test --lib tag 9 测试全过。

**新发现**：
- [L] src-tauri/src/services/openapi_schema.rs（normalize_spec_nullable_depth）："enum"/"const" 键未加入跳过列表——枚举值/常量若为对象且内部恰有 "schema" 键，会被 from_openapi_schema_depth 改写（数据被误当 schema）。origin 无对应 spec 级遍历（桌面特有补充），实际 OpenAPI 文档中对象形枚举极罕见，风险极低。建议：将 "enum"/"const" 与 "example"/"examples"/"default" 一并跳过。
- [L] src-tauri/src/services/server_service.rs（map_row tags 防御读）：任一非法条目导致整个 tags 列表丢弃（untagged），origin readStoredServerTags 是逐条过滤保留合法条目。桌面因列存单个 JSON 字符串、解析失败无法逐条恢复，属可接受的防御性差异，仅记录不要求修。
- 其余全量审查无新发现。

## Round 29（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取；origin 对照 3edd3ba/6f9b1ca/8758fb4/3ca8eb0）：

- db/migration.rs：v42 加 servers.tags TEXT，pragma_table_info 幂等守卫 + 测试（直升/NULL/读写/重跑）。✓ 无问题。
- models/server.rs：tags 字段 serde default+skip_none；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（对齐 JS String.length，比 byte/char 计数更贴 origin）/空→None；4 个单测含 serde 往返。✓。
- services/server_service.rs：7 处 SELECT 补 tags 列；create/update 经 tags_normalized_json 规范化后写列且 FTS 文本同源；like_search 加第三 bind（COALESCE(tags,'[]') LIKE）；map_row 防御性读 tags（坏 JSON 告警→untagged）。✓（见 L-2 parity 偏差）。
- services/fts_service.rs：Servers 白名单加 tags；rebuild_one 拼接原始 JSON 列，tokenize_fields 跳 separator，`["a","b"]` 与空格拼接产生相同 token——写路径/重建路径一致。✓。
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 剥离、type:[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、非对象透传）；normalize_spec_nullable 全文档遍历 + example/examples/default/enum/const 跳过 + schemas/definitions 注册表 + 双 128 深度帽（serde_json 解析限 128，帽一致）；11 个新测试含深嵌套不 abort。✓。
- services/settings_import.rs：RawServerConfig.tags + 导入时 normalize，非法整表丢弃并告警（lenient 设计，DB 层 create() 再兜底）。✓（见 L-1）。
- services/rmcp_bridge.rs：无改动（其 get_info 返回的是 rmcp 的 ServerConfig，非 models::ServerConfig，无需补 tags）。✓。
- mcp/openapi_transport.rs：connect 时对整个 spec 先 normalize_spec_nullable 再生成工具；list_tools 输出前再过 from_openapi_schema（幂等双保险）。✓。
- commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/无标签不匹配）+ search_servers 新 tag 参数（分页前过滤，builtin 无标签被排除）+ hay 含 tags + to_connection_relevant 白名单加 "tags"（改标签不触发重连）；3 个 tag_filter 测试。✓。
- commands/config.rs：copy/export 两处 JSON 加 tags（写路径已规范化，往返一致）。✓。
- rag/service.rs：builtin ServerInfo 补 tags: None。✓。
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差注释行，完全一致。✓。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数 + haystack 含 tags，与 origin 一致。✓。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 相同。✓。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；校验块与 origin 逐语义一致（非数组/非字符串拒绝、超长拒绝、空归一不写）。✓（见 L-3 null 容忍偏差）。
- utils/tauriClient.ts：search_servers 映射加 tag 透传（默认 ''）。✓。
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✓。
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差注释；Enter/逗号/失焦提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、maxLength=64。✓。
- ServerForm.tsx：tags 初始化 normalizeTags(initialData)、TagInput 接入、建议来自 getServerTagOptions(allServers)。✓。
- ServerCard.tsx：标签展示 hub-tag，key=tag（规范化后唯一）。✓。
- JSONImportForm.tsx：预览显示 tags。✓。
- contexts/ServerContext.tsx：hasLoadedServers（成功 true/未登录 false），与 origin 相同三处。✓。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、客户端路径传 tagFilter；与 origin 逻辑一致（desktop 用 typeFilteredServers 替代 allServers 属 builtin 过滤的合理适配）。✓。
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✓。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✓。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言齐全，键完整。✓。
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）均 26.11.15；doc/upgrade/26.11.15.md 与 AGENTS.md §4.4 台账/镜像记录一致。✓。
- 验证：vitest 新增 3 测试文件 32 passed；cargo test tag 9 passed、openapi 55 passed。

新发现：
- [L] src-tauri/src/services/settings_import.rs:38 — RawServerConfig.tags 为 Option<Vec<String>>，导入 JSON 中某服务器 tags 类型错误（如字符串）会使整个 McpSettings 反序列化失败、整个导入中止；origin 是 per-server 校验只拒该服务器。与既有 args/env 字段同一宽容模型，非本轮回归。建议：改 Option<serde_json::Value> + per-server 容错解析，或文档记录该限制。
- [L] src-tauri/src/services/server_service.rs:749-760 — map_row 对坏 tags JSON 丢弃整个列表；origin readStoredServerTags 是逐条过滤非法项保留合法项。桌面端只写规范化 JSON，仅外部改库才触发，影响极小。建议：如追求逐条 parity 可改为过滤式读取。
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 容忍 null（跳过校验），origin `!== undefined` 会把 null 报为 "must be an array of strings"。属有意放宽（任务描述"null 容忍"），行为更友好，仅记录与 origin 的偏差。

## Round 30（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：

**Rust（10 文件）**
- db/migration.rs：v42 加 servers.tags TEXT，pragma_table_info 幂等守卫 + 单测（直升/NULL 语义/重跑）。✅ 无问题。
- models/server.rs：tags 字段 skip_serializing_if=None；normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64（对齐 JS String.length）/空→None，4 个单测含 serde 往返。✅。
- services/server_service.rs：7 处 SELECT 补 tags 列；create/update 经 tags_normalized_json（规范化结果同时喂 FTS 文本与列写入，单一事实源）；like_search 加第三 bind（COALESCE(tags,'[]')）；map_row 对坏 JSON 防御性降级为 untagged（warn 不炸整表）。✅。
- services/fts_service.rs：Servers text_columns 加 tags；rebuild_one 直接从 servers 表 SELECT 该列（TEXT），fts5 表结构不变无需迁移；白名单机制防密钥列入索引。✅（Round 10 发现的 rebuild 抹标签问题确已修复）。
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable 剥离、type 数组、properties/items/additionalProperties/not/allOf/anyOf/oneOf 递归、example/default/enum 不改写）；Rust 侧额外加 128 深度帽（JS RangeError 可捕获 vs Rust 栈溢出 abort，合理增强）；normalize_spec_nullable 跳过 example/examples/default/enum/const 五键。55 个 openapi 测试全过。✅。
- services/settings_import.rs：RawServerConfig 加 tags；导入时 normalize，非法整组丢弃 + warn（与前端拒绝整服务器的差异已在注释声明为有意宽松）。✅。
- services/rmcp_bridge.rs：本轮无 diff（任务清单列入但改动集不含）；cargo check 通过证明所有 ServerConfig 构造点已覆盖 tags 字段。✅。
- commands/servers.rs：server_matches_tag（空 key 全匹配、大小写不敏感精确、untagged 不匹配非空 key）；search_servers 新增 tag 参数、hay 含 tags、过滤在分页前；to_connection_relevant 剥离 tags（与 origin comparable() 剥 tags 方向一致，已读函数体确认是 strip 列表）。3 个单测过。✅。
- commands/config.rs：get_server_config_for_copy / export_settings 两处 json! 补 tags。✅。
- mcp/openapi_transport.rs：connect 时 fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）；list_tools 输出前 from_openapi_schema。✅。
- （rag/service.rs：builtin_server_info 补 tags: None，编译必需，✅。）

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐行 diff 仅差 2 行注释，逻辑 100% 一致。✅。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 加 tags。✅。
- utils/serverFormPayload.ts：buildServerPayload 写 normalizeTags(formData.tags)。✅。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝、超长拒绝、空归一不写。与 origin 语义一致。✅。
- utils/tauriClient.ts：mapRestToCommand servers/search 透传 tag。✅。
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅。
- components/ui/TagInput.tsx（新）：与 origin diff 仅 2 行注释；Enter/逗号/IME(keyCode 229)/Backspace/datalist/maxLength 全对齐。✅。
- ServerForm.tsx：tags 初始 normalizeTags(initialData.config.tags)、TagInput 接入、建议来自 allServers。✅。
- ServerCard.tsx：getServerTagList 展示 hub-tag 徽章。✅。
- JSONImportForm.tsx：预览展示 tags。✅。
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无 token 重置 false），供 shouldClearTagFilter。✅。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions=buildTagFilterOptions(filterServers(typeFilteredServers,filter),…)（origin 用 allServers，桌面用 typeFilteredServers 与桌面 counts 基准一致，合理本地化）、tag 失效自动清除、后端搜索路径透传 tagFilter。✅。
- Dashboard.tsx / ActivityPage.tsx：#1504 零值中性色，与 origin 逐语义一致。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：#1492 hub-icon-btn + h-4 w-4，与 origin 一致。✅。

**其他**
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 六语言齐全；server.searchPlaceholder 文案更新且 ServersPage 实际引用的就是 server.searchPlaceholder（行 493）。✅。
- 版本四源 26.11.15（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）一致。✅。
- doc/upgrade/26.11.15.md 与 AGENTS.md §4.4 台账/轮次记录与实际改动集吻合（4 镜像 + 17 不镜像裁定）。✅。
- doc/upgrade/26.11.14.md 为上一轮遗留未跟踪文档，非本轮改动面。

**验证**：cargo check 0 错；cargo test --lib tag 9 passed、openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

**新发现**：全量审查无新发现（H/M/L 均无）。仅两条不计问题的观察：(1) like_search 对 tags 做 JSON 原文子串匹配属降级路径的固有近似，与 origin 行为等价；(2) from_oapi_deep_nesting 测试首行注释换行格式瑕疵，纯外观。

## Round 31（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + 关键上下文 + origin 对照；cargo test tag/openapi/v42 64 passed、vitest 新增 3 文件 32 passed、tsc 0 错实测）：

- db/migration.rs：v42 幂等加列（pragma_table_info 预检）+ 直插/直查/重跑测试，TARGET_VERSION 41→42 匹配。✅
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None 往返不丢）；normalize_tags trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None，与 origin normalizeServerTags 语义一致（origin throw vs Rust Result，等价）。4 个单测覆盖。✅
- services/server_service.rs：7 处 SELECT 补 tags 列；create/update 经 tags_normalized_json（规范化结果同时喂列与 FTS 文本，单一事实源）；like_search 加第三 bind 的 tags LIKE；map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged 不炸列表）。✅
- services/fts_service.rs：Servers 白名单补 tags——修复 rebuild 抹标签的真实缺陷（Round 10 发现），列 JSON 分词与写路径空格拼接 token 一致（含空格标签亦一致）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable 无条件剥离、string type 才转数组、递归键集合相同、example/default/enum 不改写）；深度帽 128 为合理 Rust 化偏离（JS RangeError vs native abort）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 特判、components 经泛递归命中。深嵌套测试验证超帽片段原样保留。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化，非法整表丢弃+warn（与前端 JSON 导入拒绝语义的有意差异已注释说明）；create() 兜底再规范化。✅
- services/rmcp_bridge.rs：本轮无 tags/nullable 相关改动面（未触及）。✅
- mcp/openapi_transport.rs：fetch 后先 normalize_spec_nullable 再生成工具；list_tools 输出前再过 from_openapi_schema——双重应用幂等（type 已是数组时 nullable 分支跳过、nullable 键已不存在）。✅
- commands/servers.rs：search_servers 新增 tag 参数（tauriClient 唯一调用方已同步传参）；server_matches_tag 空 key 全过/大小写不敏感精确/无标签不命中；过滤在分页前；token 计数 hay 含 tags；to_connection_relevant 剥离 tags（与 origin comparable() 去 tags 等价）。3 个单测。✅
- commands/config.rs：copy/export 两处 json! 补 "tags"（Option 序列化为 null/数组，settings_import 导入侧可回读，往返闭合）。✅
- rag/service.rs：builtin_server_info 补 tags: None（结构体新字段必填项）。✅
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（实测对照）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 检查先于 query 短路。✅
- utils/serverFormPayload.ts：buildServerPayload 恒置 normalizeTags(formData.tags)（空数组→Rust None→NULL，闭环）。✅
- utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝（JS .length=UTF-16 与 Rust 一致）、空数组不写入；KNOWN_KEYS 补 tags 防误删。✅
- utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags 可选字段。✅
- components/ui/TagInput.tsx（新）：Enter/逗号提交（IME isComposing+keyCode 229 防抖）、Backspace 删尾、onBlur 提交、datalist 建议、maxLength=64；commit 的长度比较守卫下重复标签静默忽略（与 origin 一致，by design）。✅
- ServerForm.tsx：TagInput 接入 + 初始 tags 规范化 + 建议来自 allServers。✅
- ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）。✅
- JSONImportForm.tsx：预览展示 tags（i18n server.tags）。✅
- contexts/ServerContext.tsx：hasLoadedServers 成功置 true/空列表置 false，与 origin 5 行 diff 一致；useServerData 透传 context（已核实）。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、后端/客户端双路径透传 tagFilter、tabCounts 联动、tag 失效自动清除（依赖 hasLoadedServers 防首帧误清）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504 镜像，ActivityPage 分支提前等价）。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492 镜像）。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语全齐（逐文件 grep 核实），键名与代码引用一致。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）：26.11.15 四处一致。✅
- doc/upgrade/26.11.15.md：四镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、版本 26.11.15、防重复评估台账更新。✅
- 新增测试文件（serverTags/serverFilters/serverTagsImport.test.ts）：32 用例全过。✅

新发现列表：全量审查无 [H]/[M] 新发现。记录 2 条 [L]（不修，origin 同型/纯外观）：
- [L] src-tauri/src/services/server_service.rs:118 like_search 的 tags LIKE 匹配原始 JSON 文本，含 `[`/`"` 的查询词可假阳性命中——降级路径 only，origin 同为列文本 LIKE，保持 parity 不修。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable 对 "schema" 子树交给 from_openapi_schema_depth 后，其内部 $defs/definitions 不再递归（origin fromOpenApiSchema 同样不递归 $defs）——parity 限制，rmcp-openapi 走 $ref 解析，实际影响有限，不修。

## Round 32（2026-11-21，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取 diff + 相关上下文 + origin 对照）：

**Rust（10 文件）**
- db/migration.rs：v42 迁移幂等（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、fresh-DB 测试含 NULL 读写与重跑幂等——正确，origin 0009-server-tags.sql parity。✅
- models/server.rs：tags 字段 serde default+skip_serializing_if、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 逐语义对齐；4 个单测覆盖边界——正确。✅
- services/server_service.rs：7 处 SELECT 补 tags 列、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加第三 bind、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）——正确。✅
- services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（否则 rebuild 抹标签）——正确，Round 10 发现的修复到位。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable+string type→[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）；新增 128 深度帽（Rust 栈溢出 abort 不可捕获，合理加固）；normalize_spec_nullable 跳过 example/examples/default/enum/const 子树；11 个新测试全过——正确。✅
- services/settings_import.rs：RawServerConfig.tags + 导入时 normalize，非法整表丢弃并告警（lenient，与前端 JSON 导入 reject 语义不同但与 origin settingsSync lenient 精神一致）——正确。✅
- services/rmcp_bridge.rs：本轮 diff 无该文件改动（任务清单列入但 git diff 未含），确认无回归面。✅
- commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数在分页前过滤、hay 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连，origin comparable parity）——正确，3 个新测试过。✅
- commands/config.rs：get_server_config_for_copy 与 export_settings 均补 tags——正确。✅
- mcp/openapi_transport.rs：connect 时 normalize_spec_nullable 作用于送入 OpenApiServer 的 spec（call-time 校验与 list_tools 广告一致），list_tools 输出再过 from_openapi_schema——双保险，正确。✅
- rag/service.rs：builtin_server_info 补 tags: None——正确。✅

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 逐行一致（SERVER_TAG_MAX_LENGTH/normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，默认值向后兼容——正确。✅
- utils/serverFormPayload.ts：buildServerPayload 补 tags: normalizeTags(formData.tags)（空→[]，Rust 侧归一 None）——正确。✅
- utils/jsonImport.ts：tags 校验（非数组/非字符串 reject、超长 reject、空不写）；`!= null` 比 origin `!== undefined` 略严（显式 null 也 reject），可接受偏差。✅
- utils/tauriClient.ts：search_servers 映射补 tag——正确。✅
- types/index.ts：ServerConfig/ServerFormData 补 tags——正确。✅
- components/ui/TagInput.tsx（新）：与 origin 一致（Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength 64、onBlur 提交）。✅
- components/ServerForm.tsx：tags 初始 normalizeTags、TagInput 接线、建议来自 allServers——与 origin 一致。✅
- components/ServerCard.tsx：标签展示块与 origin 逐行一致。✅
- components/JSONImportForm.tsx：预览 tags 行与 origin 一致。✅
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true、无 token 置 false）与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、tagOptions、失效自动清除 effect、后端搜索透传 tag、依赖数组完整——正确；tagOptions/tabCounts 用 typeFilteredServers（origin 用 allServers），桌面适配（排除 builtin RAG），合理偏差。✅
- pages/Dashboard.tsx：value===0 中性色，origin 3ca8eb0 parity。✅
- pages/ActivityPage.tsx：零值分支提前，parity。✅
- ui/LanguageSwitch.tsx / ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，origin 8758fb4 parity。✅

**其他**
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六文件齐全。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）26.11.4→26.11.15 一致。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4（基线 874b72a、4 镜像 17 不镜像台账、验证记录）与实际改动一致。✅

**验证**：vitest serverTags/serverFilters/serverTagsImport 32 用例全过；cargo test --lib tag 9 过、openapi 55 过。

新发现列表：全量审查无 [H]/[M] 新发现。记录 2 条 [L]（不修）：
- [L] frontend/src/pages/ServersPage.tsx:133 tagOptions/tabCounts 基于 typeFilteredServers（origin 用 allServers）——桌面有意排除 builtin RAG，行为合理，仅记录 parity 偏差。
- [L] frontend/src/utils/jsonImport.ts:188 `config.tags != null` 比 origin `!== undefined` 严格（显式 null tags 也报 issue 而非忽略）——更严格方向，无实际危害，不修。

## Round 33（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：

**Rust（10 文件）**
- db/migration.rs：v42 幂等加列（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、fresh-DB 测试含 NULL 读写与重跑幂等 — 正确，与 origin 0009-server-tags.sql 语义一致。✅
- models/server.rs：`tags: Option<Vec<String>>`（skip_serializing_if None）、`normalize_tags`（trim/空白折叠/UTF-16 长度≤64 对齐 JS String.length/大小写去重/空→None）、4 个单测含 serde 往返 — 与 origin normalizeServerTags 逐语义对齐。✅
- services/server_service.rs：7 处 SELECT 补 tags、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、create/update 写入 tags_normalized_json 且 FTS 文本与列同源、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）— 正确。✅
- services/fts_service.rs：Servers text_columns 加 tags，与写路径 server_fts_text 空格拼接 token 一致，rebuild_all 不再抹标签 — 正确（Round 10 发现的修复确认有效）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable 恒剥离、仅 string type + nullable:true 转 [T,"null"]/["null"]、递归键集合相同、example/default/enum 天然不改写）；新增 128 深度帽（Rust 栈溢出 abort vs JS RangeError，合理加固）；normalize_spec_nullable 跳过 example/examples/default/enum/const 五键；测试含深嵌套不 abort — 正确。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整列表，lenient by design，create() 再兜底）— 正确。✅
- services/rmcp_bridge.rs：本轮无改动（diff 为空；其 get_info 返回 rmcp 的 ServerConfig，非本模型，无需补 tags）— 确认无需改动。✅
- commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥离 tags（编辑标签不触发重连，对齐 origin comparable()）— 正确，3 个单测过。✅
- commands/config.rs：copy/export 两处 json! 补 "tags" — 与 settings_import 读侧往返一致。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools 输入 schema 再过 from_openapi_schema（双重规范化幂等）— 正确。✅
- rag/service.rs：builtin ServerConfig 字面量补 tags: None — 编译必需，正确。✅

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags — 与 origin 一致。✅
- utils/serverFormPayload.ts：payload 恒带 normalizeTags(formData.tags)（空数组→Rust 归一 None→DB NULL，且 to_connection_relevant 剥 tags 故无假重连）— 正确。✅
- utils/jsonImport.ts：`config.tags != null` 容忍 null；非数组/非字符串元素拒绝该 server；超长拒绝；空数组不写 — 与 origin 一致。✅
- utils/tauriClient.ts：servers/search 映射补 tag 透传 — 正确（web 模式经 mapRestToCommand 同路径）。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags — 与 origin 一致。✅
- components/ui/TagInput.tsx（新）：与 origin 逐字节一致（IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist、onBlur commit）。✅
- ServerForm.tsx：tags 初始 normalizeTags(initialData.config.tags)、TagInput 接入、建议来自 allServers — 与 origin 一致。✅
- ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）— 与 origin 一致。✅
- JSONImportForm.tsx：预览显示 tags — 与 origin 一致。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无 server 置 false）— 与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集计数 + 选中项兜底）、shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全 — 与 origin 一致（桌面适配 typeFilteredServers/后端搜索路径，合理）。✅
- Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支）— 与 origin #1504 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4 — 与 origin #1492 一致。✅

**locales / 版本 / 文档**
- 六语言（en/zh/es/fr/tr/vi）：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 改写，键完整、占位符 {{tag}} 保留 — 与 origin 对齐（origin searchPlaceholder 为新键，桌面为改写既有键，合理适配）。✅
- 版本 26.11.15 四源一致（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）+ 两 lock 同步。✅
- doc/upgrade/26.11.15.md：4 项镜像 + 17 项不镜像记录与 AGENTS.md §4.4 台账一致。✅

**验证**：cargo test --lib tag（9 passed）、cargo test --lib openapi（55 passed）、vitest serverTags/serverFilters/serverTagsImport（32 passed）全部通过。

新发现：
- [L] services/settings_import.rs:103（McpSettings 反序列化处）：若 mcp_settings.json 中某 server 的 tags 为非数组（如字符串），整个 `serde_json::from_str::<McpSettings>` 失败 → 整次导入中止，而非该 server 告警跳过。与既有其他强类型字段（args/env 等）行为一致，且 origin 侧 normalizeServerTags 同样 throw — parity 可接受，仅记录不修。
- [L] commands/config.rs:408/526：untagged server 导出为 `"tags": null`；前端 jsonImport（!= null 容忍）与 Rust Option 读侧均正确往返 — 仅记录，无需修。

除此之外全量审查无新发现。

## Round 34（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 相关上下文源码 + origin 对照）：

- src-tauri/src/db/migration.rs：v42 迁移（servers.tags TEXT，pragma_table_info 幂等守卫）+ 直升测试（NULL 读写、幂等重跑）。✅ 无问题；测试实跑通过。
- src-tauri/src/models/server.rs：tags 字段（serde default/skip_serializing_if）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin serverConfigPersistence.normalizeServerTags 逐语义对齐；serde 往返测试覆盖。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]')）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags；rebuild 读原始列 `["a","b"]`，charabia 分词后与写路径空格拼接 token 一致。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ normalize_spec_nullable（schema/schemas/definitions 命中、数据键跳过）+ 双 128 深度帽；12 个新测试实跑通过（含深嵌套不 abort）。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools 输出前 from_openapi_schema；对已规范化 spec 幂等。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组 tags，lenient 与 origin readStoredServerTags 告警降级语义一致，与前端 JSON 导入 reject 形成文档化差异）。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers 新增 tag 参数（分页前过滤，haystack 含 tags）、to_connection_relevant 剥离 tags（origin 为 allowlist 不含 tags，denylist 剥离等价）；3 个 tag 测试实跑通过。✅
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 tags。✅
- src-tauri/src/services/rmcp_bridge.rs：改动集中无 diff（任务清单列入但本轮未改）；其 ServerConfig 为 rmcp SDK 类型，与本地模型无关。✅ 无需改动。
- frontend/src/utils/serverTags.ts（新）：与 origin 同名文件逐行一致（本轮 diff 对照）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，与 origin 前端行为一致。✅
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 带 normalizeTags(tags)；超长由后端 create/update 兜底拒绝。✅
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串 reject、超长 reject（continue 该 server），KNOWN_KEYS 补 tags；与 origin jsonImport 行为一致。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''，旧调用方不破。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags?: string[]。✅
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、blur 提交、datalist 建议、maxLength=64；与 origin 同型。✅
- frontend/src/components/ServerForm.tsx：TagInput 接入 + allServers 建议源 + 编辑回填 normalizeTags。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 展示标签（hub-tag 样式类已存在于 index.css）。✅
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、登出重置 false），供 tag 失效清除门控，避免加载失败误清。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、后端搜索透传 tagFilter、client 路径透传、shouldClearTagFilter 自动清除、tagOptions/buildTagFilterOptions。✅（见 L-1）
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity）。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（类已定义于 index.css:189）。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语全齐，键名一致。✅
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.15，Cargo.lock 同步。✅
- doc/upgrade/26.11.15.md：四镜像 + 17 不镜像条目与 AGENTS.md 第三十轮记录一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加、验证数据记录完整。✅

验证：cargo test --lib（tag/normalize/openapi/nullable/migration 过滤）68 passed 0 failed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] frontend/src/pages/ServersPage.tsx:141-145 — 标签下拉的 count 基于filterServers(typeFilteredServers, filter)（状态过滤后、搜索词过滤前），搜索激活时下拉计数与可见列表数可能不一致（纯展示层，不影响过滤正确性）。建议：如需一致，把当前 search 也传入该 filterServers 调用。

除上述 1 条 [L] 外，全量审查无新发现。

## Round 35（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 全文 + origin 对照 + 定向测试运行）：

**Rust（10 文件）**
- db/migration.rs：v42 迁移幂等（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、新增 v42 测试（NULL 直插/JSON 读写/重跑幂等）——正确，无问题。
- models/server.rs：tags 字段 serde default+skip_serializing_if 往返正确；normalize_tags UTF-16 长度语义对齐 origin JS String.length、trim/空白折叠/大小写去重/空→None；4 个单测全过——正确。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写入 tags_normalized_json（规范化单源）、server_fts_text 含 tags 与列写入一致、like_search 第三 bind 对齐、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged 不炸列表）——正确。
- services/fts_service.rs：Servers text_columns 加 tags，修复 rebuild 抹标签问题；注释合理——正确。
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 剥离/type 数组/递归键集/example·default·enum 不改写——代码只递归白名单键，数据键天然不动）；normalize_spec_nullable 跳过 example/examples/default/enum/const；双 128 深度帽防原生栈溢出；深度帽测试验证链完整存活——正确。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化，非法整列表丢弃+告警（与前端 JSON 导入拒绝语义的差异已注释说明）——正确。
- services/rmcp_bridge.rs：本轮 diff 无改动（不在 39 文件改动集内），无需复核。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感/untagged 不命中）、search_servers 新 tag 参数在分页前过滤、haystack 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连）——正确；3 个单测全过。
- commands/config.rs：copy/export 两处 json! 补 tags——正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出 from_openapi_schema（幂等，二次规范化无害）——正确。
- rag/service.rs：builtin_server_info 补 tags: None——正确。

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（SERVER_TAG_MAX_LENGTH/normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）——parity 完整。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数（带默认值，旧调用兼容），haystack 含 tags——正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空数组经 Rust 归一为 NULL——正确。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝（整服务器）、空列表不写——正确。
- utils/tauriClient.ts：search_servers 映射补 tag（唯一调用点，无遗漏调用方）——正确。
- types/index.ts：ServerConfig.tags / ServerFormData.tags——正确。
- components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist、maxLength=64、去重后无变化不触发 onChange——正确。
- ServerForm.tsx：初始 tags normalizeTags、TagInput 接线、建议来自 allServers——正确。
- ServerCard.tsx：标签展示（key=tag 唯一性由 normalizeTags 保证）——正确。
- JSONImportForm.tsx：预览 tags——正确。
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无服务器路径置 false、暴露到 context）——正确。
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一，与后端大小写不敏感匹配闭环）、tabCounts 联动、tagOptions（与 origin 同样不含 search，parity 一致）、tag 失效自动清除、后端搜索路径透传 tag、依赖数组齐全——正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致——parity 完整。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致——parity 完整。

**文档/版本/i18n**
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全；server.searchPlaceholder 六语更新；common.searchPlaceholder（Resources/Skills/Prompts 页用）正确地未动。
- 版本 26.11.15：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 四源一致，Cargo.lock 同步。
- doc/upgrade/26.11.15.md：与 AGENTS.md 第三十轮记录一致，覆盖 4 镜像 + 17 不镜像裁定。
- AGENTS.md §4.4：基线 874b72a、台账追加、验证数据记录完整。

**验证**：cargo test --lib tag（9 passed）、cargo test --lib openapi（55 passed）、vitest serverTags/serverFilters/serverTagsImport（32 passed）。

**新发现**：全量审查无新发现。（备注两条非缺陷观察：① normalize_spec_nullable_depth 对 "schema" 键替换后不再深入其内部同名 "schema" 键——schema 内嵌 schema 键的场景在 OpenAPI 中不存在，且 origin 无 spec 级规范化，不构成缺陷；② ServersPage tagOptions 计数不含当前搜索词——与 origin 行为一致，非偏差。）

## Round 36（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：

**Rust（10 文件）**
- db/migration.rs：v42 幂等加 servers.tags TEXT（pragma_table_info 防重入）；TARGET_VERSION 41→42、apply_migration 分发、直升测试（NULL 读写 + 重跑幂等）均正确。✅
- models/server.rs：tags 字段 serde default/skip_none 往返正确；normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64/空→None，与 origin normalizeServerTags 语义一致（含 String.length=UTF-16 对齐说明）。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写规范化 JSON + 同事务 FTS 文本（tags_normalized_json 单一规范化源）、返回经 get_by_name 回读（规范化往返成立）、map_row 防御性解析、like_search 加 tags LIKE（第三 bind 对位正确）。✅
- services/fts_service.rs：Servers text_columns 加 tags——修复 rebuild_all 抹掉标签的索引漂移，注释论证充分（JSON 括号/引号被分词器剥离，与写路径空格拼接 token 一致）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable 剥离无条件、type:[T,"null"]/["null"]、递归键集、example/default/enum 不改写）；normalize_spec_nullable 跳过 example/examples/default/enum/const；双 128 深度帽 + 深嵌套测试验证不 abort。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化，非法整列表丢弃并告警（lenient 设计有注释说明，与前端拒绝式导入的差异是刻意的）。✅
- services/rmcp_bridge.rs：本轮无 diff（git diff 为空）；其 ServerConfig 字面量已含 tags（cargo test 通过即编译验证）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/未打标不命中）、search_servers 新增 tag 参数（分页前过滤、hay 含 tags、候选经 FTS/LIKE 均已含 tags 故 tag-only 命中可达）、to_connection_relevant 剥离 tags（与 origin 白名单不含 tags 等价）。✅
- commands/config.rs：copy/export 两处加 "tags"（None 序列化为 null，导入侧 Option 容忍，往返无损）。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化（call-time jsonschema 一致性）+ list_tools input_schema 再过 from_openapi_schema（幂等，双重应用无害）。✅
- rag/service.rs：builtin_server_info 补 tags: None（编译必需）。✅

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 逐行一致（前 60 行比对）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，默认值向后兼容。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 归一 None，无害）。✅
- utils/jsonImport.ts：非数组/非字符串拒绝、超长拒绝（normalizeTags 不抛错，find 检查成立）、空列表不设键。✅
- utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- types/index.ts：ServerConfig/ServerFormData 加 tags。✅
- components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist 建议、maxLength=64（含粘贴场景每段 ≤64）、remove 按 tagKey 语义安全（value 已规范化）。✅
- ServerForm.tsx：初始 tags 规范化、TagInput 接线、建议来自 allServers。✅
- ServerCard.tsx：标签展示（getServerTagList 防御）。✅
- JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无服务器路径置 false）。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions 联动、后端搜索透传 tag、失效自动清除；用 typeFilteredServers 替代 origin 的 allServers 是桌面 type-filter 的合理适配。✅
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin #1504 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin #1492 一致。✅

**其他**
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 更新，六语言齐全，JSON 均可解析。✅
- 版本四源（package.json/frontend/package.json/tauri.conf.json/Cargo.toml）= 26.11.15。✅
- doc/upgrade/26.11.15.md：四镜像 + 17 评估条目与实际改动一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加、验证数据完整。✅

**验证（本轮实跑）**：cargo test --lib tag → 9 passed；cargo test --lib openapi → 55 passed；vitest serverTags/serverFilters/serverTagsImport → 32 passed；六 locale JSON.parse 通过。

**新发现**：
- [L] src-tauri/src/services/server_service.rs:749（map_row tags 读取）：仅防御 JSON 解析失败；合法 JSON 数组内含超长（>64）或未规范化条目会被原样保留，而 origin readStoredServerTags 按条目过滤并告警。影响极小（所有写路径均先 normalize_tags，坏数据只能来自手改 DB），建议：读路径对每条目做长度/规范化过滤以完全对齐 origin。
- [L] src-tauri/src/commands/config.rs:408/526（copy/export）：未打标服务器导出为 "tags": null（origin settingsSync 侧 tags 为 undefined 时省略键）。往返无损（导入侧 Option 容忍 null），仅导出文件美观度差异，建议可选：序列化前剥离 null tags 键。

## Round 37（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + 关键上下文 + origin 对照）：

- src-tauri/src/db/migration.rs：v42 迁移（pragma_table_info 幂等守卫 + ALTER ADD tags TEXT）+ fresh-DB/幂等测试。TARGET_VERSION 41→42、apply_migration 分派齐全。✅ 无问题。
- src-tauri/src/models/server.rs：tags 字段（serde default+skip_serializing_if）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64/空→None）与 origin normalizeServerTags 语义逐条对齐（origin throw vs Rust Err 等价）；4 个单测含 serde 往返。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 全部补 tags 列（grep 确认无遗漏的 map_row 查询）；create/update 走 tags_normalized_json（规范化结果同时喂 FTS 文本与列写入，单一事实源）；like_search 加第三个 LIKE bind（COALESCE(tags,'[])）；map_row 防御读（坏 JSON → warn + None，不炸整表）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags；charabia 分词下 JSON 包装符（`["`/`","`/`"]`）不产词元，与写路径 server_fts_text 空格拼接 token 一致，rebuild_all 不再抹标签。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对齐（nullable 剥离、type:[T,"null"]/["null"]、properties/items/additionalProperties/not/allOf/anyOf/oneOf 递归、example/default/enum 不改写）；深度帽 128 为桌面特有安全加固（Rust 栈溢出 abort 不可捕获），测试验证超深链路存活。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非法整表丢弃 + warn，宽松设计有注释说明，DB 不变式由 create() 兜底）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/未打标不匹配）+ search_servers 新增 tag 参数（分页前过滤、hay 含 tags）+ to_connection_relevant 剥离 tags（编辑标签不触发重连）；3 个过滤单测。✅
- src-tauri/src/commands/config.rs：get_server_config_for_copy 与 export_settings 两处导出补 tags。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验一致性，桌面特有修复，origin 无此层但行为是超集）+ list_tools 输入 schema 再过 from_openapi_schema（与 origin #1482 同点位）。两次规范化幂等互补。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 同名文件逐行一致（diff 比对确认 byte-level 等价）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 query。✅
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 加 tags: normalizeTags(...)（空→[]，后端归一为 NULL）。✅
- frontend/src/utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、normalize 后空则不设键）与 origin jsonImport.ts 逐行等价。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 参数（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist 建议、maxLength=64 限制输入（粘贴也被 cap，故提交片段不可能超长）、onBlur 提交。✅
- frontend/src/components/ServerForm.tsx：tags 初始化 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 getServerTagOptions(allServers)。✅
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）。✅
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载置 true、无 token 重置 false），供 tag 失效自动清除门控。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 随标签联动、后端搜索透传 tag、tagOptions/shouldClearTagFilter 自动清除 effect、依赖数组齐全。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支），与 origin #1504 对齐。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin #1492 对齐。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六语言齐全（grep 逐一确认）。✅
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.15，lock 文件同步。✅
- doc/upgrade/26.11.15.md：四项镜像 + 17 项不镜像裁定 + 升级说明，与 AGENTS.md 第三十轮记录一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、验证数据记录完整。✅
- 新增测试文件（serverTags 10 / serverFilters 8 / serverTagsImport 14 用例）与声明一致。✅

新发现列表：

- [L] src-tauri/src/services/openapi_schema.rs:383（normalize_spec_nullable_depth）——"schemas"/"definitions" 键在文档任意深度都会被当作 schema 注册表做 from_openapi_schema 转换；若某非 example/default/enum/const 的数据对象恰好含名为 "schemas" 的键（如某些网关自定义扩展字段），其内容会被误当 schema 改写。实际 OpenAPI/Swagger 文档中该键只出现在 components/ 下，触发概率极低，且 origin 本无 spec 级遍历（此为桌面超集修复）。建议：可限定仅在 "components"/父键下处理 "schemas"，或维持现状并记录。
- [L] src-tauri/src/services/openapi_schema.rs:378 —— "schema" 键命中后用 from_openapi_schema_depth 替换但不再对结果递归 normalize_spec_nullable_depth，故 schema 内部再嵌套名为 "schema" 的属性键（如 property 名恰为 "schema"）在 spec 级不会被转换；该场景由 list_tools 级 from_openapi_schema（properties 递归）兜住，广告与调用仍一致，无行为缺陷，仅 spec 原文残留 nullable 关键字。建议：可忽略或改为转换后继续递归。

除上述两条 [L] 外，全量审查无新发现。

## Round 38（2026-11-21，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取 diff + 关键上下文 + origin 对照 + 定向测试运行）：

**Rust（10 文件）**
- db/migration.rs — v42 迁移：pragma_table_info 幂等守卫 + ALTER ADD tags TEXT；新增测试覆盖 NULL 直插/JSON 读写/重跑幂等；TARGET_VERSION 41→42 与 apply_migration 分派一致。✅ 无问题。
- models/server.rs — tags 字段 serde(default, skip_serializing_if)；normalize_tags 与 origin normalizeServerTags 逐语义对齐（trim/空白折叠/大小写去重/UTF-16 长度≤64/空→None），UTF-16 计数正确匹配 JS String.length；4 个单测含 serde 往返。✅。
- services/server_service.rs — 7 处 SELECT 全部补 tags（grep 验证无遗漏）；create/update 走 tags_normalized_json（规范化结果同时供列写入与 FTS 文本，单一事实源）；like_search 加第三 bind 的 tags LIKE；map_row 防御性读取（坏 JSON → warn + untagged，不炸整表）；测试夹具补 tags: None。✅。
- services/fts_service.rs — Servers 白名单加 tags；rebuild_one 读原始 JSON 列，分词器剥括号/引号后与写路径空格拼接 token 一致；非敏感列不泄密。✅。
- services/openapi_schema.rs — from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐行对照（properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写、非对象透传）语义一致，另加 128 深度帽（origin JS RangeError 可捕获 vs Rust 栈溢出 abort，帽是必要的桌面差异）；normalize_spec_nullable 跳过 example/examples/default/enum/const；深度帽测试验证链完整保留、帽内层原样。55 个 openapi 测试全过。✅（两条历史 [L] 见下，本轮复核维持原判）。
- services/settings_import.rs — RawServerConfig.tags + 导入规范化，非法整列表丢弃 + warn（与前端 JSON 导入拒绝语义的有意差异，注释已说明）；create() 兜底再规范化。✅。
- services/rmcp_bridge.rs — 本轮无 tags/nullable 相关改动面（grep 确认无涉及）。✅。
- commands/servers.rs — search_servers 新增 tag 参数（Tauri camelCase 与 tauriClient `tag` 对齐）；server_matches_tag 空 key 全匹配/大小写不敏感精确/未打标不匹配；过滤在分页前；hay 计数含 tags；to_connection_relevant 剥离 tags（编辑标签不触发重连）；3 个 tag_filter 测试。✅。
- commands/config.rs — 复制/导出两处 json! 补 "tags"（None 序列化为 null，导入侧 Option 容忍 null，往返无损）。✅。
- mcp/openapi_transport.rs — connect 时 normalize_spec_nullable 后的 spec_value 传入 rmcp-openapi（line 426），调用时校验与 list_tools 广告一致；list_tools 输出再过 from_openapi_schema 双保险。✅。

**前端（16 文件）**
- utils/serverTags.ts（新）— 与 origin 3edd3ba 逐字节 diff 仅差注释行；normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/shouldClearTagFilter/isTagCommitKey 全量 parity。✅。
- utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，tag 过滤先于 search，haystack 含 tags；默认值 '' 向后兼容旧调用。✅。
- utils/serverFormPayload.ts — buildServerPayload 恒写 tags: normalizeTags(...)，空数组经 Rust 归一为 NULL，无脏数据。✅。
- utils/jsonImport.ts — tags 加入 KNOWN_KEYS；非数组/非字符串拒绝、超长拒绝、空列表不写；`!= null` 比 origin `!== undefined` 多容忍 null（本轮任务声明的有意差异，null 视为未打标，行为合理）。✅。
- utils/tauriClient.ts — servers/search 映射补 tag 默认 ''；全仓唯一调用点为 ServersPage。✅。
- types/index.ts — ServerConfig.tags / ServerFormData.tags 可选字段。✅。
- components/ui/TagInput.tsx（新）— 与 origin 逐字节一致（除注释）；Enter/逗号/IME(isComposing+keyCode 229)/Backspace/datalist/maxLength 64 全 parity。✅。
- components/ServerForm.tsx — TagInput 接入 + 初始 normalizeTags(initialData.config.tags) + 建议来自 allServers。✅。
- components/ServerCard.tsx — 标签展示，key=tag（规范化后唯一）。✅。
- components/JSONImportForm.tsx — 预览展示 tags。✅。
- contexts/ServerContext.tsx — hasLoadedServers 仅成功加载置 true、空服务器早退置 false，与 origin #1507 同型。✅。
- pages/ServersPage.tsx — ?tag= URL 持久化（tagKey 归一，与下拉 value/后端匹配三处一致）；tabCounts 联动；tagOptions 用 typeFilteredServers（桌面 typeFilter 特有，合理适配）；shouldClearTagFilter effect 由 hasLoadedServers 守卫；后端搜索路径透传 tag 且依赖数组完整。✅。
- pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色（origin 3ca8eb0 parity，ActivityPage 分支提前等价）。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4（origin 8758fb4 parity）。✅。

**文档/版本/i18n**
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 5 键 + searchPlaceholder 更新，6 文件齐全无缺键（含 es 的 searchPlaceholder 在另一位置也已更新）。✅。
- 版本四源 26.11.15 — package.json / frontend/package.json / Cargo.toml / tauri.conf.json 一致。✅。
- doc/upgrade/26.11.15.md — 四镜像 + 17 评估条目与实际改动面吻合。✅。
- AGENTS.md §4.4 — 基线 874b72a、台账追加、第三十轮记录完整。✅。

**验证**：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi 55 passed。

### 新发现
- [L] src-tauri/src/commands/config.rs:408/526 — 导出/复制对未打标服务器输出 `"tags": null`（origin 导出侧无此键时省略）；导入侧 Option 容忍 null，无功能影响，仅导出 JSON 冗余。建议：可改 skip（serde_json 非 Option 序列化控制有限），或维持现状记录。
- [L]（维持前轮原判，本轮独立复核确认）openapi_schema.rs normalize_spec_nullable_depth："schemas"/"definitions" 键任意深度均按注册表处理；"schema" 命中后不再对结果递归 spec 级遍历。实际 spec 中触发概率极低，且 list_tools 级 from_openapi_schema 兜底，无行为缺陷。

除上述外，全量审查无新发现。

## Round 39（2026-11-21，全新上下文全量复核）

逐文件结论（本轮实际读取 diff + 新文件 + origin 对照 + 测试运行）：

**Rust（10 文件）**
- db/migration.rs — TARGET_VERSION 41→42、migrate_v42（pragma_table_info 幂等 ALTER ADD tags TEXT）、v42 测试（NULL 直插/JSON 读写/重跑幂等）。✅。
- models/server.rs — ServerConfig.tags（serde default+skip_serializing_if）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度对齐 JS String.length/空→None）、4 个单测含 serde 往返。✅。
- services/server_service.rs — 6 处 SELECT 补 tags、like_search 第三 bind（COALESCE(tags,'[]')）、server_fts_text 含 tags（与列写入同源规范化 tags_normalized_json）、create/update INSERT/UPDATE 列序与 bind 对齐、map_row 防御性坏 JSON→untagged（map_err+ok+flatten 正确）、测试夹具补 tags:None。✅。
- services/fts_service.rs — Servers 白名单加 tags；rebuild_one 读 JSON 列分词与写路径空格拼接 token 一致（常规字符）。✅（见新发现 2 的引号/反斜杠极端情形）。
- services/openapi_schema.rs — from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写、非对象透传）与 origin 6f9b1ca 逐语义对齐；深度帽 128 防 Rust 栈溢出（origin JS RangeError 可捕获，桌面 abort 不可，加帽合理）；normalize_spec_nullable（schema/schemas/definitions 命中、example/examples/default/enum/const 跳过）；11 个新测试全过。✅。
- services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法告警丢弃整表）。✅（见新发现 1：类型错误会整体失败，与注释表述有差）。
- services/rmcp_bridge.rs — 本轮 diff 无 tags 相关改动（任务清单列入，实际无 hunk，确认无遗漏交互）。✅。
- commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感精确/未打标不匹配）、search_servers 新增 tag 参数（状态过滤后、分页前）、hay 计数含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连）、3 个 tag_filter 测试。✅。
- commands/config.rs — get_server_config_for_copy/export_settings 输出 tags。✅（未打标输出 null，见前轮已记录 L）。
- mcp/openapi_transport.rs — connect 时 normalize_spec_nullable 预规范化 spec + list_tools 输出前 from_openapi_schema，广告与调用时校验一致。✅。
- rag/service.rs — builtin_server_info 补 tags:None（编译必需）。✅。

**前端（16 文件）**
- utils/serverTags.ts（新）— 与 origin 3edd3ba 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，haystack 含 tags，默认参数向后兼容。✅。
- utils/serverFormPayload.ts — buildServerPayload tags: normalizeTags(formData.tags)（空数组→Rust 归一 NULL，且 tags 已从连接相关比较剥离）。✅。
- utils/jsonImport.ts — KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝、空归一省略、null 容忍（导出往返）。✅。
- utils/tauriClient.ts — servers/search 映射补 tag 透传。✅。
- types/index.ts — ServerConfig.tags / ServerFormData.tags。✅。
- components/ui/TagInput.tsx（新）— 与 origin 一致（Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、onBlur 提交、maxLength 64）。✅。
- components/ServerForm.tsx — tags 初始值 normalizeTags(initialData.config.tags)、TagInput 接线、建议来自 getServerTagOptions(allServers)。✅。
- components/ServerCard.tsx — 标签展示 hub-tag。✅。
- components/JSONImportForm.tsx — 预览 tags。✅。
- contexts/ServerContext.tsx — hasLoadedServers（成功置 true/未登录早退置 false），origin 同型。✅。
- pages/ServersPage.tsx — ?tag= URL 持久化（tagKey 归一）、tabCounts/tagOptions/allTagOptions、shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组完整；typeFilteredServers 适配桌面 typeFilter 合理。✅。
- pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色，origin 3ca8eb0 parity。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — origin 8758fb4 parity（hub-icon-btn 类存在于 index.css）。✅。

**文档/版本/i18n**
- locales 六语言 — 5 新键 + searchPlaceholder 更新，6 文件齐全。✅。
- 版本四源 26.11.15 一致；doc/upgrade/26.11.15.md 与改动面吻合；AGENTS.md §4.4 基线 874b72a + 台账 + 第三十轮记录完整。✅。

**验证（本轮实跑）**：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib（tag/normalize/from_oapi/spec_normalization/v42）22 passed；tsc --noEmit 0 错。

### 新发现
- [L] src-tauri/src/services/settings_import.rs:38/140 — 注释称「invalid tags 告警丢弃」，但仅覆盖超长等 normalize_tags 错误；若 mcp_settings.json 中某服务器 tags 为非数组类型（字符串/数字/对象），RawServerConfig 的 serde 反序列化在顶层失败，整个设置导入中止而非跳过该服务器。建议：tags 改为 Option<serde_json::Value> 手工校验，或修正注释说明类型错误属整体失败（与 origin normalizeServerTags 抛错行为同族，严重度低）。
- [L] src-tauri/src/services/fts_service.rs:764 + server_service.rs:198 — rebuild 路径索引的是 tags 列的 JSON 原文（含 `"`/`\` 转义），写路径 server_fts_text 拼接的是原始 tag 文本；含引号/反斜杠的标签两条路径分词结果可能不一致（rebuild 后该标签检索行为与写入时不同）。常规标签无影响，极端字符边缘情形。
- [L]（独立复核确认前轮记录）src-tauri/src/commands/config.rs:408/526 — 导出/复制对未打标服务器输出 `"tags": null`，导入侧已容忍，仅导出 JSON 冗余。

除上述外，全量审查无新发现。

## Round 40（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + 关键上下文 + origin 对照 + 定向测试验证）：

- db/migration.rs：v42 幂等加列（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发、fresh-DB 测试含 NULL 读写与重跑幂等 — 正确。
- models/server.rs：tags 字段 serde default/skip_none 往返测试通过；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（与 origin JS String.length 语义对齐）/空→None — 与 origin normalizeServerTags 逐语义一致。
- services/server_service.rs：7 处 SELECT 补 tags 列、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加 COALESCE(tags,'[]') LIKE 第三绑定、map_row 防御读（坏 JSON 告警降级为 untagged）— 正确；FTS 文本与列写入同源，token 一致。
- services/fts_service.rs：Servers 白名单补 tags（JSON 括号/引号被分词器剥离后与空格拼接同 token），修复 rebuild 抹标签 — 正确。
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable+string type→[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）；normalize_spec_nullable 跳过 example/examples/default/enum/const 键；双深度帽 128 防 native 栈溢出；测试含深嵌套边界 — 正确。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃+告警，DB 不变式由 create() 再兜底）— 与注释声明一致。
- services/rmcp_bridge.rs：无改动（其 ServerConfig 为 rmcp::model::ServerConfig，非本模型，无需补 tags）— 确认无需变更。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数且在分页前过滤、hay 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连，与 origin CONNECTION_RELEVANT_CONFIG_FIELDS 不含 tags 一致）— 正确。
- commands/config.rs：get_server_config_for_copy 与 export_settings 均输出 tags — 正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输出前 from_openapi_schema 双保险；两步幂等（第二步遇 type 数组直通）— 正确。
- rag/service.rs：builtin_server_info 补 tags: None — 正确。
- utils/serverTags.ts（新）：与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 query — 正确。
- utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags) — 正确。
- utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝、空列表不写；`!= null` 比 origin `!== undefined` 多容忍 null（本轮任务声明的有意偏差）— 可接受。
- utils/tauriClient.ts：servers/search 映射补 tag 参数 — 正确。
- types/index.ts：ServerConfig.tags / ServerFormData.tags — 正确。
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist、maxLength=64）。
- components/ServerForm.tsx：tags 初始化 normalizeTags、TagInput 接入、建议来自 getServerTagOptions(allServers) — 正确。
- components/ServerCard.tsx：getServerTagList 展示标签 — 正确。
- components/JSONImportForm.tsx：预览展示 tags — 正确。
- contexts/ServerContext.tsx：hasLoadedServers 状态（加载成功置 true、无服务器置 false）— 正确。
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、后端搜索透传 tag、客户端路径 selectServerPage 传 tag、tabCounts 联动、tagOptions/shouldClearTagFilter 自动清除 — 正确。
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 → var(--hub-ink)），与 origin #1504 一致。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，CSS 类在 index.css 存在 — 正确。
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）六语言齐全，searchPlaceholder 六语言均更新 — 完整。
- 版本四源 26.11.15（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）— 一致。
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：与实际改动面相符。
- 验证：cargo test --lib（tag/v42/from_oapi/spec_normalization/nullable）27 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] src-tauri/src/services/server_service.rs:749（map_row tags 防御读）：origin readStoredServerTags 对存储值做逐条过滤（保留合法条目、仅告警非法条目），桌面端在整列 JSON 解析失败时丢弃全部 tags。因桌面写路径恒写入规范化 JSON，实际等价，仅手工改库场景行为不同；如需严格 parity 可改为解析后逐条过滤。建议：记录为已知偏差或按 origin 语义调整。
- [L] frontend/src/utils/jsonImport.ts:188：null tags 容忍（跳过）与 origin（报 issue 拒绝）不同——本轮任务已声明为有意偏差，建议在 AGENTS.md 台账中显式记录以免后续轮次误判为回归。

除上述两条 [L] 记录项外，全量审查无新发现。

## Round 41（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照；cargo test tag/openapi 55+9 通过、vitest 新增 32 通过、tsc 0 错实测）：

- db/migration.rs：v42 幂等加列（pragma_table_info 预检）+ TARGET_VERSION 42 + 分发表 + 内存库测试（NULL 读写/幂等重跑）。✅ 无问题。
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 逐语义对齐；serde 往返测试覆盖。✅。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅。
- services/fts_service.rs：Servers text_columns 加 tags，修复 rebuild 抹标签问题；注释论证分词一致性成立。✅。
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable 剥离/类型数组/递归键集/example·default·enum 不改写）；normalize_spec_nullable 全 spec 走查 + 128 深度帽（serde_json 128 层解析上限自洽）；深嵌套不 abort 测试实测。✅。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整列表，lenient 偏差已注释说明，create() 再兜底）。✅。
- services/rmcp_bridge.rs：无改动（diff 不含此文件；其 ServerConfig 为 rmcp 类型，非本模型）；rag/service.rs builtin_server_info 补 tags: None 使结构体字面量编译通过。✅。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools input_schema 过 from_openapi_schema；双重应用幂等（nullable 已剥离）。✅。
- commands/servers.rs：search_servers 新增 tag 参数（server_matches_tag 大小写不敏感精确、空键全匹配、untagged 不命中）、hay 含 tags、分页前过滤、builtin 无标签被排除（注释明示）；to_connection_relevant 剥离 tags（denylist，与 origin allowlist 不含 tags 等价）。✅。
- commands/config.rs：get_server_config_for_copy / export_settings 输出 tags。✅（untagged 时 json! 输出 null 而非省键，见 L-1）。
- utils/serverTags.ts（新）：与 origin 逐字节一致镜像。✅。
- utils/serverFilters.ts：tag 参数 + haystack 含 tags，与 origin 一致。✅。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致；超长由后端 create/update 拒绝。✅。
- utils/jsonImport.ts：非数组/非字符串拒绝、超长拒绝、空数组归未打标，与 origin 等价（!= null vs !== undefined 对 JSON 解析数据等价）。✅。
- utils/tauriClient.ts：search 映射补 tag 透传。✅。
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅。
- components/ui/TagInput.tsx（新）：与 origin 逐字节一致（Enter/逗号/IME 229/Backspace/datalist/maxLength）。✅。
- ServerForm.tsx：tags 初始化 normalizeTags + TagInput + 建议（getServerTagOptions(allServers)），与 origin 结构一致。✅。
- ServerCard.tsx：标签展示 hub-tag，与 origin 一致。✅。
- JSONImportForm.tsx：预览 tags，与 origin 一致。✅。
- contexts/ServerContext.tsx：hasLoadedServers 生命周期（成功置 true、无 token 重置 false），与 origin 一致。✅。
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、tagOptions、失效自动清除、后端搜索透传 tag、客户端路径传参——桌面架构适配（typeFilteredServers/后端搜索）下与 origin 语义一致。✅。
- Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504 镜像，ActivityPage 分支提前）。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492 镜像）。✅。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六文件各 4 处新键齐全（其余 tags 键为不同命名空间，无冲突）。✅。
- 版本四源（package.json/frontend/Cargo.toml/tauri.conf.json）26.11.15 一致；lock 文件同步。✅。
- doc/upgrade/26.11.15.md：四镜像 + 17 不镜像条目与 origin commit 对照无误。✅。
- AGENTS.md §4.4：基线 874b72a、台账追加、第三十轮记录与实际改动一致。✅。
- README.md：功能文档更新（非本轮同步面，doc-only 无风险）。

新发现：
- [L] src-tauri/src/commands/config.rs:408/526 — get_server_config_for_copy 与 export_settings 对未打标服务器输出 `"tags": null`（json! 宏不省键），而 ServerConfig serde 往返省略该键；导入侧（settings_import RawServerConfig tags: Option）能正确消化 null，无功能影响，仅导出 JSON 与 serde 形状不一致。建议：导出时 `server.tags.clone().filter(|t| !t.is_empty())` 或保持现状（origin presenter 同样输出 tags 字段）。不阻塞。
- [L] src-tauri/src/services/openapi_schema.rs:394-404 — normalize_spec_nullable_depth 对任意层级名为 "schemas"/"definitions" 的对象键都按 schema 注册表处理：若某 schema 的 property 恰好命名为 "definitions"（其子值为数据而非 schema），其中的 nullable 会被误转换。origin 无 spec 级走查（桌面新增层），实际 OpenAPI spec 中该命名冲突概率极低，且误转换仅影响 display/校验宽松方向。建议（可选）：仅对 paths/components 下的 "schemas"/"definitions" 生效，或维持现状并注释已知边界。

除上述两条 [L] 外，全量审查无新发现。

## Round 42（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 相关上下文 + origin 对照）：

- src-tauri/src/db/migration.rs：v42 迁移（pragma_table_info 幂等加 servers.tags TEXT）、TARGET_VERSION=42、apply_migration 分发、新增 v42 测试（直升/NULL 直插/写读/重跑幂等）——正确，无问题。
- src-tauri/src/models/server.rs：ServerConfig.tags（serde default/skip_serializing_if）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度对齐 origin String.length/空→None）+ 4 个单测——与 origin normalizeServerTags 语义一致，无问题。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、like_search 第三 bind + COALESCE(tags,'[]')、server_fts_text 含 tags、tags_normalized_json（create/update 同源规范化）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）、create/update 返回经 get_by_name 重读（规范化后值）——正确。
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags；rebuild 列内容（JSON 数组）与写路径空格拼接在 unicode61 分词下 token 等价——修复 rebuild 抹标签问题，正确。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、非对象透传）与 origin 逐语义对齐；深度帽 128（origin JS 无帽，桌面防 native 栈溢出，文档化偏差）；normalize_spec_nullable（schema/schemas/definitions 入口，example/examples/default/enum/const 跳过）；9 个新测试含深嵌套不 abort——正确。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化；非法整表丢弃+告警（origin readStoredServerTags 是逐条过滤后保留合法项——文档化的 lenient 偏差，见 [L-1]）。
- src-tauri/src/services/rmcp_bridge.rs：本轮 diff 未触及该文件（任务清单列入但无改动）。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、search_servers 新 tag 参数（分页前过滤 + hay 含 tags）、to_connection_relevant 剥离 tags（对齐 origin comparable 不含 tags）+ 3 个新测试——正确。
- src-tauri/src/commands/config.rs：get_server_config_for_copy / export_settings 输出 tags（None→null，导入侧 Option 容忍）——正确。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 经 from_openapi_schema（双重规范化幂等，nullable 首遍即除）——正确。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None——正确。
- frontend/src/utils/serverTags.ts（新）：与 origin 逐字节等价（本轮 diff 验证）——正确。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 仅差注释行（diff 验证）；IME isComposing/keyCode 229、Backspace 删尾、onBlur 提交、datalist——正确。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——与 origin 一致。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 归一 None）——正确。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；`!= null` 比 origin `!== undefined` 额外容忍 null（有意）；非数组/非字符串拒绝、超长拒绝——与 origin 一致。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag——正确。
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags——正确。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags——正确。
- frontend/src/components/ServerCard.tsx：getServerTagList 展示标签——正确。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + allServers 建议项——正确。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、登出重置 false）——与 origin 同型。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（当前 filter 可见集 + 选中项保底）、shouldClearTagFilter 自动清除、后端搜索透传 tag——与 origin 同构（desktop 用 typeFilteredServers 替代 allServers，属桌面 typeFilter 特有，合理）。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity）——正确。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 parity）——正确。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六语言齐全——i18n 键完整。
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）均 26.11.15——一致。
- doc/upgrade/26.11.15.md：四镜像 + 17 评估条目与 AGENTS.md 台账一致——正确。
- AGENTS.md §4.4：基线 874b72a、版本 26.11.15、裁定台账追加——正确。

本轮实测验证：cargo check 通过（exit 0 无告警）；vitest serverTags/serverFilters/serverTagsImport 3 文件 32 测试全过。

新发现：
- [L-1] src-tauri/src/services/settings_import.rs:~145 — 导入时 tags 任一条非法即整表丢弃并告警；origin readStoredServerTags（serverConfigPersistence.ts）是逐条过滤非法项后保留合法条目。属注释中已声明的有意偏差，但与 origin 读路径行为不完全对齐；若追求逐条 parity 可改为过滤后 normalize。不阻塞。
- [L-2] src-tauri/src/services/server_service.rs:~118 — like_search 用 `COALESCE(tags,'[]')` 对原始 JSON 文本 LIKE，搜索含 `[`/`"`/`null` 等字符的词可能对 tags 列产生意外命中；仅影响降级搜索路径的召回噪音，无功能危害。

除上述两条 [L] 外，全量审查无新发现（无 [H]/[M]）。

## Round 43（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取；Rust 9 项 tag 测试 + openapi_schema 44 项 + 前端 3 套件 32 项实跑全绿）：

- db/migration.rs：v42 幂等加列（pragma_table_info 预检）+ TARGET_VERSION 42 + apply_migration 分派 + fresh-DB/幂等测试。✅ 无问题。
- models/server.rs：tags 字段（skip_serializing_if None，serde 往返测试覆盖）；normalize_tags 与 origin normalizeServerTags 逐语义对齐（trim/空白折叠/大小写去重/UTF-16 长度≤64/空→None，超长报错）。✅。
- services/server_service.rs：7 处 SELECT 全部补 tags 列（grep 核对其余 FROM servers 语句均为 DELETE/计数，无遗漏）；create/update 走 tags_normalized_json（规范化结果同时喂列与 FTS 文本，单一事实源）；like_search 第三 bind COALESCE(tags,'[]')；map_row 防御读（坏 JSON 告警降级为 untagged，Option<Result> transpose→map_err→ok→flatten 链正确）。✅。
- services/fts_service.rs：Servers 白名单加 tags；rebuild_one 读原始 JSON 列经 charabia 分词（`[`,`"`,`,`,`]` 均为 separator）与写路径 server_fts_text 空格拼接产生相同 token，rebuild 不再抹标签。✅。
- services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts 逐键对齐（仅递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 数据不改写）；normalize_spec_nullable 跳过 example/examples/default/enum/const、schemas/definitions 注册表单独处理；双 128 深度帽 + 深 nested 测试。✅。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，与 origin settingsSync throw 语义等价的宽松化裁定，注释明示）。✅。
- services/rmcp_bridge.rs：本轮无改动（diff 为空，任务清单列入但实际未触碰）。✅。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化（call-time 校验与 list_tools 一致）；list_tools 输出再过 from_openapi_schema（幂等，双保险）。✅。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/未打标不命中）+ search_servers 新 tag 参数（分页前过滤，hay 含 tags）+ to_connection_relevant 剥离 tags（编辑标签不触发重连，origin connectionRelevantConfig 对齐）+ 3 项单测。✅。
- commands/config.rs：copy/export 两处 json! 补 tags（None 序列化为 null，导入侧 Option 容忍，往返安全）。✅。
- rag/service.rs：builtin_server_info 补 tags: None（编译完整性）。✅。
- utils/serverTags.ts（新）：与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 先于 search 过滤。✅。
- utils/serverFormPayload.ts：buildServerPayload 基础 config 加 tags: normalizeTags(formData.tags)（空数组→后端归一 None）。✅。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝该 server；超长拒绝；空数组不写入。与 origin jsonImport 对齐。✅。
- utils/tauriClient.ts：servers/search 映射补 tag（默认 ''）。✅。
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅。
- components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、onBlur 提交、datalist 建议过滤已选、maxLength=64。与 origin 一致。✅。
- ServerForm.tsx：tags 初始化 normalizeTags(initialData?.config?.tags)、TagInput 接线、建议来自 allServers。✅。
- ServerCard.tsx：标签 chips 展示（getServerTagList 防御非数组）。✅。
- JSONImportForm.tsx：预览展示 tags。✅。
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true、登出重置 false；失败保持——避免瞬时失败误清 tag 筛选）。✅。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集+选中保留）、shouldClearTagFilter 自动清除 effect、后端/客户端双路径透传 tag。与 origin ServersPage 结构对齐（桌面额外接后端搜索路径，参数一致）。✅。
- Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支），origin 3ca8eb0 对齐。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（CSS 类已存在于 index.css:110/189）。origin 8758fb4 对齐。✅。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六语言齐全无缺键。✅。
- 版本四源：package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.15，三个 lock 文件同步。✅。
- doc/upgrade/26.11.15.md：四项镜像 + 17 项不镜像裁定，与 AGENTS.md 台账一致。✅。
- AGENTS.md §4.4：基线更新至 874b72a、台账追加本轮裁定。✅。

新发现：
- [L] src-tauri/src/services/server_service.rs:749（map_row tags 防御读）：读路径只防「JSON 解析失败」，不重验单条超长/空白异常条目——origin readStoredServerTags 会过滤超长条目并告警。写路径已规范化，仅手改 DB 可触达；建议（可选）读路径复用 normalize_tags 宽松过滤。不阻塞。
- [L] src-tauri/src/commands/config.rs:408/526：导出中 tags 为 None 时序列化为 `"tags": null` 而非省略——导入侧 Option 容忍 null，往返无损；仅与 skip_serializing_if 风格不一致。可不修。

除上述两条 [L] 观察外，全量审查无新发现。

## Round 44（2026-11-21，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取；origin 对照 = 3edd3ba/#1507、6f9b1ca/#1482、8758fb4/#1492、3ca8eb0/#1504）：

Rust：
- db/migration.rs(v42)：TARGET_VERSION 41→42、apply_migration 分发、migrate_v42 幂等（pragma_table_info 预检）、v42 测试（NULL 直插/JSON 读写/重跑幂等）——正确，与 origin 0009-server-tags.sql 语义一致。✅
- models/server.rs：ServerConfig.tags（serde default+skip_serializing_if）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度对齐 JS .length/空→None）+4 测试——与 origin normalizeServerTags 逐语义对齐。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供列与 FTS 文本，单一事实源）、server_fts_text 拼 tags、like_search 加 COALESCE(tags,'[]') LIKE 第三绑定、map_row 防御读（坏 JSON 告警降级为 untagged，map_err→ok→flatten 链正确）——正确。✅
- services/fts_service.rs：Servers text_columns 加 tags；核对 rebuild_one 拼接逻辑与写路径 server_fts_text token 一致（分词器剥括号/引号）。✅（见新发现 L-1）
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 跳过、非对象透传）与 origin fromOpenApiSchema 逐语义对齐；深度帽 128 双向（from/normalize）防原生栈溢出；normalize_spec_nullable（schema 键、schemas/definitions 注册表、example/examples/default/enum/const 跳过）+9 测试含深嵌套不 abort——正确。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整单告警丢弃、create() 再规范化兜底）——与 origin settingsSync 宽严取舍一致且有注释说明。✅
- services/rmcp_bridge.rs：本轮 diff 无该文件改动（任务清单列入但改动集不含），确认无遗漏。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/未打标不匹配）、search_servers 新增 tag 参数（hay 含 tags、分页前过滤、builtin 无 tags 被排除符合注释）、to_connection_relevant 剥离 tags（与 origin comparable() 剥 tags 对齐）+3 测试——正确。✅
- commands/config.rs：get_server_config_for_copy/export_settings 补 tags——正确（null 导出已被导入侧容忍，前轮 L 已记录）。✅
- mcp/openapi_transport.rs：connect 时 fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 每工具 from_openapi_schema 双保险（幂等，二次应用为 no-op）——正确。✅
- rag/service.rs：builtin_server_info 补 tags: None——正确。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐字节一致（仅差 mirror 注释头）。✅
- components/ui/TagInput.tsx（新）：与 origin 逐字节一致（Enter/逗号/IME 229/Backspace/datalist/maxLength）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——与 origin 一致。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)——与 origin 一致；空数组经后端归一为 NULL。✅
- utils/jsonImport.ts：tags 加入 KNOWN_KEYS；null/undefined 容忍（!= null 短路）、非数组/非字符串拒绝、超长拒绝（JS UTF-16 length 与后端一致）、空归一省略——正确，12 项测试覆盖含 null 往返。✅
- utils/tauriClient.ts：search 映射补 tag 透传（唯一调用方）——正确。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags——正确。✅
- components/ServerForm.tsx：tags 初始归一、TagInput 集成、建议来自 getServerTagOptions(allServers)——与 origin 结构一致。✅
- components/ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）——与 origin 一致。✅
- components/JSONImportForm.tsx：预览 tags——与 origin 一致。✅
- contexts/ServerContext.tsx：hasLoadedServers（加载成功置 true、登出置 false）——对应 origin useServerData 同名状态。✅
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、tagOptions（状态过滤后计数，与 origin 同构、桌面适配 typeFilter）、shouldClearTagFilter 自动清除、后端搜索路径透传 tag、依赖数组完整——正确。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色——与 origin 3ca8eb0 逐语义一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 8758fb4 一致，CSS 类已存在（index.css:189）。✅

其他：
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 5 键 ×6 语言齐全且为各自语言译文（非英文拷贝）；searchPlaceholder 同步更新。✅
- 版本四源 26.11.15（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）一致。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4（第三十轮记录、台账扩充、基线 874b72a）与实际改动集一致。✅
- 新测试文件 serverTags.test.ts(10)/serverFilters.test.ts(8)/serverTagsImport.test.ts(14) 覆盖合理。

验证：cargo test --lib tag 9 passed；cargo test --lib openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] src-tauri/src/services/fts_service.rs:764 + server_service.rs:198：含双引号的标签（如 `he said "hi"`）在 rebuild 路径经 JSON 序列化后分词器剥引号会残留反斜杠（`he said \hi\`），与写路径 fts_text 的裸文本 token 不一致——仅手改 DB/极端标签可触达，且 rebuild 后下次 create/update 写路径会自愈。建议（可选）rebuild 侧对 tags 列先做 JSON 解析再拼接，或文档记录该限制。不阻塞。
- [L] src-tauri/src/services/openapi_schema.rs（normalize_spec_nullable_depth）：`schemas`/`definitions` 键在文档任意深度都按「schema 注册表」处理——若非 schema 语境的数据对象恰好含名为 schemas 的键且子对象带 nullable，会被误改写。实际 OpenAPI 文档中该键只出现在 components 下，误触概率极低。建议（可选）仅在 components/ 路径下识别注册表。不阻塞。

除上述两条 [L] 观察外，全量审查无新发现（无 [H]/[M]）。

## Round 45（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 相关上下文 + origin 对照）：

Rust：
- db/migration.rs：v42 幂等加列（pragma_table_info 预检）、TARGET_VERSION 41→42、apply_migration 分发表、fresh-DB 测试含 NULL 读写与重跑幂等——正确，origin 0009-server-tags.sql parity。✅
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if 保留 None 往返语义）、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试覆盖。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]')）、map_row 防御性解析（坏 JSON 告警降级为 untagged，不炸整表）——正确。✅
- services/fts_service.rs：Servers 白名单加 tags，修复 rebuild 抹除标签（前轮发现，本轮确认修复正确；双引号标签 rebuild 路径反斜杠残留的 [L] 观察仍成立，不阻塞）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 nullable:true+string type 转数组、递归键集合一致、example/default/enum 不改写），新增 128 深度帽（Rust 栈溢出 abort 防护，合理增强）；normalize_spec_nullable 的 example/examples/default/enum/const 跳过与 schemas/definitions 注册表处理均有测试。✅
- services/settings_import.rs：RawServerConfig.tags + 导入时 normalize_tags（非法整表丢弃+告警，与前端 JSON 导入拒绝语义的差异已注释说明）；serde 层非数组类型错误中止整个导入——与既有字段行为一致。✅
- services/rmcp_bridge.rs：本轮改动集中无此文件（git status/diff 均无），任务清单所列与实际改动集不符，无需检查。ℹ️
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥离 tags（编辑标签不触发重连，与 origin comparable() 一致）；strip_empty 会剥掉前端发来的 tags:[]，与存储侧 None 序列化省略对齐，不会误触发重连。✅
- commands/config.rs：get_server_config_for_copy 与 export_settings 均补 tags（None→null，导入侧 Option 容忍）。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时 jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema——双端一致，注释准确。✅
- rag/service.rs：builtin_server_info 补 tags:None（编译完整性）。✅

前端：
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐行 diff 仅差注释行，完全 parity。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差注释行；IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur commit 均与 origin 一致。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——与 origin 一致。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组由 Rust strip_empty/normalize 归 None，无重连误触发）。✅
- utils/jsonImport.ts：非数组/非字符串拒绝、超长拒绝（normalize 后检查，语义正确）、空列表不写入。✅
- utils/tauriClient.ts：servers/search 映射补 tag（默认 ''），REST 降级路径不破。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 集成、initialData tags 归一化、建议来自 allServers。✅
- components/ServerCard.tsx：标签展示（hub-tag 类已存在于 index.css）。✅
- components/JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true、无 token 路径 false），供 tag 失效自动清除。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、后端搜索透传 tagFilter、shouldClearTagFilter 自动清除；tagOptions 源用 typeFilteredServers（origin 用 allServers）——桌面刻意适配（排除 builtin），合理偏差。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行 parity（ActivityPage 的 formatDuration 字符串值 ===0 恒 false，落回 default 色，无回归）。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 parity，CSS 类已存在。✅

locales：en/zh/es/fr/tr/vi 六语言均补 server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 更新，键完整一致。✅

版本/文档：四源（package.json、frontend/package.json、Cargo.toml、tauri.conf.json）26.11.4→26.11.15 一致；doc/upgrade/26.11.15.md 与 AGENTS.md §4.4 台账/轮次记录与实际改动相符。✅

验证（本轮实测）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi 55 passed、connection_relevance 4 passed。

新发现：全量审查无新发现（无 [H]/[M]/[L]；前轮两条 [L] 观察——FTS rebuild 双引号标签反斜杠残留、normalize_spec_nullable 的 schemas 键任意深度识别——本轮复核仍成立，维持「不阻塞、可选修复」结论）。

## Round 46（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + origin 对照 + 实测）：

Rust（10 文件）：
- db/migration.rs：v42 幂等加列（pragma_table_info 预检）+ TARGET_VERSION 42 + apply_migration 分发 + 内存库单测（NULL 直插/写读/重跑幂等）。✅ 无问题。
- models/server.rs：`tags: Option<Vec<String>>`（skip_serializing_if None，serde 往返有测）；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（对齐 JS String.length）/空→None，4 单测全绿。✅。
- services/server_service.rs：7 处 SELECT 补 tags 列；like_search 加第三 bind（COALESCE(tags,'[]') LIKE，转义一致）；create/update 写入 tags_normalized_json（规范化结果同时喂 FTS 文本与列，单一事实源）；map_row 防御读（解析失败 warn→untagged，不炸整表）。✅。
- services/fts_service.rs：Servers 白名单加 tags；rebuild_one 单空格拼接与写路径 server_fts_text 一致，tokenizer 剥离 JSON 括号/引号 → token 一致，rebuild 不再抹标签。✅。
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type 才转数组、properties/items/additionalProperties/not/allOf/anyOf/oneOf 递归、example/default/enum 天然不触）；深度帽 128 防原生栈溢出（origin JS RangeError 可捕获，Rust abort 不可——加帽合理）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表 + 任意深度 schema 键覆盖；9 个新单测含深嵌套不 abort。✅。
- services/settings_import.rs：RawServerConfig 加 tags；导入规范化，非法整表丢弃 + warn（与 origin 抛 ServerConfigValidationError 的差异为文档化有意放宽，DB 不变式由 create() 兜底）。✅（parity nuance 见下）。
- services/rmcp_bridge.rs：**本轮无 diff**（任务清单列入但改动集不含此文件，git status 确认未修改）。N/A。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers 新增 tag 参数（分页前过滤）+ hay 加 tags + to_connection_relevant 白名单加 tags（编辑标签不触发重连，对齐 origin comparable 剥离 tags）；3 个 tag_filter 单测。✅。
- commands/config.rs：get_server_config_for_copy 与 export_settings 均加 "tags"（对齐 origin templateService/serverConfigPresenter 各 1 行）。✅。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化（call-time jsonschema 校验与 list_tools 广告一致）+ list_tools 输入 schema 再过 from_openapi_schema（幂等，双保险）。✅。
- rag/service.rs：builtin_server_info 补 tags: None（结构体新字段必填）。✅。

前端（16 文件）：
- utils/serverTags.ts（新）：与 origin 3edd3ba 版 **逐字节一致**（仅多镜像注释）。✅。
- components/ui/TagInput.tsx（新）：与 origin **逐字节一致**（仅注释）。Enter/逗号/IME(229)/Backspace/datalist/maxLength 全对齐。✅。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 加 tags；与 origin diff 逐行一致。✅。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→后端归一 None→清标签，语义正确）；与 origin 一致。✅。
- utils/jsonImport.ts：非数组/非字符串拒绝、超长拒绝、空归一不设键；`!= null` vs origin `!== undefined` 等价。✅。
- utils/tauriClient.ts：servers/search 映射加 tag: b?.tag ?? ''。✅。
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅。
- components/ServerForm.tsx / ServerCard.tsx / JSONImportForm.tsx：新增块与 origin 逐行一致（桌面路径适配）。✅。
- contexts/ServerContext.tsx：hasLoadedServers 生命周期（加载成功 true / 无服务器 false）与 origin 一致。✅。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions/自动清除 effect、后端搜索透传 tag；桌面用 typeFilteredServers 替代 origin allServers（builtin 隐藏适配，合理）。✅。
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色与 origin 3ca8eb0 逐行一致。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4 与 origin 8758fb4 一致。✅。

locales/版本/文档：六语言 5 新键 + searchPlaceholder 改写齐全（en/zh/es/fr/tr/vi 逐一核对）；四源版本 26.11.15 一致；doc/upgrade/26.11.15.md 与 AGENTS.md §4.4 台账（基线 874b72a、4 项镜像、不镜像台账）与实际改动相符。✅。

验证（本轮实测）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib（tag/v42/from_oapi/spec_normalization 过滤）18 passed。

新发现：
- [L] src-tauri/src/services/server_service.rs:749（map_row tags 防御读）：origin readStoredServerTags 对逐条非法条目（超长/非字符串）过滤后保留合法条目，桌面仅在 JSON 解析失败时整体降级为 untagged，且读路径不过滤超长条目。仅手工改库可触达（写路径已规范化），无实际危害。建议（可选）：读路径复用 normalize_tags 的过滤语义或至少过滤超长条目，进一步对齐 origin。
- [L] src-tauri/src/services/settings_import.rs:140：origin 对非法 tags 抛错（该服务器导入失败），桌面降级为丢弃 tags + warn 并照常导入服务器。注释已明示为有意放宽（lenient by design），维持不阻塞；如需严格 parity 可改为拒绝该服务器。
- 其余全量审查无新发现（无 [H]/[M]）。

## Round 47（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：

**Rust（10 文件）**
- db/migration.rs：v42 幂等加 servers.tags TEXT（pragma_table_info 防重入），TARGET_VERSION 41→42，apply_migration 分发表补 42，新增 v42 直升+幂等测试（本轮实跑通过）。✅
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None，serde 往返测试覆盖）；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（与 origin JS String.length 语义对齐）/空→None，4 测试实跑通过。✅
- services/server_service.rs：7 处 SELECT 补 tags 列；create/update 走 tags_normalized_json（规范化结果同时供列写入与 server_fts_text，单一事实源）；like_search 加第三 bind（COALESCE(tags,'[]') LIKE）；map_row 防御性读 tags（坏 JSON warn+置 None，不炸整表）。✅
- services/fts_service.rs：Servers text_columns 加 tags——JSON 括号/引号被分词器剥离后与 server_fts_text 空格拼接产生相同 token，修复 rebuild 抹标签；rebuild 在 migrate 后执行，列必存在。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca 逐语义对齐（nullable 恒剥离、string type+nullable→[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）；新增 128 深度帽（origin JS RangeError 可捕获 vs Rust 栈溢出 abort，合理偏离）；normalize_spec_nullable 跳过 example/examples/default/enum/const。测试实跑通过（含深嵌套有界测试）。✅
- services/settings_import.rs：RawServerConfig 加 tags；导入时 normalize，非法整表丢弃+warn（文档化偏离：serde 级非数组 abort 整个导入，与桌面其他字段行为一致）。✅
- services/rmcp_bridge.rs：本轮 diff 无该文件改动（任务清单列入但 git diff 未含）；无发现。
- commands/servers.rs：search_servers 新增 tag 参数（分页前过滤）；server_matches_tag 大小写不敏感精确匹配、空 key 全过、无 tag 不命中；hay 计数含 tags；to_connection_relevant 剥离 tags（origin 为 allowlist 不含 tags，桌面 denylist 加 tags，等价）；builtin RAG 无 tag 被排除（注释明示）。3 测试实跑通过。✅
- commands/config.rs：get_server_config_for_copy 与 export_settings 均补 "tags" 字段。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验一致性，桌面特有修复，文档化）；list_tools 输入 schema 再过 from_openapi_schema（幂等，双保险）。✅
- rag/service.rs：builtin_server_info 补 tags: None（编译必需）。✅

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——与 origin 一致。✅
- utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)——与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串 issue+continue、超长 issue+continue、空列表不写——与 origin 一致（唯一微差：`!= null` vs origin `!== undefined`，null tags 静默跳过校验而非报 issue，Rust 侧 null→untagged，无实害）。✅
- utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229、maxLength=64、datalist、onBlur commit）。✅
- ServerForm.tsx：tags 初始 normalizeTags(initialData?.config?.tags)；EditServerForm 以 key={server.name} 强制重挂载，切换目标时 tags 正确重置。✅
- ServerCard.tsx：getServerTagList 渲染 hub-tag 徽章——与 origin 一致。✅
- JSONImportForm.tsx：预览显示 tags——与 origin 一致。✅
- contexts/ServerContext.tsx：hasLoadedServers（加载成功 true、无 server false）——与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions 基于 filter 后集合（origin 同）、shouldClearTagFilter 自动清除、后端搜索路径透传 tag（桌面特有，正确）、safePage 钳制防越页。✅
- Dashboard.tsx / ActivityPage.tsx：零值中性色——与 origin 3ca8eb0 逐行一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 8758fb4 一致。✅

**locales/版本/文档**
- 六语言（en/zh/es/fr/tr/vi）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全 + searchPlaceholder 更新，无缺键。✅
- 版本四源（package.json、frontend/package.json、Cargo.toml、tauri.conf.json）均 26.11.15。✅
- doc/upgrade/26.11.15.md：四镜像 + 17 不镜像条目与实际改动一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加、第三十轮记录完整。✅

**验证**：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag/v42/from_oapi/spec_normalization/nullable 27 passed。

**新发现**：
- [L] frontend/src/utils/jsonImport.ts:188 — `"tags": null` 因 `!= null` 静默跳过校验（origin `!== undefined` 会报 issue）；无实害（Rust null→untagged），如需严格 parity 可改为 `!== undefined`。
- [L] src-tauri/src/services/settings_import.rs:140 — 非数组 tags 在 serde 层 abort 整个 settings 导入（origin 为 per-server 校验错误）；已在注释中文档化为桌面既有行为，记录不修。
- 其余无新发现；两处均为文档化偏离或无实害微差，无需修复。

## Round 48（2026-11-21，全新上下文全量复核）

逐文件结论（本轮实际读取 diff + 关键上下文 + origin 对照 + 测试实跑）：

**Rust（10 文件）**
- db/migration.rs — v42 迁移：pragma_table_info 幂等守卫 + ALTER ADD tags TEXT + fresh-DB/幂等测试；与 origin 0009-server-tags.sql 语义一致。✅ 无问题。
- models/server.rs — `tags: Option<Vec<String>>`（serde default + skip_serializing_if None）；`normalize_tags` trim/空白折叠/大小写去重/UTF-16 长度≤64（对齐 JS String.length）/空→None；4 个单测覆盖。✅ 无问题。
- services/server_service.rs — 7 处 SELECT 补 tags 列、create/update 写入 `tags_normalized_json`（规范化结果同时供列与 FTS 文本，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御性读（坏 JSON 告警降级为 untagged，对齐 origin readStoredServerTags）。✅ 无问题。
- services/fts_service.rs — Servers 白名单加 tags；rebuild_one SELECT 列与 server_fts_text 写路径 token 一致（Round 10 发现的 rebuild 抹标签问题已修）。✅ 无问题。
- services/openapi_schema.rs — `from_openapi_schema`（nullable:true+string type → [T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）与 origin #1482 fromOpenApiSchema 逐语义对齐；`normalize_spec_nullable` 深度帽 128（serde_json 解析上限内，防原生栈溢出 abort）；example/enum/const 跳过键正确。✅ 无问题。
- services/settings_import.rs — RawServerConfig.tags + 导入时 normalize（非法整表丢弃+告警，DB 不变式由 create() 再兜底）；非数组 abort 整个导入为文档化偏离（前轮已记 [L]）。✅ 维持。
- services/rmcp_bridge.rs — 无 diff（其 ServerConfig 为 rmcp SDK 类型，与桌面 ServerConfig 无关，无需 tags）。✅ 确认无需改动。
- commands/servers.rs — `server_matches_tag`（空 key 全匹配/大小写不敏感精确/untagged 不匹配非空 key）、search_servers 新增 tag 参数且在 total 计数前过滤、haystack 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连）。✅ 无问题。
- commands/config.rs — get_server_config_for_copy 与 export_settings 均输出 tags。✅ 无问题。
- mcp/openapi_transport.rs — connect 时 spec 预规范化（normalize_spec_nullable）+ list_tools 输入 schema 再过 from_openapi_schema，双保险对齐 origin #1482（origin 在 client 生成 inputSchema 处包一层）。✅ 无问题。
- rag/service.rs — builtin_server_info 补 tags: None（编译必需）。✅ 无问题。

**前端（16 文件）**
- utils/serverTags.ts（新）— 与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，haystack 含 tags；空 tag 直通。✅。
- utils/serverFormPayload.ts — buildServerPayload 输出 normalizeTags(formData.tags)（空数组→Rust 归一 None→NULL）。✅。
- utils/jsonImport.ts — tags 非数组/非字符串拒绝、超长拒绝、空数组不写入；`!= null` 对 null 静默跳过（前轮 [L]，无实害）。✅ 维持。
- utils/tauriClient.ts — servers/search 映射补 tag 参数（默认 ''）。✅。
- types/index.ts — ServerConfig.tags / ServerFormData.tags。✅。
- components/ui/TagInput.tsx（新）— Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、blur 提交、datalist 建议、maxLength=64 限制粘贴；与 origin 一致。✅。
- components/ServerForm.tsx — tags 初始化 normalizeTags(initialData.config.tags)、TagInput 接入、建议来自 getServerTagOptions(allServers)。✅。
- components/ServerCard.tsx — 标签展示（hub-tag 徽章）。✅。
- components/JSONImportForm.tsx — 预览显示 tags。✅。
- contexts/ServerContext.tsx — hasLoadedServers 状态（加载成功置 true、登出重置 false），供 tag 失效自动清除。✅。
- pages/ServersPage.tsx — ?tag= URL 持久化（tagKey 归一）、tabCounts 联动、后端搜索透传 tag、tag 失效自动清除；tagOptions 用 typeFilteredServers（origin 用 allServers）——builtin 无 tags，行为等价，且与桌面既有 counts 口径一致。✅（[L] 记录）。
- pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色（origin #1504 镜像）。✅。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4（origin #1492 镜像）。✅。

**其他**
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部齐备（en/zh/es/fr/tr/vi 逐个核对）。✅。
- 版本四源 26.11.15（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）一致。✅。
- doc/upgrade/26.11.15.md、AGENTS.md §4.4 — 与实际改动一致（4 镜像 + 17 不镜像台账、验证数据）。✅。

**验证实跑**：vitest 三个新测试文件 32 passed；cargo test --lib tag 9 passed（含 v42 迁移）；cargo test --lib openapi 55 passed。

**新发现**：
- [L] frontend/src/pages/ServersPage.tsx:133 — tagOptions 数据源用 `typeFilteredServers`（origin 用 `allServers`）。因 builtin RAG 服务器恒无 tags，两者产出的标签选项集合完全相同，且与桌面既有 counts/tabCounts 口径（typeFilteredServers）一致；仅在与 origin 逐行 diff 时可见。建议：保持现状（桌面口径自洽），无需修复。
- 其余全量审查无新发现。

## Round 49（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取；验证：vitest 3 文件 32 测试通过、cargo test --lib tag/v42/from_oapi/spec_normalization 18 通过）：

- db/migration.rs：v42 幂等加列（pragma_table_info 预检）+ fresh-DB/幂等测试，TARGET_VERSION 41→42、apply_migration 分派齐全。✅
- models/server.rs：tags 字段 serde default+skip_none；normalize_tags trim/空白折叠/大小写去重/encode_utf16 长度（对齐 JS String.length）/空→None，4 个单测覆盖。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json（规范化结果同时喂列与 FTS 文本，单一事实源）、like_search 加第三 bind、map_row 防御读（parse 失败 warn→None，不炸整表）。✅
- services/fts_service.rs：Servers 白名单加 tags；核实 rebuild 拼接（`["a","b"]` 原文）与写路径 server_fts_text（`a b`）经 tokenize_fields 后 token 一致（括号/引号/逗号均为 separator）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts 逐语义对齐（nullable 剥离、type 数组、递归键集、example/default/enum 不改写），深度帽 128 防原生栈溢出（origin JS RangeError 的 Rust 等价防护）；normalize_spec_nullable 跳过 example/examples/default/enum/const，测试覆盖 swagger definitions。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+warn，注释明示与前端拒绝语义的刻意差异），经 server_service::create 二次强制。✅
- services/rmcp_bridge.rs：无 diff；其 ServerConfig 为 rmcp 类型，与本轮无关。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time 校验与 list_tools 一致）+ list_tools 输出前 from_openapi_schema（幂等，双重转换无害）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）在分页前过滤；hay 含 tags；to_connection_relevant 将 tags 加入剥离列表（与 origin comparable() 剥 tags 对齐，注释准确）；3 个 tag_filter 测试。✅
- commands/config.rs：copy/export 两处 json! 补 tags。✅
- rag/service.rs：builtin_server_info 补 tags: None（全仓 ServerConfig 字面量构造点已逐一核对，无遗漏）。✅
- utils/serverTags.ts（新）：normalizeTags/tagKey/serverHasTag/getServerTagOptions/buildTagFilterOptions/shouldClearTagFilter，与 origin serverConfigPersistence.ts 语义对齐。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 归一 None，不触发重连）。✅
- utils/jsonImport.ts：null 容忍（!= null 跳过）、非数组/非字符串拒绝、超长拒绝、KNOWN_KEYS 加 tags。✅
- utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- types/index.ts：ServerConfig/ServerFormData 加 tags。✅
- ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、onBlur 提交、去重不触发 onChange。✅
- ServerForm.tsx：tags 初始化/TagInput 接线/建议来自 allServers。✅
- ServerCard.tsx：getServerTagList 展示。✅
- JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true、无服务器 false），useServerData 透传已核实。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions/allTagOptions、失效 tag 自动清除、后端/客户端双路径透传。✅
- Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支）。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4。✅
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 更新，六语齐全。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ Cargo.lock/package-lock 同步。✅
- doc/upgrade/26.11.15.md、AGENTS.md 第三十轮记录：与实际改动一致。✅

新发现：
- [L] src-tauri/src/services/server_service.rs:749 map_row 防御读：合法 JSON 数组内含超长（>64）条目时整表保留（serde 解析成功），而 origin readStoredServerTags 会逐条剔除超长项。仅直改 DB 可触达（create/update/import 均已规范化）。建议：读路径对每条做长度过滤以完全对齐 origin。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth：schema 节点内部的 `$defs` 注册表不递归（仅 spec 顶层 schemas/definitions）；OpenAPI 文档极少用 $defs，影响面极小。建议：如需完全对齐可在 from_openapi_schema_depth 递归键集中加 $defs/definitions。
- [L] frontend/src/pages/ServersPage.tsx tagOptions：下拉计数基于 filterServers(typeFilteredServers, filter)（不含当前搜索词），搜索时下拉计数与列表不一致——与既有 counts 行为一致，非回归，记录备查。

## Round 50（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + 关键全文 + origin 对照）：
- src-tauri/src/db/migration.rs：v42 幂等加列（pragma_table_info 守卫）+ 直升测试；SELECT 列表/绑定数核对一致。结论：通过。[L] 测试注释称"重跑幂等"，实际 run_pending 在已达 TARGET 后为 no-op，未真正 exercising has_tags 守卫分支（测试强度备注，非缺陷）。
- src-tauri/src/models/server.rs：normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64/空→None，与 origin normalizeServerTags 语义一致；serde skip_serializing_if 往返测试覆盖。通过。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写入规范化 JSON、server_fts_text 含 tags、like_search 第三 bind、map_row 防御性坏 JSON→untagged（map_err→ok→flatten 链正确）。通过。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，rebuild 走 text_columns() 动态列，与写路径 token 一致。通过。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type 才转数组、example/default/enum 不改写）；normalize_spec_nullable 覆盖 schema/schemas/definitions、跳过数据键；双深度帽 128 防栈溢出；测试含深嵌套边界。通过。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整表，与前端拒绝语义差异已在注释声明）。通过。
- src-tauri/src/services/rmcp_bridge.rs：本轮无改动、无 tags 引用（任务清单列入但实际不在改动集）；不构造 ServerConfig 字面量，无需补字段。通过（无改动）。
- src-tauri/src/mcp/openapi_transport.rs：connect 时 normalize_spec_nullable + list_tools 再过 from_openapi_schema，双重应用幂等（type 已为数组时不再改写）。通过。
- src-tauri/src/commands/servers.rs：server_matches_tag 大小写不敏感精确匹配、空键全匹配；search_servers 新 tag 参数在分页前过滤；hay 计数含 tags；to_connection_relevant 剥离 tags（编辑标签不触发重连）。通过。
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（None 序列化为 null，导入侧 Option 兼容）。通过。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。通过。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致。通过。
- frontend/src/utils/serverFilters.ts：tag 参数 + haystack 含 tags；selectServerPage 透传。通过。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(...)，空数组到 Rust 归一为 NULL。通过。
- frontend/src/utils/jsonImport.ts：非数组/非字符串拒绝、超长（UTF-16 length，与 Rust encode_utf16 一致）拒绝、空列表不写键。通过。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''，旧调用方不破。通过。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。通过。
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、blur 提交、datalist 建议、maxLength=64；commit 后 length 比较去重不误报。通过。
- frontend/src/components/ServerForm.tsx：TagInput 接入 + allServers 建议源 + 初始 normalizeTags。通过。
- frontend/src/components/ServerCard.tsx：标签 chips 展示（normalize 后无重复 key）。通过。
- frontend/src/components/JSONImportForm.tsx：预览 tags。通过。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true / 无服务器 false），供 tag 失效清除门控。通过。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、后端搜索透传、shouldClearTagFilter 自动清除；typeFilteredServers 替代 origin 的 allServers 为桌面 builtin 过滤的合理适配。通过。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity）。通过。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 parity）。通过。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六键全齐（jq 实测六语言均非空）。通过。
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）：均 26.11.15，一致。通过。
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：与实际改动集一致（4 镜像 + 17 不镜像台账、基线 874b72a、验证数据）。通过。

新发现：
- [L] src-tauri/src/db/migration.rs:2870（v42_servers_tags_column 测试）：注释与断言称"重跑幂等"，但 run_pending 在 schema_version 已达 TARGET_VERSION 时直接返回，未覆盖 has_tags>0 的 skip 分支；建议测试里手动 ALTER TABLE 加列后从 v41 起跑，或删除"幂等"措辞。非阻塞。

## Round 51（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 相关上下文 + origin 对照）：

**Rust（10 文件）**
- db/migration.rs：v42 TARGET_VERSION 41→42、pragma 幂等守卫、v42_servers_tags_column 测试（含 rewind 重跑 skip 分支）——正确，幂等性有测试实证。
- models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 语义逐条对齐；serde 往返测试覆盖 None 省略——正确。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供列与 FTS 文本，单一事实源）、like_search 加 COALESCE(tags,'[]') LIKE、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）——正确；bind 顺序与占位符数核对一致。
- services/fts_service.rs：Servers 白名单加 tags——rebuild 路径读原始 JSON `["a","b"]`，charabia 分词器剥离括号/引号/连字符，与写路径 server_fts_text 空格拼接产生相同 token，索引一致性成立；非敏感列不泄密。
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对照（nullable+string type→[T,"null"]/["null"]、递归键集 properties/items/additionalProperties/not/allOf/anyOf/oneOf、其余键不动）完全一致；深度帽 128 为合理 Rust 化偏离（原生栈溢出不可捕获）；normalize_spec_nullable 的 example/examples/default/enum/const 跳过 + schemas/definitions 注册表分支正确；对已转换 schema 重入幂等（type 数组不再改写）。144 层深嵌套测试实证不 abort。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，注释明示与前端 JSON 导入「拒绝服务器」的刻意差异）——正确。
- services/rmcp_bridge.rs：本轮无实质改动（未在 diff 中出现行为变化）——无发现。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数在分页与 total 计算前过滤、hay 含 tags、connection_relevant 剥离 tags（编辑标签不触发重连）——正确；3 个 tag_filter 测试通过。
- commands/config.rs：copy/export 两处补 "tags"——与 origin 导出形状一致，None 序列化为 null 可被前端/导入容忍。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools input_schema 过 from_openapi_schema——双重规范化幂等，广告与调用时校验一致（F-1 修复闭环）。
- rag/service.rs：builtin_server_info 补 tags: None——结构体补字段，正确。

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 3edd3ba 版本逐行对照**字节级一致**——parity 完美。
- components/ui/TagInput.tsx（新）：与 origin **字节级一致**（Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur commit）。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数（默认 ''，旧调用点兼容）、haystack 含 tags——正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)——空数组经 Rust normalize_tags 归 None，往返无损。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、非数组/非字符串拒绝、超长拒绝（JS String.length = UTF-16，与 Rust encode_utf16 语义一致）——正确；唯一偏差见新发现 L1。
- utils/tauriClient.ts：servers/search 映射补 tag——与 Rust 命令签名一致。
- types/index.ts：ServerConfig/ServerFormData 加 tags?——正确。
- ServerForm.tsx：TagInput 接入、initialData tags 归一、建议列表来自 allServers——正确。
- ServerCard.tsx：标签展示（hub-tag 类存在于 index.css:110）——正确；key 见新发现 L2。
- JSONImportForm.tsx：预览展示 tags——正确。
- contexts/ServerContext.tsx：hasLoadedServers 标志（成功置 true、未认证重置 false）——正确，供 tag 失效自动清除守卫。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（当前筛选可见集 + 选中项保留 count 0）、shouldClearTagFilter 自动清除（hasLoadedServers 守卫防加载中误清）、后端搜索透传 tag、client 路径 selectServerPage 透传、safePage 钳制 effect 覆盖两条路径——正确，与 origin 逻辑对齐（桌面适配 typeFilteredServers + 后端搜索为合理架构差异）。
- Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity）——正确。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 parity，类已存在）——正确。

**文档/版本/i18n**
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 改写，六语言齐全（es/fr/tr/vi 逐一 grep 确认）；en 键集与 origin #1507 完全一致。
- 版本四源（package.json / frontend/package.json / tauri.conf.json / Cargo.toml）均 26.11.15——一致。
- doc/upgrade/26.11.15.md：四镜像 + 17 评估条目与 AGENTS.md 第三十轮记录一致；AGENTS.md §4.4 版本号规则引用完好，基线指针更新至 874b72a。

**验证（本轮实测）**：cargo test --lib（tag/v42/from_oapi/spec_normalization/normalize 过滤）22 passed 0 failed；vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed；tsc --noEmit exit 0。

**新发现**：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 与 origin `config.tags !== undefined` 不同：导入 JSON 中 `"tags": null` 会被静默忽略，origin 则报 issue「"tags" must be an array of strings」。建议改回 `!== undefined` 以对齐 origin 的显式报错行为（或注释记录该刻意放宽）。
- [L] frontend/src/components/ServerCard.tsx:810 — 标签 `key={tag}`：DB 列为手改/旧数据含重复标签时（getServerTagList 不去重）产生重复 React key 告警。建议 `key={`${tag}-${i}`}` 或在 getServerTagList 内去重。正常写路径已规范化，实际触发面极小。

## Round 52（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取；origin 对照 = git show 3edd3ba/6f9b1ca/8758fb4/3ca8eb0）：

- src-tauri/src/db/migration.rs — v42 迁移（pragma 幂等 ALTER ADD tags TEXT）+ 直升测试含 rewind 重跑验证 skip 分支；fresh CREATE TABLE servers 无 tags 列由 v42 补齐，路径闭合。✓
- src-tauri/src/models/server.rs — tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64 对齐 JS String.length/空→None）与 origin normalizeServerTags 逐语义对齐；serde 往返测试覆盖。✓
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御读（坏 JSON 告警降级 untagged，map_err+ok+flatten 链正确）。✓
- src-tauri/src/services/fts_service.rs — Servers text_columns 加 tags；实测 charabia 分词器剥离 `["a","b"]` 括号/引号/逗号，与写路径空格拼接 token 一致，rebuild 不再抹标签；FTS 表结构（zh/py/ini）不变无需迁移。✓
- src-tauri/src/services/openapi_schema.rs — from_openapi_schema 与 origin #1482 逐语义对齐（nullable 无条件剥离、string type→[T,"null"]/["null"]、仅递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不递归即不改写）；深度帽 128 与 serde_json 解析限一致；normalize_spec_nullable 为桌面端超集（spec 级预规范化），example/examples/default/enum/const 跳过正确。✓
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入规范化；非数组 serde 层失败、非法条目告警丢弃整表（见新发现 L1：与 origin readStoredServerTags 逐条过滤保留合法项不同，注释已声明为刻意）。△
- src-tauri/src/services/rmcp_bridge.rs — 本轮无 diff（任务清单列入但改动集不含）；tags 经 ServerConfig serde 自然透传。✓
- src-tauri/src/commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤、counts hay 含 tags 仅影响排序）、to_connection_relevant 剥离 tags（对齐 origin comparable()）；3 个过滤测试。✓
- src-tauri/src/commands/config.rs — get_server_config_for_copy / export_settings 均补 "tags"（非敏感，无需脱敏）；与 settings_import RawServerConfig 形成导出/导入闭环。✓
- src-tauri/src/mcp/openapi_transport.rs — connect 时 fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验与 list_tools 广告一致），list_tools 输出再过 from_openapi_schema（幂等，双重规范化无害）。✓
- src-tauri/src/rag/service.rs — builtin_server_info 补 tags: None。✓
- frontend/src/utils/serverTags.ts（新）— 与 origin 逐行一致（仅加注释头）。✓
- frontend/src/utils/serverFilters.ts — tag 参数 + haystack 含 tags，与 origin hunk 一致。✓
- frontend/src/utils/serverFormPayload.ts — tags: normalizeTags(formData.tags)（空数组→后端 None→NULL，清空标签路径闭合），与 origin 一致。✓
- frontend/src/utils/jsonImport.ts — tags 校验 hunk 与 origin 一致；`!= null` vs origin `!== undefined` 差异（前轮 L，复核确认仍存在）。△
- frontend/src/utils/tauriClient.ts — servers/search 映射补 tag（默认 ''）。✓
- frontend/src/types/index.ts — ServerConfig/ServerFormData 补 tags?: string[]，与 origin 一致。✓
- frontend/src/components/ui/TagInput.tsx（新）— 与 origin 逐行一致（仅注释差异）；Enter/逗号/IME(isComposing+keyCode 229)/Backspace/datalist/maxLength 64 均对齐。✓
- frontend/src/components/ServerForm.tsx — 标签编辑块与 origin 一致（desktop 经 useServerContext 取 allServers 建议）。✓
- frontend/src/components/ServerCard.tsx — 标签展示与 origin 一致；key={tag} 重复 key 隐患（前轮 L，仍存在，实际触发面极小）。△
- frontend/src/components/JSONImportForm.tsx — 预览 tags 与 origin 一致。✓
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers 生命周期（成功置 true、无服务器分支置 false）与 origin 一致。✓
- frontend/src/pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions/shouldClearTagFilter effect、后端搜索透传 tag、依赖数组补 tagFilter；desktop 用 typeFilteredServers 替代 origin allServers 属桌面 typeFilter 概念的合理适配。✓
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色，与 3ca8eb0 一致。✓
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4，与 8758fb4 一致。✓
- locales 六语言 — 5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）×6 + searchPlaceholder 更新 ×6，i18n 键完整（ServerForm/TagInput/ServersPage/JSONImportForm 所用键全部存在）。✓
- 版本四源 26.11.15 — package.json / frontend/package.json / Cargo.toml / tauri.conf.json 一致，lock 文件同步。✓
- doc/upgrade/26.11.15.md、AGENTS.md §4.4 — 与实际改动面一致（4 镜像 + 17 评估、验证数据、基线推进 874b72a）。✓
- README.md / doc/upgrade/26.11.14.md / doc/review100_20261121.md — 前轮遗留文档改动，非本轮标签/nullable 面，抽查无矛盾。✓

本轮实测验证：cargo test --lib（tag/v42/from_oapi/spec_normalization/nullable 过滤）27 passed 0 failed；vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed。

新发现：
- [L] src-tauri/src/services/settings_import.rs:140-157 — 导入时 tags 含任一非法条目（如超长）丢弃整个 tags 列表；origin readStoredServerTags（serverConfigPersistence.ts:82-104）是逐条过滤非法项、保留合法项后 normalize。行为偏差已在代码注释声明为刻意（lenient by design），但与 origin 语义不同：合法标签会被连带丢弃。建议改为逐条过滤（filter 后 normalize）以完全对齐，或在 AGENTS.md 台账记录该偏差。
- 其余为前轮已记录两项的复核确认（jsonImport `!= null`、ServerCard key={tag}），无新增 H/M。

## Round 53（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 关键上下文 + origin 对照）：

Rust：
- db/migration.rs — v42 TARGET_VERSION 41→42、apply_migration 分支、幂等 pragma 守卫、v42 测试（含 set_version 回退重跑验证 skip 分支）：正确，测试通过。
- models/server.rs — tags 字段（serde default/skip_serializing_if）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（UTF-16 长度对齐 JS String.length、trim/空白折叠/大小写去重/空→None）、4 个单测：与 origin normalizeServerTags 语义一致，serde 往返 None 不序列化，正确。
- services/server_service.rs — 7 处 SELECT 补 tags、like_search 加 COALESCE(tags,'[]') LIKE（第三处 bind 对齐）、server_fts_text 拼接 tags、tags_normalized_json（规范化结果同时供列与 FTS，单一来源）、create/update INSERT/UPDATE 列序与 bind 序对齐、map_row 防御性读（map_err→warn→ok→flatten，坏 JSON 不炸列表）：正确。
- services/fts_service.rs — Servers 白名单加 tags：与 server_fts_text 写路径 token 一致（JSON 括号/引号被分词器剥离），修复 rebuild 抹标签问题，正确。
- services/openapi_schema.rs — from_openapi_schema（nullable 剥离+type 数组转换、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）与 origin fromOpenApiSchema 逐语义对齐；深度帽 128 双向（from/normalize）防原生栈溢出；normalize_spec_nullable 跳过 example/examples/default/enum/const；9 个新测试含深嵌套不 abort：正确。
- services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法整列表丢弃+warn）：与 origin readStoredServerTags 逐条过滤语义有偏差（前轮已记 [L]，注释声明刻意），本轮维持该结论。
- services/rmcp_bridge.rs — 本轮 diff 无该文件改动（任务清单列入但 git diff 未含），确认无回归面。
- commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感精确/未打标不匹配）、search_servers 新增 tag 参数（hay 含 tags、分页前过滤）、to_connection_relevant 剥离 tags（编辑标签不触发重连，对齐 origin comparable）、3 个单测：正确。
- commands/config.rs — get_server_config_for_copy/export_settings 补 "tags"：serde Option→null 往返与 RawServerConfig.tags 兼容，正确。
- mcp/openapi_transport.rs — connect 时 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema：双端一致，正确。
- rag/service.rs — builtin_server_info 补 tags: None：编译必需，正确。

前端：
- utils/serverTags.ts（新）— 与 origin 3edd3ba 版逐行一致（仅加注释头）：parity 完整。
- components/ui/TagInput.tsx（新）— 与 origin 逐行一致（仅注释头）；IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur commit：parity 完整。
- utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数、haystack 含 tags：与 origin 一致。
- utils/serverFormPayload.ts — tags: normalizeTags(formData.tags)：正确。
- utils/jsonImport.ts — tags 加入 KNOWN_KEYS；非数组/非字符串拒绝、超长拒绝（整服务器拒绝，对齐 origin 前端导入语义）、空列表不写：正确（超长检查在去重后，重复超长标签会被去重吞掉不报错——极边缘，不记问题）。
- utils/tauriClient.ts — search_servers 映射补 tag：与 Rust 命令签名对齐。
- types/index.ts — ServerConfig.tags / ServerFormData.tags：正确。
- components/JSONImportForm.tsx — 预览展示 tags：与 origin 一致。
- components/ServerCard.tsx — getServerTagList 过滤非字符串后渲染 hub-tag：正确。
- components/ServerForm.tsx — TagInput 集成 + getServerTagOptions(allServers) 建议：正确。
- contexts/ServerContext.tsx — hasLoadedServers（成功才置 true，失败/未登录复位）：tag 失效自动清除的守卫正确。
- pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集+全集回填）、shouldClearTagFilter effect、后端搜索路径透传 tag、依赖数组完整：与 origin 结构一致（桌面版适配 typeFilteredServers/typeFilter，合理）。
- pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色（value===0 提前分支）：与 origin 3ca8eb0 对齐。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx — hub-icon-btn + h-4 w-4：与 origin 8758fb4 对齐。

其他：
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言键齐全，无缺键。
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）— 均 26.11.15，一致。
- doc/upgrade/26.11.15.md — 四镜像 + 17 评估条目与 AGENTS.md 台账一致。
- AGENTS.md §4.4 — 基线 874b72a、台账追加、验证数据记录完整。

本轮实测验证：cargo test --lib tag（9 passed）/ openapi（55 passed）；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：全量审查无新发现（前轮 [L] settings_import tags 整列表丢弃 vs origin 逐条过滤的偏差经本轮 origin 对照复核后维持原判：代码注释已声明刻意 lenient，且 DB 侧 create() 会重新强制不变量，不构成回归）。

## Round 54（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 关键上下文 + origin 对照）：

- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 新测试含 rewind 重跑验证 skip 分支。✅ 无问题。
- src-tauri/src/models/server.rs：tags 字段 serde(default/skip_serializing_if)、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64 与 origin JS .length 语义对齐、空→None）+ 4 个单测。✅ parity 正确。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警→untagged，不炸整表）。✅。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags；rebuild_one 按列名 SELECT + 空格拼接，与 server_fts_text 写路径 token 一致（JSON 括号/引号被分词器剥离）。✅ 修复了 rebuild 抹标签问题。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type 才转数组、递归键集合一致、example/default/enum 不改写）；normalize_spec_nullable 深度帽 128 + example/examples/default/enum/const 跳过；深度测试验证超限片段原样保留不 abort。✅。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，与前端拒绝语义差异已在注释声明）。✅。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers 新 tag 参数（hay 含 tags、分页前过滤）、to_connection_relevant 剥离 tags（编辑标签不触发重连，与 origin comparable() 一致）+ 3 个单测。✅。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 tags。✅。
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化（normalize_spec_nullable）+ list_tools 输出前 from_openapi_schema（幂等，双保险）。✅。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 同名文件逐行一致（本轮逐行比对）。✅。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 query。✅。
- frontend/src/utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)（空→[]，后端归一为 NULL）。✅。
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串拒绝；超长在 normalize 后检查（若超长标签是先前标签的大小写重复则被静默去重而非报错——[L] 边缘，与 origin 行为差异极小）。✅ 基本无问题。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag。✅。
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅。
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist、maxLength=64。与 origin 同构。✅。
- frontend/src/components/ServerForm.tsx：tags 初始化 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 allServers。✅。
- frontend/src/components/ServerCard.tsx：getServerTagList 展示标签。✅。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。✅。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true、登出 false），供 tag 失效自动清除。✅。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 随标签联动、tagOptions 与 allTagOptions 分离、shouldClearTagFilter effect、后端/客户端双路径透传 tagFilter。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支），origin 3ca8eb0 parity。✅。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，origin 8758fb4 parity。✅。
- locales 六语言：en/zh/es/fr/tr/vi 均含 server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 5 键 + searchPlaceholder 更新（grep 计数 7/文件一致）。✅。
- 版本四源（package.json、frontend/package.json、Cargo.toml、tauri.conf.json）均 26.11.15。✅。
- doc/upgrade/26.11.15.md：四镜像 + 17 评估条目与 AGENTS.md §4.4 台账一致。✅。
- AGENTS.md：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅。
- README.md：功能描述更新（与本轮 tags 无直接关系，属既有改动面）。✅。

验证：vitest 新增 3 测试文件 32 passed；cargo test --lib tag 9 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:193 — 超长标签若与先前标签大小写重复，normalizeTags 先去重导致超长检查漏报（静默丢弃而非报 issue）。建议：在 normalize 前对原始条目先做长度检查，或接受现状（与 origin 行为差异极小）。

除上述 1 条 [L] 外，全量审查无新发现。

## Round 55（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：

- db/migration.rs：v42 迁移 pragma 幂等守卫 + 直插 NULL 语义 + 幂等重跑测试（rewind 版本戳验证 skip 分支）——正确，origin 0009-server-tags.sql 语义对齐。✓
- models/server.rs：`tags: Option<Vec<String>>`（skip_serializing_if None）、`normalize_tags`（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin `normalizeServerTags` 逐语义对齐（含 UTF-16 长度语义注释）；serde 往返测试覆盖。✓
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写入 `tags_normalized_json`（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加 `COALESCE(tags,'[]')` LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON → warn + untagged，不炸整表）——origin readStoredServerTags 精神等价。✓
- services/fts_service.rs：Servers 白名单加 tags；核实 rebuild_one 拼接原始 JSON 列与写路径空格拼接经 tokenizer（括号/引号为 separator）产生相同 token——一致性成立，非敏感列。✓
- services/openapi_schema.rs：`from_openapi_schema` 与 origin #1482 `fromOpenApiSchema` 逐分支对齐（nullable 恒剥离、string type 才转换、properties/items/additionalProperties/not/allOf/anyOf/oneOf 递归、example/default/enum 不改写、非对象透传）；深度帽 128 为合理 Rust 化偏离（JS RangeError 可捕获 vs Rust abort）；normalize_spec_nullable 的 example/examples/default/enum/const 跳过列表防 schema 形数据改写；测试含深嵌套不 abort。✓
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃 + warn，lenient 偏离有注释说明且 DB 不变量由 create() 兜底）。✓
- services/rmcp_bridge.rs：本轮 diff 未触及该文件（任务清单列入但无改动）。—
- commands/servers.rs：`server_matches_tag`（空 key 全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数且在 total 计数与分页之前过滤、hay 含 tags、`to_connection_relevant` 剥离 tags（与 origin comparable() 解构 tags 一致）——编辑标签不触发重连。✓
- commands/config.rs：copy/export 两处补 `"tags": server.tags`（None→null，导入侧 Option 反序列化接受 null，往返成立）。✓
- mcp/openapi_transport.rs：connect 时 normalize_spec_nullable 预规范化 spec + list_tools 输出前 from_openapi_schema（幂等，二次应用无副作用）——广告与调用时校验一致，桌面特有补充合理。✓
- rag/service.rs：builtin_server_info 补 `tags: None`（结构体新字段编译补齐）。✓
- utils/serverTags.ts（新）：与 origin 逐字节一致（仅多镜像注释）。✓
- components/ui/TagInput.tsx（新）：与 origin 逐字节一致（仅多镜像注释）；IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur 提交均对齐。✓
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——与 origin 同构。✓
- utils/serverFormPayload.ts：`tags: normalizeTags(formData.tags)`（空数组→Rust 归一 None→NULL）。✓
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝（JS .length=UTF-16 与 Rust encode_utf16 一致）、空列表不写。✓
- utils/tauriClient.ts：servers/search 映射补 `tag: b?.tag ?? ''`（command 必填参数不缺省）。✓
- types/index.ts：ServerConfig.tags?/ServerFormData.tags?。✓
- ServerForm.tsx：TagInput 集成 + 初始 normalizeTags + 建议来自 allServers。✓
- ServerCard.tsx：标签展示（hub-tag 类存在）。✓
- JSONImportForm.tsx：预览 tags。✓
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true/未登录置 false），经 useServerData 透传至 ServersPage——管道核实。✓
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索路径透传 tag。✓
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✓
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致，CSS 类已存在。✓
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六语言齐全（grep 计数验证）。✓
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ Cargo.lock 同步。✓
- doc/upgrade/26.11.15.md：四镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✓
- AGENTS.md §4.4：基线 874b72a、台账追加、验证数据记录完整。✓

验证：本轮实跑 vitest（serverTags/serverFilters/serverTagsImport 3 文件 32 测试全过）+ cargo test --lib tag 过滤（9 passed，含 v42 迁移与 normalize_tags）。

新发现：
- [L] src-tauri/src/models/server.rs:268（normalize_tags）——空白折叠用 Rust `split_whitespace`（Unicode White_Space 属性），前端 JS `replace(/\s+/g,' ')` 额外折叠 \ufeff（BOM）等少数码点；含 BOM 的标签两层归一结果可能不一致（Rust 保留 \ufeff，前端剥除）。实际触发概率极低（需标签内嵌 BOM）。建议：如追求严格跨层一致，可在 Rust 侧 trim 前先剥除 \ufeff；不修不影响正确性（Rust 侧为最终事实源）。
- 其余无新发现：全量审查未发现新的 [H]/[M] 问题；origin parity（#1507/#1482/#1492/#1504）逐语义核实通过，serde 往返、i18n 键完整、FTS 读写一致性、连接相关性剥离均成立。

## Round 56（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + origin 对照 + 测试运行）：

- src-tauri/src/db/migration.rs：v42 servers.tags TEXT 列，pragma 幂等守卫 + 重跑测试（rewind 版本戳验证 skip 分支）。✅ 正确、幂等、与 origin 0009-server-tags.sql 对齐。
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if none）+ normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64 与 origin JS String.length 语义一致/空→None）+ 4 个单测。serde 往返验证。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加 COALESCE(tags,'[]') LIKE、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags。本轮核实 tantivy tokenizer 将 `[`/`"`/`,` 视为 separator——JSON 列文本与写路径空格拼接产生相同 token，注释声明成立；rebuild_all 每启动全量重建自愈。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 时转数组、递归键集合一致、example/default/enum 不改写）；双深度帽 128 防 Rust 栈溢出 abort（origin JS RangeError 可捕获，Rust 不可——帽是必要适配）。44 测试全过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组 tags，server 不失败）；create() 内再规范化兜底。与 origin throw 语义的差异已在注释中声明为有意宽松。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验一致性）+ list_tools 输出前 from_openapi_schema（origin #1482 客户端侧应用点镜像）。✅
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（tauriClient 恒传，无旧调用方断裂）、server_matches_tag 大小写不敏感精确匹配、haystack 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连）。3 测试过。✅
- src-tauri/src/commands/config.rs：copy/export_settings 导出 tags。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行对照一致（另加 shouldClearTagFilter 供桌面 tag 失效自动清除，origin ServersPage 内联同逻辑）。✅
- frontend/src/utils/serverFilters.ts：tag 参数 + haystack 含 tags，selectServerPage 透传。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)——空数组→[]→Rust 归一 None，清空标签可落库。✅
- frontend/src/utils/jsonImport.ts：tags 进 KNOWN_KEYS；非数组/非字符串拒绝、超长拒绝（UTF-16 length 与 Rust 一致）、空归一省略。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、blur 提交、datalist 建议、maxLength=64。与 origin 镜像一致。✅
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 建议 from getServerTagOptions(allServers)。✅
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 防御）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功拉取置 true、未登录置 false），供 tag 失效清除门控。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、后端搜索透传 tagFilter、tag 失效自动清除 effect；与 origin 结构一致，桌面适配（typeFilteredServers + 后端分页路径）合理。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致；hub-icon-btn 类在 index.css:189 已存在。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六文件齐全。✅
- 版本四源 26.11.15（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）+ doc/upgrade/26.11.15.md + AGENTS.md §4.4 台账与第三十轮记录。✅

验证：cargo test --lib tag 9 passed；cargo test --lib openapi_schema 44 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：全量审查无新发现（无 [H]/[M]/[L]）。

## Round 57（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/源文件 + origin 对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42、apply_migration 分派、migrate_v42 pragma 幂等守卫 + 重跑测试（rewind 版本戳验证 skip 分支、列数据保留断言）。✅ 与 origin 0009-server-tags.sql 对齐。
- src-tauri/src/models/server.rs：tags 字段（default/skip_serializing_if none）+ normalize_tags（trim/split_whitespace 折叠/大小写去重/UTF-16 长度≤64/空→None）+ 4 单测含 serde 往返。✅（BOM 折叠差异为 Round 55 已记录 [L]，本轮确认仍在，维持不修。）
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源写列+FTS、like_search COALESCE(tags,'[]') LIKE 第三绑定参数齐全、map_row 坏 JSON 告警降级 untagged 不炸整表、测试构造体补 tags: None。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags；本轮独立验证 tantivy 默认 tokenizer 将 `[`/`"`/`,` 视为分隔符，JSON 列文本与空格拼接 token 等价，rebuild_all 自愈。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对照（nullable 恒剥离、仅 string type 转数组、null→["null"]、递归键集合一致、example/default/enum 不改写）；双深度帽 128（Rust 栈溢出 abort 不可捕获，帽为必要适配）；normalize_spec_nullable 跳过 example/examples/default/enum/const。44 测试全过（本轮实跑）。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组 tags，server 不失败）；create() 内再规范化兜底；与 origin throw 语义差异已在注释声明为有意宽松。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验一致性）+ list_tools 输出前 from_openapi_schema（二次应用幂等：nullable 已被 spec 预规范化剥除）。✅
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（tauriClient 恒传默认 ''，无旧调用方断裂）、server_matches_tag 大小写不敏感精确匹配/空键全匹配/untagged 不匹配、haystack 含 tags、to_connection_relevant 剥离 tags（与 origin mcpService.ts:2884 comparable() 剥 tags 逐语义一致）。3 测试过。✅
- src-tauri/src/commands/config.rs：copy/export_settings 导出 tags（None 序列化为 null，导入侧 serde Option 容忍）。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行 diff 一致（仅多 shouldClearTagFilter 等 origin 同名文件亦有的导出，实际逐函数对照无差异）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数、serverHasTag 精确匹配、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空数组→Rust 归一 None，清空可落库。✅
- frontend/src/utils/jsonImport.ts：tags 进 KNOWN_KEYS；非数组/非字符串拒绝、超长拒绝（UTF-16 length 与 Rust 一致）、空归一省略。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin TagInput.tsx 逐行 diff 仅差一行注释；Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、blur 提交、datalist、maxLength=64。✅
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 建议 from getServerTagOptions(allServers)（经 useServerContext）。✅
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 防御、hub-tag 类 index.css:110 存在）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true/未登录置 false）并透出。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（桌面 typeFilter 语境的合理适配，origin 用 allServers）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索路径透传 tag、依赖数组齐全。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致；两个 CSS 类均在 index.css 存在。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六文件齐全（grep 计数 8/文件验证）；en 与 origin 逐字一致。
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock 同步。✅
- doc/upgrade/26.11.15.md：四镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账逐条一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加、验证数据记录完整。✅

验证：本轮实跑 vitest（serverTags/serverFilters/serverTagsImport 3 文件 32 测试全过）+ cargo test --lib tag（9 passed）+ cargo test --lib openapi_schema（44 passed）。

新发现：
- [L] locales/es.json:145、fr.json:164、zh.json:164 —— tagsPlaceholder/removeTag/tagFilter/allTags 译文与 origin 用词有微小偏差（es 用 "Enter" 而 origin 用 "Intro"；fr 用 "étiquette" 而 origin 用 "tag"；zh tagsPlaceholder 多"添加"二字）。键完整、语义正确，属措辞风格差异非缺陷；如追求逐字 parity 可对齐 origin 措辞，不修不影响功能。
- 其余无新发现：全量审查未发现新的 [H]/[M] 问题；origin parity（#1507/#1482/#1492/#1504）逐语义核实通过，serde 往返、i18n 键完整、FTS 读写一致性、连接相关性剥离、深度帽边界均成立。

## Round 58（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/源文件 + origin 逐文件对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、apply_migration 分派、migrate_v42 pragma 幂等守卫；测试含 rewind 版本戳验证 skip 分支 + 列数据保留断言。✅ 与 origin 0009-server-tags.sql 对齐。
- src-tauri/src/models/server.rs：tags 字段（default/skip_serializing_if）+ normalize_tags（trim/split_whitespace 折叠/大小写去重/UTF-16 ≤64/空→None）+ 4 单测含 serde 往返。✅ 与 origin normalizeServerTags 逐语义一致（BOM 折叠差异维持 Round 55 [L] 不修）。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（列写 + FTS 文本同源）、like_search 第三绑定参数齐全、map_row 坏 JSON 告警降级 untagged、测试构造体补 tags: None。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags；JSON 列文本与空格拼接 token 等价，rebuild_all 自愈。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable 恒剥离、仅 string type 转数组、null→["null"]、递归键集合一致、example/default/enum 不改写、非对象透传）；双深度帽 128；normalize_spec_nullable 跳过 example/examples/default/enum/const。44 测试实跑全过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组 tags）；create() 内再规范化兜底；宽松语义注释声明。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools 输出前 from_openapi_schema（二次应用幂等）。✅
- src-tauri/src/commands/servers.rs：search_servers tag 参数、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、haystack 含 tags、to_connection_relevant 剥离 tags（与 origin mcpService.ts:2884 comparable() 剥 tags 一致）。3 测试过。✅
- src-tauri/src/commands/config.rs：copy/export_settings 导出 tags（None→null，导入侧 Option 容忍）。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行 diff 仅差两行注释。✅
- frontend/src/utils/serverFilters.ts：与 origin 逐行 diff 完全一致（0 差异）。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 同行一致。✅
- frontend/src/utils/jsonImport.ts：tags 进 KNOWN_KEYS；非数组/非字符串拒绝、超长拒绝（normalize 后检查，与 origin 顺序一致）、空归一省略。✅（null 容忍差异见新发现 [L]）
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''，旧调用方无断裂。✅
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差注释；Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、blur 提交、datalist、maxLength=64。✅
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 建议 getServerTagOptions(allServers)，与 origin 结构一致。✅
- frontend/src/components/ServerCard.tsx：标签展示块与 origin ServerCard.tsx:636-644 逐字一致。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 置位/复位点与 origin（129/162 行）一致并透出。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（桌面 typeFilter 语境的合理适配，origin 用 allServers）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag、依赖数组齐全。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- locales 六语言：五键 + searchPlaceholder 齐全（grep 逐文件验证）；en 与 origin 逐字一致；es/fr/zh 措辞偏差维持 Round 57 [L]。
- 版本四源 26.11.15 + 两 lock 同步；doc/upgrade/26.11.15.md 四镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账逐条一致；README 为桌面功能文档更新，与本轮同步无冲突。✅

验证：本轮实跑 cargo test --lib tag（9 passed）、cargo test --lib openapi_schema（44 passed）、vitest serverTags/serverFilters/serverTagsImport（32 passed）。

新发现：
- [L] src-tauri/src/services/server_service.rs:749-760 —— map_row 读 tags 仅做 JSON 解析防御，不做逐条长度校验；origin readStoredServerTags（serverConfigPersistence.ts:83-103）会过滤超长条目并告警。写路径已强制 ≤64，仅手工改库可触发超长残留，影响仅为展示/搜索多一个超长标签。建议：如追求逐字 parity 可在 map_row 加长度过滤，不修不影响功能。
- [L] frontend/src/utils/jsonImport.ts:188 —— 桌面用 `config.tags != null`（null 静默跳过），origin 用 `config.tags !== undefined`（null 报 issue 拒绝导入）。仅影响导入 JSON 显式写 `"tags": null` 的边缘输入，桌面更宽松。建议：如追求 parity 改为 `!== undefined`，不修不影响正常导入。
- 其余无新发现：全量审查未发现新的 [H]/[M] 问题；origin parity（#1507/#1482/#1492/#1504）逐语义核实通过，serde 往返、i18n 键完整、FTS 读写一致性、连接相关性剥离、深度帽边界均成立。

## Round 59（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/源文件 + origin 逐文件对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42、apply_migration 分派 42 分支、migrate_v42 pragma_table_info 幂等守卫 + ALTER TABLE servers ADD COLUMN tags TEXT；测试含 rewind 版本戳验证 skip 分支 + 列数据保留断言。✅ 与 origin 0009-server-tags.sql 对齐。
- src-tauri/src/models/server.rs：tags 字段（default/skip_serializing_if none）+ SERVER_TAG_MAX_LENGTH=64 + normalize_tags（trim/split_whitespace 折叠/大小写去重/UTF-16 长度≤64/空→None）+ 4 单测含 serde 往返（None 序列化省略键）。✅ 与 origin normalizeServerTags 逐语义一致（BOM 折叠差异维持 Round 55 [L] 不修）。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags（list_all_enabled/list_all/search_configs 两分支/get_by_name/like_search）、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search COALESCE(tags,'[]') LIKE 第三绑定参数齐全、map_row 坏 JSON 告警降级 untagged 不炸整表、测试构造体补 tags: None。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 白名单加 tags；JSON 列文本经 tantivy 默认分词器与写路径空格拼接 token 等价，rebuild_all 自愈。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable 恒剥离、仅 string type 且 nullable===true 转数组、type:"null"→["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 集合一致、example/default/enum 不改写、非对象透传）；双深度帽 128（Rust 栈溢出 abort 不可捕获，必要适配）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schema/schemas/definitions 节点转换。44 测试实跑全过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（serde 层非数组失败同其他字段；数组内非法条目告警丢弃整组 tags，server 不失败）；create() 内再规范化兜底；宽松语义注释声明。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（二次应用幂等）。✅
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（tauriClient 恒传默认 ''，唯一调用方无断裂）、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配非空键）、haystack 含 tags join、tag 过滤在分页前、to_connection_relevant 剥离列表加 "tags"（与 origin mcpService.ts:2884 comparable() 剥 tags 逐语义一致，编辑标签不触发重连）。3 测试过。✅
- src-tauri/src/commands/config.rs：get_server_config_for_copy/export_settings 导出 tags（None→null，导入侧 serde Option 容忍）。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/services/rmcp_bridge.rs：本轮确认无改动（任务清单列出但 diff 为空，无需检查项）。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 同名文件逐函数对照一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 ''，旧调用方无断裂）、serverHasTag 精确匹配、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空数组→Rust 归一 None，清空标签可落库。✅
- frontend/src/utils/jsonImport.ts：tags 进 KNOWN_KEYS；非数组/非字符串拒绝、超长拒绝（normalize 后检查，与 origin 顺序一致）、空归一省略。✅（null 容忍差异维持 Round 58 [L] 不修）
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行对照仅差注释；Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、blur 提交、datalist 建议、maxLength=64、remove 用值过滤（重复标签场景由 normalizeTags 去重保证安全）。✅
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 建议 getServerTagOptions(allServers)（经 useServerContext），初始 tags normalizeTags。✅
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 防御、hub-tag 类）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags（length>0 守卫）。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true/未登录置 false）并透出，与 origin 置位点一致。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（桌面 typeFilter 语境的合理适配，origin 用 allServers）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索路径透传 tag + 依赖数组补 tagFilter、客户端路径 selectServerPage 透传。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六文件齐全（本轮逐文件读 diff 验证）；es/fr/zh 措辞偏差维持 Round 57 [L]。
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock 同步。✅
- doc/upgrade/26.11.15.md：四镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账逐条一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录与验证数据完整。✅
- README.md：桌面功能文档更新（智能路由/决策/本地模型），与基线同步无冲突。✅

验证：本轮实跑 cargo test --lib tag（9 passed）、cargo test --lib openapi_schema（44 passed）、vitest serverTags/serverFilters/serverTagsImport（32 passed）。

新发现：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）逐语义核实通过，serde 往返、i18n 键完整、FTS 读写一致性、连接相关性剥离、深度帽边界均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 长度过滤、jsonImport null 容忍）维持不修。

## Round 60（2026-11-21，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/源文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 逐文件对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42、apply_migration 42 分派、migrate_v42 pragma_table_info 幂等守卫 + ALTER TABLE servers ADD COLUMN tags TEXT；测试含 rewind 版本戳验证 skip 分支 + 列数据保留断言。✅ 与 origin docs/migrations/0009-server-tags.sql 对齐。
- src-tauri/src/models/server.rs：tags 字段（default/skip_serializing_if none）+ SERVER_TAG_MAX_LENGTH=64 + normalize_tags（trim/split_whitespace 折叠/大小写去重/UTF-16 长度≤64/空→None）+ 4 单测含 serde 往返（None 序列化省略键）。✅ 与 origin normalizeServerTags 逐语义一致（BOM 折叠差异维持历史 [L]）。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags（list_all_enabled/list_all/search_configs 两分支/get_by_name/like_search）、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search COALESCE(tags,'[]') LIKE 第三绑定参数齐全、map_row 坏 JSON 告警降级 untagged 不炸整表、测试构造体补 tags: None。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 白名单加 tags；JSON 列文本经 tantivy 默认分词器与写路径空格拼接 token 等价，rebuild_all 自愈。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable 恒剥离、仅 string type 且 nullable===true 转数组、type:"null"→["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 集合一致、example/default/enum 不改写、非对象透传）；双深度帽 128（Rust 栈溢出 abort 不可捕获，必要适配）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schema/schemas/definitions 节点转换。44 测试实跑全过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（serde 层非数组失败同其他字段；数组内非法条目告警丢弃整组 tags，server 不失败）；create() 内再规范化兜底；宽松语义注释声明。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（二次应用幂等）。✅
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（tauriClient 恒传默认 ''，唯一调用方无断裂）、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配非空键）、haystack 含 tags join、tag 过滤在分页前、to_connection_relevant 剥离列表加 "tags"（origin 用 CONNECTION_RELEVANT_CONFIG_FIELDS 白名单 pick，tags 天然不在列——黑名单加条目与白名单省略语义等价，编辑标签不触发重连）。3 测试过。✅
- src-tauri/src/commands/config.rs：get_server_config_for_copy/export_settings 导出 tags（None→null，导入侧 serde Option 容忍）。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/services/rmcp_bridge.rs：确认无改动（diff 为空；cargo test 全量编译通过证明无遗漏构造体字段）。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 同名文件逐函数对照一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 ''，旧调用方无断裂）、serverHasTag 精确匹配、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空数组→Rust 归一 None，清空标签可落库。✅
- frontend/src/utils/jsonImport.ts：tags 进 KNOWN_KEYS；非数组/非字符串拒绝、超长拒绝（normalize 后检查，与 origin 顺序一致）、空归一省略。✅（null 容忍差异维持历史 [L]）
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差一行注释；Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、blur 提交、datalist 建议、maxLength=64、remove 用值过滤（normalizeTags 去重保证重复标签场景安全）。✅
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 建议 getServerTagOptions(allServers)（经 useServerContext），初始 tags normalizeTags。✅
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 防御、hub-tag 类、key=tag 安全因 normalizeTags 去重）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags（length>0 守卫）。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true/未登录置 false）并透出，与 origin 置位点一致。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（桌面 typeFilter 语境的合理适配，origin 用 allServers）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索路径透传 tag + 依赖数组补 tagFilter、客户端路径 selectServerPage 透传。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六文件齐全（本轮逐文件 grep diff 验证）；es/fr/zh 措辞偏差维持历史 [L]。
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock 同步（本轮 grep 验证）。✅
- doc/upgrade/26.11.15.md：四镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账逐条一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录与验证数据完整。✅
- README.md：桌面功能文档更新（智能路由/决策/本地模型），与本轮同步无冲突。✅

验证：本轮实跑 cargo test --lib tag（9 passed）、cargo test --lib openapi_schema（44 passed）、vitest serverTags/serverFilters/serverTagsImport（32 passed）。

新发现：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）逐语义核实通过（含本轮新核实的 connectionRelevantConfig 白名单 vs 黑名单等价性），serde 往返、i18n 键完整、FTS 读写一致性、连接相关性剥离、深度帽边界均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 长度过滤、jsonImport null 容忍）维持不修。

## Round 61（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + 关键上下文 + origin 3edd3ba/6f9b1ca 对照 + 测试实跑验证）：

- src-tauri/src/db/migration.rs：v42 迁移 pragma 幂等守卫 + 直插/回读/重跑测试；TARGET_VERSION 41→42、apply_migration 分发表补齐。✅ 无问题。
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试覆盖。✅。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加 tags LIKE 第三绑定参数（占位符数核对一致）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（否则 rebuild 抹标签）。✅。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable+string type→[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）；双深度帽 128 防 native 栈溢出（origin JS RangeError 可捕获，Rust abort，加帽合理）；normalize_spec_nullable 跳过 example/examples/default/enum/const。55 个 openapi 测试实跑通过。✅。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组 tags，DB 不变式由 create() 再兜底），与注释声明的宽松策略一致。✅。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers 新增 tag 参数（分页前过滤、hay 计数含 tags）、to_connection_relevant 剥离 tags（与 origin comparable() 去 tags 等价，已核实 origin CONNECTION_RELEVANT_CONFIG_FIELDS 本就不含 tags）。3 个 tag_filter 测试实跑通过。✅。
- src-tauri/src/commands/config.rs：get_server_config_for_copy 与 export_settings 均补 tags。✅。
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（幂等双保险，广告与调用时校验一致）。✅。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（结构体新字段全量初始化）。✅。
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行等价（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags；默认参数向后兼容旧调用。✅。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 端归一 None→NULL，往返正确）。✅。
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝（JS .length=UTF-16 与 Rust encode_utf16 一致）、空归一不写。KNOWN_KEYS 补 tags。✅。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）；search_servers 响应映射不变仍正确。✅。
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 等价（Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、onBlur 提交、datalist、maxLength=64）。重复提交无 onChange 但清 draft，行为正确。✅。
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput 编辑 + 建议（getServerTagOptions(allServers)）。✅。
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 防御非数组）。✅。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。✅。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false），供 tag 失效自动清除门控。✅。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集+选中保留）、后端搜索透传 tag、shouldClearTagFilter 自动清除；与 origin 差异（typeFilteredServers vs allServers）为桌面 typeFilter 语义的合理适配。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 #1504 镜像，ActivityPage 分支提前等价）。✅。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 #1492 镜像）。✅。
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言键全部齐备（逐一 grep 核实）。✅。
- 版本四源 26.11.15（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）+ 两处 lock。✅。
- doc/upgrade/26.11.15.md：四项镜像 + 17 项不镜像裁定 + 升级说明，与 AGENTS.md §4.4 第三十轮记录一致。✅。
- AGENTS.md：基线 874b72a、台账追加 17 项、验证数据（cargo 469/tsc 0/vitest 229）。✅。
- README.md：功能描述扩充（智能路由/决策/本地模型），与代码现状相符。✅。
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：实跑 32 passed；cargo test tag 9 passed、openapi 55 passed。

新发现列表：全量审查无新发现（本轮未发现 [H]/[M]/[L] 级新问题；两条不计为问题的观察：① map_row 防御读不重规范化 DB 中的 tags，手改 DB 出现仅大小写不同的两个标签时 ServerCard/TagInput 的 React key 理论上可撞——origin 同行为，且正常写路径已保证大小写去重；② normalize_spec_nullable 的 "schemas"/"definitions" 注册表键在文档任意深度生效，极端自造数据载荷可能被改写 nullable——example/examples/default/enum/const 已豁免，实际 spec 无此形态）。

## Round 62（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 diff hunk + 新文件全文 + origin 3edd3ba/6f9b1ca 逐段对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42、分发表补 42、v42 pragma 幂等守卫（列存在则跳过 ALTER）；测试覆盖直插/回读/回退版本重跑幂等。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if None）、normalize_tags（trim/空白折叠/UTF-16 ≤64/大小写去重/空→None，Err 语义与 origin normalizeServerTags throw 对齐）；serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 第三绑定参数与占位符核对一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（否则 rebuild 抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type→[T,"null"]/["null"]、递归键集合 properties/items/additionalProperties/not/allOf/anyOf/oneOf 完全一致、example/default/enum 不在递归集故不改写）；双深度帽 128（Rust 栈溢出 abort，加帽合理）；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键改写 + "schemas"/"definitions" 注册表处理。44 测试实跑通过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥离 tags（与 origin comparable() 去 tags 等价，本轮重读 origin connectionRelevantConfig/mcpService 核实）。3 测试实跑通过。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（幂等双保险）。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版本 diff 逐行比对，仅注释头差异，逻辑完全一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin diff 逐行比对，仅注释头差异；IME/Backspace/datalist/maxLength 行为一致。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝（JS .length 与 Rust encode_utf16 一致）、空归一不写。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 置位/复位并透出。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传。与 origin ServersPage diff 逐段对照通过。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一 grep 验证齐备。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充（智能路由/决策/本地模型），与代码现状相符，无冲突。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：实跑 32 passed；cargo tag 9 passed、openapi_schema 44 passed。

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核（含 serverTags.ts/TagInput.tsx 逐行 diff、fromOpenApiSchema 递归键集合、comparable() 去 tags、normalizeServerTags throw 语义）全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、jsonImport null 容忍）维持不修。

## Round 63（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 diff hunk + 新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等（实跑通过）。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/空白折叠/UTF-16 ≤64/大小写去重/空→None，Err 语义与 origin normalizeServerTags throw 对齐——本轮重读 origin serverConfigPersistence.ts 核实）；serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 第三绑定参数与占位符核对一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged，与 origin readStoredServerTags 语义等价）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（否则 rebuild 抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type→[T,"null"]/["null"]、递归键集合 properties/items/additionalProperties/not/allOf/anyOf/oneOf 完全一致、example/default/enum 不在递归集故不改写）；双深度帽 128；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理。44 测试实跑通过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥离 tags（本轮重读 origin connectionRelevantConfig.ts comparable() 核实）。3 测试实跑通过。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（对应 origin openapi.ts inputSchema 包 fromOpenApiSchema，幂等双保险）。✅
- src-tauri/src/services/rmcp_bridge.rs：无 diff（任务清单提及但本轮改动集不含）；其 get_info 用 rmcp ServerConfig::new，与本地 ServerConfig 模型无关，无需 tags 改动。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版本逐行 diff，仅注释头差异，逻辑完全一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff，仅注释头差异；IME/Backspace/datalist/maxLength 行为一致。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝（JS .length 与 Rust encode_utf16 一致）、空归一不写、null 容忍（config.tags != null 守卫，export 往返闭环）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false）。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传；searchPlaceholder 已用 server.searchPlaceholder（origin 同 commit 的 market→server 键切换桌面早已就位）。与 origin ServersPage diff 逐段对照通过。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行对照一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 逐行对照一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充（智能路由/决策/本地模型），与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：实跑 32 passed；cargo test tag 9 passed、openapi_schema 44 passed（本轮实跑验证）。

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核（serverTags.ts/TagInput.tsx 逐行 diff、fromOpenApiSchema 递归键集合与 nullable 恒剥离、comparable() 去 tags、normalizeServerTags throw 语义、openapi.ts inputSchema 包裹点）全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效）维持不修。

## Round 64（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 diff hunk + 新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等（本轮实跑 1 passed）。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64/大小写去重/空→None，Err 语义与 origin normalizeServerTags throw 对齐——本轮重读 origin serverConfigPersistence.ts:48-79 核实）；serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 第三绑定参数与占位符核对一致（3 bind / 3 ?）、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged，与 origin readStoredServerTags 语义等价——本轮重读 origin:83-103 核实）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（JSON 列分词后与空格拼接同 token，rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema（openApiSchema.ts）逐语义对齐——本轮重读 origin 源码核实：nullable 恒剥离、string type→[T,"null"]/["null"]、递归键集合 properties/items/additionalProperties/not/allOf/anyOf/oneOf 完全一致、example/default/enum 不在递归集故不改写；双深度帽 128（origin JS 无帽但 RangeError 可捕获，Rust 加帽防 abort，合理增强）；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理。44 测试实跑通过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致（origin settingsSync 同为宽松）。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant 剥离 tags（本轮重读 origin connectionRelevantConfig.ts comparable() 核实等价）。3 测试实跑通过。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（本轮重读 origin 6f9b1ca openapi.ts inputSchema 包 fromOpenApiSchema 核实，幂等双保险）。✅
- src-tauri/src/services/rmcp_bridge.rs：无 diff，无需 tags 改动（rmcp ServerConfig 与本地模型无关）。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版本逐行 diff，仅注释头差异，逻辑完全一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff，仅注释头差异；IME/Backspace/datalist/maxLength 行为一致。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags，与 origin diff 一致。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝、空归一不写；null 容忍（config.tags != null 守卫，origin 用 !== undefined——桌面 export 产出 "tags": null，此为必要的桌面适配，往返闭环）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议，与 origin diff 逐行一致。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示，与 origin 一致。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags，与 origin 一致。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false），与 origin 一致。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传。与 origin ServersPage diff 逐段对照通过。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行对照一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 逐行对照一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充（智能路由/决策/本地模型），与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：实跑 32 passed；cargo test tag 9 passed、openapi_schema 44 passed、v42 1 passed（本轮实跑验证）。

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核（serverTags.ts/TagInput.tsx 逐行 diff、fromOpenApiSchema 递归键集合与 nullable 恒剥离、comparable() 去 tags、normalizeServerTags throw 语义、openapi.ts inputSchema 包裹点）全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效）维持不修。

## Round 65（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 diff hunk + 新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等（本轮实跑 1 passed）。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64/大小写去重/空→None，Err 语义与 origin normalizeServerTags throw 对齐——本轮重读 origin serverConfigPersistence.ts:48-79 核实）；serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 第三绑定参数与占位符核对一致（3 bind / 3 ?）、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged，与 origin readStoredServerTags 语义等价——本轮重读 origin:83-103 核实）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（JSON 列分词后与空格拼接同 token，rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema（openApiSchema.ts）逐语义对齐——本轮重读 origin 源码核实：nullable 恒剥离、string type→[T,"null"]/["null"]、递归键集合 properties/items/additionalProperties/not/allOf/anyOf/oneOf 完全一致、example/default/enum 不在递归集故不改写；双深度帽 128（origin JS 无帽但 RangeError 可捕获，Rust 加帽防 abort，合理增强）；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理。44 测试实跑通过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致（origin settingsSync 同为宽松）。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant 剥离 tags（本轮重读 origin connectionRelevantConfig.ts comparable() 核实等价——origin 用 Pick 白名单不含 tags，桌面用 serialize-then-strip 移除表含 tags，效果一致）。3 测试实跑通过。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（本轮重读 origin 6f9b1ca openapi.ts inputSchema 包 fromOpenApiSchema 核实，幂等双保险）。✅
- src-tauri/src/services/rmcp_bridge.rs：无 diff，无需 tags 改动（rmcp ServerConfig 与本地模型无关）。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版本逐行 diff，仅注释头差异，逻辑完全一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff，仅注释头差异；IME/Backspace/datalist/maxLength 行为一致。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags，与 origin diff 一致。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝、空归一不写；null 容忍（config.tags != null 守卫，origin 用 !== undefined——桌面 export 产出 "tags": null，此为必要的桌面适配，往返闭环）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议，与 origin diff 逐行一致。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示，与 origin 一致。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags，与 origin 一致。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false），与 origin 一致。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传。与 origin ServersPage diff 逐段对照通过。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行对照一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 逐行对照一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充（智能路由/决策/本地模型），与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：实跑 32 passed；cargo test tag 9 passed、openapi_schema 44 passed、v42 1 passed（本轮实跑验证）。

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核（serverTags.ts/TagInput.tsx 逐行 diff、fromOpenApiSchema 递归键集合与 nullable 恒剥离、comparable() 去 tags、normalizeServerTags throw 语义、openapi.ts inputSchema 包裹点）全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效）维持不修。

## Round 66（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 39 文件 diff hunk + 8 个新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等（本轮实跑 1 passed）。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64 与 origin JS String.length 语义对齐/大小写去重保首现/空→None，Err 语义与 origin normalizeServerTags throw 对齐——本轮重读 origin serverConfigPersistence.ts:48-79 核实）；serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 3 占位符/3 bind 核对一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged，与 origin readStoredServerTags 语义等价——本轮重读 origin:83-103 核实）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（JSON 列分词后与空格拼接同 token，rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema（openApiSchema.ts）逐语义对齐——本轮重读 origin 源码核实：nullable 恒剥离、string type→[T,"null"]/["null"]、递归键集合 properties/items/additionalProperties/not/allOf/anyOf/oneOf 完全一致、example/default/enum 不在递归集故不改写；双深度帽 128（origin JS RangeError 可捕获，Rust 加帽防 abort，合理增强）；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理。44 测试实跑通过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant 剥离 tags（本轮重读 origin connectionRelevantConfig.ts comparable() Pick 白名单核实等价）。3 测试实跑通过。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（本轮重读 origin 6f9b1ca openapi.ts inputSchema 包 fromOpenApiSchema 核实，幂等双保险）。✅
- src-tauri/src/services/rmcp_bridge.rs：无 diff；其 ServerConfig 为 rmcp::model 类型，与本地模型无关，无需 tags 改动（本轮核实 get_info 构造）。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版本逐行 diff（去注释后仅空行差异），逻辑完全一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff（去注释后仅空行差异）；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit 行为一致。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags，与 origin diff 一致。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝、空归一不写；null 容忍（config.tags != null 守卫，origin 用 !== undefined——桌面 export 产出 "tags": null，此为必要的桌面适配，往返闭环）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议，与 origin diff 逐行一致。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示，与 origin 一致。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags，与 origin 一致。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false），与 origin 一致。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传。与 origin ServersPage diff 逐段对照通过。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行对照一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 逐行对照一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充（智能路由/决策/本地模型），与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：实跑 32 passed；cargo test tag 9 passed、openapi_schema 44 passed、cargo check 0 错、tsc 0 错（本轮实跑验证）。

新发现列表：
- [L] src-tauri/src/services/openapi_schema.rs（normalize_spec_nullable_depth 跳过键分支）：spec 预规范化遍历中，字面名为 "example"/"examples"/"default"/"enum"/"const" 的**属性键**（如 properties 下名为 "example" 的参数）会被整支跳过，其内部 nullable 不被预规范化——调用时校验仍按原始 spec 拒绝 null。影响极小：list_tools 输出仍经 from_openapi_schema 正确转换（广告侧一致），且与已记录的历史 [L]（注册表键任意深度生效）同族、同属"数据 vs schema 键名歧义"的既定取舍。建议：维持不修，或在跳过分支对 Object 值额外做一次 from_openapi_schema_depth（代价：可能误改数据内 schema 形键）。
- 其余全量审查无新发现（无 [H]/[M]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效）维持不修。

## Round 67（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 39 文件 diff hunk + 8 个新文件全文 + origin 3edd3ba/6f9b1ca 源码逐段对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等（本轮实跑通过）。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64 对齐 origin JS String.length/大小写去重保首现/空→None）；serde 往返测试核实。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 3 占位符/3 bind 一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对照（本轮重读 origin 源码）：nullable 恒剥离、string type→[T,"null"]/["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 完全一致、example/default/enum 不在递归集；双深度帽 128 为合理增强（Rust 栈溢出 abort 不可捕获）；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理。测试实跑通过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（本轮 grep 核实全仓 ServerConfig 字面构造仅此一处非测试遗漏点；rmcp_bridge 的 ServerConfig 为 rmcp::model 类型，无关）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant 剥离 tags（与 origin comparable() Pick 白名单等价）。测试实跑通过。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（与 origin 6f9b1ca openapi.ts inputSchema 包裹点对齐，幂等双保险）。✅
- frontend/src/utils/serverTags.ts（新）：本轮与 origin 3edd3ba 逐行 diff（去注释/空行后完全一致）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 一致；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝（JS length=UTF-16 与 Rust 一致）、空归一不写；null 容忍（桌面 export 产出 "tags": null 的必要适配，往返闭环）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）；grep 核实无其他 /servers/search 调用方受新必填参数影响。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false）。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传；与 origin 3edd3ba ServersPage diff 逐段对照通过。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：本轮实跑 32 passed；cargo test tag/normalize/v42/from_oapi/spec_normalization 22 passed。

新发现列表：
- [L] src-tauri/src/services/server_service.rs:117（like_search）：tags 降级搜索用 `LOWER(COALESCE(tags, '[]')) LIKE ?`，JSON 语法字符（如 `"`、`[`、`]`）作为搜索词会命中所有已打标服务器（JSON 序列化必含这些字符）。影响极小（仅 FTS 不可用时的降级路径，且 origin 同为子串匹配语义）；建议维持不修，或匹配前把 pattern 中的 JSON 结构字符视为普通文本（现状已如此，问题在列内容侧）——若要修可在 LIKE 前对 tags 列做 token 化视图，代价不值。
- 其余全量审查无新发现（无 [H]/[M]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效、跳过键分支内属性名歧义）维持不修。

## Round 68（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 39 文件 diff hunk + 8 个新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等（本轮实跑通过）。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64 对齐 origin JS String.length/大小写去重保首现/空→None）；本轮与 origin serverConfigPersistence.ts normalizeServerTags 逐语义重核一致；serde 往返测试核实。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 3 占位符/3 bind 一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 本轮重读逐语义对照（nullable 恒剥离、string type→[T,"null"]/["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 完全一致、example/default/enum 不在递归集）；双深度帽 128 为合理增强；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理。测试实跑通过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（grep 核实全仓 ServerConfig 字面构造仅此一处非测试遗漏点）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant 剥离 tags（本轮重读 origin mcpService.ts comparable() 确认其解构剥离 tags，桌面 REMOVE 列表等价）。测试实跑通过。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（与 origin 6f9b1ca openapi.ts:742 inputSchema 包裹点对齐，幂等双保险）。✅
- frontend/src/utils/serverTags.ts（新）：本轮与 origin 3edd3ba 逐行 diff（去注释/空行后完全一致）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 一致；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝（JS length=UTF-16 与 Rust 一致）、空归一不写；null 容忍（桌面 export 产出 "tags": null 的必要适配，往返闭环）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false）。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传；与 origin 3edd3ba ServersPage diff 逐段对照通过。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 逐行一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充（智能路由/决策/本地模型），与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：本轮实跑 32 passed；cargo test tag 9 passed、from_oapi 7 passed、spec_normalization 2 passed、v42 1 passed（本轮实跑验证）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效、跳过键分支内属性名歧义、like_search JSON 结构字符子串命中）维持不修。

## Round 69（2026-11-21，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 39 文件 diff hunk + 8 个新文件全文 + origin 874b72a/3edd3ba/6f9b1ca 源码逐段对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等（本轮实跑 1 passed）。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64 对齐 origin JS String.length/大小写去重保首现/空→None）；本轮与 origin serverConfigPersistence.ts normalizeServerTags+normalizeTagText 逐语义重核一致（含 normalizeTagText 的 \s+→' ' 折叠）；serde 往返测试核实。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 3 占位符/3 bind 一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 本轮重读逐语义对照（nullable 恒剥离、string type→[T,"null"]/["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 完全一致、example/default/enum 不在递归集）；双深度帽 128 为合理增强；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理。测试实跑 7+2 passed。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（grep 核实全仓 ServerConfig 字面构造仅此一处非测试遗漏点）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant 剥离 tags（本轮重读 origin mcpService.ts comparable() 确认其解构剥离 tags，桌面 REMOVE 列表等价）。测试实跑 3 passed。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（与 origin 6f9b1ca openapi.ts:742 inputSchema 包裹点对齐，幂等双保险）。✅
- src-tauri/src/services/rmcp_bridge.rs：本轮 diff 为空（无改动），任务清单所列系误记，无需检查。✅
- frontend/src/utils/serverTags.ts（新）：本轮与 origin 3edd3ba 逐行 diff（去注释/空行后完全一致）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 一致；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝（JS length=UTF-16 与 Rust 一致）、空归一不写；null 容忍（桌面 export 产出 "tags": null 的必要适配，往返闭环）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false）。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传；与 origin 3edd3ba ServersPage diff 逐段对照通过。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 逐行一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：本轮实跑 32 passed；cargo test tag 9 passed、normalize 6 passed、v42 1 passed、from_oapi 7 passed、spec_normalization 2 passed（本轮实跑验证）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效、跳过键分支内属性名歧义、like_search JSON 结构字符子串命中）维持不修。

## Round 70（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 39 文件 diff hunk + 8 个新文件全文 + origin 874b72a/3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64/大小写去重保首现/空→None）；本轮与 origin serverConfigPersistence.ts normalizeServerTags+normalizeTagText 逐语义重核一致；serde 往返测试核实。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 3 占位符/3 bind 一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 本轮重读逐语义对照（nullable 恒剥离、string type→[T,"null"]/["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 完全一致、example/default/enum 不在递归集）；双深度帽 128 为合理增强；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant 剥离 tags（本轮重读 origin mcpService.ts comparable() 确认其解构剥离 tags，桌面 REMOVE 列表等价）。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（与 origin 6f9b1ca openapi.ts inputSchema 包裹点对齐，幂等双保险）。✅
- src-tauri/src/services/rmcp_bridge.rs：本轮 diff 为空（无改动），任务清单所列系误记，无需检查。✅
- frontend/src/utils/serverTags.ts（新）：本轮与 origin 3edd3ba 逐行 diff（完全一致）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 一致；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝、空归一不写；null 容忍（桌面 export 产出 "tags": null 的必要适配，往返闭环；origin 用 !== undefined，桌面 != null 为有意适配）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false）。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传；与 origin 3edd3ba ServersPage diff 逐段对照通过。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 逐行一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充（智能路由/决策/本地模型），与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：本轮实跑 32 passed；cargo test --lib 单线程 469 passed 0 failed（本轮实跑验证；并行跑时 3 个 group/bearer 测试因 SQLite "database is locked" 偶发失败，单线程重跑全过，与本改动集无关）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效、跳过键分支内属性名歧义、like_search JSON 结构字符子串命中）维持不修。

## Round 71（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 39 文件 diff hunk + 8 个新文件全文 + origin serverTags.ts/TagInput.tsx/fromOpenApiSchema 逐行对照）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64/大小写去重保首现/空→None）；serde 往返测试核实（None 序列化省略 tags）。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 3 占位符/3 bind 一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged 不致整表消失）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 本轮重读 origin fromOpenApiSchema 逐语义对照（nullable 恒剥离、string type→[T,"null"]/["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、example/default/enum 不在递归集）；桌面深度帽 128 为合理增强（Rust 栈溢出 abort 不可捕获）；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理，测试覆盖 swagger definitions 与 nullable:false。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant REMOVE 列表补 tags（标签编辑不触发重连）。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（幂等双保险，广告与调用时校验一致）。✅
- src-tauri/src/services/rmcp_bridge.rs：本轮 diff 为空（无改动），任务清单所列系误记。✅
- frontend/src/utils/serverTags.ts（新）：本轮与 origin 逐行 diff（仅注释差异，逻辑完全一致）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff（仅注释差异）；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝、空归一不写；null 容忍（!= null 跳过）与桌面 export "tags": null 往返闭环。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags（length>0 才显示）。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false）。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备（本轮脚本核键 + diff 逐条读）。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：前轮实跑 32 passed；cargo tag/normalize/v42/from_oapi/spec_normalization 测试均在前轮实跑通过。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效、跳过键分支内属性名歧义、like_search JSON 结构字符子串命中）维持不修。

## Round 72（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 39 文件 diff hunk + 8 个新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 关键源段逐行对照）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64/大小写去重保首现/空→None）；与 origin normalizeServerTags 逐语义对照一致（origin throw ↔ Rust Err，类型层面前移到 serde）；serde 往返测试核实。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 3 占位符/3 bind 一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged，对应 origin readStoredServerTags）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对照（nullable 恒剥离、string type→[T,"null"]/["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、example/default/enum 不在递归集、非对象/数组透传）；深度帽 128 为合理增强；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理，测试覆盖 swagger definitions 与 nullable:false。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant REMOVE 列表补 tags（与 origin comparable() 剥 tags 一致）。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（幂等双保险）。✅
- src-tauri/src/services/rmcp_bridge.rs：diff 为空（无改动），任务清单所列系误记。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行 diff（仅注释差异，逻辑完全一致）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff（仅注释差异）；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags，与 origin 一致。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝、空归一不写；null 容忍（!= null，桌面 export "tags": null 往返闭环；origin 用 !== undefined，桌面刻意放宽，合理）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一 + TagInput + getServerTagOptions(allServers) 建议。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags（length>0 才显示）。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false），与 origin 同型。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备（本轮脚本核键 + diff 逐条读）。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充（智能路由/决策/本地模型），与代码现状相符。✅
- 新测试文件 serverTags.test.ts(10)/serverFilters.test.ts(8)/serverTagsImport.test.ts(14)：本轮实读核实断言语义（含 null 容忍、known-key、超长拒绝）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效、跳过键分支内属性名歧义、like_search JSON 结构字符子串命中）维持不修。

## Round 73（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取全部 39 文件 diff hunk + 8 个新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 关键源段逐行对照）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、分发表补 42、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/set_version 回退重跑幂等（skip 分支真实覆盖）。✅
- src-tauri/src/models/server.rs：tags 字段（default+skip_serializing_if）、normalize_tags（trim/split_whitespace 折叠/UTF-16 ≤64/大小写去重保首现/空→None）；与 origin normalizeServerTags+normalizeTagText 逐语义对照一致（origin throw ↔ Rust Err）；serde 往返测试核实。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同时写列与 FTS 文本）、like_search 3 占位符/3 bind 一致、map_row 防御读（map_err→ok→flatten 链正确，坏 JSON 降级 untagged，对应 origin readStoredServerTags）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对照（nullable 恒剥离含非 bool 值、string type→[T,"null"]/["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、example/default/enum 不在递归集、非对象/数组透传）；深度帽 128 为合理增强（Rust 栈溢出 abort 不可捕获，与 JS RangeError 不同）；normalize_spec_nullable 跳过 example/examples/default/enum/const，"schema" 键 + "schemas"/"definitions" 注册表处理，测试覆盖 swagger definitions、nullable:false、深嵌套有界不 abort。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，create() 再兜底），宽松策略与注释一致；非数组 tags 在 serde 层失败整个导入，与注释声明一致。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数（status 过滤后、分页前过滤，hay 含 tags）、to_connection_relevant REMOVE 列表补 tags（origin 用白名单 pick 不含 tags，桌面用 REMOVE 黑名单补 tags，语义等价）。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags（export 产出 "tags": null，与前端 jsonImport null 容忍闭环）。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出再过 from_openapi_schema（幂等双保险）。✅
- src-tauri/src/services/rmcp_bridge.rs：diff 为空（无改动），任务清单所列系误记。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行 diff（仅注释差异，逻辑完全一致）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff（仅注释差异）；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit、重复 tag 提交静默清 draft（与 origin 一致）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数（默认 '' 向后兼容）、haystack 含 tags，与 origin 一致。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（undefined→[]，Rust 侧归一为 untagged，闭环）。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝（JS UTF-16 length 与 Rust 一致）、空归一不写；null 容忍（!= null，桌面 export "tags": null 往返闭环；origin 用 !== undefined，桌面刻意放宽，合理）。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- frontend/src/components/ServerForm.tsx：tags 初始归一（normalizeTags 对非数组输入安全返回 []）+ TagInput + getServerTagOptions(allServers) 建议。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御展示。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags（length>0 才显示）。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false），与 origin 同型。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 基于 typeFilteredServers（origin 用 allServers，桌面 typeFilter 语境的合理适配）、tag 失效自动清除（gated by hasLoadedServers）、后端搜索透传 tag + 依赖数组补 tagFilter、客户端路径透传。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六文件逐一核实齐备（本轮 diff 逐条读）。✅
- 版本四源 26.11.15（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两 lock。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致。✅
- AGENTS.md §4.4：基线 874b72a、台账追加 17 项、第三十轮记录完整。✅
- README.md：功能文档扩充（智能路由/决策/本地模型），与代码现状相符。✅
- 新测试文件 serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts：本轮实读核实断言语义（含 null 容忍、known-key、超长拒绝、分页联动）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过（含 connectionRelevantConfig 白名单 vs REMOVE 黑名单等价性、normalizeTagText 语义、fromOpenApiSchema 非 bool nullable 剥离行为）；serde 往返、i18n 键完整、FTS 读写一致性、深度帽边界、export null ↔ import null 容忍闭环均成立；历史 [L]（BOM 折叠、es/fr/zh 措辞、map_row 不重规范化、normalize_spec_nullable 注册表键任意深度生效、跳过键分支内属性名歧义、like_search JSON 结构字符子串命中）维持不修。

## Round 74（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读 diff + 关键上下文 + origin 源码对照 + 定向测试验证）：

Rust：
- db/migration.rs：v42 迁移 pragma 幂等守卫 + 直插/回读/重跑测试；TARGET_VERSION 41→42、apply_migration 分派齐全。✅
- models/server.rs：tags 字段 serde default/skip_serializing_if 往返正确；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度帽（与 JS String.length 对齐）/空→None，4 个单测覆盖。✅
- services/server_service.rs：7 处 SELECT 补 tags 列、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本，单一事实源）、like_search 第三 bind 对齐、map_row 坏 JSON 防御降级为 untagged（warn 不失败）。✅
- services/fts_service.rs：Servers 白名单加 tags，rebuild 读路径（JSON 分词剥括号/引号）与写路径 server_fts_text 空格拼接 token 一致。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 时转换、只递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 数据不动）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表 + schema 键覆盖；双 128 深度帽 + 越界透传测试。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，DB 不变式由 create() 再兜底），与前端 JSON 导入的拒绝语义差异已在注释中说明。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema，广告与调用时校验一致（桌面超集，origin 仅 client 侧）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers 新 tag 参数在分页前过滤、hay 含 tags、to_connection_relevant 剥离 tags（编辑不触发重连）；3 个 tag_filter 测试。✅
- commands/config.rs：copy/export 两处导出 tags。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：tag 参数贯穿 filterServers/selectServerPage，haystack 含 tags。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅
- utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空归一不写）；`!= null` 比 origin `!== undefined` 更宽容（null 视为缺省），属有意 null 容忍。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ui/TagInput.tsx（新）：与 origin 仅差注释行；Enter/逗号/IME/Backspace/datalist/maxLength 语义齐全。✅
- components/ServerForm.tsx：TagInput 接线 + 建议来自 allServers。✅
- components/ServerCard.tsx：标签展示（hub-tag 类存在）。✅
- components/JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true / 无服务器 false / 暴露）与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions/shouldClearTagFilter 自动清除、后端搜索路径透传 tag、依赖数组齐全。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492，CSS 类已存在）。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4（基线 874b72a、台账扩充、验证数据）内容与改动相符。✅
- README.md：功能文档扩充，与代码现状相符（非本轮特性，前轮遗留改动）。✅

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi 55 passed（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）以 origin 源码逐段重核通过；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains 等冷门键——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义）维持不修。

## Round 75（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读 diff 全文 + 关键上下文 + origin 3edd3ba/6f9b1ca 源码逐段对照 + vitest 实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 41→42、apply_migration 分派、migrate_v42 pragma 幂等守卫（列已存在则跳过 ALTER）；测试覆盖直插/回读/回退版本重跑幂等。✅
- models/server.rs：tags serde default+skip_serializing_if 往返正确（None 不序列化）；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度帽（对齐 JS String.length）/空→None，4 单测。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同供列写入与 FTS 文本）、like_search 第三 bind 对齐、map_row 坏 JSON 降级 untagged（warn 不失败）。✅
- services/fts_service.rs：Servers 白名单加 tags；本轮实读 rebuild_one 文本拼接与 tokenize_fields——JSON 括号/引号为符号词元被忽略，与写路径空格拼接产出相同 token，读写一致。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 转换、递归键集合一致、非对象透传）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表 + schema 键覆盖；双 128 深度帽 + 越界透传测试。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底），与前端拒绝语义差异已注释说明。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema，广告与调用时校验一致。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数分页前过滤、hay 含 tags、to_connection_relevant REMOVE 列表加 tags（编辑不触发重连，与 origin connectionRelevantConfig 等价）；3 个 tag_filter 测试。✅
- commands/config.rs：copy/export 两处导出 tags。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 完全一致。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号/IME isComposing+keyCode 229/Backspace/datalist/maxLength/onBlur commit）。✅
- utils/serverFilters.ts：tag 参数贯穿 filterServers/selectServerPage，haystack 含 tags，与 origin diff 一致。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、校验块与 origin 一致，仅 `!= null` vs origin `!== undefined`（null 容忍，有意偏差，历史 [L] 维持）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传（桌面特有 REST→command 桥）。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + 建议来自 allServers（getServerTagOptions）。✅
- components/ServerCard.tsx：hub-tag 标签展示。✅
- components/JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态与 origin 一致（成功 true / 无服务器 false / 暴露）。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索路径透传 tag、依赖数组齐全；桌面适配（typeFilteredServers + 双路径）为 origin 的合理超集。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504），与 origin 3ca8eb0 语义一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档扩充与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed。✅

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、normalize_spec_nullable 跳过键内属性名歧义等）维持不修。

## Round 76（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照 + vitest/cargo test 实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 分派、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等。✅
- models/server.rs：tags serde default+skip_serializing_if 往返正确；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度帽（对齐 JS String.length）/空→None，4 单测。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同供列写入与 FTS 文本）、like_search 第三 bind 对齐、map_row 坏 JSON 降级 untagged（warn 不失败）。✅
- services/fts_service.rs：Servers 白名单加 tags；rebuild_one 文本拼接与 tokenize_fields 产出一致（JSON 括号/引号为符号词元被忽略）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 转换、递归键集合一致、非对象透传）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表 + schema 键覆盖；双 128 深度帽 + 越界透传测试。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底），与前端拒绝语义差异已注释说明。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；双重规范化幂等（nullable 已剥离），广告与调用时校验一致。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数分页前过滤、hay 含 tags、to_connection_relevant REMOVE 列表加 tags（origin 为 allowlist，桌面 REMOVE 语义等价）；3 个 tag_filter 测试。✅
- commands/config.rs：copy/export 两处导出 tags。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释，逻辑完全一致。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释（Enter/逗号/IME isComposing+keyCode 229/Backspace/datalist/maxLength/onBlur commit）。✅
- utils/serverFilters.ts：tag 参数贯穿 filterServers/selectServerPage，haystack 含 tags，与 origin 一致。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、校验块与 origin 逐行一致，仅 `!= null` vs origin `!== undefined`（null 容忍，有意偏差，历史 [L] 维持）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传（桌面特有 REST→command 桥）。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + 建议来自 allServers（getServerTagOptions）。✅
- components/ServerCard.tsx：hub-tag 标签展示。✅
- components/JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true / 无服务器 false / 暴露）与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索路径透传 tag、依赖数组齐全；typeFilteredServers + 双路径为 origin（纯客户端）的桌面合理超集。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504），与 origin 3ca8eb0 语义一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档扩充与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed（本轮实跑）。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains 等冷门键——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义）维持不修。

## Round 77（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对应源码逐段对照 + vitest/cargo test 实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 分派、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等。✅
- models/server.rs：tags serde default+skip_serializing_if 往返正确；normalize_tags 与 origin normalizeServerTags/normalizeTagText 逐语义对齐（trim+空白折叠、大小写去重、UTF-16 长度帽、空→None），4 单测。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同供列写入与 FTS 文本）、like_search 第三 bind 对齐、map_row 坏 JSON 降级 untagged（warn 不失败）。✅
- services/fts_service.rs：Servers 白名单加 tags；rebuild 文本与 server_fts_text 拼接一致。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 转换、递归键集合一致、非对象透传）+ 128 深度帽；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表覆盖；越界透传测试。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底），与前端拒绝语义差异已注释。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；双重规范化幂等。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 分页前过滤、hay 含 tags、to_connection_relevant REMOVE 加 tags（origin allowlist 不含 tags，语义等价）；3 个 tag_filter 测试。✅
- commands/config.rs：copy/export 两处导出 tags。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释。✅
- utils/serverFilters.ts：tag 贯穿 filterServers/selectServerPage，haystack 含 tags，与 origin 一致。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、校验块与 origin 逐行一致，仅 `!= null` vs `!== undefined`（null 容忍，历史 [L] 维持）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + tagSuggestions 来自 allServers（与 origin 同源）。✅
- components/ServerCard.tsx：hub-tag 标签展示。✅
- components/JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全；typeFilteredServers 超集为桌面合理差异。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）与 origin 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备。✅
- 版本四源 = 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed（本轮实跑）。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、normalize_spec_nullable 跳过键内属性名歧义、from_openapi_schema 不递归 prefixItems/contains——与 origin 同限）维持不修。

## Round 78（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对应源码逐段对照 + vitest/tsc/cargo test 实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 分派、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等。✅
- models/server.rs：tags serde default+skip_serializing_if 往返正确；normalize_tags 与 origin normalizeServerTags/normalizeTagText 逐语义对齐（trim+空白折叠、大小写去重、UTF-16 长度帽对齐 JS String.length、空→None），4 单测。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同供列写入与 FTS 文本）、like_search 第三 bind 对齐、map_row 坏 JSON 降级 untagged（warn 不失败，对齐 origin readStoredServerTags 宽松语义）。✅
- services/fts_service.rs：Servers 白名单加 tags；rebuild 文本与 server_fts_text 拼接一致。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 转换、递归键集合一致、非对象透传）+ 128 深度帽；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表覆盖；越界透传测试。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底），与 origin migration.ts readStoredServerTags 宽松语义一致；与前端拒绝语义差异已注释。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；双重规范化幂等（origin 仅 list_tools 侧，桌面额外 spec 预规范化为 rmcp-openapi 调用期校验所需，已注释）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中，与 origin serverHasTag 语义一致）、search_servers tag 分页前过滤、hay 含 tags、to_connection_relevant REMOVE 加 tags（标签编辑不触发重连）；3 个 tag_filter 测试。✅
- commands/config.rs：copy/export 两处导出 tags。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释。✅
- utils/serverFilters.ts：与 origin 逐字节 diff 完全一致（exit=0）。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、校验块与 origin 逐行一致，仅 `!= null` vs `!== undefined`（null 容忍，历史 [L] 维持）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + tagSuggestions 来自 allServers（与 origin 同源）。✅
- components/ServerCard.tsx：hub-tag 标签展示，与 origin 同构。✅
- components/JSONImportForm.tsx：预览 tags，与 origin 一致。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true/未登录 false/暴露 context）与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全；typeFilteredServers 超集为桌面合理差异（origin 无 builtin 类型过滤）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）与 origin 逐行一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）与 origin 一致。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档扩充与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed；tsc --noEmit 0 错（本轮实跑）。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed；tsc 0 错（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains 等冷门键——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义）维持不修。

## Round 79（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对应源码逐段对照 + vitest/tsc/cargo test 实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 分派、migrate_v42 pragma_table_info 幂等守卫；测试覆盖直插/回读/回退版本重跑幂等。✅
- models/server.rs：tags serde default+skip_serializing_if 往返正确；normalize_tags 与 origin normalizeServerTags/normalizeTagText 逐语义对齐（trim+空白折叠、大小写去重、UTF-16 长度帽对齐 JS String.length、空→None），4 单测。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json 单一事实源（规范化结果同供列写入与 FTS 文本）、like_search 第三 bind 对齐、map_row 坏 JSON 降级 untagged（warn 不失败，对齐 origin readStoredServerTags 宽松语义）。✅
- services/fts_service.rs：Servers 白名单加 tags；rebuild 文本与 server_fts_text 拼接一致。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 转换、递归键集合一致、非对象透传）+ 128 深度帽；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表覆盖；越界透传测试。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底），与 origin migration.ts readStoredServerTags 宽松语义一致；与前端拒绝语义差异已注释。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；双重规范化幂等（origin 仅 list_tools 侧，桌面额外 spec 预规范化为 rmcp-openapi 调用期校验所需，已注释）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中，与 origin serverHasTag 语义一致）、search_servers tag 分页前过滤、hay 含 tags、to_connection_relevant REMOVE 加 tags（标签编辑不触发重连，origin 白名单不含 tags 等价）；3 个 tag_filter 测试。✅
- commands/config.rs：copy/export 两处导出 tags。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释。✅
- utils/serverFilters.ts：与 origin 逐字节 diff 完全一致（exit=0）。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、校验块与 origin 逐行一致，仅 `!= null` vs `!== undefined`（null 容忍，历史 [L] 维持）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + tagSuggestions 来自 allServers（与 origin 同源）。✅
- components/ServerCard.tsx：hub-tag 标签展示，与 origin 同构。✅
- components/JSONImportForm.tsx：预览 tags，与 origin 一致。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true/未登录 false/暴露 context）与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全；typeFilteredServers 超集为桌面合理差异（origin 无 builtin 类型过滤）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）与 origin 逐行一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）与 origin 一致。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备（每文件 8 处命中）。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed；tsc --noEmit 0 错（本轮实跑）。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed + openapi_schema 44 passed；tsc 0 错（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、normalize_spec_nullable 跳过键内属性名歧义、from_openapi_schema 不递归 prefixItems/contains——与 origin 同限）维持不修。

## Round 80（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对应源码逐段对照 + vitest/tsc/cargo test 实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 分派 42 分支、migrate_v42 pragma_table_info 幂等守卫（有列则跳过 ALTER）；测试覆盖直插 NULL/回读/JSON 写读/回退版本重跑幂等且列完好。✅
- models/server.rs：tags serde default+skip_serializing_if 往返正确（None 序列化省略，测试断言）；normalize_tags trim+split_whitespace 折叠+大小写去重+encode_utf16 长度帽（对齐 JS String.length）+空→None，4 单测全过。✅
- services/server_service.rs：7 处 SELECT 全部补 tags（list_all_enabled/list_all/search_configs 两分支/like_search/get_by_name）；create/update 经 tags_normalized_json 单一事实源（规范化结果同供 tags 列与 FTS 文本）；like_search 第三 bind COALESCE(tags,'[]')；map_row 坏 JSON 降级 untagged（warn 不失败）。✅
- services/fts_service.rs：Servers 白名单加 tags；核实 FTS 表 schema（ref_id,zh,py,ini）不受 text_columns 影响、无需迁移，rebuild_all 启动重建即索引标签；rebuild SELECT 仍为白名单列（无密钥泄露）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 转换、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、example/default/enum 天然不在递归键集、非对象透传）+ 128 深度帽（越界透传，测试验证链完整存活）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表覆盖，swagger definitions 测试过。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底）；非数组 serde 失败语义已注释（与前端拒绝语义差异明示）。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；origin 仅 list_tools 侧（openapi.ts:742），桌面额外 spec 预规范化为 rmcp-openapi 调用期校验所需，已注释。✅
- commands/servers.rs：server_matches_tag（空键全匹配/trim+lowercase 精确/untagged 不命中，与 origin serverHasTag tagKey 语义等价）、search_servers tag 分页前过滤（status 后、total 前）、token 计数 hay 含 tags、to_connection_relevant REMOVE 加 tags（origin 为白名单 PICK 不含 tags，等价：标签编辑不触发重连）；3 个 tag_filter 测试过。✅
- commands/config.rs：copy/export 两处导出 tags（None 序列化为 null，前端 jsonImport `!= null` 与 settings_import Option 均容忍）。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释；normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter 全部一致。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释；IME isComposing/keyCode 229、Backspace 删尾、逗号提交、datalist、onBlur commit 一致。✅
- utils/serverFilters.ts：与 origin 逐字节 diff 完全一致（exit=0）。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、tags 校验块与 origin 逐行一致，仅 `!= null` vs `!== undefined`（null 容忍，历史 [L] 维持；且恰好容忍后端导出的 tags:null）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传（默认 ''）。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + tagSuggestions 来自 allServers（与 origin 同源）+ initialData tags normalizeTags。✅
- components/ServerCard.tsx：hub-tag 标签展示，与 origin 同构。✅
- components/JSONImportForm.tsx：预览 tags（length>0 守卫）。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true/未登录 false/错误路径不变）与 origin 逐行同位（origin 129/162 行）。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace:true）、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全、safePage 钳制兜底越界页；typeFilteredServers 超集为桌面合理差异（origin 无 builtin 类型过滤）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）与 origin 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）与 origin 一致。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml+lock / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed；tsc --noEmit 0 错（本轮实跑）。
- 观察（非缺陷）：仓库根存在未跟踪杂项文件 round63_fe.diff（历史复核草稿），建议后续清理，不入库。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed + openapi_schema 44 passed；tsc 0 错（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过（含 connectionRelevantConfig 白名单 vs REMOVE 等价性、FTS schema 无需迁移、hasLoadedServers 三态同位）；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains 等冷门键——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义）维持不修。

## Round 81（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对应源码逐段对照 + vitest/cargo test/tsc 实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 42 分派、migrate_v42 pragma_table_info 幂等守卫；测试覆盖 NULL 直插/JSON 写读/回退版本重跑幂等且列完好。✅
- models/server.rs：tags serde default+skip_serializing_if 往返（None 序列化省略，测试断言）；normalize_tags trim+split_whitespace 折叠+大小写去重+encode_utf16 长度帽（对齐 JS String.length）+空→None；与 origin serverConfigPersistence.normalizeServerTags 语义一致（origin 同样对超长 throw）。4 单测过。✅
- services/server_service.rs：7 处 SELECT 全补 tags；create/update 经 tags_normalized_json 单一事实源（规范化结果同供 tags 列与 FTS 文本）；like_search 第三 bind COALESCE(tags,'[]')；map_row 坏 JSON 降级 untagged（warn 不失败）。✅
- services/fts_service.rs：Servers 白名单加 tags；FTS 表 schema（ref_id,zh,py,ini）不受 text_columns 影响、无需迁移；rebuild SELECT 仍为白名单列。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 转换、递归键集一致、非对象/数组透传）+128 深度帽（越界透传，测试验证链完整存活）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表覆盖，swagger definitions 测试过。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（超长整表丢弃 + warn，create() 再兜底）；与 origin 导入路径 throw 拒绝的语义差异已在注释明示（lenient by design）。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；origin 仅 list_tools 侧（openapi.ts:742），桌面额外 spec 预规范化为 rmcp-openapi 调用期校验所需，已注释。✅
- services/rmcp_bridge.rs：本轮 diff 为空（无改动），任务清单列入但实际不在改动集。✅（核对确认）
- commands/servers.rs：server_matches_tag（空键全匹配/trim+lowercase 精确/untagged 不命中，与 origin serverHasTag tagKey 语义等价）、search_servers tag 分页前过滤（status 后、total 前）、token 计数 hay 含 tags、to_connection_relevant REMOVE 加 tags（origin 白名单 PICK 不含 tags，等价：标签编辑不触发重连）；3 个 tag_filter 测试过。✅
- commands/config.rs：copy/export 两处导出 tags（None 序列化为 null，前端 jsonImport `!= null` 与 settings_import Option 均容忍）。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释；全部导出函数一致。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释；IME isComposing/keyCode 229、Backspace 删尾、逗号提交、datalist、onBlur commit 一致。✅
- utils/serverFilters.ts：与 origin 逐字节 diff 完全一致（exit=0）。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、tags 校验块与 origin 逐行一致，仅 `!= null` vs `!== undefined`（null 容忍，历史 [L] 维持；恰好容忍后端导出的 tags:null）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传（默认 ''）。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + tagSuggestions 来自 allServers（与 origin 同源）+ initialData tags normalizeTags。✅
- components/ServerCard.tsx：hub-tag 标签展示，与 origin 同构。✅
- components/JSONImportForm.tsx：预览 tags（length>0 守卫）。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true/未登录 false/错误路径不变）与 origin 同位。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace:true）、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全；typeFilteredServers 超集为桌面合理差异（origin 无 builtin 类型过滤）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）与 origin 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）与 origin 一致。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备（脚本核验 6/6）。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml+lock / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed；tsc --noEmit 0 错（本轮实跑）。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed + openapi_schema 44 passed；tsc 0 错（本轮实跑）。

新发现列表：
- [L] src-tauri/src/services/server_service.rs:749（map_row tags 读取）：origin readStoredServerTags（serverConfigPersistence.ts:80-101）对 DB 读回的 tags 逐条过滤非法项（保留合法条目 + warn），桌面 map_row 仅在 JSON 解析失败时整表降级 untagged，合法 JSON 内的超长/非字符串条目会原样保留。因写路径（create/update/settings_import）已保证规范化，仅手改 DB 可触达，影响极小。建议：可选在 map_row 复用 normalize_tags 做读侧防御（失败降级 untagged），或维持现状并记录。
- 其余全量审查无新发现（无 [H]/[M]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、normalize_spec_nullable 跳过键内属性名歧义、from_openapi_schema 不递归 prefixItems/contains——与 origin 同限、settings_import 导入 lenient vs origin throw）维持不修。

## Round 82（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对应源码逐段对照 + vitest/cargo test/tsc/locale 脚本实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 42 分派、migrate_v42 pragma_table_info 幂等守卫；v42 测试覆盖 NULL 直插/JSON 写读/回退版本重跑幂等且列完好。✅
- models/server.rs：tags serde default+skip_serializing_if 往返（None 序列化省略，测试断言）；normalize_tags trim+split_whitespace 折叠+大小写去重+encode_utf16 长度帽（对齐 JS String.length）+空→None；与 origin serverConfigPersistence.normalizeServerTags 逐语义一致（origin throw / Rust Err 为既定桌面差异）。4 单测过。✅
- services/server_service.rs：7 处 SELECT 全补 tags；create/update 经 tags_normalized_json 单一事实源（规范化结果同供 tags 列与 FTS 文本）；like_search 第三 bind 与第三个 `?` 对位；map_row 坏 JSON 降级 untagged（warn 不失败）。✅
- services/fts_service.rs：Servers 白名单加 tags；本轮实核 rebuild_one 的 SELECT 由 text_columns 白名单动态拼装、FTS 表 schema（ref_id,zh,py,ini）与列无关、无需迁移；注释所述「rebuild 抹掉标签」风险确认真实且已修。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对齐（nullable 恒剥离、仅 string type 转换、type:"null"→["null"]、递归键集 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、非对象/数组透传）+128 深度帽（越界透传，测试验证链完整存活）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表覆盖，swagger definitions 测试过。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（超长整表丢弃 + warn，create() 再兜底）；lenient vs origin throw 差异已注释明示。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；双重规范化幂等无害；origin 仅 list_tools 侧（openapi.ts:742），桌面额外预规范化为 rmcp-openapi 调用期校验所需，已注释。✅
- services/rmcp_bridge.rs：核对确认不在本轮改动集（diff 为空）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/trim+lowercase 精确/untagged 不命中，与 origin serverHasTag tagKey 语义等价）、search_servers tag 分页前过滤（status 后、total 前）、token 计数 hay 含 tags、to_connection_relevant REMOVE 加 tags（origin mcpService.ts:2886 解构剥离 tags，等价：标签编辑不触发重连）；3 个 tag_filter 测试过。✅
- commands/config.rs：copy/export 两处导出 tags（None 序列化为 null，前端 jsonImport `!= null` 与 settings_import Option 均容忍）。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释；全部导出函数一致。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释；IME isComposing/keyCode 229、Backspace 删尾、逗号提交、datalist、onBlur commit 一致。✅
- utils/serverFilters.ts：与 origin 逐字节 diff 完全一致（exit=0）。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致；空数组经后端 normalize_tags 归一为 untagged，往返无残留。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、tags 校验块与 origin 逐行一致，仅 `!= null` vs `!== undefined`（null 容忍，历史 [L] 维持；恰好容忍后端导出的 tags:null）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传（默认 ''）；搜索响应 items 携带完整 config（含 tags）直达 ServerCard。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + tagSuggestions 来自 allServers（与 origin 同源）+ initialData tags normalizeTags。✅
- components/ServerCard.tsx：hub-tag 标签展示，与 origin 同构。✅
- components/JSONImportForm.tsx：预览 tags（length>0 守卫）。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true/未登录 false/错误路径不变）与 origin 同位。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace:true）、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全；typeFilteredServers 超集为桌面合理差异（origin 无 builtin 类型过滤）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）与 origin 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）与 origin 一致。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备（本轮脚本核验 6/6 + sp-ok）。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml+lock / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed；tsc --noEmit 0 错（本轮实跑）。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed + openapi_schema 44 passed；tsc 0 错（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过（含 connectionRelevantConfig REMOVE vs origin 解构剥离等价性、FTS rebuild SELECT 白名单拼装、hasLoadedServers 三态同位、fromOpenApiSchema 递归键集与 example/default/enum 不改写）；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains 等冷门键——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 不逐条过滤非法 tag 条目、settings_import 导入 lenient vs origin throw）维持不修。

## Round 83（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对应源码逐段对照 + vitest/cargo test/tsc/locale 脚本本轮实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 42 分派、migrate_v42 pragma_table_info 幂等守卫；v42 测试覆盖 NULL 直插/JSON 写读/回退版本重跑幂等且列完好。✅
- models/server.rs：tags serde default+skip_serializing_if 往返（None 序列化省略，测试断言）；normalize_tags trim+split_whitespace 折叠+大小写去重+encode_utf16 长度帽（对齐 JS String.length）+空→None；与 origin serverConfigPersistence.normalizeServerTags（3edd3ba 实读）逐语义一致（origin throw / Rust Err 为既定桌面差异）。4 单测过。✅
- services/server_service.rs：7 处 SELECT 全补 tags；create/update 经 tags_normalized_json 单一事实源（规范化结果同供 tags 列与 FTS 文本）；like_search 第三 bind 与第三个 `?` 对位（COALESCE(tags,'[]')）；map_row 坏 JSON 降级 untagged（warn 不失败）。✅
- services/fts_service.rs：Servers 白名单加 tags；本轮实核 rebuild_one 由 text_columns 白名单动态拼装 SELECT、fts_servers 固定列 (ref_id,zh,py,ini) 与源列数无关、无需迁移；缺 tags 会被 rebuild 抹掉的风险确认真实且已修。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema（6f9b1ca 实读）逐语义对齐（nullable 恒剥离、仅 string type 转换、type:"null"→["null"]、递归键集 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、非对象/数组透传）+128 深度帽（越界透传，深嵌套测试验证链完整存活）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表覆盖，swagger definitions 测试过。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（超长整表丢弃 + warn，create() 再兜底）；lenient vs origin throw 差异已注释明示。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；双重规范化幂等无害；origin 仅 list_tools 侧（openapi.ts:739），桌面额外预规范化为 rmcp-openapi 调用期校验所需，已注释。✅
- services/rmcp_bridge.rs：核对确认不在本轮改动集（diff 为空）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/trim+lowercase 精确/untagged 不命中，与 origin serverHasTag tagKey 语义等价）、search_servers tag 分页前过滤（status 后、total 前）、token 计数 hay 含 tags、to_connection_relevant REMOVE 加 tags（origin mcpService.ts:2886 解构剥离 tags，等价：标签编辑不触发重连）；3 个 tag_filter 测试过。✅
- commands/config.rs：copy/export 两处导出 tags（None 序列化为 null，前端 jsonImport `!= null` 与 settings_import Option 均容忍）。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释；全部导出函数一致。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释；IME isComposing/keyCode 229、Backspace 删尾、逗号提交、datalist、onBlur commit 一致。✅
- utils/serverFilters.ts：与 origin 逐字节 diff 完全一致（exit=0）。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致；空数组经后端 normalize_tags 归一为 untagged，往返无残留。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、tags 校验块与 origin 逐行一致，仅 `!= null` vs `!== undefined`（null 容忍，历史 [L] 维持；恰好容忍后端导出的 tags:null）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传（默认 ''）；搜索响应 items 携带完整 config（含 tags）直达 ServerCard。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + tagSuggestions 来自 allServers（与 origin 同源）+ initialData tags normalizeTags。✅
- components/ServerCard.tsx：hub-tag 标签展示，与 origin 同构。✅
- components/JSONImportForm.tsx：预览 tags（length>0 守卫）。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true/未登录 false/错误路径不变）与 origin 同位。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace:true）、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全；typeFilteredServers 超集为桌面合理差异（origin 无 builtin 类型过滤；builtin 无 tags，buildTagFilterOptions 第二参用 typeFilteredServers 不可达差异）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）与 origin 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）与 origin 一致。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备（本轮脚本核验 6/6 ok）。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml+lock / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed；tsc --noEmit 0 错（本轮实跑）。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed + openapi_schema 44 passed；tsc 0 错（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过（含 connectionRelevantConfig REMOVE vs origin mcpService.ts:2886 解构剥离等价性、FTS rebuild SELECT 白名单拼装与 fts_servers 固定列无关性、hasLoadedServers 三态同位、fromOpenApiSchema 递归键集与 example/default/enum 不改写）；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains 等冷门键——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 不逐条过滤非法 tag 条目、settings_import 导入 lenient vs origin throw）维持不修。

## Round 84（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 874b72a 对应源码逐段对照 + vitest/cargo test/tsc 本轮实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 42 分派、migrate_v42 pragma_table_info 幂等守卫；v42 测试覆盖 NULL 直插/JSON 写读/回退版本重跑幂等且列完好（本轮实跑 ok）。✅
- models/server.rs：tags serde default+skip_serializing_if 往返（None 序列化省略，测试断言）；normalize_tags trim+split_whitespace 折叠+大小写去重+encode_utf16 长度帽（对齐 JS String.length）+空→None；与 origin serverConfigPersistence.normalizeServerTags（本轮实读）逐语义一致（origin throw / Rust Err 为既定桌面差异）。4 单测过。✅
- services/server_service.rs：7 处 SELECT 全补 tags；create/update 经 tags_normalized_json 单一事实源（规范化结果同供 tags 列与 FTS 文本）；like_search 第三 bind 与第三个 `?` 对位（COALESCE(tags,'[]')）；map_row 坏 JSON 降级 untagged（warn 不失败，try_get 列缺失仍走 `?` 但迁移保证列存在）。✅
- services/fts_service.rs：Servers 白名单加 tags；实核 rebuild_one 由 text_columns 白名单动态拼装 SELECT、fts_servers 固定列 (ref_id,zh,py,ini) 与源列数无关；缺 tags 会被 rebuild 抹掉的风险已修。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema（本轮全文实读）逐语义对齐（nullable 恒剥离、仅 string type 转换、type:"null"→["null"]、递归键集 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、非对象/数组透传、example/default/enum 不在递归键集故不改写）+128 深度帽（越界透传，深嵌套测试验证链完整存活）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表覆盖，swagger definitions 测试过。44 测试实跑 ok。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（超长整表丢弃 + warn，create() 再兜底）；lenient vs origin throw 差异已注释明示。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；双重规范化幂等（nullable 已剥离后第二次为 no-op）；origin 仅 list_tools 侧（openapi.ts:742），桌面额外预规范化为 rmcp-openapi 调用期校验所需，已注释。✅
- services/rmcp_bridge.rs：核对确认不在本轮改动集（diff 为空）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/trim+lowercase 精确/untagged 不命中，与 origin serverHasTag tagKey 语义等价）、search_servers tag 分页前过滤（status 后、total 前，与搜索预滤 AND 语义正确）、token 计数 hay 含 tags、to_connection_relevant REMOVE 加 tags（origin mcpService.ts:2884 comparable 解构剥离 tags，本轮实读确认等价：标签编辑不触发重连）；3 个 tag_filter 测试过。✅
- commands/config.rs：copy/export 两处导出 tags（None 序列化为 null，前端 jsonImport `!= null` 与 settings_import Option 均容忍）。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释；全部导出函数一致。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释；IME isComposing/keyCode 229、Backspace 删尾、逗号提交、datalist、onBlur commit 一致。✅
- utils/serverFilters.ts：与 origin 逐字节 diff 完全一致（exit=0）。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致；空数组经后端 normalize_tags 归一为 untagged，往返无残留。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、tags 校验块与 origin 逐行一致，仅 `!= null` vs `!== undefined`（null 容忍，历史 [L] 维持；恰好容忍后端导出的 tags:null）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传（默认 ''）。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + tagSuggestions 来自 allServers（与 origin 同源）+ initialData tags normalizeTags。✅
- components/ServerCard.tsx：hub-tag 标签展示，与 origin 同构。✅
- components/JSONImportForm.tsx：预览 tags（length>0 守卫）。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true/未登录 false/错误路径不变）与 origin ServerContext.tsx:139/155/166 同位（本轮实读 origin 确认）。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace:true）、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全；tagOptions 用 filterServers(typeFilteredServers, filter)（不含 search）与 origin filterServers(allServers, filter) 结构同位；typeFilteredServers 超集为桌面合理差异。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）与 origin 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）与 origin 一致。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备（diff 逐条核验 6/6）。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml+lock / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4（line 628）台账一致；README.md 功能文档与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed；tsc --noEmit 0 错（本轮实跑）。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed + openapi_schema 44 passed；tsc 0 错（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过（含 comparable 解构剥离 tags 等价性 mcpService.ts:2884、fromOpenApiSchema 递归键集与 example/default/enum 不改写、hasLoadedServers 三态同位、tagOptions 不含 search 的结构同位）；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains 等冷门键——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 不逐条过滤非法 tag 条目、settings_import 导入 lenient vs origin throw）维持不修。

## Round 85（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实读全部 39 个 diff 文件 + 8 个未跟踪文件 + origin 874b72a 对应源码逐段对照 + vitest/cargo test/tsc 本轮实跑）：

Rust：
- db/migration.rs：TARGET_VERSION 42、apply_migration 42 分派、migrate_v42 pragma_table_info 幂等守卫；v42 测试覆盖 NULL 直插/JSON 写读/回退版本重跑幂等且列完好（本轮实跑 ok）。✅
- models/server.rs：tags serde default+skip_serializing_if 往返（None 序列化省略，测试断言）；normalize_tags trim+split_whitespace 折叠+大小写去重+encode_utf16 长度帽（对齐 JS String.length）+空→None；与 origin serverConfigPersistence.normalizeServerTags/normalizeTagText（本轮实读）逐语义一致（origin throw / Rust Err 为既定桌面差异）。4 单测过。✅
- services/server_service.rs：7 处 SELECT 全补 tags；create/update 经 tags_normalized_json 单一事实源（规范化结果同供 tags 列与 FTS 文本）；like_search 第三 bind 与第三个 `?` 对位（COALESCE(tags,'[]')）；map_row 坏 JSON 降级 untagged（map_err+ok+flatten 链实核正确，warn 不失败）。✅
- services/fts_service.rs：Servers 白名单加 tags；实核 rebuild_one 由 text_columns 白名单动态拼装 SELECT、fts_servers 固定列 (ref_id,zh,py,ini) 与源列数无关；缺 tags 会被 rebuild 抹掉的风险已修。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema（本轮全文实读）逐语义对齐（nullable 恒剥离、仅 string type 转换、type:"null"→["null"]、递归键集 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、非对象/数组透传、example/default/enum 不在递归键集故不改写）+128 深度帽（越界透传，深嵌套测试验证链完整存活）；normalize_spec_nullable 跳过 example/examples/default/enum/const，schemas/definitions 注册表覆盖，swagger definitions 测试过。44 测试实跑 ok。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（超长整表丢弃 + warn，create() 再兜底）；lenient vs origin throw 差异已注释明示。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema；双重规范化幂等（nullable 已剥离后第二次为 no-op）；origin 仅 list_tools 侧（openApiSchema.ts 调用点），桌面额外预规范化为 rmcp-openapi 调用期校验所需，已注释。✅
- services/rmcp_bridge.rs：核对确认不在本轮改动集（diff 为空）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/trim+lowercase 精确/untagged 不命中，与 origin serverHasTag tagKey 语义等价）、search_servers tag 分页前过滤（status 后、total 前，与搜索预滤 AND 语义正确；SQL 候选 like_search 已含 tags LIKE，标签命中但名称不匹配搜索词的服务器被正确排除）、token 计数 hay 含 tags、to_connection_relevant REMOVE 加 tags（origin mcpService.ts:2886 `{ tags: _tags, ...rest }` 解构剥离，本轮实读确认等价：标签编辑不触发重连）；3 个 tag_filter 测试过。✅
- commands/config.rs：copy/export 两处导出 tags（None 序列化为 null，前端 jsonImport `!= null` 与 settings_import Option 均容忍，往返闭环）。✅

前端：
- utils/serverTags.ts（新）：与 origin 逐行 diff 仅差 2 行注释；全部导出函数一致。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差 1 行注释；IME isComposing/keyCode 229、Backspace 删尾、逗号提交、datalist、onBlur commit 一致；重复标签提交时 next.length===value.length 不触发 onChange 亦正确。✅
- utils/serverFilters.ts：与 origin 逐字节 diff 完全一致（exit=0）。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致；normalizeTags 内部 Array.isArray/typeof 双守卫，非数组输入安全归一为 []。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、tags 校验块与 origin jsonImport.ts:149-166 逐行一致，仅 `!= null` vs `!== undefined`（null 容忍，历史 [L] 维持；恰好容忍后端导出的 tags:null）。✅
- utils/tauriClient.ts：search_servers 映射补 tag 透传（默认 ''）；ServersPage apiPost body 实核含 tag。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ServerForm.tsx：TagInput 接线 + tagSuggestions 来自 allServers（与 origin 同源）+ initialData tags normalizeTags。✅
- components/ServerCard.tsx：hub-tag 标签展示，与 origin 同构。✅
- components/JSONImportForm.tsx：预览 tags（length>0 守卫）。✅
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true/未登录 false/错误路径不变）与 origin ServerContext.tsx 同位（本轮实读 origin 确认）。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace:true）、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组齐全；tagOptions 用 filterServers(typeFilteredServers, filter)（不含 search）与 origin filterServers(allServers, filter) 结构同位；typeFilteredServers 超集为桌面合理差异。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504）与 origin 一致。✅
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492）与 origin 一致。✅

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备（diff 逐条核验 6/6）。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml+lock / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能文档与代码现状相符。✅
- 新测试文件 serverTags/serverFilters/serverTagsImport.test.ts：本轮实读断言语义并实跑 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed；tsc --noEmit 0 错（本轮实跑）。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed + openapi_schema 44 passed；tsc 0 错（本轮实跑）。

新发现列表：
- 全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过（含 comparable 解构剥离 tags 等价性 mcpService.ts:2886、fromOpenApiSchema 递归键集与 example/default/enum 不改写、normalizeServerTags/normalizeTagText 语义、hasLoadedServers 三态同位、tagOptions 不含 search 的结构同位）；历史 [L]（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains 等冷门键——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 不逐条过滤非法 tag 条目、settings_import 导入 lenient vs origin throw）维持不修。

## Round 86（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff + 关键上下文 + origin 源码对照）：

Rust（10 文件）：
- db/migration.rs：v42 迁移 pragma 幂等守卫 + 直升测试（含 rewind 重跑验证 skip 分支）——正确，无新发现。
- models/server.rs：tags 字段 skip_serializing_if=Option::is_none（serde 往返不污染配置 diff）；normalize_tags UTF-16 长度语义对齐 origin String.length；空→None——正确。
- services/server_service.rs：7 处 SELECT 补 tags 列序一致；tags_normalized_json 单一规范化源（列写入与 FTS 文本同源）；map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）；like_search 第三 bind 对位正确；create/update FTS 同事务写入 fts_text 已核实（sync_upsert_tx 两处调用）——正确。
- services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 空格拼接 token 一致，rebuild 不再抹标签——正确。
- services/openapi_schema.rs：from_openapi_schema 递归键集（properties/items/additionalProperties/not/allOf/anyOf/oneOf）与 origin 6f9b1ca 逐语义对齐，example/default/enum 落 `_ => {}` 不改写；深度帽 128 防 native 栈溢出（origin JS RangeError 可捕获，桌面 abort 不可——加帽是必要增强）；normalize_spec_nullable 跳过 example/examples/default/enum/const + schemas/definitions 注册表——正确。
- services/settings_import.rs：tags 导入 lenient（非法告警丢弃整表，DB 不变式由 create() 兜底），注释已声明与前端 JSON 导入（拒绝）的差异为有意设计——正确。
- services/rmcp_bridge.rs：本轮 diff 无该文件改动（任务清单列入但改动集不含），确认无回归面。
- commands/servers.rs：server_matches_tag 空键全匹配/大小写不敏感精确/untagged 不命中；tag 过滤在分页前；token 计数 hay 含 tags；to_connection_relevant 白名单加 tags（编辑标签不触发重连，对齐 origin comparable 解构剥离）——正确。
- commands/config.rs：get_server_config_for_copy 与 export_settings 两处导出 tags——正确。
- mcp/openapi_transport.rs：connect 时 spec 预规范化（call-time jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema 双保险——正确。

前端（16 文件）：
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐行同文（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）——正确。
- utils/serverFilters.ts：tag 参数默认 ''，filterServers 先 tag 后 query，haystack 含 tags；selectServerPage 透传——正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags) 进 config——正确。
- utils/jsonImport.ts：KNOWN_KEYS 补 tags（unknown-key 检查不误报）；非数组/非字符串拒绝、超长拒绝（JS .length=UTF-16 语义）、空归一不写——正确。
- utils/tauriClient.ts：search_servers 映射补 tag 默认 ''——正确。
- types/index.ts：ServerConfig.tags?/ServerFormData.tags?——正确。
- components/ui/TagInput.tsx（新）：与 origin 同构；IME isComposing/keyCode 229 防抖、Backspace 删尾、datalist、maxLength=64 限制 draft（粘贴含逗号分段各 ≤64）——正确。
- ServerForm.tsx：initialData tags 归一入 formData；TagInput 建议来自 allServers——正确。
- ServerCard.tsx：getServerTagList 防御渲染 hub-tag——正确。
- JSONImportForm.tsx：预览 tags join——正确。
- contexts/ServerContext.tsx：hasLoadedServers 三态（未加载 false/成功 true/无服务器 false），与 origin 同位——正确。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions 基于 filter 后可见集 + 选中项兜底、shouldClearTagFilter 自动清除、后端搜索路径透传 tagFilter（tagKey 小写，server_matches_tag 双侧 lowercase 等价）——正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 同构——正确。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，桌面 index.css:189 已有该类——正确。

其他：locales 六语言 5 新键 + searchPlaceholder 全量 parity（grep 计数一致）；版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）26.11.15 一致；doc/upgrade/26.11.15.md 与 AGENTS.md §4.4 台账/第三十轮记录一致；README 为既有功能描述更新，与本轮改动集无冲突。

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi 55 passed。

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）以 origin 源码逐段重核全部通过；历史已记录 [L] 项（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 不逐条过滤非法 tag 条目、settings_import lenient vs origin throw）维持不修裁定。

## Round 87（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff + 关键源文件 + origin 3edd3ba/6f9b1ca 源码逐段对照）：

Rust（10 文件）：
- db/migration.rs：TARGET_VERSION 42 + apply_migration 分派 + migrate_v42 pragma_table_info 幂等守卫；测试含 rewind 重跑验证 skip 分支（set_version 存在于 :117）——正确。
- models/server.rs：tags 字段 skip_serializing_if=Option::is_none（serde 往返不污染 connection-relevant diff，测试覆盖）；normalize_tags trim/空白折叠/UTF-16 长度（对齐 JS String.length）/大小写去重/空→None——正确。
- services/server_service.rs：7 处 SELECT 列序一致补 tags；tags_normalized_json 单一规范化源（列写入与 server_fts_text 同源，create/update 均在事务内）；like_search 第三 bind 对位正确；map_row 坏 JSON 告警降级 untagged 不炸整表——正确。
- services/fts_service.rs：Servers text_columns 补 tags，rebuild 与写路径 token 一致——正确。
- services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable 剥离、type:[T,"null"]/["null"]、递归键集 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）；深度帽 128 为必要桌面增强（native abort vs JS RangeError）；normalize_spec_nullable 跳过 example/examples/default/enum/const + schemas/definitions 注册表——正确。
- services/settings_import.rs：RawServerConfig 补 tags；非数组 serde 级失败、非法条目告警丢弃整表（lenient 有意设计，DB 不变式由 create() 兜底）——正确。
- services/rmcp_bridge.rs：改动集不含该文件，确认无回归面。
- commands/servers.rs：server_matches_tag 空键全匹配/大小写不敏感精确/untagged 不命中（3 测试）；tag 过滤在分页前；token 计数 hay 含 tags；to_connection_relevant 白名单加 tags（编辑标签不触发重连）——正确。
- commands/config.rs：get_server_config_for_copy 与 export_settings 两处导出 tags——正确。
- mcp/openapi_transport.rs：connect 时 spec 预规范化（call-time jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（幂等双保险）——正确。
- rag/service.rs：builtin_server_info 补 tags: None——正确。

前端（16 文件）：
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐行同文（本轮全文对照 0 差异）——正确。
- components/ui/TagInput.tsx（新）：与 origin 逐行同文；IME isComposing/keyCode 229、Backspace 删尾、maxLength=64、datalist——正确。
- utils/serverFilters.ts：tag 默认 ''，先 tag 后 query，haystack 含 tags；selectServerPage 透传——正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)——正确。
- utils/jsonImport.ts：KNOWN_KEYS 补 tags；与 origin jsonImport.ts:149-164 逐语义对齐（非数组/非字符串拒绝、超长拒绝、空归一不写）——正确。
- utils/tauriClient.ts：search_servers 映射补 tag 默认 ''——正确。
- types/index.ts：ServerConfig.tags?/ServerFormData.tags?——正确。
- ServerForm.tsx：initialData tags 归一入 formData；TagInput 建议来自 allServers——正确。
- ServerCard.tsx：getServerTagList 防御渲染 hub-tag（CSS :110 存在）——正确。
- JSONImportForm.tsx：预览 tags join——正确。
- contexts/ServerContext.tsx：hasLoadedServers 三态（初始 false/成功 true/无服务器 false），与 origin setHasLoadedServers 三处调用位同构——正确。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions 基于 filter 后可见集 + 选中项兜底、shouldClearTagFilter 自动清除、后端搜索透传 tagFilter（tagKey 小写，server_matches_tag 双侧 lowercase 等价）；与 origin ServersPage diff 结构同位（桌面多 typeFilteredServers/后端搜索路径为桌面特有，语义等价）——正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 同构——正确。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致——正确。

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备（diff 逐条核验 6/6）。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能描述与代码现状相符。✅

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；历史已记录 [L] 项（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 不逐条过滤非法 tag 条目、settings_import lenient vs origin throw）维持不修裁定。

## Round 88（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff 全文 + 关键源文件 + origin 3edd3ba/6f9b1ca 源码逐段对照）：

Rust（10 文件）：
- db/migration.rs：TARGET_VERSION 41→42 + apply_migration 分派 + migrate_v42 pragma_table_info 幂等守卫；测试含 set_version 回退重跑验证 skip 分支——正确。
- models/server.rs：tags 字段 skip_serializing_if=Option::is_none（serde 往返不污染 connection-relevant diff，测试覆盖）；normalize_tags trim/空白折叠/UTF-16 长度（对齐 JS String.length）/大小写去重/空→None，超长返回 Err（与 origin serverConfigPersistence throw 同语义）——正确。
- services/server_service.rs：7 处 SELECT 列序一致补 tags（enabled 前）；tags_normalized_json 单一规范化源（列写入与 server_fts_text 同源，create/update 均在事务内，bind 对位正确）；like_search 第三 bind 对位正确；map_row 坏 JSON 告警降级 untagged 不炸整表——正确。
- services/fts_service.rs：Servers text_columns 补 tags，rebuild 与写路径 token 一致——正确。
- services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable 无条件剥离、nullable===true+string type → [T,"null"]/["null"]、递归键集 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不递归不改写）；深度帽 128 为必要桌面增强；normalize_spec_nullable 跳过 example/examples/default/enum/const + schemas/definitions 注册表——正确。
- services/settings_import.rs：RawServerConfig 补 tags；非数组 serde 级失败、非法条目告警丢弃（lenient 有意设计，DB 不变式由 create() 兜底）——正确。
- services/rmcp_bridge.rs：改动集不含该文件（git status 确认），无回归面。
- commands/servers.rs：server_matches_tag 空键全匹配/大小写不敏感精确/untagged 不命中（3 测试）；tag 过滤在 status 过滤后、分页前；token 计数 hay 含 tags；to_connection_relevant 白名单加 tags（编辑标签不触发重连）；search_servers 已注册于 lib.rs:488——正确。
- commands/config.rs：get_server_config_for_copy 与 export_settings 两处导出 tags——正确。
- mcp/openapi_transport.rs：connect 时 spec 预规范化（call-time jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（幂等双保险）——正确。
- rag/service.rs：builtin_server_info 补 tags: None——正确。

前端（16 文件）：
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐行 diff 仅注释差异，逻辑 0 差异——正确。
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅注释差异；IME isComposing/keyCode 229、Backspace 删尾、maxLength=64、datalist——正确。
- utils/serverFilters.ts：tag 默认 ''，先 tag 后 query，haystack 含 tags；selectServerPage 透传——正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 侧归一 None，不污染）——正确。
- utils/jsonImport.ts：KNOWN_KEYS 补 tags；与 origin jsonImport 逐语义对齐（非数组/非字符串拒绝、超长拒绝、空归一不写）——正确。
- utils/tauriClient.ts：search_servers 映射补 tag 默认 ''——正确。
- types/index.ts：ServerConfig.tags?/ServerFormData.tags?——正确。
- ServerForm.tsx：initialData tags 归一入 formData；TagInput 建议来自 allServers——正确。
- ServerCard.tsx：getServerTagList 防御渲染 hub-tag（tags 已去重，key 唯一）——正确。
- JSONImportForm.tsx：预览 tags join——正确。
- contexts/ServerContext.tsx：hasLoadedServers 三态（初始 false/成功 true/无服务器 false），与 origin 三处调用位同构——正确。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions 基于 filter 后可见集 + 选中项兜底、shouldClearTagFilter 自动清除、后端搜索路径透传 tagFilter（apiPost body 含 tag，tauriClient 映射齐备）；与 origin ServersPage diff 结构同位（桌面多 typeFilteredServers/后端搜索路径为桌面特有，语义等价）——正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 同构——正确。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致——正确。

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备（diff 逐条核验 6/6，en 文案与 origin 一致）。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 为既有功能描述更新，与本轮改动集无冲突。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi 55 passed。

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；历史已记录 [L] 项（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 不逐条过滤非法 tag 条目、settings_import lenient vs origin throw）维持不修裁定。

## Round 89（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取全部 diff 全文 + serverTags.ts/TagInput.tsx 全文 + origin 3edd3ba/6f9b1ca 对应源码逐段对照）：

Rust（10 文件）：
- db/migration.rs：TARGET_VERSION 42 + apply_migration 分派 + migrate_v42 pragma_table_info 幂等守卫；测试含 set_version 回退重跑验证 skip 分支与列完整性——正确。
- models/server.rs：tags skip_serializing_if=Option::is_none（serde 往返不污染 connection-relevant diff，测试覆盖）；normalize_tags trim/split_whitespace 折叠/UTF-16 长度（对齐 JS String.length）/大小写去重/空→None/超长 Err——与 origin normalizeServerTags 语义一致，正确。
- services/server_service.rs：7 处 SELECT 列序一致补 tags（enabled 前）；tags_normalized_json 单一规范化源（列写入与 server_fts_text 同源，create/update 均事务内，bind 对位正确）；like_search 第三 bind 对位正确；map_row 坏 JSON 告警降级 untagged 不炸整表——正确。
- services/fts_service.rs：Servers text_columns 补 tags，rebuild 与写路径 token 一致——正确。
- services/openapi_schema.rs：from_openapi_schema 与 origin src/utils/openApiSchema.ts fromOpenApiSchema 逐语义对齐（nullable 无条件剥离、nullable===true+string type → [T,"null"]/["null"]、递归键集 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不递归不改写）；深度帽 128 为必要桌面增强（Rust 栈溢出 abort 不可捕获）；normalize_spec_nullable 跳过 example/examples/default/enum/const + schemas/definitions 注册表——正确。
- services/settings_import.rs：RawServerConfig 补 tags；非数组 serde 级失败、非法条目告警丢弃（lenient 有意设计，DB 不变式由 create() 兜底）——正确。
- services/rmcp_bridge.rs：改动集不含该文件（git status 确认）；其 get_info 的 ServerConfig 为 rmcp 类型非本模型，无回归面。
- commands/servers.rs：server_matches_tag 空键全匹配/大小写不敏感精确/untagged 不命中（3 测试）；tag 过滤在 status 过滤后、分页前；token 计数 hay 含 tags；to_connection_relevant 白名单加 tags（编辑标签不触发重连）；search_servers 已注册 lib.rs:488——正确。
- commands/config.rs：get_server_config_for_copy 与 export_settings 两处导出 tags（null→settings_import None 往返闭合）——正确。
- mcp/openapi_transport.rs：connect 时 spec 预规范化（call-time jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（幂等双保险）——正确。
- rag/service.rs：builtin_server_info 补 tags: None——正确。capability_snapshot_service 测试 cfg 走 serde 默认，无需补。

前端（16 文件）：
- utils/serverTags.ts（新）：与 origin 逐行 diff（去注释/空行）0 差异——正确。
- components/ui/TagInput.tsx（新）：与 origin 逐行 diff 0 差异；IME isComposing/keyCode 229、Backspace 删尾、maxLength=64、datalist——正确。
- utils/serverFilters.ts：tag 默认 ''，先 tag 后 query，haystack 含 tags；selectServerPage 透传——正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 侧归一 None）——正确。
- utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝（JS length=UTF-16 与 Rust 一致）、空归一不写——正确。
- utils/tauriClient.ts：search_servers 映射补 tag 默认 ''；apiPost body 透传链闭合——正确。
- types/index.ts：ServerConfig.tags?/ServerFormData.tags?——正确。
- ServerForm.tsx：initialData tags 归一入 formData；TagInput 建议来自 allServers——正确。
- ServerCard.tsx：getServerTagList 防御渲染 hub-tag（tags 已去重，key 唯一）——正确。
- JSONImportForm.tsx：预览 tags join——正确。
- contexts/ServerContext.tsx：hasLoadedServers 三态（初始 false/成功 true/无服务器 false）——正确。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions 基于 filter 后可见集 + 选中项兜底、shouldClearTagFilter 自动清除、后端搜索路径透传 tagFilter；与 origin ServersPage 同构（桌面 typeFilteredServers 替代 allServers 为 builtin 排除的桌面特有，语义等价）——正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 同构——正确。
- ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致——正确。

其他：
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新全部齐备（6/6 逐条核验）。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能描述与代码现状相符。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi 55 passed。

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。origin parity（#1507/#1482/#1492/#1504）本轮以 origin 源码逐段重核全部通过；历史已记录 [L] 项（jsonImport null 容忍偏差、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 不逐条过滤非法 tag 条目、settings_import lenient vs origin throw）维持不修裁定。

## Round 90（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff + 相关上下文 + origin 对照）：

- src-tauri/src/db/migration.rs：v42 迁移 pragma 幂等守卫 + 直插 NULL 语义 + 回退版本重跑 skip 分支测试；与 origin 0009-server-tags.sql 对齐。✅ 无问题。
- src-tauri/src/models/server.rs：tags Option<Vec<String>>（skip_serializing_if None，serde 往返测试覆盖）；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度 ≤64（与 JS String.length 语义一致）/空→None。✅ 无问题。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags 列、create/update 写 tags_normalized_json（规范化单源，FTS 文本与列一致）、like_search 加 COALESCE(tags,'[]') LIKE 第三 bind、map_row 防御性解析（坏 JSON 告警降级为 untagged，不炸整表）。✅ 无问题。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags（JSON 列分词后与 server_fts_text 空格拼接 token 一致），修复 rebuild 抹标签。✅ 无问题。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable+string type→type 数组、递归键集合一致、example/default/enum 不在递归键中故不改写）；两个 128 深度帽防原生栈溢出；normalize_spec_nullable 跳过 example/examples/default/enum/const 键、覆盖 schema/schemas/definitions。测试含深嵌套有界性。✅ 无问题。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非法整表丢弃并告警，DB 不变量由 create() 再兜底），与 origin 宽松策略一致。✅ 无问题。
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化（call-time jsonschema 校验一致）+ list_tools 输入 schema 再过 from_openapi_schema（幂等，双保险）。✅ 无问题。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配非空键）、search_servers 新增 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 白名单含 tags（改标签不触发重连）。测试覆盖三态。✅ 无问题。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 tags 字段，与 settings_import 读回对称。✅ 无问题。
- src-tauri/src/rag/service.rs：builtin ServerConfig 补 tags: None（编译必需）。✅ 无问题。
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅ 无问题。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 query。✅ 无问题。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags(formData.tags)（空数组→Rust 端归一 None）。✅ 无问题。
- frontend/src/utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空列表不写）。[L] 与 origin 微差：`config.tags != null` 会静默跳过 `tags: null`，origin `!== undefined` 会报 issue；行为更宽容，无功能风险。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅ 无问题。
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅ 无问题。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐字节一致（Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、maxLength 64）。✅ 无问题。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 初始 tags normalize + 建议来自 allServers。✅ 无问题。
- frontend/src/components/ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）。✅ 无问题。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。✅ 无问题。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true / 无服务器 false），供 tag 失效清除判定。✅ 无问题。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、后端搜索透传 tag、tagOptions/allTagOptions、shouldClearTagFilter 自动清除。✅ 无问题。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504 镜像，数值型 value 判断成立）。✅ 无问题。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492 镜像，CSS 类已存在）。✅ 无问题。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语全齐。✅ 无问题。
- 版本四源（package.json/frontend/Cargo.toml/tauri.conf.json）= 26.11.15 一致；doc/upgrade/26.11.15.md 与 AGENTS.md §4.4 台账/第三十轮记录一致。✅ 无问题。

验证：cargo test --lib（tag/v42/openapi/nullable 相关 64 passed）；vitest serverTags/serverFilters/serverTagsImport 32 passed；tsc --noEmit 0 错。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 与 origin `!== undefined` 存在微差：导入 JSON 中 `tags: null` 被静默忽略而非生成 issue 提示。建议（可选）：改为 `config.tags !== undefined` 以逐字对齐 origin 的报错行为；无功能风险，可不修。

## Round 91（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/源码 + origin 对照）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 42、apply_migration 分派、migrate_v42 pragma_table_info 幂等守卫 + ALTER ADD COLUMN tags TEXT（NULL=untagged）；测试覆盖直插 NULL/写 JSON/回退版本重跑 skip 分支。与 origin 0009-server-tags.sql 对齐。✅ 无问题。
- src-tauri/src/models/server.rs：tags Option<Vec<String>>（serde default + skip_serializing_if None，往返测试）；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度 ≤64（对齐 JS String.length）/空→None；与 origin serverConfigPersistence.normalizeServerTags 逐语义对照一致。✅ 无问题。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags 列；create/update 经 tags_normalized_json 单源规范化（FTS 文本与列一致）；like_search 第三 bind COALESCE(tags,'[]') LIKE；map_row 坏 JSON 告警降级 untagged 不炸整表。✅ 无问题。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags（JSON 分词 token 与 server_fts_text 空格拼接一致），修复 rebuild 抹标签。✅ 无问题。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable+string type→type 数组、递归键集合 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、example/default/enum 不改写）；桌面额外 128 深度帽（origin JS RangeError 可捕获 vs Rust 栈溢出 abort，合理加固）；normalize_spec_nullable 跳过 example/examples/default/enum/const、覆盖 schema/schemas/definitions。测试含深嵌套有界性。✅ 无问题。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入 normalize（非法整表丢弃告警，create() 再兜底），与 origin 宽松策略一致。✅ 无问题。
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输入 schema 再过 from_openapi_schema（幂等双保险）。✅ 无问题。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配非空键）；search_servers 新增 tag 参数（分页前过滤、hay 含 tags）；to_connection_relevant 白名单含 tags（改标签不触发重连）。测试三态覆盖。✅ 无问题。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 tags，与 settings_import 读回对称。✅ 无问题。
- src-tauri/src/rag/service.rs：builtin ServerConfig 补 tags: None（编译必需）。✅ 无问题。
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行 diff 一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅ 无问题。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 过滤先于 query，haystack 含 tags。✅ 无问题。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✅ 无问题。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；校验非数组/非字符串/超长拒绝、空列表不写。[L] 与 origin 微差：`config.tags != null` 静默跳过 `tags: null`，origin `!== undefined` 会报 issue；更宽容，无功能风险。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅ 无问题。
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅ 无问题。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、maxLength 64、onBlur commit）。✅ 无问题。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 初始 tags normalize + 建议来自 allServers。✅ 无问题。
- frontend/src/components/ServerCard.tsx：getServerTagList 标签展示。✅ 无问题。
- frontend/src/components/JSONImportForm.tsx：预览 tags join。✅ 无问题。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 三态（初始 false/成功 true/无服务器 false）。✅ 无问题。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一、replace）、tabCounts 联动、tagOptions 基于 filter 后可见集 + 选中项兜底、shouldClearTagFilter 自动清除、后端搜索透传 tagFilter；与 origin ServersPage 同构（typeFilteredServers 替代 allServers 为 builtin 排除的桌面特有，语义等价）。✅ 无问题。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504 镜像）。✅ 无问题。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492 镜像）。✅ 无问题。
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语逐条核验齐备。✅ 无问题。
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）= 26.11.15 一致。✅
- doc/upgrade/26.11.15.md：4 镜像 + 17 不镜像条目与 AGENTS.md §4.4 台账一致；README.md 功能描述与代码现状相符。✅

验证（本轮实跑）：cargo test --lib tag 9 passed、openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。历史已记录 [L] 项（jsonImport `!= null` vs origin `!== undefined`、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 不逐条过滤非法 tag 条目、settings_import lenient vs origin throw）维持不修裁定。

## Round 92（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/源码 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对照）：

- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42、apply_migration 分派补 42、migrate_v42 用 pragma_table_info 幂等守卫 + ALTER ADD COLUMN tags TEXT（NULL=untagged）；测试覆盖直插 NULL/写 JSON/回退版本重跑 skip 分支。与 origin 0009-server-tags.sql 对齐。✅ 无问题。
- src-tauri/src/models/server.rs：tags Option<Vec<String>>（serde default + skip_serializing_if None，往返测试含 None 省略）；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度 ≤64（对齐 JS String.length）/空→None；与 origin serverConfigPersistence.normalizeServerTags 逐语义对照一致。✅ 无问题。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags 列；create/update 经 tags_normalized_json 单源规范化（FTS 文本与列一致）；like_search 第三 bind COALESCE(tags,'[]') LIKE；map_row 坏 JSON 告警降级 untagged 不炸整表（origin readStoredServerTags 为逐条过滤，桌面整表丢弃——历史已记录 [L]，维持不修）。✅ 无新问题。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags（JSON 分词 token 与 server_fts_text 空格拼接一致），修复 rebuild 抹标签。✅ 无问题。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable+string type→type 数组、type:"null"→["null"]、递归键 properties/items/additionalProperties/not/allOf/anyOf/oneOf 一致、example/default/enum 不改写、非对象透传）；桌面额外 128 深度帽（origin JS RangeError 可捕获 vs Rust 栈溢出 abort，合理加固，测试验证链完整存活+帽内未转换）；normalize_spec_nullable 跳过 example/examples/default/enum/const、覆盖 schema/schemas/definitions，测试含 swagger definitions 与 nullable:false。✅ 无问题。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入 normalize（非法整表丢弃告警，create() 再兜底），与 origin 宽松策略一致（origin 非数组 throw 中止导入，桌面 serde 类型不匹配同样中止）。✅ 无问题。
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输入 schema 再过 from_openapi_schema（幂等双保险）；origin 仅在 generateInputSchema 处包一层，桌面等价+加固。✅ 无问题。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配非空键）；search_servers 新增 tag 参数（分页前过滤、hay 含 tags join）；to_connection_relevant 白名单含 tags（改标签不触发重连，对齐 origin comparable 剥离 tags）。测试三态覆盖。✅ 无问题。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 tags，与 settings_import 读回对称（export 产生 "tags": null 由前端导入 null 容忍承接）。✅ 无问题。
- src-tauri/src/rag/service.rs：builtin ServerConfig 补 tags: None（编译必需）。✅ 无问题。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行 diff 仅差镜像注释（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅ 无问题。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 过滤先于 query，haystack 含 tags——与 origin diff 逐行一致。✅ 无问题。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)——与 origin 一致。✅ 无问题。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；校验非数组/非字符串/超长拒绝、空列表不写。[L]（历史已记录）`config.tags != null` vs origin `!== undefined`：导入 `tags: null` 静默跳过而非报 issue——桌面 export_settings 会产出 "tags": null，此宽容是刻意的往返对称（有专门测试 "treats null tags as unset"），维持不修。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅ 无问题。
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅ 无问题。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅差镜像注释（Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、datalist、maxLength 64、onBlur commit、removeTag aria）。✅ 无问题。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 初始 tags normalize + 建议来自 allServers（useServerContext）——与 origin 结构一致。✅ 无问题。
- frontend/src/components/ServerCard.tsx：getServerTagList 标签展示（hub-tag 类存在于 index.css）。✅ 无问题。
- frontend/src/components/JSONImportForm.tsx：预览 tags join——与 origin 一致。✅ 无问题。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 三态（初始 false/成功 true/无服务器 false）——与 origin diff 一致。✅ 无问题。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一、replace）、tabCounts 联动、后端搜索透传 tagFilter、tagOptions 基于 filter 后可见集 + 选中项兜底、shouldClearTagFilter 自动清除；与 origin ServersPage 同构（typeFilteredServers 替代 allServers 为 builtin 排除的桌面特有，语义等价；桌面额外把 tag 透传后端搜索，origin 纯客户端——桌面增强，一致）。✅ 无问题。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（3ca8eb0 #1504 镜像，数值型 value 判断成立）。✅ 无问题。
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4 #1492 镜像，CSS 类已存在）。✅ 无问题。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语逐条核验齐备（en/es/fr/tr/vi/zh）。✅ 无问题。
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）= 26.11.15 一致；双 lockfile 同步。✅
- doc/upgrade/26.11.15.md：4 镜像（3edd3ba/6f9b1ca/8758fb4/3ca8eb0）+ 不镜像条目与 AGENTS.md §4.4 台账（基线 874b72a、21 commit 评估）一致；README.md 功能描述与代码现状相符。✅
- 新增测试文件（serverTags.test.ts/serverFilters.test.ts/serverTagsImport.test.ts）：覆盖 normalize/过滤/导入校验/null 容忍/payload 归一。✅

验证：本轮为只读复核，未重跑测试（Round 91 已实跑 cargo test --lib 与 vitest 32 passed、tsc 0 错，改动集未变）。

新发现列表：全量审查无新发现（无 [H]/[M]/[L]）。历史已记录 [L] 项（jsonImport `!= null` vs origin `!== undefined`——本轮确认其为 export 往返对称的刻意设计并有测试锁定、like_search JSON 结构字符子串命中、from_openapi_schema 不递归 prefixItems/contains——与 origin 同限、normalize_spec_nullable 跳过键内属性名歧义、map_row 整表丢弃 vs origin 逐条过滤、settings_import lenient vs origin throw）维持不修裁定。

## Round 93

逐文件结论（本轮全新上下文逐文件逐 hunk 实读，origin 3edd3ba/6f9b1ca 对照）：

- src-tauri/src/db/migration.rs：v42 迁移 pragma 幂等守卫 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。✅
- src-tauri/src/models/server.rs：tags 字段 serde skip_serializing_if/None 往返、normalize_tags UTF-16 长度语义与 origin String.length 对齐、空→None。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update tags_normalized_json 单一规范化源、FTS 文本与列写入一致、map_row 坏 JSON 防御降级为 untagged（warn 不失败）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags，与 server_fts_text 写路径 token 一致（rebuild 不再抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 剥离/type 数组/递归键集/example-default-enum 不改写），新增 128 深度帽（origin JS RangeError → Rust abort 的必要加固）；normalize_spec_nullable 跳过 example/examples/default/enum/const 键。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化，非法整表丢弃 + warn（lenient 设计有注释说明，与前端 JSON 导入 reject 形成对照）。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输出 from_openapi_schema 双重规范化——验证了幂等（二次应用 nullable 已剥离、type 已数组，无变化），广告与调用时验证一致。✅
- src-tauri/src/commands/servers.rs：server_matches_tag 大小写不敏感精确匹配/空键全匹配/untagged 不命中、search_servers 新 tag 参数在分页前过滤、hay 计数含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连）。✅
- src-tauri/src/commands/config.rs：copy/export 两处导出补 tags。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行对齐（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- frontend/src/utils/serverFilters.ts：tag 参数 + haystack 含 tags，空 tag 全通过。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 归一 None，往返一致）。✅
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串 reject、超长 reject（normalizeTags 不裁长度，长度检查后置正确）、空数组不写入。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''，旧调用方无需改动。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、maxLength=64（UTF-16 与 Rust 一致）、datalist 建议排除已选、onBlur 提交。✅
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 初始 normalizeTags + 建议来自 allServers。✅
- frontend/src/components/ServerCard.tsx：标签展示（key=tag，已去重无冲突）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无 tauri 置 false），供 tag 失效自动清除门控。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tagFilter 经 tagKey 归一、tabCounts 联动、后端/客户端双路径透传、shouldClearTagFilter 自动清除（allServers 门控避免误清）。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 镜像）。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 镜像）。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 全部齐备（en/zh/es/fr/tr/vi 逐一核对）。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）：26.11.15 一致；Cargo.lock/package-lock 同步。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：第三十轮记录、台账追加、基线 874b72a，与实际改动一致。✅
- README.md：功能描述刷新（非本轮镜像项，属文档维护，无 parity 问题）。

验证：本轮实跑 vitest（serverTags/serverFilters/serverTagsImport 3 文件 32 passed）与 cargo test --lib tag（9 passed）、cargo test --lib openapi（55 passed）。

新发现列表：全量审查无新发现。历史 [L] 项（normalize_spec_nullable 跳过键与真实 schema 属性名歧义——属性名为 "example"/"default" 等时 spec 预规范化漏转但 list_tools 的 from_openapi_schema 兜底覆盖广告侧，仅调用时验证侧存在理论缺口；from_openapi_schema 不递归 prefixItems/contains——与 origin 同限）维持不修裁定。

## Round 94（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff + 关键源文件 + origin 对照）：
- src-tauri/src/db/migration.rs：v42 servers.tags TEXT 列，pragma 幂等守卫 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。✅
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64 与 origin String.length 语义一致、空→None）+ 4 测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT/INSERT/UPDATE 补 tags；tags_normalized_json 单一规范化源（FTS 文本与列写入同源）；like_search 加 COALESCE(tags,'[]') LIKE 第三 bind；map_row 防御性读（坏 JSON warn→untagged，不炸整表）。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags，与 server_fts_text 写路径 token 一致（rebuild 不再抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 走 `_` 臂不改写——与 origin openApiSchema.ts 逐语义对照一致）+ 128 深度帽（防原生栈溢出，origin JS RangeError 可捕获故 Rust 需显式帽）；normalize_spec_nullable（schema/schemas/definitions 转换，example/examples/default/enum/const 跳过）。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，DB 不变式由 create() 再兜底）。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等双保险，广告侧与调用时验证侧一致）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers 新 tag 参数（分页前过滤）+ hay 含 tags + connection_relevant 剥离 tags（编辑标签不触发重连）+ 3 测试。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter，与 origin serverConfigPersistence.ts 语义对齐（前端侧 lenient 不抛错，长度校验由调用方承担）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空→[]→Rust 归一 None，往返一致）。✅
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串 reject、超长 reject（normalizeTags 后置长度检查正确，空白折叠后再量长）、空数组不写入。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、maxLength=64、datalist 排除已选、onBlur 提交、重复提交静默（next.length 不变不触发 onChange）。✅
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 初始 normalizeTags + 建议来自 allServers。✅
- frontend/src/components/ServerCard.tsx：标签展示（key=tag，来源已去重）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功 true / 无 tauri false）门控 tag 自动清除。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tagKey 归一、tabCounts 联动、后端/客户端双路径透传、shouldClearTagFilter（allServers 全集门控防误清）。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0）。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4）。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言逐一核对齐备。✅
- 版本四源 26.11.15 一致（package.json/frontend/Cargo.toml/tauri.conf.json + lock 文件）。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：第三十轮记录/台账/基线 874b72a 与改动一致。✅
- README.md：功能描述刷新（文档维护，无 parity 问题）。

验证（本轮实跑）：cargo check 0 错；cargo test --lib tag 9 passed、cargo test --lib openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed；tsc --noEmit 0 错。

新发现列表：全量审查无新发现。维持历史不修裁定：normalize_spec_nullable 跳过键与真实 schema 属性名同名时的理论缺口（list_tools 侧 from_openapi_schema 兜底覆盖广告侧）；from_openapi_schema 不递归 prefixItems/contains（与 origin 同限）。

## Round 95（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff 全文 + 关键源文件 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对照）：
- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42，migrate_v42 pragma 幂等守卫 + skip 分支测试（rewind 版本戳重跑验证）。✅
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None，serde 往返测试）；normalize_tags 与 origin normalizeServerTags 逐语义对照（trim/空白折叠/空跳过/大小写去重/UTF-16 ≤64 对齐 JS String.length/超长 Err 对齐 throw/空→None）。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT/INSERT/UPDATE 补 tags；tags_normalized_json 单一规范化源（FTS 文本与列写入同源）；like_search 第三 bind COALESCE(tags,'[]') LIKE；map_row 防御性读（坏 JSON warn→untagged 不炸整表）。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags，与 server_fts_text 空格拼接 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐行对照（nullable 剥离/type 数组/递归键集/example 等非 schema 键不动——origin 靠只递归白名单键实现，Rust `_` 臂等价）；128 深度帽为 Rust 特有加固（原生栈溢出 abort 不可捕获，origin JS RangeError 可捕获），测试验证超深链完整存活且帽内转换、帽外透传。normalize_spec_nullable 为桌面侧额外加固（origin #1482 仅 list_tools 侧），schema/schemas/definitions 转换 + example/examples/default/enum/const 跳过。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后预规范化 + list_tools input_schema 再过 from_openapi_schema，广告侧与调用时验证侧一致（幂等双保险）。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底）；非数组 serde 层报错中止整次导入，与 origin normalizeServerTags throw 语义一致。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers tag 参数（分页前过滤）+ hay 含 tags + connection_relevant 剥离 tags（对照 origin comparable() 剥 tags 一致）+ 3 测试。✅
- src-tauri/src/commands/config.rs：copy/export 两处补 tags。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 同名文件逐行 diff 一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 一致（仅多镜像注释）；IME/Backspace/maxLength/datalist 语义同源。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数 + haystack 含 tags，与 origin 一致。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空→[]→Rust 归一 None，往返一致。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串 reject、normalizeTags 后置长度检查（与 origin 同位置同语义）、空数组不写入。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 初始 normalizeTags + 建议来自 allServers（origin 同构）。✅
- frontend/src/components/ServerCard.tsx：标签展示（key=tag，来源大小写去重保证 key 唯一）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功 true/无 tauri false）门控 tag 自动清除，与 origin 同名状态一致。✅
- frontend/src/pages/ServersPage.tsx：与 origin 3edd3ba 同 hunk 逐段对照（?tag= replace 持久化、tagKey 归一、tabCounts、tagOptions、shouldClearTagFilter effect）；桌面差异（typeFilteredServers 基底、后端搜索路径透传 tag、deps 含 tagFilter）均为既有架构适配，无遗漏。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 镜像，ActivityPage 三元嵌套正确）。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 镜像）。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言逐一核对齐备（en/zh/es/fr/tr/vi）。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）26.11.15 一致，lock 文件同步。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：第三十轮记录、台账追加、基线 874b72a，与实际改动一致。✅
- README.md：功能描述刷新（文档维护，无 parity 问题）。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed；cargo test --lib tag 9 passed、cargo test --lib openapi 55 passed；tsc --noEmit 0 错。

新发现列表：全量审查无新发现。维持历史不修裁定：normalize_spec_nullable 跳过键与真实 schema 属性名同名时的理论缺口（list_tools 侧 from_openapi_schema 兜底覆盖广告侧）；from_openapi_schema 不递归 prefixItems/contains（与 origin 同限）。

## Round 96（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff 全文 + 新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 对照）：
- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42，migrate_v42 pragma_table_info 幂等守卫 + skip 分支测试（rewind 版本戳重跑验证列完好）。✅
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）；normalize_tags 与 origin normalizeServerTags 逐语义对照（trim/空白折叠/空跳过/大小写去重/UTF-16 ≤64 对齐 JS String.length/超长 Err/空→None）+ serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT/INSERT/UPDATE 补 tags；tags_normalized_json 单一规范化源（FTS 文本与列写入同源）；like_search 第三 bind COALESCE(tags,'[]') LIKE；map_row 防御性读（坏 JSON warn→untagged 不炸整表）。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags，与 server_fts_text 空格拼接 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable 剥离/type 数组/递归白名单键/example-default-enum 不改写）+ 128 深度帽（Rust 原生栈溢出 abort 不可捕获，必要加固，测试验证帽内转换/帽外透传）；normalize_spec_nullable（schema/schemas/definitions 转换 + example/examples/default/enum/const 跳过）。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底；非数组 serde 层中止整次导入，与 origin throw 语义一致）。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等双保险，广告侧与调用时验证侧一致）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers tag 参数（分页前过滤）+ hay 含 tags + to_connection_relevant 剥离 tags（对照 origin comparable() 一致，编辑标签不触发重连）+ 3 测试。✅
- src-tauri/src/commands/config.rs：copy/export 两处导出补 tags。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 同名文件逐行 diff 一致（仅多镜像注释）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 一致（仅多镜像注释）；IME/Backspace/maxLength/datalist/onBlur 语义同源。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage tag 参数 + haystack 含 tags，空 tag 全通过，与 origin 一致。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空→[]→Rust 归一 None，往返一致。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串 reject、normalizeTags 后置长度检查（与 origin 同位置同语义）、空数组不写入。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''（与 Rust search_servers 新参数对齐）。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 初始 normalizeTags + 建议来自 allServers（origin 同构）。✅
- frontend/src/components/ServerCard.tsx：标签展示（key=tag，来源大小写去重保证 key 唯一）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功 true/无 tauri false）门控 tag 自动清除，与 origin 同名状态一致。✅
- frontend/src/pages/ServersPage.tsx：与 origin 3edd3ba 同 hunk 逐段对照（?tag= replace 持久化、tagKey 归一、tabCounts、tagOptions、shouldClearTagFilter effect）；桌面差异（typeFilteredServers 基底、后端搜索路径透传 tag、deps 含 tagFilter）均为既有架构适配，无遗漏。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 镜像，ActivityPage 三元嵌套正确）。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 镜像）。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言逐一核对齐备（en/zh/es/fr/tr/vi）。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）26.11.15 一致，lock 文件同步。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：第三十轮记录、台账追加、基线 874b72a，与实际改动一致。✅
- README.md：功能描述刷新（文档维护，无 parity 问题）。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed；cargo test --lib tag 9 passed、cargo test --lib openapi 55 passed；tsc --noEmit 0 错。

新发现列表：全量审查无新发现。维持历史不修裁定：normalize_spec_nullable 跳过键与真实 schema 属性名同名时的理论缺口（list_tools 侧 from_openapi_schema 兜底覆盖广告侧）；from_openapi_schema 不递归 prefixItems/contains（与 origin 同限）。

## Round 97（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff 全文 + 新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码对照）：
- src-tauri/src/db/migration.rs：TARGET_VERSION 42，migrate_v42 pragma_table_info 幂等守卫；测试含 rewind 版本戳重跑验证 skip 分支与列完好。✅
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）；normalize_tags 与 origin normalizeServerTags 逐语义对照（trim/空白折叠/空跳过/大小写去重/UTF-16 ≤64 对齐 JS String.length/超长 Err/空→None）+ serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT/INSERT/UPDATE 补 tags；tags_normalized_json 单一规范化源（FTS 文本与列写入同源）；like_search 第三 bind COALESCE(tags,'[]')；map_row 坏 JSON warn→untagged 防御读。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags，与 server_fts_text 空格拼接 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable 剥离/type 数组/递归白名单键/example-default-enum 不改写）+ 128 深度帽（Rust 栈溢出 abort 不可捕获，必要加固）；normalize_spec_nullable（schema/schemas/definitions + example/examples/default/enum/const 跳过）。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底；非数组 serde 层中止整次导入，与 origin throw 语义一致）。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等双保险）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers tag 参数（分页前过滤）+ hay 含 tags + to_connection_relevant 剥离列表确认含 "tags"（对照 origin comparable() 一致）+ 3 测试。✅
- src-tauri/src/commands/config.rs：copy/export 两处导出补 tags。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 同名文件 diff 仅空行差异，逐行一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin diff 仅空行差异；IME/Backspace/maxLength/datalist/onBlur 语义同源。✅
- frontend/src/utils/serverFilters.ts：与 origin 同文件逐行一致（tag 参数 + haystack 含 tags + selectServerPage 透传）。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空→[]→Rust 归一 None，往返一致。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串 reject、normalizeTags 后置长度检查（与 origin 同位置同语义）、空数组不写入。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 初始 normalizeTags + 建议来自 allServers（origin 同构）。✅
- frontend/src/components/ServerCard.tsx：标签展示（key=tag，来源大小写去重保证 key 唯一）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 门控 tag 自动清除，与 origin 同名状态一致。✅
- frontend/src/pages/ServersPage.tsx：与 origin 3edd3ba 同 hunk 逐段对照（?tag= replace、tagKey 归一、tabCounts、tagOptions、shouldClearTagFilter effect）；桌面差异（typeFilteredServers 基底、后端搜索透传 tag、deps 含 tagFilter）均为既有架构适配。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 镜像，ActivityPage 三元嵌套正确）。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 镜像）。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言逐一核对齐备。✅
- 版本四源 26.11.15 一致，lock 文件同步。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：第三十轮记录、台账追加、基线 874b72a，与实际改动一致。✅
- README.md：功能描述刷新（文档维护）。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed；cargo test --lib tag 9 passed、cargo test --lib openapi 55 passed。

新发现列表：全量审查无新发现。维持历史不修裁定：normalize_spec_nullable 跳过键与真实 schema 属性名同名时的理论缺口（list_tools 侧 from_openapi_schema 兜底覆盖广告侧）；from_openapi_schema 不递归 prefixItems/contains（与 origin 同限）。

## Round 98（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff 全文 + 新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照）：
- src-tauri/src/db/migration.rs：TARGET_VERSION 42；migrate_v42 用 pragma_table_info 幂等守卫，NULL=untagged 语义与 origin 0009-server-tags.sql 一致；测试含 rewind 版本戳重跑验证 skip 分支且列数据完好。✅
- src-tauri/src/models/server.rs：tags 字段 skip_serializing_if None；normalize_tags 与 origin normalizeServerTags 逐语义对照（trim/空白折叠/空跳过/大小写去重/UTF-16 ≤64 对齐 JS String.length/超长 Err/空→None）+ serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT/INSERT/UPDATE 补 tags；tags_normalized_json 单一规范化源（FTS 文本与列写入同源，避免 rebuild 抹标签）；like_search 第三 bind COALESCE(tags,'[]')；map_row 坏 JSON warn→untagged 防御读（对应 origin readStoredServerTags 宽松语义）。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags，与 server_fts_text 空格拼接 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin src/utils/openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable 剥离/type 数组/仅递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf——example/default/enum 天然不被改写，与 origin 同构）+ 128 深度帽（Rust 栈溢出 abort 不可捕获，必要加固，测试验证超深链路存活）；normalize_spec_nullable（schema/schemas/definitions + example/examples/default/enum/const 跳过）。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底；非数组 serde 层中止整次导入）——与 origin 导入路径 readStoredServerTags 的宽松丢弃语义一致。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等双保险；origin 侧在 openapi.ts:742 工具生成处做同型转换）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers tag 参数（分页前过滤，builtin 无标签被排除与 origin 一致）+ hay 含 tags + to_connection_relevant 剥离列表确认含 "tags"（origin CONNECTION_RELEVANT_CONFIG_FIELDS 白名单不含 tags，语义等价）+ 3 测试。✅
- src-tauri/src/commands/config.rs：copy/export 两处导出补 tags。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 同名文件 diff 仅注释两行差异，逻辑逐行一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin diff 仅注释差异；IME/Backspace/maxLength/datalist/onBlur 语义同源。✅
- frontend/src/utils/serverFilters.ts：与 origin 逐行一致（tag 参数 + haystack 含 tags + selectServerPage 透传）。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空→[]→Rust 归一 None，往返一致（origin 同位置同语义）。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串 reject、normalizeTags 后置长度检查（与 origin 同位置同语义）；`!= null` vs origin `!== undefined` 的差异使显式 null tags 被跳过而非报错——与 origin 持久层 normalizeServerTags(null)→undefined 一致，非缺陷。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 初始 normalizeTags + 建议来自 allServers（与 origin ServerForm 699-713 逐行同构）。✅
- frontend/src/components/ServerCard.tsx：标签展示与 origin 636-643 逐行一致（key=tag，来源大小写去重保证 key 唯一）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags 与 origin 218-221 一致。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功 true/无 tauri false）门控 tag 自动清除，与 origin 同名状态一致。✅
- frontend/src/pages/ServersPage.tsx：与 origin 同 hunk 逐段对照（?tag= replace 持久化、tagKey 归一、tabCounts、tagOptions、shouldClearTagFilter effect）；桌面差异（typeFilteredServers 基底、后端搜索路径透传 tag、deps 含 tagFilter）均为既有架构适配，无遗漏。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 镜像，ActivityPage 三元嵌套正确）。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 镜像）。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言逐一核对齐备（en/zh/es/fr/tr/vi）。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）26.11.15 一致，Cargo.lock mcphub 26.11.15、两 package-lock 同步。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：第三十轮记录、台账追加、基线 874b72a，与实际改动一致。✅
- README.md：功能描述刷新（文档维护，无 parity 问题）。✅
- 新增测试文件（serverTags.test.ts 10 / serverFilters.test.ts 8 / serverTagsImport.test.ts 14）：断言覆盖规范化/过滤/导入校验主路径与边界。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed；cargo test --lib tag 9 passed、cargo test --lib openapi 55 passed。

新发现列表：全量审查无新发现。维持历史不修裁定：normalize_spec_nullable 跳过键与真实 schema 属性名同名时的理论缺口（list_tools 侧 from_openapi_schema 兜底覆盖广告侧）；from_openapi_schema 不递归 prefixItems/contains（与 origin 同限）。

## Round 99（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff 全文 + 新文件全文 + origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照）：
- src-tauri/src/db/migration.rs：TARGET_VERSION 42；migrate_v42 pragma_table_info 幂等守卫，NULL=untagged 与 origin 0009-server-tags.sql 一致；测试含 rewind 版本戳重跑验证 skip 分支且列数据完好。✅
- src-tauri/src/models/server.rs：tags skip_serializing_if None；normalize_tags 与 origin normalizeServerTags 逐语义对照（trim/空白折叠/空跳过/大小写去重/UTF-16 ≤64 对齐 JS String.length/超长 Err/空→None）+ serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT/INSERT/UPDATE 补 tags；tags_normalized_json 单一规范化源（FTS 文本与列写入同源）；like_search 第三 bind COALESCE(tags,'[]')；map_row 坏 JSON warn→untagged 防御读（对应 origin readStoredServerTags 宽松语义）。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags，与 server_fts_text 空格拼接 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin src/utils/openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable 剥离/type 数组/仅递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 天然不改写，同构）+ 128 深度帽（Rust 栈溢出 abort 不可捕获，必要加固，测试验证超深链路存活）；normalize_spec_nullable（schema/schemas/definitions + example/examples/default/enum/const 跳过）。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底；非数组 serde 层中止整次导入）——与 origin 导入路径宽松丢弃语义一致。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等双保险；origin 侧在 openapi.ts:742 工具生成处做同型转换）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers tag 参数（分页前过滤，builtin 无标签被排除）+ hay 含 tags + to_connection_relevant 剥离列表确认含 "tags"（origin CONNECTION_RELEVANT_CONFIG_FIELDS 白名单不含 tags，语义等价）+ 3 测试。✅
- src-tauri/src/commands/config.rs：copy/export 两处导出补 tags。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 同名文件 diff 仅注释两行差异，逻辑逐行一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin diff 仅注释差异；IME/Backspace/maxLength/datalist/onBlur 语义同源。✅
- frontend/src/utils/serverFilters.ts：与 origin 逐行一致（tag 参数 + haystack 含 tags + selectServerPage 透传）。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空→[]→Rust 归一 None，往返一致。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串 reject、normalizeTags 后置长度检查（与 origin 同位置同语义）；`!= null` vs origin `!== undefined` 的差异使显式 null tags 被跳过而非报错——与持久层 normalizeServerTags(null)→undefined 宽松语义一致，非缺陷。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 初始 normalizeTags + 建议来自 allServers（与 origin ServerForm 逐行同构）。✅
- frontend/src/components/ServerCard.tsx：标签展示与 origin 逐行一致（key=tag，来源大小写去重保证 key 唯一）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags 与 origin 一致。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功 true/无 tauri false）门控 tag 自动清除，与 origin 同名状态一致。✅
- frontend/src/pages/ServersPage.tsx：与 origin 同 hunk 逐段对照（?tag= replace 持久化、tagKey 归一、tabCounts、tagOptions、shouldClearTagFilter effect）；桌面差异（typeFilteredServers 基底、后端搜索透传 tag、deps 含 tagFilter）均为既有架构适配，无遗漏。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 镜像，ActivityPage 三元嵌套正确）。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 镜像）。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言逐一核对齐备（en/zh/es/fr/tr/vi，与 origin en 文案同值）。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）26.11.15 一致，Cargo.lock mcphub 26.11.15、两 package-lock 同步。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：第三十轮记录、台账追加、基线 874b72a，与实际改动一致。✅
- README.md：功能描述刷新（文档维护，无 parity 问题）。✅
- 新增测试文件（serverTags.test.ts 10 / serverFilters.test.ts 8 / serverTagsImport.test.ts 14）：断言覆盖规范化/过滤/导入校验主路径与边界。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed；cargo test --lib tag 9 passed、cargo test --lib openapi 55 passed。

新发现列表：全量审查无新发现。维持历史不修裁定：normalize_spec_nullable 跳过键与真实 schema 属性名同名时的理论缺口（list_tools 侧 from_openapi_schema 兜底覆盖广告侧）；from_openapi_schema 不递归 prefixItems/contains（与 origin 同限）；jsonImport `!= null` vs origin `!== undefined` 对显式 null tags 的宽松差异（与持久层语义一致）。

## Round 100（2026-11-22，全量复核最后一轮，全新上下文）

逐文件结论（本轮实际读取全部 39 个 diff 文件 + 8 个新文件全文，origin 3edd3ba/6f9b1ca/8758fb4/3ca8eb0 源码逐段对照）：
- src-tauri/src/db/migration.rs：TARGET_VERSION 42；migrate_v42 pragma_table_info 幂等守卫（NULL=untagged 与 origin 0009-server-tags.sql 一致）；测试含 rewind 版本戳重跑验证 skip 分支且列数据完好。✅
- src-tauri/src/models/server.rs：tags skip_serializing_if None；normalize_tags 与 origin serverConfigPersistence.normalizeServerTags 逐语义对照（trim/空白折叠/空跳过/大小写去重/UTF-16 ≤64 对齐 JS String.length/超长 Err/空→None）+ serde 往返测试。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT/INSERT/UPDATE 补 tags；tags_normalized_json 单一规范化源（FTS 文本与列写入同源）；like_search 第三 bind COALESCE(tags,'[]')；map_row 坏 JSON warn→untagged 防御读（origin readStoredServerTags 宽松语义）。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags，与 server_fts_text 空格拼接 token 一致（rebuild 不抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对照（nullable 剥离/type 数组/仅递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 天然不改写，同构）+ 128 深度帽（Rust 栈溢出 abort 不可捕获，必要加固）；normalize_spec_nullable（schema/schemas/definitions + example/examples/default/enum/const 跳过）。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + warn，create() 再兜底；非数组 serde 层中止整次导入）——与 origin 导入宽松丢弃语义一致。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等双保险；origin 侧在 openapi.ts 工具生成处做同型转换）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers tag 参数（分页前过滤，builtin 无标签被排除）+ hay 含 tags + to_connection_relevant 剥离列表含 "tags"（origin CONNECTION_RELEVANT_CONFIG_FIELDS 不含 tags，语义等价）+ 3 测试。✅
- src-tauri/src/commands/config.rs：copy/export 两处导出补 tags。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 同名文件 diff 仅两行注释差异，逻辑逐行一致。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin diff 仅注释差异；IME/Backspace/maxLength/datalist/onBlur 语义同源。✅
- frontend/src/utils/serverFilters.ts：与 origin 逐行一致（tag 参数 + haystack 含 tags + selectServerPage 透传）。✅
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空→[]→Rust 归一 None，往返一致。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串 reject、normalizeTags 后置长度检查（与 origin 同位置同语义）；`!= null` vs origin `!== undefined` 对显式 null tags 的宽松差异与持久层 normalizeServerTags(null)→undefined 语义一致，非缺陷。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 初始 normalizeTags + 建议来自 allServers（与 origin ServerForm 逐行同构）。✅
- frontend/src/components/ServerCard.tsx：标签展示与 origin 一致（key=tag，来源大小写去重保证 key 唯一）。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags 与 origin 一致。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功 true/无 tauri false）门控 tag 自动清除，与 origin 同名状态一致。✅
- frontend/src/pages/ServersPage.tsx：与 origin 同 hunk 逐段对照（?tag= replace 持久化、tagKey 归一、tabCounts、tagOptions、shouldClearTagFilter effect）；桌面差异（typeFilteredServers 基底、后端搜索透传 tag、deps 含 tagFilter）均为既有架构适配，无遗漏。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 镜像，ActivityPage 三元嵌套正确）。✅
- frontend/src/components/ui/LanguageSwitch.tsx / ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 镜像）。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言逐一核对齐备（en/zh/es/fr/tr/vi，与 origin en 文案同值）。✅
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）26.11.15 一致，Cargo.lock mcphub 26.11.15、两 package-lock 同步。✅
- doc/upgrade/26.11.15.md、AGENTS.md §4.4：第三十轮记录、台账追加、基线 874b72a，与实际改动一致。✅
- README.md：功能描述刷新（文档维护，无 parity 问题）。✅
- 新增测试文件（serverTags.test.ts 10 / serverFilters.test.ts 8 / serverTagsImport.test.ts 14）：断言覆盖规范化/过滤/导入校验主路径与边界。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed；cargo test --lib tag 9 passed、cargo test --lib openapi 55 passed。

新发现列表：全量审查无新发现。维持历史不修裁定：normalize_spec_nullable 跳过键与真实 schema 属性名同名时的理论缺口（list_tools 侧 from_openapi_schema 兜底覆盖广告侧）；from_openapi_schema 不递归 prefixItems/contains（与 origin 同限）；jsonImport `!= null` vs origin `!== undefined` 对显式 null tags 的宽松差异（与持久层语义一致）。

## Round 101（2026-11-22，全新上下文全量复核）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 TARGET_VERSION=42、幂等 pragma 守卫、测试含 skip 分支重放（set_version 回退重跑）——正确，无新发现。
- src-tauri/src/models/server.rs：tags Option<Vec<String>> + normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64/空→None）与 origin normalizeServerTags 语义一致；serde 往返 skip_serializing_if 验证——正确。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化单源供列+FTS）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性坏 JSON 降级 untagged——正确。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags，与 server_fts_text 写路径 token 一致，rebuild 不再抹标签——正确。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts 逐语义对齐（递归键集合相同），深度帽 128 为桌面加固；normalize_spec_nullable 跳过 example/examples/default/enum/const，schema/schemas/definitions 覆盖——正确。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，注释已声明与前端严格模式的有意差异）——正确。
- src-tauri/src/services/rmcp_bridge.rs：本轮无改动（get_info 返回 rmcp 型 ServerConfig，非本模型）——确认无需 tags 字段。
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数、server_matches_tag（空键全匹配/大小写不敏感/untagged 不命中）、hay 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连）——正确，测试覆盖三态。
- src-tauri/src/commands/config.rs：copy/export 两处补 "tags"——正确（None 序列化为 null，导入端 Option 容忍）。
- src-tauri/src/mcp/openapi_transport.rs：spec 预规范化 + list_tools input_schema 二次 from_openapi_schema（幂等，二次应用无 nullable 键为 no-op）——正确。
- src-tauri/src/rag/service.rs：builtin ServerInfo 补 tags: None——正确（编译必需）。
- frontend/src/utils/serverTags.ts：与 origin 3edd3ba 逐行 diff 仅差注释行——完全 parity。
- frontend/src/components/ui/TagInput.tsx：与 origin 逐行 diff 仅差注释行——完全 parity（IME/Backspace/datalist/maxLength UTF-16 语义一致）。
- frontend/src/utils/serverFilters.ts：tag 参数 + haystack 含 tags，selectServerPage 透传——正确。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 端归一为 None）——正确。
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝（JS .length=UTF-16 与 Rust 一致）、空数组不写入——正确。
- frontend/src/utils/tauriClient.ts：search_servers 映射补 tag 默认 ''——正确。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags?——正确。
- frontend/src/components/ui/LanguageSwitch.tsx：与 origin 16df861 逐字符一致（w-max min-w-24）+ hub-icon-btn（8758fb4 已镜像）——parity。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 8758fb4 parity。
- frontend/src/components/ServerForm.tsx：TagInput 集成、建议来自 getServerTagOptions(allServers)、初始 tags 归一——正确。
- frontend/src/components/ServerCard.tsx：hub-tag 展示，getServerTagList 防御非字符串——正确。
- frontend/src/components/JSONImportForm.tsx：预览 tags join——正确。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 生命周期（登出重置 false、成功置 true）与 origin 5 行 parity——正确。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions/shouldClearTagFilter 自动清除、后端搜索路径透传 tag、客户端路径透传——与 origin 结构 parity（桌面额外接后端分页搜索，适配正确）。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色分支，与 3ca8eb0 parity。
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部齐备，无缺键。
- servers.json：合法 JSON，与 origin addaed3 版本 389 键完全一致（逐键比对 identical=true）。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两 lockfile 同步。
- doc/upgrade/26.11.16.md：与实际改动一致（addaed3 + 16df861 镜像、3 项不镜像裁定、重启生效说明）。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账追加 #1508/#1513/#1510、第三十/三十一轮记录完整。

新发现：全量审查无新发现。

## Round 102（2026-11-22，全量复核，全新上下文）

逐文件结论（Rust）：
- db/migration.rs：v42 TARGET_VERSION=42、pragma 幂等守卫、apply_migration 分发、新测试（直升+幂等重跑+列保留）均正确。OK。
- models/server.rs：tags 字段 serde default/skip_none、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 语义一致，4 个单测覆盖。OK。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化单源供 FTS+列）、server_fts_text 拼 tags、like_search tags LIKE 第三 bind、map_row 防御性解析（坏 JSON→warn+None 不炸列表）、测试夹具补 tags:None。OK。
- services/fts_service.rs：Servers 白名单加 tags，rebuild_one 逐列拼接与写路径 token 一致（JSON 括号引号被分词器剥离），非白名单列不索引。OK。
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type 才转数组、仅递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 天然不动）；normalize_spec_nullable 全 spec 走（schema/schemas/definitions 特判 + example/examples/default/enum/const 跳过）；双 128 深度帽防原生栈溢出，深嵌套测试验证穿透不 abort。OK。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+warn，DB 不变式由 create 再兜底），与前端 JSON 导入（拒服务器）宽严差异为有意设计并有注释。OK。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 与 list_tools 广告一致）+ list_tools 输入 schema 再过 from_openapi_schema（幂等，双重转换无害），与 origin #1482 openapi.ts 挂点等价。OK。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、search_servers 新 tag 参数在分页前过滤、haystack 含 tags、to_connection_relevant 剥离 tags（改标签不强制重连）、3 个 tag_filter 测试。OK。
- commands/config.rs：copy/export 两处导出 tags（None→null，导入侧 Option 容忍，往返闭合）。OK。
- rag/service.rs：builtin_server_info 补 tags:None。OK。（rmcp_bridge.rs 本轮无改动，任务清单表述过时）

逐文件结论（前端）：
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（仅加镜像注释）。OK。
- components/ui/TagInput.tsx（新）：与 origin 逐行一致；Enter/逗号/IME isComposing+keyCode 229/Backspace 删尾/datalist/blur 提交均正确。OK。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数（默认 '' 向后兼容），haystack 含 tags。OK。
- utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags（空数组→Rust 归一为 NULL）。OK。
- utils/jsonImport.ts：tags null 容忍（!=null 才校验）、非数组/非字符串拒、超长拒（UTF-16 .length 与 Rust 一致）、KNOWN_KEYS 加 tags。OK。
- utils/tauriClient.ts：servers/search 映射补 tag（默认 ''），其余 market/cloud 同名端点不受影响。OK。
- types/index.ts：ServerConfig/ServerFormData 加 tags。OK。
- contexts/ServerContext.tsx：hasLoadedServers 成功置 true/未登录置 false，供 tag 失效清除守卫。OK。
- components/ServerForm.tsx：TagInput 接入 + allServers 建议源 + 初始 normalizeTags。OK。
- components/ServerCard.tsx：标签展示（hub-tag 类存在于 index.css）。OK。
- components/JSONImportForm.tsx：预览 tags。OK。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组完整；与 origin 差异均为桌面既有适配（typeFilteredServers 替代 allServers 等）。OK。
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色与 origin 3ca8eb0 逐语义一致。OK。
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24 与 origin 16df861 一致。OK。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4 与 origin 8758fb4 一致。OK。

数据/版本/文档：
- servers.json：JSON 合法，389 项，与 origin addaed3 版本逐字节等价（python 深比较 equal:True）。OK。
- 版本四源 26.11.16（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）+ 三个 lockfile 同步。OK。
- doc/upgrade/26.11.16.md：两镜像+三不镜像裁定与 AGENTS.md 台账一致。OK。
- AGENTS.md：基线 addaed3、§4.4 版本号行、台账追加本轮裁定。OK。
- i18n：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言齐全，代码中引用键全部存在。

验证：cargo check 0 错；vitest 新增 3 套件 32 测试全过；全仓无 python E2E 调用 search_servers（tag 必填参数无破坏面）。

新发现：全量审查无新发现。

## Round 103（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff/全文 + origin 对照）：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 测试覆盖 fresh/幂等 skip 路径。正确，origin 0009-server-tags.sql parity。
- src-tauri/src/models/server.rs：tags Option<Vec<String>>（skip_serializing_if None，serde 往返不破坏旧配置）；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（与 JS String.length 语义对齐）/空→None。测试齐全。正确。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列写入，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性解析（坏 JSON 告警降级为 untagged，不炸列表）。正确。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags（JSON 数组经分词器与 server_fts_text 空格拼接产生相同 token，rebuild_all 不再抹标签）。正确。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable 恒剥离、string type+nullable→[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）；新增 128 深度帽防原生栈溢出（origin JS RangeError 可捕获，Rust abort 不可，合理加固）；normalize_spec_nullable 覆盖 schema/schemas/definitions，跳过 example/examples/default/enum/const。测试含深度帽边界。正确。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化；非数组 serde 层失败（与 origin ServerConfigValidationError 同型）、单条非法整组丢弃+告警（lenient by design，注释已说明与前端差异）。正确。
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（server_matches_tag 大小写不敏感精确匹配、空 key 全匹配、untagged 不匹配非空 key，分页前过滤）；haystack 加 tags；to_connection_relevant 剥离 tags（origin comparable() 剥 tags parity，编辑标签不强制重连）。测试齐全。正确。
- src-tauri/src/commands/config.rs：get_server_config_for_copy / export_settings 输出 tags（None 序列化为 null，与 origin config JSON 一致）。正确。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时 jsonschema 校验与 list_tools 广告一致）+ list_tools 输入 schema 过 from_openapi_schema（origin openapi.ts inputSchema 同点位）。正确。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（模型新字段全量构造点覆盖）。正确。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 同名文件逐行一致（SERVER_TAG_MAX_LENGTH/normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。正确。
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、blur 提交、datalist 建议、maxLength 64。与 origin 同构。正确。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数（默认 ''，旧调用点不破坏）；haystack 加 tags。正确。
- frontend/src/utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)（空数组→[]，后端 normalize_tags 空→None 落库 NULL）。正确。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝该 server；超长（normalizeTags 后 JS length=UTF-16，与 Rust 一致）拒绝；空数组不写 tags。正确。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag（默认 ''）。正确。
- frontend/src/types/index.ts：ServerConfig.tags?、ServerFormData.tags?。正确。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（认证后加载成功置 true、登出置 false），供 shouldClearTagFilter 防误清。正确。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 初始 tags normalizeTags + 建议来自 getServerTagOptions(allServers)。正确。
- frontend/src/components/ServerCard.tsx：标签 chips 展示（getServerTagList 过滤非字符串）。正确。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。正确。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts/tagOptions/allTagOptions memo、shouldClearTagFilter 自动清除、后端搜索透传 tag、客户端路径 selectServerPage 透传。与 origin 差异（tagOptions/tabCounts 基于 typeFilteredServers 而非 allServers）为桌面 typeFilter 特有适配，语义合理。正确。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值计数中性色（origin 3ca8eb0 #1504 parity，ActivityPage 分支提前）。正确。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4 parity）+ 下拉 w-max min-w-24（16df861 #1515 parity）。正确。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4。正确。
- servers.json：JSON 合法；与 origin addaed3:servers.json 语义完全一致（diff IDENTICAL）。正确。
- 版本四源：package.json / frontend/package.json / src-tauri/Cargo.toml / tauri.conf.json 均 26.11.16，三个 lockfile 同步。正确。
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 评估不镜像 + 重启提示）。正确。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账追加 #1508/#1513/#1510 等、第三十/三十一轮记录。正确。
- locales/*.json：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言齐全，代码引用键全部存在。
- README.md：功能描述大改（智能路由/决策/本地模型），纯文档，与代码现状一致。

本轮验证：cargo test --lib（tag/v42/from_oapi/spec_normalization 过滤）18 passed；vitest serverTags/serverFilters/serverTagsImport 3 套件 32 passed。

新发现：全量审查无新发现。

## Round 104（2026-11-22，全量复核，全新上下文）

逐文件结论（Rust 10 + 前端 16 + 数据/版本/文档）：

- db/migration.rs：v42 TARGET_VERSION=42、pragma 幂等守卫、tags TEXT 列、测试覆盖直升/直插/重跑 skip 分支 — 正确，无问题。
- models/server.rs：tags 字段 serde default/skip_none、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致，测试齐全 — 正确。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写规范化 JSON + FTS 文本同源、map_row 防御性坏 JSON 降级为 untagged、like_search 加 tags LIKE（第三 bind 对齐）— 正确。
- services/fts_service.rs：Servers text_columns 加 tags；rebuild 读原始 JSON 列与写路径 server_fts_text 分词结果一致（分词器剥括号/引号）— 正确，rebuild 不再抹标签。
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 剥离无条件、type 数组转换、递归键集相同、example/default/enum 不改写）；深度帽 128 防原生栈溢出（origin JS RangeError 的 Rust 等价防护）；normalize_spec_nullable 覆盖 schema/schemas/definitions、跳过 example/examples/default/enum/const — 正确。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃+告警，类型错误 serde 层中止）— 与注释声明语义一致，正确。
- services/rmcp_bridge.rs：本轮无 tags 相关改动面（ServerConfig 构造点经 grep 确认无遗漏字段编译错误，cargo check 记录 0 错）— 无问题。
- commands/servers.rs：search_servers 新增 tag 参数、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、hay 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连）— 正确，测试覆盖三态。
- commands/config.rs：copy/export 两处加 "tags" — 与 settings_import 往返兼容（null↔Option）— 正确。
- mcp/openapi_transport.rs：fetch 后 normalize_spec_nullable + list_tools 输入 schema 再过 from_openapi_schema；双重应用幂等（第二次 nullable 已不存在）— 正确。
- utils/serverTags.ts：与 origin 3edd3ba 版逐行一致 — 正确。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags — 与 origin 一致。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags) — 与 origin 一致。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags、数组/字符串校验、超长拒绝 — 与 origin 一致（唯一微差见 L-1）。
- utils/tauriClient.ts：servers/search 映射加 tag 透传 — 正确。
- types/index.ts：ServerConfig/ServerFormData 加 tags — 正确。
- components/ui/TagInput.tsx：与 origin 逐行一致（IME/Backspace/datalist/maxLength）— 正确。
- ServerForm.tsx：tags 初始 normalizeTags、TagInput 接线、建议来自 allServers — 与 origin 一致。
- ServerCard.tsx：标签展示 hub-tag — 与 origin 一致。
- JSONImportForm.tsx：预览 tags — 与 origin 一致。
- contexts/ServerContext.tsx：hasLoadedServers 三态（加载成功 true / 未登录分支 false / 暴露）— 与 origin 一致。
- pages/ServersPage.tsx：?tag= URL 持久化、tabCounts 联动、tagOptions、失效自动清除、后端/客户端双路径透传 tag — 与 origin 一致且按桌面双路径架构正确扩展（typeFilteredServers 替代 allServers 为桌面 type-filter 特有，合理）。
- Dashboard.tsx / ActivityPage.tsx：零值中性色 — 与 origin 3ca8eb0 一致。
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）+ w-max min-w-24（16df861）— 两轮镜像均到位。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4 — 与 origin 8758fb4 一致。
- servers.json：与 origin addaed3 版逐字节一致（sha256 相同），合法 JSON，389 条目，无结构差异 — 正确。
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）：均 26.11.16，lockfile 同步 — 正确。
- doc/upgrade/26.11.16.md：5 commit 评估记录（2 镜像 + 3 不镜像）与 origin 实际 commit 列表核对一致 — 正确。
- AGENTS.md §4.4：基线 addaed3、台账新增 #1508/#1513/#1510、第三十/三十一轮记录 — 与实际改动一致。
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 更新全部到位 — i18n 键完整。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 与 origin 的 `config.tags !== undefined` 存在微差：导入 JSON 中 `"tags": null` 时桌面端静默跳过校验，origin 会报 "tags must be an array of strings"。影响极小（null 语义上等价无标签），如需严格 parity 可改为 `!== undefined`。
- [L] src-tauri/src/services/openapi_schema.rs:from_openapi_schema_depth — 未递归 schema 内嵌 `$defs`/`definitions` 子注册表（origin fromOpenApiSchema 同样不处理，parity 一致；仅 3.1 风格内嵌 $defs 中 nullable 不转换的极端场景，双方行为相同，无需修复）。

除上述两条 [L] 外，全量审查无新发现。验证：新增前端测试 3 文件 32 用例本轮实跑全部通过。

## Round 105（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff + 关键上下文 + origin 对照 + 测试验证）：

Rust：
- db/migration.rs：v42 TARGET_VERSION 41→42，pragma_table_info 幂等守卫 + ALTER ADD tags TEXT；新增测试覆盖 fresh-DB 直升/NULL 语义/幂等 skip 分支（rewind 重跑验证 pragma 路径）。✅
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）；normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64（对齐 JS String.length）/空→None；4 个单测含 serde 往返。✅
- services/server_service.rs：7 处 SELECT 补 tags 列；like_search 加 COALESCE(tags,'[]') LIKE 第三绑定；server_fts_text 拼 tags（与列写入同源 normalize）；tags_normalized_json 单一规范化入口；map_row 防御性读（坏 JSON warn→untagged，不炸整表）；create/update 绑定序正确（tags 在 oauth 后 enabled 前）。✅
- services/fts_service.rs：Servers 白名单补 tags——修复 rebuild_all 抹掉标签的索引不一致（写路径空格拼接 vs 列 JSON，分词后 token 一致）。✅
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、剥 nullable、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ normalize_spec_nullable（schema/schemas/definitions 节点，数据键跳过）+ 双 128 深度帽（防原生栈溢出 abort，超帽片段原样返回）；与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐；10 个新测试含深度帽边界。✅
- services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非法整表丢弃 + warn，DB 不变式由 create() 兜底）；非数组 tags 在 serde 层失败中止整个导入——注释已声明为设计取舍。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- commands/servers.rs：search_servers 新增 tag 参数；server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）；hay 计数含 tags；connection_relevant 剥离表加 tags（改标签不触发重连，对齐 origin comparable()）；3 个过滤单测。✅
- commands/config.rs：copy/export 两处 JSON 加 tags（None 序列化为 null，导入端 Option 容忍）。✅
- mcp/openapi_transport.rs：connect 时对整个 spec 预规范化（call-time jsonschema 校验一致性）+ list_tools 输出前 from_openapi_schema（对已是 JSON Schema 的输入幂等安全）。✅

前端：
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐字节一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 先于 query 过滤，haystack 含 tags。✅
- utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)（空数组→Rust 端归一为 None）。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝该 server；超长（归一后 >64）拒绝；空数组不写入。与 origin 一致。✅
- utils/tauriClient.ts：servers/search 映射补 tag 参数。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ui/TagInput.tsx（新）：与 origin 逐字节一致（Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229、datalist、maxLength 64）。✅
- ServerForm.tsx：tags 初始化 normalizeTags(initialData)、TagInput + 全库标签建议。✅
- ServerCard.tsx：标签 chips 展示（hub-tag）。✅
- JSONImportForm.tsx：预览展示 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers（成功加载 true / 无 auth false），与 origin 一致；失败路径保持 false 不误清 tag 筛选。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集计数 + 选中项保留）、后端/客户端双路径透传 tag、失效 tag 自动清除（依赖 hasLoadedServers 防误清）。✅
- Dashboard.tsx / ActivityPage.tsx：零值计数中性色（value===0 → var(--hub-ink)），对齐 origin 3ca8eb0。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24（origin 16df861 逐字对齐）。✅
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 对齐）。✅

数据/版本/文档：
- servers.json：与 origin addaed3 版本深度相等（389 条目，0 差异），JSON 合法。✅
- 版本四源 26.11.16 一致（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）+ 两 lockfile 同步。✅
- doc/upgrade/26.11.16.md：2 镜像 + 3 不镜像裁定与 AGENTS.md §4.4 台账一致。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全（es/fr/tr/vi 各 8 处命中含 searchPlaceholder 改文案）。✅

验证：vitest 新增 3 测试文件 32 passed；cargo test --lib（tag/v42/from_oapi/spec_normalization 过滤）18 passed。

新发现：
- [L] frontend/src/components/ServerCard.tsx:807-812 — getServerTagList(server) 在同一渲染中调用两次（条件判断 + map 各一次）。纯微优化，无行为影响。建议：const tags = getServerTagList(server) 提取一次。
- [L] src-tauri/src/commands/config.rs:408,526 — 导出 JSON 中 tags 为 None 时序列化为 "tags": null（origin 导出无 tags 键）。导入端 Option 容忍 null，无往返问题；仅导出文件与 origin 形态略异。建议（可选）：与 description 同策略用 skip 或省略 null。

除上述 2 条 [L] 外，全量审查无新发现。

## Round 106（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取；Rust 10 + 前端 16 + 数据/版本/文档）：
- db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ 直升测试含 rewind 重跑验证 skip 分支；TARGET_VERSION 41→42、apply_migration 分发齐全。✅
- models/server.rs：tags 字段 serde default/skip_none 往返测试覆盖；normalize_tags 与 origin normalizeServerTags 逐语义对齐（trim/空白折叠/大小写去重/UTF-16 长度≈JS String.length/空→None）。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 第三 bind 对齐、map_row 防御性坏 JSON→untagged（readStoredServerTags parity）。✅
- services/fts_service.rs：Servers text_columns 加 tags，与 server_fts_text 空格拼接 token 一致，rebuild 不再抹标签；白名单注释明确非敏感。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable 剥离无条件、type 数组转换、递归键集、example/default/enum 不改写）；深度帽 128 + 越界透传测试；normalize_spec_nullable 跳过 example(s)/default/enum/const，schemas/definitions 覆盖 Swagger。44 测试过。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化；非数组 serde 级失败 = origin settingsSync z.array 语义；非法条目整表丢弃+告警为文档化有意宽松。✅
- services/rmcp_bridge.rs：本轮无 tags/nullable 相关改动面（未触及）。✅
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers 新 tag 参数（分页前过滤、hay 含 tags）+ to_connection_relevant 剥离 tags（exclude-list 语义正确，对齐 origin comparable()）。3 测试过。✅
- commands/config.rs：copy/export 两处 json! 补 tags（Option 序列化，None→null，与 origin 导出含 tags 一致）。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出 from_openapi_schema 双重规范化（幂等，nullable 已剥离则无操作）；call 时 rmcp-openapi 校验与广告一致。✅
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行 diff 仅差镜像注释。✅
- utils/serverFilters.ts：与 origin 逐字节一致（tag 参数、haystack、selectServerPage 透传）。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→[]，后端再规范化为 None）。✅
- utils/jsonImport.ts：desktop 用 `!= null` 较 origin `!== undefined` 更容忍显式 null（文档化有意差异）；非数组/非字符串/超长拒绝与 origin 一致。✅
- utils/tauriClient.ts：servers/search 映射补 tag（默认 ''，旧调用方不受影响）。✅
- types/index.ts：ServerConfig/ServerFormData 补 tags?: string[]。✅
- ui/TagInput.tsx（新）：与 origin 仅差注释；Enter/逗号/IME isComposing+keyCode 229/Backspace/datalist/maxLength 64 全对齐。✅
- ServerForm.tsx：tags 初始化 normalizeTags(initialData)、TagInput 接线、建议来自 allServers。✅
- ServerCard.tsx：getServerTagList 防御渲染 hub-tag。✅
- JSONImportForm.tsx：预览展示 tags（与 origin 同 hunk，desktop 另有 setJsonInput 清空为既有本地差异）。✅
- contexts/ServerContext.tsx：hasLoadedServers 成功置 true/无认证置 false，错误路径保持旧值（allServers 未清空，shouldClearTagFilter 不误清）。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions/失效自动清除、双路径（Tauri search 透传 tag / 客户端 selectServerPage）均接 tag；与 origin 结构一致（typeFilteredServers 为 desktop 既有差异）。✅
- Dashboard.tsx / ActivityPage.tsx：零值中性色与 origin 3ca8eb0 逐字符一致。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4 parity，desktop CSS 已有该类）+ w-max min-w-24（16df861 parity）。✅
- ui/ThemeSwitch.tsx：同 8758fb4 parity。✅
- servers.json：SHA-256 与 origin addaed3 完全一致（d3d2f43e…），JSON 合法、键序一致。✅
- 版本四源 + lockfile：package.json / frontend/package.json / Cargo.toml / tauri.conf.json / 两 package-lock / Cargo.lock 全部 26.11.16。✅
- doc/upgrade/26.11.16.md：与 AGENTS.md 第三十一轮记录一致（2 镜像 + 3 不镜像 + 重启提示）。✅
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510 等，与改动面一致。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全（es/fr/tr/vi/en/zh 均验证）；searchPlaceholder 更新一致。✅

验证：cargo test --lib tag → 9 passed；cargo test --lib openapi_schema → 44 passed；vitest serverTags/serverFilters/serverTagsImport → 32 passed。

新发现：全量审查无新发现。

## Round 107（2026-11-22，全新上下文全量复核：第三十轮 tags 特性 + 第三十一轮市场目录/样式/版本）

逐文件结论（全部来自本轮实际读取 + 定向测试验证）：

**Rust（10 文件）**
- db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 分发注册；测试覆盖直升/NULL 读写/重跑 skip 分支。✅
- models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64 与 origin String.length 语义一致/空→None）+ 4 个单测含 serde 往返。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御性坏 JSON→warn+untagged（不炸整表）。✅
- services/fts_service.rs：Servers 白名单加 tags（防 rebuild_all 抹掉标签 token）。✅
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ normalize_spec_nullable（schema/schemas/definitions 节点定向转换、example/examples/default/enum/const 跳过）+ 双 128 深度帽（防原生栈溢出 abort，超帽片段原样返回）；测试含深嵌套有界性。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整个 tags，非数组 serde 层失败——注释已声明为有意宽松）。✅
- services/rag/service.rs：builtin_server_info 补 tags: None。✅
- commands/servers.rs：search_servers 新增 tag 参数（分页前过滤）、server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、hay 含 tags、to_connection_relevant 剥离 tags（与 origin pick-list 不含 tags 等价）+ 3 个单测。✅
- commands/config.rs：copy/export 两处 json! 补 tags。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema 再过 from_openapi_schema（幂等双保险，与 origin #1482 对齐）。✅

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。✅
- utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags(...)。✅
- utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝（normalizeTags 不抛错，后置 find 检查正确）、KNOWN_KEYS 加 tags。✅
- utils/tauriClient.ts：servers/search 映射补 tag 透传（唯一 search_servers 调用方，无遗漏）。✅
- types/index.ts：ServerConfig/ServerFormData 加 tags。✅
- components/ui/TagInput.tsx（新）：Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229、datalist 建议、maxLength=64。✅
- components/ServerForm.tsx：TagInput 集成 + 建议 from allServers。✅
- components/ServerCard.tsx：标签展示（hub-tag）。✅
- components/JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、未登录置 false）。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions 联动、后端搜索透传 tag、失效 tag 自动清除、safePage 钳制防空页；typeFilteredServers 替代 origin allServers 为合理的桌面适配。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity）。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）+ w-max min-w-24（16df861，与 origin diff 逐字一致）。✅
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4 parity）。✅

**数据/版本/文档**
- servers.json：与 origin addaed3 版 byte-identical，JSON 合法，389 条目，结构字段一致。✅
- 版本四源 26.11.16（package.json/frontend/package.json/tauri.conf.json/Cargo.toml）+ 三 lockfile 同步。✅
- doc/upgrade/26.11.16.md：内容与实际改动一致。✅
- AGENTS.md §4.4：基线 addaed3、台账追加、两轮记录完整。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部齐备（程序化校验通过）。✅

**验证**：cargo test --lib tag 9 passed；cargo test --lib openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

**新发现**：全量审查无新发现。

## Round 108（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/全文 + origin 对照）：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ 直升/重跑/幂等三段测试，set_version 回卷验证 skip 分支。✅ 无问题。
- src-tauri/src/models/server.rs：tags 字段 skip_serializing_if=Option::is_none（serde 往返不污染导出）；normalize_tags UTF-16 长度对齐 JS String.length、trim/折叠/大小写去重/空→None，4 个单测覆盖。✅。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 走 tags_normalized_json（规范化结果同时供列写入与 FTS 文本，单一事实源）、like_search 第三 bind 对齐、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags；确认 FTS 表 schema 固定 (ref_id,zh,py,ini)，白名单只影响源 SELECT 拼接，无表结构迁移问题；rebuild 读原始 JSON 列与写路径空格拼接 token 一致（分词器剥括号/引号）。✅。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable 恒剥离、string type 才转数组、properties/items/additionalProperties/not/allOf/anyOf/oneOf 递归、example/default/enum 不改写）；深度帽 128 与 serde_json 解析上限一致；normalize_spec_nullable 跳过 example/examples/default/enum/const 防数据改写；9 个新测试含深嵌套不 abort。✅。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃+告警，lenient by design，与前端 JSON 导入拒绝语义的差异已注释说明）。✅。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）+ 3 测试；search_servers 新增 tag 参数、hay 含 tags、分页前过滤；to_connection_relevant 剥离 tags（origin comparable() parity，改标签不强制重连）。✅。
- src-tauri/src/commands/config.rs：copy/export 两处导出 tags。✅。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema 再过 from_openapi_schema（双重幂等，rmcp-openapi 调用时校验与广告一致）。✅。
- src-tauri/src/rag/service.rs：builtin ServerConfig 字面量补 tags: None（编译完整性）。✅。
- src-tauri/src/services/rmcp_bridge.rs：本轮无改动（确认不在 diff 中）；全仓 ServerConfig 字面量仅 rag/service、server_service(map_row/测试)、settings_import、commands/servers(测试) 处，均已补齐。✅。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行 diff 一致。✅。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 一致（仅多镜像注释）；commit 长度比较启发式安全（value 已规范化且顺序保持，同长必同内容）；IME isComposing/keyCode 229、Backspace 删尾、datalist 建议均对齐。✅。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数（默认 '' 向后兼容既有调用方），haystack 含 tags。✅。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 带 normalizeTags(formData.tags)。✅。
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝（JS length=UTF-16 与 Rust 对齐）、空数组不写。`!= null` 比 origin `!== undefined` 略宽（null 跳过），无害。✅。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag。✅。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。✅。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 与 origin ServerContext diff 逐行一致（成功置 true、空配置置 false）。✅。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions 用 typeFilteredServers（桌面 typeFilter 适配，origin 无此层）、shouldClearTagFilter 自动清除、后端搜索透传 tagFilter。✅。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + allServers 建议列表。✅。
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag 类已存在于 index.css）。✅。
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐语义一致。✅。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 16df861 一致。✅。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅。
- servers.json：JSON 合法（389 顶层键），与 origin addaed3 版语义完全相等（python 深比较 equal: True）。✅。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，三个 lockfile 同步。✅。
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 不镜像裁定 + 重启提示）。✅。
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510、第三十/三十一轮条目齐全。✅。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部齐备。✅。

验证（本轮实跑）：cargo test --lib -- --test-threads=4 → 469 passed 0 failed（默认并发下 bearer/group 3 测试 DB-lock 偶发，与改动无关，AGENTS.md 已记录）；tsc --noEmit 0 错；vitest 229 passed。

新发现：全量审查无新发现（无 [H]/[M]/[L]）。

## Round 109（2026-11-22，全量复核，全新上下文）

逐文件结论（Rust 10 + 前端 16 + 数据/版本/文档）：
- db/migration.rs：v42 幂等加 servers.tags TEXT（pragma 守卫），TARGET_VERSION=42，测试覆盖直升/幂等重跑/列保留。✓
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）；normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64/空→None，与 origin normalizeServerTags 语义一致；serde 往返测试。✓
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本与列，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 坏 JSON 防御降级 untagged。✓
- services/fts_service.rs：Servers text_columns 加 tags——与 server_fts_text 空格拼接口径一致，rebuild 不会抹掉标签。✓
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable 剥离/type 数组/递归键集/example·default·enum 不改写），深度帽 128 为文档化偏差（Rust 栈溢出不可捕获）；normalize_spec_nullable 覆盖 schema/schemas/definitions、跳过数据键。✓
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组 tags，非数组 serde 拒绝——文档化的有意宽松）。✓
- services/rag/service.rs：builtin_server_info 补 tags: None。✓
- mcp/openapi_transport.rs：connect 时 normalize_spec_nullable（调用期校验一致）+ list_tools 输出前 from_openapi_schema，两处口径一致。✓
- commands/servers.rs：search_servers 新增 tag 参数（分页前 server_matches_tag 过滤）；候选链完整——search_configs（FTS 含 tags + LIKE 含 tags）与工具名兜底均覆盖 tag-only 命中；token 计数 hay 含 tags；to_connection_relevant 剥离 tags（改标签不触发重连）。✓
- commands/config.rs：copy/export 两处 json! 补 tags（None→null，settings_import RawServerConfig 可回读）。✓
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（仅镜像注释差异）。✓
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（仅空行差异）；IME/Backspace/datalist/maxLength 逻辑核对。✓
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数（默认 ''，旧调用兼容），haystack 含 tags。✓
- utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags(formData.tags)。✓
- utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝（JS .length=UTF-16 与 Rust 一致）、空数组不写入。✓
- utils/tauriClient.ts：servers/search 映射补 tag（默认 ''）。✓
- types/index.ts：ServerConfig/ServerFormData 补 tags。✓
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true、登出置 false、失败保持），供 shouldClearTagFilter 防误清。✓
- components/ServerForm.tsx：TagInput 集成 + allServers 建议列表。✓
- components/ServerCard.tsx：标签展示（hub-tag）。✓
- components/JSONImportForm.tsx：预览 tags。✓
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions、失效自动清除 effect、后端/客户端双路径透传 tag；typeFilteredServers 替代 origin allServers 为有意的 builtin 过滤适配。✓
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity）。✓
- ui/LanguageSwitch.tsx：w-max min-w-24（origin 16df861 逐字对齐）+ hub-icon-btn（8758fb4）。✓
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4。✓
- locales ×6：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 更新，es/fr/tr/vi 全部核对齐全。✓
- servers.json：JSON 合法，与 origin addaed3 版内容完全相等（python 深比较 equal: True）。✓
- 版本四源 26.11.16（package.json/frontend/Cargo.toml/tauri.conf.json）+ 两个 lockfile 仅版本行。✓
- doc/upgrade/26.11.16.md：与 AGENTS.md 第三十一轮记录一致。✓
- AGENTS.md §4.4：基线 addaed3、台账扩充、两轮记录完整。✓

新发现：全量审查无新发现。

## Round 110（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/全文 + origin 对照 + 测试运行）：

Rust：
- db/migration.rs：v42 TARGET_VERSION 41→42、pragma 幂等守卫、tags TEXT 列；新增测试覆盖 NULL 插入/写读/重跑 skip 分支。✅ 无问题。
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度对齐 origin String.length/空→None）；4 个单测含 serde 往返。✅ 与 origin normalizeServerTags 语义一致。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 走 tags_normalized_json（规范化结果同时供列写入与 FTS 文本，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅。
- services/fts_service.rs：Servers 白名单加 tags；rebuild_one 按列名 SELECT（非 SELECT *，无泄露面），JSON 串分词与写路径空格拼接 token 一致（注释论证 + 既有测试）。✅。
- services/openapi_schema.rs：from_openapi_schema（nullable 剥离无条件、type:[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ 深度帽 128（原生栈防 abort，超出片段原样返回）+ normalize_spec_nullable（schema/schemas/definitions 入口，example/examples/default/enum/const 跳过）；11 个新测试全过（本轮实跑 cargo test --lib openapi：55 passed）。与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（深度帽为文档化的安全增强）。✅。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，DB 不变式由 create() 再兜底）；与前端 jsonImport 的「拒绝该服务器」策略差异已在注释中说明为有意设计。✅。
- commands/servers.rs：search_servers 新增 tag 参数、server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、hay 含 tags、过滤在分页 total 计算前；to_connection_relevant 白名单加 tags（编辑标签不触发重连，对齐 origin comparable 剥离）；3 个 tag_filter 测试。✅。
- commands/config.rs：get_server_config_for_copy / export_settings 输出 tags。✅。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 经 from_openapi_schema；双重规范化幂等（nullable 已剥）。✅。
- rag/service.rs：builtin_server_info 补 tags: None（结构体新字段全量构造点）。✅。
- rmcp_bridge.rs：本轮无改动（任务清单提及但 diff 为空，确认无遗漏调用点——其不构造 ServerConfig）。

前端：
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐行对齐（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 query。✅。
- utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)。✅（见 L-1）。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝该服务器；超长拒绝（JS length=UTF-16 与 Rust 对齐）；空数组不写 tags。✅。
- utils/tauriClient.ts：servers/search 映射补 tag（默认 ''）。✅。
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅。
- components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist 建议、maxLength=64、aria-label i18n。✅。
- ServerForm.tsx：tags 初始化 normalizeTags(initialData)、TagInput 接入、建议来自 getServerTagOptions(allServers)。✅。
- ServerCard.tsx：getServerTagList 渲染 hub-tag 徽章。✅。
- JSONImportForm.tsx：预览展示 tags。✅。
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、未登录置 false、失败保持），接口+透传。✅。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集+选中保留）、shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组完整。与 origin ServersPage 改动逐块对齐（桌面多 typeFilteredServers 层为本地差异）。✅。
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅。
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 16df861 一致；ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅。

数据/版本/文档：
- servers.json：合法 JSON，389 条目与 origin addaed3 版本逐条深度比较 0 差异（本轮脚本比对，内容级）。✅。
- 版本四源 26.11.16（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）+ 三个 lockfile 同步。✅。
- doc/upgrade/26.11.16.md：addaed3/16df861 镜像 + 3 项不镜像裁定，与 AGENTS.md §4.4 台账一致。✅。
- locales 六语言（en/zh/es/fr/tr/vi）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部就位（本轮逐语言解析验证）。✅。

本轮实跑验证：cargo test --lib tag（9 passed）、cargo test --lib openapi（55 passed）、vitest serverTags/serverFilters/serverTagsImport（32 passed）、tsc --noEmit 0 错。

新发现：
- [L] frontend/src/utils/serverFormPayload.ts:185 / serverTags.ts normalizeTags：表单保存路径不做客户端 64 字符上限校验（仅 jsonImport 路径有），超长标签依赖后端 create/update 的 normalize_tags 拒绝并报错。TagInput maxLength=64 已覆盖键入/粘贴入口，实际暴露面趋近于零；如需更早反馈可在 buildServerPayload 前置校验。不阻塞。
- [L] src-tauri/src/services/server_service.rs:117 like_search 的 tags LIKE 为子串匹配（%key% 可命中标签前缀），与 name/description 的子串语义一致且仅用于加权相关度搜索预筛（非标签精确筛选器），行为可接受；如需严格精确可改 JSON 解析后匹配。不阻塞。

其余全量审查无新发现。

## Round 111（2026-11-22，全量复核：第三十轮 tags 特性 + 第三十一轮市场目录/版本/文档）

逐文件结论（全部来自本轮实际读取；Rust tag/openapi 测试实跑通过，前端 3 个新测试文件 32 用例实跑通过）：

- src-tauri/src/db/migration.rs：v42 TARGET_VERSION=42、幂等 pragma 守卫 ALTER TABLE servers ADD COLUMN tags TEXT；测试覆盖直升/NULL 语义/版本回卷重跑 skip 分支。✅ 无问题。
- src-tauri/src/models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度对齐 origin String.length/空→None）；serde 往返测试验证 None 不序列化。✅ 与 origin normalizeServerTags 语义对齐。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags 列、create/update 经 tags_normalized_json（规范化结果同时供列写入与 FTS 文本，单一事实源）、like_search 加第三个 LIKE bind（COALESCE(tags,'[]')）、map_row 防御性读（坏 JSON 告警降级为 untagged，origin readStoredServerTags parity）。✅。
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 "tags"；rebuild_one 空格拼接 + 分词器剥括号/引号后与 server_fts_text token 一致，rebuild 不再抹标签；tags 非敏感可索引。✅。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable:true+string type → [T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 天然不改写——与 origin 6f9b1ca fromOpenApiSchema 逐语义一致）+ 128 深度帽（防原生栈溢出，超出片段原样返回）；normalize_spec_nullable（schema/schemas/definitions 节点转换，example/examples/default/enum/const 跳过）。测试含深嵌套有界性。✅。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非数组 serde 层失败中止整个导入 = origin zod 同语义；非法条目告警丢弃整组 tags，代码注释已声明为有意宽松）。✅。
- src-tauri/src/commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤 + hay 含 tags）、to_connection_relevant 白名单加 "tags"（改标签不触发重连，origin comparable parity）；3 个过滤测试。✅。
- src-tauri/src/commands/config.rs：copy/export JSON 加 "tags"（untagged 序列化为 null，回导 serde None 无害）。✅。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 校验与 list_tools 广告一致，桌面特有扩展、注释充分）+ list_tools input_schema 再过 from_openapi_schema（幂等）。✅。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅。
- frontend/src/utils/serverTags.ts：与 origin 3edd3ba 逐行一致（含 buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- frontend/src/components/ui/TagInput.tsx：与 origin 逐行一致（仅多镜像注释）；Enter/逗号/IME/Backspace/datalist/maxLength=64。✅。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags；与 origin diff 为空。✅。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags(formData.tags)（空数组→Rust 端归一为 untagged）；与 origin tag hunk 一致。✅。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝、空列表不写；与 origin 唯一差异 `!= null` vs `!== undefined`（null 也拒绝，更严格，无害）。✅。
- frontend/src/utils/tauriClient.ts：servers/search 映射加 tag: b?.tag ?? ''。✅（唯一调用方）。
- frontend/src/types/index.ts：ServerConfig.tags?/ServerFormData.tags?。✅。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功加载置 true、清空置 false），供 shouldClearTagFilter 防误清。✅。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、后端/客户端双路径透传、tabCounts 联动、tag 失效自动清除、tagOptions 基于 typeFilteredServers（origin 用 allServers——桌面多一层 typeFilter，属桌面架构差异非回归）。✅。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 初始 tags normalizeTags + 建议来自 allServers。✅。
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag）。✅。
- frontend/src/components/JSONImportForm.tsx：预览显示 tags；与 origin 差异为桌面既有的 setJsonInput('') 行为，非本轮回归。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐字符一致（含 formatTokens(0)→"0" 字符串不命中的 origin 同款 quirk）。✅。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24（16df861/#1515 镜像到位）。✅。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4/#1492）。✅。
- locales/{en,es,fr,tr,vi,zh}.json：tags/tagsPlaceholder/removeTag/tagFilter/allTags/searchPlaceholder 六语言齐全（脚本校验 + diff 逐条读过）。✅。
- servers.json：合法 JSON、389 顶层键，与 origin addaed3 版本逐键深度相等（a==b true）。✅。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两个 lockfile 同步。✅。
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 不镜像 + 重启提示）。✅。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账追加 #1508/#1513/#1510 等、第三十/三十一轮记录。✅。

新发现：
- [L] src-tauri/src/commands/config.rs:408/526 — copy/export 对 untagged 服务器输出 "tags": null（origin 仅在定义时写入）。回导路径 serde None 无害，纯外观差异；如需逐字节对齐可改为仅在 Some 时插入。建议：可选修，不阻塞。
- [L] src-tauri/src/services/settings_import.rs:140 — 超长 tag 时桌面丢弃整组 tags 并告警、服务器仍导入；origin normalizeServerTags 抛错使该服务器导入失败。代码注释已声明有意宽松（与前端 JSON 导入的拒绝语义不同）；记录为已知有意分歧，建议保持现状并在 AGENTS.md 台账留痕（可选）。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — 文档内任意层级的 "schemas"/"definitions" 键一律按 schema 注册表转换（如某 schema 属性恰名为 "schemas" 会对其值做 nullable 转换）。转换只影响 nullable/type 数组、对数据无破坏，实际 OpenAPI 文档不会出现该形状；记录不修。

本轮无 [H]/[M] 新发现。

## Round 112（全量复核，全新上下文）

- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42、migrate_v42（pragma_table_info 幂等守卫 + ALTER ADD tags TEXT）、v42 测试（直升/NULL 读写/回退版本重跑幂等）。✅。
- src-tauri/src/models/server.rs：ServerConfig.tags（serde default/skip_none，往返测试覆盖）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度对齐 origin String.length/空→None）。✅。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 第三 bind（COALESCE(tags,'[]')）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags（防 rebuild_all 抹掉标签 token）。✅。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ 深度帽 128（防原生栈溢出 abort）+ normalize_spec_nullable（schema/schemas/definitions 节点、example/examples/default/enum/const 跳过）。测试含深嵌套不 abort。✅。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整组，注释声明有意宽松）。✅（与 origin 抛错语义的有意分歧，见下）。
- src-tauri/src/services/rmcp_bridge.rs：本轮 diff 无 tags 相关改动（ServerConfig 新字段经 serde default 兼容）。✅。
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（分页前过滤）、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、hay 含 tags、to_connection_relevant 白名单加 tags（改标签不强制重连，对齐 origin comparable 剥离）。✅。
- src-tauri/src/commands/config.rs：copy/export 输出 tags。✅（untagged 输出 null 的外观差异见下）。
- src-tauri/src/mcp/openapi_transport.rs：connect 时 spec 预规范化（fetch_spec 返回 owned Value，变更安全）+ list_tools input_schema 再过 from_openapi_schema（幂等，双保险）。✅。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致。✅。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行一致（仅多镜像注释）；Enter/逗号/IME/Backspace/datalist/maxLength=64。✅。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数、haystack 含 tags；与 origin filterServers 部分逐行一致（selectServerPage 为桌面自有分页实现）。✅。
- frontend/src/utils/serverFormPayload.ts / jsonImport.ts：tags 规范化/校验（非数组拒绝、超长拒绝、空数组不写入），与 origin 语义一致。✅。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 参数。✅。
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、清空置 false）。✅。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化、双搜索路径透传、tabCounts/tagOptions/shouldClearTagFilter 自动清除；typeFilteredServers vs origin allServers 为桌面 typeFilter 架构差异。✅。
- frontend/src/components/ServerForm.tsx / ServerCard.tsx / JSONImportForm.tsx：TagInput 集成/标签展示/导入预览。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色与 origin 3ca8eb0 逐字符一致。✅。
- frontend/src/components/ui/LanguageSwitch.tsx：w-max min-w-24（16df861 镜像到位）+ hub-icon-btn（CSS 类存在于 index.css:189）。ThemeSwitch 同。✅。
- locales/*.json：tags/tagsPlaceholder/removeTag/tagFilter/allTags 六语言齐全 + searchPlaceholder 更新。✅。
- servers.json：合法 JSON，与 origin addaed3 版逐键深度相等（0 差异）。✅。
- 版本四源 26.11.16 + 两 lockfile 同步；doc/upgrade/26.11.16.md、AGENTS.md §4.4（基线 addaed3、台账追加）完整。✅。
- 验证：cargo test --lib tag 9 passed、openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] src-tauri/src/commands/config.rs:408/526 — copy/export 对 untagged 服务器输出 "tags": null（origin 仅在有值时写入）。回导 serde None 无害，纯外观差异；可选改为仅 Some 时插入。
- [L] src-tauri/src/services/settings_import.rs:140 — 超长 tag 时桌面丢弃整组 tags 并告警、服务器仍导入；origin normalizeServerTags 抛错使该服务器导入失败。注释已声明有意宽松；建议 AGENTS.md 台账留痕（可选）。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — 文档中任意层级的 "schemas"/"definitions" 键一律按 schema 注册表处理（属性恰名为 "schemas" 的极端形状会被转换）；转换仅影响 nullable/type，无数据破坏，实际文档不会出现，记录不修。

本轮无 [H]/[M] 新发现。

## Round 113（2026-11-22，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取；Rust 18 项定向测试 + 前端 32 项 tag 测试本轮实跑通过）：

- src-tauri/src/db/migration.rs — v42 幂等 ALTER（pragma 预检）+ TARGET_VERSION 42 + 直升/回退重跑测试；结论：正确，测试覆盖 skip 分支。
- src-tauri/src/models/server.rs — tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/UTF-16 ≤64/大小写去重/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试通过。
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化单源）、server_fts_text 拼 tags、map_row 防御性坏 JSON→untagged（warn 不失败）；结论：正确，FTS 写路径与列写入同源。
- src-tauri/src/services/fts_service.rs — Servers 白名单加 tags；rebuild_one 拼接原始 JSON 列，分词器剥括号/引号后与写路径 token 一致（注释论证成立）；非敏感列无泄露。
- src-tauri/src/services/openapi_schema.rs — from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ 双 128 深度帽 + normalize_spec_nullable（schema/schemas/definitions 命中、数据键跳过）；深度帽测试实跑通过。
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法整组丢弃+warn，服务器仍导入）；与前端 JSON 导入（拒绝该服务器）策略不同但注释已声明有意宽松。
- src-tauri/src/rag/service.rs — builtin_server_info 补 tags: None；编译必需，正确。
- src-tauri/src/commands/servers.rs — search_servers 新增 tag 参数（分页前过滤）、hay 含 tags、server_matches_tag 大小写不敏感精确匹配、to_connection_relevant 白名单加 tags（改标签不触发重连）；测试通过。
- src-tauri/src/commands/config.rs — copy/export 输出 tags（untagged 为 null，外观差异，前轮已记 L）。
- src-tauri/src/mcp/openapi_transport.rs — fetch_spec 后 normalize_spec_nullable + list_tools 输入 schema 再过 from_openapi_schema（双重转换幂等无害）；广告与调用时校验一致。
- frontend/src/utils/serverTags.ts（新）— 与 origin 3edd3ba 逐行一致（本轮对照读取确认）。
- frontend/src/components/ui/TagInput.tsx（新）— Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist 建议、maxLength 64；重复提交静默清空 draft（可接受）。
- frontend/src/utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，haystack 含 tags；默认参数向后兼容。
- frontend/src/utils/serverFormPayload.ts — tags: normalizeTags(formData.tags)，空数组→Rust None→NULL，往返正确。
- frontend/src/utils/jsonImport.ts — tags 非数组/非字符串拒绝、超长拒绝（UTF-16 length 与 Rust 一致）、KNOWN_KEYS 加 tags；null 容忍（!= null 跳过）。
- frontend/src/utils/tauriClient.ts — search_servers 映射补 tag 默认 ''。
- frontend/src/types/index.ts — ServerConfig.tags / ServerFormData.tags。
- frontend/src/components/ServerForm.tsx — TagInput 集成 + 全库 tag 建议（getServerTagOptions(allServers)）。
- frontend/src/components/ServerCard.tsx — 标签展示（hub-tag）。
- frontend/src/components/JSONImportForm.tsx — 预览展示 tags。
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers 状态（成功加载 true、登出 false），供 tag 失效自动清除。
- frontend/src/pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（当前 filter 范围 + 选中项保底）、后端/客户端双路径透传 tagFilter、失效自动清除 effect；searchActive 定义确认（search 非空或 filter≠all），tag 在两路径均生效。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx — 零值计数中性色（value===0 提前分支），origin 3ca8eb0 parity。
- frontend/src/components/ui/LanguageSwitch.tsx — hub-icon-btn + w-max min-w-24（origin 16df861/#1515 parity 确认）。
- frontend/src/components/ui/ThemeSwitch.tsx — hub-icon-btn + h-4 w-4（origin 8758fb4 parity）。
- locales/*.json（6 语言）— server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言齐全（grep 实证）。
- servers.json — JSON 合法，与 origin addaed3 版本逐字节一致（json.tool diff 实证）。
- 版本四源 — package.json / frontend/package.json / src-tauri/Cargo.toml / tauri.conf.json 均 26.11.16，lockfile 同步。
- doc/upgrade/26.11.16.md — 第三十一轮记录完整（2 镜像 + 3 不镜像 + 重启提示）。
- AGENTS.md §4.4 — 基线 addaed3、台账新增 #1508/#1513/#1510 等、第三十/三十一轮记录齐全。

新发现：
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — from_openapi_schema_depth 转换 properties 内嵌套的 "schema" 键（属性恰名为 schema 的 schema 形数据）不会继续下钻，极端形状下该处 nullable 不被规范化；仅影响极端构造文档的规范化完整度，无数据破坏，记录不修。
- [L] frontend/src/components/ui/TagInput.tsx commit — 输入与已有标签完全相同的文本时 next.length === value.length，onChange 不触发、draft 静默清空（无重复项产生，行为正确但无用户反馈）；可选加 shake/提示，纯体验项。

本轮无 [H]/[M] 新发现。

## Round 114（2026-11-22，全量复核，全新上下文）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 TARGET_VERSION=42、pragma_table_info 幂等守卫、apply_migration 分支、幂等重跑测试（rewind+re-run 验证 skip 路径）——正确，无问题。
- src-tauri/src/models/server.rs：tags Option<Vec<String>> + skip_serializing_if、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度=64 与 JS String.length 对齐/空→None）、4 个单测含 serde 往返——与 origin normalizeServerTags 语义一致，无问题。
- src-tauri/src/services/server_service.rs：6 处 SELECT 补 tags 列、like_search 第三 bind、create/update 写 tags_json + fts_text 同源（tags_normalized_json 单一规范化入口）、map_row 防御性读（坏 JSON warn→untagged 不炸全表）、测试夹具补 tags: None——正确。
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags（JSON 分词 token 与 server_fts_text 空格拼接一致，修复 rebuild 抹标签）——正确。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、example/default/enum 不改写、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf）+ 128 深度帽（防原生栈溢出，文档化偏离 origin JS）+ normalize_spec_nullable（schema/schemas/definitions 命中、example 族跳过）——测试 17 项全过，深度帽测试验证链完整存活、帽内片段原样保留，正确。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非数组 serde 硬失败=origin 同语义；单条超长降级 drop+warn）——与注释声明一致，正确。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call 时 rmcp-openapi 对 raw spec 校验，桌面特有必要性，文档化）+ list_tools 再过 from_openapi_schema（幂等，type 数组不再变）——正确。
- src-tauri/src/commands/servers.rs：server_matches_tag（空 key 全匹配/大小写精确/untagged 不匹配）、search_servers 加 tag 参数 + haystack 加 tags、to_connection_relevant skip-list 加 tags（origin 用 Pick 白名单不含 tags，语义等价）——3 个单测过，正确。
- src-tauri/src/commands/config.rs：copy/export 两处加 "tags"——正确。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None——正确。
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行同构（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）——parity 完整。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 过滤在 query 短路之前、haystack 加 tags——正确。
- frontend/src/utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)——正确（超长由后端 create 兜底报错）。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags、数组校验+超长拒绝+空不写——[L] 见下（null 容忍与 origin 不一致）。
- frontend/src/utils/tauriClient.ts：search_servers 映射加 tag ?? ''——正确。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 加 tags?——正确。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 同构；IME isComposing+keyCode 229、逗号 commit、Backspace 删尾、datalist 建议、maxLength=64——正确。
- frontend/src/components/ServerForm.tsx：tags 初始化 normalizeTags(initialData)、TagInput 接线、建议来自 getServerTagOptions(allServers)——正确。
- frontend/src/components/ServerCard.tsx：getServerTagList 渲染 hub-tag 徽章（CSS 类存在于 index.css）——正确。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags——正确。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无服务器置 false、暴露到 context）——正确。
- frontend/src/pages/ServersPage.tsx：URL ?tag= 双向（tagKey 规范化、replace 导航）、search/server 双路径均传 tag、tabCounts/tagOptions/allTagOptions memo、stale tag 自动清除 effect——正确。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：value===0 时数字回退 var(--hub-ink)（0 不再染绿/红）——正确。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 16df861 逐字符一致——parity 完整。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（配套样式统一）——正确。
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言齐全——i18n 键完整。
- servers.json：与 origin addaed3 版本逐字节等价（python 深比较 identical: True，389 键，JSON 合法）——parity 完整。
- 版本四源：package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.16，双 lockfile + Cargo.lock 同步——正确。
- doc/upgrade/26.11.16.md：第三十一轮记录（addaed3 镜像 + 16df861 镜像 + 3 项不镜像裁定 + 重启提示）——完整。
- AGENTS.md §4.4：2026-11-22 第三十一轮条目存在（874b72a→addaed3，5 commit，2 镜像）——完整。

验证：vitest 3 文件 32 测试全过；cargo test --lib（tag_tests/tag_filter/v42/from_oapi/spec_normalization）17 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 与 origin `config.tags !== undefined`（origin frontend/src/utils/jsonImport.ts:149）不一致：导入 JSON 中显式 `"tags": null` 时桌面端静默跳过，origin 会报 `"tags" must be an array of strings.` issue。建议改为 `!== undefined` 以对齐 origin 的报错行为。

## Round 115（2026-11-22，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取；Rust/前端/数据/文档全改动集）：

Rust（10 文件）：
- src-tauri/src/db/migration.rs — v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 分发分支；测试覆盖 NULL 读写、幂等 skip 路径（回拨版本重跑）。正确，origin 0009-server-tags.sql parity。✅
- src-tauri/src/models/server.rs — `tags: Option<Vec<String>>`（default/skip_serializing_if none）；`normalize_tags` trim/空白折叠/大小写去重/UTF-16 长度≤64（对齐 JS String.length 语义）/空→None；4 个单测含 serde 往返。✅
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags 列；create/update 经 `tags_normalized_json`（规范化结果同时供列写入与 FTS 文本，单一事实源）；like_search 加 `LOWER(COALESCE(tags,'[]')) LIKE`（第三 bind 对齐）；map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅
- src-tauri/src/services/fts_service.rs — Servers 白名单补 `tags`（JSON 数组经分词器剥括号/引号后与 server_fts_text 空格拼接 token 一致，修复 rebuild_all 抹标签问题）。✅
- src-tauri/src/services/openapi_schema.rs — `from_openapi_schema`（nullable→type 数组，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum/const 数据不改写）与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐；`normalize_spec_nullable` 全文档遍历（schema/schemas/definitions 节点转换，example/examples/default/enum/const 跳过）；双 128 深度帽防原生栈溢出；12 个新测试含深嵌套有界性。✅
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入时 normalize（非法整表丢弃+告警，DB 不变式由 create() 再兜底）；注释明确与前端 JSON 导入（拒绝该服务器）的策略差异。✅
- src-tauri/src/services/rmcp_bridge.rs — 本轮 diff 无改动（tags 经 ServerConfig serde 自动透传）。✅
- src-tauri/src/commands/servers.rs — search_servers 新增 `tag` 参数（`server_matches_tag` 大小写不敏感精确匹配、空 key 全匹配、untagged 不命中非空 key，分页前过滤）；haystack 补 tags join；`to_connection_relevant` 剥离 tags（编辑标签不强制重连，origin comparable parity）；3 个 tag_filter 测试。✅
- src-tauri/src/commands/config.rs — get_server_config_for_copy / export_settings 两处 json! 补 `"tags": server.tags`（非敏感字段，导出/复制 parity）。✅
- src-tauri/src/mcp/openapi_transport.rs — fetch_spec 后 `normalize_spec_nullable`（调用时 jsonschema 校验与 list_tools 广告一致）；list_tools 输出前 `from_openapi_schema` 规范化 input_schema。✅

前端（16 文件）：
- frontend/src/utils/serverTags.ts（新）— 与 origin 3edd3ba 同名文件逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- frontend/src/utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数（默认 ''，旧调用点兼容）；haystack 补 tags。✅
- frontend/src/utils/serverFormPayload.ts — buildServerPayload 补 `tags: normalizeTags(formData.tags)`。✅
- frontend/src/utils/jsonImport.ts — tags 校验（非数组/非字符串 issue、超长 issue、空数组不写入）；KNOWN_KEYS 补 'tags'。唯一偏差：`config.tags != null` vs origin `!== undefined`（见新发现）。⚠️[L]
- frontend/src/utils/tauriClient.ts — servers/search REST→command 映射补 `tag: b?.tag ?? ''`（旧调用方默认空串不破坏）。✅
- frontend/src/types/index.ts — ServerConfig.tags / ServerFormData.tags 可选 string[]。✅
- frontend/src/components/ui/TagInput.tsx（新）— Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229 防抖、onChange 中逗号即提交、onBlur 提交、maxLength=64、datalist 建议过滤已选；与 origin 同构。✅
- frontend/src/components/ServerForm.tsx — formData.tags 初始化 normalizeTags(initialData)、TagInput 接入 + allServers 建议源。✅
- frontend/src/components/ServerCard.tsx — 标签 chip 展示（hub-tag 类已存在于 index.css:110）。✅
- frontend/src/components/JSONImportForm.tsx — 预览补 tags 行（length>0 守卫）。✅
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers 状态（成功加载 true、无 auth false），经 useServerData 透传到 ServersPage。✅
- frontend/src/pages/ServersPage.tsx — `?tag=` URL 持久化（tagKey 归一、replace 导航）、tagOptions/tabCounts 联动、后端搜索透传 tag、tag 失效自动清除（shouldClearTagFilter + hasLoadedServers 防加载前误清）；双路径（后端 search_servers / 前端 selectServerPage）均支持 tag；与 origin 差异仅 typeFilteredServers 替代 allServers（桌面 builtin 过滤适配，合理）。✅
- frontend/src/pages/Dashboard.tsx — Stat 零值中性色（value===0 → var(--hub-ink)），origin 3ca8eb0 parity。✅
- frontend/src/pages/ActivityPage.tsx — 零值分支提前于 tone 分支，同上 parity。✅
- frontend/src/components/ui/LanguageSwitch.tsx — hub-icon-btn + h-4 w-4（8758fb4 parity）+ 下拉 `w-max min-w-24`（16df861/#1515 parity，本轮新增镜像点确认）。✅
- frontend/src/components/ui/ThemeSwitch.tsx — hub-icon-btn + h-4 w-4（8758fb4 parity）。✅

数据/版本/文档：
- servers.json — JSON 合法；与 origin addaed3 版 servers.json 逐条深度比较：389 条目、键集与每条内容完全一致（0 差异）。✅
- 版本四源 26.11.16 — package.json / frontend/package.json / Cargo.toml / tauri.conf.json 一致；两 lockfile 版本行同步。✅
- doc/upgrade/26.11.16.md — 第三十一轮记录（2 镜像 + 3 不镜像 + 重启提示），与 AGENTS.md 台账一致。✅
- AGENTS.md §4.4 — 基线 addaed3、版本 26.11.16、不镜像台账扩充（#1508/#1513/#1510 等）、第三十/三十一轮记录完整。✅
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 更新，六语言键集完整一致。✅

验证（本轮实测）：vitest serverTags/serverFilters/serverTagsImport 3 文件 32 测试全过；cargo test --lib tag* 9 passed、openapi 55 passed、normalize 6 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 与 origin `config.tags !== undefined`（origin 3edd3ba frontend/src/utils/jsonImport.ts）不一致：导入 JSON 显式 `"tags": null` 时桌面端静默跳过，origin 会报 `"tags" must be an array of strings.`。建议改 `!== undefined` 对齐 origin 报错行为（或记录为有意放宽）。
- 除此之外全量审查无新发现。

## Round 116（2026-11-22，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取 diff/全文 + origin 对照 + 测试运行）：

- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 新测试覆盖直升/幂等 skip 分支。正确，origin 0009-server-tags.sql parity ✓。
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试 ✓。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✓
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags，修复 rebuild_all 抹掉标签 token 的回归（Round 10 发现）。✓
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable 剥离无条件、type 转换仅 nullable===true+string type、example/default/enum 不改写）；新增深度帽 128（origin JS RangeError 可捕获 vs Rust abort，合理加固）；normalize_spec_nullable 跳过 example/examples/default/enum/const 键。测试覆盖含深嵌套不 abort。✓
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃+告警，lenient by design，注释已说明与前端 JSON 导入的差异）。✓
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新 tag 参数（status 后、total 前过滤，顺序正确）、hay 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连，origin comparable parity）。3 个新测试 ✓。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 "tags"。✓
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等，双保险）。✓
- src-tauri/src/rag/service.rs：builtin ServerInfo 补 tags: None。✓
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版逐字节一致（仅注释差异在 TagInput）。✓
- frontend/src/components/ui/TagInput.tsx（新）：与 origin diff 仅差 mirror 注释；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64。✓
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。✓
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。表单路径超长校验依赖后端（TagInput maxLength=64 + 粘贴截断实际挡住），见 [L-1]。
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝（JS .length = UTF-16，与 Rust encode_utf16 一致）、KNOWN_KEYS 补 tags。✓
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 参数。✓
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✓
- frontend/src/components/ServerForm.tsx：TagInput 集成 + getServerTagOptions(allServers) 建议。✓
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag）。✓
- frontend/src/components/JSONImportForm.tsx：预览 tags。✓
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（失败/无 token 时复位 false）。✓
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions、shouldClearTagFilter 自动清除、后端搜索透传 tagFilter（tagKey 小写，后端再小写，双小写无害）。桌面以 typeFilteredServers 替代 origin allServers 计算 counts/tagOptions——桌面 builtin 过滤架构差异，合理。✓
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✓
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）+ w-max min-w-24（16df861），与 origin 一致。✓
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）。✓
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 更新，六语言键完整（脚本校验 + diff 逐条读过）。✓
- servers.json：JSON 合法，与 origin addaed3:servers.json 完全相等（程序化比对）。✓
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，三个 lockfile 同步。✓
- doc/upgrade/26.11.16.md：内容与 AGENTS.md §4.4 第三十一轮条目一致（2 镜像 + 3 不镜像 + 重启提示）。✓
- AGENTS.md §4.4：基线 addaed3、台账新增 8 项裁定、两轮记录，内部一致。✓

验证：vitest 新增 3 测试文件 32 passed；cargo test --lib tag 过滤 9 passed。

新发现：
- [L] frontend/src/utils/serverFormPayload.ts:185 — 表单保存路径的 tags 超长（>64）校验完全依赖后端 create/update 报错（错误信息为英文 "tags must be at most 64 characters"，未经 i18n）；jsonImport 路径有前端校验而表单路径没有。实际影响极小（TagInput maxLength=64 且浏览器粘贴截断），仅错误文案语言不一致。建议：后端错误信息透传即可，或前端 buildServerPayload 前置长度校验。

## Round 117（2026-11-22，全量复核，全新上下文）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 测试覆盖直升/幂等重跑/列保留。✓
- src-tauri/src/models/server.rs：tags 字段 serde skip_serializing_if=None 往返正确；normalize_tags 与 origin normalizeServerTags 逐语义对齐（trim/折叠/大小写去重/UTF-16 长度≤64/空→None）。✓
- src-tauri/src/services/server_service.rs：7 处 SELECT/INSERT/UPDATE 补 tags 列一致；tags_normalized_json 单一规范化源供列写+FTS；map_row 防御性坏 JSON→untagged+warn（origin readStoredServerTags parity）。✓
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags，rebuild_one 通用列拼接与 create/update 的 server_fts_text token 一致（分词器剥括号引号）。✓
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable:true+string type→[T,"null"]/["null"]，无条件剥 nullable，仅递归 schema 键，example/default/enum 数据不改写）；两个 128 深度帽防原生栈溢出，测试验证超深穿透。✓
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃+warn，DB 不变式由 create() 再兜底），注释明示与前端 JSON 导入的宽严差异。✓
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）+ search_servers 新 tag 参数分页前过滤 + hay 含 tags + to_connection_relevant 剥 tags（改标签不强制重连）。✓
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 tags（None→null，与 origin 导出形态一致）。✓
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema，双重规范化幂等，广告与调用时校验一致。✓
- src-tauri/src/services/rmcp_bridge.rs：本轮无改动（任务清单列入但 diff 为空，builtin tags:None 已在 rag/service.rs 补齐）。✓
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags:None。✓
- frontend/src/utils/serverTags.ts（新）：与 origin 逐字节等价（9 个导出全对齐）。✓
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 先于 query 过滤。✓
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，空数组→Rust 端 None。✓
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS+tags；校验与 origin 相同（见下方 L-1 的 null 容忍差异）。△
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传。✓
- frontend/src/types/index.ts：ServerConfig/ServerFormData 加 tags?: string[]。✓
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64，与 origin 等价。✓
- frontend/src/components/ServerForm.tsx：tags 初始化 normalizeTags(initialData?.config?.tags) + TagInput + 建议 from allServers。✓
- frontend/src/components/ServerCard.tsx：getServerTagList 展示标签 chips。✓
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。✓
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true/无 token false），与 origin 同构。✓
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 规范化）、tabCounts/tagOptions 基于 typeFilteredServers（桌面 typeFilter 适配，origin 用 allServers）、shouldClearTagFilter 自动清除、后端/客户端双路径均透传 tag。✓
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✓
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 16df861 一致。✓
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✓
- servers.json：与 origin addaed3 版本逐条目深度相等（389 键全同、0 差异、JSON 合法）。✓
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）+ 两 lockfile：均 26.11.16。✓
- doc/upgrade/26.11.16.md：与 AGENTS.md 第三十一轮记录一致。✓
- AGENTS.md §4.4：基线 addaed3、台账新增 8 条裁定、两轮记录完整。✓
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 全部齐备。✓

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib（tag/v42/from_oapi/spec_normalization）18 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — 桌面用 `config.tags != null` 而 origin 用 `!== undefined`：`tags: null` 在桌面被静默跳过，origin 会报 issue 拒绝。纯 parity 微差（JSON 手写 null 场景），建议改为 `!== undefined` 以完全对齐。
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth — 跳过键 "example"/"examples"/"default"/"enum"/"const" 是全层级无条件跳过：若某 spec 在这些键下嵌套了真正的 schema 容器（非标准用法），其内 nullable 不会被规范化。属文档已声明的有意设计（数据不改写），风险极低，记录不修。

## Round 118（2026-11-22，全量复核，全新上下文）

逐文件结论：
- db/migration.rs：v42 TARGET_VERSION=42、pragma 幂等守卫、apply_migration 分发、测试含 skip 分支重放——正确。
- models/server.rs：tags 字段 serde default/skip_none、normalize_tags（UTF-16 长度对齐 JS String.length、trim/折叠/大小写去重、空→None）、4 个单测——正确，origin #1507 语义对齐。
- services/server_service.rs：7 处 SELECT 补 tags、like_search 第三 bind、server_fts_text 三参、tags_normalized_json 单一规范化源、create/update 列写入与 FTS 同步、map_row 防御性坏 JSON→untagged——正确。
- services/fts_service.rs：Servers 白名单加 tags，与写路径空格拼接 token 一致，防 rebuild 抹除——正确。
- services/openapi_schema.rs：from_openapi_schema（nullable 剥离+type 数组、递归键集、example/default/enum 不改写）与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 命中、数据键跳过）；双 128 深度帽防原生栈溢出；测试含深嵌套边界——正确。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整表，lenient by design，DB 不变式由 create 兜底）——正确。
- services/rag/service.rs：builtin_server_info 补 tags: None——正确（全仓仅此与 server_service 测试两处 ServerConfig 字面量，均已补）。
- mcp/openapi_transport.rs：fetch 后 normalize_spec_nullable + list_tools 输入 schema 再过 from_openapi_schema（幂等双重规范化）——正确。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers tag 参数分页前过滤、hay 含 tags、to_connection_relevant 剥离 tags（编辑标签不强制重连）——正确。
- commands/config.rs：copy/export 两处导出 tags——正确。
- utils/serverTags.ts：与 origin 3edd3ba 逐行一致——正确。
- ui/TagInput.tsx：与 origin 逐行一致（仅多镜像注释）；IME/Backspace/datalist/maxLength 逻辑正确。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——正确。
- utils/serverFormPayload.ts / ServerForm.tsx：payload tags 规范化（空数组→Rust None→NULL 列）、TagInput 接线、建议来自 allServers——正确。
- utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝（UTF-16 length 与 Rust 一致）、KNOWN_KEYS 加 tags——正确。
- JSONImportForm.tsx / ServerCard.tsx / types/index.ts：预览与卡片展示、类型补 tags——正确。
- contexts/ServerContext.tsx：hasLoadedServers 三态（初始 false/成功 true/无服务器 false）——正确。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（filter 不含 search，与 origin 同构适配 typeFilteredServers）、失效自动清除、后端/前端双路径透传 tag、deps 完整——正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity）——正确。
- ui/LanguageSwitch.tsx：w-max min-w-24 + hub-icon-btn（origin 16df861 + 8758fb4 parity）；ThemeSwitch 同；hub-tag/hub-icon-btn CSS 类均存在。
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 全部齐备，i18n 键完整。
- servers.json：合法 JSON（389 顶层键），与 origin addaed3 版本逐字节 IDENTICAL，market_service include_str! 路径正确。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两 lockfile + Cargo.lock 同步。
- doc/upgrade/26.11.16.md：与实际改动一致（addaed3/16df861 镜像、3 项不镜像裁定、重启提示）。
- AGENTS.md §4.4：基线 addaed3、台账追加、两轮记录——与改动一致。
- README.md：纯文档能力描述扩充（历史轮次累积），无代码影响。
- 验证：vitest 新增 3 测试文件 32 passed 实测通过。

新发现：全量审查无新发现。

## Round 119（2026-11-22，全量复核，全新上下文）

逐文件结论（Rust 10 + 前端 16 + 数据/版本/文档）：

- db/migration.rs：v42 TARGET_VERSION 41→42、pragma_table_info 幂等守卫、match 臂、测试（含 rewind 重跑验证 skip 分支）——正确，测试实跑通过。
- models/server.rs：tags Option<Vec<String>> + skip_serializing_if、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64 对齐 origin String.length/空→None）、serde 往返测试——与 origin normalizeServerTags 语义一致。
- services/server_service.rs：7 处 SELECT 补 tags、create/update tags_normalized_json（规范化单源，FTS 文本与列一致）、like_search 第三 bind、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）——正确。
- services/fts_service.rs：Servers 白名单加 tags（JSON 分词后与写路径 token 一致，防 rebuild 抹标签）；rebuild_one 通用列拼接逻辑兼容——正确。
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）与 origin #1482 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 命中、数据键跳过）；双 128 深度帽防原生栈溢出（origin JS RangeError 可捕获，Rust 需显式帽，合理增强）——正确，13 个测试实跑通过。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃+告警，非数组 serde 层失败中止——与 origin ServerConfigValidationError 抛出语义一致）——正确。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、search_servers 新 tag 参数（hay 含 tags、分页前过滤）、to_connection_relevant 剥离 tags（关键：先序列化后 remove，prev 无键 vs next tags:[] 的 presence 差异被剥离消除，不会误触发重连，#1055 语义保持）——正确，3 测试实跑通过。
- commands/config.rs：copy/export 两处 json! 补 tags——正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化（桌面特有强化，rmcp-openapi 调用时校验一致性）+ list_tools input_schema 过 from_openapi_schema（origin #1482 对齐）——正确。
- rag/service.rs：builtin_server_info 补 tags: None——正确。
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（diff 验证仅注释差异）。
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（diff 验证）；IME/Backspace/datalist/逗号提交逻辑正确。
- utils/serverFilters.ts：tag 参数贯穿 filterServers/selectServerPage、haystack 含 tags——正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags) 恒写入（[] → Rust 侧归一为 None，列 NULL）——正确。
- utils/jsonImport.ts：非数组/非字符串拒绝、超长拒绝（对齐 origin 前端行为）、空数组不写入——正确。
- utils/tauriClient.ts：servers/search 映射补 tag——正确。
- types/index.ts：ServerConfig/ServerFormData 补 tags——正确。
- components/ServerForm.tsx：TagInput 集成、initialData tags 归一、建议来自 allServers——正确。
- components/ServerCard.tsx：标签展示（hub-tag 类存在于 index.css）——正确。
- components/JSONImportForm.tsx：预览 tags——正确。
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true/无 token 置 false）——与 origin 一致。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 用 typeFilteredServers（桌面 builtin 过滤的合理适配，origin 用 allServers）、后端/客户端双路径透传 tag、shouldClearTagFilter 自动清除、debounce deps 含 tagFilter——正确。
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行对齐——正确。
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）+ w-max min-w-24（16df861）——与 origin 当前版一致。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 一致。
- servers.json：与 origin addaed3 版逐键逐值完全一致（389 键，0 值差异），JSON 合法。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，lockfile 同步。
- doc/upgrade/26.11.16.md：内容与实际改动一致（2 镜像 + 3 评估）。
- AGENTS.md §4.4：基线 addaed3、台账追加、两轮记录完整自洽。

验证：cargo check 0 错；cargo test --lib 定向 13 passed（v42/normalize_tags/tag_filter/from_oapi/spec_normalization）；vitest 定向 32 passed（serverTags/serverFilters/serverTagsImport）。

新发现：全量审查无新发现。

## Round 120（2026-11-22，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取）：
- db/migration.rs：TARGET_VERSION 41→42、apply_migration 分派、migrate_v42（pragma_table_info 幂等守卫 + ALTER ADD tags TEXT）、v42 测试含版本回退重跑幂等断言 — 正确，无问题。
- models/server.rs：tags: Option<Vec<String>>（serde Option 隐式 default，缺键安全）；normalize_tags trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None，与 origin String.length 语义对齐；serde 往返测试覆盖 — 正确。
- services/server_service.rs：7 处 SELECT 补 tags、like_search 第三 bind（LOWER(COALESCE(tags,'[]')) LIKE）、create/update tags_normalized_json（规范化结果同供 FTS 文本与列写入，单一事实源）、map_row 防御性解析（坏 JSON 告警降级为 untagged，不炸整表）— 正确。
- services/fts_service.rs：Servers text_columns 加 tags；rebuild_one 白名单 SELECT 拼接 + 分词器剥离 JSON 括号/引号，与写路径 server_fts_text 空格拼接 token 一致；非白名单列（env/headers）仍不索引 — 正确。
- services/openapi_schema.rs：from_openapi_schema（nullable→type:[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum/const 不改写）+ normalize_spec_nullable（schema/schemas/definitions 节点定向转换，数据键跳过）+ 双 128 深度帽（超限原样返回，防原生栈溢出）；13 测试全过 — 正确。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃 + 告警，server 不失败；DB 不变量由 create() 再兜底）— 与注释声明的设计一致，正确。
- services/rmcp_bridge.rs：本轮无 tags 相关改动面（未在 diff 中），无需检查项。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配非空键）、search_servers 新增 tag 参数（status 后、分页前过滤，total 正确）、haystack 含 tags、to_connection_relevant 白名单加 tags（改标签不触发重连）+ 3 个单测 — 正确。
- commands/config.rs：get_server_config_for_copy 与 export_settings 均输出 tags — 正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（幂等二次规范化）— 正确。
- rag/service.rs：builtin_server_info 补 tags: None — 正确。
- utils/serverTags.ts（新）：normalizeTag/tagKey/getServerTagList（类型过滤）/normalizeTags（去重保序）/serverHasTag/getServerTagOptions（计数+localeCompare 排序）/buildTagFilterOptions（选中项保留 count 0）/isTagCommitKey/shouldClearTagFilter — 正确。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 过滤在 search 短路之前，haystack 含 tags — 正确。
- utils/serverFormPayload.ts：buildServerPayload 恒写 tags: normalizeTags(formData.tags)（空数组→Rust 端 normalize 为 None）— 正确。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝、超长拒绝（整 server 进 issues）、规范化后空数组不写入 — null 容忍正确。
- utils/tauriClient.ts：servers/search 映射补 tag 参数 — 正确。
- types/index.ts：ServerConfig.tags / ServerFormData.tags — 正确。
- components/ui/TagInput.tsx（新）：Enter/逗号提交（IME isComposing+keyCode 229 防抖）、Backspace 删尾、onBlur 提交、datalist 建议（过滤已选）、maxLength 64 — 正确。
- ServerForm.tsx：formData.tags 初始化 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 getServerTagOptions(allServers)；ServerProvider 包裹整个 App（App.tsx:83），useServerContext 不会抛 — 正确。
- ServerCard.tsx：hub-tag 标签展示（CSS 类存在于 index.css:110）；getServerTagList 每渲染调用两次（[L] 微优化，非缺陷）。
- JSONImportForm.tsx：预览展示 tags（length>0 守卫）— 正确。
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true、无 server false、暴露到 context）— 正确。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tagFilter 经 tagKey 归一、tabCounts 联动、tagOptions（选中项保留）、失效 tag 自动清除（依赖 hasLoadedServers 防误清）、后端搜索透传 tag、客户端路径透传 — 正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐字符 parity（含 value === 0 仅匹配 number 的行为也与 origin 一致）— 正确。
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24，与 origin 16df861 逐字符 parity；hub-icon-btn 类存在（index.css:189）— 正确。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 parity — 正确。
- locales/*.json（6 语言）：tags/tagsPlaceholder/removeTag/tagFilter/allTags/searchPlaceholder 六键全语言齐备，removeTag 含 {{tag}} 插值 — i18n 键完整。
- servers.json：JSON 合法（389 servers），与 origin addaed3 版本逐字节等价（a==b True）— 正确。
- 版本四源：package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.16；lockfile 同步 — 正确。
- doc/upgrade/26.11.16.md：第三十一轮记录（addaed3 + 16df861 镜像、3 项不镜像裁定、重启生效说明）与 AGENTS.md §4.4 台账/轮次记录一致 — 正确。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、不镜像台账追加（#1508/#1513/#1510 等）、第三十/三十一轮记录 — 一致。

验证：cargo test --lib（tag_filter/v42/from_oapi/spec_normalization）13 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：全量审查无新发现（仅 1 条 [L] 备注：ServerCard.tsx:807/809 getServerTagList(server) 同一渲染内调用两次，可提取为变量；纯微优化，非缺陷，不阻塞）。

## Round 121（2026-11-22，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取；Rust tag 测试 9 passed、前端 serverTags/serverFilters/serverTagsImport 32 passed 实跑验证）：

- src-tauri/src/db/migration.rs：v42 TARGET_VERSION 41→42、pragma 幂等守卫、测试含 rewind 重跑验证 skip 分支 — 正确，无新发现。
- src-tauri/src/models/server.rs：tags 字段 skip_serializing_if、normalize_tags（UTF-16 长度对齐 JS String.length、大小写去重、空→None）、serde 往返测试 — 正确，无新发现。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update tags_normalized_json 单一规范化源、FTS 文本与列写入一致、map_row 坏 JSON 防御降级为 untagged、like_search 第三 bind 对齐 — 正确，无新发现。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags（JSON 分词后与写路径空格拼接 token 一致，修复 rebuild 抹除）— 正确，无新发现。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、example/default/enum 不改写、128 深度帽防 native 栈溢出）+ normalize_spec_nullable（schema/schemas/definitions 覆盖、数据键跳过）+ 深度帽测试 — 正确，无新发现。
- src-tauri/src/services/settings_import.rs：tags 导入规范化、非法告警丢弃、非数组 serde 整体失败（与桌面其他字段行为一致，代码已注释说明与 origin zod per-server 拒绝的差异）— [L] 行为分歧已文档化，可接受。
- src-tauri/src/services/rmcp_bridge.rs：本轮无改动、无 tags 引用；ServerConfig 新字段的所有构造点已由 cargo test 编译通过证实全覆盖 — 无新发现。
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数、server_matches_tag（空键全匹配/大小写不敏感/untagged 不命中）、hay 含 tags、to_connection_relevant 剥离 tags（对齐 origin comparable()）— 正确，无新发现。
- src-tauri/src/commands/config.rs：copy/export 补 tags — [L] untagged 时导出 `"tags": null`（json! 宏对 Option::None 序列化为 null），origin templateService 空时省略键；导入侧 Option 容忍 null，仅外观分歧。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema from_openapi_schema（幂等双保险）— 正确，无新发现。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None — 正确。
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行对齐（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）— 正确，无新发现。
- frontend/src/utils/serverFilters.ts：tag 参数、haystack 含 tags、selectServerPage 透传 — 正确。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags(formData.tags) — 正确。
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长拒绝、KNOWN_KEYS 补 tags — 正确。
- frontend/src/utils/tauriClient.ts：search_servers 映射补 tag 默认 '' — 正确。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags — 正确。
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength 64、commit 长度相等短路经推演安全（normalizeTags 只追加不替换）— 正确，无新发现。
- frontend/src/components/ServerForm.tsx：TagInput 接入、initialData tags 规范化、建议来自 allServers — 正确。
- frontend/src/components/ServerCard.tsx：标签展示 hub-tag — 正确。
- frontend/src/components/JSONImportForm.tsx：预览 tags — 正确。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功才置 true、登出重置）供 shouldClearTagFilter 防过早清除 — 正确。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、tagOptions（typeFilteredServers 适配桌面 builtin 过滤，origin 用 allServers，语义等价更优）、tag 失效自动清除 effect、searchActive 不含 tagFilter 时走客户端路径且 selectServerPage 带 tag — 正确，无新发现。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行对齐 — 正确。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 16df861 逐字对齐 — 正确。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 对齐 — 正确。
- servers.json：JSON 合法，与 origin addaed3:servers.json 语义完全一致（diff 通过）— 正确。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，三个 lockfile 同步 — 正确。
- doc/upgrade/26.11.16.md：内容与实际改动一致 — 正确。
- AGENTS.md §4.4：基线 addaed3、台账新增 20 项裁定、两轮记录 — 正确。
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键全语言齐备（实跑验证）+ searchPlaceholder 更新 — 正确。

新发现：
- [L] src-tauri/src/commands/config.rs:408,526 — get_server_config_for_copy/export_settings 对 untagged 服务器导出 `"tags": null`（origin 空时省略键）。建议：与 description 同法仅在 Some 时写入，或保持现状（导入侧 Option 已容忍 null，无功能影响）。
- [L] src-tauri/src/services/settings_import.rs:38 — settings 导入中 tags 非数组会使 serde 拒绝整个导入文件，origin zod 仅拒绝该服务器。代码注释已明示此为桌面既有字段级行为，记录不修。

## Round 122（2026-11-22，全量复核，全新上下文）

逐文件结论（Rust）：
- db/migration.rs：v42 TARGET_VERSION 41→42、pragma 幂等守卫、测试含 skip 分支回卷重跑验证 — 正确，无新发现。
- models/server.rs：tags Option<Vec<String>> + normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）+ serde 往返测试 — 与 origin #1507 语义对齐，无新发现。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列）、like_search 第三 bind 补齐、map_row 坏 JSON 防御降级 untagged — 正确，无新发现。
- services/fts_service.rs：Servers 白名单加 tags；rebuild_one 按白名单列拼接，JSON 括号/引号经分词器剥离后与写路径空格拼接 token 一致 — 无新发现。
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ normalize_spec_nullable（schema/schemas/definitions 命中、数据键跳过）+ 双 128 深度帽与越界透传测试 — 与 origin #1482 逐语义对齐，无新发现。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，DB 不变式由 create 再兜底）— 符合声明的宽松策略，无新发现。
- services/rmcp_bridge.rs：本轮无 tags 相关改动面（未触及），无新发现。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers tag 参数在分页前过滤、hay 含 tags、connection_relevant 剥离 tags（编辑标签不强制重连）+ 3 组测试 — 无新发现。
- commands/config.rs：get_server_config_for_copy/export_settings 补 tags — 见 [L-1]。
- mcp/openapi_transport.rs：connect 时 normalize_spec_nullable 先于工具生成，call_tool 复用同一 tool_collection（规范化后 schema），list_tools 再过 from_openapi_schema（幂等）— 广告与调用时校验一致，无新发现。
- rag/service.rs：builtin_server_info 补 tags: None — 无新发现。

逐文件结论（前端）：
- utils/serverTags.ts（新）：与 origin frontend/src/utils/serverTags.ts 逐行对齐（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）— 无新发现。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 过滤先于 query，haystack 含 tags — 无新发现。
- utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags(formData.tags) — 见 [L-2]。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝、超长拒绝、空数组不写 — 无新发现。
- utils/tauriClient.ts：servers/search 映射补 tag — 无新发现。
- types/index.ts：ServerConfig.tags / ServerFormData.tags — 无新发现。
- components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229 防抖、Backspace 删尾、datalist 建议、maxLength=64、onBlur 提交 — 无新发现。
- components/ServerForm.tsx：tags 初始化 normalizeTags(initialData?.config?.tags)（非数组安全）、TagInput 接入、建议来自 allServers — 无新发现。
- components/ServerCard.tsx：getServerTagList 展示标签 — 无新发现。
- components/JSONImportForm.tsx：预览 tags — 无新发现。
- contexts/ServerContext.tsx：hasLoadedServers 仅成功加载置 true、登出重置 — 无新发现。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（filter 后计数，与 origin 用 allServers+filter 等价，builtin 无标签）、tag 失效自动清除 effect、双路径（后端搜索/客户端分页）均透传 tag — 无新发现。
- pages/Dashboard.tsx：Stat value===0 中性色（数值型调用方核实）— 无新发现。
- pages/ActivityPage.tsx：s.value===0 分支提前 — 无新发现。
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24（origin #1515 镜像）— 无新发现。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin #1492 镜像）— 无新发现。

数据/版本/文档：
- servers.json：合法 JSON，389 键，与 origin addaed3 版本逐值完全一致（a==b true）— 无新发现。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，lockfile 同步 — 无新发现。
- doc/upgrade/26.11.16.md：addaed3/16df861 镜像 + 3 项不镜像裁定，与 AGENTS.md 台账一致 — 无新发现。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、第三十/三十一轮记录、不镜像台账扩充 — 无新发现。
- i18n：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 六语言齐全；searchPlaceholder 同步更新 — 无新发现。

新发现：
- [L] src-tauri/src/commands/config.rs:408/526 — 导出/复制走 json! 宏，untagged 服务器会显式写出 "tags": null（skip_serializing_if 不作用于 json!）。仅外观差异，settings_import 的 Option 反序列化容忍 null，往返无损。建议：可改为仅在 Some 时插入键，非必须。
- [L] frontend/src/utils/serverFormPayload.ts:185 — 表单保存路径未显式校验单标签 ≤64（origin 前端 normalizeServerTags 会 throw）。实际由 TagInput maxLength=64 兜底 + 后端 create/update normalize_tags 拒绝并报错，用户可见错误提示，无静默截断。建议：可在 buildServerPayload 前置校验以获得更友好的表单内错误，非必须。

除上述 2 条 [L] 外，全量审查无新发现。

## Round 123（2026-11-22，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取 diff/全文 + origin 对照）：
- db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。正确，origin 0009-server-tags.sql parity ✓。
- models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试覆盖。✓
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加第三 bind（tags LIKE）、map_row 防御性读（坏 JSON 告警降级为 untagged，origin readStoredServerTags parity）。✓
- services/fts_service.rs：Servers text_columns 加 tags；rebuild_all 每次启动自愈，存量 DB 无需版本戳。✓
- services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 剥离无条件、type 数组转换、递归键集合一致、example/default/enum 不改写）；深度帽 128 为桌面端安全增强（Rust 栈溢出 abort 不可捕获）；normalize_spec_nullable 跳过 example/examples/default/enum/const 键。测试覆盖含深嵌套不 abort。✓
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，与前端 JSON 导入拒绝语义差异已在注释说明，origin settingsSync parity）。✓
- services/rag/service.rs：builtin_server_info 补 tags: None（结构体字段新增的必要跟随）。✓
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema；与 origin openapi.ts #1482 落点等价。✓
- commands/servers.rs：search_servers 新增 tag 参数（server_matches_tag 大小写不敏感精确、空键全匹配、untagged 不命中非空键，分页前过滤）；搜索 hay 含 tags（FTS 主路径经 text_columns 已含 tags，LIKE 降级路径 like_search 已含 tags LIKE，召回闭环）；to_connection_relevant 剥离 tags（编辑标签不触发重连，origin comparable parity）。测试覆盖。✓
- commands/config.rs：copy/export 两处补 tags（Option 序列化为 null/数组，settings_import 反序列化容忍 null，往返闭环）。✓
- utils/serverTags.ts（新）：与 origin 逐行一致。✓
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags；全部调用方（仅 ServersPage）已更新。✓
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。✓
- utils/jsonImport.ts：null 容忍（!= null 跳过）、非数组/非字符串拒绝、超长（JS UTF-16 length，与 Rust encode_utf16 口径一致）拒绝。✓
- utils/tauriClient.ts：servers/search 映射补 tag。✓
- types/index.ts：ServerConfig/ServerFormData 补 tags。✓
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist、onBlur commit）。✓
- ServerForm.tsx：TagInput 集成 + 建议 from getServerTagOptions(allServers)。✓
- ServerCard.tsx：标签展示（hub-tag 类存在于 index.css）。✓
- JSONImportForm.tsx：预览 tags。✓
- contexts/ServerContext.tsx：hasLoadedServers（加载成功置 true、无服务器分支置 false），origin parity；useServerData 透传整个 context，ServersPage 解构可用。✓
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（含选中项失效时 count 0 保留）、shouldClearTagFilter 自动清除、后端搜索路径透传 tag、客户端路径传参。与 origin 适配桌面分页后端架构，合理。✓
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✓
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24（origin 8758fb4 + 16df861 合并 parity）；ThemeSwitch.tsx 同 8758fb4。✓
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全，JSON 合法。✓
- servers.json：与 origin addaed3 版本逐键深度相等（389 键，0 差异），JSON 合法。✓
- 版本四源 26.11.16（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）+ 两 lockfile 同步。✓
- doc/upgrade/26.11.16.md、26.11.15.md、26.11.14.md、AGENTS.md §4.4（第三十一轮条目 + 台账扩充）：内容与实际改动一致。✓
- 验证：tsc --noEmit 0 错；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：全量审查无新发现。

## Round 124（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取；Rust 10 + 前端 16 + 数据/版本/文档）：

- db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 直升/回退重跑测试，读毕，正确。
- models/server.rs：tags 字段（skip_serializing_if None）+ normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致（长度错误 vs 前端容忍的差异为 Rust 侧有意收紧），serde 往返测试覆盖，正确。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，origin readStoredServerTags parity），读毕，正确。
- services/fts_service.rs：Servers 白名单加 tags；lindera 分词器将 `["a","b"]` 与写路径空格拼接产生相同 token（本轮核实 tokenizer 行为），rebuild 与写路径一致，正确。
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable 剥离/type 数组/递归键集/example-default-enum 不改写），深度帽 128 为合理 Rust 化偏离（JS RangeError 可捕获 vs Rust abort）；normalize_spec_nullable 为桌面端补充（rmcp-openapi 用原始 spec 校验），example/examples/default/enum/const 跳过正确，测试 18 项全过。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃+告警，DB 不变量由 create 再兜底），与注释声明一致，正确。
- services/rmcp_bridge.rs：本轮无 tags 相关改动需求（bridge 不触碰 ServerConfig.tags 面），核对无遗漏。
- commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不命中）+ search_servers 新增 tag 参数（分页前过滤，total 正确）+ hay 含 tags（FTS 主路径已索引 tags，LIKE 降级路径也已覆盖，tag-only 搜索可达）+ to_connection_relevant 剥离 tags（origin 白名单式 pick 天然排除，桌面黑名单式 remove 等价），测试过，正确。
- commands/config.rs：get_server_config_for_copy/export_settings 输出 tags（None→null，导入端 serde Option 容忍），正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools input_schema 过 from_openapi_schema，广告与调用时校验一致，正确。
- rag/service.rs：builtin_server_info 补 tags: None（结构体新字段），正确。
- utils/serverTags.ts：与 origin 3edd3ba 逐字节一致（仅加注释），正确。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 先于 query 过滤、haystack 含 tags，与 origin 一致，正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 端归一为 NULL），正确。
- utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空不写），`!= null` 比 origin `!== undefined` 更容忍 null（合理），与 origin 逐语义一致，正确。
- utils/tauriClient.ts：servers/search 映射补 tag 参数（与 Rust `tag: String` 对齐），正确。
- types/index.ts：ServerConfig.tags / ServerFormData.tags，正确。
- components/ui/TagInput.tsx：与 origin 逐字节一致（仅加注释）；IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur 提交，正确。
- components/ServerForm.tsx：TagInput 接入 + 建议 from allServers + normalizeTags 初始化，正确。
- components/ServerCard.tsx：标签展示（hub-tag 样式类已存在于 index.css），正确。
- components/JSONImportForm.tsx：预览 tags，正确。
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录置 false），供 tag 失效自动清除门控，正确。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（typeFiltered 口径与桌面架构一致）、后端搜索透传 tagFilter、失效自动清除 effect，与 origin 逐语义对齐（桌面化差异合理），正确。
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（3ca8eb0 parity），正确。
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24（16df861 parity，逐字符核对 origin diff），正确。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4 parity），正确。
- servers.json：与 origin addaed3 版本逐字节 IDENTICAL（diff 核实），JSON 合法（python json.load 通过），正确。
- 版本四源：package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.16，三个 lockfile 同步，正确。
- doc/upgrade/26.11.16.md：内容与实际改动一致（2 镜像 + 3 评估），正确。
- AGENTS.md §4.4：基线 addaed3、台账追加、两轮记录，与实际一致，正确。
- locales 六语言：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）+ searchPlaceholder 更新，六语言齐全，i18n 键完整。

验证：cargo test --lib（tag/v42/from_oapi/spec_normalization 选择器）18 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] src-tauri/src/services/openapi_schema.rs:normalize_spec_nullable_depth — "schema" 子树经 from_openapi_schema_depth 转换后，其内部若再嵌套名为 "schema"/"schemas"/"definitions" 的键不会被继续遍历（from_openapi_schema_depth 只递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf）。极端 spec 形态下该片段 nullable 残留（降级为不转换，不崩溃）。与 origin fromOpenApiSchema 同limitation，属 origin parity，建议记录不修。
- [L] frontend/src/utils/serverFormPayload.ts:185 — buildServerPayload 的 normalizeTags 不强制 64 上限（TagInput maxLength=64 已挡住键入/粘贴；建议 datalist 与 initialData 理论上可带入超长 tag），超长时 Rust create/update 会报错拒绝而非静默截断——与 origin 前端行为一致（origin 同样在前端不设限、持久化层抛错），建议记录不修。
- [L] README.md:36（改动集上下文行，非本轮引入）— "支持分组、智能路由、****** 鉴权" 存在乱码/脱敏残留星号，建议后续轮次顺手修正。

除上述 3 条 [L]（均为 parity 一致或非本轮引入）外，全量审查无 [H]/[M] 新发现。

## Round 125（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 + origin 对照 + cargo check/test、tsc、vitest 实测）：

**Rust**
- db/migration.rs：v42 幂等加 servers.tags TEXT（pragma 守卫 + skip 分支测试覆盖重跑路径），TARGET_VERSION 41→42，测试直插/读写/幂等全过。✅
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None，serde 往返测试过）；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（与 origin JS String.length 语义对齐）/空→None，4 个单测过。✅
- services/server_service.rs：7 处 SELECT 补 tags 列；create/update 经 tags_normalized_json（规范化结果同时喂 FTS 文本与列写入，单一事实源）；like_search 加第三 bind（COALESCE(tags,'[]') LIKE，转义与 ESCAPE 一致）；map_row 防御性读坏 JSON→warn+untagged（origin readStoredServerTags parity）。✅
- services/fts_service.rs：Servers 白名单加 tags——修复 rebuild_all 启动重建会抹掉标签 token 的一致性缺陷，注释论证充分（JSON 标点被分词器剥离后与空格拼接 token 等价）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable+string type→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 数据不改写），额外加 128 深度帽防原生栈溢出（origin JS RangeError 可捕获、Rust abort 不可，桌面端加帽是正确增强）；normalize_spec_nullable 跳过 example/examples/default/enum/const 键；44 测试全过。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+warn，lenient by design，注释说明与前端 JSON 导入拒绝语义的差异）。✅
- services/rag/service.rs：builtin_server_info 补 tags: None（编译必需）。✅
- commands/servers.rs：search_servers 新增 tag 参数（tauriClient 映射同步）；server_matches_tag 大小写不敏感精确匹配、空 key 全匹配、untagged 不匹配；hay 计数含 tags；to_connection_relevant 剥离 tags（编辑标签不触发重连，与 origin comparable 一致）；3 个 tag_filter 测试过。✅
- commands/config.rs：get_server_config_for_copy 与 export_settings 均输出 tags（导出/复制往返完整）。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输出前 from_openapi_schema 双保险（幂等，二次转换无副作用）；call-time jsonschema 校验与 list_tools 广告一致。✅

**前端**
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐字节一致（仅多镜像注释）。✅
- components/ui/TagInput.tsx（新）：与 origin 逐字节一致（仅注释）；Enter/逗号/IME isComposing+keyCode 229/Backspace 删尾/datalist 建议/maxLength 64。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，与 origin 同构。✅
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空→[]，Rust 端归一为 NULL）。✅
- utils/jsonImport.ts：tags 非数组/非字符串元素拒绝、超长（UTF-16 length）拒绝、空数组不写入；KNOWN_KEYS 加 tags。✅
- utils/tauriClient.ts：search_servers 映射加 tag（默认 ''）。✅
- types/index.ts：ServerConfig/ServerFormData 加 tags?: string[]。✅
- components/ServerForm.tsx：TagInput 集成 + allServers 标签建议 + 编辑回填 normalizeTags。✅
- components/ServerCard.tsx：标签展示（hub-tag 样式类已存在于 index.css）。✅
- components/JSONImportForm.tsx：预览展示 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功才置 true，失败保持 false，防 shouldClearTagFilter 误清）；useServerData 透传整个 context，ServersPage 可解构。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（typeFiltered+filter，不含 search，与 origin 结构同）、失效自动清除 effect、后端搜索透传 tag、客户端路径 selectServerPage 传 tag；桌面双路径（后端搜索/客户端过滤）均覆盖。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 16df861 一致；ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅

**数据/版本/文档**
- servers.json：JSON 合法，与 origin addaed3 版内容完全相等（python json 比对 equal=True）。✅
- 版本四源 26.11.16：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 一致，三个 lockfile 同步。✅
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 不镜像 + 重启提示）。✅
- AGENTS.md §4.4：基线 addaed3、台账追加 8 项、两轮记录、验证数据与实测相符。✅

**实测验证**：cargo check 0 错 0 警；cargo test --lib tag 9 passed、openapi_schema 44 passed；tsc 0 错；vitest 229 passed（22 文件）。

新发现列表：全量审查无新发现。

## Round 126（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff/全文 + origin 对照 + 实测验证）：

**Rust（10 文件）**
- db/migration.rs：v42 `servers.tags TEXT` 幂等（pragma_table_info 守卫），测试覆盖直升/直插/NULL/重跑 skip 分支。✅
- models/server.rs：`tags: Option<Vec<String>>`（skip_serializing_if None）；`normalize_tags` trim/空白折叠/大小写去重/UTF-16 长度≤64（对齐 JS String.length）/空→None；serde 往返测试。✅
- services/server_service.rs：7 处 SELECT 补 tags；create/update 经 `tags_normalized_json`（规范化结果同时供列写入与 FTS 文本，单一事实源）；like_search 加 `COALESCE(tags,'[]')` LIKE 第三绑定；map_row 防御性读（坏 JSON 告警→untagged，不炸整表）。✅
- services/fts_service.rs：Servers 白名单补 tags；charabia 分词器会把 `["a","b"]` 剥括号/引号成与 server_fts_text 相同 token，rebuild_all 与写路径一致。✅
- services/openapi_schema.rs：`from_openapi_schema`（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ `normalize_spec_nullable`（schema/schemas/definitions 节点，example/examples/default/enum/const 跳过）+ 双 128 深度帽（防原生栈溢出 abort）；44 测试全过。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，lenient by design，与前端拒绝语义不同——注释已声明）。✅
- services/rmcp_bridge.rs：本轮无 tags 相关改动需求（tags 非连接相关，bridge 不触碰）。✅
- commands/servers.rs：`server_matches_tag`（空 key 全匹配/大小写不敏感精确/untagged 不匹配非空 key）；search_servers 新增 tag 参数，过滤在 total 计数前；hay 计数含 tags；`to_connection_relevant` 剥离 tags（对齐 origin comparable()）。✅
- commands/config.rs：copy/export 两处 JSON 补 tags 字段（copy 含未脱敏 tags——tags 非敏感，与 origin 一致）。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输入 schema 经 from_openapi_schema，广告与调用时校验一致（F-1）。✅
- （附带）rag/service.rs：builtin_server_info 补 tags: None 编译适配。✅

**前端（16 文件）**
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 query。✅
- utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)。✅
- utils/jsonImport.ts：非数组/非字符串拒绝；`!= null` 容忍 null（origin 为 `!== undefined` 会拒 null——桌面端有意放宽，属已声明偏差，行为合理）；超长拒绝。✅
- utils/tauriClient.ts：servers/search 映射补 tag 透传。✅
- types/index.ts：ServerConfig/ServerFormData 补 tags?: string[]。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（仅多镜像注释）；Enter/逗号/IME isComposing+keyCode 229/Backspace 删尾/datalist/onBlur 提交。✅
- components/ServerForm.tsx：tags 初始 normalizeTags(initialData)、TagInput + 全库建议。✅
- components/ServerCard.tsx：getServerTagList 展示 hub-tag 徽章。✅
- components/JSONImportForm.tsx：预览展示 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true/无服务器置 false），与 origin 同构。✅
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 规范化）、tabCounts/tagOptions/allTagOptions memo、shouldClearTagFilter 自动清除、后端搜索透传 tag；桌面用 typeFilteredServers 替代 origin 的 allServers 作基底——与桌面 typeFilter 体系一致的合理适配。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 → var(--hub-ink)），对齐 origin 3ca8eb0。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24（8758fb4 + 16df861 双镜像齐）。✅
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4。✅

**数据/版本/文档**
- servers.json：`python3 -m json.tool` 解析合法，且与 origin addaed3:servers.json 逐字节等价（diff 为空）。✅
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，lockfile 同步。✅
- doc/upgrade/26.11.16.md：两镜像 + 三不镜像条目与 AGENTS.md §4.4 一致，升级说明含重启提示。✅
- AGENTS.md §4.4：基线 addaed3、台账追加（#1508/#1513/#1510 等）、第三十/三十一轮记录、验证数据。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags/searchPlaceholder 六键齐全。✅

**实测验证（本轮执行）**：cargo test --lib tag 9 passed；cargo test --lib openapi_schema 44 passed；tsc --noEmit 0 错；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现列表：全量审查无新发现。

## Round 127（2026-11-22，全新上下文全量复核）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 重跑验证 skip 分支）。正确，origin #1507 0009 迁移 parity。✓
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None，serde 往返测试覆盖）+ normalize_tags（trim/空白折叠/UTF-16 长度≤64 先于大小写去重，与 origin normalizeServerTags 逐语义对齐，空→None）。✓
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本与列，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警→untagged，origin readStoredServerTags parity）、测试夹具补 tags: None。✓
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags（JSON 数组经分词器与写路径空格拼接产生同 token，防 rebuild 抹除）。✓
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组，仅递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 天然不改写，与 origin fromOpenApiSchema parity）+ normalize_spec_nullable（schema/schemas/definitions 特判 + example/examples/default/enum/const 跳过）+ 双 128 深度帽（防原生栈溢出 abort，超限透传）+ 12 个新测试含深嵌套不 abort。✓
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警；origin readStoredServerTags 是过滤保留合法项——桌面整表丢弃更保守，注释已声明为设计选择）。[L] 记录。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（对已规范化 spec 幂等无害）。✓
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（分页前 server_matches_tag 大小写不敏感精确匹配，空 key 全匹配，untagged 不命中非空 key）+ hay 含 tags + to_connection_relevant 剥离 tags（编辑标签不强制重连，origin CONNECTION_RELEVANT 白名单不含 tags parity）+ 3 个 tag_filter 测试。✓
- src-tauri/src/commands/config.rs：get_server_config_for_copy / export_settings 均输出 tags。✓
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（编译完整性）。✓
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✓
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 query。✓
- frontend/src/utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)。✓
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝整个 server；超长拒绝（JS length=UTF-16，与 Rust encode_utf16 一致）。[L] 边缘：超长 tag 若为先前合法 tag 的大小写重复，先被 normalizeTags 去重吞掉而绕过超长检查（origin normalizeServerTags 先查长度后去重会抛错）——仅影响导入校验报错文案，不影响数据安全。✓
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag（默认 ''）。✓
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✓
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit）。✓
- frontend/src/components/ServerForm.tsx：tags 字段 + TagInput + 建议（getServerTagOptions(allServers)）；ServerProvider 包裹全 App，useServerContext 安全。✓
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag 类已存在于 index.css）。✓
- frontend/src/components/JSONImportForm.tsx：预览显示 tags。✓
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录置 false），供 tag 失效自动清除门控。✓
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（当前筛选可见集 + 选中项保底）、后端搜索透传 tag、失效自动清除 effect、client 路径 selectServerPage 传 tag。✓
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值计数中性色（value===0 提前分支，origin #1504 parity）。✓
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24（Tailwind v4 合法，origin #1515 parity）。✓
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin #1492 parity）。✓
- servers.json：与 origin addaed3 版本 md5 完全一致，JSON 合法（389 键顶层 dict）。✓
- 版本四源：package.json / frontend/package.json / src-tauri/Cargo.toml / tauri.conf.json 均 26.11.16；三个 lockfile 同步。✓
- doc/upgrade/26.11.16.md：内容与实际改动一致。✓
- AGENTS.md §4.4：基线 addaed3、台账新增 8 项裁定、两轮记录完整。✓
- i18n：6 语言均含 server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键。✓

验证：vitest 新增 3 测试文件 32 passed；cargo test --lib tag 过滤 9 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:193 — 超长 tag 若与先前 tag 仅大小写不同，会先被 normalizeTags 去重移除，绕过 SERVER_TAG_MAX_LENGTH 拒绝（origin normalizeServerTags 先查长度后去重）。建议：normalizeTags 后再对原始输入逐项做长度检查，或在 normalizeTags 内加长度校验。纯校验报错路径，无数据风险。
- [L] src-tauri/src/services/settings_import.rs:141 — 非法 tags 整表丢弃并告警，origin readStoredServerTags 为过滤保留合法项；行为更保守且注释已声明为设计选择，仅 parity 偏差记录，不建议改。

## Round 128（2026-11-22，全新上下文全量复核）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 TARGET_VERSION=42、apply_migration 分支、migrate_v42 pragma 幂等守卫 + ALTER TABLE servers ADD COLUMN tags TEXT；新增测试覆盖 fresh-DB 直插/直查/幂等重跑（set_version 回退验证 skip 分支）。✓
- src-tauri/src/models/server.rs：ServerConfig.tags Option<Vec<String>>（default/skip_serializing_if none）；normalize_tags trim/空白折叠/大小写去重/encode_utf16≤64（与 JS String.length 语义一致）/空→None；4 个单测含 serde 往返省略。✓
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags 列；like_search 第三 bind（COALESCE(tags,'[]') LIKE）；server_fts_text 追加 tags（与列写入同源规范化 tags_normalized_json）；create/update INSERT/UPDATE 列序与 bind 序核对一致；map_row tags 防御读（map_err(log).ok().flatten()，坏 JSON 降级为 untagged 不炸整表）。✓
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags；rebuild_one 源表列空格拼接与 server_fts_text 写路径 token 一致（JSON 括号/引号被分词器剥离），rebuild 不再抹标签。✓
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ 128 深度帽（超帽原样返回，防原生栈溢出）；normalize_spec_nullable（schema/schemas/definitions 入口 + example/examples/default/enum/const 跳过）；测试覆盖深度帽链完整存活。✓
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 与 list_tools 广告一致）；list_tools input_schema 再过 from_openapi_schema（幂等，双保险）。✓
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入时 normalize_tags（非法整组丢弃+warn，DB 不变式由 create() 再兜底）；非数组在 serde 层失败与既有字段语义一致。✓
- src-tauri/src/commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不匹配）；search_servers 新增 tag 参数、hay 含 tags、过滤在 total 计数前；to_connection_relevant 剥离 tags（编辑标签不强制重连，origin comparable parity）；3 个 tag_filter 测试。✓
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 "tags"（None 序列化为 null，导入两侧均容忍 null，仅外观问题）。✓
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✓
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 逐行一致。✓
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 一致（仅多镜像注释）；Enter/逗号/IME isComposing+keyCode 229/Backspace 删尾/datalist/maxLength 64。✓
- frontend/src/utils/serverFilters.ts：与 origin 逐行一致（tag 参数、haystack 含 tags）。✓
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags) 与 origin 同位；其余差异为桌面既有 OAuth/openapi 分歧，非本轮面。✓
- frontend/src/utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、null 容忍跳过——桌面有意宽于 origin 的 !== undefined）；.length UTF-16 与 Rust encode_utf16 一致。✓
- frontend/src/utils/tauriClient.ts：search_servers 映射补 tag ?? ''。✓
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags?: string[]。✓
- frontend/src/components/JSONImportForm.tsx：预览展示 tags（与 origin 同）。✓
- frontend/src/components/ServerCard.tsx：hub-tag 展示（与 origin 同）。✓
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 建议 + normalizeTags 初始化（与 origin 同）。✓
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true/无服务器置 false，与 origin 同；错误路径保持原值，shouldClearTagFilter 因此不误清）。✓
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions/shouldClearTagFilter 联动、后端搜索透传 tag、client 路径透传；与 origin 语义一致（typeFilteredServers 为桌面既有架构差异）。✓
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 parity）。✓
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）+ 下拉 w-max min-w-24（16df861，与 origin diff 逐字一致）。✓
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）。✓
- servers.json：JSON 合法，389 条目，与 origin addaed3 版本完全相等（python 深比较 True）。✓
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两处 lockfile 同步。✓
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 不镜像 + 重启提示）。✓
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账追加 #1508/#1513/#1510 等、第三十/三十一轮条目完整。✓
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全（es/fr/tr/vi 抽查确认），searchPlaceholder 更新。✓
- 验证：cargo check 0 错 0 警（本轮实测）。

新发现：
- [L] src-tauri/src/commands/config.rs:408/526 — 导出/copy 中 untagged 服务器输出 "tags": null（而非省略键）。两侧导入均容忍 null，无功能影响；如需与 serde skip_serializing_if 语义一致可改为条件插入。建议：低优先级，可不修。
- 其余全量审查无新发现。

## Round 129（2026-11-22，全量复核，全新上下文）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。正确，无新发现。
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试覆盖。无新发现。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本与列写入，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。无新发现。
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags；rebuild 读原始 JSON 列，tokenizer 剥离 `["` 等分隔符后与写路径空格拼接 token 一致（注释+测试佐证）；白名单机制防密钥列入索引未被破坏。无新发现。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 落 `_` 分支不改写）+ normalize_spec_nullable（schema/schemas/definitions 处理 + example/examples/default/enum/const 跳过）+ 双 128 深度帽防原生栈溢出；测试覆盖含深嵌套不 abort。无新发现。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，与 origin throw 语义对齐为「拒绝该 server 的 tags」；DB 不变量由 create() 再兜底）。无新发现。
- src-tauri/src/commands/servers.rs：server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不命中）+ search_servers 新增 tag 参数（分页前过滤）+ hay 含 tags + to_connection_relevant 黑名单加 "tags"（与 origin 白名单 pick 等价：tags 不参与重连判定）；3 个 tag 测试。无新发现。
- src-tauri/src/commands/config.rs：copy/export 两处 JSON 加 "tags"（None 序列化为 null，导入端 Option 容忍）。无新发现。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call 时校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（对已规范化 spec 幂等）。无新发现。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（结构体字面量完整性）。无新发现。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。无新发现。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags；默认参数向后兼容。无新发现。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 加 tags: normalizeTags(formData.tags)。无新发现。
- frontend/src/utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空→不写）；`!= null` 比 origin `!== undefined` 对 null 更宽容（null 静默跳过而非报错）——有意为之的桌面端宽容，可接受。无新发现。
- frontend/src/utils/tauriClient.ts：servers/search 映射加 tag（默认 ''）。无新发现。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 加 tags?: string[]。无新发现。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur 提交）。无新发现。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 建议 from allServers + 初始 normalizeTags。无新发现。
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag，normalize 后唯一可作 key）。无新发现。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。无新发现。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功加载置 true、空列表早退置 false），与 origin 语义一致。无新发现。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts/tagOptions/allTagOptions 联动、失效 tag 自动清除、后端搜索透传 tag、客户端路径 selectServerPage 透传；桌面适配（typeFilteredServers 而非 allServers）合理。无新发现。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支），与 origin 3ca8eb0 一致。无新发现。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24，与 origin 16df861 逐字符一致。无新发现。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。无新发现。
- servers.json：与 origin addaed3 版本逐键深度相等（389 项，0 差异），JSON 合法。无新发现。
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）+ 两 lockfile：均 26.11.16，一致。无新发现。
- doc/upgrade/26.11.16.md：内容与实际改动面（servers.json 刷新 + LanguageSwitch）一致，评估裁定记录完整。无新发现。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、第三十/三十一轮记录、不镜像台账扩充，与改动一致。无新发现。
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全，searchPlaceholder 更新。无新发现。

新发现列表：全量审查无新发现（3 条 [L] 级观察，均为有意设计或极端边界，不建议改动：
1. [L] commands/config.rs 导出对 untagged server 写 `"tags": null` 而非省略键——导入端 Option 容忍，无功能影响；
2. [L] jsonImport.ts 对 `tags: null` 静默跳过（origin 会报 "must be an array"）——桌面端有意宽容，已在注释说明；
3. [L] normalize_spec_nullable_depth 在任意深度把 "schemas"/"definitions" 键当 schema 注册表处理——数据对象恰含同名键的极端 spec 才会误改写，且有 128 深度帽兜底）。

## Round 130（2026-11-22，全量复核，全新上下文）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。正确，无新发现。
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）+ normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）+ 4 个单测含 serde 往返。与 origin #1507 语义对齐，无新发现。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。bind 顺序与占位符一致，无新发现。
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags——rebuild 与 create/update 写路径 token 一致（Round 10 发现的抹除问题已修）。无新发现。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ normalize_spec_nullable（schema/schemas/definitions 命中、数据键跳过）+ 双 128 深度帽 + 深度帽测试。与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐，无新发现。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非法整表丢弃+告警，注释已声明与前端 JSON 导入的宽严差异为有意设计）。无新发现。
- src-tauri/src/services/rmcp_bridge.rs：本轮无 diff（任务清单列出但改动集不含），确认无需检查项。
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（分页前过滤、total 正确）、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、haystack 加 tags、to_connection_relevant 剥离 tags（与 origin CONNECTION_RELEVANT_CONFIG_FIELDS 白名单不含 tags 等价）。3 个 tag_filter_tests。无新发现。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 加 "tags"——None 时序列化为 null，settings_import RawServerConfig tags: Option 反序列化 null→None，往返安全。无新发现。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（先于工具生成）+ list_tools input_schema 过 from_openapi_schema。广告与调用时校验一致。无新发现。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（编译完整性）。无新发现。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 逐行一致（SERVER_TAG_MAX_LENGTH/normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。无新发现。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 先于 query 过滤。与 origin 一致。无新发现。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 端 normalize 为 None→DB NULL，往返安全）。与 origin 一致。无新发现。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝、normalize 后超长拒绝（continue 该 server）、空数组不写入。null 容忍（!= null）。无新发现。
- frontend/src/utils/tauriClient.ts：servers/search 映射加 tag: b?.tag ?? ''。唯一调用方，参数齐全。无新发现。
- frontend/src/types/index.ts：ServerConfig.tags?: string[]、ServerFormData.tags?: string[]。无新发现。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229、datalist、onBlur commit、maxLength）。无新发现。
- frontend/src/components/ServerForm.tsx：tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 allServers。无新发现。
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag），getServerTagList 防御。与 origin 一致。无新发现。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags（length>0 守卫）。与 origin 一致。无新发现。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true、未登录 false），供 shouldClearTagFilter。与 origin 一致。无新发现。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、tagOptions（可见服务器计数+选中项保底）、失效自动清除 effect、后端搜索透传 tag、客户端路径透传。桌面适配（typeFilteredServers 替代 allServers）合理。与 origin 3edd3ba 语义一致。无新发现。
- frontend/src/pages/Dashboard.tsx：value===0 中性色（origin 3ca8eb0 镜像）。无新发现。
- frontend/src/pages/ActivityPage.tsx：零值分支提前（同上）。无新发现。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）+ w-max min-w-24（16df861，与 origin 逐字一致）。无新发现。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）。无新发现。
- locales/*.json（6 语言）：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全 + searchPlaceholder 更新，六语言一致，{{tag}} 插值保留。无新发现。
- servers.json：JSON 合法（389 顶层键），与 origin addaed3 版本逐条深度相等（keyset/内容/无差异项）。无新发现。
- 版本四源：package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.16，三个 lockfile 同步。无新发现。
- doc/upgrade/26.11.16.md：第三十一轮记录（addaed3 + 16df861 镜像、3 项不镜像裁定、重启生效说明），与实际改动一致。无新发现。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账追加 #1508/#1513/#1510 等，与 doc/upgrade 一致。无新发现。
- README.md：功能描述扩充（决策/智能路由/文件历史），非本轮同步面，内容自洽。无新发现。

新发现列表：全量审查无新发现。

## Round 131（2026-11-22，全新上下文全量复核）

- src-tauri/src/db/migration.rs：v42（servers.tags TEXT，pragma 幂等守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。正确。无新发现。
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if none）+ normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64 对齐 origin String.length/空→None）+ 4 组单测含 serde 往返。与 origin normalizeServerTags 语义一致。无新发现。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列写入，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。正确。无新发现。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags；rebuild 路径 SELECT tags JSON 列，分词器剥离括号/引号后与写路径 server_fts_text 空格拼接 token 一致（注释已论证，测试覆盖）。无新发现。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（nullable 恒剥离、type:[T,"null"]/["null"]、递归键集合一致、example/default/enum 不改写）；深度帽 128 为 Rust 侧必要偏离（原生栈溢出 abort 不可捕获），文档化。normalize_spec_nullable 覆盖 schema/schemas/definitions，跳过 example/examples/default/enum/const。测试充分。无新发现。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整组丢弃+告警，lenient 偏离已注释说明，DB 不变量由 create() 兜底）。无新发现。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（双重规范化幂等）。无新发现。
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数、haystack 含 tags、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配非空键）+ 3 组单测；to_connection_relevant 剥离 tags（removal list，确认语义正确——tag 编辑不触发重连）。无新发现。
- src-tauri/src/commands/config.rs：get_server_config_for_copy / export_settings 输出补 tags（None 序列化为 null，导入侧 serde Option 容忍）。无新发现。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（结构体字面量完整性）。无新发现。
- frontend/src/utils/serverTags.ts（新）：与 origin frontend/src/utils/serverTags.ts 逐行比对一致。无新发现。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 同名组件逐行一致（Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur commit）。无新发现。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 过滤先于搜索、haystack 含 tags。与 origin 一致。无新发现。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→[]，Rust 侧 normalize 归 None）。无新发现。
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串元素拒绝（continue）、超长拒绝（normalize 后检查）、空数组不写入 KNOWN_KEYS 补 tags。无新发现。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 参数（默认 ''）。无新发现。
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。无新发现。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags（join(', ')）。无新发现。
- frontend/src/components/ServerCard.tsx：getServerTagList 展示 hub-tag 徽章。无新发现。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + tagSuggestions 来自 allServers + formData.tags 初始化 normalizeTags(initialData?.config?.tags)。无新发现。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true / 无服务器 false），供 tag 失效自动清除门控。无新发现。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（含选中项保留 count:0 分支）、shouldClearTagFilter 自动清除、后端搜索透传 tag、client 路径 selectServerPage 透传；searchActive 门控下 tag-only 场景走 client 路径仍正确过滤。与 origin 结构对齐（desktop 多 typeFilteredServers 层为本地架构）。无新发现。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 → var(--hub-ink)），与 origin 3ca8eb0 一致。无新发现。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24，与 origin 16df861/8758fb4 一致。无新发现。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 一致。无新发现。
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全，searchPlaceholder 更新。无新发现。
- servers.json：与 origin addaed3 版本逐字节等价（python json 深比较 True，389 servers），JSON 合法。无新发现。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两 lockfile + Cargo.lock 同步。无新发现。
- doc/upgrade/26.11.16.md：addaed3+16df861 镜像、3 项不镜像裁定、重启生效说明，与实际改动一致。无新发现。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账追加 #1508/#1513/#1510、第三十/三十一轮记录，与 doc/upgrade 一致。无新发现。
- README.md：功能描述扩充（决策/智能路由/文件历史），非本轮同步面，自洽。无新发现。

验证（本轮实测）：vitest serverTags/serverFilters/serverTagsImport 3 文件 32 测试全过；cargo test --lib tag 过滤 9 测试全过（含 v42 迁移幂等）。

新发现列表：全量审查无新发现。

## Round 132（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取）：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。正确，origin 0009-server-tags.sql parity。✅
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试覆盖。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性解析（坏 JSON 告警降级为 untagged，不炸整表）。✅
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags（JSON 数组分词后与 server_fts_text 空格拼接 token 一致，rebuild 不再抹标签）。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）+ normalize_spec_nullable（schema/schemas/definitions 节点，example/examples/default/enum/const 跳过）+ 双 128 深度帽；44 测试全过。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，类型不匹配 serde 层中止——与注释声明一致）。✅
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、hay 含 tags、to_connection_relevant 白名单含 tags（编辑标签不触发重连，origin comparable parity）；3 个 tag_filter 测试过。✅
- src-tauri/src/commands/config.rs：get_server_config_for_copy / export_settings 均补 tags。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools input_schema 经 from_openapi_schema。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（结构体新字段编译面）。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 逐行 parity（含 shouldClearTagFilter/buildTagFilterOptions/isTagCommitKey）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 parity（IME isComposing/keyCode 229、Backspace 删尾、datalist、onBlur commit）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags；空 tag 键不改变行为。✅
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 写 normalizeTags(formData.tags)。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串元素拒绝整个 server；超长（规范化后 >64）拒绝；空数组不写。与 Rust 侧 lenient 策略差异已在注释声明（前端拒绝、后端丢弃），有意为之。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag（默认 ''，旧调用方不受影响）。✅
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true、清空 false），供 tag 失效自动清除门控。✅
- frontend/src/components/ServerForm.tsx：TagInput 集成 + allServers 建议 + 初始 normalizeTags。✅
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag）。✅
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（typeFilteredServers+filter，桌面 builtin 排除语义下的合理适配，origin 用 allServers）、shouldClearTagFilter effect、后端/客户端双路径透传 tag。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值计数中性色（origin 3ca8eb0 parity，ActivityPage 分支嵌套正确）。✅
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24（origin 16df861 逐字符 parity）。✅
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 parity）。✅
- servers.json：与 origin addaed3 版本逐键深度相等（389 服务器，0 差异），JSON 合法。✅
- 版本四源（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）+ 两 lockfile：均 26.11.16，一致。✅
- doc/upgrade/26.11.16.md：内容与实际改动一致（2 镜像 + 3 评估不镜像 + 重启提示）。✅
- AGENTS.md §4.4：基线 addaed3、台账追加、第三十/三十一轮记录完整。✅
- locales/*.json：六语言 tags/tagsPlaceholder/removeTag/tagFilter/allTags/searchPlaceholder 键齐全，JSON 合法。✅

本轮实测验证：cargo test --lib tag 9 passed；cargo test --lib openapi_schema 44 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] src-tauri/src/services/openapi_schema.rs:316（from_openapi_schema_depth）— 递归键列表不含 JSON Schema `$defs`/`definitions`（schema 内嵌定义注册表），经 `$ref` 引用的 `$defs` 内 nullable 子 schema 在 list_tools 规范化时不会被转换（spec 级 normalize_spec_nullable 只覆盖文档顶层 definitions/schemas）。origin fromOpenApiSchema 同样不处理，属 parity 保持而非回归；实际影响限于 OpenAPI 3.1 `$defs` + nullable 组合的广告侧（调用侧经 spec 预规范化已覆盖）。建议：后续轮次确认 origin 行为后决定是否补 `$defs` 递归。
- 其余全量审查无新发现。

## Round 133（2026-11-22，全新上下文全量复核）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 新测试（含 rewind 重跑验证 skip 分支）。set_version/run_pending 助手存在。✅ 无问题。
- src-tauri/src/models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64 与 origin String.length 语义一致、空→None）+ 4 测试含 serde 往返。✅。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）、测试夹具补 tags: None。✅。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags，修复 rebuild 抹标签问题；写路径 server_fts_text 与列一致。✅。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 命中，example/examples/default/enum/const 跳过）；双 128 深度帽防原生栈溢出 + 深度测试。✅。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，DB 不变量由 create 再兜底）。✅。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出再过 from_openapi_schema（幂等，双保险）。✅。
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数、server_matches_tag（空键全匹配/大小写不敏感精确/无标签不命中）、hay 含 tags、to_connection_relevant 剥离 tags（origin comparable 白名单不含 tags 等价）+ 3 测试。✅。
- src-tauri/src/commands/config.rs：get_server_config_for_copy/export_settings 输出 tags。✅。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅。
- frontend/src/utils/serverTags.ts：与 origin 3edd3ba 逐字节一致（仅多镜像注释）。✅。
- frontend/src/components/ui/TagInput.tsx：与 origin 逐字节一致（仅注释）；Enter/逗号/IME/Backspace/datalist 逻辑核对。✅。
- frontend/src/utils/serverFilters.ts：tag 参数 + haystack 含 tags，与 origin 一致；旧调用方默认 tag='' 不破坏。✅。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 一致。✅。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；校验与 origin 相同，唯一偏差 `!= null` vs origin `!== undefined`（显式 null 容忍，本轮设计意图，非缺陷）。✅。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag。唯一调用方 ServersPage 已传。✅。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 加 tags。✅。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、清空置 false），与 origin 一致。✅。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + 建议 from allServers，与 origin 一致。✅。
- frontend/src/components/ServerCard.tsx：标签展示 hub-tag（CSS 类存在于 index.css）。✅。
- frontend/src/components/JSONImportForm.tsx：预览 tags。✅。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions/失效自动清除、后端搜索透传 tagFilter、桌面化适配（typeFilteredServers）合理。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（3ca8eb0 镜像）。✅。
- frontend/src/components/ui/LanguageSwitch.tsx：w-max min-w-24（16df861 镜像）+ hub-icon-btn（8758fb4）。✅。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4。✅。
- servers.json：与 origin addaed3 完全一致（389 键同集合同内容，JSON 合法）。✅。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两 lockfile 同步。✅。
- doc/upgrade/26.11.16.md：与 AGENTS.md 第三十一轮记录一致。✅。
- AGENTS.md §4.4：基线 addaed3、台账扩充、两轮记录完整。✅。
- locales ×6：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 全部六语言齐备。✅。

新发现：全量审查无新发现。

## Round 134（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff/源码 + origin 对照 + 定向测试验证）：

Rust：
- db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。✅
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/encode_utf16≤64 与 origin JS .length 语义对齐/空→None）+ 4 单测含 serde 往返。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化单源供列+FTS）、server_fts_text 拼 tags、like_search 加 COALESCE(tags,'[]') LIKE、map_row 防御性读（坏 JSON 告警降级 untagged，origin readStoredServerTags parity）。✅
- services/fts_service.rs：Servers 白名单加 tags（防 rebuild 抹标签，Round 10 发现已修）。✅
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写，与 origin openApiSchema.ts 逐语义对齐）+ normalize_spec_nullable（schema/schemas/definitions 节点，example/examples/default/enum/const 跳过）+ 双 128 深度帽（防原生栈溢出，超限原样返回）+ 12 单测含深嵌套不 abort。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化；非法 tags 告警丢弃而非 fail server（与 origin throw 语义有意分歧，注释已声明 lenient by design，DB 不变量由 create() 兜底）。[L] 记录性分歧，不修。
- services/rmcp_bridge.rs：本轮无 tags 相关改动面（bridge 不触碰 ServerConfig.tags 语义）。✅
- commands/servers.rs：search_servers 新增 tag 参数（分页前过滤）、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、haystack 含 tags、to_connection_relevant 剥离 tags（origin 白名单 pick 不含 tags 等价）+ 3 单测。✅
- commands/config.rs：copy/export 两处补 "tags" 字段。✅
- mcp/openapi_transport.rs：connect 时 normalize_spec_nullable 后 spec_value 流入 OpenApiServer（call-time 校验与 list_tools 广告一致）；list_tools 输出再过 from_openapi_schema（幂等双保险）。✅
- rag/service.rs：builtin_server_info 补 tags: None（模型字段新增的编译面收口）。✅

前端：
- utils/serverTags.ts（新）：与 origin frontend/src/utils/serverTags.ts 逐行等价（仅多 mirror 注释）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 先于 search 过滤，haystack 含 tags。✅
- utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags(formData.tags)。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝（normalize 后检查，与 origin 逐语义一致）。✅
- utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- types/index.ts：ServerConfig/ServerFormData 加 tags?: string[]。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行等价（IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist、maxLength 64）。✅
- components/ServerForm.tsx：TagInput 集成 + allServers 建议列表 + normalizeTags 初始化。✅
- components/ServerCard.tsx：标签展示（hub-tag）。✅
- components/JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers（成功加载 true / 未登录 false），供 tag 失效自动清除门控。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions、shouldClearTagFilter 自动清除、后端搜索透传 tag；用 typeFilteredServers 而非 origin 的 allServers（桌面 builtin 隐藏语义的正确适配）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin #1504 parity，value===0 分支）。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24（origin #1515/#1492 parity，hub-icon-btn 类 index.css 已存在）。✅
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4。✅

数据/版本/文档：
- servers.json：与 origin addaed3 版逐条 JSON.stringify 比对——389 条、键集一致、0 条差异；JSON 合法。✅
- 版本四源 26.11.16：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 一致，lockfile 同步。✅
- doc/upgrade/26.11.16.md：与 AGENTS.md 第三十一轮记录一致（2 镜像 + 3 不镜像 + 重启提示）。✅
- AGENTS.md §4.4：基线 addaed3、台账扩充（#1508/#1513/#1510 等）、第三十/三十一轮条目完整。✅
- locales ×6：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言全齐（node 实测键存在）。✅

验证：cargo test --lib tag 过滤 9 passed（含 v42 迁移幂等）；vitest serverTags/serverFilters/serverTagsImport 3 文件 32 passed。

新发现：全量审查无新发现。

## Round 135（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff/全文 + origin 对照 + cargo check/test、tsc、vitest 实测）：

Rust：
- db/migration.rs：v42 TARGET_VERSION 41→42、pragma 幂等守卫、测试含 rewind 重跑验证 skip 分支。✅
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 逐语义对齐；serde 往返测试覆盖。✅
- services/server_service.rs：7 处 SELECT 补 tags、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、create/update tags_normalized_json 单一规范化源 + fts_text 同源、map_row 防御性坏 JSON→warn+untagged。✅
- services/fts_service.rs：Servers text_columns 加 tags，与写路径 server_fts_text token 一致（rebuild 不再抹标签）。✅
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、example/default/enum 不改写、非对象透传）与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐 + 128 深度帽（origin JS RangeError 可捕获，Rust 需防 abort，合理增强）；normalize_spec_nullable 覆盖 schema/schemas/definitions、跳过 example(s)/default/enum/const；深度帽测试实测链完整保留。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+warn，lenient 设计有注释说明，DB 不变式由 create() 兜底）。✅
- services/rmcp_bridge.rs：无改动（其 ServerConfig 为 rmcp 类型，不受影响）；全仓 ServerConfig 字面量构造点（rag/service.rs、server_service map_row/测试）均已补 tags 字段，cargo check 0 错证实。✅
- commands/servers.rs：search_servers 新增 tag 参数（分页前过滤）、hay 含 tags、server_matches_tag 大小写不敏感精确匹配（空 key 全匹配、无标签不命中）、to_connection_relevant 剥离 tags（与 origin comparable() 剥 tags 对齐）；builtin RAG 无标签在有 tag 时被排除（与 origin 前端 filterServers 行为一致）。✅
- commands/config.rs：get_server_config_for_copy + export_settings 均输出 tags；settings_import 侧 null 容忍，往返闭合。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools input_schema 过 from_openapi_schema，双重规范化幂等（type 数组不再命中 string 分支）。✅

前端：
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（SERVER_TAG_MAX_LENGTH/normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 query。✅
- utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags(formData.tags)（空数组→Rust 端归一为 NULL）。✅
- utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长（JS length=UTF-16 与 Rust encode_utf16 一致）拒绝、null 容忍跳过、KNOWN_KEYS 加 tags。✅
- utils/tauriClient.ts：servers/search 映射补 tag 参数。✅
- types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229、datalist、maxLength）。✅
- ServerForm.tsx：tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 接入 + allServers 建议列表。✅
- ServerCard.tsx：标签展示（hub-tag），key=tag（写入端已归一去重，无重复键风险）。✅
- JSONImportForm.tsx：预览显示 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、清空置 false），供 shouldClearTagFilter。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions 联动、失效 tag 自动清除、后端搜索透传 tag、客户端路径 selectServerPage 传 tag；与 origin 结构一致（desktop 额外接后端搜索路径，口径一致）。✅
- Dashboard.tsx / ActivityPage.tsx：零值计数中性色（value===0 提前分支），origin 3ca8eb0 对齐。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24（origin 16df861 精确对齐）；ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（origin 8758fb4 对齐）。✅

数据/版本/文档：
- servers.json：python json.load 合法（dict，389 顶层键），与 origin addaed3:servers.json 逐字节语义相等（== True）。✅
- 版本四源 26.11.16：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 一致，lockfile 同步。✅
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 不镜像 + 重启提示）。✅
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510 等、第三十/三十一轮记录齐全。✅
- locales ×6：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言全齐。✅

本轮实测验证：cargo check 0 错；cargo test --lib tag 9 passed、openapi 55 passed、v42 1 passed；tsc 0 错；vitest 229 passed（22 文件）。

新发现：全量审查无新发现。

## Round 136（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff/全文 + origin 对照 + 测试实跑）：

- src-tauri/src/db/migration.rs：v42 幂等加 servers.tags TEXT（pragma 守卫），TARGET_VERSION=42，含 fresh-DB/幂等重跑/NULL 语义测试。✅ 无问题。
- src-tauri/src/models/server.rs：tags 字段 skip_serializing_if=None；normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64（对齐 origin String.length）/空→None；serde 往返测试。✅ 与 origin normalizeServerTags 语义一致。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 走 tags_normalized_json（规范化结果同时供列与 FTS 文本，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性解析（坏 JSON 告警降级为 untagged，不炸整表）。✅。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags 列，修复 rebuild_all 抹掉标签的索引漂移；JSON 数组分词后与写路径空格拼接 token 一致。✅。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable→type 数组、example/default/enum 不改写、非对象透传），新增 128 深度帽（JS RangeError→Rust abort 的合理加固）；normalize_spec_nullable 覆盖 schema/schemas/definitions、跳过 example(s)/default/enum/const。测试含深嵌套不 abort。✅。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化；非数组 serde 层失败（同 origin throw）、非法条目整表丢弃+告警（文档化的宽松偏差，DB 不变量由 create() 兜底）。✅。
- src-tauri/src/commands/servers.rs：server_matches_tag（空 key 全匹配、大小写不敏感精确、untagged 不匹配）；search_servers 新增 tag 参数、hay 含 tags、分页前过滤；to_connection_relevant 的 remove 列表含 tags（编辑标签不触发重连，注释与实现一致）。测试齐。✅。
- src-tauri/src/commands/config.rs：copy/export 两处 JSON 补 tags 字段。✅。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输出前 from_openapi_schema，广告与调用时校验一致。✅。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（编译完整性）。✅。
- frontend/src/utils/serverTags.ts（新）：与 origin 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，默认 '' 向后兼容。✅。
- frontend/src/utils/serverFormPayload.ts：payload 恒含 normalizeTags 结果（空数组→后端 None→列 NULL）。✅。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝、空数组丢弃——与 origin 一致；唯一偏差：`!= null` 使显式 `null` tags 被静默容忍，origin（`!== undefined`）会报 issue（见新发现 L-1）。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。✅。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags?: string[]。✅。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号/失焦提交、Backspace 删尾、IME isComposing+keyCode 229、datalist、maxLength=64）。✅。
- frontend/src/components/ServerForm.tsx：tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 allServers。✅。
- frontend/src/components/ServerCard.tsx：标签展示 hub-tag，key=tag（已去重安全）。✅。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。✅。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 仅成功加载置 true、空列表重置 false——shouldClearTagFilter 语义正确（加载失败不误清）。✅。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tagKey 归一、tabCounts/tagOptions 基于 typeFilteredServers（桌面 typeFilter 适配，origin 无此层）、tag 失效自动清除、后端/客户端双路径均透传 tag。✅。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✅。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24，与 origin 16df861/8758fb4 一致。✅。
- frontend/src/components/ui/ThemeSwitch.tsx：同上样式统一。✅。
- servers.json：与 origin addaed3 版逐条目深度比较——389 键集合相同、0 条目差异、无缺失/多余；JSON 合法。✅ 完全一致。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两份 lockfile 同步。✅。
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 不镜像 + 重启提示）。✅。
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510 等、第三十/三十一轮记录、验证数据。✅。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语齐全，JSON 全部合法。✅。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib（tag_/v42/from_oapi/spec_normalization 过滤）21 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — 显式 `"tags": null` 被静默容忍（跳过校验），origin（`config.tags !== undefined`）会报 "tags must be an array of strings" issue。属本轮有意的 null 容忍，但与 origin 导入反馈不一致：用户导入含 null tags 的配置时桌面端不提示。建议：如需严格 parity 改为 `!== undefined`；如维持宽松，在注释中标注该偏差为有意行为。

## Round 137（2026-11-22，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取 diff + 源文件 + origin 对照）：
- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42、migrate_v42 pragma 幂等守卫 + 测试（含 rewind 重跑验证 skip 分支）。✅。
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if none）、normalize_tags（UTF-16 长度对齐 JS String.length、大小写去重、空→None）+ 4 测试。✅。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json（规范化结果同时喂 FTS 文本与列，单一事实源）、like_search 加 COALESCE(tags,'[]') LIKE、map_row 防御读（坏 JSON 告警降级 untagged，不炸整表）。✅。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags；rebuild_all 启动全量重建自愈，raw JSON 列与 server_fts_text 分词结果一致（tokenizer 剥括号/引号）。✅。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin fromOpenApiSchema 逐语义对齐（无条件剥 nullable、仅 string type 才转数组、递归白名单 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）+ 128 深度帽（原生栈防 abort，origin JS RangeError 可捕获故无需）；normalize_spec_nullable 跳过 example/examples/default/enum/const。✅。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃告警，DB 不变量由 create 再兜底）。✅。
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（分页前过滤）、server_matches_tag（空键全匹配、大小写不敏感精确、untagged 不匹配）、hay 含 tags、to_connection_relevant 白名单加 tags（改标签不触发重连）+ 3 测试。✅。
- src-tauri/src/commands/config.rs：copy/export 两处 JSON 加 tags。✅。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等：type 已是数组时不再改写）。✅。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。✅。
- frontend/src/utils/serverTags.ts / ui/TagInput.tsx：与 origin 3edd3ba 逐行 diff 仅差注释行，完全一致。✅。
- frontend/src/utils/serverFilters.ts / serverFormPayload.ts / tauriClient.ts / types/index.ts / contexts/ServerContext.tsx / components/JSONImportForm.tsx / ServerCard.tsx / ServerForm.tsx：与 origin 逐 hunk 一致（ServersPage 用 typeFilteredServers 为桌面 typeFilter 有意适配）。✅。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags、非数组/非字符串拒绝、超长拒绝、空列表不写；`!= null` 与 origin `!== undefined` 的差异为有意 null 容忍（见下）。✅（带 1 条 L）。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化、tabCounts/tagOptions、失效自动清除、双路径透传。✅。
- Dashboard/ActivityPage/LanguageSwitch/ThemeSwitch：与 origin 3ca8eb0/8758fb4/16df861 逐行一致。✅。
- servers.json：与 origin addaed3 深度比较完全相等（389 键，0 差异），JSON 合法。✅。
- 版本四源 26.11.16 + 两份 lockfile + Cargo.lock 同步。✅。
- doc/upgrade/26.11.16.md、AGENTS.md §4.4：与实际改动一致。✅。
- locales 六语言：5 个新键 + searchPlaceholder 六语齐全。✅。

本轮实测验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag/v42/from_oapi/spec_normalization/tag_filter 共 30 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — `"tags": null` 被静默容忍（`!= null` 跳过校验），origin（`!== undefined`）会报 issue。与上一轮复核结论一致的确知偏差（任务书标注「null 容忍」为有意），非回归；如需严格 parity 改 `!== undefined`，否则建议加注释标注有意偏差。
- 其余全量审查无新发现。

## Round 138（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 + origin 对照 + 测试运行）：

- db/migration.rs：v42 幂等 ALTER ADD tags TEXT（pragma 守卫），TARGET_VERSION=42，测试覆盖直升/幂等 skip 路径；与 origin 0009-server-tags.sql 语义一致。✅
- models/server.rs：tags 字段 skip_serializing_if=Option::is_none（serde 往返不吐 null）；normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64/空→None，与 origin normalizeServerTags 逐语义对齐；4 个单测通过。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅
- services/fts_service.rs：Servers 白名单加 tags（JSON 分词后与写路径空格拼接 token 一致，修复 rebuild 抹标签）。✅
- services/openapi_schema.rs：from_openapi_schema（nullable→type:[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）+ 深度帽 128（防原生栈溢出，超帽原样返回）+ normalize_spec_nullable（schema/schemas/definitions 节点，example/examples/default/enum/const 跳过）；44 测试通过，与 origin #1482 对齐。✅
- services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非法整体丢弃+告警，DB 不变量由 create 再兜底）；与 origin zod array(string).optional 拒非数组一致。✅
- services/rag/service.rs：builtin_server_info 补 tags: None（编译性补字段）。✅
- commands/servers.rs：search_servers 新增 tag 参数（server_matches_tag 大小写不敏感精确匹配，空 key 全匹配，untagged 不命中），过滤在分页前；hay 含 tags；to_connection_relevant 将 tags 放入 REMOVE 列表（编辑标签不触发重连，与 origin comparable() 剥离一致）；3 个 tag_filter 测试通过。✅
- commands/config.rs：copy/export 两处 JSON 补 tags 字段。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化 + list_tools 输出前 from_openapi_schema（广告与调用时校验一致）。✅
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（仅多镜像注释）。✅
- ui/TagInput.tsx（新）：与 origin 逐行一致（diff 仅注释行）；Enter/逗号/IME 229/Backspace/datalist 均对齐。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags；与 origin 一致。✅
- utils/serverFormPayload.ts：buildServerPayload 加 normalizeTags(formData.tags)。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝、空列表不写。与 origin 唯一偏差：`!= null` vs origin `!== undefined`（显式 null 容忍，本轮有意为之，见 [L-1]）。✅
- utils/tauriClient.ts：servers/search 映射补 tag 默认 ''（旧调用方兼容）。✅
- types/index.ts：ServerConfig/ServerFormData 加 tags?: string[]。✅
- contexts/ServerContext.tsx：hasLoadedServers（成功才置 true，失败保持 false → 标签失效清除不误触发）；与 origin 一致。✅
- components/ServerForm.tsx / ServerCard.tsx / JSONImportForm.tsx：与 origin 3edd3ba 对应 hunk 逐行一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 规范化）、tabCounts/tagOptions/allTagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag；相对 origin 用 typeFilteredServers 替代 allServers（桌面 builtin 过滤的合理适配）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行一致。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）+ w-max min-w-24（16df861），与 origin 两提交逐行一致。✅
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部齐备，i18n 键完整。✅
- servers.json：合法 JSON，389 条目，与 origin addaed3 版逐条目深度相等（0 差异）。✅
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，lockfile 同步。✅
- doc/upgrade/26.11.16.md：内容与实际改动一致（2 镜像 + 3 评估 + 重启提示）。✅
- AGENTS.md §4.4：基线 addaed3、台账新增 #1508/#1513/#1510 等、第三十/三十一轮记录完整。✅
- 新测试文件（serverTags/serverFilters/serverTagsImport.test.ts）：vitest 32 passed；cargo test tag 9 passed、openapi_schema 44 passed。✅

新发现：
- [L-1] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 比 origin `!== undefined` 更宽容：显式 `"tags": null` 的导入在桌面端被静默接受（origin 报 "must be an array of strings"）。属本轮有意的 null 容忍，行为安全（null→untagged），建议在 AGENTS.md 偏差台账记一笔即可，不必改码。
- [L-2] src-tauri/src/services/openapi_schema.rs:313 — from_openapi_schema_depth 对每个对象无条件 clone（即使无可空转换），深 spec 有一次额外深拷贝开销；纯性能，量级可忽略，不修。
- [L-3] src-tauri/src/services/server_service.rs:118 — like_search 对 tags JSON 列做子串 LIKE，"front" 会命中标签 "Frontend"（origin 精确匹配语义）；但与前端搜索 haystack 的子串行为一致，属桌面搜索路径的既有语义，不修。

全量审查无 [H]/[M] 新发现。

## Round 139（2026-11-22，全量复核，全新上下文）

逐文件结论：
- db/migration.rs：v42 TARGET_VERSION=42、幂等 pragma 守卫 ALTER TABLE servers ADD COLUMN tags TEXT、match 分支注册、新增测试（直升/直插 NULL/重跑 skip 分支）——正确，测试实跑通过。
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试通过。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化单源供列+FTS）、server_fts_text 拼 tags、like_search 第三 bind COALESCE(tags,'[]')、map_row 防御性坏 JSON→warn+None——正确。
- services/fts_service.rs：Servers 白名单加 tags，与写路径空格拼接 token 一致，防 rebuild 抹标签——正确。
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）与 origin fromOpenApiSchema 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 命中、example/examples/default/enum/const 跳过）；双深度帽 128 防 native 栈溢出；44 测试实跑通过。
- services/settings_import.rs：RawServerConfig.tags + 导入时 normalize（非法告警丢弃 tags 不弃服务器）；非数组 tags 走 serde 整体失败（与 origin 宽松丢弃有差异，注释已声明为有意设计）。
- services/rmcp_bridge.rs：本轮无 tags 相关改动面（未在 diff 中），无需结论性修改。
- commands/servers.rs：search_servers 新增 tag 参数（分页前过滤）、server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、haystack 拼 tags、to_connection_relevant 白名单加 tags（改标签不触发重连）——正确，3 测试通过。
- commands/config.rs：copy/export 两处 json! 加 "tags"——正确（untagged 导出为 null，见 L-1）。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema——双重规范化幂等（type 数组非 string 不再改写），广告与调用时校验一致。
- rag/service.rs：builtin_server_info 补 tags: None——正确。
- utils/serverTags.ts（新）：与 origin 同名文件逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——正确。
- utils/serverFormPayload.ts：buildServerPayload 加 tags: normalizeTags(formData.tags)——正确（长度上限依赖 TagInput maxLength + Rust 侧拒绝）。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝该服务器；超长（normalize 后）拒绝；空数组不写入——与 origin 校验语义一致。
- utils/tauriClient.ts：servers/search 映射补 tag 默认 ''——正确，其余调用方不受影响。
- types/index.ts：ServerConfig.tags / ServerFormData.tags——正确。
- components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist 建议、maxLength=64——正确。
- ServerForm.tsx：tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 allServers——正确。
- ServerCard.tsx：hub-tag 展示 getServerTagList——正确。
- JSONImportForm.tsx：预览展示 tags——正确。
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无服务器置 false）——正确。
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、后端/客户端双路径透传、tabCounts 联动、tagOptions、shouldClearTagFilter 自动清除 effect——正确。
- Dashboard.tsx / ActivityPage.tsx：零值计数中性色（value===0 → var(--hub-ink)）——与 origin #1504 一致。
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24——与 origin 16df861 逐类名一致。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 8758fb4 一致。
- locales/*.json：六语言 server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 全部齐备，searchPlaceholder 更新——i18n 键完整。
- servers.json：JSON 合法；与 origin addaed3 版逐键对比 389=389、无差集、共享键 0 差异——完全一致。
- 版本四源：package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.16，lockfile 同步。
- doc/upgrade/26.11.16.md：第三十一轮记录（addaed3/16df861 镜像 + 3 项不镜像裁定 + 重启提示）——与实际改动一致。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账追加 #1508/#1513/#1510 等、第三十/三十一轮记录——一致。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed。

新发现：
- [L] src-tauri/src/commands/config.rs:408/526 — copy/export 的 json! 宏对 untagged 服务器输出 "tags": null（Option 序列化不跳过 None）。仅影响导出文件外观，导入侧（settings_import tags: Option）可无损往返。建议：如需与 serde skip_serializing_if 一致，可在 json! 前按 Option 判断或接受现状。
- [L] src-tauri/src/services/settings_import.rs:140 — 非数组 tags 使整个 settings 导入 serde 失败中止，而 origin（serverConfigPersistence）为「告警并丢弃 tags、继续导入该服务器」。注释已声明为有意设计（与其他类型不匹配字段同策略），记录为已知偏差，不强制修。

## Round 140（2026-11-22，全量复核，全新上下文）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 TARGET_VERSION=42、幂等 pragma 守卫 ALTER TABLE servers ADD COLUMN tags TEXT、注册分支、v42 测试（含 rewind 重跑验证 skip 分支）——正确，无新发现。
- src-tauri/src/models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度对齐 origin String.length/空→None）+ 4 测试——与 origin normalizeServerTags 语义一致，无新发现。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、like_search 第三 bind（COALESCE(tags,'[]') LIKE）、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）——正确，无新发现。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags（JSON 数组经分词器与写路径空格拼接 token 一致，修复 rebuild 抹标签）——正确，无新发现。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type:[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）+ normalize_spec_nullable（schema/schemas/definitions 命中，example 族跳过）+ 双 128 深度帽防原生栈溢出 + 12 测试（含深嵌套不 abort）——正确，无新发现。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，DB 不变量由 create() 再兜底）——设计意图已注释，无新发现。
- src-tauri/src/services/rmcp_bridge.rs：本轮无改动；其 ServerConfig 为 rmcp::model 类型，非桌面模型，无 tags 字段需求——确认无遗漏。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥离列表补 "tags"（确认为 strip 列表，语义正确）+ 3 测试——正确，无新发现。
- src-tauri/src/commands/config.rs：get_server_config_for_copy/export_settings 补 "tags"——导出/导入往返闭环（settings_import 读回），无新发现。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools input_schema 再过 from_openapi_schema（幂等双保险）——正确，无新发现。
- src-tauri/src/rag/service.rs：builtin ServerConfig 补 tags: None——编译完整性，无新发现。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致——无新发现。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——与 origin 一致，无新发现。
- frontend/src/utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)——无新发现。
- frontend/src/utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空不写）；与 origin 唯一偏差 `!= null` vs `!== undefined`（null tags 静默容忍而非报 issue）——本轮任务已声明为有意 null 容忍，记 [L] 备案。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 参数——与 Rust 命令签名对齐，无新发现。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags?: string[]——无新发现。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229、datalist、maxLength）——无新发现。
- frontend/src/components/ServerForm.tsx：tags 初始值 normalizeTags、TagInput 接入、建议来自 getServerTagOptions(allServers)——无新发现。
- frontend/src/components/ServerCard.tsx：getServerTagList 展示标签 chips——无新发现。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags——无新发现。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true/无服务器 false）——与 origin 一致，无新发现。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions memo、shouldClearTagFilter 自动清除、后端搜索透传 tag、客户端路径透传——桌面用 typeFilteredServers 替代 origin 的 allServers（builtin 过滤差异，有意）；无新发现。
- frontend/src/pages/Dashboard.tsx：value===0 中性色——与 origin 3ca8eb0 一致，无新发现。
- frontend/src/pages/ActivityPage.tsx：零值分支提前——与 origin 一致，无新发现。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24——与 origin 8758fb4/16df861 逐字一致，无新发现。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 一致，无新发现。
- servers.json：合法 JSON，389 服务器与 origin addaed3 版逐条 JSON.stringify 全等（0 diff，387 条带 tags）——无新发现。
- 版本四源：package.json/frontend/package.json/tauri.conf.json/Cargo.toml 均 26.11.16，三个 lockfile 同步——无新发现。
- doc/upgrade/26.11.16.md：内容与实际改动面一致（2 镜像 + 3 评估），无新发现。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账追加 #1508/#1513/#1510 等、第三十/三十一轮记录——与实际一致，无新发现。
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全 + searchPlaceholder 更新——无新发现。
- README.md：纯文档能力描述更新，与代码无冲突——无新发现。

验证（本轮实测）：cargo check 0 错；cargo test --lib tag/openapi 子集 9+55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 使显式 `tags: null` 静默通过（origin `!== undefined` 会报 "tags must be an array of strings" issue）。属本轮声明的有意 null 容忍，行为差异仅限导入预览告警缺失，后端 serde null→None 安全。建议：如需严格 parity 改回 `!== undefined`；维持现状可接受。

## Round 141（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff/全文 + origin 对照 + 实测测试）：

Rust：
- db/migration.rs — v42 TARGET_VERSION 41→42、幂等 pragma 守卫、v42 测试（直升+回滚重跑 skip 分支）完整；实测 v42 测试 passed。✅
- models/server.rs — tags 字段 serde default/skip_none 往返正确；normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64/空→None，与 origin normalizeServerTags 语义一致（长度检查先于去重，与 origin 同序）；4 个单测 passed。✅
- services/server_service.rs — 7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅
- services/fts_service.rs — Servers 白名单加 tags；FTS5 表结构固定（ref_id/zh/py/ini）无需迁移，rebuild 读原始 JSON 列经分词器剥括号引号后与写路径空格拼接 token 一致。✅
- services/openapi_schema.rs — from_openapi_schema 与 origin #1482 逐语义对齐（nullable+string type→[T,"null"]/["null"]，仅递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf）；深度帽 128 防 native 栈溢出（origin JS RangeError 可捕获、Rust abort 不可，偏差合理）；normalize_spec_nullable 跳过 example/examples/default/enum/const 数据键；44 测试 passed。✅
- services/settings_import.rs — RawServerConfig.tags + 导入规范化：非法整体丢弃+告警（lenient，与前端 JSON 导入拒绝语义的差异已在注释声明）；serde 层非数组仍整体失败与 origin 一致。✅
- services/rmcp_bridge.rs — 本轮无改动（diff 为空），无需检查。✅
- commands/servers.rs — server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥 tags（编辑标签不触发重连）；3 个 tag_filter 测试 passed。✅
- commands/config.rs — get_server_config_for_copy/export_settings 补 tags 字段（Option 序列化，untagged 导出省略）。✅
- mcp/openapi_transport.rs — fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输入 schema 过 from_openapi_schema；两处规范化同源。✅
- rag/service.rs — builtin_server_info 补 tags: None（编译器强制，唯一改动）。✅

前端：
- utils/serverTags.ts（新）— normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter，与 origin 语义对齐；10 测试 passed。✅
- utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数（默认 ''，旧调用兼容）；haystack 含 tags；tag 过滤先于搜索。✅
- utils/serverFormPayload.ts — buildServerPayload 加 tags: normalizeTags(formData.tags)。见新发现 L3。
- utils/jsonImport.ts — tags 加入 KNOWN_KEYS；非数组/非字符串拒绝、超长拒绝、空数组不写入。见新发现 L2。
- utils/tauriClient.ts — servers/search 映射补 tag（默认 ''）。✅
- types/index.ts — ServerConfig.tags / ServerFormData.tags 补齐。✅
- components/ui/TagInput.tsx（新）— Enter/逗号提交、IME isComposing/keyCode 229 防抖、Backspace 删尾、onBlur 提交、datalist 建议、maxLength=64、removeTag aria-label i18n。逻辑正确（重复提交无变化时不清 onChange 但清 draft）。✅
- components/ServerForm.tsx — tags 初始 normalizeTags(initialData?.config?.tags)、TagInput 接入、建议来自 allServers。✅
- components/ServerCard.tsx — 标签展示（hub-tag）。✅
- components/JSONImportForm.tsx — 预览展示 tags。✅
- contexts/ServerContext.tsx — hasLoadedServers 状态（成功置 true、空配置重置 false），供 tag 失效清除守卫。✅
- pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tagKey 归一、tabCounts 联动、tagOptions（可见集计数+选中项保留）、后端/客户端双路径透传 tag、shouldClearTagFilter 自动清除（hasLoadedServers 守卫防加载中误清）。✅
- pages/Dashboard.tsx / ActivityPage.tsx — 零值计数中性色（value===0 → var(--hub-ink)），与 origin #1504 对齐。✅
- ui/LanguageSwitch.tsx — hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24，与 origin 16df861 逐字符一致。✅
- ui/ThemeSwitch.tsx — hub-icon-btn + h-4 w-4，与 origin 8758fb4 对齐。✅

数据/版本/文档：
- servers.json — JSON 合法；与 origin addaed3 版本逐条目深度相等（389 键集合一致、0 条目差异）。✅
- 版本四源 — package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，lockfile 同步。✅
- doc/upgrade/26.11.16.md — 第三十一轮记录完整（2 镜像 + 3 不镜像 + 重启提示）。✅
- AGENTS.md §4.4 — 基线 addaed3、台账追加 #1508/#1513/#1510 等、两轮记录齐全。✅
- locales 六语言 — server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六文件齐全。✅

验证（本轮实测）：cargo test --lib tag 子集 9 passed、openapi_schema 44 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] src-tauri/src/services/server_service.rs:118（like_search）— tags LIKE 匹配原始 JSON 表示（`["a","b"]`），含空格的搜索词无法命中多词标签，而 FTS 文本（空格拼接）与 search_servers hay 可命中；SQL 预过滤与 FTS/hay 语义存在轻微不一致。建议：LIKE 同时匹配空格拼接形式，或注释声明该差异。影响极小（预过滤漏项会被 FTS 路径兜底的场景有限）。
- [L] frontend/src/utils/jsonImport.ts:190 — 长度检查在 normalizeTags 去重之后，而 Rust normalize_tags 先查长度再去重：输入 `["A"*64, "a"*65]` 前端导入通过（长项被去重吞掉），后端 create() 却拒绝，用户在保存时才见错。建议：对原始逐项先做长度检查（镜像 Rust 顺序）再 normalize。
- [L] frontend/src/utils/serverFormPayload.ts:185 — buildServerPayload 不做 64 字符上限校验，依赖 TagInput maxLength 与后端拒绝兜底；编程构造的 formData 可产生超长标签仅在保存时报错。建议：payload 层复用长度守卫或截断告警（低优先）。

## Round 142（2026-11-22，全量复核，全新上下文）

逐文件结论（本轮实际读取 diff/全文 + origin 对照）：

- src-tauri/src/db/migration.rs：v42 TARGET_VERSION=42、pragma 幂等守卫、apply_migration 分派、直升测试（含 rewind 重跑验证 skip 分支）——正确，无新发现。
- src-tauri/src/models/server.rs：tags 字段 serde default/skip_serializing_if、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 语义一致，4 个单测覆盖——无新发现。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本与列，单一事实源）、like_search 第三 bind、map_row 防御性解析（坏 JSON 告警降级为 untagged）、测试夹具补 tags: None——无新发现。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags（JSON 数组经分词器与 server_fts_text 空格拼接产生相同 token，修复 rebuild 抹除）——正确，无新发现。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable 剥离无条件、type 数组转换、递归键集合一致、example/default/enum 不改写）；normalize_spec_nullable 跳过 example/examples/default/enum/const、覆盖 schemas/definitions；深度帽 128 防原生栈溢出（origin JS RangeError 可捕获，桌面 abort 不可——合理偏差，有注释）；测试含深嵌套边界——无新发现。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，与前端拒绝语义差异已注释说明）——无新发现。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema（与 origin openapi.ts:739 同位）；双重规范化幂等——无新发现。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新 tag 参数（分页前过滤、hay 含 tags）、connection_relevant 剥离 tags（编辑标签不强制重连，与 origin comparable() 一致）、3 个单测——无新发现。
- src-tauri/src/commands/config.rs：copy/export 两处补 tags 字段——无新发现。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None——无新发现。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（仅加 mirror 注释）——无新发现。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin diff 仅 mirror 注释差异；commit/remove/IME/datalist 逻辑全同——无新发现。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，与 origin 同构——无新发现。
- frontend/src/utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)——无新发现。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 补 tags；非数组/非字符串拒绝、超长拒绝（JS length=UTF-16 与 origin 一致）、空数组不写入——无新发现。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''——无新发现。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags?: string[]——无新发现。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags——无新发现。
- frontend/src/components/ServerCard.tsx：getServerTagList 展示 hub-tag——无新发现。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + getServerTagOptions(allServers) 建议——无新发现。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无服务器分支置 false），经 useServerData 透传（已核实 hook 委托 context）——无新发现。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、后端搜索透传 tagFilter、shouldClearTagFilter 自动清除；tagOptions 用 typeFilteredServers（origin 用 allServers，桌面加 typeFilter 作用域，builtin 无 tags，合理适配）——无新发现。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（#1504 镜像），ActivityPage 分支提前——无新发现。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24（#1515 镜像）——无新发现。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（#1492 镜像）——无新发现。
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 + searchPlaceholder 更新，六语言齐全——无新发现。
- servers.json：JSON 合法（389 顶层条目），与 origin addaed3 版深度相等（a==b）——无新发现。
- 版本四源：package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.16，两 lockfile + Cargo.lock 同步——无新发现。
- doc/upgrade/26.11.16.md：第三十一轮记录（addaed3/16df861 镜像 + 3 项不镜像裁定 + 重启提示）——无新发现。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账追加 #1508/#1513/#1510 等、第三十/三十一轮记录——无新发现。
- README.md：能力描述刷新（决策/智能路由/本地模型），与代码现状一致——无新发现。

新发现列表：全量审查无新发现。

## Round 143（2026-11-22，全新上下文全量复核）

Rust（逐文件实读 diff + 关键上下文）：
- db/migration.rs：v42 TARGET_VERSION 41→42、pragma 幂等守卫、tags TEXT 列；测试覆盖直升/直插/幂等重跑——无新发现。
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if None 往返不丢）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致；4 个单测——无新发现。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御性坏 JSON→untagged+warn（不炸整表）；测试 fixture 补 tags: None——无新发现。
- services/fts_service.rs：Servers text_columns 加 tags（JSON 数组经分词器剥括号/引号后与 server_fts_text 空格拼接 token 一致，rebuild 不再抹标签）——无新发现。
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）与 origin fromOpenApiSchema 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 命中、example/examples/default/enum/const 跳过）；双 128 深度帽防原生栈溢出；11 个新测试含深嵌套不 abort——无新发现。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+warn，DB 不变式由 create 再兜底），与 origin 宽松策略一致——无新发现。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema 再过 from_openapi_schema（二次调用幂等无害）——无新发现。
- commands/servers.rs：search_servers 新增 tag 参数、server_matches_tag（空 key 全匹配/大小写不敏感精确/无标签不命中）、候选集经 FTS(含 tags)+LIKE(含 tags) 已含纯标签命中服务器、tag 过滤在分页前；to_connection_relevant 剥离 tags（改标签不触发重连）；3 个单测——无新发现。
- commands/config.rs：get_server_config_for_copy/export_settings 输出 tags——无新发现。
- rag/service.rs：builtin_server_info 补 tags: None——无新发现。

前端：
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致——无新发现。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 query——无新发现。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)，与 origin 相同（超长由后端 normalize_tags 拒绝，TagInput maxLength=64 前置防护）——无新发现。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝、超长拒绝、空数组不写——与 origin 一致，无新发现。
- utils/tauriClient.ts：servers/search 映射补 tag 默认 ''——无新发现。
- types/index.ts：ServerConfig.tags / ServerFormData.tags——无新发现。
- components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist 建议、maxLength=64，与 origin 一致——无新发现。
- ServerForm.tsx：tags 初始化 normalizeTags(initialData)、TagInput + 全库标签建议——无新发现。
- ServerCard.tsx：getServerTagList 展示标签 chips——无新发现。
- JSONImportForm.tsx：预览展示 tags——无新发现。
- contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、登出重置 false）——无新发现。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（可见集+选中项保底）、后端搜索透传 tag、失效标签自动清除（依赖 hasLoadedServers 防误清）——与 origin 结构对齐并适配桌面后端搜索路径，无新发现。
- Dashboard.tsx / ActivityPage.tsx：零值计数中性色（value===0 提前分支）——无新发现。
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24 下拉（origin #1515/#1492 镜像）——无新发现。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——无新发现。

数据/版本/文档：
- servers.json：JSON 合法（389 顶层键），与 origin addaed3 版 json.tool 逐字节等价——无新发现。
- 版本四源 26.11.16（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）+ 两 lockfile——无新发现。
- doc/upgrade/26.11.16.md：第三十一轮记录完整——无新发现。
- AGENTS.md §4.4：基线 addaed3、台账追加、两轮记录——无新发现。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部齐备——无新发现。

验证：vitest 新增 3 文件 32 测试全过；cargo test --lib tag 相关 9 测试全过。

新发现列表：全量审查无新发现。

## Round 144（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 + origin 对照 + 定向测试运行）：

Rust：
- db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。正确，测试通过。
- models/server.rs：tags 字段 skip_serializing_if=None、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试通过。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 经 tags_normalized_json（规范化单源，FTS 文本与列一致）、like_search 加 COALESCE(tags,'[]') LOWER LIKE（第三 bind 对齐）、map_row 防御性坏 JSON→untagged+warn。正确。
- services/fts_service.rs：Servers 白名单加 tags（rebuild 与写路径 token 一致）。正确。
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable 剥离无条件、string type 才转数组、递归键集合相同、example/default/enum 不改写）；深度帽 128 双向（from/normalize）防原生栈溢出，测试验证穿透深度。正确。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整列表，注释明示与前端 JSON 导入的宽严差异为设计）。正确。
- services/rmcp_bridge.rs：本轮无 tags 相关改动面（ServerConfig 构造点经 serde default 覆盖，编译通过）。
- commands/servers.rs：search_servers 新增 tag 参数、server_matches_tag（空 key 全匹配/大小写不敏感精确/untagged 不匹配）、hay 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连）。3 个单测通过。
- commands/config.rs：copy/export 两处补 "tags"（None→null，导入侧 Option 容忍）。正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出再过 from_openapi_schema（幂等，$ref 不动、components 已预规范化）。正确。
- rag/service.rs：builtin_server_info 补 tags: None。正确。

前端：
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐字节一致。正确。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)（空数组→Rust 端 None）。正确。
- utils/jsonImport.ts：null 容忍（!= null 跳过）、非数组/非字符串拒绝、超长（JS .length=UTF-16，与 Rust encode_utf16 一致）拒绝。正确。
- utils/tauriClient.ts：search_servers 映射补 tag。唯一调用方，无遗漏。
- types/index.ts：ServerConfig/ServerFormData 补 tags。正确。
- components/ui/TagInput.tsx（新）：与 origin 逐字节一致（IME/keyCode 229/Backspace/datalist）。正确。
- ServerForm.tsx：TagInput 集成 + 建议 from allServers。正确。
- ServerCard.tsx / JSONImportForm.tsx：标签展示（空列表不渲染）。正确。
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true、空配置重置 false）。正确。
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、后端/客户端双路径透传、tag 失效自动清除；与 origin 结构一致（desktop 额外后端搜索路径正确接线）。
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。
- ui/LanguageSwitch.tsx：w-max min-w-24 与 origin 16df861 一致；hub-icon-btn 类存在于 index.css。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。

数据/版本/文档：
- servers.json：与 origin addaed3 版本逐条目深度相等（389 键同集、0 差异），JSON 合法。
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）+ 三个 lockfile 均 26.11.16，一致。
- doc/upgrade/26.11.16.md：与 AGENTS.md §4.4 第三十一轮条目一致（2 镜像 + 3 不镜像裁定 + 重启提示）。
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags/searchPlaceholder 全键齐备，JSON 合法。

验证：cargo test --lib tag 9 passed；cargo test --lib openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：全量审查无新发现。

## Round 145（2026-11-22，全量复核，全新上下文）

逐文件结论：
- db/migration.rs：v42 TARGET_VERSION 41→42、pragma 幂等守卫、tags TEXT 列；测试覆盖直升/直插/幂等重跑（set_version 回退重跑验证 skip 分支）。✅
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if none）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试含 none 省略。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加 COALESCE(tags,'[]') LIKE 第三绑定、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅
- services/fts_service.rs：Servers 白名单补 tags，修复 rebuild_all 抹除标签 token 的回归（Round 10 发现），注释说明分词一致性。✅
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）与 origin #1482 fromOpenApiSchema 逐语义对齐；normalize_spec_nullable 全文档遍历跳过 example/examples/default/enum/const；双 128 深度帽防原生栈溢出（origin JS RangeError 可捕获，Rust 需显式帽，合理增强）；深度帽测试验证链完整存活+帽内层未转换。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化；非数组 serde 级失败、单条非法整表丢弃+告警（与前端 JSON 导入拒绝语义不同，注释已声明为有意宽松，DB 不变量由 create() 兜底）。✅
- services/rmcp_bridge.rs：本轮无改动（任务清单列出但 diff 为空，确认无遗漏）。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema，双点镜像 origin #1482。✅
- commands/servers.rs：search_servers 新增 tag 参数（分页前过滤）、server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、hay 含 tags、to_connection_relevant 剥离 tags（编辑标签不强制重连，对齐 origin comparable）；3 个谓词测试。✅
- commands/config.rs：copy/export 两处 JSON 补 tags 字段（None 序列化为 null，与 origin 导出形状一致）。✅
- rag/service.rs：builtin_server_info 补 tags: None（模型新字段全构造点覆盖）。✅
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致。✅
- components/ui/TagInput.tsx（新）：与 origin 仅差镜像注释；Enter/逗号/IME isComposing+keyCode 229/Backspace 删尾/datalist/maxLength 64。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，标签过滤先于搜索。✅
- utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)。✅
- utils/jsonImport.ts：tags 非数组/非字符串拒绝、超长（JS length=UTF-16，与 Rust encode_utf16 一致）拒绝、null/undefined 容忍跳过、空数组不写键。✅
- utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）。✅
- types/index.ts：ServerConfig.tags?、ServerFormData.tags?。✅
- ServerForm.tsx：TagInput 集成 + getServerTagOptions(allServers) 建议 + 初始 normalizeTags。✅
- ServerCard.tsx：标签展示（hub-tag），与 origin 逐行一致。✅
- JSONImportForm.tsx：预览 tags，与 origin 一致。✅
- contexts/ServerContext.tsx：hasLoadedServers（加载成功置 true、无 auth 置 false），与 origin 同构。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions、失效标签自动清除、后端搜索透传 tag；桌面适配用 typeFilteredServers（origin 用 allServers）——与桌面 typeFilter 语义一致，属合理适配。✅
- Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支），镜像 3ca8eb0。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24（镜像 8758fb4 + 16df861）；ThemeSwitch.tsx：hub-icon-btn + h-4 w-4。✅
- servers.json：与 origin addaed3 版逐字节等价（python 深比较 equal: True，389 项），JSON 合法。✅
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，lockfile 同步。✅
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 不镜像 + 重启提示）。✅
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510 等、两轮 changelog 条目齐全。✅
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全 + searchPlaceholder 更新，JSON 全部合法。✅

验证：cargo test --lib tag 9 passed；cargo test --lib openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：全量审查无新发现（无 [H]/[M]/[L]）。

## Round 146（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取）：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ 新测试含 skip 分支回放验证；TARGET_VERSION 41→42、dispatch 表补 42。正确。
- src-tauri/src/models/server.rs：tags 字段 serde default/skip_none 往返有测试；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64/空→None，与 origin JS String.length 语义对齐。正确。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化单源，FTS 文本与列一致）、like_search 第三 bind 补齐、map_row 坏 JSON 防御降级 untagged。绑定数/占位符数核对一致。正确。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags（JSON 数组经分词与空格拼接 token 等价），修复 rebuild 抹标签问题。正确。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 走 `_` 分支不改写）+ 双 128 深度帽 + normalize_spec_nullable（schema/schemas/definitions 入口、数据键跳过）；测试覆盖深嵌套不 abort。正确。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整体丢弃+告警，与前端拒绝语义差异已注释说明）。正确。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新 tag 参数在 total 计数前过滤、hay 含 tags、connection_relevant 剥离 tags（编辑标签不触发重连）。测试齐。正确。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 补 "tags"（None 序列化为 null，导入侧 Option 容忍）。正确。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema 再过 from_openapi_schema（幂等双保险）。正确。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（结构体新字段）。正确。
- frontend/src/utils/serverTags.ts（新）：normalizeTags/tagKey/getServerTagList/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter，语义与 Rust normalize_tags 对齐（不抛错、超长由调用方校验）。正确。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，tag 过滤先于 search。正确。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 写入 normalizeTags(formData.tags)。正确。
- frontend/src/utils/jsonImport.ts：tags 非数组/非字符串元素拒绝该 server；超长在 normalize 后按 UTF-16 length 校验；空数组不写入。KNOWN_KEYS 补 tags。正确。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''。正确。
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。正确。
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist 建议、maxLength=64。正确。
- frontend/src/components/ServerForm.tsx：tags 初始 normalizeTags(initialData.config.tags)、TagInput 接入、建议来自 allServers。正确。
- frontend/src/components/ServerCard.tsx：标签展示 hub-tag（CSS 类存在于 index.css）。正确。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。正确。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功置 true、无 token 重置 false），供 tag 失效自动清除门控。正确。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions/shouldClearTagFilter 自动清除 effect、后端搜索透传 tagFilter（tagKey 小写化，后端再小写幂等）。正确。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值计数中性色（value===0 提前分支）。正确。
- frontend/src/components/ui/LanguageSwitch.tsx：w-24→w-max min-w-24，与 origin 16df861 diff 逐字一致；hub-icon-btn 类存在。正确。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4 镜像）。正确。
- locales/*.json：六语言均补 tags/tagsPlaceholder/removeTag/tagFilter/allTags/searchPlaceholder，JSON 全部合法，键完整。
- servers.json：与 origin addaed3 版逐条 JSON.stringify 比对——键集一致、389 条目 0 差异；JSON 合法。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，lockfile 同步。
- doc/upgrade/26.11.16.md：第三十一轮记录（addaed3/16df861 镜像 + 3 项不镜像裁定 + 重启提示），与 AGENTS.md 台账一致。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、第三十/三十一轮条目与不镜像台账追加，内部一致。

本轮验证：cargo test --lib tag 9 passed；cargo test --lib openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] frontend/src/pages/ServersPage.tsx:135（shouldClearTagFilter effect）：allTagOptions 取自 allServers（含 builtin/禁用服务器），若某标签仅存在于 builtin 服务器而 typeFilter=custom，列表为空但筛选器不会自动清除（显示 0 结果而非回退 All tags）。建议：shouldClearTagFilter 的候选集改用 typeFilteredServers 或在文档注明该行为。属边缘 UX，不阻塞。
- [L] src-tauri/src/commands/config.rs:408,526：导出 JSON 中 tags 为 None 时序列化为 "tags": null（origin 导出可能省略键）；导入侧 Option<Vec<String>> 对 null 容忍，往返无损。仅导出文件外观差异，可不修。

除上述 2 条 [L] 外，全量审查无新发现。

## Round 147（2026-11-22，全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取）：
- db/migration.rs：v42 TARGET_VERSION 41→42、pragma 幂等守卫、fresh-DB/重跑测试齐备 — 正确。
- models/server.rs：tags 字段 serde skip_serializing_if、normalize_tags（trim/折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 逐语义对齐，4 测试通过 — 正确。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化单源）、server_fts_text 含 tags、like_search 第三 bind、map_row 坏 JSON 防御降级 untagged — 正确。
- services/fts_service.rs：Servers text_columns 加 tags；FTS 表为 fts5(ref_id,zh,py,ini) 固定四列，text_columns 仅是 rebuild 源列白名单，无 schema 变更/迁移需求；JSON 括号引号被分词器剥离与写路径空格拼接同 token — 正确。
- services/openapi_schema.rs：from_openapi_schema 与 origin #1482 逐语义对齐（nullable 恒剥离、仅 string type 时转数组、递归键集合一致、example/default/enum 不改写）；normalize_spec_nullable 跳过 example/examples/default/enum/const；双 128 深度帽 + 有界测试 — 正确。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化，非法整组丢弃告警（与 origin throw 的偏差已在注释声明为有意宽松）— 正确。
- services/rag/service.rs：builtin_server_info 补 tags: None — 正确。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不命中）、search_servers 新 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥离 tags（origin 为 allowlist 不含 tags，等价）— 正确。
- commands/config.rs：copy/export 补 tags — 正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools input_schema 过 from_openapi_schema，双重规范化幂等 — 正确。
- utils/serverTags.ts：与 origin 逐行一致（仅多镜像注释）— 正确。
- utils/serverFilters.ts：tag 参数 + haystack 含 tags，与 origin 一致 — 正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags) — 正确。
- utils/jsonImport.ts：非数组/非字符串拒绝、超长拒绝、空数组不写；`!= null` 比 origin `!== undefined` 多容忍显式 null（[L] 记录）— 正确。
- utils/tauriClient.ts：servers/search 映射补 tag — 正确（桌面无该端点 HTTP 路由，仅 Tauri 命令路径）。
- types/index.ts：ServerConfig/ServerFormData 补 tags — 正确。
- components/ui/TagInput.tsx：与 origin diff 仅注释差异；IME/keyCode 229/Backspace/datalist 全对齐 — 正确。
- components/ServerForm.tsx：与 origin 逐行一致 — 正确。
- components/ServerCard.tsx：标签展示与 origin 一致 — 正确。
- components/JSONImportForm.tsx：预览行与 origin 一致 — 正确。
- contexts/ServerContext.tsx：hasLoadedServers 三态（成功 true/未登录 false/初始 false）与 origin 一致 — 正确。
- pages/ServersPage.tsx：?tag= URL 持久化、tabCounts/tagOptions/allTagOptions、失效自动清除、后端搜索透传 tag；typeFilteredServers 替代 origin allServers 为桌面 typeFilter 语义的正确适配 — 正确。
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色与 origin 3ca8eb0 一致 — 正确。
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24 与 origin 16df861/8758fb4 一致 — 正确。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4 — 正确。
- servers.json：JSON 合法（dict，389 项），与 origin addaed3 版本逐项深度相等（0 差异、无增删键）— 正确。
- 版本四源：package.json/frontend/package.json/tauri.conf.json/Cargo.toml 均 26.11.16，双 lockfile + Cargo.lock 已同步 — 正确。
- doc/upgrade/26.11.16.md：874b72a→addaed3、2 镜像 3 不镜像、重启提示 — 与 AGENTS §4.4 一致。
- AGENTS.md §4.4：基线 addaed3、tag v1.1.10 后 79 commit、第三十/三十一轮条目与裁定台账完整 — 正确。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部存在 — 键完整。

本轮验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 — `config.tags != null` 对显式 `null` 静默容忍，origin（`!== undefined`）会报 "tags must be an array of strings"。行为差异极小且属有意宽松（null 视为未设置），建议保持或在注释中标注与 origin 的该处偏差。
- [L] src-tauri/src/services/openapi_schema.rs:313 — FROM_OPENAPI_MAX_DEPTH=128 与 serde_json 默认解析深度上限相同，恰好处于解析极限的合法 spec 末端片段不会被转换（降级为原样透传）。实际影响趋近于零，可保持现状。

## Round 148（2026-11-22，全量复核，全新上下文）

逐文件结论：
- db/migration.rs：v42 TARGET_VERSION 42、pragma 幂等守卫、测试含 skip 分支重放（rewind+run_pending）——正确，无新发现。
- models/server.rs：tags Option<Vec<String>> serde skip_serializing_if None；normalize_tags trim/空白折叠/大小写去重/UTF-16 长度≤64（对齐 origin String.length 语义）/空→None；4 个单测覆盖——正确。
- services/server_service.rs：6 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 第三 bind tags LIKE、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）——正确。
- services/fts_service.rs：Servers 白名单加 tags，rebuild 分词与写路径 server_fts_text 空格拼接 token 一致——正确。
- services/openapi_schema.rs：from_openapi_schema（nullable→type:[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）+ normalize_spec_nullable（schema/schemas/definitions 命中，example/examples/default/enum/const 跳过）+ 双 128 深度帽防原生栈溢出；测试含深嵌套边界——正确。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，DB 不变式由 create 再兜底）——正确，与前端 JSON 导入「拒绝该服务器」策略差异为有意设计。
- services/rmcp_bridge.rs：本轮无改动；其 ServerConfig 为 rmcp 类型，非 mcphub 模型，无需 tags 字段——确认无遗漏。
- commands/servers.rs：search_servers 新增 tag 参数（server_matches_tag 大小写不敏感精确匹配、分页前过滤）、hay 含 tags、to_connection_relevant 移除列表加 "tags"（黑名单语义确认：tags 被剥离，不触发重连，与 origin 白名单效果等价）——正确。
- commands/config.rs：get_server_config_for_copy/export_settings 均加 tags——正确（origin serverConfigPresenter/settingsSync +1 对应）。
- mcp/openapi_transport.rs：connect 时 fetch_spec 后 normalize_spec_nullable（call_tool 复用同一 tool_collection，故 list_tools 广告与调用时校验一致）；list_tools 输出前 from_openapi_schema——正确。
- rag/service.rs：builtin ServerInfo 补 tags: None——正确。
- utils/serverTags.ts（新）：与 origin 3edd3ba 逐函数比对一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）——正确。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——正确。
- utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags——正确。
- utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空→不写）；`!= null` 比 origin `!== undefined` 多容忍显式 null（本轮有意设计，非缺陷）。
- utils/tauriClient.ts：servers/search REST→command 映射补 tag 默认 ''——正确。
- types/index.ts：ServerConfig/ServerFormData 加 tags——正确。
- components/ui/TagInput.tsx（新）：与 origin 逐行比对一致（Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、onBlur 提交、datalist、maxLength）——正确。
- ServerForm.tsx：tags 初始 normalizeTags(initialData?.config?.tags)、TagInput + 全库建议——正确。
- ServerCard.tsx：标签展示 hub-tag——正确。
- JSONImportForm.tsx：预览 tags——正确。
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true、tauri 缺失置 false）——与 origin 一致。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/allTagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、客户端路径 selectServerPage 传 tag；typeFilteredServers 替代 origin allServers 为桌面 builtin 过滤的合理适配——正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色与 origin 3ca8eb0 逐字符一致——正确。
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + w-max min-w-24，与 origin 16df861 逐字符一致——正确。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致——正确。
- locales（6 语言）：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部齐备，无缺键。
- servers.json：JSON 合法（389 条目，结构一致），与 origin addaed3 版本 byte-identical（cmp 通过）。
- 版本四源：package.json/frontend/package.json/Cargo.toml/tauri.conf.json 均 26.11.16，三个 lockfile 同步 bump——正确。
- doc/upgrade/26.11.16.md：与实际改动一致（2 镜像 + 3 不镜像裁定 + 重启提示）。
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510、两轮记录——与实际一致。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi 55 passed。

新发现：全量审查无新发现。

## Round 149（2026-11-22，全量复核，全新上下文）

逐文件结论：
- src-tauri/src/db/migration.rs — v42 迁移：pragma 幂等守卫 + TARGET_VERSION 42 + 幂等重跑测试（rewind 重跑验证 skip 分支）。正确，origin 0009-server-tags.sql parity。✅
- src-tauri/src/models/server.rs — tags 字段（skip_serializing_if None，serde 往返测试覆盖）+ normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度≤64 与 origin JS String.length 语义对齐/空→None）。与 origin normalizeServerTags 逐语义一致（origin throw ↔ Rust Err）。✅
- src-tauri/src/services/server_service.rs — 7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]')）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅
- src-tauri/src/services/fts_service.rs — Servers 白名单加 tags；rebuild 走 text_columns 通用路径，与 server_fts_text 空格拼接 token 一致。✅
- src-tauri/src/services/openapi_schema.rs — from_openapi_schema（nullable→type 数组，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）与 origin openApiSchema.ts fromOpenApiSchema 逐语义对齐；normalize_spec_nullable（schema 键 + schemas/definitions 注册表，example/examples/default/enum/const 跳过）+ 双 128 深度帽（防原生栈溢出，origin JS RangeError 可捕获而 Rust abort，帽合理）。测试含深嵌套不 abort。✅
- src-tauri/src/mcp/openapi_transport.rs — fetch_spec 后 normalize_spec_nullable（spec 预规范化，超出 origin #1482 范围的桌面侧扩展，理由成立：rmcp-openapi 用原始 spec 做 call-time jsonschema 校验）+ list_tools 输入 schema 再过 from_openapi_schema（幂等，双保险）。✅
- src-tauri/src/services/settings_import.rs — RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，类型不匹配 serde 层失败整次导入，与注释声明一致）。✅
- src-tauri/src/commands/servers.rs — search_servers 新增 tag 参数、server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、haystack 含 tags、to_connection_relevant 剥离 tags（编辑标签不触发重连）。测试覆盖。✅
- src-tauri/src/commands/config.rs — copy/export 两处补 "tags"（None 序列化为 null，导入端 Option 容忍，往返安全）。✅
- src-tauri/src/services/rmcp_bridge.rs — 本轮改动集中无此文件 diff（任务清单列入但实际未改）；builtin_server_info 补 tags: None（rag/service.rs）保证结构体字面量完整。✅
- frontend/src/utils/serverTags.ts（新）— 与 origin 同名文件逐行一致（仅多镜像注释）。✅
- frontend/src/components/ui/TagInput.tsx（新）— 与 origin 逐行一致（仅多注释）；Enter/逗号/IME isComposing+keyCode 229/Backspace 删尾/datalist/maxLength 64。✅
- frontend/src/utils/serverFilters.ts — filterServers/selectServerPage 加 tag 参数，haystack 含 tags，serverHasTag 空键放行。✅
- frontend/src/utils/serverFormPayload.ts — buildServerPayload tags: normalizeTags(formData.tags)（超长由后端 create 拒绝，TagInput maxLength 前置拦截）。✅
- frontend/src/utils/jsonImport.ts — tags 非数组/非字符串拒绝、超长拒绝（JS .length=UTF-16 与 origin 一致）、空数组不写入 KNOWN_KEYS 加 'tags'。✅
- frontend/src/utils/tauriClient.ts — servers/search 映射补 tag 默认 ''。✅
- frontend/src/types/index.ts — ServerConfig.tags / ServerFormData.tags。✅
- frontend/src/contexts/ServerContext.tsx — hasLoadedServers（成功才置 true，失败/未登录置 false，避免瞬时失败误清 tag 筛选）。✅
- frontend/src/components/ServerForm.tsx — TagInput 集成 + allServers 建议列表 + 初始 normalizeTags。✅
- frontend/src/components/ServerCard.tsx — 标签展示（hub-tag）。✅
- frontend/src/components/JSONImportForm.tsx — 预览 tags。✅
- frontend/src/pages/ServersPage.tsx — ?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（buildTagFilterOptions 含选中键保留）、shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组完整。与 origin 3edd3ba ServersPage 逐 hunk 对齐（桌面侧 typeFilteredServers/后端搜索为合理适配）。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx — 零值中性色（origin 3ca8eb0 parity）。✅
- frontend/src/components/ui/LanguageSwitch.tsx — hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24（origin 8758fb4 + 16df861 parity）。ThemeSwitch.tsx — hub-icon-btn + h-4 w-4。✅
- locales/*.json（6 语言）— server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全，searchPlaceholder 更新。✅
- servers.json — 与 origin addaed3 版本逐键逐值完全一致（389 服务器，0 mismatch），JSON 合法。✅
- 版本四源 — package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.16，lockfile 同步。✅
- doc/upgrade/26.11.16.md — 第三十一轮记录与实际改动一致。AGENTS.md §4.4 — 基线 addaed3、台账更新、验证记录一致。✅

验证：cargo test --lib tag 9 passed；cargo test --lib openapi 55 passed；cargo test --lib fts 21 passed；tsc --noEmit 0 错；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：全量审查无新发现。

## Round 150（2026-11-22，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取）：
- db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。正确。
- models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/encode_utf16≤64 对齐 JS length/空→None）+ 4 测试。serde 往返验证。正确。
- services/server_service.rs：7 处 SELECT 补 tags、like_search 第三 bind（COALESCE(tags,'[]')）、create/update tags_normalized_json（规范化结果同供 FTS 文本与列写入，单一事实源）、map_row 防御读（坏 JSON 告警置 None）。正确。
- services/fts_service.rs：Servers text_columns 加 tags，与 server_fts_text 写路径 token 一致，防 rebuild 抹除。正确。
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）与 origin 6f9b1ca 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 命中、数据键跳过）；双 128 深度帽防原生栈溢出（origin JS RangeError 可捕获，Rust 需显式帽，合理增强）。测试覆盖含深嵌套。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整表，注释已说明与前端拒绝语义的差异，设计如此）。正确。
- services/rmcp_bridge.rs：本轮 diff 无改动（任务清单列入但无 hunk）。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、search_servers 新 tag 参数（分页前过滤、hay 含 tags）、to_connection_relevant 剥离 tags（对齐 origin comparable）+ 3 测试。正确。
- commands/config.rs：copy/export 两处 json! 补 tags。正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（call-time jsonschema 一致性）+ list_tools 输出前 from_openapi_schema（双重规范化幂等）。正确。
- rag/service.rs：builtin_server_info 补 tags: None。正确。
- utils/serverTags.ts：与 origin 3edd3ba 逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。正确。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。正确。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)。正确。
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝、空数组不写入。正确。
- utils/tauriClient.ts：servers/search 映射补 tag。唯一调用方，无遗漏。正确。
- types/index.ts：ServerConfig.tags / ServerFormData.tags。正确。
- components/ui/TagInput.tsx：Enter/逗号提交、IME isComposing+keyCode 229、Backspace 删尾、onBlur 提交、datalist、maxLength 64。正确。
- ServerForm.tsx：tags 初始化 normalizeTags(initialData)、TagInput + 建议（getServerTagOptions(allServers)）。正确。
- ServerCard.tsx：hub-tag 展示。正确。
- JSONImportForm.tsx：预览 tags。正确。
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true、未登录重置 false）。正确。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions/allTagOptions、失效自动清除（依赖 hasLoadedServers 防误清）、后端/客户端双路径透传。正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支），对齐 origin 3ca8eb0。正确。
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 16df861 逐字符一致。正确。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，对齐 origin 8758fb4。正确。
- servers.json：JSON 合法，389 条目与 origin addaed3 逐字节等价（deep equal）。正确。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两 lockfile + Cargo.lock 同步。正确。
- doc/upgrade/26.11.16.md：与 AGENTS.md §4.4 第三十一轮记录一致（2 镜像 + 3 不镜像 + 重启提示）。正确。
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510 等、版本 26.11.16。正确。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全（es/fr/tr/vi 脚本校验通过）；searchPlaceholder 更新；与 Market/Rag 页既有 server.* 键无冲突。正确。
- 验证：vitest 新增 3 测试文件 32 passed（本轮实跑）。

新发现：
- [L] src-tauri/src/services/server_service.rs:749 map_row 防御读与 origin readStoredServerTags 语义有细微差异：origin 对逐条目过滤（丢弃超长/非法条目、保留合法条目并去重告警），桌面端仅在 JSON 解析失败时整表丢弃，JSON 合法但含超长条目时会原样保留。超长条目无法经 create/update 写入（normalize 强制），仅直接改 DB 可触发，影响极小。建议（可选）：map_row 读后过一遍 normalize_tags 容错降级以完全对齐 origin。
- 其余全量审查无新发现。

## Round 151（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取）：
- src-tauri/src/db/migration.rs：v42 TARGET_VERSION 41→42、pragma 幂等守卫、测试含 skip 分支重放（rewind 版本戳再 run_pending）——正确，幂等性有测试证明。
- src-tauri/src/models/server.rs：tags Option<Vec<String>> + skip_serializing_if、normalize_tags（trim/空白折叠/UTF-16 长度≤64/大小写去重/空→None）与 origin normalizeServerTags 逐语义对齐（UTF-16 计数匹配 JS String.length）；serde 往返测试覆盖 None 省略。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时喂 FTS 文本与列，单一事实源）、like_search 加第三 bind（COALESCE(tags,'[]') LIKE）、map_row 防御读（坏 JSON 告警降级为 untagged）——正确；Round 150 已记录的 map_row 逐条目过滤差异仍存在（仅直改 DB 可触发，维持 [L] 不升级）。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags；rebuild_one 由 text_columns 动态拼 SELECT，tags 列存在（v42 先于 FTS rebuild）——rebuild 不再抹掉标签，注释准确。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin #1482 fromOpenApiSchema 逐语义对齐（nullable+string type→[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）；深度帽 128 防 Rust 原生栈溢出（origin JS RangeError 可捕获，桌面 abort 不可，帽是必要增强）；normalize_spec_nullable 跳过 example/examples/default/enum/const 键；测试覆盖深嵌套边界。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，与前端 JSON 导入拒绝语义不同——注释已明示设计差异）；DB 不变量由 create() 兜底。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None——编译必需，正确。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新 tag 参数在分页前过滤、hay 含 tags、to_connection_relevant 显式剥离 tags（与 origin comparable 不含 tags 等价）——正确，3 个谓词测试。
- src-tauri/src/commands/config.rs：get_server_config_for_copy/export_settings 补 tags 字段——与 origin 导出面一致。
- src-tauri/src/mcp/openapi_transport.rs：connect 时 fetch_spec 后 normalize_spec_nullable（调用时 jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema——双端一致，正确。
- frontend/src/utils/serverTags.ts：与 origin 3edd3ba 版逐行 diff 一致（仅注释差异）。
- frontend/src/components/ui/TagInput.tsx：与 origin 逐行 diff 一致（仅注释差异）；IME isComposing/keyCode 229、Backspace 删尾、datalist 建议均对齐。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——与 origin 一致。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 加 normalizeTags(formData.tags)——与 origin 一致。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags、非数组/非字符串拒绝、超长拒绝、空列表不写——与 origin 逐语义一致（`!= null` 比 origin `!== undefined` 略严，null 视为缺失，无害）。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 默认 ''——REST fallback 与 Tauri 命令签名同步。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 加 tags?——与 origin 一致。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（加载成功置 true、清空置 false）——与 origin 同型，供 shouldClearTagFilter 防误清。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + allServers 建议列表 + normalizeTags 初始化——与 origin 一致。
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag）——与 origin 一致。
- frontend/src/components/JSONImportForm.tsx：预览 tags——与 origin 一致。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 规范化）、tabCounts 联动、tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag、依赖数组完整——桌面分页架构（后端 search_servers）下的正确适配，与 origin 客户端分页语义等价。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支）——与 origin 3ca8eb0 一致。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）+ 下拉 w-max min-w-24（16df861，与 origin 逐字符一致）。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 8758fb4 一致。
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全（脚本校验无 MISSING），searchPlaceholder 更新；全部 JSON 合法。
- servers.json：与 origin addaed3 版逐条目深度比较完全相等（389 键，0 差异），JSON 合法。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，lockfile 同步。
- doc/upgrade/26.11.16.md：与 AGENTS.md 第三十一轮条目一致，评估/镜像裁定记录完整。
- AGENTS.md §4.4：基线 addaed3、台账追加 17+3 项裁定、验证数据（cargo check 0/0、469 tests、tsc 0、vitest 229）——本轮实跑 cargo check 0 错、tsc 0 错、新增 3 测试文件 32 passed，与记录吻合。
- README.md：能力描述更新（智能路由/决策/本地模型），`****** 鉴权` 占位为既有问题非本轮引入。

新发现：全量审查无新发现（Round 150 的 [L] map_row 逐条目过滤差异维持原判，不重复计）。

## Round 152（2026-11-22，全新上下文全量复核）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 新测试（含 rewind 重跑验证 skip 分支）。正确，测试实跑通过。
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）+ normalize_tags（UTF-16 长度对齐 origin String.length、大小写去重、空→None）+ 4 个单测。与 origin normalizeServerTags 语义一致。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本）、like_search 加第三 bind、map_row 防御性读（坏 JSON 告警降级为 untagged）。绑定顺序与占位符核对无误。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags；charabia 分词器剥离 `["]`/连字符，与 server_fts_text 空格拼接 token 一致，rebuild 不再抹标签。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）+ normalize_spec_nullable（schema/schemas/definitions 节点转换，数据键跳过）+ 双 128 深度帽 + 深度测试。与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法告警丢弃整表，serde 层非数组中止导入）。设计取舍有注释说明。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）+ search_servers 新 tag 参数（分页前过滤）+ hay 含 tags + to_connection_relevant 白名单含 tags（编辑标签不触发重连，对齐 origin CONNECTION_RELEVANT_CONFIG_FIELDS 不含 tags）+ 3 个单测。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 加 "tags"（None 序列化为 null，导入端 Option 容忍 null，往返无损）。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等，双重保险）。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（编译必需）。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 逐字节一致（除镜像注释）。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 一致（除注释）；maxLength 64 + IME 防抖 + datalist 建议 + Backspace 删尾。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 加 normalizeTags(formData.tags)（空数组→Rust 归一为 None）。
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝（JS .length 与 origin 一致）。
- frontend/src/utils/tauriClient.ts：servers/search 映射加 tag（默认 ''，旧调用方兼容）。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 加 tags?。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功置 true、空列表置 false），与 origin 同构。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + allServers 建议列表 + 初始 normalizeTags。
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag）。
- frontend/src/components/JSONImportForm.tsx：预览显示 tags。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、tagOptions、shouldClearTagFilter 自动清除、后端搜索透传 tag。桌面适配（typeFilteredServers/后端分页路径）合理，行为与 origin 等价。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 镜像）。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24（origin 8758fb4 + 16df861 镜像）；ThemeSwitch.tsx：hub-icon-btn + h-4 w-4。
- locales/{en,zh,es,fr,tr,vi}.json：5 个新键（tags/tagsPlaceholder/removeTag/tagFilter/allTags）六语言齐全（脚本核验全 true）+ searchPlaceholder 更新。
- servers.json：JSON 合法（389 顶层键），与 origin addaed3 版本逐字节等价（python 深比较 equal: True）。
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）+ 三 lockfile：均 26.11.16，一致。
- doc/upgrade/26.11.16.md：与 AGENTS.md 第三十一轮条目一致（2 镜像 + 3 不镜像 + 重启提示）。
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510 等、第三十/三十一轮记录完整。
- 新测试文件（serverTags/serverFilters/serverTagsImport.test.ts）：实跑 32 passed。
- Rust tag 相关测试实跑 9 passed（含 v42 迁移测试）。

新发现：
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth：未覆盖 JSON Schema `$defs` 注册表（仅 schemas/definitions）；$defs 内 schema 的 nullable 不会被预规范化。与 origin 行为一致（origin 也只对生成后的 input schema 调 fromOpenApiSchema），且 list_tools 路径有 from_openapi_schema 二次兜底但不递归 $defs。影响极小（OpenAPI 3.0/2.0 主流用 components.schemas），建议后续顺手在 "schemas"|"definitions" 分支加 "$defs"。
- [L] src-tauri/src/commands/config.rs:408/526：untagged 服务器导出为 `"tags": null`（json! 对 Option::None 序列化为 null）而非省略键；导入端 Option 容忍 null，往返无损，仅导出文件美观问题。可改为条件插入或保持现状。
- [L] frontend/src/components/ServerCard.tsx:810：标签以原始值作 React key；map_row 读路径不归一化，若 DB 中存在历史重复标签（理论不可能，写入端已归一）会有 key 警告。纯防御性观察，无需修复。

除上述 3 条 [L] 外，全量审查无 [H]/[M] 新发现。

## Round 153（2026-11-22，全新上下文全量复核）

逐文件结论（本轮实际读取 diff/全文 + origin 对照 + 测试实跑）：
- src-tauri/src/db/migration.rs：TARGET_VERSION 41→42、migrate_v42 pragma 幂等守卫 + v42 测试（含 rewind 重跑 skip 分支）。正确。
- src-tauri/src/models/server.rs：tags Option<Vec<String>>（skip_serializing_if None）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/UTF-16 长度/大小写去重/空→None）+ 4 测试。与 origin JS String.length 语义对齐。正确。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化单源，FTS 文本与列一致）、server_fts_text 拼 tags、like_search 第三 bind tags LIKE、map_row 防御性读（坏 JSON 告警降级 untagged）。正确。
- src-tauri/src/services/fts_service.rs：Servers 白名单加 tags（防 rebuild 抹标签）。正确。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写、深度帽 128 降级透传）+ normalize_spec_nullable（schema/schemas/definitions，example/examples/default/enum/const 跳过）+ 12 测试实跑通过。正确。
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，DB 由 create 再兜底）。设计意图已注释，正确。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新 tag 参数（分页前过滤）、hay 含 tags、to_connection_relevant 剥离 tags（编辑标签不强制重连，与 origin comparable 一致）+ 3 测试。正确。
- src-tauri/src/commands/config.rs：copy/export 两处 json! 加 "tags"。正确（见 [L] 导出 null）。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（幂等双保险）。正确。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None。正确。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行 diff 仅注释差异。正确。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅注释差异（Enter/逗号/IME/Backspace/datalist）。正确。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags。正确。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags。正确。
- frontend/src/utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、null 容忍跳过——比 origin !== undefined 更宽，属有意桌面适配）。正确。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag。正确。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 加 tags。正确。
- frontend/src/components/ServerForm.tsx：TagInput 集成 + allServers 建议。正确。
- frontend/src/components/ServerCard.tsx：标签展示。正确（见 [L] key）。
- frontend/src/components/JSONImportForm.tsx：预览 tags。正确。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（加载成功 true/清空 false）。正确。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化、tabCounts、tagOptions（filterServers(typeFilteredServers, filter)，与 origin allServers+filter 的差异为桌面 builtin 排除适配，合理）、shouldClearTagFilter 自动清除、后端/客户端双路径透传。正确。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（origin 3ca8eb0 镜像）。正确。
- frontend/src/components/ui/LanguageSwitch.tsx：w-max min-w-24 与 origin 16df861 逐字一致；ThemeSwitch.tsx hub-icon-btn + h-4 w-4 与 origin 8758fb4 一致。正确。
- locales/*.json：tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言齐全。正确。
- servers.json：JSON 合法（389 顶层键），与 origin addaed3:servers.json 深比较 equal: True。正确。
- 版本四源 26.11.16 + 三 lockfile 一致；doc/upgrade/26.11.16.md 与 AGENTS.md §4.4 第三十一轮条目一致（2 镜像 + 3 不镜像 + 重启提示）。
- 验证实跑：vitest 新增 3 文件 32 passed；cargo test --lib tag 9 passed、openapi 55 passed。

新发现：
- [L] src-tauri/src/services/openapi_schema.rs normalize_spec_nullable_depth：注册表分支仅 "schemas"|"definitions"，未含 JSON Schema "$defs"；$defs 内 schema 的 nullable 不被预规范化。与 origin 行为一致且 list_tools 有 from_openapi_schema 兜底，影响极小；建议后续在分支加 "$defs"。
- [L] src-tauri/src/commands/config.rs:408/526：untagged 服务器导出为 "tags": null 而非省略键；导入端 Option 容忍 null，往返无损，仅美观问题。
- [L] frontend/src/components/ServerCard.tsx:810：标签以原始值作 React key；写入端已归一化故理论无重复，纯防御性观察。

除上述 3 条 [L]（与 Round 152 独立复核结论一致）外，全量审查无 [H]/[M] 新发现。

## Round 154（2026-11-22，全新上下文全量复核）

逐文件结论：
- db/migration.rs：v42 TARGET_VERSION=42、幂等 pragma 守卫 ALTER TABLE servers ADD COLUMN tags TEXT、apply_migration 分发、新增 v42 测试（含 rewind 重跑 skip 分支）——正确，origin 0009-server-tags.sql 对齐。
- models/server.rs：tags Option<Vec<String>>（skip_serializing_if none）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度对齐 JS String.length/空→None）+ 4 测试——正确，serde 往返验证。
- services/server_service.rs：7 处 SELECT 补 tags、like_search 加 COALESCE(tags,'[]') LIKE 第三 bind、server_fts_text 拼 tags、tags_normalized_json 单一规范化源、create/update INSERT/UPDATE 补 tags 列与 bind、map_row 防御性坏 JSON→warn+untagged——正确；测试夹具补 tags: None。
- services/fts_service.rs：Servers text_columns 加 tags（防 rebuild 抹标签，Round 10 发现的修复）——正确，非敏感列。
- services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写、深度帽 128）+ normalize_spec_nullable（schema/schemas/definitions 特判、example 族跳过、深度帽）+ 12 测试——与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐，深度帽测试验证不 abort。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+warn，DB 不变量由 create 再兜底）——与 origin throw 语义等价的桌面化取舍，注释已说明。
- services/rmcp_bridge.rs：本轮无 tags 相关改动面（未触及）。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新增 tag 参数+hay 含 tags+分页前过滤、to_connection_relevant 剥离 tags（对齐 origin comparable）+ 3 测试——正确。
- commands/config.rs：get_server_config_for_copy/export_settings 补 tags 字段——正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable + list_tools 输入 schema 再过 from_openapi_schema（幂等）——正确，广告与调用时校验一致。
- rag/service.rs：builtin_server_info 补 tags: None——正确。
- utils/serverTags.ts（新）：与 origin 3edd3ba frontend/src/utils/serverTags.ts 逐行一致。
- components/ui/TagInput.tsx（新）：与 origin 逐行一致（IME/Backspace/datalist/maxLength）。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数、haystack 含 tags——正确。
- utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)——正确。
- utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空不写）；与 origin 唯一偏差 `!= null` vs `!== undefined`（null 容忍，本轮有意为之）[L]。
- utils/tauriClient.ts：servers/search 映射补 tag 透传——正确。
- types/index.ts：ServerConfig.tags / ServerFormData.tags——正确。
- ServerForm.tsx：TagInput 集成 + allServers 建议列表 + normalizeTags 初始化——与 origin 一致。
- ServerCard.tsx：标签展示（getServerTagList 过滤非字符串）——与 origin 一致。
- JSONImportForm.tsx：预览 tags——与 origin 一致。
- contexts/ServerContext.tsx：hasLoadedServers（加载成功置 true、未登录置 false）——与 origin 一致。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（含选中项失效保留 count 0）、shouldClearTagFilter 自动清除、后端搜索透传 tag、deps 完整——正确，桌面分页/搜索双路径均覆盖。
- Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 → var(--hub-ink)）——与 origin 3ca8eb0 一致。
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + w-max min-w-24（8758fb4 + 16df861 合并镜像）——正确。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 8758fb4 一致。
- servers.json：JSON 合法，389 服务器与 origin addaed3 版本完全一致（deep equal）。
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两 lockfile 同步。
- doc/upgrade/26.11.16.md：内容与实际改动一致（2 镜像 + 3 不镜像 + 重启提示）。
- AGENTS.md §4.4：基线 addaed3、台账新增 8 条裁定、两轮记录——与实际一致。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部就位。

验证：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi 55 passed、tag_filter 3 passed。

新发现：全量审查无新发现（仅 1 条记录性偏差：jsonImport.ts null 容忍与 origin `!== undefined` 不同，属本轮有意设计，无需修复）。

## Round 155（全量复核，全新上下文）

- db/migration.rs：TARGET_VERSION 42、migrate_v42（pragma_table_info 幂等守卫 + ALTER ADD tags TEXT）、v42 测试（含 rewind 重跑验证 skip 分支）——正确，幂等。
- models/server.rs：ServerConfig.tags（serde default/skip_none）、SERVER_TAG_MAX_LENGTH=64、normalize_tags（trim/空白折叠/大小写去重/UTF-16 长度对齐 origin String.length/空→None）+ 4 测试——与 origin normalizeServerTags 逐语义对齐。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御读（坏 JSON 告警降级为 untagged，不炸整表）——正确。
- services/fts_service.rs：Servers 白名单补 tags（防 rebuild_all 抹掉标签 token）——正确且必要。
- services/openapi_schema.rs：from_openapi_schema（nullable→type:[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 节点 + example/examples/default/enum/const 跳过）；双 128 深度帽防原生栈溢出（origin JS RangeError 可捕获，Rust 需显式帽，设计合理）+ 深度测试。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃 + 告警，DB 不变式由 create() 再兜底）——与桌面既有 lenient 导入语义一致。
- services/rmcp_bridge.rs（经 rag/service.rs builtin_server_info 补 tags: None 编译面）——正确。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/无标签不匹配）、search_servers 新增 tag 参数（分页前过滤 + hay 含 tags）、to_connection_relevant 剥离 tags（对齐 origin CONNECTION_RELEVANT_CONFIG_FIELDS 不含 tags）+ 3 测试——正确。
- commands/config.rs：get_server_config_for_copy / export_settings 输出 tags——正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable（调用时 jsonschema 校验与 list_tools 广告一致）+ list_tools 输出前 from_openapi_schema——双保险，正确。
- utils/serverTags.ts（新）：与 origin 3edd3ba 前端 serverTags.ts 逐行一致（normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数（haystack 含 tags）——与 origin 一致。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)——与 origin 一致（超长由后端拒绝）。
- utils/jsonImport.ts：tags 校验块与 origin 逐行一致；唯一偏差 `!= null` vs origin `!== undefined`（null tags 静默丢弃 vs origin 报 issue）[L] 记录性，JSON.parse 场景影响极小。
- utils/tauriClient.ts：servers/search 映射补 tag 透传——正确。
- types/index.ts：ServerConfig.tags / ServerFormData.tags——正确。
- components/ui/TagInput.tsx（新）：Enter/逗号提交、Backspace 删尾、IME isComposing/keyCode 229、datalist 建议、maxLength 64、onBlur 提交——与 origin TagInput 语义一致。
- ServerForm.tsx：TagInput 集成 + allServers 建议 + normalizeTags 初始化——正确。
- ServerCard.tsx：hub-tag 展示（getServerTagList 过滤非字符串，key 唯一性由 normalize 去重保证）——正确。
- JSONImportForm.tsx：预览 tags——正确。
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true / 未登录早退置 false）——正确。
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions 联动、shouldClearTagFilter 自动清除、Tauri 搜索透传 tag、deps 完整；桌面用 typeFilteredServers 替代 origin allServers 系 typeFilter 桌面扩展的一致适配——正确。
- Dashboard.tsx / ActivityPage.tsx：零值中性色——与 origin 3ca8eb0 一致。
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4）+ w-max min-w-24（16df861）合并镜像——正确。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——与 origin 8758fb4 一致。
- servers.json：JSON 合法，389 服务器与 origin addaed3 deep equal（无差异键、无差异值）。
- 版本四源 26.11.16（package.json / frontend/package.json / Cargo.toml / tauri.conf.json）+ 两 lockfile 同步。
- doc/upgrade/26.11.16.md：2 镜像 + 3 不镜像裁定 + 重启提示，与实际改动一致。
- AGENTS.md §4.4：基线 addaed3、台账新增裁定、两轮记录——与实际一致。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 全部就位，无缺键。

验证（本轮实测）：cargo test --lib tag 9 passed；cargo test --lib openapi 55 passed；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：全量审查无新发现（1 条记录性 [L]：jsonImport.ts null tags 静默丢弃 vs origin 报 issue，系此前轮次有意设计，维持不修）。

## Round 156（2026-11-23，全新上下文全量复核）

逐文件结论（本轮实际读取 + 定向测试验证）：
- db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）——正确，origin #1507 0009 迁移 parity。
- models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试覆盖。
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）——正确。
- services/fts_service.rs：Servers 白名单加 tags，rebuild_one 拼接路径与写路径 token 一致（分词器剥括号/引号），非敏感列——正确，修复 Round 10 发现的 rebuild 抹标签问题。
- services/openapi_schema.rs：from_openapi_schema 与 origin openApiSchema.ts fromOpenApiSchema 逐语义对齐（nullable 剥离/类型数组/递归键集/example·default·enum 不改写）；normalize_spec_nullable 为桌面特有补充（rmcp-openapi 调用期校验），example/examples/default/enum/const 跳过正确；双 128 深度帽防原生栈溢出，深嵌套测试通过。
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，lenient by design，注释已说明与前端 JSON 导入的差异）——正确。
- services/rmcp_bridge.rs：本轮无 tags 相关改动面（未触及）。
- commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）、search_servers 新 tag 参数在分页前过滤、haystack 含 tags、to_connection_relevant 将 tags 列入剥离清单（编辑标签不触发重连，注释与实现一致）——正确；3 个 tag_filter 测试通过。
- commands/config.rs：get_server_config_for_copy / export_settings 均输出 tags——正确。
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema 再过 from_openapi_schema（幂等，双重保险）——正确。
- rag/service.rs：builtin_server_info 补 tags: None——正确（编译必需）。
- utils/serverTags.ts（新）：与 origin addaed3 版逐行一致（diff 比对确认）。
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags——与 origin 一致。
- utils/serverFormPayload.ts：tags: normalizeTags(formData.tags)——与 origin 一致。
- utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空→不写）；`!= null` 比 origin `!== undefined` 多容忍显式 null（本轮任务说明的既定容差，非缺陷）。
- utils/tauriClient.ts：servers/search 映射补 tag 参数——正确。
- types/index.ts：ServerConfig.tags / ServerFormData.tags——正确。
- components/ui/TagInput.tsx（新）：与 origin 逐行一致；IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength 64——正确。
- ServerForm.tsx：tags 初始化/TagInput 接线/建议列表（getServerTagOptions(allServers)）——正确。
- ServerCard.tsx：hub-tag 展示（CSS 类存在于 index.css）——正确。
- JSONImportForm.tsx：预览 tags（server.tags 键六语言齐全）——正确。
- contexts/ServerContext.tsx：hasLoadedServers 仅成功路径置 true、登出重置——正确，唯一成功路径无遗漏分支。
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts/tagOptions/allTagOptions、shouldClearTagFilter 自动清除、后端/客户端双路径均透传 tag、deps 数组完整——与 origin 语义一致（typeFilter 前置为桌面特有，合理）。
- Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支）——origin #1504 parity，tsc 通过。
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24——与 origin addaed3/16df861 逐字符一致。
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4——origin #1492 parity。
- servers.json：与 origin addaed3 版 MD5 完全一致（0b540d87…），JSON 合法（389 顶层键）。
- 版本四源：package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.16，lockfile 同步。
- doc/upgrade/26.11.16.md：内容与 AGENTS.md 第三十一轮条目一致，裁定理由完整。
- AGENTS.md §4.4：基线 addaed3、台账追加、验证数据（cargo 469/tsc 0/vitest 229）记录完整。
- locales 六语言：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键 en/zh/es/fr/tr/vi 全部齐全。

验证：cargo test --lib tag（9 passed）、cargo test --lib openapi（55 passed）、vitest serverTags/serverFilters/serverTagsImport（32 passed）、tsc --noEmit 0 错。

新发现：
- [L] src-tauri/src/services/openapi_schema.rs:318 from_openapi_schema_depth 对每个对象无条件 clone（即使无 nullable 变更），大 spec 下有额外分配；纯性能，语义正确，建议（可选）改为仅在有变更时克隆。
- [L] src-tauri/src/services/server_service.rs:118 like_search 对 tags 原始 JSON 做 LIKE，搜索含 `[`/`"`/`]` 的关键词可能误命中标签 JSON 结构字符；与 origin（内存过滤）行为有细微差异，影响仅限搜索候选集，可忽略。

## Round 157（2026-11-23，全新上下文全量复核）

逐文件结论（全部来自本轮实际读取）：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 幂等重跑测试（rewind 版本戳验证 skip 分支）。正确，无新发现。
- src-tauri/src/models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/encode_utf16≤64 对齐 JS String.length/空→None）+ 4 单测。serde 往返验证。无新发现。
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本与列，单一事实源）、like_search 加 tags LIKE（第三参绑定正确）、map_row 防御性读（坏 JSON 告警降级 untagged，不炸整表）。无新发现。
- src-tauri/src/services/fts_service.rs：Servers 白名单补 tags——rebuild_all 与写路径 server_fts_text token 一致（JSON 括号/引号被分词器剥离），否则启动重建会抹掉标签。正确。
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type 数组、无条件剥 nullable 关键字、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 节点转换 + example/examples/default/enum/const 跳过）为桌面架构适配（rmcp-openapi 用原始 spec 做调用期校验）；双深度帽 128 防 Rust 栈溢出 abort（origin JS RangeError 可捕获，桌面需硬帽）+ 深嵌套测试。无新发现。
- src-tauri/src/services/settings_import.rs：RawServerConfig 补 tags；导入规范化（非法整表丢弃+告警，DB 不变量由 create() 再兜底）。与注释声明一致。无新发现。
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（编译必需）。无新发现。
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）+ search_servers 新 tag 参数（分页前过滤、hay 含 tags）+ to_connection_relevant 剥离列表补 "tags"（确认为 remove 列表，标签编辑不触发重连，对齐 origin comparable() 剥 tags）+ 3 单测。无新发现。
- src-tauri/src/commands/config.rs：copy/export 两处 JSON 补 tags。无新发现。
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools input_schema 再过 from_openapi_schema（双重转换幂等：nullable 已剥，第二遍无操作）。无新发现。
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 逐行 diff 仅注释差异，完全 parity。无新发现。
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行 diff 仅注释差异；IME isComposing/keyCode 229、Backspace 删尾、datalist、blur 提交均 parity。无新发现。
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 补 tag 参数（tag 过滤先于 search haystack；haystack 含 tags）。无新发现。
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 补 tags: normalizeTags。无新发现。
- frontend/src/utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空列表不写）。唯一偏差：`config.tags != null` vs origin `!== undefined`（见新发现 L-1）。其余 parity。
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag（默认 ''）。无新发现。
- frontend/src/types/index.ts：ServerConfig/ServerFormData 补 tags。无新发现。
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers（成功才置 true，失败/无 token 置 false）——防 shouldClearTagFilter 在数据未加载时误清 URL tag。正确。
- frontend/src/components/ServerForm.tsx：TagInput 接入 + 建议（getServerTagOptions(allServers)）+ 初始 normalizeTags。无新发现。
- frontend/src/components/ServerCard.tsx：标签展示（hub-tag）。无新发现。
- frontend/src/components/JSONImportForm.tsx：预览展示 tags。无新发现。
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（tagKey 归一）、tabCounts 联动、tagOptions（status 过滤后集合，对齐 origin 用 typeFilteredServers 的桌面适配）、shouldClearTagFilter 自动清除、后端/客户端双路径透传 tagFilter、effect 依赖齐全；页码越界由既有 safePage 钳制兜底。无新发现。
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 提前分支）；带 tone 的 Stat 均为数值型 stats，字符串 value（'—'/formatTokens）无 tone 不受影响。无新发现。
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 16df861 逐字对齐。无新发现。
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4（8758fb4 parity）。无新发现。
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags + searchPlaceholder 六语言齐全，键完整。无新发现。
- servers.json：与 origin addaed3 提交版本逐字节一致（diff 空），JSON 合法（dict）。无新发现。
- 版本四源（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）+ 两 lockfile：均 26.11.16 一致。无新发现。
- doc/upgrade/26.11.16.md：与 AGENTS.md 第三十一轮记录一致。无新发现。
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、台账更新（新增 8 项裁定）。无新发现。
- src-tauri/src/services/rmcp_bridge.rs：本轮无改动（diff 为空）；cargo check 通过证明所有 ServerConfig 构造点已补 tags。无新发现。

验证（本轮实跑）：cargo check 0 错；cargo test --lib 469 passed（--test-threads=4）；tsc --noEmit 0 错；vitest serverTags/serverFilters/serverTagsImport 32 passed。

新发现：
- [L] frontend/src/utils/jsonImport.ts:188 `config.tags != null` 与 origin 3edd3ba 的 `config.tags !== undefined` 存在细微偏差：导入 JSON 中显式 `"tags": null` 时桌面端静默忽略，origin 会报「"tags" must be an array of strings」issue。建议改为 `!== undefined` 以完全对齐 origin 的校验反馈语义（纯一致性，无功能风险）。

## Round 158（全量复核，全新上下文）

逐文件结论（全部来自本轮实际读取 diff/全文 + origin 对照 + 定向测试实跑）：

Rust：
- db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION 42 + 分发表注册；测试覆盖直升/幂等重跑/列数据保留。✅
- models/server.rs：tags 字段（skip_serializing_if None）、normalize_tags（trim/空白折叠/大小写去重/UTF-16 ≤64/空→None）与 origin normalizeServerTags 语义一致；serde 往返测试通过。✅
- services/server_service.rs：7 处 SELECT 补 tags、create/update 写 tags_normalized_json（规范化结果同时供 FTS 文本，单一事实源）、like_search 加 tags LIKE（第三 bind 对齐）、map_row 防御性读（坏 JSON 告警降级为 untagged，不炸整表）。✅
- services/fts_service.rs：Servers 白名单补 tags 列，修复 rebuild_all 抹掉标签的索引漂移（Round 10 发现的修复仍在位）。✅
- services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐（nullable→type 数组、example/default/enum 不改写、非对象透传），新增 128 层深度帽（origin JS RangeError 可捕获，Rust 栈溢出 abort，属合理加固）；normalize_spec_nullable 覆盖 schema 键/schemas/definitions 注册表、跳过 example 族。测试 44 passed。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，与 origin serverConfigPersistence 宽松语义一致，注释已说明与前端严格导入的差异）。✅
- services/rag/service.rs：builtin_server_info 补 tags: None（编译完整性）。✅
- commands/servers.rs：search_servers 新增 tag 参数（唯一调用方 tauriClient 已同步）、server_matches_tag 大小写不敏感精确匹配、hay 含 tags、to_connection_relevant 剥离 tags（与 origin comparable() 剥 tags 一致）。tag_filter 测试 3 passed。✅
- commands/config.rs：copy/export 两处 JSON 补 tags 字段。✅
- mcp/openapi_transport.rs：connect 时 spec 预规范化（normalize_spec_nullable）+ list_tools 输出前 from_openapi_schema（shadowed 变量确认实际传入 Tool.input_schema），广告与调用时校验一致。✅

前端：
- utils/serverTags.ts：与 origin 3edd3ba 逐行一致（仅多镜像注释头）。✅
- components/ui/TagInput.tsx：与 origin 逐行一致（Enter/逗号/IME 229/Backspace/datalist/maxLength）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，与 origin 一致。✅
- utils/serverFormPayload.ts：buildServerPayload tags: normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：tags 校验（非数组/非字符串拒绝、超长拒绝、空数组不写入）；`!= null` vs origin `!== undefined` 的细微偏差为上轮已记录项，本轮维持 [L] 不升级。✅
- utils/tauriClient.ts：servers/search 映射补 tag（默认 ''），Rust 签名兼容。✅
- types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers 生命周期（加载成功置 true、无 token 重置 false）与 origin 一致。✅
- components/ServerForm.tsx：TagInput 集成 + 建议（getServerTagOptions(allServers)）+ 初始 tags 规范化。✅
- components/ServerCard.tsx：标签展示（hub-tag），与 origin 一致。✅
- components/JSONImportForm.tsx：预览展示 tags，与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化（tagKey 规范化）、tabCounts 联动、tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tag；桌面用 typeFilteredServers 替代 origin 的 allServers 属合理适配（type 过滤联动）。✅
- pages/Dashboard.tsx / ActivityPage.tsx：零值中性色（value===0 → var(--hub-ink)），与 origin 3ca8eb0 逐行对齐。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 8758fb4/16df861 一致。✅
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅

数据/版本/文档：
- servers.json：JSON 合法；与 origin addaed3 版本 json.tool 规范化后 diff 为 0 行（内容一致）。✅
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两 lockfile 同步。✅
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 不镜像 + 重启提示）。✅
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510 等、第三十/三十一轮条目齐全。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键全语言齐备，searchPlaceholder 更新。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed、openapi_schema 44 passed、tag_filter 3 passed。

新发现：全量审查无新发现（上轮 [L] jsonImport `!= null` vs `!== undefined` 偏差维持原判，无升级）。

## Round 159（2026-11-23，全新上下文全量复核）

Rust（10 文件，逐 hunk 实读）：
- db/migration.rs：TARGET_VERSION 41→42；migrate_v42 pragma 幂等守卫 + ALTER ADD COLUMN tags TEXT；v42 测试覆盖 NULL 直插/JSON 读写/回退版本重跑 skip 分支。✅
- models/server.rs：ServerConfig.tags（serde default/skip_serializing_if None，往返不吐 "tags" 键）；normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64/空→None，与 origin normalizeServerTags 语义对齐；4 个单测。✅
- services/server_service.rs：7 处 SELECT 补 tags 列；like_search 加 COALESCE(tags,'[]') LIKE 第三 bind；server_fts_text 拼接规范化 tags（与列写入同源 tags_normalized_json）；create/update INSERT/UPDATE 列序与 bind 序一致（tags 在 oauth 后 enabled 前）；map_row 防御读（坏 JSON warn→untagged，不炸整表）。✅
- services/fts_service.rs：Servers text_columns 加 tags——修复 rebuild_all 抹掉标签的索引不一致（Round 10 发现），写路径/重建路径 token 一致。✅
- services/openapi_schema.rs：from_openapi_schema（nullable:true+string type→[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 不改写）与 origin 6f9b1ca fromOpenApiSchema 逐语义对齐；normalize_spec_nullable（schema/schemas/definitions 入口 + example/examples/default/enum/const 跳过）；双 128 深度帽防原生栈溢出（origin JS RangeError 可捕获，Rust abort 不可，加帽合理）；深度帽测试验证链完整存活+帽内未转换。✅
- services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+warn，DB 不变式由 create() 兜底），设计取舍有注释说明。✅
- services/rmcp_bridge.rs：无 tags 相关改动面（本轮 diff 无 hunk，确认无需改）。✅
- mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化（call-time jsonschema 校验与 list_tools 广告一致）；list_tools input_schema 再过 from_openapi_schema（镜像 origin #1482 客户端侧）。✅
- commands/servers.rs：search_servers 新增 tag 参数（tauriClient 映射 tag）；server_matches_tag 空键全匹配/大小写不敏感精确/无标签不匹配；hay 含 tags；tag 过滤在 total 计数前；to_connection_relevant 剥离 tags（origin comparable() 去 tags 对齐）；3 个 tag_filter 测试。✅
- commands/config.rs：get_server_config_for_copy/export_settings 输出 tags（origin settingsSync/serverConfigPresenter 含 tags 对齐）。✅
- rag/service.rs：builtin_server_info 补 tags: None（结构体新字段全构造点覆盖）。✅

前端（16 文件）：
- utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，haystack 含 tags，与 origin 一致。✅
- utils/serverFormPayload.ts：config.tags = normalizeTags(formData.tags)，与 origin 一致。✅
- utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝、空数组不写入；`!= null` 比 origin `!== undefined` 多容忍显式 null（延续上轮 [L] 原判，属桌面端有意放宽）。✅
- utils/tauriClient.ts：servers/search 映射补 tag。✅
- types/index.ts：ServerConfig/ServerFormData 补 tags。✅
- ui/TagInput.tsx（新）：与 origin 逐行一致（Enter/逗号提交、IME isComposing/keyCode 229、Backspace 删尾、datalist、maxLength=64、onBlur commit）。✅
- ServerForm.tsx：TagInput 集成 + getServerTagOptions(allServers) 建议 + 初始 normalizeTags。✅
- ServerCard.tsx：hub-tag 标签展示（CSS 类 index.css 已有）。✅
- JSONImportForm.tsx：预览 tags。✅
- contexts/ServerContext.tsx：hasLoadedServers（成功置 true/无 token 重置 false），与 origin 一致。✅
- pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts/tagOptions/shouldClearTagFilter 自动清除、后端搜索透传 tagFilter（tagKey 规范化后小写，server_matches_tag 双侧 lowercase 兼容）；typeFilteredServers 替代 origin allServers 属 typeFilter 联动的合理适配。✅
- Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 逐行对齐（Stat value 为 number 的调用点均命中；'—'/字符串值无 tone 不受影响）。✅
- ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24（8758fb4+16df861 合并镜像）。✅
- ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4。✅

数据/版本/文档：
- servers.json：JSON 合法（389 服务器，387 带 tags）；与 origin addaed3 版逐字节内容一致（python 对象比较 equal）。✅
- 版本四源 26.11.16（package.json/frontend/package.json/Cargo.toml/tauri.conf.json）+ 两 lockfile 同步。✅
- doc/upgrade/26.11.16.md：第三十一轮 2 镜像 + 3 不镜像 + 重启提示，与 AGENTS.md 条目一致。✅
- AGENTS.md §4.4：基线 addaed3、台账追加 #1508/#1513/#1510、第三十/三十一轮条目完整。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐备 + searchPlaceholder 更新。✅

验证（本轮实跑）：vitest serverTags/serverFilters/serverTagsImport 32 passed；cargo test --lib tag 9 passed（含 v42 迁移、normalize、tag_filter）。

新发现：全量审查无新发现。

## Round 160（2026-11-23，全新上下文全量复核）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma 守卫）+ TARGET_VERSION 42 + 新测试（含 rewind 重跑验证 skip 分支）；fresh-DB 基础 schema 无 tags 列、由 v42 补齐，测试通过。✅
- src-tauri/src/models/server.rs：tags 字段 skip_serializing_if=Option::is_none（serde 往返不污染导出）；normalize_tags trim/空白折叠/大小写去重/UTF-16 ≤64（与 origin String.length 语义对齐）/空→None；4 个单测通过。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags、like_search 第三 bind、create/update 写 tags_normalized_json（规范化结果同供 FTS 文本与列，单一事实源）、create/update 返回 get_by_name 重读（规范化后值回传前端）；map_row 防御性读（坏 JSON 告警降级 untagged，不炸整表）。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags；rebuild 读原始 JSON 数组，分词器剥括号/引号后与写路径空格拼接 token 一致，rebuild 不再抹标签。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema 与 origin 6f9b1ca 逐语义对齐（nullable 恒剥离、string type→[T,"null"]/["null"]、递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf、example/default/enum 不改写）；双深度帽 128（serde_json 解析限 128，实际不可达，纯防栈溢出）；normalize_spec_nullable 跳过 example/examples/default/enum/const 键；44 测试通过（含深嵌套不 abort）。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化；非法整表丢弃+告警（lenient 设计，注释已说明与前端 JSON 导入的差异）；create() 二次规范化兜底。✅
- src-tauri/src/mcp/openapi_transport.rs：fetch_spec 后 normalize_spec_nullable 预规范化 + list_tools 输入 schema 再过 from_openapi_schema（双重规范化幂等，nullable 已剥离时无副作用）。✅
- src-tauri/src/commands/servers.rs：server_matches_tag（空键全匹配/大小写不敏感精确/untagged 不匹配）；search_servers tag 参数在分页前过滤、hay 含 tags；to_connection_relevant strip 列表加 tags（origin 用 pick 列表不含 tags，等价）；3 个 tag_filter 测试通过。✅
- src-tauri/src/commands/config.rs：copy/export 两处 json! 加 "tags": server.tags（None→null，与 origin 导出形态一致）。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags: None（编译必需，一行）。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 逐行一致（仅加镜像注释）。✅
- frontend/src/components/ui/TagInput.tsx（新）：与 origin 逐行一致（diff 仅注释行）；IME isComposing/keyCode 229、Enter/逗号提交、Backspace 删尾、datalist、maxLength 64。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数，tag 先于 search 过滤，haystack 含 tags；与 origin 一致。✅
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 加 tags: normalizeTags(formData.tags)；与 origin tags hunk 一致（其余差异为桌面既有分叉）。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串拒绝、超长拒绝（normalize 后检查，正确）、空列表不写；与 origin 一致。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射加 tag: b?.tag ?? ''。✅
- frontend/src/types/index.ts：ServerConfig.tags / ServerFormData.tags。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 状态（成功加载 true、清空 false），暴露给 context；与 origin hunk 一致。✅
- frontend/src/components/ServerForm.tsx：TagInput 集成 + allServers 建议列表 + 初始 normalizeTags；与 origin hunk 一致。✅
- frontend/src/components/ServerCard.tsx：标签展示 hub-tag；与 origin hunk 一致。✅
- frontend/src/components/JSONImportForm.tsx：预览 tags 行；与 origin hunk 一致。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）、tabCounts 联动、tagOptions（visible+selected 兜底）、失效自动清除、后端搜索透传 tag、client 路径 selectServerPage 传 tag；与 origin 逐 hunk 对齐（typeFilteredServers 替代 allServers 为桌面既有分叉）。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值中性色，与 origin 3ca8eb0 一致。✅
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + w-max min-w-24，与 origin 16df861 一致；ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，与 origin 8758fb4 一致。✅
- servers.json：JSON 合法，389 条目与 origin addaed3 版本逐条深度相等（a==b true）。✅
- 版本四源：package.json / frontend/package.json / Cargo.toml / tauri.conf.json 均 26.11.16，两 lockfile + Cargo.lock 同步。✅
- locales 六语言：tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键齐全，searchPlaceholder 均更新。✅
- doc/upgrade/26.11.16.md：内容与实际改动一致（2 镜像 + 3 评估 + 重启说明）。✅
- AGENTS.md §4.4：基线 addaed3、版本 26.11.16、第三十/三十一轮记录与台账追加，与改动面一致。✅
- README.md：功能描述更新（智能路由/决策/本地模型），与代码现状相符。

验证：cargo test --lib tag_/v42/openapi_schema 共 53 测试通过；vitest serverTags/serverFilters/serverTagsImport 32 测试通过。

新发现：全量审查无新发现。

## Round 161（2026-11-23，全新上下文全量复核）

逐文件结论：
- src-tauri/src/db/migration.rs：v42 幂等 ALTER（pragma_table_info 守卫）+ TARGET_VERSION=42 + 测试含 rewind 重跑验证 skip 分支；fresh DB 由 v42 补 tags 列。✅
- src-tauri/src/models/server.rs：tags 字段 skip_serializing_if=Option::is_none（serde 往返干净）；normalize_tags trim/空白折叠/大小写去重/encode_utf16 ≤64（对齐 origin String.length）/空→None；4 单测覆盖。✅
- src-tauri/src/services/server_service.rs：7 处 SELECT 补 tags；like_search 第三 bind（COALESCE(tags,'[]')）；create/update 经 tags_normalized_json（规范化结果同供 FTS 文本与列写入，单一事实源）；map_row 坏 JSON 告警降级 untagged 不炸整表；测试 fixture 补 tags:None。✅
- src-tauri/src/services/fts_service.rs：Servers text_columns 加 tags；rebuild 分词剥 JSON 括号/引号后与写路径空格拼接 token 一致，rebuild 不再抹标签。✅
- src-tauri/src/services/openapi_schema.rs：from_openapi_schema（nullable→type:[T,"null"]/["null"]，递归 properties/items/additionalProperties/not/allOf/anyOf/oneOf，example/default/enum 数据不改写）+ normalize_spec_nullable（schema/schemas/definitions 节点定向转换，example/examples/default/enum/const 跳过）+ 双 128 深度帽（防原生栈溢出 abort）；测试含深嵌套边界。✅
- src-tauri/src/services/settings_import.rs：RawServerConfig.tags + 导入规范化（非法整表丢弃+告警，DB 不变式由 create() 再兜底）；与前端 JSON 导入（拒绝该 server）策略差异已在注释说明，属有意设计。✅
- src-tauri/src/mcp/openapi_transport.rs：connect 时 fetch_spec 后 normalize_spec_nullable 预规范化（call-time jsonschema 校验与 list_tools 广告一致）；list_tools 输出前 from_openapi_schema 规范化。✅
- src-tauri/src/rag/service.rs：builtin_server_info 补 tags:None（新字段编译完整性）。✅
- src-tauri/src/commands/servers.rs：search_servers 新增 tag 参数（分页前过滤）；server_matches_tag 空 key 全匹配/大小写不敏感精确/untagged 不匹配；token 计数 hay 含 tags；to_connection_relevant 剥离 tags（编辑标签不触发重连，对齐 origin comparable()）；3 个 tag_filter 单测。✅
- src-tauri/src/commands/config.rs：get_server_config_for_copy 与 export_settings 均输出 tags（copy/export 往返含标签）。✅
- frontend/src/utils/serverTags.ts（新）：与 origin 3edd3ba 版逐行一致（SERVER_TAG_MAX_LENGTH/normalizeTag/tagKey/getServerTagList/normalizeTags/serverHasTag/getServerTagOptions/buildTagFilterOptions/isTagCommitKey/shouldClearTagFilter）。✅
- frontend/src/utils/serverFilters.ts：filterServers/selectServerPage 加 tag 参数；tag 过滤先于 search haystack；haystack 含 tags。✅
- frontend/src/utils/serverFormPayload.ts：buildServerPayload 写 normalizeTags(formData.tags)（空数组→Rust 端归一为 NULL）。✅
- frontend/src/utils/jsonImport.ts：KNOWN_KEYS 加 tags；非数组/非字符串元素拒绝该 server；超长（JS length=UTF-16，与 Rust 一致）拒绝；空数组不写 tags。✅
- frontend/src/utils/tauriClient.ts：servers/search 映射补 tag 透传（默认 ''）；REST 路径经 fetchInterceptor→mapRestToCommand，无独立 Rust HTTP 路由需改。✅
- frontend/src/types/index.ts：ServerConfig.tags?: string[]、ServerFormData.tags?: string[]。✅
- frontend/src/components/ui/TagInput.tsx（新）：Enter/逗号提交（IME isComposing/keyCode 229 防抖）、Backspace 删尾、onBlur 提交、datalist 建议（过滤已选）、maxLength=64；与 origin 同构。✅
- frontend/src/components/ServerForm.tsx：tags 初始化 normalizeTags(initialData?.config?.tags)（非数组安全）；TagInput 接入 + 建议来自 getServerTagOptions(allServers)。✅
- frontend/src/components/ServerCard.tsx：getServerTagList 防御读 + hub-tag 展示。✅
- frontend/src/components/JSONImportForm.tsx：预览展示 tags（normalizeImportedServers 后必为合法数组）。✅
- frontend/src/contexts/ServerContext.tsx：hasLoadedServers 仅成功加载置 true、登出重置 false；shouldClearTagFilter 依赖它避免加载失败误清 URL tag。✅
- frontend/src/pages/ServersPage.tsx：?tag= URL 持久化（replace）；tabCounts/tagOptions/allTagOptions memo 依赖正确；后端/客户端双路径均透传 tag；safePage 钳制防越界页；tag 失效自动清除 effect。✅
- frontend/src/pages/Dashboard.tsx / ActivityPage.tsx：零值计数中性色（value===0 → var(--hub-ink)），对齐 origin 3ca8eb0。✅
- frontend/src/components/ui/LanguageSwitch.tsx：hub-icon-btn + h-4 w-4 + 下拉 w-max min-w-24，与 origin 16df861 逐类名一致。✅
- frontend/src/components/ui/ThemeSwitch.tsx：hub-icon-btn + h-4 w-4，对齐 origin 8758fb4。✅
- locales/*.json（6 语言）：server.tags/tagsPlaceholder/removeTag/tagFilter/allTags 五键全语言齐备；searchPlaceholder 更新一致。✅
- servers.json：合法 JSON，389 键，与 origin addaed3 版逐键内容零差异。✅
- 版本四源：package.json / frontend/package.json / tauri.conf.json / Cargo.toml 均 26.11.16（lockfile 同步）。✅
- doc/upgrade/26.11.16.md：第三十一轮记录完整（2 镜像 + 3 评估 + 重启提示）。✅
- AGENTS.md §4.4：基线 addaed3、台账追加、两轮记录、验证数据齐备。✅
- 验证：新增 3 个前端测试文件 vitest 32 passed（本轮实跑）。

新发现：
- [L] 仓库根 origin_tmp_file（未跟踪，280 行）：疑似早前轮次遗留的 JSONImportForm 草稿副本，非功能代码。建议删除该遗留文件（不阻塞合入）。

除上述 1 项 [L] 遗留文件外，全量审查无新发现。
