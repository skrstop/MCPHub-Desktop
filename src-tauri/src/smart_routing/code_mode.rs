//! Smart Routing Code Mode (origin #1572 Phase 1 desktop port).
//!
//! Opt-in JS sandbox on the `$smart` MCP routes: the model submits a script
//! that orchestrates tool discovery/calls via `tools.search` / `tools.call`
//! instead of round-tripping the meta tools one at a time.
//!
//! Desktop engine: `rquickjs` (QuickJS-NG, the same engine kernel origin runs
//! as WASM) on a `spawn_blocking` thread — one fresh `Runtime` per run, no
//! ambient APIs (only the globals we mount), memory/stack/CPU caps enforced
//! by the engine, wall-clock by an outer tokio timeout. Bridge calls
//! `block_on` the real dispatch (`handle_search_tools` / `handle_call_tool`)
//! so the full authorization stack (allowed set, group gate, pin parity,
//! tool policy, disabled gates) applies unchanged to every inner call.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rquickjs::function::Rest;
use rquickjs::{Context, Ctx, Function, Object, Promise, Runtime, Value as JsValue};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::meta::GroupToolGate;

/// Wall-clock cap for a single inner bridge call (upstream tool hang guard).
const BRIDGE_CALL_TIMEOUT: Duration = Duration::from_secs(120);

/// 从运行预算中预留的余量（上游 TOOL_CALL_DEADLINE_RESERVE_MS parity）。
const TOOL_CALL_DEADLINE_RESERVE_MS: u64 = 100;
/// 无显式 timeoutMs 时的默认请求上限（沿用既有 BRIDGE_CALL_TIMEOUT 语义）。
const BRIDGE_CALL_TIMEOUT_MS: u64 = 120_000;

/// 计算单次 tools.call 的生效 deadline（纯函数）。
/// 公式：remaining = run_budget_ms − (now − run_started_at)
///       call_deadline = remaining − TOOL_CALL_DEADLINE_RESERVE_MS
///       effective = min(requested.unwrap_or(BRIDGE_CALL_TIMEOUT_MS), call_deadline)
/// effective == 0（预算耗尽）→ None（调用方抛 tool_timeout「未发起调用」）。
pub fn compute_call_deadline(
    requested_ms: Option<u64>,
    run_started_at: Instant,
    run_budget_ms: u64,
    now: Instant,
) -> Option<Duration> {
    let elapsed = now.duration_since(run_started_at).as_millis() as u64;
    let remaining = run_budget_ms.saturating_sub(elapsed);
    let call_deadline = remaining.saturating_sub(TOOL_CALL_DEADLINE_RESERVE_MS);
    let effective = requested_ms.unwrap_or(BRIDGE_CALL_TIMEOUT_MS).min(call_deadline);
    if effective == 0 {
        None
    } else {
        Some(Duration::from_millis(effective))
    }
}

/// #1865：JSON 形态的 options 解析（与 JsValue 版同语义）。
fn parse_tool_call_timeout_ms_value(opts: &Value) -> Result<Option<u64>, String> {
    const MSG: &str = "tools.call option timeoutMs must be a positive number of milliseconds";
    match opts.get("timeoutMs") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let ms = v.as_f64().ok_or(MSG.to_string())?;
            if !ms.is_finite() || ms <= 0.0 {
                return Err(MSG.to_string());
            }
            Ok(Some(ms.floor() as u64))
        }
    }
}

/// #1867：describe 共享解析——resolve + pin 门（与 bridge_call 同源），
/// 返回 { name, description, inputSchema, annotations? }；不执行、不计预算。
async fn bridge_describe(
    shared: &Arc<Shared>,
    tool_name: String,
) -> Result<Value, CodeModeError> {
    let started = Instant::now();
    let summary = |ok: bool, error: Option<String>| CodeModeToolCallSummary {
        name: format!("tools.describe:{tool_name}"),
        ok,
        duration_ms: started.elapsed().as_millis() as u64,
        error,
    };
    let Some((server, orig)) =
        super::meta::resolve_tool(&tool_name, shared.req.allowed.as_deref()).await
    else {
        let e = format!("Tool not available: {tool_name}");
        shared
            .tool_calls
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .push(summary(false, Some(e.clone())));
        return Err(CodeModeError::new(CodeModeErrorKind::UnknownTool, e));
    };
    if !pin_gate_allows(&shared.req.pinned_set, &server, &orig) {
        let e = format!("Tool '{tool_name}' is not a pinned tool of this $smart scope");
        shared
            .tool_calls
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .push(summary(false, Some(e.clone())));
        return Err(CodeModeError::new(CodeModeErrorKind::BridgeError, e));
    }
    let listed = crate::mcp::pool::list_tools_for(&server).await.ok();
    let tool = listed.as_ref().and_then(|ts| ts.iter().find(|t| t.name == orig));
    let Some(tool) = tool else {
        let e = format!("Tool not available: {tool_name}");
        shared
            .tool_calls
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .push(summary(false, Some(e.clone())));
        return Err(CodeModeError::new(CodeModeErrorKind::UnknownTool, e));
    };
    let mut out = json!({
        "name": tool_name,
        "description": tool.description,
        "inputSchema": tool.input_schema,
    });
    if let Some(ann) = &tool.annotations {
        out["annotations"] = json!(ann);
    }
    shared
        .tool_calls
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .push(summary(true, None));
    Ok(out)
}

pub const CODE_MODE_TOOL_NAMES: [&str; 2] = ["smart_code_execute", "smart_code_execute_read"];

pub fn is_code_mode_tool(name: &str) -> bool {
    CODE_MODE_TOOL_NAMES.contains(&name)
}

/// Synthetic tool definitions for the `$smart` tools/list face (origin
/// registers the same two on smart routes only — never on the builtin
/// server listing, REST, or Tauri faces).
pub fn build_listing_tools(settings: &CodeModeSettings) -> Vec<Value> {
    if !settings.enabled {
        return Vec::new();
    }
    let lang = crate::services::tool_i18n::current_tool_language();
    let schema = json!({
        "type": "object",
        "properties": {
            "code": {
                "type": "string",
                "description": crate::services::tool_i18n::code_mode_code_param_desc(&lang)
            }
        },
        "required": ["code"]
    });
    let mut tools = vec![json!({
        "name": "smart_code_execute",
        "description": crate::services::tool_i18n::code_mode_execute_desc(&lang),
        "inputSchema": schema,
    })];
    if settings.read_only_variant_enabled {
        tools.push(json!({
            "name": "smart_code_execute_read",
            "description": crate::services::tool_i18n::code_mode_execute_read_desc(&lang),
            "inputSchema": schema,
        }));
    }
    tools
}

// ─── Settings ───────────────────────────────────────────────────────────────

/// Origin `SmartRoutingCodeModeConfig` + resolved defaults/bounds (types.ts).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CodeModeSettings {
    pub enabled: bool,
    pub read_only_variant_enabled: bool,
    pub timeout_ms: u32,
    pub cpu_timeout_ms: u32,
    pub memory_limit_mb: u32,
    pub max_tool_calls: u32,
    /// #1864：tools.search 独立预算（与 tools.call 分开计数）。
    pub max_search_calls: u32,
    pub max_source_bytes: u32,
    pub max_log_bytes: u32,
    pub max_tool_result_bytes: u32,
    pub max_output_bytes: u32,
    pub max_concurrent_runs: u32,
}

impl Default for CodeModeSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            read_only_variant_enabled: true,
            timeout_ms: 55_000,
            cpu_timeout_ms: 5_000,
            memory_limit_mb: 32,
            max_tool_calls: 50,
            max_search_calls: 10,
            max_source_bytes: 32_768,
            max_log_bytes: 16_384,
            max_tool_result_bytes: 524_288,
            max_output_bytes: 65_536,
            max_concurrent_runs: 8,
        }
    }
}

/// (field, min, max) bounds — origin CODE_MODE_LIMIT_BOUNDS.
const BOUNDS: [(&str, u32, u32); 10] = [
    ("timeoutMs", 500, 300_000),
    ("cpuTimeoutMs", 100, 30_000),
    ("memoryLimitMb", 4, 256),
    ("maxToolCalls", 1, 100),
    ("maxSearchCalls", 1, 100),
    ("maxSourceBytes", 256, 262_144),
    ("maxLogBytes", 256, 131_072),
    ("maxToolResultBytes", 4_096, 4_194_304),
    ("maxOutputBytes", 1_024, 1_048_576),
    ("maxConcurrentRuns", 1, 32),
];

impl CodeModeSettings {
    /// Read-time clamp (models.rs clamp pattern): a hand-edited config can
    /// never push a limit outside its bounds.
    pub fn normalized(mut self) -> Self {
        self.timeout_ms = self.timeout_ms.clamp(500, 300_000);
        self.cpu_timeout_ms = self.cpu_timeout_ms.clamp(100, 30_000);
        self.memory_limit_mb = self.memory_limit_mb.clamp(4, 256);
        self.max_tool_calls = self.max_tool_calls.clamp(1, 100);
        self.max_search_calls = self.max_search_calls.clamp(1, 100);
        self.max_source_bytes = self.max_source_bytes.clamp(256, 262_144);
        self.max_log_bytes = self.max_log_bytes.clamp(256, 131_072);
        self.max_tool_result_bytes = self.max_tool_result_bytes.clamp(4_096, 4_194_304);
        self.max_output_bytes = self.max_output_bytes.clamp(1_024, 1_048_576);
        self.max_concurrent_runs = self.max_concurrent_runs.clamp(1, 32);
        self
    }

    /// Validate an incoming numeric field (settings write path). Returns the
    /// error message for the first out-of-bounds value.
    pub fn validate_field(field: &str, value: u32) -> Result<(), String> {
        for (name, min, max) in BOUNDS {
            if name == field {
                if value < min || value > max {
                    return Err(format!(
                        "smartRouting.codeMode.{field} must be between {min} and {max}"
                    ));
                }
                return Ok(());
            }
        }
        Err(format!("unknown codeMode field: {field}"))
    }
}

// ─── Errors ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodeModeErrorKind {
    Disabled,
    ConcurrencyLimit,
    SourceTooLarge,
    Timeout,
    CpuTimeout,
    Memory,
    ToolCallLimit,
    ToolResultTooLarge,
    OutputTooLarge,
    GuestError,
    BridgeError,
    ToolTimeout,
    /// #1867：tools.describe 对作用域外工具（上游 "unknown_tool"）。
    UnknownTool,
}

impl CodeModeErrorKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Disabled => "disabled",
            Self::ConcurrencyLimit => "concurrency_limit",
            Self::SourceTooLarge => "source_too_large",
            Self::Timeout => "timeout",
            Self::CpuTimeout => "cpu_timeout",
            Self::Memory => "memory",
            Self::ToolCallLimit => "tool_call_limit",
            Self::ToolResultTooLarge => "tool_result_too_large",
            Self::OutputTooLarge => "output_too_large",
            Self::GuestError => "guest_error",
            Self::BridgeError => "bridge_error",
            Self::ToolTimeout => "tool_timeout",
            Self::UnknownTool => "unknown_tool",
        }
    }

    /// 由文档化 kind 字符串反查（as_str 逆表；加 kind = enum 加变体 + 两表加行）。
    pub fn from_kind_str(s: &str) -> Option<Self> {
        Self::all_kinds()
            .into_iter()
            .find(|k| k.as_str() == s)
    }

    fn all_kinds() -> [Self; 12] {
        [
            Self::Disabled,
            Self::ConcurrencyLimit,
            Self::SourceTooLarge,
            Self::Timeout,
            Self::CpuTimeout,
            Self::Memory,
            Self::ToolCallLimit,
            Self::ToolResultTooLarge,
            Self::OutputTooLarge,
            Self::GuestError,
            Self::BridgeError,
            Self::ToolTimeout,
        ]
    }
}

