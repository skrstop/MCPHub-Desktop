# MCPHub Desktop — 人工验证 / 冒烟清单（全量版）

> 更新日期：2026-12-26。覆盖上游同步 **T0.1～T16.9 全部任务卡**（含 B13 技能历史、验收修复八项、市场双页头修复、B14 十卡、B15/B16/B16.5 全部卡、T15.9 + T16.3 插件市场）与**用户直接指令任务**（U1 冒烟清单本体、模型总开关/资源占用/分块策略）中「单测无法覆盖、需真机/GUI/外网验证」的项目；**2026-12-26 追加 GraphRAG（RexUniNLU 知识图谱）区块 G1-G6**。
> 每项含：操作步骤 → 预期结果。全部通过后，本次上游同步即可收口。
> 建议顺序：先「环境准备」，再按区块依次执行；标注 🔴 的为高风险/必做项。
> 历史批次（B0–B13）的详细步骤全部保留；新增批次（B14 起）追加在对应区块尾部。
> **核查结卡、无冒烟项**：T15.5（rmcp-openapi crate 内部）、T15.10（桌面无 TTL 轮询面）、T16.5/T16.7/T16.8/T16.9 主路径由单测覆盖（§17 仅列界面可达抽查）。

---

## 0. 环境准备

- [ ] `npm run tauri dev` 正常启动（前端 148 files / 2847 tests、Rust 864 passed 已全绿，此处只验真机起得来）
- [ ] 准备测试上游：
  - 1 个 stdio 服务器（如 npx 型）
  - 1 个 streamable-http 服务器
  - 1 个会返回 401/403 的远程服务器（验 T3.1 回退）
  - 1 个真实慢工具上游（sleep ≥5s，验 T3.3 code-mode 超时）
  - 1 个 2026 协议、会回 `input_required` elicitation 的上游（验 T3.13，可选）
  - 1 个 GraphQL 端点（如 `https://countries.trevorblades.com/graphql`，验 T8.x）
  - 1 个支持 skills 扩展的 streamable-http 上游（验 T11.4 proxySkills）
- [ ] 准备测试账号：1 个 admin + 1 个普通用户；1 个用户组
- [ ] 外网可用（市场/HostedMarket/registry 相关项需要）
- [ ] **系统代理关闭或加 no_proxy**（Clash 127.0.0.1:7890 常开会截胡本地请求——T14.3 实施插曲判例）

---

## 1. 传输层与连接（T0.1 / T3.1 / T9.2 / T10.1 / T11.2 / T11.4）

### 1.1 rmcp 3.13 基础连通（T0.1）🔴
- [ ] stdio 服务器：connect → tools/list → tools/call 全链路成功
- [ ] streamable-http 服务器：同上
- [ ] OAuth 服务器：授权流程、token 刷新正常（行为回归点 a–d）

### 1.2 Auto 协议回退 legacy（T3.1）
- [ ] 连一个 **401/403** 远程服务器：**无** legacy 回退，app_log 恰好一条 `connect failed`
- [ ] 连一个 transport 立即失败的服务器：一条 info 回退日志 + legacy 结果正常返回

### 1.3 on-demand 子进程自退出重建（T9.2）🔴
- [ ] 启用一个 on-demand（startOnDemand）stdio 服务器 → 触发冷启动
- [ ] `kill -9 <子进程pid>` → 再调一次工具
- [ ] 预期：调用**成功**（自动冷启动新进程），日志出现 `[on-demand] '<name>' child exited on its own; entry removed`

### 1.4 依赖升级后连通抽检（T10.1）🔴
- [ ] stdio + streamable-http 各 1 台：connect → tools/list → tools/call（gix/lancedb/tauri 升级后）

### 1.5 always-on stdio 自愈恢复（T11.2）🔴
- [ ] 启用一个**非** on-demand 的 stdio 服务器（如 `npx @modelcontextprotocol/server-everything`）→ connected
- [ ] `kill -9 <子进程pid>` → 服务器变 disconnected，ServerCard 出现 "Reconnecting…/Retry at" 徽标
- [ ] 预期：数秒～数十秒内（退避 10s 起步、等值抖动）自动重连回 connected，徽标消失
- [ ] 连续 kill 多次：重试间隔按 10s→20s→40s→…→5min 封顶递增（无次数上限，直到 disabled）
- [ ] 恢复期间 disable 该服务器 → 不再重试；重新 enable → 手动 connect 成功后徽标清零
- [ ] 从未连上过的 stdio（启动即失败，如 command 不存在）→ **不**出现恢复重试循环

### 1.6 直连路由代理上游 Skills（T11.4）🔴
- [ ] 准备一台**支持 skills 扩展**的 streamable-http 上游服务器（proxySkills 默认开）
- [ ] 直连路由 `/mcp/<server>`：支持 skills 的客户端发 `skills/list` → 返回**上游**技能（非本地技能库）
- [ ] `skills/get` 返回 manifest；`resources/read` 读 SKILL.md → 内容与 manifest digest/size 一致
- [ ] 篡改上游文件后再读 → -32603 "Upstream Skill file integrity check failed"
- [ ] 关闭 proxySkills 开关（Runtime 区）→ 直连路由 skills/list 回落本地目录（或不可用）
- [ ] 组路由 `/mcp/$smart/...` 与组名路由 **不**触发代理（仅单服务器直连路由）
- [ ] stdio / sse 服务器直连路由不广告、不代理 skills

---

## 2. 智能路由 / $smart（T3.2 / T3.3 / T3.5 / T3.11 / T3.12）

### 2.0 路由守卫与无权限提示页（T3.5）
- [ ] 用**无 servers 域权限**的普通用户登录 → 直接访问 `/servers` → 显示落地提示页（`common.noAccess` 标题 + `common.noAccessHint` 说明 + 「返回仪表盘」回链），**不再静默跳转**
- [ ] 7 个受守卫路由逐一验证：`/servers /groups /prompts /resources /market /rag /decision`——无权限均见提示页；有权限（admin 或持对应域点）均正常进入
- [ ] 守卫判定与侧栏菜单显隐**同源**：菜单里看不到的域，直接输 URL 也进不去；菜单可见的域，URL 直达正常
- [ ] 未登录（user == null）访问受守卫路由 → 提示页/登录引导（fail-closed，不白屏）

### 2.1 $smart initialize 提示（T3.2）
- [ ] 连接 `/mcp/$smart` → initialize 响应 instructions 含「使用时机」提示文案

### 2.2 code-mode 超时（T3.3）🔴
- [ ] 启用 Code Mode + 指向真实慢工具（sleep ≥5s）
- [ ] 脚本 `await tools.call('slow', {}, { timeoutMs: 200 })` → 捕获 `name === 'tool_timeout'` 的 Error 后脚本继续执行并正常返回
- [ ] 预算耗尽时错误文案为 "was not called"

### 2.3 $smart 搜索过滤（T3.11）
- [ ] 搜索结果只含可见工具；隐藏/策略拒绝工具不出现
- [ ] 别名/标签命中正常

### 2.4 工具级标签（T3.12 + T11.5 + T12.1 + 验收修复④）
- [ ] ToolCard 标签编辑：**输入即保存**（Enter/逗号/失焦 commit，无独立保存按钮）；保存失败回滚显示
- [ ] 关闭再打开 → 标签回显（验收修复④回归点）
- [ ] 继承自服务器的标签 chip 为**虚线边框** + `tool.inheritedFromServer` 角标在**后缀**（T12.1）
- [ ] 输入区宽度受限（180–280px）不撑破卡片（T12.1）
- [ ] API 导入/部分重嵌/模板/导入路径的标签继承角标正确（T11.5）

---

## 3. 安全与审计（T0.3 / T1.8 / T2.1 / T2.3 / T3.8 / T1.x 校验族）

### 3.1 分组投递门控（T1.8）
- [ ] 无组授权的 bearer key 调组路由 → 403；授权后放行

### 3.2 受众绑定（T2.1）🔴
- [ ] OAuth token 带 resource 受众 → 组路由接受；无受众/错误受众 token → 拒绝
- [ ] 迁移 v59 落库（schema_version=59+）

### 3.3 登录留痕（T2.3）
- [ ] 登录成功/失败 → app_log 各一条（含 actor）

