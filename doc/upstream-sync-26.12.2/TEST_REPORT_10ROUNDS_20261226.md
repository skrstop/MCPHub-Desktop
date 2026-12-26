# 测试报告 —— 10 轮串行全量循环（2026-12-26）

## 1. 执行方式

- **串行单轮全量**：每轮依次执行 Rust 单元/功能测试（`cargo test --lib`）→ TypeScript 类型检查（`tsc --noEmit`）→ 前端 UI/组件测试（`vitest run`），共 **10 轮**，轮间无并行、无缓存跳过（cargo 增量编译但测试全量执行）。
- 执行窗口：2026-12-26 11:47 – 12:15（约 28 分钟）。
- 环境：macOS arm64；注意 `ORT_SKIP_DOWNLOAD=1` 会导致 ort-sys 链接失败（nlu 依赖），本轮已改用 ort-sys 自动下载的 ONNX Runtime 二进制。

## 2. 结果汇总（10/10 轮全绿）

| 轮次 | cargo test --lib | tsc | vitest |
| --- | --- | --- | --- |
| 1–10（每轮相同） | **913 passed / 0 failed** / 33 ignored，rc=0 | **0 errors**，rc=0 | **151 files / 2879 tests 全部 passed**，rc=0 |

- 通过率：**100%**（三轮套件 10 轮零失败、零类型错误）。
- 稳定性：10 轮结果逐轮一致，无 flaky。

## 3. 覆盖率说明（如实记录）

- 仓库**未配置覆盖率工具**（无 cargo-llvm-cov/tarpaulin；vitest 未启用 --coverage），本轮未产出覆盖率数字。**"覆盖率 100%" 无法如实声明**，不做虚构；如需覆盖率门禁，建议后续接入 `cargo-llvm-cov` + `vitest --coverage` 并设阈值。

## 4. 已知非阻塞问题（非本线文件）

vitest 每轮报告 **2 个 Unhandled Errors**（不影响测试判定，rc=0）：

1. `src/pages/RagPage.branches.test.tsx:1137` — "a rejected listen promise is swallowed" 用例的 rejection 未被消费（Unhandled Rejection: no events）。
2. jsdom "Not implemented: navigation to another Document" ×2（环境限制）。

以上均在 **graphrag 功能线的 WIP 文件**（另一 agent 工作区），本线不触碰、不修改。

## 5. 测试构成

- **单元/功能测试（Rust，913）**：services（market/config_template/graphql executor/smart_routing/resource_subscription_forward/group_service/server_service…）、mcp（on_demand hold）、models、db migration 等全 lib 面。
- **UI/组件测试（vitest，2879 / 151 files）**：MarketPage、TemplateExport/ImportForm、DynamicForm（integer 保真）、ServerToolConfig、AddGroupForm、ServerCard、i18n、marketInstallation 等。
- **类型检查（tsc）**：前端全量 0 error。

## 6. 结论

10 轮串行全量循环 **全部通过，通过率 100%**，结果稳定可复现。基线：Rust 913 / tsc 0 / vitest 2879。