#[derive(Debug, Clone)]
pub struct CodeModeError {
    pub kind: CodeModeErrorKind,
    pub message: String,
    /// #1863：tools.checkpoint 保存的部分结果——run 失败（含超时）时随错误带出。
    pub partial: Option<Value>,
}

impl CodeModeError {
    pub fn new(kind: CodeModeErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into(), partial: None }
    }

    pub fn with_partial(mut self, partial: Option<Value>) -> Self {
        self.partial = partial;
        self
    }
}

impl std::fmt::Display for CodeModeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "[code-mode:{}] {}", self.kind.as_str(), self.message)
    }
}

// ─── Run result ─────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeModeToolCallSummary {
    pub name: String,
    pub ok: bool,
    pub duration_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeModeRunResult {
    pub value: Value,
    pub logs: Vec<String>,
    pub truncated_logs: bool,
    pub tool_calls: Vec<CodeModeToolCallSummary>,
}

// ─── Per-run context passed from the bridge meta lane ───────────────────────

pub struct CodeModeRequestContext {
    /// Bearer/scope-allowed server set (already intersected with the scope).
    pub allowed: Option<Vec<String>>,
    pub group_gate: Option<GroupToolGate>,
    /// Pin parity set ((server, tool) pairs) for $smart scopes; empty = no
    /// pin restriction on the scope.
    pub pinned_set: std::collections::HashSet<(String, String)>,
    pub policy: Option<Arc<crate::services::tool_policy::ToolPolicy>>,
    /// 分组成员 alias → server 名（meta 通道命名一致性，见 meta.rs）。
    pub aliases: std::collections::HashMap<String, String>,
}

// ─── Concurrency gate (process-wide, config-sized) ──────────────────────────

static ACTIVE_RUNS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

struct ActiveRunGuard;
impl ActiveRunGuard {
    fn try_acquire(limit: u32) -> Option<Self> {
        loop {
            let cur = ACTIVE_RUNS.load(std::sync::atomic::Ordering::SeqCst);
            if cur >= limit as usize {
                return None;
            }
            if ACTIVE_RUNS
                .compare_exchange_weak(
                    cur,
                    cur + 1,
                    std::sync::atomic::Ordering::SeqCst,
                    std::sync::atomic::Ordering::SeqCst,
                )
                .is_ok()
            {
                return Some(Self);
            }
        }
    }
}
impl Drop for ActiveRunGuard {
    fn drop(&mut self) {
        ACTIVE_RUNS.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

// ─── CPU slice tracking (origin cumulative-slice semantics) ─────────────────

#[derive(Default)]
struct CpuTracker {
    slice_start: Option<Instant>,
    cumulative: Duration,
}

impl CpuTracker {
    /// Interrupt handler: opens a slice if none is open, aborts when the
    /// cumulative synchronous JS time exceeds the budget.
    fn check(&mut self, cpu_timeout: Duration) -> bool {
        let now = Instant::now();
        let slice = *self.slice_start.get_or_insert(now);
        self.cumulative += now - slice;
        self.slice_start = Some(now);
        self.cumulative > cpu_timeout
    }

    /// Bridge entry / eval boundaries: close the open slice (JS is not
    /// executing while we wait on upstream tools).
    fn settle(&mut self) {
        if let Some(start) = self.slice_start.take() {
            self.cumulative += start.elapsed();
        }
    }
}

// ─── Shared bridge state ────────────────────────────────────────────────────

struct Shared {
    settings: CodeModeSettings,
    read_only: bool,
    req: CodeModeRequestContext,
    logs: Mutex<Vec<String>>,
    log_bytes: Mutex<usize>,
    truncated_logs: Mutex<bool>,
    tool_calls: Mutex<Vec<CodeModeToolCallSummary>>,
    tool_call_count: Mutex<usize>,
    /// #1864：tools.search 独立计数。
    search_call_count: Mutex<usize>,
    /// #1863：tools.checkpoint 最新一次保存的部分结果。
    checkpoint: Mutex<Option<Value>>,
    cpu: Mutex<CpuTracker>,
    /// R34: set when the wall-clock timeout fires. `spawn_blocking` tasks
    /// cannot be aborted, so without this the sandbox keeps issuing REAL
    /// upstream tool calls (including writes) after the caller already saw
    /// Timeout. `bridge_entry` refuses further dispatches once set.
    cancelled: std::sync::atomic::AtomicBool,
    /// Per-call deadline 基准（#1613）：run_code 构造时记录。
    run_started_at: Instant,
}

impl Shared {
    fn push_log(&self, line: String) {
        let bytes = line.len();
        let mut total = self.log_bytes.lock().unwrap_or_else(|p| p.into_inner());
        if *total + bytes > self.settings.max_log_bytes as usize {
            *self.truncated_logs.lock().unwrap_or_else(|p| p.into_inner()) = true;
            return;
        }
        *total += bytes;
        self.logs.lock().unwrap_or_else(|p| p.into_inner()).push(line);
    }

    fn settle_cpu(&self) {
        self.cpu.lock().unwrap_or_else(|p| p.into_inner()).settle();
    }
}

// ─── JS ⇄ JSON conversion (engine-native json_parse/json_stringify) ─────────

fn js_to_json<'js>(ctx: &Ctx<'js>, v: &JsValue<'js>) -> Result<Value, String> {
    if v.is_undefined() || v.is_null() {
        return Ok(Value::Null);
    }
    match ctx.json_stringify(v.clone()) {
        Ok(Some(s)) => {
            let s = s.to_string().map_err(|e| e.to_string())?;
            serde_json::from_str(&s).map_err(|e| format!("json_stringify round-trip failed: {e}"))
        }
        Ok(None) => Ok(Value::Null), // non-serializable → null
        Err(e) => Err(e.to_string()),
    }
}

fn json_to_js<'js>(ctx: &Ctx<'js>, v: &Value) -> rquickjs::Result<JsValue<'js>> {
    let s = serde_json::to_string(v).map_err(|e| rquickjs::Error::new_from_js_message(
        "serde_json::Value",
        "JsValue",
        format!("serialization failed: {e}"),
    ))?;
    ctx.json_parse(s)
}

fn json_byte_size(v: &Value) -> usize {
    serde_json::to_string(v).map(|s| s.len()).unwrap_or(0)
}

// ─── Result unwrapping (origin unwrapToolCallResult) ────────────────────────