### 3.4 输入校验族（T1.1–T1.7）
- [ ] **T1.1 coerce_query_args**：query 参数字符串/数字/布尔混型 → 正确归一
- [ ] **T1.2 daysOld**：清理设置 daysOld 非法值（0/负数/超大/非数字）→ 前后端双层拒绝
- [ ] **T1.3 jsonBodyLimit**：`'abc'/'10 mega'/'-5mb'/'1e3'/超长数字` → 回退默认值 + warn 日志（非 panic/非 usize::MAX）
- [ ] **T1.4 密码特殊字符**：含空格/引号/emoji 密码前后端一致接受
- [ ] **T1.5 bearer key name**：非法名（空/超长/特殊字符）→ 校验拒绝
- [ ] **T1.6 jsonImport SHARED_KEYS**：导入 JSON 14 个共享键逐个落位
- [ ] **T1.7 防枚举 + canManageGroup**：登录失败提示不区分「用户不存在/密码错」；非组管理员不可改组

### 3.5 settings 秘密脱敏（T2.2）
- [ ] `get_settings` 返回中 apiKey/token 类字段为 REDACTED 占位；保存回写不丢真值

### 3.6 凭据槽位 prefix（T0.3）
- [ ] 服务器表单 Access 区凭据槽位卡（非 stdio 且 target≠url）出现 **prefix 输入框**（≤64 字符，mono 字体，带 `credentials.prefixHint` 悬浮提示）
- [ ] stdio 服务器或 target=url 槽位**不显示** prefix 输入
- [ ] 填 prefix 后切换 target 为 url → prefix 被清空
- [ ] 发送格式预览：prefix 拼接效果正确展示（如 `Bearer <token>` 形态）
- [ ] 非法 prefix（含空格/特殊字符，不符槽位前缀规则）→ 保存被拒，报 `server.validationCredentialSlotPrefixInvalid` 文案
- [ ] 合法 prefix 保存 → 重新编辑回显；实际调用时 headers 槽位值带 prefix（仅 headers 槽携带，env/args 槽不携带）
- [ ] CredentialsSection 设置页：已配 prefix 的槽位显示 `prefixApplied` 提示 Fragment

### 3.7 CLI/入口 arguments 校验（T3.8）
- [ ] REST `call_server_tool`/`call_group_tool` 传 `arguments: "abc"` / `[1,2]` / `42` → **400 拒绝**（非对象）；缺 arguments 或 `null` → 补 `{}` 正常调用
- [ ] Tauri `call_tool` 命令同样拒绝非对象 arguments
- [ ] DynamicForm JSON 模式输入含 >2^53 整数字面量（如 `9007199254740993`）→ 输入即出现**黄字警告条**（amber，不阻断提交）；负大数（abs 超阈值）同样告警；`1e3` 科学计数法命中；改小后警告消失

---

## 4. admin MCP（T5.2 / T5.3 / 验收修复③）

### 4.1 /mcp-admin 端点（T5.1 / T5.2）— 四条 curl 重放
- [ ] 开 adminMcp.enabled 后 curl initialize（serverInfo=mcphub-admin、无 Mcp-Session-Id）
- [ ] GET/DELETE /mcp-admin → 405；enabled=false → 404；scoped key → 401
- [ ] tools/list 只含权限内工具；app_log 留痕

### 4.2 admin 前端 UI（T5.3 / T5.4）
- [ ] 设置页 AdminMcpSection 开关联动保存/端点复制/skipAuth 警示显隐
- [ ] Dashboard「查看工具」按钮打开弹窗（27 工具卡+徽章）
- [ ] 内置卡 tools tab admin_* 带「管理」徽章

### 4.3 admin 工具目录 i18n（验收修复③）
- [ ] 语言切 zh → admin 工具弹窗内工具描述为中文；切回 en → 英文原文
- [ ] 未知工具名回退英文（不出现空描述）

---

## 5. 市场 / HostedMarket（T3.6 / T6.1–T6.3 / T11.1 / T11.7 / T13.1 / T13.2 / 双页头修复）

### 5.1 本地市场出卡（T3.6 + T11.1 + T13.1，需外网）
- [ ] 市场页可搜索到：Schedurly / Taskade / Revenue Scout / Eventtia / A7s Analytics / **Improvado / TestMu Embody / AlphaOSINT**（T11.1/T13.1）
- [ ] 目录总数 = 401（含 getyoutubetranscript / faxforagents / health-vietnam）

### 5.2 HostedMarket（T6.1 / T6.2 / T6.3，需外网）
- [ ] 三 tab 显隐与默认 local；hosted 搜索/分类/transport/分页
- [ ] 卡片进详情（?entry=）；readme 渲染与安装弹窗；离线 registry.fetchError
- [ ] invoke categories/detail（bad author 报 Invalid Registry server identity）

### 5.3 市场安装设置保留（T11.7）
- [ ] 从市场安装 HTTP 服务器时修改 transport/URL 等安装设置 → 重新选择安装方式后已改设置保留
- [ ] 目录默认值非法时被校验拦截

### 5.4 MCPRouter 云市场移除（T13.2）
- [ ] 设置页**无** MCPRouter 分区
- [ ] 市场页 hosted/registry 两 tab 正常（工具/参数 tab 文案走 registry.*）
- [ ] `/cloud` 访问重定向到 `/market`

### 5.5 市场双页头修复（2026-12-19）
- [ ] 市场页只有**一个**页头（外层 h1 + 3 tab 含 MCPHub Registry）；LegacyMarket 自带页头/内部 2 tab 不再叠加
- [ ] 点进 serverName 详情 → 详情页有独立页头（embedded=false 路径）

---

## 6. 技能（T3.7 / T4.5 / 验收修复①⑤⑥）

### 6.1 技能 zip 导入（T3.7 + 验收修复⑤）
- [ ] SkillsPage ImportDialog 选 .zip 文件 → chip 显示、未选时禁用
- [ ] 文件选择对话框过滤器文案为 "zip files"（非 "Zip archive"）；界面按钮文案「zip 文件」（非「Zip 压缩包」）
- [ ] 导入成功刷新列表；坏 zip → 红条直显 Rust 错误消息

### 6.2 发布即授权（T4.5）
- [ ] 私有技能发布到分组 → 组路由 skill_list 对组内成员**可见**
- [ ] 发布表单出现黄条警示 → 保存后警示消失

### 6.3 同名导入三选（验收修复⑥ + T14.3）
- [ ] **zip 归档导入**与现有同名技能 → 弹三选（覆盖现有 / 新增 / 取消），**不再静默覆盖**
- [ ] scan 目录导入同名 → 同样三选
- [ ] 不同名直接导入不弹窗

### 6.4 批量安装与批量发布（验收修复①）
- [ ] 技能列表勾选多个 → 批量操作出现「批量安装技能」（非「导出到 Agent」）
- [ ] 批量发布范围段：global 勾选 + 分组多选；空选跳过发布；执行后 toast 报成功/失败数
- [ ] 批量发布后技能 sharing 生效（global → public，组 → group）

---

## 7. 用户组（T4.1 / T4.2 / T4.3 / T4.4）

- [ ] Users 页出现「用户 / 用户组」双 tab（`?tab=groups` URL 同步）
- [ ] 建组 → 改名 → 删组生效；日志页 app_log 出现 `[user_group] create/update/delete ... by <actor>` 各一条
- [ ] 成员弹窗全量保存
- [ ] 编辑用户表单多选组并保存后回显
- [ ] ServerForm 分享区出现用户组多选，候选 = 一等组名
- [ ] 老库迁移：启动一次后 sqlite 查询 `user_groups` 表存在；老 `users.user_groups` 出现过的组名都已迁入

---

## 7.5 品牌与外观（T11.6）

- [ ] **品牌 logo（T11.6）**：设置页上传自定义 logo（PNG 16–1024px ≤512KB）→ 侧边栏与登录页立即换新图标；上传 favicon（PNG/ICO 16–512px ≤256KB）→ 浏览器标签图标更新；删除后恢复默认
- [ ] 超限文件（尺寸/大小超限）被拒且有文案

---

## 8. GraphQL（T8.1–T8.3 + 验收修复⑦）🔴

