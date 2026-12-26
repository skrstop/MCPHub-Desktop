# 测试报告 —— T23.3 route 服务器类型（#2014+#2028）完整验证（2026-12-26）

## 1. 测试范围

| 层 | 内容 |
| --- | --- |
| **单元测试（Rust）** | route_server_service 15 项：canonicalizeJson 键序归一、主成员工具投影、成员比对（工具列表缺失/多余、版本不匹配、requireIdentical=false 跳过）、primary 缺失 fail-closed、禁用成员 unavailable、休眠 on-demand 成员（有缓存工具）就绪、X-MCP-Route 头解析（trim/空值）、defaultRoute 兜底、未知/不可见成员拒绝、失败路由对不可见 primary 隐藏名称、raw_tool_name 剥前缀、describe_unavailable_route 门控 |
| **单元测试（前端）** | routeMembers 9 项（isValidRouteKey ASCII 校验、getInitialRouteKey 5 分支）+ serverFormUi route 校验 7 组（成员必填/不完整/非 ASCII 键/重复 synonym/primary 必须在成员中/defaultRoute 必须命中/合法配置通过） |
| **功能集成（Rust 全量）** | cargo test --lib 全量回归（含 settings_import route 字段透传、server_service 持久化链路、admin_mcp、group_service 等既有面） |
| **UI 测试（vitest 全量）** | 152 文件全量回归（含新增 routeMembers.test.ts、serverFormUi.test.ts route 分支；ServerCard/ToolCard/ServerForm 既有测试不回归） |
| **类型检查** | tsc --noEmit 全量 |
| **i18n** | i18n-check 10 语（en/zh/es/fr/tr/vi/ru/pt-BR/uk/ar）完整性 |

## 2. 结果

| 套件 | 结果 | 通过率 |
| --- | --- | --- |
| cargo test --lib | **928 passed / 0 failed** / 33 ignored | **100%** |
| tsc --noEmit | **0 errors** | **100%** |
| vitest run | **152 files / 2894 tests 全部 passed** | **100%** |
| i18n-check ×10 | **2919 keys PASS**（10/10 语） | **100%** |

- 过程中发现并修复 1 个集成缺陷：INSERT 列数 34 与占位符 33 不匹配（route 列加入后 VALUES 少一个 `?`），由 admin_mcp/settings_import 集成测试捕获，修复后全量复跑通过。
- 覆盖率说明：仓库未配置覆盖率工具（无 cargo-llvm-cov / vitest --coverage），不虚构覆盖率数字；新增代码的测试覆盖情况见 §1 明细（route 纯逻辑 15 项、表单校验 7 分支全覆盖）。

## 3. 实现要点（对应验收）

- **持久化**：v69 migration（servers.route）；normalize_route_cfg 校验（primary 必填、members 非空、可打印 ASCII 键、primary∈members、defaultRoute∈members、禁自引用/嵌套 route）；改名级联 rename_route_references。
- **运行时**：合成池快照（无 transport）；tools/list 前 revalidate；X-MCP-Route 头选路 + defaultRoute 兜底 + 成员可见性过滤（bearer allowed_servers）；活动日志记 route 名；#2028 修复折入。
- **端点**：REST `POST /servers/{server}/route-check`（admin + scope gate）+ Tauri 命令。
- **UI**：RouteConnectionFields 表单、ServerCard Route Members 面板 + Re-check、ToolCard 成员选择器、7 分支表单校验、40 i18n 键 × 10 语。

## 4. 已知偏差（如实记录）

1. 上游 per-owner `server.discover` 可见性 → 桌面以 data_scope/bearer allowed_servers 等价实现。
2. serverInfoName 比对折入 server_version 单字段（桌面 ServerStatus 单版本槽）。
3. recheck 成员工具缓存刷新走池缓存读 + 全量重评（桌面无独立 list-changed 缓存写路径）。

## 5. 结论

T23.3 全部验收项通过：**四套件全绿（Rust 928 / tsc 0 / vitest 2894 / i18n 10 语），通过率 100%**。人工冒烟项已写入 MANUAL_SMOKE_CHECKLIST.md §22（8 区块）。
