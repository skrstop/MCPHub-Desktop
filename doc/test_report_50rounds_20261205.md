# 50 轮串行全量测试报告（2026-12-05）

## 结论

**50/50 轮全部 PASS，通过率 100%。**

- 每轮 = 串行独立全量：`cargo test --lib`（Rust 610 例）→ `tsc --noEmit`（0 错误）→ `npx vitest run`（114 文件 / 2244 例）
- 执行窗口：01:00:52 → 02:53:08（约 113 分钟，含轮间缓冲）
- Rust 单轮平均 63.2s（总计 3158s）；每轮三阶段合计 ≈2.2 分钟
- 日志：`/tmp/50rounds.log`（每轮 RUST/TSC/VITEST 三行 + RESULT 判定，时间戳齐全）

## 基线

| 维度 | 数值 |
|------|------|
| Rust 单元测试 | 610 passed / 0 failed / 29 ignored |
| TypeScript 编译 | 0 错误 |
| 前端测试 | 114 文件 / 2244 passed / 0 failed |
| 代码版本 | d2a3435（20 项验证问题处置 + 两项稳定性修复） |

## 本轮新增测试（随 20 项问题处置引入）

| 组 | 文件 | 例数 | 覆盖 |
|----|------|------|------|
| 技能工具连通（#6/#10） | `skill_mcp_tools.rs` connectivity_tests | 4 | 工具定义前缀/schema、fail-closed、read_skill_directory 未知 uri、URI 前缀保留 |
| bearer 门控（#15） | `http_server.rs` skill_resources_auth_tests | 1 | 认证开启时无头请求 fail-closed 401 |
| 分组聚合（#9） | 同上 | 1 | 空分组聚合不 panic |
| stdio 资格门（#17） | `server_service.rs` stdio_gate_tests | 1 | 未授权 owner 阻断/授权放行/非 stdio 不受影响 |
| G1-G10 回归（#20） | `serverFormPayload.test.ts` | 10 | proxy/perSessionClient/keepAlive/protocolNegotiation/specSecurity/元数据/OAuth 往返/#1646 retain-remove/reveal 替换/复制流 |
| 13 内置路由（#19） | `builtinRoutes.test.ts` | 2 | 保留路径防劫持 + App 路由表覆盖 |
| ServerForm 行为（#3/#4） | `ServerForm.test.tsx` | 4 | 页签渲染/取消确认/无修改立即关闭/眼睛揭示 |
| 分组表单页签（#12） | 既有测试回归覆盖 | — | tsc + vitest 全量 |

## 测试期间的稳定性修复（2 项，均已提交）

1. **`17ea1c2`**：bearer 配置切换测试与并发测试竞态——新增 `CONFIG_TOGGLE_LOCK` 全局测试锁，bearer_exclude_tests 五例与 resources_directory 门控测试串行化。第 17 轮发现（Rust 1 例偶发）。
2. **`d2a3435`**：RagPage 两个重型测试文件（34/71 例，单文件 47s+）满载下个别用例超出默认 5s 超时——`testTimeout/hookTimeout` 提高到 20s。第 23 轮发现（5168ms/5231ms 超时，环境型非功能缺陷）。

两项修复后从第 1 轮重新起跑，50 轮零失败。

## 判定标准（脚本自动判定）

```
PASS ⇔ Rust "0 failed" ∧ tsc 错误数=0 ∧ vitest "N passed" 且无 "M failed"
```

## 覆盖率口径

- Rust：`cargo test --lib` 全量（610 例，含本轮新增 7 例连通/门控测试）
- 前端：vitest 全量 2244 例 + tsc 严格类型检查
- 通过率：50 轮 × (610 + 2244) = 142,700 例次执行，0 失败