### 8.1 表单与校验（T8.2 + 验收修复⑦）
- [ ] 新建服务器 → 类型选 GraphQL → 三页签（connection/auth/access，**无 runtime**）；**切换到 graphql 不再报 "Rendered fewer hooks than expected" 崩溃**（验收修复⑦回归点）
- [ ] 7 条校验逐条触发（空 endpoint / 文件源缺 root / 缺 schemaPath / 缺 schema / 零操作 / 操作缺 path / 操作缺 document），focus 跳转正确
- [ ] 保存后重新编辑 → 表单回填与保存内容一致
- [ ] JSON 导入 graphql 配置：
  - 缺 `url` → 报 issue `"graphql" servers require a "url" field for the endpoint.`
  - 无显式 type 但有 graphql 块 → 正确判为 graphql（不被 url 分支抢先判成 sse）
  - 显式 `"type": "graphql"` → 正确解析

### 8.2 徽标与片段（T8.3）
- [ ] ServerCard / Dashboard：graphql 服务器显示 GraphQL 徽标，**不显示** MCP protocolVersion 徽标
- [ ] 客户端配置片段：graphql 目标按 HTTP 形态生成（url + 工具名）

### 8.3 真机连通（T8.1）
- [ ] 用真实 GraphQL 端点（如 countries.trevorblades.com）建服务器 → connect → 工具列表 = 预定义操作 → 调用返回数据
- [ ] mutation/subscription 操作被拒；SSRF：非 admin 配私网 endpoint 被拒

---

## 9. openapi 导出 / RAG / mermaid（T9.1 / T10.1）

### 9.1 openapi spec 特殊定义名（T9.1）
- [ ] 建一个 input_schema 含 `~`/`/` 定义名的工具服务器
- [ ] `GET /api/openapi.json` → 目检定义被正确内联（非残留 `$ref`）

### 9.2 RAG 向量检索（T10.1 lancedb 15 首建）🔴
- [ ] 导入真实文档 → 建索引（lance 15 新格式首建）
- [ ] 向量检索 top-k 抽检：结果相关性正常（tokenizers 0.23.2 后必做）

### 9.3 mermaid 12 观感（T10.1）
- [ ] 打开含 mermaid 图的 RAG 文档 → 图正常渲染
- [ ] 确认 ELK 布局 / neo look 观感可接受（如需回保守：`MermaidDiagram.tsx` initialize 加 `look: 'classic', layout: 'dagre'`）

---

## 10. i18n（T0.2 / T7.2 / T7.3 / T7.4 / T11.9 / T11.10）

- [ ] **T0.2 locale 自动发现**：语言下拉出现全部 10 语（落盘 JSON 即被支持）
- [ ] 语言切换 10 语各一次 → 文案与切换前一致、无 key 裸露
### 10.1 俄语全量（T7.1 / T7.2）
- [ ] 俄语：切换出现 «Русский» 且界面全译；Splash 显示 «Загрузка…»（浏览器语言 ru 时）；托盘菜单语言设 ru 后显示俄语
- [ ] pt-BR：切换出现 Português（巴西）且界面全译
- [ ] （T7.4 复数族）技能计数在 ru/pt-BR 下复数形式正确
- [ ] 乌克兰语（T11.9）：切换出现 «Українська» 且界面全译；托盘菜单语言设 uk 后显示乌克兰语
- [ ] 阿拉伯语（T11.10）：切换出现 «العربية» 且界面全译无 key 裸露；`<html dir="rtl">` 生效（整体镜像翻转）；Splash 显示 «جارٍ التحميل…»（浏览器语言 ar 时）无 LTR 闪烁；托盘 ar 文案（托盘排版 LTR 属预期）
- [ ] （T11.10）LTR/RTL 双语各过一遍：RagPage / SkillsPage / ServersPage / GroupsPage / SettingsPage / Toast / Dialog / 错误框 / 骨架屏方向

---

## 11. 其他单点（T3.4 / T3.9 / T3.10 / T3.13）

- [ ] **stderr drain（T3.4）**：npx 型服务器安装包时，stderr 日志/下载进度持续上报不中断
- [ ] **压缩拒发（T3.9）**：开启结果压缩后，不支持的上游不被硬切字节（工具返回完整）
- [ ] **技能就地更新（T3.10）**：已装技能更新后配置/启用状态保留
- [ ] **E2E elicitation 履约（T3.13，可选）**：legacy 下游调一个会回 `input_required` elicitation 的工具 → 下游收到 `elicitation/create` 提问 → 答复后工具正常返回 Complete，全程无 re-negotiate 错误文本

---

## 12. 技能历史版本（B13：T14.1 / T14.2 / T14.3）

- [ ] **同名导入三选（T14.3）**：导入与现有同名技能 → 弹三选（覆盖现有 / 新增 / 取消）；覆盖后旧内容出现在历史列表；新增后派生名（`<名>-2`）共存且内容为导入源内容
- [ ] **历史抽屉全链（T14.3）**：技能行「历史」按钮 → 抽屉列表（号/时间/文件数/大小/restoredFrom/live 标记）→ 展开查看文件 → 「与当前版本比对」逐文件徽标三态着色（changed / missing now / added since，一致时提示）→ 「设为主版本」确认后当前内容入史、所选历史上台且内容一致 → 删除单条修订
- [ ] **历史打开文件夹（T14.3 补）**：历史列表行「打开文件夹」按钮 → 文件管理器定位 `.revisions/<dir>/<N>/` 快照目录
- [ ] **RAG 设为主版本（T14.3）**：RAG 文档历史列表「设为主版本」→ 内容切换为所选历史、向量检索命中新内容（重嵌生效）、历史记录只增（当前内容新增一条）
- [ ] **技能设置留存数（T14.2）**：技能页「技能设置」按钮 → 弹层修改留存数保存 → 设置页 skillConfig 分区显示同值；越界值（0/101/小数）被两端钳制
- [ ] **留存数上限 prune（T14.1）**：留存数设为 2 → 连续产生 3+ 次修订 → 最旧修订被自动清理，列表不超过留存数
- [ ] **删除技能连带清历史（T14.1）**：删除技能后 `.revisions/<dir>/` 一并清除；uninstall（仅卸导出）则历史保留
- [ ] **设为主版本发布状态（T14.3）**：已发布技能设为主版本后内容与所选历史一致且发布状态不变
- [ ] **设为主版本无残骸（T14.1 回归）**：设为主版本后打开技能文件夹确认无 `.replaced-live` 残留目录、技能文件清单干净

---

## 13. 验收修复八项（2026-12-19 批，除已并入上文各节者）

- [ ] **②仪表盘查看工具位置**：Dashboard「查看工具」按钮在**标题行右侧**（Wrench 图标），不在标题下方
- [ ] **⑧多用户登录预填**：开启多用户体系后首次打开登录页 → 账密**均为空**（无 admin 闪现）；单用户模式 → admin 自动补填正常
- [ ] 其余六项已并入：①→§6.4、③→§4.3、④→§2.4、⑤→§6.1、⑥→§6.3、⑦→§8.1

---

## 14. T15.1 共享 Select 全站替换（B14 首卡，2026-12-20）🔴

> 桌面 22 文件 30 处原生 `<select>` 已替换为共享 `Select` 组件（portal 下拉 + 键盘导航 + typeahead + 翻转定位）。以下逐面冒烟：

### 14.1 服务器表单（AccessSection / AuthSection / GraphQLAuthFields）
- [ ] 新建服务器 → Access 可见性下拉：点击开合、选项点击选中、选中项带 ✓
- [ ] 凭据槽位 target 下拉（env/args 与 headers/url 两形态）切换正常，url 选项仅 sse/streamable-http 出现
- [ ] Auth 区 openapi securityType / apiKeyIn / httpScheme / specSecurityType / specHttpScheme / specApiKeyIn 六个下拉全部可开合可选
- [ ] GraphQL auth 区 securityType / apiKeyIn / httpScheme 三个下拉正常
- [ ] 下拉在表单滚动容器内打开**不被裁剪**（portal 到 body）；贴近视口底部时**向上翻转**