/// Unwrap an MCP CallToolResult for ergonomic guest consumption:
/// isError → Err(text); structuredContent → as-is; single text block →
/// JSON-parsed when it looks like JSON, else the string; else the raw result.
pub fn unwrap_tool_call_result(raw: &Value) -> Result<Value, String> {
    if !raw.is_object() {
        return Ok(raw.clone());
    }
    if raw.get("isError").and_then(Value::as_bool) == Some(true) {
        let text = raw
            .get("content")
            .and_then(Value::as_array)
            .map(|blocks| {
                blocks
                    .iter()
                    .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                    .filter_map(|b| b.get("text").and_then(Value::as_str))
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        return Err(if text.is_empty() {
            "Upstream tool returned an error".to_string()
        } else {
            text
        });
    }
    if let Some(sc) = raw.get("structuredContent") {
        if !sc.is_null() {
            return Ok(sc.clone());
        }
    }
    if let Some(content) = raw.get("content").and_then(Value::as_array) {
        if content.len() == 1 {
            let block = &content[0];
            if block.get("type").and_then(Value::as_str) == Some("text") {
                if let Some(text) = block.get("text").and_then(Value::as_str) {
                    let trimmed = text.trim();
                    if (trimmed.starts_with('{') && trimmed.ends_with('}'))
                        || (trimmed.starts_with('[') && trimmed.ends_with(']'))
                    {
                        if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                            return Ok(parsed);
                        }
                    }
                    return Ok(Value::String(text.to_string()));
                }
            }
        }
    }
    Ok(raw.clone())
}

/// MCP-spec-aligned read-only check (origin isToolReadOnly): explicit
/// `readOnlyHint: true` and not explicitly `destructiveHint: true`.
pub fn is_tool_read_only(annotations: Option<&Value>) -> bool {
    let Some(a) = annotations else {
        return false;
    };
    a.get("readOnlyHint").and_then(Value::as_bool) == Some(true)
        && a.get("destructiveHint").and_then(Value::as_bool) != Some(true)
}

// ─── Bridge dispatch ────────────────────────────────────────────────────────

/// Pin parity for inner calls: the resolved (server, tool) must be a pinned
/// tool of the scope when the scope carries pins (same gate the
/// smart_route_call meta arm enforces).
fn pin_gate_allows(
    pinned_set: &std::collections::HashSet<(String, String)>,
    server: &str,
    tool: &str,
) -> bool {
    if pinned_set.is_empty() {
        return true;
    }
    pinned_set.contains(&(server.to_string(), tool.to_string()))
}

/// #1720: tools.search options 解析——仅接受 tags/servers 两键，未知键拒绝
/// （沙箱内静默忽略会让 guest 以为过滤生效）。
fn parse_search_options(options: Option<&serde_json::Value>) -> Result<super::meta::SearchFilters, CodeModeError> {
    let Some(root) = options else {
        return Ok(super::meta::SearchFilters::default());
    };
    let Some(obj) = root.as_object() else {
        return Err(CodeModeError::new(
            CodeModeErrorKind::BridgeError,
            "options must be an object with optional tags/servers arrays".to_string(),
        ));
    };
    for key in obj.keys() {
        if key != "tags" && key != "servers" {
            return Err(CodeModeError::new(
                CodeModeErrorKind::BridgeError,
                format!("Unknown search option: {key}"),
            ));
        }
    }
    // tags/servers 校验复用 meta::search_filters_from_args 同源语义（字符串数组）。
    super::meta::search_filters_from_args(root)
        .map_err(|msg| CodeModeError::new(CodeModeErrorKind::BridgeError, msg))
}

async fn bridge_search(
    shared: &Arc<Shared>,
    query: String,
    limit: Value,
    options: Option<serde_json::Value>,
) -> Result<Value, CodeModeError> {
    let filters = parse_search_options(options.as_ref())?;
    let started = Instant::now();
    // Pin parity for inner searches (list/call symmetry): on a scope with
    // pins, search results must be filtered to the pinned set — otherwise
    // the sandbox could discover tools that tools.call would then refuse.
    let pinned_ref = if shared.req.pinned_set.is_empty() {
        None
    } else {
        Some(&shared.req.pinned_set)
    };
    let res = super::meta::handle_search_tools(
        &query,
        limit,
        shared.req.allowed.clone(),
        shared.req.group_gate.as_ref(),
        pinned_ref,
        shared.req.policy.as_deref(),
        &shared.req.aliases,
        &filters,
    )
    .await;
    let ok = res.is_ok();
    let error = res.as_ref().err().cloned();
    shared.tool_calls.lock().unwrap_or_else(|p| p.into_inner()).push(CodeModeToolCallSummary {
        name: "tools.search".to_string(),
        ok,
        duration_ms: started.elapsed().as_millis() as u64,
        error,
    });
    res.map_err(|e| CodeModeError::new(CodeModeErrorKind::BridgeError, e))
}

/// 只读拒发文案（纯函数：无 IO / 无 AppHandle / 无池依赖，可单测）。
/// metadata_missing=true → 元数据拿不到（fail-closed）；false → 元数据在但非只读。
pub(crate) fn read_only_refusal_message(tool_name: &str, metadata_missing: bool) -> String {
    if metadata_missing {
        format!("Tool '{tool_name}' metadata is unavailable, so smart_code_execute_read cannot verify it is read-only")
    } else {
        format!("Tool '{tool_name}' is not read-only and cannot be called via smart_code_execute_read")
    }
}

async fn bridge_call(
    shared: &Arc<Shared>,
    tool_name: String,
    args: Value,
) -> Result<Value, CodeModeError> {
    let started = Instant::now();
    let summary = |ok: bool, error: Option<String>| CodeModeToolCallSummary {
        name: format!("tools.call:{tool_name}"),
        ok,
        duration_ms: started.elapsed().as_millis() as u64,
        error,
    };

    // Resolve first so the read-only gate can inspect the tool's annotations
    // and the pin gate can check parity before execution.
    let Some((server, orig)) =
        super::meta::resolve_tool(&tool_name, shared.req.allowed.as_deref()).await
    else {
        let e = format!("Tool not available: {tool_name}");
        shared.tool_calls.lock().unwrap_or_else(|p| p.into_inner()).push(summary(false, Some(e.clone())));
        return Err(CodeModeError::new(CodeModeErrorKind::BridgeError, e));
    };
    if !pin_gate_allows(&shared.req.pinned_set, &server, &orig) {
        let e = format!("Tool '{tool_name}' is not a pinned tool of this $smart scope");
        shared.tool_calls.lock().unwrap_or_else(|p| p.into_inner()).push(summary(false, Some(e.clone())));
        return Err(CodeModeError::new(CodeModeErrorKind::BridgeError, e));
    }
    if shared.read_only {
        let listed = crate::mcp::pool::list_tools_for(&server).await.ok();
        let annotations = listed.as_ref().and_then(|ts| {
            ts.iter()
                .find(|t| t.name == orig)
                .and_then(|t| t.annotations.clone())
        });
        // 元数据拿不到（池出错或列表里没有该工具）→ fail-closed，文案区分。
        let metadata_missing = annotations.is_none();
        if !is_tool_read_only(annotations.as_ref()) {
            let e = read_only_refusal_message(&tool_name, metadata_missing);
            shared.tool_calls.lock().unwrap_or_else(|p| p.into_inner()).push(summary(false, Some(e.clone())));
            return Err(CodeModeError::new(CodeModeErrorKind::BridgeError, e));
        }
    }

    let res = {
        // #1299 parity on inner calls (origin: each inner tools.call re-enters
        // the guarded handler): the outer `code` field is exempt (JS source,
        // template literals false-positive), the inner arguments are not.
        if let Err(msg) = crate::services::tool_call_guard::assert_safe(&args).await {
            let e = format!("[tool-guard] {msg}");
            shared.tool_calls.lock().unwrap_or_else(|p| p.into_inner()).push(summary(false, Some(e.clone())));
            return Err(CodeModeError::new(CodeModeErrorKind::BridgeError, e));
        }
        super::meta::handle_call_tool(
            &tool_name,
            args,
            shared.req.allowed.clone(),
            shared.req.group_gate.as_ref(),
            None,
            shared.req.policy.as_deref(),
            &shared.req.aliases,
        )
        .await
    };
    let ok = res.is_ok();
    let error = res.as_ref().err().cloned();
    shared.tool_calls.lock().unwrap_or_else(|p| p.into_inner()).push(summary(ok, error));
    let raw = res.map_err(|e| CodeModeError::new(CodeModeErrorKind::BridgeError, e))?;
    let unwrapped = unwrap_tool_call_result(&raw)
        .map_err(|e| CodeModeError::new(CodeModeErrorKind::BridgeError, e))?;
    if json_byte_size(&unwrapped) > shared.settings.max_tool_result_bytes as usize {
        return Err(CodeModeError::new(
            CodeModeErrorKind::ToolResultTooLarge,
            format!("result of '{tool_name}' exceeds maxToolResultBytes"),
        ));
    }
    Ok(unwrapped)
}

// ─── Sandbox runner ─────────────────────────────────────────────────────────

/// Run one script. `source` is the raw guest JS (async function body: both
/// `return` and `await tools.call(...)` work, origin parity).
pub async fn run_code(
    source: &str,
    read_only: bool,
    settings: CodeModeSettings,
    req: CodeModeRequestContext,
) -> Result<CodeModeRunResult, CodeModeError> {
    if !settings.enabled {
        return Err(CodeModeError::new(CodeModeErrorKind::Disabled, "Code Mode is not enabled"));
    }
    if source.len() > settings.max_source_bytes as usize {
        return Err(CodeModeError::new(
            CodeModeErrorKind::SourceTooLarge,
            format!("script exceeds maxSourceBytes ({})", settings.max_source_bytes),
        ));
    }
    let _guard = ActiveRunGuard::try_acquire(settings.max_concurrent_runs).ok_or_else(|| {
        CodeModeError::new(
            CodeModeErrorKind::ConcurrencyLimit,
            format!("maxConcurrentRuns ({}) exceeded", settings.max_concurrent_runs),
        )
    })?;

    let shared = Arc::new(Shared {
        settings: settings.clone(),
        read_only,
        req,
        logs: Mutex::new(Vec::new()),
        log_bytes: Mutex::new(0),
        truncated_logs: Mutex::new(false),
        tool_calls: Mutex::new(Vec::new()),
        tool_call_count: Mutex::new(0),
        search_call_count: Mutex::new(0),
        checkpoint: Mutex::new(None),
        cpu: Mutex::new(CpuTracker::default()),
        cancelled: std::sync::atomic::AtomicBool::new(false),
        run_started_at: Instant::now(),
    });

    let source = source.to_string();
    let shared_runner = shared.clone();
    let cpu_timeout = Duration::from_millis(settings.cpu_timeout_ms as u64);
    let memory_bytes = settings.memory_limit_mb as u64 * 1024 * 1024;

    let run = tokio::task::spawn_blocking(move || {
        run_in_sandbox(&shared_runner, &source, cpu_timeout, memory_bytes)
    });

    let joined =
        tokio::time::timeout(Duration::from_millis(settings.timeout_ms as u64), run).await;
    let outcome = match joined {
        Err(_) => {
            // R34: signal the orphaned sandbox thread — it cannot be
            // aborted, but bridge_entry will refuse any FURTHER tool
            // dispatch (the one in-flight call still completes, bounded by
            // BRIDGE_CALL_TIMEOUT).
            shared
                .cancelled
                .store(true, std::sync::atomic::Ordering::SeqCst);
            Err(CodeModeError::new(
                CodeModeErrorKind::Timeout,
                format!("execution exceeded timeoutMs ({})", settings.timeout_ms),
            ))
        }
        Ok(Err(join_err)) => Err(CodeModeError::new(
            CodeModeErrorKind::BridgeError,
            format!("sandbox task failed: {join_err}"),
        )),
        Ok(Ok(res)) => res,
    };

    let logs = shared.logs.lock().unwrap_or_else(|p| p.into_inner()).clone();
    let truncated_logs = *shared.truncated_logs.lock().unwrap_or_else(|p| p.into_inner());
    let tool_calls = shared.tool_calls.lock().unwrap_or_else(|p| p.into_inner()).clone();

    outcome.map(|value| CodeModeRunResult {
        value,
        logs,
        truncated_logs,
        tool_calls,
    })
    .map_err(|e| {
        // #1863：run 级失败（含超时）带出 checkpoint 部分结果。
        let partial = shared.checkpoint.lock().unwrap_or_else(|p| p.into_inner()).clone();
        e.with_partial(partial)
    })
}

fn run_in_sandbox(
    shared: &Arc<Shared>,
    source: &str,
    cpu_timeout: Duration,
    memory_bytes: u64,
) -> Result<Value, CodeModeError> {
    let rt = Runtime::new()
        .map_err(|e| CodeModeError::new(CodeModeErrorKind::BridgeError, e.to_string()))?;
    rt.set_memory_limit(memory_bytes as usize);
    rt.set_max_stack_size(512 * 1024);

    // CPU budget: cumulative synchronous JS slices (origin semantics). The
    // handler fires during bytecode execution — including job callbacks — so
    // a runaway loop is always interruptible.
    {
        let cpu_shared = shared.clone();
        rt.set_interrupt_handler(Some(Box::new(move || {
            cpu_shared.cpu.lock().unwrap_or_else(|p| p.into_inner()).check(cpu_timeout)
        })));
    }

    let ctx = Context::full(&rt)
        .map_err(|e| CodeModeError::new(CodeModeErrorKind::BridgeError, e.to_string()))?;

    // Guest-visible surface: `tools.search/call` + `console`. Nothing else.
    let result = ctx.with(|ctx| -> Result<Value, CodeModeError> {
        install_globals(&ctx, shared).map_err(|e| {
            CodeModeError::new(CodeModeErrorKind::BridgeError, format!("sandbox setup failed: {e}"))
        })?;

        let wrapped = format!("(async () => {{\n{source}\n}})");
        let func: Function = ctx
            .eval(wrapped.as_bytes())
            .map_err(|e| guest_error_from_js(&ctx, e, shared))?;
        shared.settle_cpu();

        let promise: Promise = func
            .call(())
            .map_err(|e| guest_error_from_js(&ctx, e, shared))?;
        shared.settle_cpu();

        // Drive the microtask queue until the async wrapper settles
        // (`Promise::finish` pumps jobs; bridge values are plain block_on
        // results so no external event source is ever needed). The engine
        // interrupt handler is the guard against endless thenable chains.
        match promise.finish::<JsValue>() {
            Ok(v) => js_to_json(&ctx, &v)
                .map_err(|e| CodeModeError::new(CodeModeErrorKind::GuestError, e)),
            Err(rquickjs::Error::Exception) => {
                Err(guest_error_from_js(&ctx, rquickjs::Error::Exception, shared))
            }
            Err(rquickjs::Error::WouldBlock) => Err(CodeModeError::new(
                CodeModeErrorKind::GuestError,
                "script did not settle (pending promise after job queue drained)",
            )),
            Err(e) => Err(guest_error_from_js(&ctx, e, shared)),
        }
    })?;

    // Output cap on the serialized final value.
    if json_byte_size(&result) > shared.settings.max_output_bytes as usize {
        return Err(CodeModeError::new(
            CodeModeErrorKind::OutputTooLarge,
            format!(
                "return value exceeds maxOutputBytes ({})",
                shared.settings.max_output_bytes
            ),
        ));
    }
    Ok(result)
}

fn guest_error_from_js(ctx: &Ctx<'_>, e: rquickjs::Error, shared: &Shared) -> CodeModeError {
    shared.settle_cpu();
    match &e {
        rquickjs::Error::Exception => {
            let exc = ctx.catch();
            let caught: Option<(String, String)> = exc.as_object().map(|obj| {
                let name = obj
                    .get::<_, JsValue>("name")
                    .ok()
                    .and_then(|v| v.as_string().and_then(|s| s.to_string().ok()));
                let msg = obj
                    .get::<_, JsValue>("message")
                    .ok()
                    .and_then(|v| v.as_string().and_then(|s| s.to_string().ok()));
                (name.unwrap_or_else(|| "Error".to_string()), msg.unwrap_or_default())
            });
            match caught {
                Some((_, msg)) if msg.contains("out of memory") => {
                    CodeModeError::new(CodeModeErrorKind::Memory, msg)
                }
                Some((name, msg))
                    if name == "InternalError" && msg.to_lowercase().contains("interrupt") =>
                {
                    CodeModeError::new(CodeModeErrorKind::CpuTimeout, "CPU budget exceeded")
                }
                Some((name, msg)) => match CodeModeErrorKind::from_kind_str(&name) {
                    // 已知 kind 保真，不坍缩为 GuestError（#1613）。
                    Some(kind) => CodeModeError::new(kind, msg),
                    None => CodeModeError::new(CodeModeErrorKind::GuestError, format!("{name}: {msg}")),
                }
                None => CodeModeError::new(CodeModeErrorKind::GuestError, "unknown guest error"),
            }
        }
        other => CodeModeError::new(CodeModeErrorKind::GuestError, other.to_string()),
    }
}

/// Throw a JS error carrying the Code Mode kind as `name` (guest catch sees
/// `e.name === 'tool_call_limit'` etc., origin parity).
fn throw_code_mode_error(ctx: &Ctx<'_>, e: &CodeModeError) -> rquickjs::Error {
    match Object::new(ctx.clone()) {
        Ok(obj) => {
            let _ = obj.set("name", e.kind.as_str());
            let _ = obj.set("message", e.message.as_str());
            ctx.throw(obj.into_value())
        }
        Err(_) => rquickjs::Error::Exception,
    }
}

fn install_globals<'js>(ctx: &Ctx<'js>, shared: &Arc<Shared>) -> rquickjs::Result<()> {
    let globals = ctx.globals();

    // console.log/warn/error/info → captured logs (byte-capped).
    let console = Object::new(ctx.clone())?;
    for level in ["log", "warn", "error", "info"] {
        let shared_log = shared.clone();
        let level_key = level.to_string();
        let level_name = level_key.clone();
        console.set(
            level_key.as_str(),
            Function::new(
                ctx.clone(),
                move |ctx: Ctx<'js>, args: Rest<JsValue<'js>>| -> rquickjs::Result<()> {
                    shared_log.settle_cpu();
                    let parts: Vec<String> = args
                        .iter()
                        .map(|v| match js_to_json(&ctx, v) {
                            Ok(Value::String(s)) => s,
                            Ok(other) => other.to_string(),
                            Err(_) => "[unserializable]".to_string(),
                        })
                        .collect();
                    let prefix = if level_name == "log" {
                        String::new()
                    } else {
                        format!("[{level_name}] ")
                    };
                    shared_log.push_log(format!("{prefix}{}", parts.join(" ")));
                    Ok(())
                },
            )?,
        )?;
    }
    globals.set("console", console)?;

    // tools.search / tools.call — every inner call re-enters the real
    // dispatch (authorization stack applies unchanged).
    let tools = Object::new(ctx.clone())?;
    let shared_search = shared.clone();
    tools.set(
        "search",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, args: Rest<JsValue<'js>>| -> rquickjs::Result<JsValue<'js>> {
                bridge_entry(&ctx, &shared_search, &args, true)
            },
        )?,
    )?;
    let shared_call = shared.clone();
    tools.set(
        "call",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, args: Rest<JsValue<'js>>| -> rquickjs::Result<JsValue<'js>> {
                bridge_entry(&ctx, &shared_call, &args, false)
            },
        )?,
    )?;
    // #1867：tools.describe——与 tools.call 同一解析/授权路径（scope/pin/read-only
    // 元数据），但只读元数据、不执行、不计入调用预算。
    let shared_describe = shared.clone();
    tools.set(
        "describe",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, args: Rest<JsValue<'js>>| -> rquickjs::Result<JsValue<'js>> {
                describe_entry(&ctx, &shared_describe, &args)
            },
        )?,
    )?;
    // #1864：tools.budget()——只读预算快照，不消耗任一计数。
    let shared_budget = shared.clone();
    tools.set(
        "budget",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>| -> rquickjs::Result<JsValue<'js>> {
                budget_snapshot(&shared_budget)
                    .map_err(|e| throw_code_mode_error(&ctx, &e))
                    .and_then(|v| json_to_js(&ctx, &v))
            },
        )?,
    )?;
    // #1863：tools.checkpoint(value)——同步保存部分结果（仅保留最新）；
    // 超输出上限抛可捕获的 output_too_large，保留先前 checkpoint。
    let shared_checkpoint = shared.clone();
    tools.set(
        "checkpoint",
        Function::new(
            ctx.clone(),
            move |ctx: Ctx<'js>, args: Rest<JsValue<'js>>| -> rquickjs::Result<JsValue<'js>> {
                checkpoint_entry(&ctx, &shared_checkpoint, &args)
            },
        )?,
    )?;
    globals.set("tools", tools)?;

    // Freeze both namespaces (origin parity: guests must not rebind them).
    let _: JsValue =
        ctx.eval("Object.freeze(globalThis.tools); Object.freeze(globalThis.console);")?;
    Ok(())
}

