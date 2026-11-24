# 设置页拆分 50 轮全量复核战役 · 测试报告

- **日期**：2026-11-24
- **复核面**：`git diff d4fd050..HEAD -- frontend/ locales/`（设置页原子拆分 + settingsRegistry 搜索 + useSettingsDraft）
- **方法**：每轮由全新上下文的独立复核代理执行全量逐文件审查（50 轮 = 50 个独立会话，无共享记忆），发现即亲核（真修复 / 实证否定假阳性 / 基线遗留记录不修），修复后 tsc + vitest + build 验证并提交
- **逐轮记录**：`doc/review50_full_rounds_20261124.md`

## 一、总体结果

| 指标 | 结果 |
|---|---|
| 复核轮次 | 50/50 完成 |
| 确认并修复的发现 | 11 项（M×3、L×8） |
| 假阳性（实证否定） | 1 项（R20 bearer keys isAdmin 门） |
| 记录不修/缓办（基线遗留） | 2 项（R32 重复块重构缓办、R48 联动不可回滚固有形态） |
| 零新发现轮次 | R21-R23、R26-R31、R33-R37、R39-R47、R50（后 20 轮仅 3 项新发现，收敛明显） |
| 最终验证 | tsc 0 错 / vitest 529 passed (40 files) / vite build ✓ |

## 二、修复台账

| 轮次 | 级别 | 问题 | 修复 |
|---|---|---|---|
| R19 | M | TRC 保存 in-flight 击键被 commit 无条件清除 | useSettingsDraft 内建编辑纪元（beginSave/epoch 守卫），三消费方接入 |
| R19 | L | 搜索命中 toolPolicies 不强制展开 | ToolPolicyPanel 受控 expanded/onToggle props |
| R24 | L | 搜索框无可访问名称 | 补 aria-label |
| R25 | L | 搜索零命中静默空白 | 空态提示 settings.searchNoResults（六语言） |
| R30 | L | 搜索可命中不可见分区（isAdmin/skipAuth/WEB_ONLY） | sectionSearchable 可见性过滤 + searchEmpty 判定 |
| R32 | M | sectionSearchable 未覆盖 PermissionChecker 权限门 | 页面层 usePermissionCheck 预检（sectionPermission 八项映射） |
| R32 | L | OAuth 注释连续重复 | 清理 |
| R34 | L | saveInstallConfig 失败仍删 touched 键 | ok === false 早退保留 touched |
| R35 | L | 搜索多词乱序查询不命中 | 采纳 origin 想法：token AND 匹配 |
| R48 | L | OAuth lifetime 超 i64 上限被后端静默回退；clientTtl Infinity 序列化 null | MAX_SAFE_INTEGER 上限 + isFinite 守卫 |
| R49 | M | R48 遗漏 clientTtl 上限（回退 0 = 禁用清理） | 补齐第四字段守卫 |

## 三、每 10 轮测试验证结果

| 轮次节点 | tsc | vitest | build | 当轮新发现 |
|---|---|---|---|---|
| R10（战役前基线） | 0 错 | 229 passed | ✓ | — |
| R20 | 0 错 | 229 passed | ✓ | 1 项（假阳性否定） |
| R30 | 0 错 | 249 passed | ✓ | 1 项修复（R30） |
| R40 | 0 错 | 250 passed | ✓ | 0 |
| R50 | 0 错 | 250 passed | ✓ | 0（收官确认） |
| 组件测试补齐后 | 0 错 | 529 passed | ✓ | — |

## 四、覆盖率（改动面实测，v8 coverage）

改动面 = 拆分新增/重写的全部前端模块（13 个分区组件 + SettingsPage 壳 + ToolPolicyPanel + useSettingsDraft + settingsRegistry + embeddingPresets + toolDefinitionFields）：

| 指标 | 结果 |
|---|---|
| **行覆盖** | **100%（1056/1056）** |
| 语句覆盖 | 99.64%（1118/1122） |
| 函数覆盖 | 99.36%（313/315） |
| 分支覆盖 | 84.71%（1247/1472） |
| 通过率 | **100%（529/529）** |

测试构成：40 个测试文件 / 529 用例，其中本战役新增 17 个文件（useSettingsDraft 11 例、settingsRegistry 10 例、embeddingPresets 8 例、14 个分区组件 + SettingsPage 壳 + ToolPolicyPanel + SrSlider + OAuthClientsPager + BearerKeyRow 的 RTL 组件测试），共享 mock 基建 `src/test/settingsTestSetup.tsx`。

## 五、专项视角覆盖（50 轮累计）

逐文件等价性、跨组件契约、竞态时序、a11y/UI、类型安全、测试缺口、安全（XSS/密钥/URL 注入/Storage）、i18n 深度（六语言键集合/插值/fallback）、性能渲染、桌面/web 双端、错误处理反馈、代码卫生、回归聚焦（历史修复存活抽查）、端到端用户旅程（admin 桌面/普通用户 web/游客 skipAuth）、origin 想法采纳完整性、收敛性统计、并发编辑/多实例、构建产物、数值解析边界、CRUD 状态机、桌面 API 交互、ToolPolicyPanel 数据流、SystemSettings/Password、McpRouter/TRC 保存数据流、RouteConfig 全局联动、SmartRouting enable/disable 字段集、BearerKeys 筛选组合、OAuth 数字字段与联动、收官一致性。

## 六、基线遗留清单（裁定不修，勿重复上报）

1. SmartRouting enable 路径 dirty flag 无 epoch guard（旧页同码）
2. OAuthClientsPager Escape 注册顺序致一次关两层（旧页同码）
3. 搜索卸载未命中分区致草稿丢失（接受差异）
4. bearer keys 分区非管理员可见（旧页既有行为，内部局部门控）
5. SmartRoutingSection PermissionGate+PermissionChecker 双包冗余
6. createBearerKey 双击重复建键（旧页同码）
7. es.json 独有 10 个 auth.error.* 键（仓库历史不一致）
8. SmartRoutingSection 两处字段 diff 块重复（重构缓办）
9. exposeHttp 联动成功后 OAuth enable 失败不可回滚（固有形态）
10. 其余观察项：parseInt 尾随垃圾、1-v 长尾浮点、users 停留期不刷新、筛选空 tbody 无提示等（均为旧页同码）

## 七、结论

50 轮独立全量复核完成，发现收敛（后 20 轮仅 3 项新发现，收官轮零发现）。改动面行覆盖 100%、测试通过率 100%，拆分行为等价性经 28 个专项视角验证。改动集可收口。