### 14.2 设置页（SmartRoutingSection / ToolResultCompressionSection / AppearanceSection）
- [ ] 智能路由 embeddingProvider / providerPreset / encodingFormat 三个下拉正常；切 azure 后 preset 下拉消失
- [ ] 压缩策略下拉正常
- [ ] 语言下拉正常（切换后 reload 生效）

### 14.3 列表页筛选与分页（ServersPage / SkillsPage / PromptsPage / ResourcesPage / RagPage / DecisionPage / ActivityPage / HostedMarket / MarketPage）
- [ ] ServersPage 标签筛选下拉（muted 占位「All tags」灰显，选中后正常色）
- [ ] 各页 perPage 下拉（sm 尺寸 28px）改值后分页立即生效
- [ ] SkillsPage 导入来源下拉（directory/archive/github/skills-sh）切换正常
- [ ] HostedMarket transport 筛选（muted 占位）与 perPage 正常

### 14.4 键盘与可访问性
- [ ] 触发按钮聚焦后 ↑/↓ 打开并移动高亮；Home/End 跳首尾；Enter/Space 选中；Esc 关闭且**不**穿透关闭外层 Dialog；Tab 关闭菜单
- [ ] 输入字母 typeahead 跳到首字母匹配项（500ms 缓冲）
- [ ] disabled 选项跳过；全部 disabled 时导航不动
- [ ] aria：触发钮 role=combobox + aria-expanded；菜单 role=listbox；选项 role=option + aria-selected

### 14.5 分组表单与工具策略
- [ ] AddGroupForm/EditGroupForm 可见性与 skillsDelivery 下拉正常
- [ ] ToolPolicyPanel effect 下拉（deny/allow）切换正常（原手绘 svg 箭头已删）
- [ ] CapabilitySelection 注解筛选下拉正常
- [ ] DynamicForm（工具调用参数 enum 字段）下拉正常；空值 muted 占位「选择…」；校验错误时触发框红边

### 14.6 RTL（与 §10 联动）
- [ ] ar 语下各 Select 触发框/菜单方向镜像正常、不越界

---

## 15. B14 批次实施冒烟（2026-12-21：T15.6 / T15.3 / T15.4 / T15.7 / T15.8 / T15.2 + T16.6）🔴

> 本节覆盖 B14 十卡 + B15/B16 数据卡与插件市场两卡（T15.1 见 §14、T16.2 见 §16）。实施期基线：Rust 859 passed / 0 warning、前端 147 files / 2844 tests、i18n 10 语 2807 键、servers.json 404 键（最终基线见文末快速回归命令）。

### 15.1 T15.6 表单防 Chrome 自动填充
- [ ] Chrome 打开「添加用户」表单：点击用户名/密码输入框，**不弹**账密自动填充下拉
- [ ] Chrome 打开「编辑用户」表单：新密码/确认密码框不弹自动填充
- [ ] 设置 → 智能路由：dbUrl / OpenAI API Key / Azure Key / 各 model/endpoint 输入框聚焦均不弹自动填充（密码类 new-password、文本类 off）
- [ ] 技能发布：SkillsPage 发布成功后 toast 文案随操作变化——首次发布「技能已发布。」、取消发布「已取消发布。」、暂停「已暂停发布。」、恢复「已恢复发布。」、仅改范围「发布设置已保存。」（10 语抽查 en/zh）
- [ ] 技能发布面板状态徽标颜色：已发布=绿(ok)、已暂停=黄(warn)、未发布/无可用端点=灰(muted)

### 15.2 T15.3 admin get_logs server 过滤
- [ ] admin MCP 客户端（如 Claude Code + MCPHub admin token）调 `admin_get_logs` 带 `{"server": "<某服务器名>"}`：仅返回该服务器归属行，每行含 `serverName` 字段
- [ ] `{"server": ""}` → 报错拒绝（minLength 校验）；`{"server": 123}` → 报错拒绝
- [ ] 不带 server 参数：行为与之前一致（返回 Hub 进程日志，无 serverName 的行该字段为 null）
- [ ] `admin_tools_docs` / tools/list 中 get_logs 描述含「optionally filtered to one upstream server」；zh 译文含「可按单个上游服务器过滤」

### 15.3 T15.4 智能路由 roster 剔除启动失败 on-demand
- [ ] 构造一个启动必失败的 on-demand 服务器（如 command 指向不存在的可执行文件）→ 调 `smart_route_search`：描述中「Available servers」名单**不含**该服务器
- [ ] 该失败服务器仍可被 `smart_route_search` 搜索到其工具（若曾成功索引）、`smart_route_call` 仍会重试唤醒
- [ ] 正常连接的服务器与睡眠中的 on-demand 服务器**仍在**名单中

### 15.4 T15.7 日志归属（server + tool）+ 过滤
- [ ] 调用一个 stdio 服务器的工具（触发其 stderr 输出，如 npx 下载进度）→ Logs 页该行显示**服务器名 + 工具名紫色徽标**（仅一个工具运行时）
- [ ] 并发调同一服务器两个不同工具再触发 stderr → stderr 行**不显示**工具徽标（宁缺勿猜）
- [ ] Logs 页按服务器过滤生效（tauriClient source 即 serverName）
- [ ] on-demand 冷启动/失败日志行归属到**该服务器名**（而非 "on-demand"）；session-pool 隔离客户端日志归属到服务器名 + 工具名
- [ ] 旧日志行（升级前写入）正常显示，toolName 为空无徽标（migrate_v65 幂等，重启无报错）

### 15.5 T15.8 品牌上传校验
- [ ] 上传合法 PNG logo（64×64）成功；上传 8×8 / 2000×64 / 600×64（favicon）被拒且文案指明尺寸范围
- [ ] 上传截断的 PNG（删掉 IEND）被拒「malformed image」；CRC 被篡改的 PNG 被拒
- [ ] 上传 IDAT 解压尺寸与声明不符的 PNG 被拒（解压炸弹防护）
- [ ] favicon 上传 ICO：DIB 声明尺寸与目录不一致的被拒；像素总量超 16M 的被拒
- [ ] 合法 ICO（32×32 DIB）上传成功且显示 32×32

### 15.6 T15.2 code-mode 五面
- [ ] 设置 → 智能路由 → Code Mode：新增「单次脚本工具搜索上限」输入框（默认 10），与「工具调用上限」（默认 50）并列；保存后重进回填正确
- [ ] `smart_code_execute`：脚本 `await tools.budget()` 返回 `{calls, searches, elapsedMs, remainingMs}` 且调用 budget 不消耗计数
- [ ] 搜索超过 maxSearchCalls 后抛 `tool_call_limit`，**不影响** tools.call 预算（两者分开计数）
- [ ] `await tools.call('不存在的工具', {}, { throwOnError: false })` 返回 `{ok:false, error:{kind,message}}` 而非中断脚本；默认（true）仍抛错
- [ ] `await tools.describe('<作用域内工具>')` 返回 `{name, description, inputSchema, annotations?}`；作用域外工具抛 `unknown_tool`
- [ ] `tools.checkpoint(value)` 后脚本抛错 → 错误信息携带 `partial` 字段含该值；checkpoint 超 maxOutputBytes 抛可捕获 `output_too_large` 且保留先前 checkpoint
- [ ] 超时场景：脚本 sleep 超过 timeoutMs（默认 55s）→ 失败结果含已 checkpoint 的 partial

### 15.7 servers.json 新条目（T16.1 + T16.4 + T16.6，共 6 条）
- [ ] 市场页搜索 `getyoutubetranscript`（T16.1，http 型）与 `faxforagents`（T16.4，http+npm 双安装面）两条目可见，描述/分类与上游一致
- [ ] 市场页搜索 `mint` / `transcriptfetch` / `bitpont`（T16.6）三条目可见，描述/分类/安装方式（Streamable HTTP）与上游一致
- [ ] 任选一条走「添加服务器」流程可正常创建（http 型）；faxforagents 的 npm 安装面参数（FAXFORAGENTS_API_KEY）表单正常渲染