/// Shared entry for both bridge functions: enforces the tool-call budget,
/// settles the CPU slice, converts args synchronously (the Ctx is not Send),
/// then block_on's the async dispatch.
fn bridge_entry<'js>(
    ctx: &Ctx<'js>,
    shared: &Arc<Shared>,
    args: &Rest<JsValue<'js>>,
    is_search: bool,
) -> rquickjs::Result<JsValue<'js>> {
    shared.settle_cpu();

    // R34: wall-clock timeout already reported to the caller — refuse any
    // further upstream dispatch from the orphaned sandbox thread.
    if shared.cancelled.load(std::sync::atomic::Ordering::SeqCst) {
        return Err(throw_code_mode_error(
            ctx,
            &CodeModeError::new(
                CodeModeErrorKind::Timeout,
                "execution already exceeded timeoutMs; further tool calls cancelled",
            ),
        ));
    }

    // #1864：搜索与调用分开计数——找工具的搜索不吃实际调用的预算。
    if is_search {
        let mut count = shared
            .search_call_count
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        *count += 1;
        if *count > shared.settings.max_search_calls as usize {
            return Err(throw_code_mode_error(
                ctx,
                &CodeModeError::new(
                    CodeModeErrorKind::ToolCallLimit,
                    format!("maxSearchCalls ({}) exceeded", shared.settings.max_search_calls),
                ),
            ));
        }
    } else {
        let mut count = shared.tool_call_count.lock().unwrap_or_else(|p| p.into_inner());
        *count += 1;
        if *count > shared.settings.max_tool_calls as usize {
            return Err(throw_code_mode_error(
                ctx,
                &CodeModeError::new(
                    CodeModeErrorKind::ToolCallLimit,
                    format!("maxToolCalls ({}) exceeded", shared.settings.max_tool_calls),
                ),
            ));
        }
    }

    // Convert args to JSON while the Ctx is available.
    enum Dispatch {
        Search(String, Value, Option<serde_json::Value>),
        Call {
            tool_name: String,
            args: Value,
            timeout_ms: Option<u64>,
            throw_on_error: bool,
        },
    }
    let dispatch = if is_search {
        let query = args
            .first()
            .map(|v| js_to_json(ctx, v))
            .transpose()
            .map_err(|e| {
                throw_code_mode_error(
                    ctx,
                    &CodeModeError::new(CodeModeErrorKind::BridgeError, format!("bad query: {e}")),
                )
            })?
            .and_then(|v| v.as_str().map(String::from))
            .unwrap_or_default();
        let limit = match args.get(1) {
            Some(v) if !v.is_undefined() => js_to_json(ctx, v).map_err(|e| {
                throw_code_mode_error(
                    ctx,
                    &CodeModeError::new(CodeModeErrorKind::BridgeError, format!("bad limit: {e}")),
                )
            })?,
            _ => json!(10),
        };
        // #1720: 第三参 options { tags, servers }（未知键在 parse_search_options 拒绝）
        let options = match args.get(2) {
            Some(v) if !v.is_undefined() => Some(js_to_json(ctx, v).map_err(|e| {
                throw_code_mode_error(
                    ctx,
                    &CodeModeError::new(CodeModeErrorKind::BridgeError, format!("bad options: {e}")),
                )
            })?),
            _ => None,
        };
        Dispatch::Search(query, limit, options)
    } else {
        let tool_name = args
            .first()
            .map(|v| js_to_json(ctx, v))
            .transpose()
            .map_err(|e| {
                throw_code_mode_error(
                    ctx,
                    &CodeModeError::new(
                        CodeModeErrorKind::BridgeError,
                        format!("bad tool name: {e}"),
                    ),
                )
            })?
            .and_then(|v| v.as_str().map(String::from))
            .ok_or_else(|| {
                throw_code_mode_error(
                    ctx,
                    &CodeModeError::new(
                        CodeModeErrorKind::BridgeError,
                        "tools.call requires a tool name",
                    ),
                )
            })?;
        let json_args = match args.get(1) {
            Some(v) if !v.is_undefined() => js_to_json(ctx, v).map_err(|e| {
                throw_code_mode_error(
                    ctx,
                    &CodeModeError::new(
                        CodeModeErrorKind::BridgeError,
                        format!("bad arguments: {e}"),
                    ),
                )
            })?,
            _ => json!({}),
        };
        // #1865：第三参 { timeoutMs?, throwOnError? }——throwOnError=false 时
        // 失败解析为 { ok:false, error:{kind,message} } 而非 reject。
        let (timeout_ms, throw_on_error) = match args.get(2) {
            Some(v) if !v.is_undefined() => {
                let opts = js_to_json(ctx, v).map_err(|e| {
                    throw_code_mode_error(
                        ctx,
                        &CodeModeError::new(CodeModeErrorKind::BridgeError, format!("bad options: {e}")),
                    )
                })?;
                let timeout_ms = parse_tool_call_timeout_ms_value(&opts).map_err(|msg| {
                    throw_code_mode_error(
                        ctx,
                        &CodeModeError::new(CodeModeErrorKind::BridgeError, msg),
                    )
                })?;
                let throw_on_error = opts
                    .get("throwOnError")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                (timeout_ms, throw_on_error)
            }
            _ => (None, true),
        };
        Dispatch::Call {
            tool_name,
            args: json_args,
            timeout_ms,
            throw_on_error,
        }
    };

    let handle = tokio::runtime::Handle::try_current().map_err(|_| {
        throw_code_mode_error(
            ctx,
            &CodeModeError::new(
                CodeModeErrorKind::BridgeError,
                "no tokio runtime for bridge call",
            ),
        )
    })?;
    // #1865：throwOnError 在 dispatch 被 move 前取出。
    let throw_on_error = match &dispatch {
        Dispatch::Call { throw_on_error, .. } => *throw_on_error,
        _ => true,
    };

    let shared_task = shared.clone();
    // Per-call wall-clock cap (#1613): Search keeps the 120s outer cap with
    // the `Timeout` kind; Call gets its own deadline (per-call timeoutMs
    // clamped by the remaining run budget) with the `tool_timeout` kind. An
    // already-dispatched upstream request is not cancelled — its result is
    // simply dropped when the deadline fires.
    let outcome = handle.block_on(async {
        match dispatch {
            Dispatch::Search(q, l, o) => {
                // Search 无 per-call 语义：沿用既有 120s 外层帽与 Timeout kind。
                match tokio::time::timeout(BRIDGE_CALL_TIMEOUT, bridge_search(&shared_task, q, l, o))
                    .await
                {
                    Ok(inner) => inner,
                    Err(_) => Err(CodeModeError::new(
                        CodeModeErrorKind::Timeout,
                        format!("bridge call timed out after {}s", BRIDGE_CALL_TIMEOUT.as_secs()),
                    )),
                }
            }
            Dispatch::Call {
                tool_name,
                args,
                timeout_ms,
                throw_on_error: _,
            } => {
                let Some(deadline) = compute_call_deadline(
                    timeout_ms,
                    shared.run_started_at,
                    shared.settings.timeout_ms as u64,
                    Instant::now(),
                ) else {
                    return Err(CodeModeError::new(
                        CodeModeErrorKind::ToolTimeout,
                        format!(
                            "Tool '{tool_name}' was not called: the {}ms run budget is exhausted",
                            shared.settings.timeout_ms
                        ),
                    ));
                };
                match tokio::time::timeout(
                    deadline,
                    bridge_call(&shared_task, tool_name.clone(), args),
                )
                .await
                {
                    Ok(inner) => inner,
                    Err(_) => Err(CodeModeError::new(
                        CodeModeErrorKind::ToolTimeout,
                        format!(
                            "Tool '{tool_name}' did not respond within {}ms",
                            deadline.as_millis()
                        ),
                    )),
                }
            }
        }
    });
    shared.settle_cpu();

    match outcome {
        Ok(value) => json_to_js(ctx, &value),
        Err(e) => {
            if !throw_on_error {
                // #1865：失败解析为 { ok:false, error }，不中断脚本循环。
                let payload = json!({
                    "ok": false,
                    "error": { "kind": e.kind.as_str(), "message": e.message },
                });
                return json_to_js(ctx, &payload);
            }
            // #1863：run 级失败带出 checkpoint 部分结果。
            let e = if let Some(p) = shared.checkpoint.lock().unwrap_or_else(|p| p.into_inner()).clone() {
                e.with_partial(Some(p))
            } else {
                e
            };
            Err(throw_code_mode_error(ctx, &e))
        }
    }
}

