# 测试报告 —— 第三次 10 轮串行全量循环（2026-12-26 下午）

## 1. 执行方式

- **串行单轮全量**：每轮依次执行 Rust 单元/功能测试（`cargo test --lib`）→ TypeScript 类型检查（`tsc --noEmit`）→ 前端 UI/组件测试（`vitest run`）→ i18n 完整性（10 语）→ catalog 键数，共 **10 轮**，轮间无并行。
- 执行窗口：2026-12-26 16:02 – 16:45（约 43 分钟）。
- **共享工作区提示**：本轮运行期间，graphrag 线另一 agent 向前端工作区**并发加入**了 GraphView 等新文件（测试文件数 153 → 154 → 155 演进），其中间态污染了部分轮次（详见 §3）。

## 2. 本线（upstream-sync）结果 —— 10/10 轮全绿

| 套件 | 每轮结果 | 通过率 |
| --- | --- | --- |
| cargo test --lib（单元/功能） | **930 passed / 0 failed** / 33 ignored（10/10 轮一致） | **100%** |
| i18n-check ×10 语 | 每轮 10/10 语 PASS（2927 键），共 100 行 PASS | **100%** |
| catalog 键数 | 每轮 **423**（10/10 轮一致） | **100%** |

## 3. 共享面偏差（如实记录，非本线代码）

| 轮次 | 现象 | 归属 |
| --- | --- | --- |
| 第 2、3 轮 | tsc 4 errors —— 全部位于 `src/components/GraphView.test.tsx`（另一 agent 当轮新加入的 WIP 测试文件：`querySelectorAll` 不在 Screen 类型上） | graphrag 线 WIP |
| 第 2、3 轮 | vitest 1 file failed（16/31 tests failed）—— 同为 GraphView 系新文件中间态 | graphrag 线 WIP |
| 其余 8 轮 | tsc 0 errors；vitest 全绿（2910/2942，随对方加文件递增） | — |

- 本线代码文件在全部 10 轮中**零失败、零类型错误**；上述偏差 100% 位于另一 agent 的并发 WIP 文件，本线按约定不触碰。
- 对方在该窗口内持续修复其文件，运行结束时其文件亦转绿。

## 4. 稳定树确认循环（补充 2 轮，10 轮结束后立即执行）

树稳定后（155 files）连跑 2 轮全量确认：

| 轮 | cargo | tsc | vitest | i18n |
| --- | --- | --- | --- | --- |
| 确认 1 | 930 passed / 0 failed | 0 errors | **155 files / 2942 tests 全过** | 10/10 PASS |
| 确认 2 | 930 passed / 0 failed | 0 errors | **155 files / 2942 tests 全过** | 10/10 PASS |

## 5. 覆盖率说明

仓库未配置覆盖率工具（无 cargo-llvm-cov / vitest --coverage），不虚构覆盖率数字。本线新增面的单测覆盖明细见 TEST_REPORT_T233_ROUTE_20261226.md 与各任务卡。

## 6. 结论

- **本线（upstream-sync）**：10 轮 cargo / i18n / catalog 全绿，**通过率 100%**，逐轮一致无 flaky。
- **共享前端面**：稳定树确认 2 轮全绿（155 files / 2942 tests / tsc 0 / i18n 10 语），**通过率 100%**；10 轮主运行中的 2 轮偏差全部归属 graphrag 线并发 WIP（其文件现已转绿）。
- 当前基线：**Rust 930 / tsc 0 / vitest 2942（155 files）/ i18n 2927 键 × 10 语 / catalog 423**。
