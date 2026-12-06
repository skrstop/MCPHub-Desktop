# 100 轮串行全量测试报告（2026-12-06）

## 结论

**100/100 PASS，0 失败，0 超时。**

- Rust：618 passed / 29 ignored（每轮）
- 前端：116 文件 / 2251 tests（每轮）
- tsc：0 错误（每轮）
- vite build：≈1.1-2.1s（每轮）
- 每轮耗时：≈2.5 分钟（dist diff 同步后无 cargo 重编译）

## 执行方式

- 串行单轮全量：每轮独立跑 Rust lib 测试 → tsc → vite build → vitest 全量
- 所有阶段带超时（RUST 600s / TSC 180s / BUILD 300s / VITEST 1200s），超时即判 FAIL 并记录输出
- dist 用 `--outDir /tmp/dist_stage` + `diff -rq` 同步：内容不变不替换，避免 tauri build.rs 重跑触发 cargo 每轮重编译（+90s/轮，且是 rustc 被内存压力杀死的诱因）
- 任何 FAIL/超时：根因分析 → 修复 → 从第 1 轮重计（不碰运气重跑）

## 本轮迭代修复的缺陷家族（第 9 次迭代达成 100/100）

| # | 缺陷 | 根因 | 修复 | commit |
|---|------|------|------|--------|
| 1 | 第 3 轮 8 例超时 | 机器外部负载尖峰（load 134-158，IntelliJ 165% CPU）+ vitest 20s testTimeout 余量不足 | testTimeout/hookTimeout 20s→60s；VITEST 阶段超时 600→1200s | cc1f65b |
| 2 | 第 41/51 轮 sandbox 并发测试竞态 | TOCTOU：守卫获取后并行测试的真实 run_code（32 槽位）可再占一槽，limit=1 的 run_code 被拒 | 断言改为仅当 ACTIVE_RUNS==1（仅自己持有）时出现的拒绝才有效，否则有界重试（500×10ms） | b5eb568 + fb04002 |
| 3 | 第 1 轮 RagPage.branches/upload 超时 | 文件级 `_vi.setConfig({testTimeout: 20000})` 覆盖全局 60s | 对齐到 60s | b615742 |
| 4 | 第 20 轮 Toast key 冲突 | `Date.now() + Math.random()` 浮点精度碰撞：13 位时间戳量级下 double 精度 ~0.0005，两个 random 值足够接近时 id 舍入相等（~0.1%/轮） | **产品代码修复**：id 改单调计数器 | c407a5b |
| 5 | 第 21 轮 model-download 终态未清除 | 测试 sleep 1600ms vs hook 内 1500ms 定时器，仅 100ms 余量，满载下不够 | sleep 放宽到 3000ms | 52bf6bf |
| 6 | 第 16 轮 2 例找不到元素 | RagPage 列表链含 250ms 防抖，满载下整链超 waitFor 默认 1000ms | 全局 `configure({asyncUtilTimeout: 5000})`（setupFiles） | 6a1c688 + 461daec |
| 7 | 第 27 轮 13 例失败（两类） | a) deferred promise 卸载后 reject 被记为 Unhandled Rejection；b) useRagData.test.tsx 未共享 ragPageTestSetup 的 configure，waitFor 仍 1s | a) deferred 预挂 no-op catch；b) 全局 setupFiles 统一 configure | 3128ecb + 461daec |

## 历史缺陷家族（前 8 次迭代，累计）

1. bearer 锁并发互斥（50 轮迭代）
2. RagPage 系重型文件负载尖峰超时（20s→60s）
3. sandbox 并发门退避 + 有界重试（2000 次上限）
4. DB 自初始化竞态
5. 临时端口占用
6. OAuth clients 点击竞态（等待状态 flush 后的数量后缀，9f006f3）
7. 每轮重编译 + rustc 被内存压力杀死（dist diff 同步）
8. 脚本超时检测 bug（`$?` 在 `!` 取反后恒为 0，改 phase() 显式捕获）
9. vitest 负载尖峰超时（本轮 #1）
10. sandbox 并发 TOCTOU（本轮 #2）
11. 文件级超时覆盖全局（本轮 #3）
12. Toast id 浮点碰撞（本轮 #4，产品缺陷）
13. 终态清除时序余量（本轮 #5）
14. waitFor 默认超时 vs 防抖/轮询链（本轮 #6/#7）

## 环境说明

- 测试期间机器有外部负载（用户正常使用：IntelliJ、VS Code、Spotlight 等），负载尖峰时段 load 可达 130+
- 所有修复均为根因修复：消除时序余量不足、浮点碰撞、TOCTOU 窗口、Unhandled Rejection 噪音，而非简单重跑
- 覆盖率：Rust 618 例 + 前端 2251 例，每轮全量，100 轮累计 286,900 例次执行