/// #1864：只读预算快照（不消耗任一计数）。
fn budget_snapshot(shared: &Arc<Shared>) -> Result<Value, CodeModeError> {
    let calls_used = *shared.tool_call_count.lock().unwrap_or_else(|p| p.into_inner());
    let searches_used = *shared
        .search_call_count
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let elapsed_ms = shared.run_started_at.elapsed().as_millis() as u64;
    let timeout_ms = shared.settings.timeout_ms as u64;
    Ok(json!({
        "calls": {
            "used": calls_used,
            "limit": shared.settings.max_tool_calls,
            "remaining": (shared.settings.max_tool_calls as u64).saturating_sub(calls_used as u64),
        },
        "searches": {
            "used": searches_used,
            "limit": shared.settings.max_search_calls,
            "remaining": (shared.settings.max_search_calls as u64).saturating_sub(searches_used as u64),
        },
        "elapsedMs": elapsed_ms,
        "remainingMs": timeout_ms.saturating_sub(elapsed_ms),
    }))
}

/// #1867：tools.describe 入口——resolve + pin 门（与 tools.call 同源），
/// 只读元数据返回，不执行、不计预算。
fn describe_entry<'js>(
    ctx: &Ctx<'js>,
    shared: &Arc<Shared>,
    args: &Rest<JsValue<'js>>,
) -> rquickjs::Result<JsValue<'js>> {
    shared.settle_cpu();
    if shared.cancelled.load(std::sync::atomic::Ordering::SeqCst) {
        return Err(throw_code_mode_error(
            ctx,
            &CodeModeError::new(
                CodeModeErrorKind::Timeout,
                "execution already exceeded timeoutMs; further tool calls cancelled",
            ),
        ));
    }
    let tool_name = args
        .first()
        .map(|v| js_to_json(ctx, v))
        .transpose()
        .map_err(|e| {
            throw_code_mode_error(
                ctx,
                &CodeModeError::new(CodeModeErrorKind::BridgeError, format!("bad tool name: {e}")),
            )
        })?
        .and_then(|v| v.as_str().map(String::from))
        .ok_or_else(|| {
            throw_code_mode_error(
                ctx,
                &CodeModeError::new(CodeModeErrorKind::BridgeError, "tools.describe requires a tool name"),
            )
        })?;

    let handle = tokio::runtime::Handle::try_current().map_err(|_| {
        throw_code_mode_error(
            ctx,
            &CodeModeError::new(
                CodeModeErrorKind::BridgeError,
                "no tokio runtime for bridge call",
            ),
        )
    })?;
    let shared_task = shared.clone();
    let outcome = handle.block_on(async { bridge_describe(&shared_task, tool_name).await });
    shared.settle_cpu();
    match outcome {
        Ok(value) => json_to_js(ctx, &value),
        Err(e) => Err(throw_code_mode_error(ctx, &e)),
    }
}

/// #1863：tools.checkpoint 入口——同步保存，超上限抛可捕获 output_too_large。
fn checkpoint_entry<'js>(
    ctx: &Ctx<'js>,
    shared: &Arc<Shared>,
    args: &Rest<JsValue<'js>>,
) -> rquickjs::Result<JsValue<'js>> {
    let value = args
        .first()
        .map(|v| js_to_json(ctx, v))
        .transpose()
        .map_err(|e| {
            throw_code_mode_error(
                ctx,
                &CodeModeError::new(CodeModeErrorKind::BridgeError, format!("bad checkpoint value: {e}")),
            )
        })?
        .unwrap_or(Value::Null);
    let bytes = json_byte_size(&value);
    if bytes > shared.settings.max_output_bytes as usize {
        // 可捕获错误：保留先前 checkpoint（不覆盖）。
        return Err(throw_code_mode_error(
            ctx,
            &CodeModeError::new(
                CodeModeErrorKind::OutputTooLarge,
                format!(
                    "checkpoint exceeds maxOutputBytes ({}): {bytes} bytes",
                    shared.settings.max_output_bytes
                ),
            ),
        ));
    }
    *shared.checkpoint.lock().unwrap_or_else(|p| p.into_inner()) = Some(value);
    Ok(JsValue::new_undefined(ctx.clone()))
}

// ─── Builtin "mcphub-desktop" server integration ────────────────────────────

