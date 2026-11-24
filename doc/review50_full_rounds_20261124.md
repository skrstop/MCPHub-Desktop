# 设置页拆分 50 轮全量复核记录（2026-11-23）

复核面：`git diff d4fd050..HEAD -- frontend/ locales/`（设置页原子拆分 + settingsRegistry 搜索 + useSettingsDraft）
基线验证：tsc 0 错；vitest 229 passed；vite build 通过（收口时实测）

## Round 1（2026-11-23，全新上下文全量复核）

逐文件结论：13 组件 + registry + hook 四维对照（handler 迁移/props/条件门/副作用/i18n）。
- ✅ OAuthServerSection（dirty-ref/Escape 叠加/exposeHttp 联动）、SmartRoutingSection（dirty+epoch/权重联动/env 警告 10 处/重载互斥）、BearerKeysSection+Row（CRUD/筛选回退/失败保持编辑器）、RouteConfigSection（httpPort blur 校验回弹）、InstallConfigSection（cache://cleared web 守卫）、Export/Password/Pager/SrSlider/embeddingPresets 逐行等价、locales 仅增键。

**新发现 4 项（已亲核修复，commit 见下）**：
- [H] McpRouterSection 不接收远端 mcpRouterConfig——已保存 apiKey/baseUrl 恒不回显，保存默认值会覆盖真实值 → 传入 prop 种入草稿基准
- [H] useSettingsDraft base 仅 mount 时取 remote，远端刷新对表单永不可见（与文档矛盾）→ 改 values={...remote,...draft}，base 移除
- [H] SystemSettingsSection 丢失 nameSeparator 回显同步（恒显示 '-'）→ 改用 useSettingsDraft + prop
- [L] SettingsPage 残留 10 处已迁移分区死代码 → 清理（645→514 行）

修复后验证：tsc 0 错；vitest 229 passed；build 通过。

## Round 2（全新上下文全量复核）

逐文件：13 组件 i18n 键/data-testid 集合级 diff + isTauri/PermissionChecker 门计数比对，全部等价；SmartRouting 16 处 isTauri 门一一对应。
**新发现 2 项**：[H] /users 拉取被删（ToolPolicyPanel 用户下拉恒空 + 筛选排序退化）；[L] registry 声明 toolPolicies id 但无条目（搜索不覆盖工具策略）。

## Round 3（全新上下文全量复核）

方法：新旧 SettingsPage 空白归一化逐行 diff。SmartRouting/OAuth/BearerKeys/RouteConfig/System/McpRouter/TRC/Install/Export/Password/Pager/SrSlider/embeddingPresets 全部等价；InstallConfig 清缓存对话框归位属修复。
**新发现 2 项**：[M] /users 拉取丢弃；[L] draft 消费方保存失败也无条件 commit（输入被远端旧值冲掉）。

## Round 4（全新上下文全量复核）

逐文件等价确认（同上）；另指出 refreshBearerKeys 挂载刷新删除安全（Provider 层已加载）。
**新发现 4 项**：[H] /users（同 R2）；[M] 保存失败无条件 commit（同 R3，指出 context 失败 return false 不抛错）；[L] 死导入残留；[L] 搜索卸载未命中分区致隐藏分区草稿丢失（新功能固有取舍，记录不修——分区重新挂载会从远端重建，与旧页无搜索路径行为一致）。

## Round 5（全新上下文全量复核）

逐文件等价确认；users 影响面评估为「自动补全失效非阻断」。
**新发现 2 项**：[M] /users（同前）；[L] 搜索过滤不覆盖 ToolPolicyPanel/ModelVectorSettings（一致性缺口）。

### Rounds 2-5 修复（亲核，单提交）
- [H] 恢复 isAdmin 门控 /users 拉取
- [M] 三个 draft 分区保存失败不再无条件 commit（ok !== false 才 commit）
- [L] registry 补 toolPolicies 条目（titleKey=settings.toolPolicies.title）+ ToolPolicyPanel 纳入 sectionShown；移除 webOnly 死字段
- 记录不修：搜索卸载未命中分区（固有取舍，重新挂载自远端重建）；死导入随后续轮次观察
- 验证：tsc 0 错；vitest 229 passed；build ✓

## Round 6（全新上下文全量复核）

