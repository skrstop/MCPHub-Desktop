# Smart Routing Code Mode 桌面移植设计（Phase 1，2026-11-27）

> 上游来源：origin `b7efb4c` #1572（Node worker_threads + QuickJS-WASM）+ `e21e9ee` #1576（并发测试事件化）。
> 桌面路线：**rquickjs（QuickJS-NG Rust 绑定）同进程沙箱**，无 Node 依赖。

## 1. 功能语义（与 origin Phase 1 对齐）

- `$smart` 与 `$smart/{group}` 路由新增元工具 **`smart_code_execute`**（可选只读变体 **`smart_code_execute_read`**，默认随主开关启用）。
- 模型提交 JS 源码，沙箱内执行；脚本可调用：
  - `tools.search(query, limit?)` → 复用 `smart_route_search` 全链（allowed/group gate/pin gate/policy）
  - `tools.call(toolName, args)` → 复用 `handle_call_tool` 全链（解析/组过滤/policy/禁用门控）
  - `console.log/warn/error`（捕获，16KB 帽）
- `smart_code_execute_read`：仅允许 `annotations.readOnlyHint===true && destructiveHint!==true` 的工具（MCP 自声明语义，与 origin 一致）。
- 返回：`{ result, logs, toolCalls: [{tool, ok}], truncatedLogs }`；上游 `isError` 在脚本内 throw Error。

## 2. 沙箱与限额（origin 11 项全镜像）

| 限额 | 默认 | 边界 | rquickjs 实现 |
| --- | --- | --- | --- |
| enabled | false | — | 配置门控 |
| readOnlyVariantEnabled | true | — | listing 门控 |
| timeoutMs（墙钟） | 30000 | 500–120000 | 外层 `tokio::time::timeout` |
| cpuTimeoutMs（同步 JS 累计） | 5000 | 100–30000 | `Runtime::set_interrupt_handler` + 切片累计（桥入口结算切片） |
| memoryLimitMb | 32 | 4–256 | `Runtime::set_memory_limit` |
| maxToolCalls | 20 | 1–100 | 桥内计数，超限抛错 |
| maxSourceBytes | 32768 | 256–262144 | 入口校验 |
| maxLogBytes | 16384 | 256–131072 | console 桥内累计 |
| maxToolResultBytes | 524288 | 4096–4194304 | 桥返回前序列化计量 |
| maxOutputBytes | 65536 | 1024–1048576 | 返回值序列化计量 |
| maxConcurrentRuns | 4 | 1–32 | `tokio::sync::Semaphore` |

**终止保证**：纯 JS 死循环由 interrupt handler 打断（cpuTimeout）；上游工具挂起由 `timeout_tool_call`（桥内）+ 外层墙钟 timeout 兜底；内存超限由 QuickJS 分配器抛错。

## 3. 模块布局

```
src-tauri/src/smart_routing/code_mode.rs   # 单文件：types + runner + service（~800 行）
```

- `CodeModeSettings`（serde camelCase，挂 `SmartRoutingSettings.code_mode: Option<...>`，`#[serde(default)]` 向后兼容）
- `normalize()` 读时钳制（同 models.rs clamp 模式）
- `run_code(source, read_only, ctx)` → `CodeModeRunResult`
- `ctx`：`allowed: Option<Vec<String>>`、`group_gate: Option<GroupToolGate>`、`pinned_ref`、`policy`（从 bridge meta lane 透传）

## 4. 集成点

| 落点 | 改动 |
| --- | --- |
| `smart_routing/models.rs` | `code_mode` 字段 + clamp |
| `smart_routing/meta.rs` | `is_code_mode_tool()`；组过滤 retain 与 pin 名校验把 code-mode 名视同 meta（防泄漏） |
| `rmcp_bridge.rs` listing | `$smart` 分支追加 smart_code_execute(_read)（enabled + readOnlyVariant 门控） |
| `rmcp_bridge.rs` dispatch | `smart_group_direct` 排除 code-mode 名；meta lane 加 match 分支；**guard 豁免**：code-mode 调用跳过 `assert_safe(&args)`（code 字段是 JS 源码，模板字符串必误报；内层 tools.call 重入 handle_call_tool 走常规门控） |
| `Cargo.toml` | `rquickjs = { version = "0.14", features = ["futures"] }`（bindgen 不启用，用捆绑 C 源） |
| 设置 UI | `SmartRoutingSection` 加 Code Mode 段（开关 + 只读变体 + 4 个核心数值项；其余限额走默认） |
| locales ×6 | `settings.codeMode.*` |

**不暴露面**：builtin 服务器 listing（`builtin_meta_tools`）不含 code-mode（origin 同语义，仅 $smart 可达）；REST/Tauri 直调不提供（Tauri 面经 builtin，天然不含）。

## 5. 错误分类（origin taxonomy）

`CodeSandboxErrorKind`: `disabled / concurrency_limit / source_too_large / timeout / cpu_timeout / memory / tool_call_limit / tool_result_too_large / output_too_large / guest_error / bridge_error`。MCP 面映射：disabled→invalid_params、concurrency→`-32002` 语义文本、其余→invalid_params 带哨兵前缀 `[code-mode] `。

## 6. 测试计划

- Rust 单测：配置钳制/归一化、只读判定、unwrap 语义、字节帽、错误分类映射
- 集成单测（rquickjs 真跑）：hello world、console 捕获、tools.search/call 桥（mock ctx）、cpu 死循环打断、内存超限、并发信号量、toolCalls 计数、readOnly 拒绝
- 前端：SmartRoutingSection codeMode 段组件测试
- 验证：cargo check 0 错 0 警 / cargo test --lib / tsc 0 错 / vitest / build

## 7. 风险与边界

- rquickjs 0.14 编译捆绑 QuickJS C 源（cc），三平台 CI 均可编译；`parallel` feature 不启用（Runtime 非 Send 共享，每 run 独立 Runtime 于 spawn_blocking）
- 桥闭包内 `Handle::block_on`：运行于 spawn_blocking 线程，合法；上游挂起由 timeout_tool_call 兜底
- Phase 1 不做：模块加载（require/import）、定时器、fetch、持久化沙箱实例（每 run 新建 Runtime，冷启动 <10ms 可接受）