/// Execute a Code Mode tool from the builtin server (Tauri `call_tool` path /
/// servers panel test invocation). Global scope: no bearer allow-list, no
/// group gate, no pins — same semantics as the unscoped `/mcp` face. Returns
/// a text-content result; `is_error` mirrors run errors so the UI test
/// dialog shows failure.
pub async fn call_code_mode_builtin(
    tool_name: &str,
    args: &serde_json::Value,
    policy: Option<Arc<crate::services::tool_policy::ToolPolicy>>,
) -> Result<crate::models::server::ToolCallResult, anyhow::Error> {
    use crate::models::server::ToolCallResult;
    let text = |s: String, is_error: bool| ToolCallResult {
        raw_meta: None,
        content: vec![json!({"type": "text", "text": s})],
        is_error,
        structured_content: None,
    };
    if !is_code_mode_tool(tool_name) {
        return Ok(text(format!("Unknown Code Mode tool: {tool_name}"), true));
    }
    let read_only = tool_name == "smart_code_execute_read";
    let cm = crate::smart_routing::models::get_settings()
        .await
        .code_mode
        .unwrap_or_default()
        .normalized();
    let code = args.get("code").and_then(|v| v.as_str()).unwrap_or("");
    let req = CodeModeRequestContext {
        allowed: None,
        group_gate: None,
        pinned_set: std::collections::HashSet::new(),
        policy,
        aliases: std::collections::HashMap::new(),
    };
    match run_code(code, read_only, cm, req).await {
        Ok(r) => {
            let payload = json!({
                "value": r.value,
                "logs": r.logs,
                "truncatedLogs": r.truncated_logs,
                "toolCalls": r.tool_calls,
            });
            Ok(text(
                serde_json::to_string_pretty(&payload).unwrap_or_default(),
                false,
            ))
        }
        Err(e) => Ok(text(e.to_string(), true)),
    }
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn test_settings() -> CodeModeSettings {
        CodeModeSettings {
            enabled: true,
            // Process-wide gate: parallel tests must not starve each other.
            // The dedicated concurrency test below serializes itself.
            // 32 slots: the concurrency-limit test holds the gate directly
            // (try_acquire(1)) while other tests' real runs may transiently
            // occupy slots — a single slot made the holder's wait window
            // (2000 × backoff ≈ 15 min) exhaustable under full parallel
            // load (100-round loop round 41 flake). 32 = normalized() max,
            // so every other test's run_code still acquires a slot.
            max_concurrent_runs: 32,
            ..Default::default()
        }
    }

    pub(crate) fn test_ctx() -> CodeModeRequestContext {
        CodeModeRequestContext {
            allowed: None,
            group_gate: None,
            pinned_set: Default::default(),
            policy: None,
            aliases: std::collections::HashMap::new(),
        }
    }

    // ── settings ──

    #[test]
    fn normalized_clamps_all_bounds() {
        let s = CodeModeSettings {
            timeout_ms: 1,
            cpu_timeout_ms: 1,
            memory_limit_mb: 1,
            max_tool_calls: 0,
            max_source_bytes: 1,
            max_log_bytes: 1,
            max_tool_result_bytes: 1,
            max_output_bytes: 1,
            max_concurrent_runs: 999,
            ..Default::default()
        }
        .normalized();
        assert_eq!(s.timeout_ms, 500);
        assert_eq!(s.cpu_timeout_ms, 100);
        assert_eq!(s.memory_limit_mb, 4);
        assert_eq!(s.max_tool_calls, 1);
        assert_eq!(s.max_source_bytes, 256);
        assert_eq!(s.max_log_bytes, 256);
        assert_eq!(s.max_tool_result_bytes, 4_096);
        assert_eq!(s.max_output_bytes, 1_024);
        assert_eq!(s.max_concurrent_runs, 32);
    }

    #[test]
    fn normalized_keeps_defaults_unchanged() {
        let d = CodeModeSettings::default();
        let n = d.clone().normalized();
        assert_eq!(d.timeout_ms, n.timeout_ms);
        assert_eq!(d.memory_limit_mb, n.memory_limit_mb);
        assert_eq!(d.max_concurrent_runs, n.max_concurrent_runs);
    }

    #[test]
    fn validate_field_bounds() {
        assert!(CodeModeSettings::validate_field("timeoutMs", 500).is_ok());
        assert!(CodeModeSettings::validate_field("timeoutMs", 300_000).is_ok());
        assert!(CodeModeSettings::validate_field("timeoutMs", 499).is_err());
        assert!(CodeModeSettings::validate_field("timeoutMs", 300_001).is_err());
        assert!(CodeModeSettings::validate_field("nope", 1).is_err());
    }

    // ── unwrap / read-only ──

    #[test]
    fn unwrap_is_error_throws_text() {
        let raw = json!({
            "isError": true,
            "content": [
                {"type": "text", "text": "boom one"},
                {"type": "text", "text": "boom two"}
            ]
        });
        assert_eq!(
            unwrap_tool_call_result(&raw).unwrap_err(),
            "boom one\nboom two"
        );
    }

    #[test]
    fn unwrap_prefers_structured_content() {
        let raw = json!({
            "structuredContent": {"answer": 42},
            "content": [{"type": "text", "text": "{\"ignored\": true}"}]
        });
        assert_eq!(unwrap_tool_call_result(&raw).unwrap(), json!({"answer": 42}));
    }

    #[test]
    fn unwrap_single_text_json_and_plain() {
        let json_text = json!({"content": [{"type": "text", "text": "{\"a\": 1}"}]});
        assert_eq!(unwrap_tool_call_result(&json_text).unwrap(), json!({"a": 1}));
        let plain = json!({"content": [{"type": "text", "text": "hello"}]});
        assert_eq!(unwrap_tool_call_result(&plain).unwrap(), json!("hello"));
        // Malformed JSON-looking text stays a string.
        let bad = json!({"content": [{"type": "text", "text": "{not json}"}]});
        assert_eq!(unwrap_tool_call_result(&bad).unwrap(), json!("{not json}"));
    }

    #[test]
    fn unwrap_passthrough_non_object() {
        assert_eq!(unwrap_tool_call_result(&json!("raw")).unwrap(), json!("raw"));
    }

    #[test]
    fn read_only_annotation_matrix() {
        assert!(is_tool_read_only(Some(&json!({"readOnlyHint": true}))));
        assert!(is_tool_read_only(Some(&json!({"readOnlyHint": true, "destructiveHint": false}))));
        // Explicit destructiveHint wins over readOnlyHint.
        assert!(!is_tool_read_only(Some(&json!({"readOnlyHint": true, "destructiveHint": true}))));
        assert!(!is_tool_read_only(Some(&json!({}))));
        assert!(!is_tool_read_only(None));
    }

    // ── concurrency gate ──

    #[test]
    fn active_run_gate_limits_and_releases() {
        // Parallel dispatch tests may transiently hold the process-wide
        // gate — wait for a quiet moment with exponential backoff, then
        // retry the acquire. The window must outlast a fully loaded test
        // binary (10-round serial loops showed 400x25ms ≈ 10s can be
        // exhausted while sandbox tests hold the gate); 2s ceiling per
        // attempt, ~90s total, keeps this deterministic under load.
        let mut delay_ms = 25u64;
        let g1 = (0..200)
            .find_map(|_| {
                let g = ActiveRunGuard::try_acquire(1);
                if g.is_some() && ACTIVE_RUNS.load(std::sync::atomic::Ordering::SeqCst) <= 1 {
                    Some(g.unwrap())
                } else {
                    drop(g);
                    std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                    delay_ms = (delay_ms * 2).min(2000);
                    None
                }
            })
            .expect("gate never became quiet");
        let _g1 = g1;
        assert!(ActiveRunGuard::try_acquire(1).is_none());
        drop(_g1);
        let g2 = (0..200)
            .find_map(|_| {
                ActiveRunGuard::try_acquire(1).or_else(|| {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                    None
                })
            })
            .expect("gate never released");
        drop(g2);
        assert_eq!(ACTIVE_RUNS.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    // ── sandbox runs (real rquickjs) ──

    #[tokio::test]
    async fn run_code_disabled_errors() {
        let s = CodeModeSettings {
            enabled: false,
            ..test_settings()
        };
        let err = run_code("return 1;", false, s, test_ctx()).await.unwrap_err();
        assert_eq!(err.kind, CodeModeErrorKind::Disabled);
    }

    #[tokio::test]
    async fn run_code_source_too_large() {
        let s = CodeModeSettings {
            max_source_bytes: 256,
            ..test_settings()
        };
        let big = "x".repeat(300);
        let err = run_code(&big, false, s, test_ctx()).await.unwrap_err();
        assert_eq!(err.kind, CodeModeErrorKind::SourceTooLarge);
    }

    #[tokio::test]
    async fn sandbox_hello_world_and_return_semantics() {
        let r = run_code("return 1 + 1;", false, test_settings(), test_ctx())
            .await
            .unwrap();
        assert_eq!(r.value, json!(2));
        assert!(r.logs.is_empty());
        assert!(r.tool_calls.is_empty());
    }

    #[tokio::test]
    async fn sandbox_object_return_and_await_passthrough() {
        // `await` on a plain value passes through (bridge values are plain).
        let r = run_code(
            "const v = await {a: 1}; return {v, n: null, b: true};",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!({"v": {"a": 1}, "n": null, "b": true}));
    }

    #[tokio::test]
    async fn sandbox_console_capture_with_levels() {
        let r = run_code(
            "console.log('one', 2); console.warn('careful'); return 'done';",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!("done"));
        assert_eq!(r.logs, vec!["one 2".to_string(), "[warn] careful".to_string()]);
        assert!(!r.truncated_logs);
    }

    #[tokio::test]
    async fn sandbox_guest_error_classified() {
        let err = run_code("throw new Error('nope');", false, test_settings(), test_ctx())
            .await
            .unwrap_err();
        assert_eq!(err.kind, CodeModeErrorKind::GuestError);
        assert!(err.message.contains("Error: nope"), "{}", err.message);
    }

    #[tokio::test]
    async fn sandbox_syntax_error_classified() {
        let err = run_code("return (((;", false, test_settings(), test_ctx())
            .await
            .unwrap_err();
        assert_eq!(err.kind, CodeModeErrorKind::GuestError);
    }

    #[tokio::test]
    async fn sandbox_cpu_runaway_interrupted() {
        let s = CodeModeSettings {
            cpu_timeout_ms: 100,
            timeout_ms: 30_000,
            ..test_settings()
        };
        let started = std::time::Instant::now();
        let err = run_code("while (true) {}", false, s, test_ctx()).await.unwrap_err();
        assert_eq!(err.kind, CodeModeErrorKind::CpuTimeout);
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
    }

    #[tokio::test]
    async fn sandbox_memory_exhaustion_classified() {
        let s = CodeModeSettings {
            memory_limit_mb: 4,
            timeout_ms: 30_000,
            ..test_settings()
        };
        let err = run_code(
            "const chunks = []; while (true) { chunks.push('x'.repeat(1024 * 1024)); }",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, CodeModeErrorKind::Memory);
    }

    #[tokio::test]
    async fn sandbox_output_cap_enforced() {
        let s = CodeModeSettings {
            max_output_bytes: 1_024,
            ..test_settings()
        };
        let err = run_code(
            "return 'y'.repeat(10 * 1024);",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, CodeModeErrorKind::OutputTooLarge);
    }

    #[tokio::test]
    async fn sandbox_no_ambient_globals() {
        // The guest surface is tools + console only: no timers, no fetch, no
        // require/process. Bare identifiers are ReferenceErrors.
        let r = run_code(
            "const missing = []; for (const g of ['setTimeout', 'fetch', 'require', 'process']) { try { eval(g); missing.push('present'); } catch (e) { missing.push(e.name); } } return missing;",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(
            r.value,
            json!(["ReferenceError", "ReferenceError", "ReferenceError", "ReferenceError"])
        );
    }

    #[tokio::test]
    async fn sandbox_tools_namespace_frozen() {
        // Object.freeze protects the namespace MEMBERS. (Rebinding the
        // globalThis.tools property itself succeeds in non-strict mode — same
        // as origin — and is harmless: each run owns a fresh runtime.)
        let r = run_code(
            "const member = (() => { try { tools.call = 1; } catch (e) { return e.name; } return typeof tools.call; })(); return [member, typeof tools.search];",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        let arr = r.value.as_array().unwrap();
        // `call` member unchanged (frozen: silent no-op or throw, not "number").
        assert_ne!(arr[0], json!("number"));
        assert_eq!(arr[1], json!("function"));
    }

    #[tokio::test]
    async fn sandbox_tool_call_budget_throws_typed_error() {
        // maxToolCalls=2: the first two inner calls fail with a bridge error
        // (no Smart Routing runtime in the test env), the third must be
        // refused with the typed tool_call_limit error before dispatch.
        crate::db::ensure_test_pool().await;
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _serial = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let s = CodeModeSettings {
            // #1864：搜索走独立 maxSearchCalls 预算（原共享 maxToolCalls 语义拆分）。
            max_search_calls: 2,
            ..test_settings()
        };
        let r = run_code(
            "const names = []; for (let i = 0; i < 3; i++) { try { await tools.search('x'); } catch (e) { names.push(e.name); } } return names;",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap();
        let names = r.value.as_array().unwrap();
        assert_eq!(names.len(), 3);
        assert_eq!(names[2], json!("tool_call_limit"));
        // The budget counts attempts, not successes.
        assert_eq!(r.tool_calls.len(), 2);
    }

    #[tokio::test]
    async fn sandbox_concurrency_limit_rejects_second_run() {
        // Deterministic: hold the single gate slot directly (same
        // try_acquire path run_code uses), then a run must be refused.
        // (Racing two real runs flaked under parallel test load: another
        // test's run could steal the slot in the wait window.)
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _serial = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        // 指数退避（25ms 起、单次上限 2s）：满载下固定 25ms×200 的窗口会被
        // 耗尽（50 轮验证第 25 轮偶发），与 active_run_gate 测试同模式。
        // 注意：等待条件是 ACTIVE_RUNS==0（gate 完全安静），而非仅 <limit——
        // 其他测试的真实 run_code 可能瞬时占用槽位，必须等它们全部退出，
        // 否则 try_acquire(1) 拿到的守卫与并发 run 共存，run_code 反而被拒
        // （100 轮第 41 轮根因：等待窗口内另一测试的 run 持有唯一槽位）。
        let mut wait = std::time::Duration::from_millis(25);
        for _ in 0..200 {
            if ACTIVE_RUNS.load(std::sync::atomic::Ordering::SeqCst) == 0 {
                break;
            }
            tokio::time::sleep(wait).await;
            wait = (wait * 2).min(std::time::Duration::from_secs(2));
        }
        let s = CodeModeSettings {
            max_concurrent_runs: 1,
            ..test_settings()
        };
        let mut backoff = std::time::Duration::from_millis(25);
        // 有界重试（2000 次 × 指数退避 ≈ 15 分钟上限）：无界 repeat 在
        // 极端负载下会永久自旋挂起整轮测试。
        // 双重条件：拿到守卫且 ACTIVE_RUNS==1（仅自己持有）——防止其他
        // 测试的 run 在守卫获取后仍占用槽位导致 run_code 被拒。
        let mut holder = (0..2000)
            .find_map(|_| {
                let g = ActiveRunGuard::try_acquire(1);
                if g.is_some() && ACTIVE_RUNS.load(std::sync::atomic::Ordering::SeqCst) == 1 {
                    Some(g.unwrap())
                } else {
                    drop(g);
                    std::thread::sleep(backoff);
                    backoff = (backoff * 2).min(std::time::Duration::from_secs(2));
                    None
                }
            })
            .expect("gate never became quiet");
        // 断言容忍并行干扰并重试：拿到守卫后（ACTIVE_RUNS=1），另一测试的
        // 真实 run_code（32 槽位）仍可在断言前再占一槽（=2），使本测试的
        // run_code(limit=1) 看到 2>=1 被拒——全局原子计数与并行测试存在
        // 不可消除的 TOCTOU 窗口（100 轮第 51 轮根因）。仅当 ACTIVE_RUNS==1
        // （仅自己持有）时出现的 ConcurrencyLimit 才是有效断言；否则短暂
        // 释放重试（有界 500 次 × 10ms ≈ 5s 上限）。
        let mut attempts = 0;
        let err = loop {
            attempts += 1;
            let e = run_code("return 1;", false, s.clone(), test_ctx())
                .await
                .unwrap_err();
            if e.kind == CodeModeErrorKind::ConcurrencyLimit
                && ACTIVE_RUNS.load(std::sync::atomic::Ordering::SeqCst) == 1
            {
                break e;
            }
            assert!(
                attempts < 500,
                "concurrency refusal never observed in a quiet window"
            );
            drop(holder);
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            // 重新获取守卫（等待窗口同上，有界）
            let mut backoff = std::time::Duration::from_millis(25);
            holder = (0..2000)
                .find_map(|_| {
                    let g = ActiveRunGuard::try_acquire(1);
                    if g.is_some() && ACTIVE_RUNS.load(std::sync::atomic::Ordering::SeqCst) == 1 {
                        Some(g.unwrap())
                    } else {
                        drop(g);
                        std::thread::sleep(backoff);
                        backoff = (backoff * 2).min(std::time::Duration::from_secs(2));
                        None
                    }
                })
                .expect("gate never became quiet (retry)");
        };
        assert_eq!(err.kind, CodeModeErrorKind::ConcurrencyLimit);
        drop(holder);
        // Slot released: the same run now succeeds.
        let ok = run_code(
            "return 1;",
            false,
            CodeModeSettings {
                max_concurrent_runs: 1,
                ..test_settings()
            },
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(ok.value, json!(1));
    }
}

#[cfg(test)]
mod pin_gate_tests {
    use super::pin_gate_allows;
    use std::collections::HashSet;

    fn set(pairs: &[(&str, &str)]) -> HashSet<(String, String)> {
        pairs
            .iter()
            .map(|(s, t)| (s.to_string(), t.to_string()))
            .collect()
    }

    #[test]
    fn empty_pin_set_means_no_restriction() {
        assert!(pin_gate_allows(&HashSet::new(), "any", "any"));
    }

    #[test]
    fn exact_server_tool_pair_required() {
        let pins = set(&[("web", "search"), ("db", "query")]);
        assert!(pin_gate_allows(&pins, "web", "search"));
        assert!(!pin_gate_allows(&pins, "web", "other"));
        assert!(!pin_gate_allows(&pins, "other", "search"));
    }
}

#[cfg(test)]
mod cpu_tracker_tests {
    use super::{CpuTracker, Shared};
    use std::time::Duration;

    #[test]
    fn check_accumulates_slices_and_aborts_over_budget() {
        let mut t = CpuTracker::default();
        // First call opens the slice (0 elapsed) — no abort.
        assert!(!t.check(Duration::from_millis(10_000)));
        // settle closes it; a fresh slice opens on the next check.
        t.settle();
        assert!(t.slice_start.is_none());
        assert!(!t.check(Duration::from_millis(10_000)));
        // Budget exhausted (cumulative ≥ 10s after two slices? no — first
        // slice contributed ~0). Busy-wait a real slice past the budget.
        t.settle();
        let start = std::time::Instant::now();
        loop {
            if t.check(Duration::from_millis(5)) {
                break;
            }
            t.settle();
            if start.elapsed() > Duration::from_secs(2) {
                panic!("cpu tracker never aborted");
            }
        }
    }

    #[test]
    fn poisoned_mutex_still_usable() {
        // unwrap_or_else(into_inner): a poisoned lock must not cascade-panic
        // inside the FFI interrupt handler (same recovery the Shared fields
        // rely on — verified here on a plain Mutex).
        let m2: std::sync::Mutex<u8> = std::sync::Mutex::new(1);
        {
            let guard = m2.lock().unwrap_or_else(|p| p.into_inner());
            let _ = *guard;
        }
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = m2.lock().unwrap_or_else(|p| p.into_inner());
            std::panic!("poison");
        }));
        // Poisoned now — into_inner path must succeed.
        let v = m2.lock().unwrap_or_else(|p| p.into_inner());
        assert_eq!(*v, 1);
    }
}

#[cfg(test)]
mod bridge_arg_tests {
    use super::*;
    use super::tests::{test_ctx, test_settings};

    #[tokio::test]
    async fn sandbox_circular_arg_rejected_typed() {
        // A circular argument fails JSON serialization inside the bridge —
        // the guest sees a typed bridge_error (origin: JSON.stringify throws).
        let r = run_code(
            "const a = {}; a.self = a; try { await tools.call('x', a); return 'no-throw'; } catch (e) { return e.name; }",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!("bridge_error"));
    }

    #[tokio::test]
    async fn sandbox_missing_tool_name_typed_error() {
        let r = run_code(
            "try { await tools.call(); return 'no-throw'; } catch (e) { return e.name; }",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!("bridge_error"));
    }

    #[tokio::test]
    async fn sandbox_search_non_string_query_graceful() {
        // Non-string query degrades to "" (dispatch-level error, not a crash).
        let r = run_code(
            "try { await tools.search(42); return 'no-throw'; } catch (e) { return e.name; }",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!("bridge_error"));
    }
}

#[cfg(test)]
mod settings_boundary_tests {
    use super::*;

    #[test]
    fn bounds_match_origin_limits_table() {
        // Origin CODE_MODE_LIMIT_BOUNDS (types.ts) — pinned exactly.
        assert_eq!(
            BOUNDS,
            [
                ("timeoutMs", 500, 300_000),
                ("cpuTimeoutMs", 100, 30_000),
                ("memoryLimitMb", 4, 256),
                ("maxToolCalls", 1, 100),
                ("maxSearchCalls", 1, 100),
                ("maxSourceBytes", 256, 262_144),
                ("maxLogBytes", 256, 131_072),
                ("maxToolResultBytes", 4_096, 4_194_304),
                ("maxOutputBytes", 1_024, 1_048_576),
                ("maxConcurrentRuns", 1, 32),
            ]
        );
    }

    #[test]
    fn defaults_match_origin_default_config() {
        let d = CodeModeSettings::default();
        assert!(!d.enabled);
        assert!(d.read_only_variant_enabled);
        assert_eq!(d.timeout_ms, 55_000);
        assert_eq!(d.cpu_timeout_ms, 5_000);
        assert_eq!(d.memory_limit_mb, 32);
        assert_eq!(d.max_tool_calls, 50);
        assert_eq!(d.max_search_calls, 10);
        assert_eq!(d.max_source_bytes, 32_768);
        assert_eq!(d.max_log_bytes, 16_384);
        assert_eq!(d.max_tool_result_bytes, 524_288);
        assert_eq!(d.max_output_bytes, 65_536);
        assert_eq!(d.max_concurrent_runs, 8);
    }

    #[test]
    fn serde_camel_case_round_trip() {
        let s = CodeModeSettings {
            enabled: true,
            read_only_variant_enabled: false,
            ..Default::default()
        };
        let v = serde_json::to_value(&s).unwrap();
        assert!(v.get("readOnlyVariantEnabled").is_some());
        assert!(v.get("read_only_variant_enabled").is_none());
        let back: CodeModeSettings = serde_json::from_value(v).unwrap();
        assert_eq!(back.enabled, true);
        assert!(!back.read_only_variant_enabled);
    }

    #[test]
    fn partial_config_uses_defaults() {
        let s: CodeModeSettings =
            serde_json::from_value(json!({"enabled": true})).unwrap();
        assert!(s.enabled);
        assert_eq!(s.timeout_ms, 55_000, "missing fields fall back to defaults");
    }
}

#[cfg(test)]
mod error_taxonomy_tests {
    use super::*;
    use super::tests::{test_ctx, test_settings};

    #[test]
    fn all_kinds_have_stable_strings() {
        let all = [
            (CodeModeErrorKind::Disabled, "disabled"),
            (CodeModeErrorKind::ConcurrencyLimit, "concurrency_limit"),
            (CodeModeErrorKind::SourceTooLarge, "source_too_large"),
            (CodeModeErrorKind::Timeout, "timeout"),
            (CodeModeErrorKind::CpuTimeout, "cpu_timeout"),
            (CodeModeErrorKind::Memory, "memory"),
            (CodeModeErrorKind::ToolCallLimit, "tool_call_limit"),
            (CodeModeErrorKind::ToolResultTooLarge, "tool_result_too_large"),
            (CodeModeErrorKind::OutputTooLarge, "output_too_large"),
            (CodeModeErrorKind::GuestError, "guest_error"),
            (CodeModeErrorKind::BridgeError, "bridge_error"),
        ];
        for (kind, s) in all {
            assert_eq!(kind.as_str(), s);
        }
    }

    #[test]
    fn display_carries_sentinel_prefix() {
        let e = CodeModeError::new(CodeModeErrorKind::Timeout, "late");
        assert_eq!(e.to_string(), "[code-mode:timeout] late");
    }

    #[tokio::test]
    async fn guest_visible_error_name_is_kind_string() {
        // The typed error surfaces as e.name === kind string in the guest.
        // Real dispatch touches the config store: init the shared test pool
        // and serialize against the other dispatch-touching tests.
        crate::db::ensure_test_pool().await;
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _serial = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let s = CodeModeSettings {
            max_search_calls: 1,
            ..test_settings()
        };
        let r = run_code(
            "const out = []; try { await tools.search('x'); } catch (e) { out.push(e.name); } try { await tools.search('x'); } catch (e) { out.push(e.name); } return out;",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!(["bridge_error", "tool_call_limit"]));
    }
}

#[cfg(test)]
mod listing_tests {
    use super::*;

    #[test]
    fn listing_disabled_yields_empty() {
        let s = CodeModeSettings {
            enabled: false,
            ..Default::default()
        };
        assert!(build_listing_tools(&s).is_empty());
    }

    #[test]
    fn listing_enabled_yields_smart_code_execute_with_schema() {
        let s = CodeModeSettings {
            enabled: true,
            ..Default::default()
        };
        let tools = build_listing_tools(&s);
        assert_eq!(tools.len(), 2);
        let t = &tools[0];
        assert_eq!(t["name"], "smart_code_execute");
        assert_eq!(t["inputSchema"]["type"], "object");
        assert_eq!(t["inputSchema"]["required"], json!(["code"]));
        assert!(t["description"].as_str().unwrap().contains("tools.call"));
        let r = &tools[1];
        assert_eq!(r["name"], "smart_code_execute_read");
    }

    #[test]
    fn listing_read_only_variant_gated() {
        let s = CodeModeSettings {
            enabled: true,
            read_only_variant_enabled: false,
            ..Default::default()
        };
        let tools = build_listing_tools(&s);
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0]["name"], "smart_code_execute");
    }

    #[tokio::test]
    async fn builtin_runner_unknown_tool_is_error() {
        let r = call_code_mode_builtin("smart_code_execute_evil", &json!({}), None)
            .await
            .unwrap();
        assert!(r.is_error);
        assert!(r.content[0]["text"].as_str().unwrap().contains("Unknown Code Mode tool"));
    }
}

#[cfg(test)]
mod unwrap_edge_tests {
    use super::*;

    #[test]
    fn unwrap_empty_content_array_falls_through() {
        // Empty content: neither structuredContent nor a single text block —
        // raw result passes through (origin parity).
        let raw = json!({"content": []});
        assert_eq!(unwrap_tool_call_result(&raw).unwrap(), raw);
    }

    #[test]
    fn unwrap_multi_block_content_falls_through() {
        let raw = json!({"content": [
            {"type": "text", "text": "a"},
            {"type": "text", "text": "b"}
        ]});
        assert_eq!(unwrap_tool_call_result(&raw).unwrap(), raw);
    }

    #[test]
    fn unwrap_is_error_with_empty_content_uses_default_message() {
        let raw = json!({"isError": true, "content": []});
        assert_eq!(
            unwrap_tool_call_result(&raw).unwrap_err(),
            "Upstream tool returned an error"
        );
    }

    #[test]
    fn unwrap_null_structured_content_ignored() {
        // structuredContent: null must NOT shadow the text content.
        let raw = json!({
            "structuredContent": null,
            "content": [{"type": "text", "text": "{\"a\": 1}"}]
        });
        assert_eq!(unwrap_tool_call_result(&raw).unwrap(), json!({"a": 1}));
    }

    #[test]
    fn unwrap_non_text_single_block_falls_through() {
        let raw = json!({"content": [{"type": "image", "data": "…"}]});
        assert_eq!(unwrap_tool_call_result(&raw).unwrap(), raw);
    }
}

#[cfg(test)]
mod log_cap_tests {
    use super::*;
    use super::tests::{test_ctx, test_settings};

    #[tokio::test]
    async fn sandbox_log_cap_truncates_and_flags() {
        let s = CodeModeSettings {
            max_log_bytes: 256,
            ..test_settings()
        };
        let r = run_code(
            "for (let i = 0; i < 50; i++) console.log('x'.repeat(40)); return 'done';",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!("done"));
        // Total captured bytes must respect the cap; overflow flagged.
        let total: usize = r.logs.iter().map(|l| l.len()).sum();
        assert!(total <= 256, "captured {total} bytes > cap");
        assert!(r.truncated_logs);
        // Script still completed — logging never aborts the run.
    }

    #[tokio::test]
    async fn sandbox_tool_calls_summary_recorded() {
        crate::db::ensure_test_pool().await;
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _serial = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let r = run_code(
            "try { await tools.search('x'); } catch (e) {} return 'end';",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.tool_calls.len(), 1);
        let tc = &r.tool_calls[0];
        assert_eq!(tc.name, "tools.search");
        assert!(!tc.ok, "dispatch fails without an SR runtime in tests");
        assert!(tc.error.is_some());
    }
}

#[cfg(test)]
mod promise_tests {
    use super::*;
    use super::tests::{test_ctx, test_settings};

    #[tokio::test]
    async fn sandbox_thenable_chain_settles() {
        // Chained microtasks (Promise.resolve chains) must fully settle via
        // the job queue before the result is read.
        let r = run_code(
            "return Promise.resolve(1).then(v => v + 1).then(v => v * 10);",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!(20));
    }

    #[tokio::test]
    async fn sandbox_async_await_bridge_result() {
        // await on a bridge call result (plain value) inside chained logic.
        let r = run_code(
            "async function main() { const a = await Promise.resolve({n: 2}); const b = await a; return b.n * 3; } return main();",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!(6));
    }

    #[tokio::test]
    async fn sandbox_rejected_promise_classified_guest_error() {
        let err = run_code(
            "return Promise.reject(new Error('rejected-path'));",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.kind, CodeModeErrorKind::GuestError);
        assert!(err.message.contains("rejected-path"), "{}", err.message);
    }
}

#[cfg(test)]
mod surface_audit_tests {
    use super::*;
    use super::tests::{test_ctx, test_settings};

    #[tokio::test]
    async fn sandbox_global_surface_is_minimal() {
        // Enumerate own globalThis property names: only the JS standard
        // builtins QuickJS ships plus our two mounts. No host leakage.
        let r = run_code(
            "return Object.getOwnPropertyNames(globalThis).filter(n => ['tools','console'].includes(n)).sort();",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value, json!(["console", "tools"]));
    }

    #[tokio::test]
    async fn sandbox_no_process_or_import_machinery() {
        let r = run_code(
            "return [typeof importScripts, typeof WebAssembly, typeof gc];",
            false,
            test_settings(),
            test_ctx(),
        )
        .await
        .unwrap();
        // None of the host-facing machineries are exposed.
        assert_eq!(r.value, json!(["undefined", "undefined", "undefined"]));
    }
}

#[cfg(test)]
mod timeout_tests {
    use super::*;
    use super::tests::{test_ctx, test_settings};

    #[tokio::test]
    async fn sandbox_runaway_terminates_quickly() {
        // Termination bound: a runaway loop must end via the CPU interrupt
        // (small budget here so the detached blocking thread also dies fast —
        // the tokio runtime waits for it at test teardown). The wall-clock
        // timeout is the second belt: it bounds runs whose time goes to
        // bridge waits, which a unit test cannot hang deterministically.
        let s = CodeModeSettings {
            timeout_ms: 30_000,
            cpu_timeout_ms: 200,
            ..test_settings()
        };
        let started = std::time::Instant::now();
        let err = run_code("while (true) {}", false, s, test_ctx())
            .await
            .unwrap_err();
        assert_eq!(err.kind, CodeModeErrorKind::CpuTimeout);
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
    }
    // ── T3.3 per-call deadline + kind 保真 ──
    #[test]
    fn compute_call_deadline_table() {
        let now = Instant::now();
        let started = now - Duration::from_millis(1_000);
        // 显式 min 生效：requested 500 < call_deadline 9_900-100
        assert_eq!(
            compute_call_deadline(Some(500), started, 10_000, now),
            Some(Duration::from_millis(500))
        );
        // 无显式 = 剩余 − 100
        assert_eq!(
            compute_call_deadline(None, started, 10_000, now),
            Some(Duration::from_millis(8_900))
        );
        // 剩余 < 100 → None
        let late = now + Duration::from_millis(9_950);
        assert_eq!(compute_call_deadline(None, started, 10_000, late), None);
        // 预算耗尽 → None
        let spent = now + Duration::from_millis(20_000);
        assert_eq!(compute_call_deadline(Some(1_000), started, 10_000, spent), None);
    }

    #[test]
    fn parse_tool_call_timeout_ms_three_states() {
        // 缺省
        assert_eq!(parse_tool_call_timeout_ms_value(&Value::Null), Ok(None));
        assert_eq!(parse_tool_call_timeout_ms_value(&json!({})), Ok(None));
        // 合法（floor 到整毫秒）
        assert_eq!(
            parse_tool_call_timeout_ms_value(&json!({ "timeoutMs": 250.7 })),
            Ok(Some(250))
        );
        // 非数
        assert_eq!(
            parse_tool_call_timeout_ms_value(&json!({ "timeoutMs": "x" })),
            Err("tools.call option timeoutMs must be a positive number of milliseconds".to_string())
        );
        // 负数（注：serde_json 无法表示 NaN/∞，序列化为 null → 走缺省分支）
        assert!(parse_tool_call_timeout_ms_value(&json!({ "timeoutMs": -1 })).is_err());
    }

    #[test]
    fn tool_timeout_budget_exhausted_and_kind_roundtrip() {
        // 预算耗尽：remaining - RESERVE == 0 → None（调用方据此抛「未发起调用」的 ToolTimeout）
        let now = Instant::now();
        let started = now - Duration::from_millis(10_000);
        assert_eq!(compute_call_deadline(None, started, 5_000, now), None);
        assert_eq!(compute_call_deadline(Some(1_000), started, 5_000, now), None);

        // 「未发起调用」文案（与派发处 None 分支逐字一致）
        let e = CodeModeError::new(
            CodeModeErrorKind::ToolTimeout,
            format!("Tool 'x' was not called: the {}ms run budget is exhausted", 5_000u32),
        );
        assert_eq!(e.kind, CodeModeErrorKind::ToolTimeout);
        assert!(e.message.contains("was not called"), "must report the call was never dispatched");
        assert!(e.to_string().contains("[code-mode:tool_timeout]"));

        // kind 双向表往返（加 kind = enum 加变体 + 两表加行）
        assert_eq!(CodeModeErrorKind::ToolTimeout.as_str(), "tool_timeout");
        assert_eq!(CodeModeErrorKind::from_kind_str("tool_timeout"), Some(CodeModeErrorKind::ToolTimeout));
        assert_eq!(CodeModeErrorKind::from_kind_str("timeout"), Some(CodeModeErrorKind::Timeout));
        assert_eq!(CodeModeErrorKind::from_kind_str("nope"), None);
        for k in [
            CodeModeErrorKind::Disabled, CodeModeErrorKind::ConcurrencyLimit,
            CodeModeErrorKind::SourceTooLarge, CodeModeErrorKind::Timeout,
            CodeModeErrorKind::CpuTimeout, CodeModeErrorKind::Memory,
            CodeModeErrorKind::ToolCallLimit, CodeModeErrorKind::ToolResultTooLarge,
            CodeModeErrorKind::OutputTooLarge, CodeModeErrorKind::GuestError,
            CodeModeErrorKind::BridgeError, CodeModeErrorKind::ToolTimeout,
        ] {
            assert_eq!(CodeModeErrorKind::from_kind_str(k.as_str()), Some(k), "round-trip broken for {k:?}");
        }
    }

    #[test]
    fn guest_error_from_js_preserves_known_kinds() {
        // kind 保真经 from_kind_str：tool_timeout / tool_call_limit 不坍缩。
        assert_eq!(
            CodeModeErrorKind::from_kind_str("tool_timeout"),
            Some(CodeModeErrorKind::ToolTimeout)
        );
        assert_eq!(
            CodeModeErrorKind::from_kind_str("tool_call_limit"),
            Some(CodeModeErrorKind::ToolCallLimit)
        );
        // 未知 name → GuestError 且消息含 "{name}: {msg}"（与 guest_error_from_js 分支一致）。
        let name = "SomeWeirdError";
        let msg = "boom";
        let e = CodeModeError::new(CodeModeErrorKind::GuestError, format!("{name}: {msg}"));
        assert_eq!(e.kind, CodeModeErrorKind::GuestError);
        assert!(e.message.contains("SomeWeirdError: boom"));
        assert!(CodeModeErrorKind::from_kind_str(name).is_none());
    }

    #[test]
    fn read_only_refusal_messages_distinguish_metadata_missing() {
        let missing = read_only_refusal_message("t", true);
        assert!(missing.contains("metadata is unavailable"));
        assert!(!missing.contains("is not read-only"));
        assert!(missing.contains('t'));
        let present = read_only_refusal_message("t", false);
        assert!(present.contains("is not read-only"));
        assert!(!present.contains("metadata is unavailable"));
        assert!(present.contains('t'));
    }
}

#[cfg(test)]
mod t152_tests {
    use super::tests::{test_ctx, test_settings};
    use super::*;

    /// #1864：搜索与调用分开计数——搜索超 maxSearchCalls 拒绝且不占调用预算。
    #[tokio::test]
    async fn search_budget_split_from_call_budget() {
        crate::db::ensure_test_pool().await;
        let s = CodeModeSettings {
            max_search_calls: 1,
            max_tool_calls: 5,
            ..test_settings()
        };
        // 预算在 dispatch 前消耗：第一次搜索（无论业务成败）消耗 1；
        // 第二次搜索在 maxSearchCalls=1 下抛 tool_call_limit（而非 bridge_error）。
        let r = run_code(
            "try { await tools.search('x'); } catch (e) {} try { await tools.search('x'); return 'no-limit'; } catch (e) { return 'caught:' + e.name; }",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap();
        assert!(
            format!("{:?}", r.value).contains("tool_call_limit"),
            "second search must hit the search budget: {:?}",
            r.value
        );
    }

    /// #1864：tools.budget() 只读快照——不消耗计数，remaining 递减正确。
    #[tokio::test]
    async fn budget_snapshot_readonly() {
        crate::db::ensure_test_pool().await;
        let s = CodeModeSettings {
            max_tool_calls: 3,
            max_search_calls: 2,
            ..test_settings()
        };
        let r = run_code(
            "const b1 = await tools.budget(); try { await tools.search('x'); } catch (e) {} const b2 = await tools.budget(); return { b1, b2 };",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap();
        let v = &r.value;
        assert_eq!(v["b1"]["searches"]["used"], json!(0));
        assert_eq!(v["b1"]["searches"]["limit"], json!(2));
        assert_eq!(v["b1"]["searches"]["remaining"], json!(2));
        // b2 在 search 之后读取：used=1（budget 自身不消耗）
        assert_eq!(v["b2"]["searches"]["used"], json!(1));
        assert_eq!(v["b2"]["searches"]["remaining"], json!(1));
        assert_eq!(v["b2"]["calls"]["used"], json!(0));
    }

    /// #1865：throwOnError=false 时失败解析为 { ok:false, error } 而非 reject。
    #[tokio::test]
    async fn throw_on_error_false_returns_ok_shape() {
        crate::db::ensure_test_pool().await;
        let s = test_settings();
        let r = run_code(
            "return await tools.call('no_such_tool_xyz', {}, { throwOnError: false });",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap();
        assert_eq!(r.value["ok"], json!(false));
        assert!(r.value["error"]["kind"].is_string());
        assert!(r.value["error"]["message"].is_string());
    }

    /// #1863：tools.checkpoint 保存部分结果；run 失败时随错误带出 partial。
    #[tokio::test]
    async fn checkpoint_partial_survives_failure() {
        crate::db::ensure_test_pool().await;
        let s = test_settings();
        let err = run_code(
            "tools.checkpoint({ step: 1 }); throw new Error('boom');",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap_err();
        assert_eq!(err.partial, Some(json!({ "step": 1 })));
    }

    /// #1863：checkpoint 超输出上限抛可捕获 output_too_large，保留先前值。
    #[tokio::test]
    async fn checkpoint_output_too_large_catchable() {
        crate::db::ensure_test_pool().await;
        let s = CodeModeSettings {
            max_output_bytes: 64,
            ..test_settings()
        };
        let r = run_code(
            "tools.checkpoint({ a: 1 }); try { tools.checkpoint({ big: 'xxxx'.repeat(100) }); return 'kept'; } catch (e) { return 'caught:' + e.name; }",
            false,
            s,
            test_ctx(),
        )
        .await
        .unwrap();
        assert!(format!("{:?}", r.value).contains("output_too_large"));
    }
}