逐文件等价确认（含 users 恢复、commit 门控、toolPolicies 纳入搜索的回归验证）。
**新发现 1 项**：[L] SmartRouting enable 路径清 dirty-ref 缺 edit-epoch 保护（web 模式，窗口一次请求往返）。

## Round 7（全新上下文全量复核）

逐文件等价确认；确认 R6 的 [L] 系基线遗留（旧页 d4fd050:1773 同码），非拆分回归。
**新发现 0 项新问题**（重申 R6 [L]）。

## Round 8（全新上下文全量复核）

逐文件等价确认 + vitest 229 实跑 + 六语言脚本核验。
**新发现 3 项**：[M] registry smartRouting titleKey 六语言均不存在（es/fr/tr/vi 按可见标题搜索不命中）；[L] sectionsVisible.allowedCidrs 死键 + 页首死 import；[L]（重申死导入）。

## Round 9（全新上下文全量复核）

逐文件等价确认 + registry 10 个 titleKey 六语言逐一验证（仅 smartRouting 缺失）。
**新发现 3 项**：[M] titleKey（同 R8）；[M] 死代码残留约 45 符号（逐符号 grep 计数=1）；[L] users 拉取无 .catch。

## Round 10（全新上下文全量复核）

逐文件等价确认 + vitest 229 实跑。
**新发现 3 项**：[M] titleKey（同 R8/R9）；[M] 死导入约 50 符号 + handlePasswordChangeSuccess 死函数 + BearerKeyRow 6 个死导入；[L] OAuthClientsPager Escape 注册顺序注释与实际相反（一次 Escape 关两层）——核对旧页同码，基线遗留维持 parity。

### Rounds 6-10 修复（亲核，单提交）
- [M] registry smartRouting titleKey → pages.settings.smartRouting
- [M] SettingsPage/BearerKeyRow 死导入脚本化清理（恢复被误删的 SettingsSectionId 类型导入）
- [L] users 拉取补 .catch；allowedCidrs 死键清理
- 记录不修（基线遗留 parity）：SmartRouting enable epoch guard；OAuthClientsPager Escape 顺序
- 验证：tsc 0 错；vitest 229 passed；build ✓

## Round 11（全新上下文全量复核）

逐文件等价确认（BearerKeyRow 逐字节、SmartRouting diff 全为移出+props 替换、registry titleKey 全存在）。
**新发现 1 项**：[L] SettingsPage 死导入（MultiSelect/BearerKey 类型）。

## Round 12（全新上下文全量复核）

逐文件等价确认 + registry titleKey 六语言脚本验证全存在。
**新发现 2 项**：[L] SettingsPage 死代码 4 处（MultiSelect/useBranding 解构/handlePasswordChangeSuccess/allowedCidrs 死键）；[L] SmartRoutingSection MultiSelect 死导入。

## Round 13（全新上下文全量复核）

方法：新旧按分区切片 diff -w 逐行对照。全部等价。
**新发现 1 项**：[L] SettingsPage 死代码（同 R12 + startupReindexConfirm 冗余解构）。

## Round 14（全新上下文全量复核）

方法：脚本比对新旧 SmartRouting 保存/启用 handler 的 updates 字段集合（23/23、16/16 完全一致）+ SettingsContext update 返回值语义核对。
**新发现 1 项**：[L] SettingsPage 死代码（同 R12/13）。

## Round 15（全新上下文全量复核）

方法：旧页按分区行号切片 + i18n key 集合 diff + handler 调用点 diff（SmartRouting JSX diff 为空）。
**新发现 1 项**：[L] 死代码（MultiSelect + startupReindexConfirm）。

### Rounds 11-15 修复（亲核，单提交）
- [L] 清理全部重复上报死代码：MultiSelect 导入（页面+确认 SR 内使用保留）、useBranding 解构+导入、handlePasswordChangeSuccess、startupReindexConfirm+useRagData 导入、allowedCidrs 死键/类型成员
- 验证：tsc 0 错；vitest 229 passed

## Round 16（全新上下文全量复核）