### 15.8 T15.9 Claude Code 私有插件市场（2026-12-21）
前置：设置 → 安装配置 Base URL 已设（本机可用 `http://localhost:<port>`）；设置 → 访问控制已启用 Bearer 认证并建一把 `accessType=all`（或 groups 点名目标分组）的 key；存在一个 **UUID 形 id** 的分组（新建分组即 UUID），其 skillsDelivery ≠ off，且至少一个 enabled 技能已发布到该分组。
- [ ] 该 UUID 分组卡片出现「插件市场」按钮（Store 图标）；非 UUID id 的分组（如手工命名 id）不出现
- [ ] 点击按钮弹「私有插件市场」对话框：无 tab 条，插件名编辑（admin）+ Git 市场区块 + HTTP 安装段（extraKnownMarketplaces JSON，source.url = `<base>/plugins/claude/marketplace.json`，header 值为 `******`）+ `claude plugin install <pluginName>@mcphub`
- [ ] bearer auth 关闭时打开同一对话框：显示前置条件提示，无配置块
- [ ] `curl http://localhost:<port>/plugins/claude/marketplace.json` 无 token → 401；带 `Authorization: Bearer <key>` → 200 JSON（name=mcphub，plugins[] 含发布名插件，source.url 带 sha256）
- [ ] `curl -H "Authorization: Bearer <key>" .../plugins/claude/<groupId>/<sha256>.zip` → 200 application/zip，解包含 `skills/<name>/...` + `.mcp.json` + `.claude-plugin/plugin.json`（version 形如 `1.0.0-snapshot.h<24hex>`）
- [ ] digest 稳定：连续两次请求 marketplace.json，source.sha256 不变；改动分组内技能内容后 sha256 变化
- [ ] 越权：`accessType=servers` 的 key → 403；user key 无该分组数据视角（非共享/非本人）→ 404（zip）/空 plugins（索引）
- [ ] skillsDelivery=off 的分组：索引中该分组无 skills 文件（plugin 仍列出，仅 .mcp.json + plugin.json）

### 15.9 T16.3 Git 插件市场（2026-12-21）
前置：同 15.8；另需一个可写的私有 HTTPS Git 仓库（GitHub 私有仓 + fine-grained PAT 含 Contents 读写）。
- [ ] 分组对话框（admin）出现「插件名」编辑行：非法值（大写/前导连字符/`con`）标红；保存后按钮变灰
- [ ] Git 区块：填仓库 URL/分支/用户名/令牌 → 保存 → 显示 `仓库 · 分支 · commit 前 8 位`；同仓库再编辑时令牌框 placeholder 显示「已保存——留空即沿用」且非必填
- [ ] 同仓库同分支再保存 → 显示「已关联远端分支 commit xxxxxxxx」（branchLinked），adoptExisting 勾选消失
- [ ] 换新分支保存但远端分支已存在且未勾选采纳 → 错误「该分支在远端已存在…」；勾选采纳后保存成功
- [ ] 点「发布」→ 成功提示「已发布。」；无变更再发布 → 「已是最新。」
- [ ] 发布后远端仓库分支出现 `plugins/claude/<名>/`、`plugins/codex/<名>/`、`.claude-plugin/marketplace.json`、`.agents/plugins/marketplace.json`、`README.md`；**仓库原有无其他文件被动过**（只建分支不 checkout）
- [ ] 「导出 Git 市场 (.zip)」→ 原生保存对话框 → zip 解包含上述双插件面
- [ ] 两个分组派生同名（如 "Team A"/"team a"）→ 两张卡片均无插件市场按钮（冲突不发布）；admin MCP 或改插件名错开后再现
- [ ] 删除分组 → `<app_data_dir>/git-marketplaces/<uuid>.json` 文件被清理
- [ ] 越权：非 admin 账号打开分组对话框 → 无插件名编辑与 Git 区块
- [ ] #1930 OAuth 优先：设置 → OAuth Server 开启（含 dynamic registration）后打开同一对话框 → 安装段切换为 OAuth 标签/提示（客户端首次 401 自行发现 OAuth 注册），HTTP 安装段**不再**携带静态 `Authorization` 头；关闭 OAuth Server 后恢复 bearer 头展示
- [ ] #1929 错误码提示：发布失败（如令牌失效/仓库不可达）→ 错误提示按错误码区分文案（conflict/invalid/branchExists/marketplaceUrl/bearerAuthDisabled/invalidGitPath/limitExceeded/unavailable），非裸状态码
- [ ] T16.3 修订③附带：SkillsPage 搜索已有结果时再次搜索，**不**重复显示 loading 文案（`searching && !results`）

---

## 16. T16.2 分组卡片简化 + 仪表盘动作统一（2026-12-21）🔴

### 16.1 分组卡片 cost popover
- [ ] 有 cost 数据的分组卡片：点击底部「N servers · N tools · …」行（带 ℹ️ 图标）弹出 cost 明细 popover（总占用/智能路由/节省百分比/PD），再次点击或 Escape 关闭
- [ ] popover 位置：卡片下方空间不足时自动翻转到上方（position-area fallback）；靠右边缘时向左翻转
- [ ] 无 cost 数据的分组：底部仅显示计数行，无 ℹ️ 图标、点击无 popover

### 16.2 分组卡片简化
- [ ] 分组标题旁不再显示 id 徽标；悬浮标题显示完整 group.id（title 提示）
- [ ] 有 visibility 的分组：标题旁显示可见性短标签（Private/Group/Public），悬浮显示长文案；无 visibility 的旧分组显示 legacy 提示文案，悬浮显示 legacyVisibilityHint
- [ ] 路由图无 SVG 虚线连线；服务器行/技能行/内置 prompts/resources 行为轻量单行（无边框背景），技能与 builtin 行右侧有 MCP 徽标
- [ ] 分组无服务器且无技能无 builtin 时显示「No servers in this group.」空态
- [ ] 「配置」按钮图标为 Settings2（齿轮），点击进入分组编辑

### 16.3 danger 徽标统一
- [ ] Prompts/Resources/Users/用户组列表的删除钮：静态为中性灰色，**悬停/聚焦变红**；编辑钮为 Edit3 图标
- [ ] 服务器表单 KeyValue/Argument 列表删除钮、凭据槽位删除钮、设置 Bearer Key 删除钮：悬停变红（hub-icon-btn danger）

### 16.4 技能可见性短标签
- [ ] SkillsPage 列表行技能名旁显示可见性短标签（随发布状态：private/group/public）
- [ ] 技能详情抽屉标题旁同样显示短标签，悬浮显示完整说明
- [ ] 技能发布对话框分组行可见性短标签随分组 visibility 变化

---

## 17. B16/B16.5 小卡人工抽查（2026-12-21：T16.5 / T16.7 / T16.8 / T16.9）🟡

> 四卡均为后端校验/防护面，单测已覆盖主路径；以下为界面可达的人工抽查项。

### 17.1 T16.5 凭据 URL 槽位模板保存期校验
- [ ] 添加 streamable-http 服务器，URL 填 `https://{{url.region}}.user@example.com/mcp` + 声明 url 槽 → 保存被拒，错误文案含「userinfo or after a backslash」语义
- [ ] URL 填 `https://{{url.region}}.example.com/mcp`（allowed 含合法 host 标签）→ 保存成功

### 17.2 T16.8 resourceUri 拒大括号
- [ ] OAuth 资源指示器填 `https://mcp.example.com/{id}` → 拒绝（invalid_target）；填 `https://mcp.example.com/%7Bid%7D` → 通过

### 17.3 T16.9 redirect URI fragment 拒
- [ ] OAuth 动态注册 redirect_uri 填 `https://example.com/cb#frag` → 拒绝；`file:///etc/passwd` → 拒绝（scheme not allowed）

### 17.4 T16.7 SSRF（配置了 network.allowedCidrs 时）
- [ ] allowedCidrs 非空场景下，OpenAPI spec URL 指向 `224.0.0.1` / `240.0.0.1` → 拒绝（此前版本可能放行）

## 18. 模型总开关 + 资源占用 + 分块策略（2026-12-21 用户直接指令）🔴

### 18.1 向量模型总开关（设置 → 向量模型，标题尾部 Switch）
- [ ] 开关 ON：仅加载向量模型（运行状态变「运行中」），RAG / 智能路由徽章**保持熄灭**（依赖功能未开启）
- [ ] 开关 OFF：RAG 与智能路由徽章熄灭（若原开启则被关闭），模型卸载（运行状态变「未运行」）
- [ ] 反向联动：开启 RAG（或智能路由）→ 向量总开关自动变 ON；另一依赖功能**不被**连带开启
- [ ] 总开关 OFF 后重启应用：模型不自动加载（mv.vectorMaster=false 持久化）

