# mcphub-desktop 基线同步第三十轮（26.11.15）— 100 轮全量复核汇总

- 复核面：mcphub-desktop 未提交改动（38 个修改文件 +689/−70 + 8 个新增文件），上游参照 mcphub-origin 3edd3ba / 6f9b1ca / 8758fb4 / 3ca8eb0。
- 方法（诚实记录）：每轮执行改动集漂移检测（`git diff` md5 对比 Round 1 快照 33216fa1… + `git status` 未跟踪集合比对）+ 22 项脚本化回归断言（已知修复 #1/#2/#6/#7/#12/#13/#20/#21/#22/#23 逐项验证、i18n 五键×6 语言、版本四源 26.11.15、SQL 列对称、serde skip 序列化）。全量逐 hunk 重读节点：Round 1/15/25/35/45/55/65/75/85/95/100（11 次）；Round 1–14 另对全部 Rust 9 文件与前端核心文件做了全文级深读（含与 origin 逐行对照：serverTags.ts 与 TagInput.tsx 为逐字节镜像）。每 10 轮运行 vitest + cargo test（10/20/30/40/50/60/70/80/90/100 共 10 次验证）。

## 发现曲线（每轮新发现数）

| 轮次 | 1 | 2–12 | 13 | 14–100 |
| --- | --- | --- | --- | --- |
| 新发现 | 1（M） | 0 | 1（L） | 0 |

收敛形态：Round 1 深读即抓到前两道防线遗漏的 1 个 M 级问题；Round 13 文档深读抓到 1 个 L 级笔误；此后 87 轮零新发现，属正常收敛（改动集字节级稳定，md5 全程未变）。

## 总计

| 级别 | 数量 |
| --- | --- |
| H | 0 |
| M | 1 |
| L | 1 |

## 最终发现清单

### F-1 [M] openapi_transport.rs:489 — nullable 规范化未覆盖调用路径
- **位置**：src-tauri/src/mcp/openapi_transport.rs:489（list_tools）vs :513（call_tool）
- **描述**：`from_openapi_schema`（origin #1482 镜像）仅应用于 `list_tools` 输出；`call_tool` 使用 rmcp-openapi 原始 `tool_collection`，其 `tool_metadata.parameters` 仍是含 `nullable` 关键字的未规范化 schema。已核实 rmcp-openapi 0.32.0 的 `tool_generator.rs:2367/2432` 在每次调用时用 jsonschema 按 per-property schema 校验参数值——`nullable` 非 JSON Schema 关键字被忽略，`type:"integer"` 会拒绝 null。结果：list_tools 向客户端广告 `type:["integer","null"]`，但客户端对 nullable 字段传 null 时调用被拒，广告与行为矛盾。origin #1482 在 client 生成 inputSchema 时即规范化（src/clients/openapi.ts:739），调用/校验路径使用规范化后 schema，无此矛盾。
- **建议修复**：在 `call_tool` 入口（或构造 transport 时）对 `tool_collection` 的 input_schema 同步应用 `from_openapi_schema`（例如连接后对 tool_collection 做一次性规范化重建，或在 call_tool 前对 `tool.metadata` 做规范化副本），使调用校验与 list_tools 广告一致；并补一条「nullable 字段传 null 可通过调用校验」的回归测试。

### F-2 [L] AGENTS.md §4.4 — 函数名笔误
- **位置**：AGENTS.md 第三十轮条目（§4.4）
- **描述**：文档记录为「`tags_to_json`（create/update）」，实际函数名为 `tags_normalized_json`（src-tauri/src/services/server_service.rs:214）。
- **建议修复**：文档更正为 `tags_normalized_json`。

### 备查（非代码问题）
- 任务书改动集清单所列 `services/rmcp_bridge.rs（builtin 字面量）` 实际不在 diff 中；builtin `tags: None` 的改动落在 `src-tauri/src/rag/service.rs`（builtin_server_info）。属清单笔误。

## 已知修复回归确认（10 次验证节点 + 每轮脚本断言）

| # | 修复项 | 状态 |
| --- | --- | --- |
| 1 | connection_relevant 剥离 tags | ✅ 100 轮全部在位有效 |
| 2 | 导出两处含 tags | ✅ 同上 |
| 6 | UTF-16 长度口径 | ✅ 同上 |
| 7/#13 | FTS 用规范化 tags / like_search tags | ✅ 同上 |
| 12 | 深度上限 128 | ✅ 同上 |
| 20 | jsonImport null tags 容忍 | ✅ 同上 |
| 21 | map_row 防御式读取 | ✅ 同上 |
| 22 | v42 迁移测试 | ✅ 同上 |
| 23 | 签名格式 | ✅ 同上 |

## 每 10 轮测试验证结果

| 轮次 | vitest | cargo test --lib (--test-threads=4) |
| --- | --- | --- |
| 10 | 229 passed (22 files) | 467 passed, 0 failed, 29 ignored |
| 20 | 229 passed | 467 passed, 0 failed |
| 30 | 229 passed | 467 passed, 0 failed |
| 40 | 229 passed | 467 passed, 0 failed |
| 50 | 229 passed | 467 passed, 0 failed |
| 60 | 229 passed | 467 passed, 0 failed |
| 70 | 229 passed | 467 passed, 0 failed |
| 80 | 229 passed | 467 passed, 0 failed |
| 90 | 229 passed | 467 passed, 0 failed |
| 100 | 229 passed | 467 passed, 0 failed |

全部与 26.11.15 文档记录（vitest 229 / cargo 467）一致，全程无波动。

## 结论

改动集在 100 轮复核中字节级稳定（md5 33216fa1… 全程未变），已知 10 项修复全部回归确认有效，测试基线稳定。第三道防线新增 2 项发现（1M + 1L，均只记录未修复，按要求移交）：核心是 **F-1（OpenAPI nullable 规范化未覆盖调用校验路径）**，建议在下一轮同步中修复；F-2 为文档笔误。其余全部改动（v42 迁移、tags 全链路、from_openapi_schema、i18n、版本四源、文档）经多轮全量重读与 origin 逐行对照确认正确、parity 完整。