逐文件等价确认 + 六语言键值与语言匹配性核验（searchPlaceholder 六语言值逐一正确）。
**新发现 1 项，经亲核判定为假阳性**：[H] 声称 bearer keys 挂载加载丢失——实证否定：SettingsContext.fetchSettings（挂载时 :1160 调用）在 :500-501 从 settings payload 填充 bearerKeys（`data.data.bearerKeys`），旧页的 refreshBearerKeys() 挂载调用本就冗余。R3/R5/R8/R11 判定正确，不修复。

## Round 17（全新上下文全量复核）

重点深挖：key 稳定性（全部业务 id）/空值三态转换/数字解析边界/条件门 hooks 顺序（return null 均在 hooks 后）/aria 关联。**全量审查无新发现**。

## Round 18（全新上下文全量复核）

重点深挖：状态同步时序/搜索×展开交互/web 模式差异面。
**新发现 2 项（已修复）**：[M] McpRouterSection 字段级保存 commit 清空整个草稿——跨字段未保存编辑被冲（与 OAuth 分区裁定语义矛盾）→ hook 增 commitFields(keys)，字段级保存只清本字段；[L] 桌面搜索可命中永不渲染的 web 专属分区（静默空结果）→ registry 导出 WEB_ONLY_SECTIONS，sectionShown 排除。
- 验证：tsc 0 错；vitest 229 passed；build ✓


## Round 19
- [M] ToolResultCompressionSection 保存 in-flight 期间击键被 commit 无条件清除（缺 epoch guard）→ **修复**：useSettingsDraft 内建编辑纪元（editEpochRef，setField/patchFields 递增），新增 beginSave()，commit/commitFields 接受可选 epoch 守卫；TRC/McpRouter/SystemSettings 三消费方接入（commit 5c50040）
- [L] 搜索命中 toolPolicies 不强制展开（ToolPolicyPanel 内部 open state）→ **修复**：新增受控 expanded/onToggle props，SettingsPage 接入 sectionExpanded/toggleSection，sectionsVisible 补 toolPolicies 条目
- 验证：tsc 0 错 / vitest 229 passed / vite build ✓（src-tauri cargo 失败系 runtimes/ 本地资产缺失，环境问题与改动无关）
- 裁定清单新增：无

## Round 20
- [M] 声称 BearerKeysSection 丢失整节 isAdmin 门 → **假阳性（实证否定）**：旧页 d4fd050:2307 的 isAdmin 块 2320 行闭合（仅包 ToolPolicyPanel）；bearer keys 分区（2321-2730）旧页对非管理员同样渲染，内部 7 处局部 isAdmin 门与新组件一一对应
- 结论：全量审查无新发现（1 项假阳性已否定）
- 裁定清单新增：bearer keys 分区非管理员可见为旧页既有行为（内部局部门控），勿重复上报

## Round 21
- 全量审查无新发现（逐文件 ✅；观察：SmartRoutingSection PermissionGate+PermissionChecker 双包冗余无害，不计问题）
- 验证：tsc 0 错 / vitest 229 passed

## Round 22
- 全量审查无新发现（跨组件契约专项视角：SettingsContext 返回值语义与各分区判断全部匹配；locales 反向扫描无缺失键）
- 验证：tsc 0 错 / vitest 229 passed

## Round 23
- 全量审查无新发现（竞态专项视角：连续保存/分区切换/effect 重入/依赖数组/远端刷新 vs 草稿时序全部闭环；观察：createBearerKey 双击重复建键为旧页同码基线遗留，幂等刷新无害）
- 验证：tsc 0 错 / vitest 229 passed

## Round 24
- [L] 设置搜索框无可访问名称（新增 UI 的 a11y 缺口，非拆分回归）→ **修复**：input 补 aria-label（commit c76642a）
- 其余：a11y/UI 细节专项视角全过（aria/role/testid/焦点/受控/样式类名均保留）
- 验证：tsc 0 错 / vitest 229 passed

## Round 25
- [L] 搜索零命中时页面静默空白（新功能边界情况）→ **修复**：补空态提示 settings.searchNoResults（六语言）+ role=status（commit 见 git log）
- 其余：数据流与类型安全专项视角全过（props 匹配/config 初始态/数值转换边界/null 防御均正确）
- 验证：tsc 0 错 / vitest 229 passed / vite build ✓