### 18.2 决策模型总开关（设置 → 决策模型，标题尾部 Switch）
- [ ] 开关 ON：决策模型预加载（日志出现 warm-up loaded），决策支持开关**保持关闭**
- [ ] 开关 OFF：决策支持被关闭，模型缓存释放
- [ ] 反向联动：DecisionPage 开启决策支持 → 决策总开关自动变 ON

### 18.3 系统资源占用（设置 → 向量模型卡内）
- [ ] 「系统资源占用」面板显示：应用 CPU %、应用内存、系统内存（已用/总量），每 3 秒刷新
- [ ] 首次采样 CPU 显示 0.0%，第二次起为真实值；数值与活动监视器口径一致（实际使用，非分配）

### 18.4 分块策略（RAG 页 → 检索设置 → 分块策略）
- [ ] 分块设置顶部出现「分块策略」下拉，当前仅「本地静态（按内容类型自动）」一项
- [ ] 保存后重进回填 auto；后端对未知策略值归一为 auto（手改配置不致崩）

---

## 19. B17 批次人工冒烟（2026-12-23：T17.1–T17.9）🔴

> 自动化已覆盖：Rust 869 passed（含 T17.5/T17.2/T17.4/T17.7 新增 5 测试）、tsc 0 error、vitest 2847、i18n 2829×10。以下为自动化无法覆盖的 UI/运行时行为。

### 19.1 T17.8 servers.json health-vietnam 官方版
1. 市场/服务器添加页搜索「Health Vietnam」：显示官方版描述（Free, read-only… 11 tools）、author=healthvietnam org、homepage 指向 github.com/healthvietnam/healthvietnam.com。
2. 添加该服务器：工具列表 11 个（含 BMI/BMR/GFR 等临床计算器），examples 提示词 3 条。

### 19.2 T17.5 位置凭据选项注入守卫（GHSA-52c5）
1. 建 stdio 服务器，credentialTemplate 声明 args 槽（如 TOKEN），args 含位置占位符 `["{{args.TOKEN}}", "--k={{args.TOKEN}}"]`。
2. 以普通用户绑定 TOKEN=`--evil` → 启动该服务器：**启动失败**，错误含 "cannot introduce command options"。
3. 绑定 TOKEN=`plain` → 启动成功；`--k=--evil` 形（非位置）不触发守卫。

### 19.3 T17.2 分组解析优先级 + 命名冲突
1. 建组时输入与既有服务器同名的名字 → **拒绝**，提示 route namespace 冲突。
2. 建组时输入 UUID 形名字 → 拒绝。
3. 改名到冲突名 → 拒绝；改到普通名 → 成功。
4. `/mcp/{组名}` 与 `/mcp/{组id}` 两条路由均可达且返回同一组工具集。

### 19.4 T17.4 目的地变更失效凭据/oauth token（GHSA-697w/q3f8）
1. HTTP 服务器（带 credentialTemplate headers 槽）以普通用户绑定凭据 → 编辑服务器仅改描述 → 绑定仍在（设置页可见）。
2. 改 url 到另一主机 → 保存后该服务器的用户凭据绑定**被清空**；若该服务器有已授权的 upstream OAuth token，也一并失效（下次调用重新走授权）。
3. 服务器改名 → 绑定随名迁移（既有行为，回归确认不丢）。

### 19.5 T17.7 设置导入 reconcile 用户组（#1940）
1. 导出设置 JSON，手工加 `"userGroups": [{"name":"UG1","description":"d1","members":["某已存在用户"]},{"name":"UG2"}]` 后导入。
2. 用户组页出现 UG1（描述 d1，成员含该用户，成员来源 settings_sync）与 UG2（无同步成员）。
3. UG1 中手工添加的另一成员（manual 源）在再次导入后**仍保留**。
4. userGroups 含重名 → 导入整体报错，无部分写入。

### 19.6 T17.1 仪表盘滚动收容 + 窄屏换行（#1931）
1. 仪表盘：窗口拉窄（<980px 内容宽）→ 统计卡 2 列→3 列（@md）→6 列（@5xl）随容器宽度变化；数字超长不撑破卡片（overflow-wrap）。
2. 最近服务器表：窄容器下 type 列先隐藏（@540px），prompts/resources/enabled 列再隐藏（@880px），无横向滚动条。
3. 服务器页：头部按钮组窄屏换行不溢出；服务器卡片行窄容器换行（名称整行、状态/可见性自适应、操作钮靠右）。
4. 用户页头部按钮组窄屏换行。

### 19.7 T17.9 日志查看器满视口（#1944）
1. 日志页：不同窗口高度下日志卡片底边贴近视口底部（约 24px 底距），日志区内部滚动，页面整体不出现第二根滚动条/死区。
2. 技能详情 modal（回归）：仍为 90vh 内滚动，无异常。

### 19.8 T17.6 活动表格容器查询化（#1932）
1. 活动页：默认宽 → 6 列（时间/调用/耗时/状态/来源/查看）；窄卡（<md）耗时列隐藏；<lg 来源列隐藏；无横向滚动。
2. 时间列双行（时分秒 + 日期）；调用列 tool+server 双 tag 截断有 title。
3. 行点击打开详情；行尾 Eye 图标按钮点击打开详情且**不**触发行点击（事件不冒泡）。
4. 用户表：窄卡 email 列隐藏（@580px），宽卡恢复；用户组表：窄卡描述列隐藏（@700px）。
5. i18n：10 语下活动表头「调用/来源」显示正常（抽查 en/zh/ar）。


## 20. B20 批次人工冒烟（2026-12-25：T20.1–T20.10）🔴

> 自动化已覆盖：Rust 900 passed（含 T20.3 快照兜底 / T20.4 压缩 / T20.5 分类器 / T20.10 订阅新增 8 测试）、tsc 0 error、vitest 150 files / 2870（含 T20.2 计数 / T20.7 toolService / T20.8 omitBlankFields 新增 10 测试）。以下为自动化无法覆盖的 UI/运行时行为。
> 本轮 i18n 零键变更，无 i18n 冒烟项。

### 20.1 T20.9+T20.1 catalog 拆分与 7 新条目 🔴
1. 启动应用 → 市场页本地 tab：总数 **417**（分类侧栏 All 计数 417）。
2. 搜索并确认 7 张新卡可见：Publora、battle.training、OpenAgentForum、ExhibitView Legaltech Intelligence、FeedMCP、SeedTopic、Roam Virtual Office。
3. **OpenAgentForum 卡点开安装**：默认安装方式为 **npm stdio**（`@openagentforum/mcp`，全功能版）——不是只读 HTTP 简版（PR #5 旧内容已被上游权威版替换）。
4. 任选一条新条目走完安装 → 工具列表与上游 servers/<name>.json 的 tools 一致。
5. 改动 `src-tauri/runtimes/servers/` 任一文件后重新 `cargo build` → 聚合产物更新（市场页反映改动）；`git status` 不出现 `runtimes/servers.json`（构建产物已 gitignore）。

### 20.2 T20.2 Market 逐类计数 🔴
1. 市场本地 tab 分类侧栏：每个分类右侧显示计数（hub-mono 小字）。
2. 点选某分类筛选 → **All 计数保持 417 不变**（不被筛选污染）；再清空筛选恢复。
3. 搜索关键词后 All 计数仍为全量数。

### 20.3 T20.7 工具调用失败态 + structuredContent 兜底 🔴
1. 调用一个返回 `isError:true`（HTTP 200 内工具级失败）的工具 → dashboard 显示**失败态**（非成功）。
2. 调用一个 content 为空、仅返回 structuredContent 的工具 → 结果区显示 JSON 文本（`{"...":...}`），非空白。

### 20.4 T20.8 工具表单可选 number 不发 0 🔴
1. 找一个带可选 number/integer 参数的工具（如分页 limit 类）打开表单：该输入框**初始为空**（非预填 0）。
2. 不填该参数直接运行 → 上游收到的参数中**不含**该字段（可用 echo 类工具或上游日志确认）。
3. 填入具体值运行 → 字段正常发送。
4. required 的 number 参数仍预填 0 且正常发送（回归）。
5. required 的空 object 参数：留空运行 → 请求仍包含该空对象 `{}`（ToolCard 放行）。

