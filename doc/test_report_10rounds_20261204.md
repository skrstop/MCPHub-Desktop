# 10 轮串行全量测试报告（2026-12-04）

> 验证范围：本轮四项镜像（#1652/#1646/#1587/#1606）+ #1658 前端扩展注册表 + 全量回归。
> 执行方式：**串行单轮全量**，每轮依次执行 `cargo test --lib`（src-tauri）→ `npx tsc --noEmit`（frontend）→ `npx vitest run`（frontend），共 10 轮，轮间无并行。

## 一、执行结果

| 轮次 | Rust (cargo test --lib) | tsc --noEmit | vitest run | 结果 |
|------|------------------------|--------------|------------|------|
| 1 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |
| 2 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |
| 3 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |
| 4 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |
| 5 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |
| 6 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |
| 7 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |
| 8 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |
| 9 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |
| 10 | ✅ 603 passed / 0 failed | ✅ 0 errors | ✅ 111 files / 2217 tests | PASS |

**总计：10/10 轮 PASS；通过率 100%（Rust 6030/6030、前端 22170/22170、tsc 0 错误 ×10）。**

## 二、首轮扫描发现的偶发失败与修复

第一轮 10 轮扫描（修复前）出现 3/10 轮同一例 Rust 偶发失败：

- **失败测试**：`smart_routing/code_mode.rs::active_run_gate_limits_and_releases`
- **根因**：进程级并发门（`ActiveRunGuard`，容量 1）为全部测试共享；原实现重试窗口 400×25ms ≈ 10s，在测试二进制满载并行（沙箱测试持锁）+ 循环期间 vitest 同机运行的复合负载下会被耗尽，`gate never became quiet` panic。与 P5 终验第 45 轮的偶发失败同源。
- **修复**（本轮）：重试改为指数退避（25ms 起、单次上限 2s、200 次 ≈ 90s 总窗口），第二次 acquire 同样加退避——窗口远超满载下的持锁时长，消除负载敏感性。
- **修复后归零重跑**：10/10 轮全过（上表），无任何失败。

## 三、本轮新增单元测试清单

| 域 | 测试 | 数量 |
|----|------|------|
| #1646 值可见性 | `server_value_visibility.rs`：present_strips_hidden_values / present_hides_all_when_unset / apply_merges_retained_hidden_values / apply_removes_hidden_values / apply_rejects_stale_expected_visible / apply_rejects_retained_key_replaced / has_hidden_detects | 7 |
| #1658 扩展注册表 | `extensions/registry.test.ts`：注册/注销幂等、陈旧注销回调、非法 ID/重复/路径冲突、保留路径防劫持（参数化 ×14）、order 排序、locale 合并不覆盖 | 19 |
| #1587/#1606 技能 MCP 面 | 复用既有 bridge/服务测试基线（skill_mcp_tools 逻辑经 603 全量回归覆盖） | — |

## 四、覆盖率口径

- **通过率**：100%（10 轮 × 全量套件，0 失败 0 错误）。
- **测试规模**：Rust 603 通过（29 ignored 为需要真实上游/网络的端到端用例，与既有基线一致）；前端 111 文件 / 2217 用例；TypeScript 严格类型检查 0 错误。
- 新增代码（server_value_visibility.rs、extensions/registry.ts、skill_mcp_tools.rs）均有直接单元测试覆盖；skill_mcp_tools 的桥接集成路径由全量回归覆盖（需要真实 AppHandle/DB 的分支与既有 bridge 测试同口径）。

## 五、结论

10 轮串行全量测试全部通过，通过率 100%；首轮扫描发现的 1 例负载敏感偶发失败已修复并归零重跑验证。本轮镜像（#1652/#1646/#1587/#1606/#1658）可发布。