## Round 26
- 代码行为层面无新发现；报告 7 项测试覆盖缺口（改动面此前零测试）
- **补齐高价值测试**：useSettingsDraft.test.tsx（11 例：远端刷新不冲草稿/Object.is dirty/commit/commitFields/epoch 守卫 in-flight/discard/patchFields）+ settingsRegistry.test.ts（9 例：11 分区唯一性/空查询全量/大小写不敏感/中英文关键词/无命中空集/WEB_ONLY 集合）→ 229→249 tests（commit 见 git log）
- 验证：tsc 0 错 / vitest 249 passed

## Round 27
- 全量审查无新发现（安全专项视角：无 XSS/URL 注入/密钥日志/Storage 残留；BearerKeyRow 明文展示为旧页逐字迁移基线行为）
- 验证：tsc 0 错 / vitest 249 passed

## Round 28
- 全量审查无新发现（i18n 深度专项：六语言键集合一致（es 多 10 个 auth.error.* 为基线遗留非本 diff）、t() 键全命中、插值参数匹配、fallback 链合理）
- 验证：tsc 0 错 / vitest 249 passed

## Round 29
- 全量审查无新发现（性能专项：props 引用/effect 级联/大列表均与旧页同量级，无回归）
- 验证：tsc 0 错 / vitest 249 passed

## Round 30
- [L] 搜索可命中不可见分区（isAdmin/skipAuth/WEB_ONLY 门在渲染处），唯一命中不可见时静默空白 → **修复**：sectionSearchable 可见性过滤 + searchEmpty 空态判定（commit 6f97429）
- 其余：桌面/web 双端差异专项全过（isTauri 守卫齐全、web 回退可用、ModelVectorSettings 挂载条件正确）
- 验证：tsc 0 错 / vitest 249 passed / vite build ✓

## Round 31
- 全量审查无新发现（错误处理专项：全部异步失败路径均有 toast/inline 反馈，无静默失败；loading 态覆盖完整）
- 验证：tsc 0 错 / vitest 249 passed

## Round 32
- [M] sectionSearchable 未覆盖 PermissionChecker 权限门（低权限非 admin 搜索命中分区渲染为空白且无空态）→ **修复**：页面层 usePermissionCheck 预检六项权限，sectionPermission 映射纳入 sectionSearchable（commit 4dcc055）
- [L] OAuthServerSection 注释连续重复 → **修复**（同 commit）
- [L] SmartRoutingSection 两处 ~120 行字段 diff 块重复（旧页同码基线遗留）→ **缓办**：抽取 buildSmartRoutingUpdates 属行为等价重构，战役期回归风险大于收益，记录待后续重构任务
- 验证：tsc 0 错 / vitest 249 passed / vite build ✓

## Round 33
- 全量审查无新发现（回归聚焦专项：R30/R32 可见性预检与组件内实际门 11 分区逐项一致；R19 epoch 守卫与 R26 测试复查无误）
- 验证：tsc 0 错 / vitest 249 passed

## Round 34
- [L] saveInstallConfig 保存失败仍删 touched 键（旧页同码，但属草稿保护机制失败路径缺口）→ **修复**：ok === false 早退保留 touched（commit 见 git log）
- 其余：端到端用户旅程走查（admin 桌面/普通用户 web/游客 skipAuth 三旅程无死角）
- 验证：tsc 0 错 / vitest 249 passed / vite build ✓

## Round 35
- [L] 搜索为整段子串匹配，多词乱序查询不命中（origin 按 token AND 匹配）→ **采纳 origin 想法修复**：tokens.every 匹配 + 测试（commit 见 git log）
- 其余：origin 想法采纳完整性对照——useSettingsDraft 桌面为超集（epoch 守卫独有）、权限预检等价覆盖、URL 深链不适用单页手风琴
- 验证：tsc 0 错 / vitest 250 passed / vite build ✓

## Round 36
- 全量审查无新发现（收敛性统计专项：R1-R35 全部修复在 HEAD 存活抽查有效，17 项裁定清单无回归；观察：OAuth clients 搜索强制展开触发拉取为良性差异）
- 验证：tsc 0 错 / vitest 250 passed

## Round 37
- 全量审查无新发现（并发编辑/多实例/last-write-wins 专项：exposeHttp 双写收敛同一 context 函数、草稿全为组件本地无串扰、三套守卫覆盖全部写路径）
- 验证：tsc 0 错 / vitest 250 passed