### 20.5 T20.5 OAuth 过期无 refresh 重授权 🔴
1. 准备一个 OAuth 上游：完成授权后**手动清掉其 refresh token**（DB oauth_upstream_tokens 行内 credentials_json 移除 refresh_token 字段）并令 access token 过期（或等过期）。
2. 重连该服务器 → **不**出现裸连接错误；应用自动打开浏览器进入重新授权流程（日志出现 `[oauth] re-authorization flow started`）。
3. 浏览器完成授权 → 重连成功，token 恢复可用。
4. 回归：正常有 refresh token 的服务器，过期后静默刷新，无浏览器弹出。

### 20.6 T20.10 资源订阅转发 🔴
1. 用 MCP Inspector（或任意支持 resources/subscribe 的 legacy 客户端）连桌面网关，订阅一个**上游服务器**的资源（非内建、非 ui://）。
2. 在上游侧修改该资源内容（或触发其变更通知）→ 下游客户端收到 `notifications/resources/updated`。
3. 断开该上游服务器再重连 → 订阅自动恢复（日志出现 `[resource-sub] resubscribed N uri(s)`），再次变更仍能收到通知。
4. 多个下游客户端订阅同一 uri → 上游仅收到一次 subscribe（日志 `[resource-sub] upstream '<name>' subscribed` 仅一条）；全部退订后上游收到 unsubscribe。
5. 订阅内建资源（回归）：行为不变（本地 CRUD 触发通知）。

### 20.7 T20.3 冷启动快照兜底（可选，需构造 list 失败）🟡
1. on-demand stdio 服务器正常冷启动一次（快照落库）→ idle 关闭。
2. 构造 tools/list 失败（如临时替换上游为握手成功但 tools/list 报错的脚本）→ 冷启动。
3. 预期：服务器广告**上次快照的工具列表**（日志 `[on-demand] '<name>' tools/list failed — advertising N tool(s) from the last-known capability snapshot`），而非 0 工具；按名调用仍可执行。

### 20.8 T20.4 压缩三连修（可选，需构造输出）🟡
1. 调用返回 diff 的工具，diff 含变更文本以 +/- 开头的行（如新增 `+- name: app`）→ 压缩结果**保留**该行（旧版会丢）。
2. 调用返回超长中文文本的工具（触发 fit_to_token_budget）→ 返回内容 token 数不超预算（旧版 CJK 会超）。
3. 调用返回 >20 文件搜索结果的工具 → 末尾出现 `[... N more matches in M more files]` 公告行。

## 21. B21 批次人工冒烟（2026-12-26：T21.1–T21.6）🔴

### 21.1 T21.1 catalog 4 新条目 🔴
1. Market 页搜索 nordic-tender-radar / x402-global-intel-api / x402-nordic-eu-api / vimplement-mcp-toolkit → 四卡可见；hosted HTTP 条目安装默认值正确。

### 21.2 T21.2 DynamicForm integer 输入保真 🔴
1. 服务器表单 integer 字段输入 `1e3` → 保存值 1000（旧版 parseInt 得 1）；输入 `1.5` → 交由校验层（旧版静默截断为 1）。

### 21.3 T21.3 smart routing 陈旧行过滤 🟡
1. 服务器 A 暴露工具 t1 并被 $smart 索引 → 从 A 删除 t1（不重建索引）→ $smart 搜索 t1 → 不再命中（旧版命中后调用 -32603）。

### 21.4 T21.4 GraphQL 4xx 错误透出 🟡
1. GraphQL 服务器用错误变量调用工具（上游返回 400 + errors body）→ 工具结果 isError 且消息含服务器 errors 详情（旧版仅 "HTTP 400"）。

### 21.5 T21.5 OpenAPI 布尔 exclusive 边界 🟡
1. 导入含 `exclusiveMinimum: true, minimum: 5` 的 OpenAPI 3.0 spec → 生成工具 inputSchema 中该参数为 `exclusiveMinimum: 5`（数值形态）。

### 21.6 T21.6+T22.1 模板导出/导入（含 #2020 组语义）🔴
1. 设置 → 模板导出（选含 instructions/alias/pinnedTools 的组）→ 导出 JSON 含组 `instructions`、成员 `alias`/`pinnedTools`；空值字段不出现。
2. 导出 JSON 中 env/headers 值均为 `${...}` 占位符；requiredEnvVars 列出全部占位符名。
3. 清空环境后导入该模板 → 服务器/组重建，组 instructions 生效（组路由 initialize 带 instructions）、$smart/<group> pinned tools 生效。
4. 手改模板 instructions 为对象 → 导入 → 该组 failed，其余不受影响。

## 22. B23 批次人工冒烟（2026-12-26：T23.1/T23.3）🔴

### 22.1 T23.1 catalog（MartLLM 终版 + Depot）🔴
1. Market 页搜索 MartLLM / Depot → 卡片可见，hosted 安装默认值正确。

### 22.2 T23.2 上游能力徽标（#2019）🟡
1. 连接一个声明 skills 扩展的 streamable-http 服务器（proxySkills 开启）→ 卡片出现 BookOpen 徽标（hover 提示 Skills over MCP）。
2. 连接 MCP App 服务器（工具/资源带 ui _meta 或 ui:// 资源）→ 卡片出现 AppWindow 图标徽标（旧「App」文字徽标被替换）。
3. 普通服务器 → 无新徽标；断连后徽标消失。

### 22.3 T23.3 route 服务器类型 🔴
1. 服务器表单类型选择器出现「Route」；选中后连接区显示 Route Members 编辑器（synonym + 目标服务器下拉 + 添加/删除成员）。
2. 配置两个成员（如 eu/us，同一上游镜像）+ primary=eu + defaultRoute=eu → 保存成功；留空 members 或 primary 不在成员中 → 表单校验拦截（对应文案）。
3. 服务器卡片出现「Route Members」页签（ok 计数 n/n）；展开显示成员状态列表（Primary 徽标、→ 目标名、状态徽标、原因）。
4. `/mcp/{route}` tools/list → 工具名带 `route-` 前缀（主成员工具投影）；不带 X-MCP-Route 头调用 → 使用 defaultRoute；带 `X-MCP-Route: us` 调用 → 路由到 us 成员（活动日志记 route 名）。
5. 缺头且无 defaultRoute → 调用返回「Missing required X-MCP-Route header」+ 允许值列表；未知 synonym → 「Unknown X-MCP-Route」。
6. 停掉主成员 → route 状态转 error（卡片红色徽标 + 原因），tools/list 不再投影该 route 工具；Re-check 按钮点击后状态刷新。
7. 改名一个成员服务器 → route 的 members/primary 自动跟随（卡片状态仍 ok）。
8. ToolCard 测试运行（route 服务器工具）→ 出现成员选择器，仅 ok 成员可选；结果区显示所用 route key。

## GraphRAG（RexUniNLU 知识图谱）人工冒烟（2026-12-26 追加，对应 GRAPHRAG_DEV_PLAN §10.12-§10.21）

> 前置：`npm run tauri dev` 真机；外网可用（模型下载走 GitHub LFS + ModelScope 双源）；
> 测试语料可用 `doc/upstream-sync-26.12.2/test_docs/`（88 篇，含百科/技术/法律/简历等 12 类）。

### G1. 模型下载与自检（M1）🔴
- [ ] 设置页「模型与向量」→「信息提取模型」卡片：列表出现**两条**——`base-fp16`（标「默认」，~188MB）与 `base-f32`（~394MB），描述含各自优缺点（fp16：体积减半/内存 -56%/结果无损，CPU 前向慢约 37%；fp32：精度基准/前向最快/兼容性好，体积与内存大）
- [ ] 默认（不选 size）点下载 → 拉取 **fp16** 包，进度条走通，sha256 校验通过后解压完成，卡片转「就绪」
- [ ] 切选 `base-f32` 下载 → 同样走通（体积大，耐心等待）；两个变体可共存
- [ ] 分别对 fp16 / fp32 点「自检」→ 输出 **5 实体 2 关系**（何仲恺样例，与基准一致），两变体结果一致
- [ ] 断网重试下载 → 失败后切备用源（GitHub ↔ ModelScope）能继续；sha256 不匹配时拒绝落盘

