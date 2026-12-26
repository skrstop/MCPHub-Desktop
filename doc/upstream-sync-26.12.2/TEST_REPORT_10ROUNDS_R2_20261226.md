# 测试报告 —— 第二次 10 轮串行全量循环（2026-12-26，B23 后基线）

## 1. 执行方式

- **串行单轮全量**：每轮依次执行 Rust 单元/功能测试（`cargo test --lib`）→ TypeScript 类型检查（`tsc --noEmit`）→ 前端 UI/组件测试（`vitest run`）→ i18n 完整性（10 语），共 **10 轮**，轮间无并行。
- 执行窗口：2026-12-26 15:02 – 15:26（约 24 分钟）。
- 基线：B23 全部落地后（route 服务器类型 #2014+#2028、能力徽标 #2019、catalog 423）。

## 2. 结果汇总（10/10 轮全绿，逐轮一致）

| 套件 | 每轮结果 | 通过率 |
| --- | --- | --- |
| cargo test --lib（单元/功能） | **930 passed / 0 failed** / 33 ignored，rc=0 | **100%** |
| tsc --noEmit（类型检查） | **0 errors**，rc=0 | **100%** |
| vitest run（UI/组件，152 files） | **2894 tests 全部 passed**，rc=0 | **100%** |
| i18n-check ×10 语 | **10/10 语 PASS**（2927 键），每轮 10 行 PASS 共 100 行 | **100%** |

- 稳定性：10 轮结果逐轮完全一致（cargo 全部 `930 passed; 0 failed`，vitest 全部 `152 passed (152)` / `2894 passed`），无 flaky。
- 覆盖率说明：仓库未配置覆盖率工具（无 cargo-llvm-cov / vitest --coverage），不虚构覆盖率数字；新增面（route 15+2 项 Rust 单测、routeMembers/表单校验 12+2 项前端测试、能力摘要 2 项 Rust 单测）的覆盖明细见各任务卡与 TEST_REPORT_T233_ROUTE_20261226.md。

## 3. 测试构成

- **单元/功能（Rust，930）**：route_server_service（评估/选路/比对 15 项）、capability_summary（2 项）、config_template、graphql executor、smart_routing、resource_subscription_forward、market、settings_import、admin_mcp、group/server service 等全 lib 面。
- **UI/组件（vitest，2894 / 152 files）**：ServerCard（route 面板/能力徽标不回归）、ToolCard、RouteConnectionFields 依赖面（ServerForm/AddGroupForm 等）、DynamicForm、marketInstallation、i18n 完整性/俄语/RTL 专项、routeMembers、serverFormUi route 校验等。
- **类型检查**：前端全量 0 error。
- **i18n**：en/zh/es/fr/tr/vi/ru/pt-BR/uk/ar 每轮全 PASS。

## 4. 已知非阻塞项（非本线文件）

vitest 个别轮次报告的 Unhandled Errors 仍来自 graphrag 线另一 agent 的 WIP 测试文件（RagPage.branches.test.tsx 未消费 rejection + jsdom navigation 限制），不影响测试判定（rc=0、2894 全过），本线不触碰。

## 5. 结论

第二次 10 轮串行全量循环 **全部通过，通过率 100%**，结果稳定可复现。当前基线：**Rust 930 / tsc 0 / vitest 2894（152 files）/ i18n 2927 键 × 10 语 / catalog 423**。