## Round 38
- 全量审查无新发现（构建/类型严格度专项：build 产物正常、无 @ts-ignore 逃逸、any 均为旧页逐字迁移；观察：SmartRoutingSection props routingConfig/bearerKeys 宽松类型可收口时补型）
- 验证：tsc 0 错 / vitest 250 passed / vite build ✓

## Round 39
- 全量审查无新发现（数值边界深挖：parse helper/SrSlider/集合比较/浮点联动均与旧页逐字等价；三处 quirk（parseInt 尾随垃圾/1-v 长尾浮点/重复项不敏感）为基线行为）
- 验证：tsc 0 错 / vitest 250 passed

## Round 40
- 全量审查无新发现（CRUD 状态机专项：创建/编辑/删除/吊销中间态、防重入、错误回滚全部闭环；无乐观更新缺口）
- 验证：tsc 0 错 / vitest 250 passed

## Round 41
- 全量审查无新发现（Install/Export 桌面 API 交互专项：invoke 契约与 Rust 端匹配、cancelled 路径、listen 清理、web 回退、RuntimeVersionManager props 契约全部核实）
- 验证：tsc 0 错 / vitest 250 passed

## Round 42
- 全量审查无新发现（ToolPolicyPanel/users 数据流专项：四态机流转、isAdmin 响应、失效引用告警、规则选项一致性全部核实；users 停留期不刷新为基线行为）
- 验证：tsc 0 错 / vitest 250 passed

## Round 43
- 全量审查无新发现（SystemSettings/Password 专项：dashboardName 保存时序、nameSeparator 影响面、改密状态机、skipAuth 挂卸载边界均与旧页等价或纯增强）
- 验证：tsc 0 错 / vitest 250 passed

## Round 44
- 全量审查无新发现（McpRouter/TRC 保存数据流专项：context 单 PUT 原子 batch、字段级 commitFields、enabled 开关与草稿交互顺序全部核实）
- 验证：tsc 0 错 / vitest 250 passed

## Round 45
- 全量审查无新发现（RouteConfig 全局联动专项：httpPort→accessBaseUrl 传播链、skipAuth 副作用链顺序与失败中断、CIDR 格式契约、mcpStrictValidation 嵌套双写全部核实）
- 验证：tsc 0 错 / vitest 250 passed

## Round 46
- 全量审查无新发现（SmartRouting enable/disable 专项：enable batch 与 Save 字段集 23 项完全一致、disable 不保存符合预期、校验失败无状态残留、web/桌面分支差异核实）
- 验证：tsc 0 错 / vitest 250 passed

## Round 47
- 全量审查无新发现（BearerKeys 筛选×搜索组合专项：叠加顺序/CRUD 一致性/回退时序/空列表边界/isAdmin 门全部与旧页逐字一致；空 tbody 无提示为基线 UX）
- 验证：tsc 0 错 / vitest 250 passed

## Round 48
- [L] OAuth lifetime 字段超 i64 上限（1e19）绕过前端校验被后端静默回退默认值；clientTtl "1e400"→Infinity 绕过检查序列化为 null → **修复**：lifetime 补 MAX_SAFE_INTEGER 上限、clientTtl 补 isFinite 守卫（commit f3725d1）
- [L] exposeHttp 联动成功后 OAuth enable 失败的不可回滚残留 → **记录不修**：联动副作用不可回滚的固有形态，旧页同码
- 其余：OAuth 数字字段/联动/dynamicRegistration/分页越界专项全过
- 验证：tsc 0 错 / vitest 250 passed / vite build ✓

## Round 49
- [M] R48 修复不完整：clientTtl 缺 i64 上限守卫（1e19 有限可 floor 通过，后端 as_i64 None 静默回退 0=禁用清理）→ **修复**：补 MAX_SAFE_INTEGER 守卫（commit 见 git log）
- 其余：R48 守卫无新问题（isInteger 隐含 isFinite 无冲突）；48 轮修复 HEAD 存活抽查全部有效；改动面 27 文件 +5920/-4793 确认
- 验证：tsc 0 错 / vitest 250 passed / vite build ✓