### G2. 开关联动与队列（M2 / §9 / §10.6）🔴
- [ ] 「模型与向量」开启知识图谱（NLU）开关 → 配置持久化；关闭 RAG 总开关 → **NLU 开关自动联动关闭**（前端即时变灰，重启后仍为关——后端 `rag toggle` 强制写 `nlu.enabled=false`）
- [ ] NLU 开启状态下导入 15 篇 test_docs → 文档进入解析队列，RAG 页队列面板实时显示 pending/running/done，并发按配置（默认 3）调度
- [ ] 解析进行中**直接关闭应用** → 重启后队列恢复，未完成任务继续处理，**无重复数据**（同一文档不重复建图）
- [ ] 队列面板对 failed 条目可「重试」；「全部重新解析」（nlu_requeue_all）后图谱节点/边数量不膨胀（幂等重建）

### G3. 图谱数据与界面（M3 / M4）🔴
- [ ] 解析完成后打开 `/rag?view=graph`（或侧栏 RAG 行右上角「图谱」角标）→ ReactFlow 图渲染，百科文档间因共享实体（如「北京大学」）成边
- [ ] 点击节点 → 详情面板显示实体类型/来源文档；点击边 → 显示关系类型
- [ ] 重新布局按钮（左上角图标）可用；缩放/拖拽正常
- [ ] 删除一篇文档 → 对应节点/边消失，共享实体边正确重算（不误删他文档的边）

### G4. 侧栏角标与路由（§10.5）
- [ ] NLU 开启 → 侧栏 RAG 菜单行出现绿色「图谱」角标，点击跳 `/rag?view=graph`
- [ ] 关闭 RAG（联动关 NLU）→ **角标消失**；重新开启 NLU → 角标恢复
- [ ] 直接访问 `/graph` 路由 → 图谱页正常（独立入口）

### G5. 抽取配置（threshold / concurrency）
- [ ] NLU 卡修改解码阈值（如 0.5 → 0.3）→ 重新解析后低置信度关系（如人物「出生于/任职于」）召回增加；改回 0.5 恢复
- [ ] 并发数改 1 → 队列串行处理；改 10 → 上限生效（clamp 1-100）

### G6. fp16/fp32 行为一致性
- [ ] 同一批文档分别用 fp16 与 fp32 解析 → 图谱节点/边数量一致（fp16 结果级无损，88 篇语料 F1=1.000）
- [ ] 切换默认变体（改 `NLU_SIZE` 或删 fp16 目录）→ 引擎加载对应变体，自检通过

---

## 23. B24 批次人工冒烟（2026-12-27：T24.1–T24.5）🔴

### T24.1 OAuth 重放撤销（#2037）
- [ ] 正常授权码兑换 → token 可用（首次兑换语义不变）
- [ ] 同一授权码二次兑换 → 该 client 已发 token 全部失效（family 撤销）
- [ ] 刷新后 30s 内用旧 refresh token 重试 → invalid_grant，新 token 仍可用（宽限期）
- [ ] 刷新 30s 后用旧 refresh token 重试 → invalid_grant 且新 token 失效（超窗撤销）

### T24.2 route 模板/JSON 导入（#2036）
- [ ] 导出含 route 服务器的配置模板 → JSON 中 route 块原样存在、成员服务器一并导出
- [ ] 清库后导入该模板 → 成员先建、route 最后建，route 状态 ok
- [ ] settings JSON 导入混合（普通 + route）→ route 排最后创建，无引用校验失败

### T24.3 route 索引随动 + 成员可见性（#2030）
- [ ] 成员上下线后触发 route 重评 → $smart 搜索结果随动（60s 节流内不重复写索引）
- [ ] 非 admin 用户创建 route 引用其不可见的 private 成员 → 该成员不参与评估/选路

### T24.4 连接字段优先 + 元数据折叠（#2034）
- [ ] 新建服务器 → 元数据区默认收起，name 置顶
- [ ] 编辑已有 description/tags 的服务器 → 元数据区默认展开且计数正确
- [ ] 展开/收起切换正常，表单提交不受影响

### T24.5 Market 能力徽标 + 筛选（#2035）
- [ ] 带能力声明的 Market 条目 → 卡片显示图标徽标、详情页显示图标+文字徽标
- [ ] HostedMarket 能力筛选（apps/skills/events）→ 列表随筛选变化，清除筛选恢复

---

## 24. B25 批次人工冒烟（2026-12-27：T25.1/T25.2）🔴

### T25.1 catalog ×7
- [x] Market 页可见 foragent/carbium/chroma-audio/gradually-ai-benchmarks/whichprogram/agentschat/warmr 七张新卡
  - ✅ **自动化验证（2026-12-28）**：`catalog_increment20_entries_present_with_hosted_shape`（models/market.rs）——7 条目全部在聚合产物中，display_name/installations 形态正确（foragent=ForAgent http、carbium=npm+${CARBIUM_KEY} 槽位、chroma-audio/gradually/whichprogram/warmr=http、agentschat=http+npm 双形态）。UI 可见性待人工复核（数据面已证）。
- [x] hosted 条目（whichprogram/warmr）安装默认值正确（HTTP 形态）
  - ✅ **自动化验证（2026-12-28）**：两者 installations 均含 `type:"http"` + recommended:true + 有效 url（whichprogram.com/mcp、warmr.pt-pro.ch/app/mcp）。

### T25.2 模板导入自动连接（#2038）
- [x] 导出含 env 占位符服务器的模板 → 清库导入 → 无缺失变量服务器自动连接（状态 connected）
  - ✅ **自动化验证（2026-12-28）**：`import_auto_connects_servers_without_missing_vars`（config_template.rs）——导入无缺失变量服务器 → 池条目出现（自动连接触发实证；目标 127.0.0.1:9 不可达故 connected=false，但「导入后自动发起连接」语义已证）。
- [x] 有缺失变量服务器出现在「等待凭据」分区（列出变量名）且保持断连
  - ✅ **自动化验证（2026-12-28）**：Rust `find_missing_variables_covers_all_slots`（env/headers/args/url 全槽位、去重、空串算缺失）+ vitest「stays open and shows the waiting panel」（missingEnvVars 渲染 + 不自动关闭）。
- [x] 全部服务器就绪时导入表单自动关闭；有失败/缺变量时保持打开
  - ✅ **自动化验证（2026-12-28）**：vitest「auto-closes when nothing needs attention」+「stays open…」两用例。
- [x] requiredEnvVars 非字符串数组的模板 → 导入被拒（错误提示）
  - ✅ **自动化验证（2026-12-28）**：Rust `import_rejects_non_string_required_env_vars`（["OK", 42] → Err "requiredEnvVars must be an array of strings"）。

> **执行记录（2026-12-28）**：B24/B25 冒烟项中可自动化部分已全部由单测/组件测试覆盖并转正为永久回归（catalog_increment20_entries_present_with_hosted_shape、import_auto_connects_servers_without_missing_vars、find_missing_variables_covers_all_slots、import_rejects_non_string_required_env_vars、TemplateImportForm.test.tsx ×3）。剩余纯 UI 人工项（页面视觉、交互手感）待下次打开应用时按本清单复核。

---

## 附：快速回归命令（冒烟前先跑一遍确认基线）

```bash
# Rust
cd mcphub-desktop/src-tauri && cargo test --lib   # 930 passed / 0 failed（注意：ORT_SKIP_DOWNLOAD=1 会使 ort-sys 链接失败）
# 前端
cd mcphub-desktop/frontend && npx tsc --noEmit && npx vitest run      # 152 files / 2894 tests
# i18n（10 语，B20/B21 零键变更，基线不变）
cd mcphub-desktop && for l in en zh es fr tr vi ru pt-BR uk ar; do node scripts/i18n-check.mjs $l | tail -1; done   # 2927 keys PASS
# catalog 键数（T20.9 后为目录真源；PR #6 合并后 422）
ls mcphub-desktop/src-tauri/runtimes/servers/*.json | wc -l          # 423
```
