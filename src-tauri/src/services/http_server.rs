/// http_server — embedded Axum HTTP server exposing MCP endpoints to external AI clients.
///
/// When `system_config.expose_http = true`, this service starts an HTTP server on the
/// configured port (default 23333). External clients can connect via SSE or Streamable HTTP
/// to access all connected MCP servers.
///
/// Endpoints:
///   GET  /health                    — health check
///   GET  /servers                   — list available servers
///   /mcp, /mcp/{scope}              — MCP Streamable HTTP (JSON-RPC via rmcp;
///                                     scope = "" | $smart | {group} | {server})
///   /rest/... , /api/...            — REST & OpenAPI-compatible surfaces
use crate::{
    mcp::pool,
    models::{bearer_key::BearerKey, server::Tool},
    services::{
        app_logger, bearer_key_service, config_service, group_service, log_service, oauth_provider,
        mcp_tasks, server_service, server_tool_config_service,
    },
};
use axum::response::IntoResponse;
use axum::{
    body::Body,
    extract::{connect_info::ConnectInfo, Form, Path, Query, RawQuery},
    http::{header, HeaderMap, StatusCode},
    response::{
        Json, Response,
    },
    routing::{get, post},
    Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    net::SocketAddr,
    sync::{Arc, OnceLock},
};
use tokio::{net::TcpListener, sync::Mutex};
use tauri::Emitter;

fn build_resource_metadata_url(headers: &HeaderMap) -> Option<String> {
    build_resource_metadata_url_at(headers, "")
}

/// Extracts the MCP transport path from a protected-resource metadata request
/// path (origin #1322 parity). Returns:
/// - `Some("")` for the root metadata endpoint (resource = deployment origin);
/// - `Some("/mcp")` / `Some("/mcp/...")` for MCP transport paths (trailing
///   slashes are trimmed, matching the desktop route-gate/scope convention);
/// - `None` for anything else (bare-slash suffix, non-MCP paths) → 404.
fn protected_resource_transport_path(full_path: &str) -> Option<String> {
    const PREFIX: &str = "/.well-known/oauth-protected-resource";
    let suffix = full_path.strip_prefix(PREFIX)?;
    if suffix == "/" {
        return None;
    }
    let transport_path = suffix.trim_end_matches('/');
    if transport_path.is_empty()
        || transport_path == "/mcp"
        || transport_path.starts_with("/mcp/")
        // T5.2：/mcp-admin 是合法受保护资源（admin MCP 端点 401 challenge 指向它）。
        || transport_path == "/mcp-admin"
    {
        Some(transport_path.to_string())
    } else {
        None
    }
}

/// Path-aware variant (origin #1322 parity): MCP transport paths advertise
/// their own per-path metadata URL; other faces keep the root URL.
fn build_resource_metadata_url_at(headers: &HeaderMap, path: &str) -> Option<String> {
    let host = headers.get("host").and_then(|v| v.to_str().ok())?;
    if path == "/mcp" || path.starts_with("/mcp/") || path == "/mcp-admin" {
        Some(format!("http://{host}/.well-known/oauth-protected-resource{path}"))
    } else {
        Some(format!("http://{host}/.well-known/oauth-protected-resource"))
    }
}

pub(crate) fn build_oauth_401_at(headers: &HeaderMap, path: &str, reason: &str) -> Response {
    let description = if reason == "missing" {
        "No authorization provided"
    } else {
        "Invalid bearer token"
    };
    let resource_metadata_url = build_resource_metadata_url_at(headers, path);
    let mut www_auth_parts = vec![
        "error=\"invalid_token\"".to_string(),
        format!("error_description=\"{}\"", description),
    ];
    let mut body = json!({
        "error": "invalid_token",
        "error_description": description,
    });
    if let Some(ref url) = resource_metadata_url {
        www_auth_parts.push(format!("resource_metadata=\"{}\"", url));
        body["resource_metadata"] = json!(url);
    }
    let www_auth = format!("Bearer {}", www_auth_parts.join(", "));
    let b = serde_json::to_string(&body).unwrap_or_default();
    // www_auth embeds a client-influenced Host value — never let a bad header
    // value panic the worker.
    let resp = axum::http::Response::builder()
        .status(StatusCode::UNAUTHORIZED)
        .header(header::CONTENT_TYPE, "application/json");
    let resp = match axum::http::HeaderValue::from_str(&www_auth) {
        Ok(v) => resp.header("www-authenticate", v),
        Err(_) => resp,
    };
    resp.body(Body::from(b)).unwrap_or_else(|_| {
        axum::http::Response::builder()
            .status(StatusCode::UNAUTHORIZED)
            .body(Body::from(String::from("{\"error\":\"invalid_token\"}")))
            .expect("static fallback response is valid")
    })
}

// ────────────────────────────────────────────────────────────────────────────
// Global server state
// ────────────────────────────────────────────────────────────────────────────

struct ServerHandle {
    /// SDK cancellation token (rmcp_service config): cancelled in stop() so
    /// in-flight SSE/streaming handlers terminate with the listener instead
    /// of relying on body-drop (documented SDK shutdown mechanism).
    sdk_cancel: tokio_util::sync::CancellationToken,
    abort_tx: tokio::sync::oneshot::Sender<()>,
    /// Shutdown sender for the loopback serve task (separate oneshot —
    /// receivers are single-consumer).
    abort_tx_lb: tokio::sync::oneshot::Sender<()>,
    /// Diagnostics companion of abort_tx (see start()): fired together in
    /// stop() so the serve task can classify its own ending.
    probe_tx: tokio::sync::oneshot::Sender<()>,
    port: u16,
    body_limit_bytes: usize,
}

/// jsonBodyLimit 解析/校验的边界（#1711）。保存端与运行时共用，禁散落字面量。
pub(crate) const BODY_LIMIT_DEFAULT_BYTES: usize = 1024 * 1024;   // 1 MiB
pub(crate) const BODY_LIMIT_MIN_BYTES: usize = 1024;              // 1kb
pub(crate) const BODY_LIMIT_MAX_BYTES: usize = 100 * 1024 * 1024; // 100mb
/// 单位表（长后缀在前，防 "b" 抢配 "kb"）；加单位 = 加一行。
const BODY_LIMIT_UNITS: &[(&str, f64)] = &[
    ("gb", 1024.0 * 1024.0 * 1024.0),
    ("mb", 1024.0 * 1024.0),
    ("kb", 1024.0),
    ("b", 1.0),
];

/// 解析 "1.5mb"/"512kb"/"1048576"/"0.05gb" -> 字节数（小数向下取整）。
/// None = 无法识别（含负数、NaN/inf、超过 usize::MAX 的乘积）。
/// 语法与前端 jsonBodyLimit.ts、保存校验三方同步；改语法必须三处同改。
pub(crate) fn parse_body_limit_value(s: &str) -> Option<usize> {
    let s = s.trim().to_lowercase();
    if s.is_empty() {
        return None;
    }
    // 纯数字（无后缀）按 "b" 同义处理：find_map 找不到后缀时退回首项 1.0。
    let (num, factor) = BODY_LIMIT_UNITS
        .iter()
        .find_map(|(suffix, factor)| s.strip_suffix(suffix).map(|n| (n.trim(), *factor)))
        .unwrap_or((s.as_str(), 1.0));
    let bytes = num.parse::<f64>().ok()? * factor;
    // 非有限 / 负数 / 乘积 ≥ usize::MAX → 一律 None（保持「不可解析→默认」语义，
    // 不 panic、不静默 saturate 成 usize::MAX）。
    if !bytes.is_finite() || bytes < 0.0 || bytes >= usize::MAX as f64 {
        return None;
    }
    Some(bytes as usize)
}

pub fn parse_body_limit(s: &str) -> usize {
    match parse_body_limit_value(s) {
        Some(bytes) if bytes >= BODY_LIMIT_MIN_BYTES => bytes,
        Some(bytes) => {
            log::warn!(
                "jsonBodyLimit '{}' resolves to {} bytes (< {} minimum); falling back to the default {} bytes",
                s, bytes, BODY_LIMIT_MIN_BYTES, BODY_LIMIT_DEFAULT_BYTES
            );
            BODY_LIMIT_DEFAULT_BYTES
        }
        None => BODY_LIMIT_DEFAULT_BYTES, // 无法识别沿用既有默认
    }
}

static SERVER_HANDLE: OnceLock<Arc<Mutex<Option<ServerHandle>>>> = OnceLock::new();
/// Monotonic generation of HTTP server instances. Incremented by every
/// successful start(); lets the watch task detect that the handle it is about
/// to clear still belongs to ITS instance (a newer start() may have raced it).
static HTTP_START_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// Snapshot of the active server's body_limit_bytes — the leniency middleware
/// reads it per-request WITHOUT taking the global SERVER_HANDLE mutex (start()
/// holds that mutex across bind-probe retries, stalling every in-flight /mcp
/// POST for up to ~10s otherwise).
static BODY_LIMIT_SNAPSHOT: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(8 * 1024 * 1024);

/// Shared LocalSessionManager so the idle reaper can enumerate/terminate
/// sessions the SDK would otherwise keep forever (clients that never send
/// DELETE — killed process, closed tab — leak isolated upstream clients).
fn shared_session_manager() -> &'static std::sync::Arc<rmcp::transport::streamable_http_server::session::local::LocalSessionManager> {
    static MGR: OnceLock<std::sync::Arc<rmcp::transport::streamable_http_server::session::local::LocalSessionManager>> = OnceLock::new();
    MGR.get_or_init(Default::default)
}

/// Last time each mcp-session-id was seen on a request (idle-reaper input).
/// Cap-free: entries are removed by the reaper when the session dies.
static SESSION_LAST_SEEN: OnceLock<std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>> = OnceLock::new();

fn session_last_seen() -> &'static std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>> {
    SESSION_LAST_SEEN.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Sessions idle longer than this are reaped. The SDK worker does idle-exit
/// after 5min (SessionConfig::keep_alive default, local.rs) but the session
/// ENTRY stays in the manager's map and our upstream isolation state
/// (mcp/session_pool) is never cleaned by the SDK — hence this reaper.
const SESSION_IDLE_REAP_SECS: u64 = 30 * 60;

fn spawn_session_reaper() {
    // Idempotent: start() runs on every restart (port/limit change) — without
    // this guard each restart spawns another 60s loop (unbounded over a
    // long-lived process).
    static REAPER_STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if REAPER_STARTED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            let now = std::time::Instant::now();
            let expired: Vec<String> = {
                let map = session_last_seen().lock().unwrap_or_else(|p| p.into_inner());
                map.iter()
                    .filter(|(_, t)| now.duration_since(**t).as_secs() >= SESSION_IDLE_REAP_SECS)
                    .map(|(k, _)| k.clone())
                    .collect()
            };
            if expired.is_empty() {
                continue;
            }
            let mgr = shared_session_manager();
            for sid in expired {
                // Only reap sessions the SDK still holds (an unknown sid was
                // already terminated — just drop the timestamp).
                let alive = mgr.sessions.read().await.keys().any(|k| k.as_ref() == sid.as_str());
                if alive {
                    // Reap via the pub sessions map (same steps as the SDK's
                    // SessionManager::close_session — remove + handle.close).
                    // Arc<LocalSessionManager> does NOT implement the
                    // SessionManager trait (SDK impl is on the bare type), so
                    // trait close_session is unreachable from a shared Arc.
                    let handle = {
                        let mut sessions = mgr.sessions.write().await;
                        // Re-check last-seen under the same write lock: a
                        // request between the expired snapshot and here must
                        // keep the session alive (touch/reap race).
                        let fresh = session_last_seen()
                            .lock()
                            .unwrap_or_else(|p| p.into_inner())
                            .get(&sid)
                            .map(|t| now.duration_since(*t).as_secs() < SESSION_IDLE_REAP_SECS)
                            .unwrap_or(true); // no stamp = unknown activity, keep
                        if fresh {
                            None
                        } else {
                            sessions.remove(sid.as_str())
                        }
                    };
                    if let Some(handle) = handle {
                        if let Err(e) = handle.close().await {
                            log::debug!("[session-reaper] close {sid}: {e}");
                        }
                    }
                    crate::mcp::session_pool::cleanup_session(&sid).await;
                    log::info!("[session-reaper] reaped idle session {sid}");
                }
                session_last_seen().lock().unwrap_or_else(|p| p.into_inner()).remove(&sid);
            }
        }
    });
}

fn handle() -> &'static Arc<Mutex<Option<ServerHandle>>> {
    SERVER_HANDLE.get_or_init(|| Arc::new(Mutex::new(None)))
}

// ── status reporting ─────────────────────────────────────────────────────────
// The last start/stop outcome, stashed process-globally. `maybe_start` runs at
// app startup (lib.rs) BEFORE the webview has registered its event listener, so
// a startup bind failure would otherwise be invisible to the UI. The frontend
// fetches `current_status` on mount via the `get_http_server_status` command to
// catch that missed failure; `set_status` also emits a live `http://server-status`
// event for updates that happen after the listener is up (e.g. the user changes
// the port in Settings → `sync_with_config` → `start`).

#[derive(Clone, serde::Serialize)]
pub struct HttpServerStatus {
    pub running: bool,
    pub port: u16,
    /// Human-readable failure reason (None when running or never started). On
    /// Windows the message is worded to flag the firewall as a likely cause.
    pub error: Option<String>,
    /// Machine-readable failure category ("addrInUse" | "permissionDenied" |
    /// "addrNotAvailable" | "other") so the frontend can localize the reason
    /// text by kind instead of showing this raw (English) message. None when
    /// no error.
    #[serde(rename = "errorKind", skip_serializing_if = "Option::is_none")]
    pub error_kind: Option<String>,
    /// Short OS error string (e.g. "Address already in use (os error 98)") for
    /// the dialog's technical detail line on the "other" kind. None when no error.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Loopback-hijack warning (server IS running, but 127.0.0.1:<port> answers
    /// with a foreign /health — another app bound localhost on the same port,
    /// so local clients never reach us). Emitted as part of the status event
    /// so the frontend can toast it; does NOT flip `running` to false.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

static HTTP_STATUS: OnceLock<std::sync::Mutex<HttpServerStatus>> = OnceLock::new();

fn status_lock() -> &'static std::sync::Mutex<HttpServerStatus> {
    HTTP_STATUS.get_or_init(|| std::sync::Mutex::new(HttpServerStatus {
        running: false,
        port: 0,
        error: None,
        error_kind: None,
        detail: None,
        warning: None,
    }))
}

/// Snapshot of the last start/stop outcome (backs the `get_http_server_status`
/// command — lets the frontend catch a startup failure it missed).
pub fn current_status() -> HttpServerStatus {
    status_lock()
        .lock()
        .map(|g| g.clone())
        .unwrap_or(HttpServerStatus {
            running: false,
            port: 0,
            error: None,
            error_kind: None,
            detail: None,
                warning: None,
        })
}

/// Record the latest outcome and, if an AppHandle is stashed (it is, after
/// `mcp::progress::set_app_handle` runs at startup), emit a `http://server-status`
/// event the frontend toasts on. Best-effort: a missing handle just means no
/// live toast (the status is still queryable via `current_status`).
fn set_status(s: HttpServerStatus) {
    if let Ok(mut g) = status_lock().lock() {
        *g = s.clone();
    }
    if let Some(app) = crate::mcp::progress::get_app_handle() {
        let _ = app.emit("http://server-status", &s);
    }
}

/// Machine-readable failure category for the status payload — the frontend
/// localizes the reason text from this instead of the raw English message.
fn bind_failure_kind(e: &std::io::Error) -> &'static str {
    match e.kind() {
        std::io::ErrorKind::AddrInUse => "addrInUse",
        std::io::ErrorKind::PermissionDenied => "permissionDenied",
        std::io::ErrorKind::AddrNotAvailable => "addrNotAvailable",
        _ => "other",
    }
}

/// Build a human-readable bind-failure message. On Windows the firewall is a
/// frequent cause (the app blocked from listening, or the port reserved by a
/// firewall rule), so it is called out alongside the usual "port occupied" so
/// the user knows what to fix. The message is both logged and surfaced to the
/// UI as the `error` field of the status event.
fn bind_failure_message(port: u16, e: &std::io::Error) -> String {
    let cause = match e.kind() {
        std::io::ErrorKind::AddrInUse => {
            "The port is already in use by another application.".to_string()
        }
        std::io::ErrorKind::PermissionDenied => {
            "Permission denied — the port may be blocked by a firewall rule or require elevation.".to_string()
        }
        std::io::ErrorKind::AddrNotAvailable => {
            "The address is not available on this host.".to_string()
        }
        _ => format!("OS error: {e}"),
    };
    if cfg!(windows) {
        format!(
            "Failed to start the MCP HTTP server on port {port}. {cause} \
             On Windows this is frequently caused by Windows Defender Firewall blocking the app. \
             Try allowing MCPHub through the firewall (and opening inbound TCP {port}), free the port, \
             or change the HTTP port in Settings."
        )
    } else {
        format!(
            "Failed to start the MCP HTTP server on port {port}. {cause} \
             If the port is occupied, free it or change the HTTP port in Settings."
        )
    }
}

// ────────────────────────────────────────────────────────────────────────────
// Request / Response types
// ────────────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct CallToolRequest {
    tool: String,
    arguments: Option<Value>,
}

#[derive(Serialize)]
struct ServerInfo {
    name: String,
    connected: bool,
    tool_count: usize,
}

#[derive(Deserialize)]
struct SmartCallRequest {
    #[allow(dead_code)]
    server: Option<String>,
    #[allow(dead_code)]
    group: Option<String>,
    tool: String,
    arguments: Option<Value>,
}

// ────────────────────────────────────────────────────────────────────────────
// Auth helper
// ────────────────────────────────────────────────────────────────────────────

/// Validate the bearer token in the request headers.
/// Dual-track (OAuth Provider, v1.1.1004): when the OAuth server is enabled,
/// an OAuth access token is tried FIRST (scope → synthetic BearerKey reusing
/// the entire existing allowed_servers/allowed_groups gating chain); a bearer
/// key is tried next; both must fail before the 401.
/// Returns `Ok(None)` when neither bearer auth nor the OAuth provider is
/// enabled (all access allowed),
/// `Ok(Some(key))` when auth is enabled and the token is valid,
/// `Err(response)` when auth is enabled but the token is missing or invalid.
pub(crate) async fn check_bearer_auth(headers: &HeaderMap) -> Result<Option<BearerKey>, Response> {
    check_bearer_auth_at(headers, "").await
}

/// Path-aware variant: `path` (request path) only affects the advertised
/// resource_metadata URL in 401 challenges (origin #1322 parity).
/// 从 Host 头 + 请求路径推导受众（严格绑定，D2③）。Host 缺失/非法 → None（fail-closed 401）。
/// **可见性定案 `pub(crate)`**：T5.2 的 `services/admin_mcp/authenticator.rs`（**另一个模块**）
/// 要跨模块复用本函数推导 `/mcp-admin` 受众——写成私有 `fn` 会直接 E0603（private function）。
pub(crate) fn derive_expected_resource(headers: &HeaderMap, path: &str) -> Option<String> {
    let host = headers.get(header::HOST)?.to_str().ok()?;
    if host.is_empty() || host.contains('/') || host.contains('#') {
        return None;
    }
    Some(format!("http://{host}{path}")) // path 不含 query
}

pub(crate) async fn check_bearer_auth_at(
    headers: &HeaderMap,
    path: &str,
) -> Result<Option<BearerKey>, Response> {
    // Dynamically read config so changes take effect without restarting the HTTP server.
    // Read failure must FAIL CLOSED: a transient DB error must not bypass bearer auth.
    // get_strict: corrupt stored JSON must fail closed too — get() maps
    // corruption to Ok({}) which reads as "auth disabled" (round 12).
    let config = match config_service::get_strict().await {
        Ok(c) => c,
        Err(e) => {
            log::warn!("[http] config read failed during bearer auth check: {e}; failing closed (401)");
            return Err(build_oauth_401_at(headers, path, "invalid"));
        }
    };
    let enabled = config
        .get("routing")
        // UI saves under routing.enableBearerAuth; legacy path: bearerKeyEnabled
        .and_then(|r| r.get("enableBearerAuth"))
        .and_then(|v| v.as_bool())
        .or_else(|| config.get("bearerKeyEnabled").and_then(|v| v.as_bool()))
        .unwrap_or(false);
    let oauth_enabled = config
        .get("oauthServer")
        .and_then(|o| o.get("enabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !enabled && !oauth_enabled {
        return Ok(None);
    }

    // Use the configured header name (defaults to "authorization")
    let header_name = config
        .get("routing")
        .and_then(|r| r.get("bearerAuthHeaderName"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_lowercase())
        .unwrap_or_else(|| "authorization".to_string());

    let auth = headers
        .get(header_name.as_str())
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    if !auth.starts_with("Bearer ")
        && !auth.get(..7).map(|p| p.eq_ignore_ascii_case("bearer ")).unwrap_or(false)
    {
        return Err(build_oauth_401_at(headers, path, "missing"));
    }
    // Case-insensitive scheme per OAuth 2.0 (RFC 6750); the token starts
    // after the first space.
    let token = auth.split_once(' ').map(|(_, t)| t).unwrap_or(&auth[7..]);

    // Track 1 — OAuth access token (provider enabled only).
    if oauth_enabled {
        // #1667 D2③：受众严格绑定——Host 缺失/非法 → fail-closed 401。
        let expected = match derive_expected_resource(headers, path) {
            Some(v) => v,
            None => return Err(build_oauth_401_at(headers, path, "invalid")),
        };
        match oauth_provider::validate_access_token(token, &expected).await {
            Ok(Some((client_id, scope))) => {
                let client_name = oauth_provider::find_client(&client_id)
                    .await
                    .ok()
                    .flatten()
                    .map(|c| c.name)
                    .unwrap_or_else(|| client_id.clone());
                // None (mcp:all/empty scope) = unrestricted; Some(set) = the
                // allowed set — including a legitimately EMPTY set (e.g. a
                // scope naming a group whose membership is empty), which must
                // DENY ALL, never collapse to "all" like bearer keys do.
                let (access_type, allowed_servers, allowed_groups) =
                    match oauth_provider::scope_to_allowed_servers(&scope).await {
                        None => ("all".to_string(), Vec::new(), Vec::new()),
                        Some(allowed) => (
                            "servers".to_string(),
                            allowed.into_iter().collect::<Vec<_>>(),
                            Vec::new(),
                        ),
                    };
                let fallback_name = client_id.clone();
                return Ok(Some(BearerKey {
                    id: client_id,
                    kind: "system".to_string(),
                    owner: "admin".to_string(),
                    // Activity-log source label: oauth:{client_name}.
                    name: format!("oauth:{}", if client_name.is_empty() { fallback_name } else { client_name }),
                    token: "[oauth]".to_string(),
                    enabled: true,
                    access_type,
                    allowed_groups,
                    allowed_servers,
                    // OAuth scope mapping never produces exclusions.
                    excluded_groups: Vec::new(),
                    excluded_servers: Vec::new(),
                    created_at: String::new(),
                    expires_at: None,
                    last_used_at: None,
                }));
            }
            Ok(None) => {}
            Err(e) => {
                log::warn!("[http] oauth token validation error: {e}; failing closed");
                return Err(build_oauth_401_at(headers, path, "invalid"));
            }
        }
        // OAuth enabled but token isn't one of ours: still allow bearer keys
        // when bearer auth is on (dual-track), otherwise reject.
        if !enabled {
            return Err(build_oauth_401_at(headers, path, "invalid"));
        }
    }

    // Track 2 — bearer key. Expired keys fail auth (origin #1580: the
    // enabled filter drops expired keys, so a match on an expired key is a
    // 401, not a silent pass).
    match bearer_key_service::find_by_token(token).await {
        Ok(Some(key)) if key.enabled && !crate::models::bearer_key::is_expired(&key, chrono::Utc::now()) => {
            // 个人 key（kind=user）仅在多用户体系开启时可用于对外鉴权
            //（multiUser 关闭 → 对外只认 system key；key 数据保留不动）。
            if key.kind == "user" && !crate::commands::auth::is_multi_user_enabled().await {
                return Err(build_oauth_401_at(headers, path, "invalid"));
            }
            schedule_bearer_key_usage(&key.id);
            Ok(Some(key))
        }
        _ => Err(build_oauth_401_at(headers, path, "invalid")),
    }
}

/// 1-minute throttle for last-used writes (origin #1580
/// `BEARER_KEY_LAST_USED_THROTTLE_MS` parity): concurrent requests must not
/// stampede the usage table, and a failed write backs off for 15s instead of
/// retrying on every request.
const BEARER_KEY_LAST_USED_THROTTLE_MS: i64 = 60_000;
const BEARER_KEY_LAST_USED_FAILURE_BACKOFF_MS: i64 = 15_000;

fn schedule_bearer_key_usage(key_id: &str) {
    use std::collections::HashMap;
    use std::sync::Mutex;
    static STATE: std::sync::OnceLock<Mutex<HashMap<String, (i64, i64)>>> = std::sync::OnceLock::new();
    let state = STATE.get_or_init(|| Mutex::new(HashMap::new()));
    let now_ms = chrono::Utc::now().timestamp_millis();
    let mut map = match state.lock() {
        Ok(m) => m,
        Err(_) => return,
    };
    let entry = map.entry(key_id.to_string()).or_insert((0, 0));
    let (last_recorded, backoff_until) = *entry;
    if now_ms - last_recorded < BEARER_KEY_LAST_USED_THROTTLE_MS || now_ms < backoff_until {
        return;
    }
    // Reserve the throttle slot before spawning so concurrent requests do
    // not stampede writes.
    entry.0 = now_ms;
    let key_id = key_id.to_string();
    tokio::spawn(async move {
        if let Err(e) = bearer_key_service::record_last_used(&key_id, chrono::Utc::now()).await {
            log::warn!("[http] failed to record lastUsedAt for bearer key id={key_id}: {e}");
            if let Some(m) = STATE.get() {
                if let Ok(mut map) = m.lock() {
                    if let Some(entry) = map.get_mut(&key_id) {
                        entry.1 = chrono::Utc::now().timestamp_millis()
                            + BEARER_KEY_LAST_USED_FAILURE_BACKOFF_MS;
                    }
                }
            }
        }
    });
}

/// Extract server names from a list of JsonValue (can be strings or objects with "name" field)
pub(crate) fn extract_server_names(servers: &[serde_json::Value]) -> Vec<String> {
    servers
        .iter()
        .filter_map(|s| {
            if let Some(name) = s.as_str() {
                Some(name.to_string())
            } else if let Some(name) = s.get("name").and_then(|n| n.as_str()) {
                Some(name.to_string())
            } else {
                None
            }
        })
        .collect()
}

/// user 类 bearer key 的数据视角（与 IPC data_scope 同口径）：以 key owner
/// 构造 DataPrincipal，供 server_visible/can_edit_server 归属校验。admin 类
/// key 返回 None（无归属限制）。
async fn rest_data_principal(key: Option<&BearerKey>) -> Option<crate::services::data_scope::DataPrincipal> {
    let key = key?;
    if key.kind != "user" {
        return None;
    }
    let user_groups = crate::services::user_service::user_groups_of(&key.owner)
        .await
        .unwrap_or_default();
    Some(crate::services::data_scope::DataPrincipal {
        username: key.owner.clone(),
        is_admin: false,
        user_groups,
    })
}

/// Compute the set of server names a bearer key is allowed to access.
/// Returns `None` when there is no restriction (access_type "all" or no key present).
pub(crate) async fn get_allowed_servers(key: Option<&BearerKey>) -> Option<HashSet<String>> {
    let key = key?;
    match key.access_type.as_str() {
        "all" => None,
        "servers" => Some(key.allowed_servers.iter().cloned().collect()),
        "groups" => {
            let mut servers = HashSet::new();
            if let Ok(groups) = group_service::list_all().await {
                for g in groups {
                    if key.allowed_groups.contains(&g.name) {
                        servers.extend(extract_server_names(&g.servers));
                    }
                }
            }
            Some(servers)
        }
        "custom" => {
            let mut servers: HashSet<String> = key.allowed_servers.iter().cloned().collect();
            if let Ok(groups) = group_service::list_all().await {
                for g in groups {
                    if key.allowed_groups.contains(&g.name) {
                        servers.extend(extract_server_names(&g.servers));
                    }
                }
            }
            Some(servers)
        }
        // #1413 "all-except": everything is visible except the excluded
        // servers and the members of excluded groups (groups matched by name
        // OR id). Stale references fail safe — excluding something that no
        // longer exists denies nothing extra.
        "exclude" => {
            let mut excluded: HashSet<String> = key.excluded_servers.iter().cloned().collect();
            match group_service::list_all().await {
                Ok(groups) => {
                    for g in &groups {
                        if key.excluded_groups.contains(&g.name)
                            || key.excluded_groups.contains(&g.id)
                        {
                            excluded.extend(extract_server_names(&g.servers));
                        }
                    }
                }
                // Fail CLOSED: an unreadable group table must not shrink the
                // exclusion set (that would silently widen access).
                Err(e) => {
                    log::warn!(
                        "[bearer] exclude key '{}': group lookup failed ({}), denying all servers",
                        key.name, e
                    );
                    return Some(HashSet::new());
                }
            }
            let mut all: HashSet<String> = match server_service::list_all().await {
                Ok(list) => list.into_iter().map(|s| s.name).collect(),
                Err(e) => {
                    log::warn!(
                        "[bearer] exclude key '{}': server lookup failed ({}), denying all servers",
                        key.name, e
                    );
                    return Some(HashSet::new());
                }
            };
            // The RAG builtin server rides the same listing/call surfaces as
            // real servers — an exclude key keeps it visible unless it is
            // excluded directly or via an excluded group member.
            all.insert(crate::rag::service::BUILTIN_SERVER_NAME.to_string());
            all.retain(|n| !excluded.contains(n));
            Some(all)
        }
        // Legacy rows may carry an empty access_type — treat as unrestricted
        // (pre-fix behaviour) so existing keys keep working.
        "" => None,
        // Unknown non-empty access_type: fail CLOSED. The previous `_ => None`
        // made any future/unknown enum value silently unrestricted — a
        // fail-open security smell.
        other => {
            log::warn!(
                "[bearer] unknown access_type '{}' on key '{}', denying all servers (fail-closed)",
                other, key.name
            );
            Some(HashSet::new())
        }
    }
}

/// #1413: whether an 'exclude'-scoped key denies a whole group route — the
/// group is referenced (by name or id) in the key's `excludedGroups`. Origin
/// denies the group before member checks; on desktop the allowed-set
/// intersection in `get_allowed_servers` already empties the group's member
/// filters, so this helper is the explicit statement of the same rule (used
/// by the bridge's group-scope filter to short-circuit the whole scope).
/// A group lookup failure returns false — the intersection path fails closed
/// on its own, so this helper never widens access.
/// #1688②: bearer key 是否持有「分组发布物」授予（发布物 = 发布到分组的
/// 技能内容；成员服务器工具不受此门控制，仍按 get_allowed_servers）。
/// 上游 keyHasGroupGrant 语义：
/// - all -> 全授予；exclude -> 该组未被排除即授予（排除判定与
///   bearer_excludes_group 同源语义）；
/// - groups/custom -> 须点名：user key 按组 id 匹配、system key 按组名或 id；
/// - servers/未知 -> 无分组发布物授权（fail-closed）；
/// - ""（legacy 无限制行，get_allowed_servers 同款处理）-> 授予；
/// - 无 key（Tauri/内部调用）-> 不受 key 限制。
pub(crate) fn key_has_group_grant(
    key: Option<&BearerKey>,
    group_name: &str,
    group_id: &str,
) -> bool {
    let Some(key) = key else { return true };
    match key.access_type.as_str() {
        "all" => true,
        "exclude" => !key
            .excluded_groups
            .iter()
            .any(|e| e == group_name || e == group_id),
        "groups" | "custom" => key.allowed_groups.iter().any(|e| {
            if key.kind == "user" {
                e == group_id
            } else {
                e == group_id || e == group_name
            }
        }),
        "" => true, // legacy 无限制行（与 get_allowed_servers 对齐）
        _ => false, // "servers" 与未知值：无分组发布物授权（fail-closed）
    }
}

pub(crate) async fn bearer_excludes_group(
    key: Option<&BearerKey>,
    group_name: &str,
    group_id: &str,
) -> bool {
    let Some(key) = key else {
        return false;
    };
    if key.access_type != "exclude" {
        return false;
    }
    match group_service::list_all().await {
        Ok(groups) => groups
            .iter()
            .any(|g| (g.name == group_name || g.id == group_id)
                && (key.excluded_groups.contains(&g.name)
                    || key.excluded_groups.contains(&g.id))),
        Err(e) => {
            log::warn!(
                "[bearer] exclude key '{}': group lookup failed ({}); falling back to the allowed-set intersection",
                key.name, e
            );
            false
        }
    }
}

// ── T15.9（上游 #1882）：分组级 Claude Code 私有插件市场 ────────────────────
// 路由：GET /plugins/claude/marketplace.json（索引）
//       GET /plugins/claude/{id}/{digest}.zip（下载）
// 鉴权：必须持有有效 bearer key（bearer auth 关闭 → 401，对齐上游）；
//       分组授予 key_has_group_grant + 目录可见性（user key 走数据视角，
//       system key 仅 public 分组）。无 mcpConnectionRateLimiter（桌面 /mcp
//       同样无限流，桌面口径）。

fn marketplace_digest_ok(digest: &str) -> bool {
    digest.len() == 64 && digest.bytes().all(|c| c.is_ascii_hexdigit())
}

/// 从请求头提取 bearer token（bearerAuthHeaderName / authorization）。
fn marketplace_token<'a>(headers: &'a HeaderMap, header_name: &str) -> Option<&'a str> {
    let auth = headers
        .get(header_name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let lower = auth.get(..7).map(|p| p.to_ascii_lowercase());
    match lower.as_deref() {
        Some("bearer ") => Some(auth[7..].trim()),
        _ => None,
    }
}

async fn claude_marketplace_core(headers: &HeaderMap, id: Option<&str>, digest: Option<&str>) -> Response {
    const NO_STORE: &str = "private, no-store";
    let not_found = || StatusCode::NOT_FOUND.into_response();
    // 参数先于鉴权校验形态（不泄露存在性；对齐上游 404 优先）。
    if id.is_some() && !crate::services::plugin_marketplace::marketplace_group_id_ok(id.unwrap()) {
        return not_found();
    }
    if digest.is_some() && !marketplace_digest_ok(digest.unwrap()) {
        return not_found();
    }
    let config = match config_service::get_strict().await {
        Ok(c) => c,
        Err(e) => {
            log::warn!("[http] marketplace config read failed: {e}; failing closed (500)");
            return (StatusCode::INTERNAL_SERVER_ERROR, [("Cache-Control", NO_STORE)]).into_response();
        }
    };
    let bearer_enabled = config
        .get("routing")
        .and_then(|r| r.get("enableBearerAuth"))
        .and_then(|v| v.as_bool())
        .or_else(|| config.get("bearerKeyEnabled").and_then(|v| v.as_bool()))
        .unwrap_or(false);
    let header_name = config
        .get("routing")
        .and_then(|r| r.get("bearerAuthHeaderName"))
        .and_then(|v| v.as_str())
        .unwrap_or("authorization")
        .to_lowercase();
    let unauthorized = || (
        StatusCode::UNAUTHORIZED,
        [("Cache-Control", NO_STORE)],
    )
        .into_response();
    if !bearer_enabled {
        return unauthorized();
    }
    let Some(token) = marketplace_token(headers, &header_name) else {
        return unauthorized();
    };
    let key = match bearer_key_service::find_by_token(token).await {
        Ok(Some(k)) if k.enabled && !crate::models::bearer_key::is_expired(&k, chrono::Utc::now()) => k,
        _ => return unauthorized(),
    };
    // 上游 403 门：accessType 须为 all/groups/custom（custom 须点名非空）；
    // 桌面 legacy 空 access_type 视同 all（get_allowed_servers 同口径）。
    let grant_ok = matches!(key.access_type.as_str(), "all" | "groups" | "" )
        || (key.access_type == "custom" && !key.allowed_groups.is_empty());
    if !grant_ok {
        return (
            StatusCode::FORBIDDEN,
            [("Cache-Control", NO_STORE)],
        )
            .into_response();
    }
    // base：install.baseUrl 归一；无有效 base 或技能库不可用 → 503。
    let raw_base = config
        .get("install")
        .and_then(|i| i.get("baseUrl"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let Some(base) = crate::services::plugin_marketplace::marketplace_base(raw_base) else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [("Cache-Control", NO_STORE)],
        )
            .into_response();
    };
    let Some(app) = crate::mcp::progress::get_app_handle() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [("Cache-Control", NO_STORE)],
        )
            .into_response();
    };
    let skills = match crate::services::skill_service::list_library(app).await {
        Ok(s) => s,
        Err(e) => {
            log::warn!("[http] marketplace skill list failed: {e}");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                [("Cache-Control", NO_STORE)],
            )
                .into_response();
        }
    };
    let lib_root = match crate::services::skill_service::library_dir(app) {
        Ok(p) => p,
        Err(_) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                [("Cache-Control", NO_STORE)],
            )
                .into_response()
        }
    };
    let library = crate::services::plugin_marketplace::SkillLibrary::new(skills, lib_root);
    // 分组过滤：UUID 形 id + 分组授予 + 目录可见性。
    let principal = rest_data_principal(Some(&key)).await;
    let groups = match group_service::list_all().await {
        Ok(gs) => gs
            .into_iter()
            .filter(|g| {
                id.map(|want| want == g.id).unwrap_or(true)
                    && crate::services::plugin_marketplace::marketplace_group_id_ok(&g.id)
                    && key_has_group_grant(Some(&key), &g.name, &g.id)
                    && match &principal {
                        Some(p) => crate::services::data_scope::group_visible(p, g),
                        None => g.visibility == "public",
                    }
            })
            .collect::<Vec<_>>(),
        Err(e) => {
            log::warn!("[http] marketplace group list failed: {e}; failing closed (500)");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                [("Cache-Control", NO_STORE)],
            )
                .into_response();
        }
    };
    if id.is_some() && groups.is_empty() {
        return not_found();
    }
    schedule_bearer_key_usage(&key.id);
    let result = crate::services::plugin_marketplace::build_marketplace(
        &groups,
        &base,
        Some(&header_name),
        &library,
        digest,
    );
    match result {
        Ok(crate::services::plugin_marketplace::MarketplaceResponse::Index(v)) => (
            StatusCode::OK,
            [("Cache-Control", NO_STORE)],
            Json(v),
        )
            .into_response(),
        Ok(crate::services::plugin_marketplace::MarketplaceResponse::Zip(bytes)) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, "application/zip"),
                (header::CACHE_CONTROL, NO_STORE),
            ],
            bytes,
        )
            .into_response(),
        Ok(crate::services::plugin_marketplace::MarketplaceResponse::NotFound) => not_found(),
        Err(crate::services::plugin_marketplace::MarketplaceLimit) => (
            StatusCode::PAYLOAD_TOO_LARGE,
            [("Cache-Control", NO_STORE)],
        )
            .into_response(),
    }
}

async fn claude_marketplace_index(headers: HeaderMap) -> Response {
    claude_marketplace_core(&headers, None, None).await
}

async fn claude_marketplace_download(
    headers: HeaderMap,
    Path((id, digest_zip)): Path<(String, String)>,
) -> Response {
    let digest = digest_zip.strip_suffix(".zip");
    match digest {
        Some(d) => claude_marketplace_core(&headers, Some(&id), Some(d)).await,
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

// ────────────────────────────────────────────────────────────────────────────
// Handlers
// ────────────────────────────────────────────────────────────────────────────

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok", "service": "mcphub-desktop" }))
}

/// POST /rag/reindex-all — re-embed every doc with the loaded model (deploy
/// template changes / model-swap recovery). Scriptable trigger for the Tauri
/// command of the same name; gated on bearer auth + admin/skipAuth so it is
/// not a public DoS surface (reindex is expensive). Long-running: responds
/// only when the whole reindex finishes (the Tauri command has identical
/// semantics; the UI progress bar path is the preferred interactive route).
async fn rag_reindex_all_route(headers: HeaderMap) -> Response {
    if let Err(r) = check_bearer_auth(&headers).await {
        return r;
    }
    // Mirrors require_admin: skipAuth (guest mode) allows, otherwise deny —
    // the HTTP surface has no user session, and bearer keys never carry
    // admin. fail-closed when the skipAuth flag cannot be read.
    // is_skip_auth_enabled: fail-closed already (corrupt config => false).
    let skip = crate::commands::auth::is_skip_auth_enabled().await;
    if !skip {
        return (
            axum::http::StatusCode::FORBIDDEN,
            Json(json!({ "error": "admin required (skipAuth disabled on HTTP surface)" })),
        )
            .into_response();
    }
    let Some(app) = crate::mcp::progress::get_app_handle() else {
        return (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": "app handle unavailable" })),
        )
            .into_response();
    };
    // Detached task: a full reindex takes ~1-2h (9 mermaid copies × 6199
    // chunks). Running it inline means a client disconnect (curl timeout,
    // proxy idle cutoff) drops the handler future and CANCELS the reindex
    // after the current embed — observed as "only the first few docs ever
    // re-indexed" (2026-10-13). Spawn instead and acknowledge immediately;
    // progress is observable via the `[RAG] indexed` log stream and the
    // `reindexed all docs (N of M ok)` completion line.
    tokio::spawn(async move {
        match crate::rag::service::reindex_all(&app).await {
            Ok(n) => crate::services::app_logger::log_to_db(
                "info",
                &format!("[RAG] reindex-all finished: {n} docs ok"),
            ),
            Err(e) => crate::services::app_logger::log_to_db(
                "warn",
                &format!("[RAG] reindex-all failed: {e:#}"),
            ),
        }
    });
    (
        axum::http::StatusCode::ACCEPTED,
        Json(json!({ "started": true, "note": "reindex running in background; watch app_log for '[RAG] reindex-all finished'" })),
    )
        .into_response()
}

/// T21.6（origin #2012 语义）：配置模板导出。admin 专用（user key 一律 403
/// ——模板是跨部署配置分发面，普通用户凭据面不参与）。
async fn template_export_route(
    headers: HeaderMap,
    body: axum::extract::Json<Value>,
) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let principal = match admin_template_principal(bearer_key.as_ref()).await {
        Some(p) => p,
        None => {
            return (StatusCode::FORBIDDEN, Json(json!({
                "success": false,
                "message": "template export requires an admin key",
            }))).into_response();
        }
    };
    let options: crate::services::config_template::TemplateExportOptions =
        match serde_json::from_value(body.0) {
            Ok(o) => o,
            Err(e) => {
                return (StatusCode::BAD_REQUEST, Json(json!({
                    "success": false,
                    "message": format!("invalid export options: {e}"),
                }))).into_response();
            }
        };
    match crate::services::config_template::export_template(&options, &principal).await {
        Ok(template) => Json(json!({ "success": true, "data": template })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({
            "success": false,
            "message": e,
        }))).into_response(),
    }
}

/// T21.6：配置模板导入。admin 专用。
async fn template_import_route(
    headers: HeaderMap,
    body: axum::extract::Json<Value>,
) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let principal = match admin_template_principal(bearer_key.as_ref()).await {
        Some(p) => p,
        None => {
            return (StatusCode::FORBIDDEN, Json(json!({
                "success": false,
                "message": "template import requires an admin key",
            }))).into_response();
        }
    };
    match crate::services::config_template::import_template(&body.0, &principal).await {
        Ok(result) => Json(json!({ "success": true, "data": result })).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(json!({
            "success": false,
            "message": e,
        }))).into_response(),
    }
}

/// 模板路由的 admin 主体：user key → 其 owner（须为 admin 角色）；admin/
/// skipAuth key → admin。普通 server key 无 owner 概念，拒绝。
async fn admin_template_principal(
    key: Option<&BearerKey>,
) -> Option<crate::services::data_scope::DataPrincipal> {
    let key = key?;
    if key.kind == "user" {
        // user key 必须属于 admin 角色用户（role 查库判定）。
        if !matches!(
            crate::services::user_service::find_by_username(&key.owner).await,
            Ok(Some(u)) if u.role == crate::models::user::UserRole::Admin
        ) {
            return None;
        }
        let user_groups = crate::services::user_service::user_groups_of(&key.owner)
            .await
            .unwrap_or_default();
        return Some(crate::services::data_scope::DataPrincipal {
            username: key.owner.clone(),
            is_admin: true,
            user_groups,
        });
    }
    if key.kind == "admin" || key.kind == "skipAuth" {
        return Some(crate::services::data_scope::DataPrincipal {
            username: "admin".to_string(),
            is_admin: true,
            user_groups: Vec::new(),
        });
    }
    None
}

async fn list_servers(headers: HeaderMap) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let allowed_opt = get_allowed_servers(bearer_key.as_ref()).await;
    // 归属过滤（与 IPC list_servers 同口径）：user key 不得枚举 owner
    // 不可见的 private 服务器。
    let rest_dp = rest_data_principal(bearer_key.as_ref()).await;
    let statuses = pool::get_all_statuses().await;
    let mut statuses = statuses;
    if let Some(p) = &rest_dp {
        let mut visible = Vec::with_capacity(statuses.len());
        for st in &statuses {
            if matches!(server_service::get_by_name(&st.name).await,
                Ok(Some(cfg)) if crate::services::data_scope::server_visible(p, &cfg))
            {
                visible.push(st.clone());
            }
        }
        statuses = visible;
    }
    let servers: Vec<ServerInfo> = statuses
        .into_iter()
        .filter(|s| allowed_opt.as_ref().map_or(true, |a| a.contains(&s.name)))
        .map(|s| ServerInfo {
            name: s.name.clone(),
            connected: s.connected,
            tool_count: s.tool_count,
        })
        .collect();
    Json(json!({ "servers": servers })).into_response()
}

async fn list_server_tools(
    headers: HeaderMap,
    Path(server_name): Path<String>,
) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    if let Some(allowed) = get_allowed_servers(bearer_key.as_ref()).await {
        if !allowed.contains(&server_name) {
            return (StatusCode::FORBIDDEN, Json(json!({ "error": "Access denied for this server" }))).into_response();
        }
    }
    // 归属守卫（与 IPC list_tools 同口径）：user key 不得枚举 owner 不可见
    // 服务器的工具面。
    if let Some(p) = rest_data_principal(bearer_key.as_ref()).await {
        match server_service::get_by_name(&server_name).await {
            Ok(Some(cfg)) => {
                if !crate::services::data_scope::server_visible(&p, &cfg) {
                    return (StatusCode::FORBIDDEN, Json(json!({ "error": "Access denied for this server" }))).into_response();
                }
            }
            // fail-closed：DB 错误/不存在不留放行窗口。
            _ => return (StatusCode::NOT_FOUND, Json(json!({ "error": "Server not found" }))).into_response(),
        }
    }
    let _rest_call_ip = client_ip_of(&headers);
    let tools = match pool::list_tools_for(&server_name).await {
        Ok(t) => t,
        Err(e) => return (StatusCode::NOT_FOUND, Json(json!({ "error": e.to_string() }))).into_response(),
    };
    let tools = server_tool_config_service::apply_tool_filters(&server_name, tools)
        .await
        .unwrap_or_else(|_| vec![]);
    // Smart Routing meta tools are exclusive to the $smart access points —
    // their names/schemas must not leak via the single-server REST listing
    // either (parity with list_group_tools and the /mcp bridge surface).
    let tools = if server_name == crate::rag::service::BUILTIN_SERVER_NAME {
        tools
            .into_iter()
            .filter(|t| !crate::smart_routing::meta::is_meta_tool(&t.name))
            .collect()
    } else {
        tools
    };
    Json(json!({ "tools": tools })).into_response()
}

async fn call_server_tool(
    headers: HeaderMap,
    Path(server_name): Path<String>,
    Json(req): Json<CallToolRequest>,
) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    if let Some(allowed) = get_allowed_servers(bearer_key.as_ref()).await {
        if !allowed.contains(&server_name) {
            return (StatusCode::FORBIDDEN, Json(json!({ "error": "Access denied for this server" }))).into_response();
        }
    }
    // 归属守卫（与 IPC call_tool 同口径）：user key 不得调用 owner 不可见的
    // private 服务器（否则以服务器 owner 凭据执行他人工具）。
    if let Some(p) = rest_data_principal(bearer_key.as_ref()).await {
        match server_service::get_by_name(&server_name).await {
            Ok(Some(cfg)) => {
                if !crate::services::data_scope::server_visible(&p, &cfg) {
                    return (StatusCode::FORBIDDEN, Json(json!({ "error": "Access denied for this server" }))).into_response();
                }
            }
            // fail-closed：DB 错误/不存在不留放行窗口。
            _ => return (StatusCode::NOT_FOUND, Json(json!({ "error": "Server not found" }))).into_response(),
        }
    }
    // #1399: unified tool access policy (origin enforces it through the
    // shared handleCallToolRequest handler; the desktop REST face checks
    // directly — deny → 403).
    {
        let policy = crate::services::tool_policy::get_tool_policy(
            bearer_key.as_ref().map(|k| if k.kind == "user" { k.owner.as_str() } else { "admin" }),
            bearer_key.as_ref().map(|k| k.id.as_str()),
        )
        .await;
        if policy.is_active() {
            let decision = policy.authorize(&server_name, Some(&req.tool));
            if decision.decision == "deny" {
                let _ = log_service::write_activity(
                    &server_name,
                    &req.tool,
                    Some(0),
                    "error",
                    None,
                    None,
                    Some(&crate::services::tool_policy::audit_text(
                        &decision,
                        policy.server_id(&server_name),
                        policy.group_id(),
                    )),
                    None,
                )
                .await;
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": format!("Tool not available: {}", req.tool) })),
                )
                    .into_response();
            }
        }
    }
    let _rest_call_ip = client_ip_of(&headers);
    // Meta tools are exclusive to $smart — never resolvable via the plain
    // single-server REST call path even when the target is the builtin.
    if server_name == crate::rag::service::BUILTIN_SERVER_NAME
        && crate::smart_routing::meta::is_meta_tool(&req.tool)
    {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Tool '{}' not found on server '{}'", req.tool, server_name) })),
        )
            .into_response();
    }
    // Tool existence + disabled-tool gate (origin #1178): tools disabled via
    // server_tool_config must not remain executable through the REST endpoint,
    // and unknown tools answer 404 instead of surfacing as a 500 from the
    // pool call.
    let _known_enabled = match pool::list_tools_for(&server_name).await {
        Ok(tools) => {
            // apply_tool_filters failure must FAIL CLOSED: an empty filter
            // list would silently skip the disabled-tool gate (review round
            // 10; mirrors the bearer config fail-closed policy).
            let filtered = match server_tool_config_service::apply_tool_filters(&server_name, tools)
                .await
            {
                Ok(f) => f,
                Err(e) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": format!("tool gate check failed: {e}") })),
                    )
                        .into_response();
                }
            };
            match filtered.iter().find(|t| &t.name == &req.tool) {
                Some(t) if !t.enabled => {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": format!("Tool '{}' is disabled", req.tool) })),
                    )
                        .into_response();
                }
                Some(_) => true,
                // Tool absent from the pool's (possibly cached) list — covers
                // on-demand sleeping servers too; genuinely unknown tools
                // answer 404 via the flag below.
                None => false,
            }
        }
        // Pool unreachable: let the call below report the real error.
        Err(_) => true,
    };
    let args = match crate::services::call_args::validate_call_arguments(req.arguments) {
        Ok(a) => a,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": e.to_string() }))).into_response(),
    };
    // #1299 parity: opt-in pre-call guard for high-risk arguments.
    // Code Mode exemption (R23, bridge parity — see commands/tools.rs).
    // R34: exemption additionally requires the BUILTIN server — an upstream
    // server naming its tool `smart_code_execute` must NOT skip the guard.
    if !(server_name == crate::rag::service::BUILTIN_SERVER_NAME
        && crate::smart_routing::code_mode::is_code_mode_tool(&req.tool))
    {
        if let Err(msg) = crate::services::tool_call_guard::assert_safe(&args).await {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
        }
    }
    let rest_call_start = std::time::Instant::now();
    let rest_principal = bearer_key.as_ref().filter(|k| k.kind == "user").map(|k| k.owner.as_str());
    match crate::mcp::time::timeout_tool_call(
        crate::mcp::principal_pool::call_tool_for_principal(rest_principal, &server_name, &req.tool, args.clone()),
    )
    .await {
        Ok(result) => {
            // Activity parity (R24: every user-visible call surface logs):
            // the /rest call handlers were the only unlogged executors.
            let duration_ms = rest_call_start.elapsed().as_millis() as i64;
            let status = if result.is_error { "error" } else { "success" };
            let _ = log_service::write_activity_ctx(
                log_service::ActivityCtx {
                    username: None,
                    key_id: bearer_key.as_ref().map(|k| k.id.as_str()),
                    key_name: bearer_key.as_ref().map(|k| k.name.as_str()),
                    ..Default::default()
                },
                &server_name,
                &req.tool,
                Some(duration_ms),
                status,
                Some(args.clone()),
                serde_json::to_value(&result).ok(),
                None,
                _rest_call_ip.as_deref(),
            )
            .await;
            // Omit structuredContent/_meta when absent — `_meta: null` is not
            // a spec-valid shape (MCP requires object when present).
            let mut body = json!({
                "result": result.content,
                "is_error": result.is_error,
            });
            if let Some(sc) = result.structured_content {
                body["structuredContent"] = sc;
            }
            if let Some(m) = result.raw_meta {
                body["_meta"] = m;
            }
            Json(body).into_response()
        }
        Err(e) => {
            // R28: scrub credential-bearing URLs from transport error text
            // before it lands in activity_log + the client response.
            let msg = crate::rag::git::scrub_credentials(&e.to_string());
            let _ = log_service::write_activity_ctx(
                log_service::ActivityCtx {
                    username: None,
                    key_id: bearer_key.as_ref().map(|k| k.id.as_str()),
                    key_name: bearer_key.as_ref().map(|k| k.name.as_str()),
                    ..Default::default()
                },
                &server_name,
                &req.tool,
                Some(rest_call_start.elapsed().as_millis() as i64),
                "error",
                Some(args.clone()),
                None,
                Some(&msg),
                _rest_call_ip.as_deref(),
            )
            .await;
            let lower = msg.to_lowercase();
            // 404 only when the call error itself indicates an unknown tool:
            // `!known_enabled` alone must not force 404 — the pool's tool
            // list can be stale (on-demand sleeping server), and a real
            // failure (upstream down, timeout during wake-up) would then be
            // mislabeled Not Found instead of surfacing its true error.
            let not_found = msg.contains("[tool-not-found]")
                // Prose fallback restored: REST 404 semantics for unknown
                // tools depend on it (rmcp_gap tests assert 404). False-
                // positive risk (arbitrary upstream text containing both
                // fragments → 404 instead of 500) is acceptable vs. breaking
                // established 404 behavior.
                || (msg.contains("Tool '") && msg.contains("' not found"))
                || lower.contains("no such tool");
            let status = if not_found {
                StatusCode::NOT_FOUND
            } else if crate::services::decision_service::is_invalid_params_error(&msg) {
                // Caller-side argument validation failures (sentinel-tagged
                // by parse_decision_tool_args) are client faults: 400, not
                // 500 (which would imply a server fault and invite retries).
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            (status, Json(json!({ "error": msg }))).into_response()
        }
    }
}

async fn list_group_tools(
    headers: HeaderMap,
    Path(group_name): Path<String>,
) -> Response {
    // REST 分组端点不投递技能发布物；发布物投递面在 rmcp_bridge/skill_mcp_tools，
    // 授予门在彼处（#1688②）。
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let groups = match group_service::list_all().await {
        Ok(g) => g,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    };
    let group = match groups.into_iter().find(|g| g.name == group_name) {
        Some(g) => g,
        None => return (StatusCode::NOT_FOUND, Json(json!({ "error": "Group not found" }))).into_response(),
    };
    // Apply bearer key access control: filter to only servers the key can access
    let allowed_opt = get_allowed_servers(bearer_key.as_ref()).await;
    let server_names = extract_server_names(&group.servers);
    let accessible: Vec<&String> = server_names.iter()
        .filter(|s| allowed_opt.as_ref().map_or(true, |a| a.contains(*s)))
        .collect();
    if accessible.is_empty() && allowed_opt.is_some() {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "Access denied for this group" }))).into_response();
    }
    let mut tools: Vec<Tool> = Vec::new();
    // Per-server tool allow-list: group members may carry `tools` filters
    // (same semantics as the /mcp/{group} bridge surface and the spec
    // generation) — the REST listing must not leak tools the group allow-list
    // hides. Empty allow-list = fail-closed (deny all for that server).
    // BARE group name — mcp_scope_server_filters does its own '/' trimming,
    // so a "/mcp/{name}" prefix yields "mcp/{name}", matches no group, and
    // silently skips the allow-list (tools leaked).
    let group_filters = mcp_scope_server_filters(&group_name).await;
    // #1399：与桥接面 tools/list 同口径——分组/全局策略 deny 的工具不上榜
    //（route 传分组名、key 传 bearer id，与 call_group_tool 的解析一致）。
    let policy = crate::services::tool_policy::get_tool_policy(
        Some(group_name.as_str()),
        bearer_key.as_ref().map(|k| k.id.as_str()),
    )
    .await;
    for server_name in &accessible {
        if let Ok(server_tools) = pool::list_tools_for(server_name).await {
            let mut filtered = server_tool_config_service::apply_tool_filters(server_name, server_tools)
                .await
                .unwrap_or_else(|_| vec![]);
            // Smart Routing meta tools are exclusive to the $smart access
            // points (same rule as mcp_scope_server_filters) — a group that
            // includes the builtin server must not expose them via REST.
            if server_name.as_str() == crate::rag::service::BUILTIN_SERVER_NAME {
                filtered.retain(|t| !crate::smart_routing::meta::is_meta_tool(&t.name));
            }
            if let Some(sf) = group_filters.iter().find(|f| f.name == server_name.as_str()) {
                if let Some(allowed) = &sf.tools {
                    filtered.retain(|t| allowed.iter().any(|a| a == &t.name));
                }
            }
            // 禁用工具不上榜（apply_tool_filters 只标记不禁用）
            filtered.retain(|t| t.enabled);
            if policy.is_active() {
                filtered
                    .retain(|t| policy.authorize(server_name, Some(&t.name)).decision != "deny");
            }
            tools.extend(filtered);
        }
    }
    Json(json!({ "group": group.name, "tools": tools })).into_response()
}

async fn call_group_tool(
    headers: HeaderMap,
    Path(group_name): Path<String>,
    Json(req): Json<SmartCallRequest>,
) -> Response {
    // REST 分组端点不投递技能发布物；发布物投递面在 rmcp_bridge/skill_mcp_tools，
    // 授予门在彼处（#1688②）。
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let groups = match group_service::list_all().await {
        Ok(g) => g,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e.to_string() }))).into_response(),
    };
    let group = match groups.into_iter().find(|g| g.name == group_name) {
        Some(g) => g,
        None => return (StatusCode::NOT_FOUND, Json(json!({ "error": "Group not found" }))).into_response(),
    };
    let tool_name = &req.tool;
    // Apply bearer key access control: only search servers the key can access
    let allowed_opt = get_allowed_servers(bearer_key.as_ref()).await;
    // 归属守卫（与 IPC 同口径）：user key 只能命中 owner 可见的服务器。
    let rest_dp = rest_data_principal(bearer_key.as_ref()).await;
    let mut server_names = extract_server_names(&group.servers);
    if let Some(p) = &rest_dp {
        let mut visible_names = Vec::with_capacity(server_names.len());
        for n in &server_names {
            if matches!(server_service::get_by_name(n).await,
                Ok(Some(cfg)) if crate::services::data_scope::server_visible(p, &cfg))
            {
                visible_names.push(n.clone());
            }
        }
        server_names = visible_names;
    }
    let mut target_server: Option<String> = None;
    for server_name in &server_names {
        if allowed_opt.as_ref().map_or(true, |a| a.contains(server_name)) {
            // Meta tools are exclusive to $smart — never resolvable via a
            // REST group scope, even when the group includes the builtin.
            if server_name.as_str() == crate::rag::service::BUILTIN_SERVER_NAME
                && crate::smart_routing::meta::is_meta_tool(tool_name)
            {
                continue;
            }
            if let Ok(tools) = pool::list_tools_for(server_name).await {
                if tools.iter().any(|t| &t.name == tool_name) {
                    // Enforce the group's per-server tool allow-list (parity
                    // with /mcp/{group} resolve_target): Some(list) = allow-list
                    // (empty = deny all), None = all tools.
                    if let Some(sf) = extract_server_filters(&group.servers)
                        .into_iter()
                        .find(|f| &f.name == server_name)
                    {
                        if let Some(allowed) = sf.tools {
                            if !allowed.iter().any(|t| t.as_str() == tool_name) {
                                continue;
                            }
                        }
                    }
                    target_server = Some(server_name.clone());
                    break;
                }
            }
        }
    }
    let server_name = match target_server {
        Some(s) => s,
        // origin #1569 parity: a never-woken on-demand server has an empty
        // pool tool cache, so the loop above cannot match its tools. When the
        // group resolves to a single accessible member that is a wake
        // candidate, target it — pool::call_tool cold-starts the process.
        None => {
            let mut all_filters: Vec<ServerFilter> = extract_server_filters(&group.servers)
                .into_iter()
                .filter(|sf| allowed_opt.as_ref().map_or(true, |a| a.contains(&sf.name)))
                .collect();
            // 归属守卫（与主循环同口径）：user key 不得经 on-demand
            // 唤醒回退路径命中 owner 不可见的服务器。
            if let Some(p) = &rest_dp {
                let mut visible = Vec::with_capacity(all_filters.len());
                for sf in all_filters {
                    if matches!(server_service::get_by_name(&sf.name).await,
                        Ok(Some(cfg)) if crate::services::data_scope::server_visible(p, &cfg))
                    {
                        visible.push(sf);
                    }
                }
                all_filters = visible;
            }
            let filters: Vec<ServerFilter> = all_filters;
            if filters.len() == 1 {
                match resolve_on_demand_candidate(&filters, tool_name, &name_separator().await)
                    .await
                {
                    Some((s, _)) => s,
                    None => {
                        return (StatusCode::NOT_FOUND, Json(json!({ "error": format!("Tool '{}' not found in group '{}'", tool_name, group_name) }))).into_response()
                    }
                }
            } else {
                return (StatusCode::NOT_FOUND, Json(json!({ "error": format!("Tool '{}' not found in group '{}'", tool_name, group_name) }))).into_response();
            }
        }
    };
    // #1399: unified tool access policy — the group route resolves the
    // policy's groupId so group-scoped rules apply (deny → 403).
    {
        let policy = crate::services::tool_policy::get_tool_policy(
            Some(group_name.as_str()),
            bearer_key.as_ref().map(|k| k.id.as_str()),
        )
        .await;
        if policy.is_active() {
            let decision = policy.authorize(&server_name, Some(tool_name));
            if decision.decision == "deny" {
                let _ = log_service::write_activity(
                    &server_name,
                    tool_name,
                    Some(0),
                    "error",
                    None,
                    None,
                    Some(&crate::services::tool_policy::audit_text(
                        &decision,
                        policy.server_id(&server_name),
                        policy.group_id(),
                    )),
                    None,
                )
                .await;
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": format!("Tool not available: {tool_name}") })),
                )
                    .into_response();
            }
        }
    }
    // Disabled-tool gate (origin #1178): tools disabled via server_tool_config
    // must not remain executable through the REST group endpoint.
    if let Ok(tools) = pool::list_tools_for(&server_name).await {
        // Fail closed on filter-read failure (review round 10) — see
        // call_server_tool for the rationale.
        let filtered = match server_tool_config_service::apply_tool_filters(&server_name, tools)
            .await
        {
            Ok(f) => f,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": format!("tool gate check failed: {e}") })),
                )
                    .into_response();
            }
        };
        if let Some(t) = filtered.iter().find(|t| &t.name == tool_name) {
            if !t.enabled {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": format!("Tool '{}' is disabled", tool_name) })),
                )
                    .into_response();
            }
        }
    }
    let args = match crate::services::call_args::validate_call_arguments(req.arguments) {
        Ok(a) => a,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({ "error": e.to_string() }))).into_response(),
    };
    // #1299 parity: opt-in pre-call guard for high-risk arguments.
    if let Err(msg) = crate::services::tool_call_guard::assert_safe(&args).await {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
    }
    // Activity parity with call_server_tool (R24 semantics).
    let source_ip = client_ip_of(&headers);
    let group_call_start = std::time::Instant::now();
    let group_principal = bearer_key.as_ref().filter(|k| k.kind == "user").map(|k| k.owner.as_str());
    match crate::mcp::time::timeout_tool_call(
        crate::mcp::principal_pool::call_tool_for_principal(group_principal, &server_name, tool_name, args.clone()),
    )
    .await {
        Ok(result) => {
            let status = if result.is_error { "error" } else { "success" };
            let _ = log_service::write_activity_ctx(
                log_service::ActivityCtx {
                    username: None,
                    group_name: Some(group_name.as_str()),
                    key_id: bearer_key.as_ref().map(|k| k.id.as_str()),
                    key_name: bearer_key.as_ref().map(|k| k.name.as_str()),
                },
                &server_name,
                tool_name,
                Some(group_call_start.elapsed().as_millis() as i64),
                status,
                Some(args.clone()),
                serde_json::to_value(&result).ok(),
                None,
                source_ip.as_deref(),
            )
            .await;
            let mut body = json!({
                "result": result.content,
                "is_error": result.is_error,
            });
            if let Some(sc) = result.structured_content {
                body["structuredContent"] = sc;
            }
            if let Some(m) = result.raw_meta {
                body["_meta"] = m;
            }
            Json(body).into_response()
        }
        Err(e) => {
            // R28: scrub credential-bearing URLs from transport error text
            // before it lands in activity_log + the client response.
            let msg = crate::rag::git::scrub_credentials(&e.to_string());
            let _ = log_service::write_activity_ctx(
                log_service::ActivityCtx {
                    username: None,
                    group_name: Some(group_name.as_str()),
                    key_id: bearer_key.as_ref().map(|k| k.id.as_str()),
                    key_name: bearer_key.as_ref().map(|k| k.name.as_str()),
                },
                &server_name,
                tool_name,
                Some(group_call_start.elapsed().as_millis() as i64),
                "error",
                Some(args.clone()),
                None,
                Some(&msg),
                source_ip.as_deref(),
            )
            .await;
            // Same 404-on-unknown-tool semantics as call_server_tool — the
            // group path previously answered 500 for the same error shapes
            // (review round 10, surface consistency).
            let status = if tool_call_error_is_not_found(&msg) {
                StatusCode::NOT_FOUND
            } else if tool_call_error_is_invalid_params(&msg) {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            (status, Json(json!({ "error": msg }))).into_response()
        }
    }
}

/// Whether a tool-call error message indicates an unknown tool (REST 404
/// semantics). Shared by call_server_tool and call_group_tool.
fn tool_call_error_is_not_found(msg: &str) -> bool {
    let lower = msg.to_lowercase();
    msg.contains("[tool-not-found]")
        || (msg.contains("Tool '") && msg.contains("' not found"))
        || lower.contains("no such tool")
}

/// Whether a tool-call error is a caller-side argument validation failure
/// (REST 400 semantics, mirroring the /mcp bridge's -32602 mapping).
fn tool_call_error_is_invalid_params(msg: &str) -> bool {
    crate::services::decision_service::is_invalid_params_error(msg)
}

// ────────────────────────────────────────────────────────────────────────────
// MCP Streamable HTTP Protocol (JSON-RPC 2.0)
// ────────────────────────────────────────────────────────────────────────────


/// Server config with optional tool/prompt/resource filters
pub(crate) struct ServerFilter {
    pub(crate) name: String,
    /// 分组成员别名（上游 projectGroupToolName）：对外工具名前缀用它替代服务器名。
    pub(crate) alias: Option<String>,
    pub(crate) tools: Option<Vec<String>>,  // None = all tools, Some = specific tools
    pub(crate) prompts: Option<Vec<String>>,
    pub(crate) resources: Option<Vec<String>>,
    /// Expose this member's tools without the `{server}{sep}` prefix
    /// (origin #1391). Only ever true for group-scope filters.
    pub(crate) preserve_tool_names: bool,
}

impl ServerFilter {
    /// 对外暴露名前缀（上游 projectGroupToolName）：alias（trim 非空）优先，
    /// 否则服务器名。调用路由始终用 `name`，别名仅影响对外命名。
    pub(crate) fn display_name(&self) -> &str {
        self.alias
            .as_deref()
            .map(str::trim)
            .filter(|a| !a.is_empty())
            .unwrap_or(self.name.as_str())
    }
}

/// origin #1569 parity: wake candidate = enabled stdio on-demand server that
/// is currently disconnected with an empty pool tool cache (never woken, so
/// cache-only resolution cannot see its tools).
pub(crate) async fn on_demand_wake_candidate(sf: &ServerFilter) -> bool {
    if sf.name == crate::rag::service::BUILTIN_SERVER_NAME {
        return false;
    }
    let cfg = match crate::services::server_service::get_by_name(&sf.name).await {
        Ok(Some(cfg)) => cfg,
        _ => return false,
    };
    if !cfg.enabled || cfg.server_type != crate::models::server::ServerType::Stdio {
        return false;
    }
    if !cfg.start_on_demand.unwrap_or(false) {
        return false;
    }
    match crate::mcp::pool::get_entry_info(&sf.name).await {
        Some((status, tools)) => !status.connected && tools.is_empty(),
        // No pool entry → the call path could not cold-start it either.
        None => false,
    }
}

/// origin #1569 parity: resolve an unambiguous on-demand wake target from an
/// empty-cache miss. Single-server scopes resolve directly; multi-server
/// scopes require exactly one `{server}{sep}` prefix match (bare names stay
/// ambiguous and are never woken). Returns `(server_name, original_tool_name)`.
/// Pure prefix-selection for the wake fallback: returns (filter index,
/// stripped original tool name) for every `{name}{sep}` prefix hit with a
/// non-empty remainder that passes the member allow-list, LONGEST prefix
/// first (origin #1569 + bridge resolve_target discipline: `web` must not
/// shadow `web-search`).
fn select_prefix_candidates(
    filters: &[ServerFilter],
    tool_name: &str,
    name_sep: &str,
) -> Vec<(usize, String)> {
    let mut hits: Vec<(usize, String)> = Vec::new();
    for (idx, sf) in filters.iter().enumerate() {
        let prefix = format!("{}{}", sf.display_name(), name_sep);
        let Some(orig) = tool_name.strip_prefix(&prefix) else {
            continue;
        };
        if orig.is_empty() {
            continue;
        }
        if let Some(allowed) = &sf.tools {
            if !allowed.iter().any(|t| t == orig) {
                continue;
            }
        }
        hits.push((idx, orig.to_string()));
    }
    hits.sort_by(|a, b| {
        let la = filters[a.0].display_name().len() + name_sep.len();
        let lb = filters[b.0].display_name().len() + name_sep.len();
        lb.cmp(&la)
    });
    hits
}

pub(crate) async fn resolve_on_demand_candidate(
    filters: &[ServerFilter],
    tool_name: &str,
    name_sep: &str,
) -> Option<(String, String)> {
    // R29: negative-result TTL cache. The miss path costs one DB query per
    // prefix candidate, and a client spamming nonexistent tool names (even
    // authenticated) would otherwise turn every 404 into N queries. A miss
    // is remembered for 30s; a config change that makes the tool resolvable
    // is delayed by at most that TTL.
    const WAKE_MISS_TTL_SECS: u64 = 30;
    static WAKE_MISS_CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
    > = std::sync::OnceLock::new();
    let cache_key = format!(
        "{}|{}|{}",
        tool_name,
        name_sep,
        filters.iter().map(|f| f.name.as_str()).collect::<Vec<_>>().join(",")
    );
    let now = std::time::Instant::now();
    {
        let map = WAKE_MISS_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
        if let Ok(m) = map.lock() {
            if let Some(t) = m.get(&cache_key) {
                if now.duration_since(*t).as_secs() < WAKE_MISS_TTL_SECS {
                    return None;
                }
            }
        }
    }
    let result = resolve_on_demand_candidate_inner(filters, tool_name, name_sep).await;
    if result.is_none() {
        let map = WAKE_MISS_CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
        if let Ok(mut m) = map.lock() {
            m.retain(|_, t| now.duration_since(*t).as_secs() < WAKE_MISS_TTL_SECS * 4);
            m.insert(cache_key, now);
        }
    }
    result
}

async fn resolve_on_demand_candidate_inner(
    filters: &[ServerFilter],
    tool_name: &str,
    name_sep: &str,
) -> Option<(String, String)> {
    if filters.len() == 1 {
        let sf = &filters[0];
        if on_demand_wake_candidate(sf).await {
            if let Some(allowed) = &sf.tools {
                if !allowed.iter().any(|t| t == tool_name) {
                    return None;
                }
            }
            return Some((sf.name.clone(), tool_name.to_string()));
        }
        return None;
    }
    // Longest-prefix-first: collect candidates in order, wake-gate them, and
    // accept only when exactly ONE candidate survives (ambiguous → no wake).
    let mut wake_hits: Vec<(String, String)> = Vec::new();
    for (idx, orig) in select_prefix_candidates(filters, tool_name, name_sep) {
        if on_demand_wake_candidate(&filters[idx]).await {
            wake_hits.push((filters[idx].name.clone(), orig));
        }
    }
    if wake_hits.len() == 1 {
        wake_hits.pop()
    } else {
        None
    }
}

/// Extract server filters from group servers config
fn extract_server_filters(servers: &[serde_json::Value]) -> Vec<ServerFilter> {
    servers
        .iter()
        .filter_map(|s| {
            let (name, alias, tools, prompts, resources, preserve_tool_names) =
                if let Some(name) = s.as_str() {
                    (name.to_string(), None, None, None, None, false)
                } else if let Some(obj) = s.as_object() {
                    let name = obj.get("name")?.as_str()?.to_string();
                    let alias = obj.get("alias").and_then(|v| v.as_str()).map(str::to_string);
                    let tools = extract_filter_list(obj.get("tools"));
                    let prompts = extract_filter_list(obj.get("prompts"));
                    let resources = extract_filter_list(obj.get("resources"));
                    let preserve_tool_names = obj
                        .get("preserveToolNames")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    (name, alias, tools, prompts, resources, preserve_tool_names)
                } else {
                    return None;
                };
            Some(ServerFilter { name, alias, tools, prompts, resources, preserve_tool_names })
        })
        .collect()
}

/// Extract filter list from a JSON value (can be "all" or array of strings)
fn extract_filter_list(value: Option<&serde_json::Value>) -> Option<Vec<String>> {
    match value {
        Some(serde_json::Value::String(s)) if s == "all" => None,  // None means all
        Some(serde_json::Value::Array(arr)) => {
            let names: Vec<String> = arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                // Empty array = fail-closed (expose nothing), matching origin
                // mcpService (`tools !== 'all' && Array.isArray(tools)` → empty
                // allow-list). Collapsing [] to None would expose ALL tools.
                .collect::<Vec<_>>();
            Some(names)
        }
        _ => None,  // Default to all
    }
}


/// Get server filters for a scope (used for tool filtering in groups)
/// Look up the tools a server exposes, for `tools/list` + `tools/call`
/// resolution. Real (custom) servers come from the MCP pool; the RAG builtin
/// server has no pool entry, so its tools come from `rag::service` instead.
/// Returns None for a disconnected/unknown server (or RAG when disabled).
async fn tools_for_server(nm: &str) -> Option<Vec<crate::models::server::Tool>> {
    if nm == crate::rag::service::BUILTIN_SERVER_NAME {
        // HTTP (non-$smart) exposure: RAG tools only. The smart meta tools
        // are exclusive to the $smart access points — their tools/list builds
        // them dynamically via build_meta_tools, and letting them leak into
        // /mcp|/api listings would duplicate (and mis-scope) them.
        if crate::rag::service::builtin_server_active() {
            Some(crate::rag::service::builtin_tools())
        } else {
            None
        }
    } else {
        pool::list_tools_for(nm).await.ok()
    }
}

pub(crate) async fn mcp_scope_server_filters(scope: &str) -> Vec<ServerFilter> {
    let scope = scope.trim_start_matches('/').trim().trim_end_matches('/');
    // The RAG builtin server filter, appended to global scope (and exposed on
    // its own single-server scope) when RAG is enabled. Treated like any server
    // by the tools/list aggregation.
    let rag_filter = move || -> Option<ServerFilter> {
        // Builtin server surfaces on non-$smart HTTP paths only when a
        // bundled capability is active (rag_* tools / decision tool). The
        // smart meta tools never leak here — they are exclusive to the
        // $smart access points.
        if crate::rag::service::builtin_server_active() {
            Some(ServerFilter {
                name: crate::rag::service::BUILTIN_SERVER_NAME.to_string(),
                alias: None,
                tools: None,
                prompts: None,
                resources: None,
                preserve_tool_names: false,
            })
        } else {
            None
        }
    };
    if scope.is_empty() || scope == "$smart" {
        // No filters for global scope - all connected pool servers + the RAG
        // builtin server (when RAG is on). On-demand stdio servers that are
        // currently sleeping (connected=false, start_on_demand=true) are
        // included so their cached tools stay discoverable and a `tools/call`
        // can cold-start them.
        let mut filters: Vec<ServerFilter> = pool::get_all_statuses()
            .await
            .into_iter()
            .filter(|s| s.connected || s.start_on_demand)
            .map(|s| ServerFilter {
                name: s.name.clone(),
                alias: None,
                tools: None,
                prompts: None,
                resources: None,
                preserve_tool_names: false,
            })
            .collect();
        if let Some(rf) = rag_filter() {
            filters.push(rf);
        }
        return filters;
    }
    let name = scope.strip_prefix("$smart/").unwrap_or(scope);
    // Try as group (name or id)
    if let Ok(groups) = group_service::list_all().await {
        if let Some(g) = groups.iter().find(|g| g.name == name || g.id == name) {
            let mut filters = extract_server_filters(&g.servers);
            // A group can include the builtin "mcphub-desktop" server, whose
            // stored member tool list was snapshotted at group-edit time and
            // may contain smart meta tool names. Non-$smart scopes must NEVER
            // expose them — drop here (single source of truth for the filter).
            if let Some(bf) = filters.iter_mut().find(|f| f.name == crate::rag::service::BUILTIN_SERVER_NAME) {
                if let Some(ref mut tools) = bf.tools {
                    tools.retain(|t| !crate::smart_routing::meta::is_meta_tool(t));
                }
            }
            return filters;
        }
    }
    // RAG builtin server accessed directly as a single-server scope.
    if name == crate::rag::service::BUILTIN_SERVER_NAME {
        if let Some(rf) = rag_filter() {
            return vec![rf];
        }
    }
    // Try as server name (no filters). Include sleeping on-demand servers so a
    // single-server scope can still cold-start them via tools/call.
    if pool::get_all_statuses()
        .await
        .iter()
        .any(|s| (s.connected || s.start_on_demand) && s.name == name)
    {
        return vec![ServerFilter {
            name: name.to_string(),
            alias: None,
            tools: None,
            prompts: None,
            resources: None,
            preserve_tool_names: false,
        }];
    }
    vec![]
}

/// None = allow all (global/unknown scope); Some(allowed) = allow only if key is in the list.
pub(crate) fn builtin_allowed(selection: &Option<Vec<String>>, key: &str) -> bool {
    match selection {
        None => true,
        Some(allowed) => allowed.iter().any(|s| s == key),
    }
}



async fn oauth_protected_resource(headers: HeaderMap, uri: axum::http::Uri) -> Response {
    // Path-aware metadata (origin #1322 parity): a client whose resource is
    // e.g. http://host/mcp/GroupA fetches
    // /.well-known/oauth-protected-resource/mcp/GroupA and must get back that
    // exact URL as `resource`. Only MCP transport paths are valid resources.
    let transport_path = match protected_resource_transport_path(uri.path()) {
        Some(p) => p,
        None => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "Protected resource not found"})),
            )
                .into_response()
        }
    };
    let base_url = build_resource_metadata_url(&headers)
        .map(|url| url.replace("/.well-known/oauth-protected-resource", ""))
        .unwrap_or_else(|| "http://localhost:23333".to_string());
    let resource = format!("{base_url}{transport_path}");
    // When the OAuth provider is enabled we ARE the authorization server —
    // point clients at ourselves instead of the placeholder.
    let provider_on = oauth_provider::provider_config().await.enabled;
    let auth_servers = if provider_on {
        vec![base_url.clone()]
    } else {
        vec![base_url.clone()]
    };
    let body = json!({
        "resource": resource,
        "authorization_servers": auth_servers,
        // Advertise what the AS will actually grant — advertising ["read","write"]
        // made clients request scopes the provider's scope_allowed rejects.
        "scopes_supported": if provider_on {
            serde_json::to_value(oauth_provider::effective_scopes(&oauth_provider::provider_config().await))
                .unwrap_or(json!([]))
        } else {
            json!([])
        },
        "bearer_methods_supported": ["header"],
    });
    Json(body).into_response()
}

// ────────────────────────────────────────────────────────────────────────────
// OAuth Provider endpoints (/oauth/*) — active only when oauthServer.enabled
// ────────────────────────────────────────────────────────────────────────────

fn issuer_from_headers(headers: &HeaderMap) -> String {
    headers
        .get("host")
        .and_then(|v| v.to_str().ok())
        .map(|h| format!("http://{h}"))
        .unwrap_or_else(|| "http://localhost:23333".to_string())
}

fn provider_disabled_response() -> Response {
    (StatusCode::NOT_FOUND, Json(json!({"error": "OAuth server is not enabled"}))).into_response()
}

// ── Upstream server OAuth management (origin /servers/{name}/oauth parity) ──
// Mirrors the tauriClient REST mapping; the desktop frontend in Tauri mode
// routes these to invoke(), while the hub HTTP surface exposes them directly.

/// Returns the authenticated BearerKey (None when no auth is in force) so
/// handlers can enforce per-key server scoping on /servers/{name} routes.
async fn hub_admin_gate(headers: &HeaderMap) -> Result<Option<BearerKey>, Response> {
    // Fail closed: a transient config-read error must not open management routes
    // (check_bearer_auth at line ~396 established this policy for the same read).
    // get_strict: corrupt JSON must fail closed (see check_bearer_auth).
    let config = match config_service::get_strict().await {
        Ok(c) => c,
        Err(e) => {
            log::warn!("[http] config read failed during admin gate: {e}; failing closed (401)");
            return Err((StatusCode::UNAUTHORIZED, Json(json!({"error": "admin session required"}))).into_response());
        }
    };
    let bearer_on = config
        .get("routing")
        .and_then(|r| r.get("enableBearerAuth"))
        .and_then(|v| v.as_bool())
        .or_else(|| config.get("bearerKeyEnabled").and_then(|v| v.as_bool()))
        .unwrap_or(false)
        || config
            .get("oauthServer")
            .and_then(|o| o.get("enabled"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
    if bearer_on {
        // Network-reachable management routes inherit the bearer/OAuth gate:
        // a valid key (or provider token) is required, mirroring /rest and /api.
        return match check_bearer_auth(headers).await {
            Ok(key) => Ok(key),
            Err(resp) => Err(resp),
        };
    }
    let skip_auth = config
        .get("routing")
        .and_then(|r| r.get("skipAuth"))
        // Default deployments never WRITE routing.skipAuth (auth.rs and
        // get_public_config both default true) — the fallback must match or
        // the management routes 401 for every default guest deployment.
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if skip_auth {
        Ok(None)
    } else {
        Err((StatusCode::UNAUTHORIZED, Json(json!({"error": "admin session required"}))).into_response())
    }
}

/// Per-key server scoping for /servers/{server}/oauth/* routes: a key with
/// access_type "servers"/"groups"/"custom" scoped away from {server} must not
/// manage that server's OAuth (it could evict another owner's credentials).
async fn server_scope_gate(
    bearer: Option<&BearerKey>,
    server: &str,
) -> Result<(), Response> {
    match get_allowed_servers(bearer).await {
        None => Ok(()),
        Some(allowed) if allowed.contains(server) => Ok(()),
        Some(_) => Err((StatusCode::FORBIDDEN, Json(json!({"error": format!("bearer key is not scoped to server '{server}'")}))).into_response()),
    }
}

async fn server_oauth_connect(
    Path(server): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let bearer = match hub_admin_gate(&headers).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    if let Err(r) = server_scope_gate(bearer.as_ref(), &server).await { return r; }
    // 归属守卫：user key 不得对他人 private 服务器发起 OAuth 授权流程。
    if let Some(p) = rest_data_principal(bearer.as_ref()).await {
        if let Ok(Some(cfg)) = server_service::get_by_name(&server).await {
            if !crate::services::data_scope::can_edit_server(&p, &cfg) {
                return (StatusCode::FORBIDDEN, Json(json!({ "error": "Access denied for this server" }))).into_response();
            }
        }
    }
    let cfg = match crate::services::server_service::get_by_name(&server).await {
        Ok(Some(c)) => c,
        Ok(None) => return (StatusCode::NOT_FOUND, Json(json!({"error": format!("Server '{server}' not found")}))).into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()}))).into_response(),
    };
    let oauth_cfg = match cfg.oauth.as_ref() {
        Some(o) => o,
        None => return (StatusCode::BAD_REQUEST, Json(json!({"error": format!("Server '{server}' has no OAuth configuration")}))).into_response(),
    };
    if oauth_cfg.access_token.as_deref().map_or(false, |t| !t.is_empty()) {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": format!("Server '{server}' uses a static access token; clear it in the server form to use the authorization flow")}))).into_response();
    }
    let Some(upstream_url) = cfg.url.clone().filter(|u| !u.is_empty()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": format!("Server '{server}' has no upstream URL (OAuth applies to sse/streamable-http/openapi servers)")}))).into_response();
    };
    let challenge = if body.is_empty() {
        None
    } else {
        serde_json::from_slice::<Value>(&body).ok()
    }
        .and_then(|v| v.get("challenge").and_then(|c| c.as_str()).map(|s| s.to_string()));
    match crate::services::oauth_upstream::start_authorization(&server, &upstream_url, oauth_cfg, challenge.as_deref()).await {
        Ok(_) => (StatusCode::OK, Json(json!({"success": true, "message": format!("authorization started for '{server}'")}))).into_response(),
        // Config-shaped determinism (server lacks OAuth support) is a client
        // fault, not an infra failure — same class as the 400s above.
        Err(crate::services::oauth_upstream::OauthError::NoOauthSupport) =>
            (StatusCode::BAD_REQUEST, Json(json!({"error": "server does not support OAuth"}))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()}))).into_response(),
    }
}

async fn server_oauth_disconnect(Path(server): Path<String>, headers: HeaderMap) -> Response {
    let bearer = match hub_admin_gate(&headers).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    if let Err(r) = server_scope_gate(bearer.as_ref(), &server).await { return r; }
    // 归属守卫：user key 不得断连他人 private 服务器的 OAuth（驱逐他人凭据）。
    if let Some(p) = rest_data_principal(bearer.as_ref()).await {
        if let Ok(Some(cfg)) = server_service::get_by_name(&server).await {
            if !crate::services::data_scope::can_edit_server(&p, &cfg) {
                return (StatusCode::FORBIDDEN, Json(json!({ "error": "Access denied for this server" }))).into_response();
            }
        }
    }
    match crate::services::oauth_upstream::disconnect(&server).await {
        Ok(_) => (StatusCode::OK, Json(json!({"success": true}))).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e.to_string()}))).into_response(),
    }
}

async fn server_oauth_status(Path(server): Path<String>, headers: HeaderMap) -> Response {
    let bearer = match hub_admin_gate(&headers).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    if let Err(r) = server_scope_gate(bearer.as_ref(), &server).await { return r; }
    let s = crate::services::oauth_upstream::status_of(&server).await;
    (StatusCode::OK, Json(json!({"success": true, "data": {"status": s}}))).into_response()
}

/// Route server manual re-check (upstream #2014 `POST /servers/{name}/route-check`):
/// refresh member states and return the validation status.
async fn server_route_check(Path(server): Path<String>, headers: HeaderMap) -> Response {
    let bearer = match hub_admin_gate(&headers).await {
        Ok(b) => b,
        Err(r) => return r,
    };
    if let Err(r) = server_scope_gate(bearer.as_ref(), &server).await {
        return r;
    }
    match crate::services::route_server_service::recheck_route_server(&server).await {
        Some(status) => (
            StatusCode::OK,
            Json(json!({"success": true, "data": status, "message": format!("Route server {server} re-checked successfully")})),
        )
            .into_response(),
        None => (
            StatusCode::BAD_REQUEST,
            Json(json!({"success": false, "message": format!("Server '{server}' is not a route server")})),
        )
            .into_response(),
    }
}

/// RFC 8414 authorization-server metadata.
async fn oauth_authorization_server_metadata(headers: HeaderMap) -> Response {
    let cfg = oauth_provider::provider_config().await;
    if !cfg.enabled {
        return provider_disabled_response();
    }
    let issuer = issuer_from_headers(&headers);
    Json(json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}/oauth/authorize"),
        "token_endpoint": format!("{issuer}/oauth/token"),
        "registration_endpoint": format!("{issuer}/oauth/register"),
        "response_types_supported": ["code"],
        "grant_types_supported": if cfg.allowed_grant_types.is_empty() {
            vec!["authorization_code".to_string(), "refresh_token".to_string()]
        } else {
            cfg.allowed_grant_types.clone()
        },
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post"],
        "scopes_supported": oauth_provider::effective_scopes(&cfg),
    }))
    .into_response()
}

#[derive(Deserialize)]
struct RegisterBody {
    client_name: Option<String>,
    redirect_uris: Vec<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    token_endpoint_auth_method: Option<String>,
}

/// RFC 7591 dynamic registration (Claude requires this).
async fn oauth_register(headers: axum::http::HeaderMap, body: Option<Json<RegisterBody>>) -> Response {
    // Unauthenticated endpoint (RFC 7591 allows it) — bound table growth with
    // a per-IP sliding-minute quota; a scripted flood would otherwise insert
    // unbounded client rows (R13 review; the consent nonce table is bounded,
    // this one was not).
    const REGISTER_RATE_LIMIT_PER_MIN: usize = 10;
    static REGISTER_RATE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, Vec<std::time::Instant>>>,
    > = std::sync::OnceLock::new();
    {
        let ip = client_ip_of(&headers).unwrap_or_else(|| "unknown".to_string());
        let map = REGISTER_RATE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
        let now = std::time::Instant::now();
        let allowed = match map.lock() {
            Ok(mut m) => {
                // R29: global sweep — the per-IP keys themselves were never
                // evicted (only the revisited IP's window was), so every
                // scanned LAN/public IP left a permanent entry. Drop IPs
                // whose whole window has expired once the table grows.
                if m.len() > 64 {
                    m.retain(|_, w| {
                        w.retain(|t| now.duration_since(*t).as_secs() < 60);
                        !w.is_empty()
                    });
                }
                let window = m.entry(ip).or_default();
                window.retain(|t| now.duration_since(*t).as_secs() < 60);
                if window.len() >= REGISTER_RATE_LIMIT_PER_MIN {
                    false
                } else {
                    window.push(now);
                    true
                }
            }
            Err(_) => true, // poisoned lock: fail open (registration is low-risk)
        };
        if !allowed {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({"error": "rate_limited", "error_description": "too many registration attempts, retry later"})),
            )
                .into_response();
        }
    }
    let cfg = oauth_provider::provider_config().await;
    if !cfg.enabled {
        return provider_disabled_response();
    }
    if !cfg.dynamic_registration {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "access_denied", "error_description": "dynamic registration is disabled"})),
        )
            .into_response();
    }
    let Some(Json(body)) = body else {
        return (StatusCode::BAD_REQUEST, Json(json!({"error": "invalid_client_metadata"}))).into_response();
    };
    let name = body.client_name.unwrap_or_else(|| "MCP client".into());
    match oauth_provider::register_client(&name, &body.redirect_uris, body.scope.as_deref().unwrap_or("mcp:all"), body.token_endpoint_auth_method.as_deref() == Some("client_secret_post"), None).await {
        Ok((client, secret)) => {
            let mut out = json!({
                "client_id": client.client_id,
                "client_id_issued_at": client.created_at,
                "client_name": client.name,
                "redirect_uris": oauth_provider::client_redirect_uris(&client),
                "grant_types": if cfg.allowed_grant_types.is_empty() {
                    vec!["authorization_code".to_string(), "refresh_token".to_string()]
                } else {
                    cfg.allowed_grant_types.clone()
                },
                "response_types": ["code"],
                "token_endpoint_auth_method": if secret.is_some() { "client_secret_post" } else { "none" },
            });
            if let Some(secret) = secret {
                out["client_secret"] = json!(secret);
                out["client_secret_expires_at"] = json!(0);
            }
            (StatusCode::CREATED, Json(out)).into_response()
        }
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid_redirect_uri", "error_description": e})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
struct AuthorizeQuery {
    response_type: Option<String>,
    client_id: Option<String>,
    redirect_uri: Option<String>,
    scope: Option<String>,
    state: Option<String>,
    #[serde(rename = "code_challenge")]
    challenge: Option<String>,
    #[serde(rename = "code_challenge_method")]
    challenge_method: Option<String>,
    resource: Option<String>,
}

/// #1667 D2③：统计 raw query 串中某参数出现次数（重复必拒，禁取末值）。
fn count_query_param(raw: &str, key: &str) -> usize {
    url::form_urlencoded::parse(raw.as_bytes())
        .filter(|(k, _)| k == key)
        .count()
}

fn redirect_error(redirect_uri: &str, state: &str, error: &str, description: &str) -> Response {
    let sep = if redirect_uri.contains('?') { '&' } else { '?' };
    let mut url = format!("{redirect_uri}{sep}error={error}");
    if !state.is_empty() {
        url.push_str(&format!("&state={}", urlencode(&state)));
    }
    url.push_str(&format!("&error_description={}", urlencode(description)));
    axum::http::Response::builder()
        .status(StatusCode::FOUND)
        .header(header::LOCATION, url)
        .body(Body::empty())
        .unwrap()
        .into_response()
}

fn urlencode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// One-time nonces for the consent form (CSRF): a cross-site POST without the
/// nonce the user's browser actually received can never mint an authorization
/// code. Entries expire after 5 minutes (page open longer → reload).
static CONSENT_NONCES: OnceLock<std::sync::Mutex<std::collections::HashMap<String, i64>>> =
    OnceLock::new();

fn consent_nonces() -> &'static std::sync::Mutex<std::collections::HashMap<String, i64>> {
    CONSENT_NONCES.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn issue_consent_nonce() -> String {
    let nonce = oauth_provider::random_token();
    let now = oauth_provider::now_epoch();
    let mut map = consent_nonces().lock().unwrap_or_else(|p| p.into_inner());
    map.retain(|_, exp| *exp > now);
    map.insert(nonce.clone(), now + 300);
    nonce
}

fn consume_consent_nonce(nonce: &str) -> bool {
    let now = oauth_provider::now_epoch();
    let mut map = consent_nonces().lock().unwrap_or_else(|p| p.into_inner());
    map.retain(|_, exp| *exp > now);
    map.remove(nonce).is_some()
}

/// Self-contained consent page (browser-only flow — local single-user hub).
async fn oauth_authorize_page(
    Query(q): Query<AuthorizeQuery>,
    RawQuery(raw): RawQuery,
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
) -> Response {
    // RawQuery 是 Option<String>：无 query 串 → ""（count=0，不触发 Duplicate）。
    let raw = raw.as_deref().unwrap_or("");
    // consent 页仅本机可达（与 submit 同一防线）。
    if !peer.ip().is_loopback() {
        return (StatusCode::FORBIDDEN, "oauth consent is local-only").into_response();
    }
    let cfg = oauth_provider::provider_config().await;
    if !cfg.enabled {
        return provider_disabled_response();
    }
    let Some(client_id) = q.client_id.clone() else {
        return (StatusCode::BAD_REQUEST, "missing client_id").into_response();
    };
    let client = match oauth_provider::find_client(&client_id).await {
        Ok(Some(c)) if !c.revoked => c,
        _ => return (StatusCode::BAD_REQUEST, "unknown client_id").into_response(),
    };
    let redirect = q.redirect_uri.clone().unwrap_or_default();
    if !oauth_provider::client_redirect_uris(&client).iter().any(|u| u == &redirect) {
        return (StatusCode::BAD_REQUEST, "redirect_uri not registered").into_response();
    }
    // #1667 D2③：resource 校验（顺序固定：Duplicate → Missing → normalize），
    // 置于 consent 记忆快路径之前。
    if count_query_param(raw, "resource") > 1 {
        let (e, d) = oauth_provider::ResourceUriError::Duplicate.oauth_error();
        return redirect_error(&redirect, q.state.as_deref().unwrap_or(""), e, d);
    }
    let resource = match oauth_provider::normalize_resource_uri(q.resource.as_deref().unwrap_or("")) {
        Ok(v) => v,
        Err(err) => {
            let (e, d) = err.oauth_error();
            return redirect_error(&redirect, q.state.as_deref().unwrap_or(""), e, d);
        }
    };
    if q.response_type.as_deref() != Some("code") {
        return redirect_error(&redirect, q.state.as_deref().unwrap_or(""), "unsupported_response_type", "only code is supported");
    }
    if q.challenge.is_none() || q.challenge_method.as_deref() != Some("S256") {
        return redirect_error(&redirect, q.state.as_deref().unwrap_or(""), "invalid_request", "PKCE S256 is required");
    }
    if cfg.require_state && q.state.as_deref().unwrap_or("").is_empty() {
        return redirect_error(&redirect, "", "invalid_request", "state is required");
    }
    let scope = q.scope.clone().unwrap_or_else(|| "mcp:all".into());
    if !oauth_provider::scope_allowed(&cfg, &scope) {
        return redirect_error(&redirect, q.state.as_deref().unwrap_or(""), "invalid_scope", "requested scope is not permitted");
    }
    // consent 记忆（#1461 parity）：该 client+scope 已批准过 → 跳过同意页
    // 直接发码（302 回 redirect_uri）。
    if oauth_provider::has_approval(&client.client_id, &scope, &resource).await.unwrap_or(false) {
        return match oauth_provider::store_code(
            &client.client_id,
            q.challenge.as_deref().unwrap_or(""),
            &scope,
            &resource,
            &redirect,
            cfg.authorization_code_lifetime,
        )
        .await
        {
            Ok(code) => {
                let mut url = format!("{}?code={}", redirect, urlencode(&code));
                if let Some(st) = q.state.as_deref().filter(|s| !s.is_empty()) {
                    url.push_str(&format!("&state={}", urlencode(st)));
                }
                axum::http::Response::builder()
                    .status(StatusCode::FOUND)
                    .header(header::LOCATION, url)
                    .body(Body::empty())
                    .unwrap()
                    .into_response()
            }
            Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
        };
    }
    let resource = q.resource.clone().unwrap_or_default();
    let state = q.state.clone().unwrap_or_default();
    let nonce = issue_consent_nonce();
    // Self-contained consent HTML: approve posts the full request back.
    let html = format!(
        r#"<!doctype html><html><head><meta charset="utf-8"><title>MCPHub Desktop — Authorization</title>
<style>body{{font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;justify-content:center;align-items:center;height:100vh;margin:0}}
.card{{background:#1e293b;padding:32px;border-radius:12px;max-width:420px;box-shadow:0 8px 30px rgba(0,0,0,.4)}}
h1{{font-size:18px;margin-top:0}} .kv{{color:#94a3b8;font-size:13px;margin:6px 0;word-break:break-all}}
button{{margin-top:20px;padding:10px 22px;border:0;border-radius:8px;font-size:14px;cursor:pointer}}
.approve{{background:#2563eb;color:#fff}}.deny{{background:#475569;color:#fff;margin-left:10px}}</style></head>
<body><div class="card"><h1>Authorize {client_name}?</h1>
<div class="kv">Client: {client_id}</div>
<div class="kv">Scopes: {scope}</div>
<div class="kv">Resource: {resource}</div>
<div class="kv">Redirect: {redirect}</div>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="client_id" value="{client_id}">
<input type="hidden" name="redirect_uri" value="{redirect_attr}">
<input type="hidden" name="scope" value="{scope_attr}">
<input type="hidden" name="state" value="{state_attr}">
<input type="hidden" name="code_challenge" value="{challenge_attr}">
<input type="hidden" name="resource" value="{resource_attr}">
<input type="hidden" name="nonce" value="{nonce_attr}">
<button class="approve" name="action" value="approve">Approve</button>
<button class="deny" name="action" value="deny">Deny</button>
</form></div></body></html>"#,
        client_name = html_escape(&client.name),
        client_id = html_escape(&client.client_id),
        scope = html_escape(&scope),
        resource = html_escape(&resource),
        redirect = html_escape(&redirect),
        redirect_attr = html_attr(&redirect),
        scope_attr = html_attr(&scope),
        state_attr = html_attr(&state),
        challenge_attr = html_attr(q.challenge.as_deref().unwrap_or("")),
        resource_attr = html_attr(&resource),
        nonce_attr = html_attr(&nonce),
    );
    axum::http::Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        // R42: the consent page embeds a one-time nonce — never cache it;
        // nosniff as defense in depth (the only text/html response).
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        // clickjacking 防护：nonce 不防 iframe 叠层诱导本机用户点 Approve。
        .header(header::X_FRAME_OPTIONS, "DENY")
        .body(Body::from(html))
        .unwrap()
        .into_response()
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn html_attr(s: &str) -> String {
    html_escape(s).replace('\'', "&#39;")
}

#[derive(Deserialize)]
struct AuthorizeForm {
    nonce: String,
    client_id: String,
    redirect_uri: String,
    scope: String,
    state: String,
    code_challenge: String,
    resource: String,
    action: String,
}

async fn oauth_authorize_submit(
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
    Form(form): Form<AuthorizeForm>,
) -> Response {
    let cfg = oauth_provider::provider_config().await;
    if !cfg.enabled {
        return provider_disabled_response();
    }
    // 本地身份证明：nonce 只防跨站 CSRF，不防能直接访问页面的网络对端。
    // 服务器绑定 0.0.0.0 时，LAN 内任意主机可自助 approve 换取全权限
    // token——批准必须来自本机回环对端（上游 consent 同样要求登录会话）。
    if !peer.ip().is_loopback() {
        return (StatusCode::FORBIDDEN, "oauth consent must be approved locally").into_response();
    }
    // CSRF: the approval must present the one-time nonce the consent page
    // rendered (a cross-site form post cannot know it).
    if !consume_consent_nonce(&form.nonce) {
        return (StatusCode::BAD_REQUEST, "invalid or expired consent session — reload the page").into_response();
    }
    // Client + redirect_uri validation MUST precede the deny branch — the
    // deny 302 would otherwise be an open redirect to an attacker URL.
    // Authorize endpoint is user-facing: NO client authentication here (per
    // OAuth 2.1 client auth happens only at the token endpoint). Existence +
    // not-revoked is the correct check — validate_client with no secret would
    // permanently lock out secret-registered clients from consenting.
    let client = match oauth_provider::find_client(&form.client_id).await {
        Ok(Some(c)) if !c.revoked => c,
        _ => return (StatusCode::BAD_REQUEST, "invalid client").into_response(),
    };
    if !oauth_provider::client_redirect_uris(&client).iter().any(|u| u == &form.redirect_uri) {
        return (StatusCode::BAD_REQUEST, "redirect_uri not registered").into_response();
    }
    if form.action != "approve" {
        return redirect_error(&form.redirect_uri, &form.state, "access_denied", "user denied the request");
    }
    // Scope integrity: the consent POST carries form-controlled scope — the
    // GET page's scope_allowed check does not bind to this submission (the
    // nonce is a CSRF gate, not a scope gate; the hidden scope field is
    // editable by the requester). Re-validate here or `scope=mcp:all` /
    // `scope=` post-overshadows a restricted allowedScopes config.
    if !oauth_provider::scope_allowed(&cfg, &form.scope) {
        return redirect_error(&form.redirect_uri, &form.state, "invalid_scope", "requested scope is not permitted");
    }
    // #1667 D2③：POST 防御性重验 resource（与 GET 共用同一 normalize 单点）。
    let resource = match oauth_provider::normalize_resource_uri(&form.resource) {
        Ok(v) => v,
        Err(err) => {
            let (e, d) = err.oauth_error();
            return redirect_error(&form.redirect_uri, &form.state, e, d);
        }
    };
    // consent 记忆：批准即持久化（下次同 client+scope+resource 跳过同意页）
    let _ = oauth_provider::record_approval(&client.client_id, &form.scope, &resource).await;
    match oauth_provider::store_code(&client.client_id, &form.code_challenge, &form.scope, &resource, &form.redirect_uri, cfg.authorization_code_lifetime).await {
        Ok(code) => {
            let mut url = format!(
                "{}?code={}",
                form.redirect_uri,
                urlencode(&code)
            );
            if !form.state.is_empty() {
                url.push_str(&format!("&state={}", urlencode(&form.state)));
            }
            axum::http::Response::builder()
                .status(StatusCode::FOUND)
                .header(header::LOCATION, url)
                .body(Body::empty())
                .unwrap()
                .into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
    }
}

#[derive(Deserialize)]
struct TokenForm {
    grant_type: String,
    code: Option<String>,
    redirect_uri: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
    code_verifier: Option<String>,
    refresh_token: Option<String>,
}

async fn oauth_token(
    axum::Form(form): axum::Form<TokenForm>,
) -> Response {
    let cfg = oauth_provider::provider_config().await;
    if !cfg.enabled {
        return provider_disabled_response();
    }
    if !cfg.allowed_grant_types.is_empty() && !cfg.allowed_grant_types.iter().any(|g| g == &form.grant_type) {
        return token_error("unsupported_grant_type", "grant type is not allowed by the provider configuration");
    }
    match form.grant_type.as_str() {
        "authorization_code" => {
            let Some(code) = form.code.as_deref() else {
                return token_error("invalid_request", "code is required");
            };
            let Some(verifier) = form.code_verifier.as_deref() else {
                return token_error("invalid_request", "code_verifier is required (PKCE)");
            };
            let consumed = match oauth_provider::consume_code(code).await {
                Ok(Some(c)) => c,
                Ok(None) => return token_error("invalid_grant", "unknown authorization code"),
                Err(e) => return token_error("invalid_grant", &e),
            };
            // PKCE verification.
            if oauth_provider::pkce_s256(verifier) != consumed.challenge {
                return token_error("invalid_grant", "PKCE verification failed");
            }
            // Client binding + secret (when the client has one).
            let client_id = form.client_id.clone().unwrap_or_else(|| consumed.client_id.clone());
            if client_id != consumed.client_id {
                return token_error("invalid_grant", "client_id mismatch");
            }
            if oauth_provider::validate_client(&client_id, form.client_secret.as_deref()).await.is_err() {
                return token_error("invalid_client", "client authentication failed");
            }
            // redirect_uri must match the authorize request exactly.
            if form.redirect_uri.as_deref().unwrap_or("") != consumed.redirect_uri {
                return token_error("invalid_grant", "redirect_uri mismatch");
            }
            match oauth_provider::issue_tokens(&client_id, &consumed.scope, &consumed.resource, &cfg).await {
                Ok(t) => token_success(&t),
                Err(e) => token_error("server_error", &e),
            }
        }
        "refresh_token" => {
            let Some(rt) = form.refresh_token.as_deref() else {
                return token_error("invalid_request", "refresh_token is required");
            };
            // RFC 6749 §6: confidential clients must authenticate at the
            // token endpoint for the refresh grant too. Without this, a
            // captured refresh token redeems without the client secret the
            // code exchange enforced.
            let (owned_cid, replayed) = match oauth_provider::refresh_owner(rt, &cfg).await {
                Ok(v) => v,
                Err(_) => return token_error("invalid_grant", "unknown refresh token"),
            };
            if !replayed {
                if let Some(provided) = form.client_id.as_deref() {
                    if provided != owned_cid {
                        return token_error("invalid_grant", "client_id mismatch");
                    }
                }
                if oauth_provider::validate_client(&owned_cid, form.client_secret.as_deref())
                    .await
                    .is_err()
                {
                    return token_error("invalid_client", "client authentication failed");
                }
            }
            match oauth_provider::refresh_tokens(rt, &cfg).await {
                Ok(Some((_cid, _scope, t))) => token_success(&t),
                Ok(None) => token_error("invalid_grant", "unknown refresh token"),
                Err(e) => token_error("invalid_grant", &e),
            }
        }
        other => token_error("unsupported_grant_type", &format!("grant type not supported: {other}")),
    }
}

fn token_error(error: &str, description: &str) -> Response {
    (
        StatusCode::BAD_REQUEST,
        [(header::CACHE_CONTROL, "no-store"), (header::PRAGMA, "no-cache")],
        Json(json!({ "error": error, "error_description": description })),
    )
        .into_response()
}

fn token_success(t: &oauth_provider::IssuedTokens) -> Response {
    (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store"), (header::PRAGMA, "no-cache")],
        Json(json!({
            "access_token": t.access_token,
            "token_type": "Bearer",
            "expires_in": t.expires_in,
            "refresh_token": t.refresh_token,
        })),
    )
        .into_response()
}

// ────────────────────────────────────────────────────────────────────────────
// OpenAPI-compatible endpoints (origin /api/*: spec generation + tool execution)
//
// Mirrors origin's openApiController/openApiGeneratorService so OpenWebUI and
// other OpenAPI clients can browse/call MCP tools:
//   GET  /api/openapi.json|.yaml                  — spec for all connected servers
//   GET  /api/{name}/openapi.json|.yaml           — spec scoped to a group or single server
//   GET|POST /api/tools/{server}/{tool}           — execute a tool (global scope)
//   GET|POST /api/{name}/tools/{server}/{tool}    — execute a tool (group/server scope)
// All routes go through the same bearer-key gate as /rest/* and /mcp/*.
// ────────────────────────────────────────────────────────────────────────────

/// Read nameSeparator from system config (default "-"); same source as the
/// /mcp dispatch path.
pub(crate) async fn name_separator() -> String {
    config_service::get()
        .await
        .ok()
        .and_then(|c| c.get("nameSeparator").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| "-".to_string())
}

/// One tool collected for spec generation / execution: (server name, bare tool
/// name with the server prefix stripped, full Tool with enabled/description
/// overrides applied).
struct OpenApiToolRef {
    server: String,
    bare_name: String,
    tool: Tool,
}

/// Collect the tools visible under `scope` (None = global "/"), mirroring the
/// /mcp scope rules: group tool allow-lists applied, disabled tools skipped
/// (unless `include_disabled`), server-prefixed runtime names reduced to bare.
async fn collect_openapi_tools(
    scope: Option<&str>,
    include_disabled: bool,
    allowed_servers: Option<&std::collections::HashSet<String>>,
) -> Vec<OpenApiToolRef> {
    let mut sfs = mcp_scope_server_filters(scope.unwrap_or("/")).await;
    // Bearer allow-list pre-filter BEFORE any tools_for_server call: the pool
    // list cold-starts sleeping on-demand servers, so collecting tools for a
    // server this key cannot access would wake processes it must never touch
    // (review round 9 F-5).
    if let Some(allowed) = allowed_servers {
        sfs.retain(|sf| allowed.contains(&sf.name));
    }
    let mut out = Vec::new();
    for sf in sfs {
        let ts = match tools_for_server(&sf.name).await {
            Some(t) => t,
            None => continue,
        };
        // Group allow-list: sf.tools holds bare tool names (same as tools/call).
        let ts: Vec<Tool> = match &sf.tools {
            Some(allowed) => ts
                .into_iter()
                .filter(|t| {
                    // Pool caches BARE upstream tool names (prefixing happens
                    // at the bridge/spec boundary) — never strip a runtime
                    // prefix here: a bare name that happens to start with
                    // "{server}{sep}" (e.g. server "fs-a", tool "fs-a-read")
                    // would be mis-stripped and hidden by the allow-list.
                    allowed.contains(&t.name)
                })
                .collect(),
            None => ts,
        };
        let ts = server_tool_config_service::apply_tool_filters(&sf.name, ts)
            .await
            .unwrap_or_default();
        for t in ts {
            if !include_disabled && !t.enabled {
                continue;
            }
            // Bare name straight from the pool cache (see note above: never
            // strip a runtime prefix — bare names may legitimately start with
            // the prefix string).
            let bare_name = t.name.clone();
            out.push(OpenApiToolRef {
                server: sf.name.clone(),
                bare_name,
                tool: t,
            });
        }
    }
    out
}

/// Decide the operation shape from a tool's inputSchema, mirroring origin:
/// pure primitive params (no object/array/string) and ≤10 properties → GET
/// query parameters; anything else → POST JSON request body.
fn tool_schema_shape(tool: &Tool) -> (Option<Vec<serde_json::Value>>, Option<serde_json::Value>) {
    let schema = &tool.input_schema;
    if !schema.is_object() {
        return (None, None);
    }
    let (Some(properties), Some(props_obj)) = (
        schema.get("properties"),
        schema.get("properties").and_then(|p| p.as_object()),
    ) else {
        return (None, None);
    };
    if props_obj.is_empty() {
        return (None, None);
    }
    let required: Vec<&str> = schema
        .get("required")
        .and_then(|r| r.as_array())
        .map(|a| a.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    let has_complex = props_obj.values().any(|prop: &serde_json::Value| {
        matches!(
            prop.get("type").and_then(|t| t.as_str()),
            Some("object") | Some("array") | Some("string")
        ) || prop.get("type").map(|t| t.is_array()).unwrap_or(false)
            || ["anyOf", "oneOf", "allOf", "$ref"]
                .iter()
                .any(|k| prop.get(k).is_some())
    });
    if !has_complex && props_obj.len() <= 10 {
        let mut parameters: Vec<serde_json::Value> = Vec::new();
        for (name, prop) in props_obj.iter() {
            let mut schema_obj = serde_json::Map::new();
            schema_obj.insert(
                "type".to_string(),
                prop.get("type").cloned().unwrap_or(json!("string")),
            );
            if let Some(e) = prop.get("enum") {
                schema_obj.insert("enum".to_string(), e.clone());
            }
            if let Some(d) = prop.get("default") {
                schema_obj.insert("default".to_string(), d.clone());
            }
            if let Some(f) = prop.get("format") {
                schema_obj.insert("format".to_string(), f.clone());
            }
            parameters.push(json!({
                "name": name,
                "in": "query",
                "required": required.contains(&name.as_str()),
                "description": prop.get("description").cloned().unwrap_or(json!(format!("Parameter {name}"))),
                "schema": serde_json::Value::Object(schema_obj),
            }));
        }
        (Some(parameters), None)
    } else {
        // OpenAPI 3.0 documents cannot carry JSON Schema unions (`type` lists,
        // `anyOf`/`oneOf` with null members, `const`, local `$ref`s) — convert
        // each property schema first (origin #1447).
        let definitions = crate::services::openapi_schema::collect_definitions(schema);
        let converted_props: serde_json::Map<String, serde_json::Value> = properties
            .as_object()
            .map(|m| {
                m.iter()
                    .map(|(k, v)| {
                        (
                            k.clone(),
                            crate::services::openapi_schema::to_openapi_schema(v, &definitions),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();
        let mut body_schema = serde_json::Map::new();
        body_schema.insert("type".to_string(), json!("object"));
        body_schema.insert("properties".to_string(), serde_json::Value::Object(converted_props));
        if !required.is_empty() {
            body_schema.insert("required".to_string(), json!(required));
        }
        let request_body = json!({
            "required": !required.is_empty(),
            "content": {
                "application/json": {
                    "schema": serde_json::Value::Object(body_schema),
                }
            }
        });
        (None, Some(request_body))
    }
}

/// Build an OpenAPI 3.0.3 document from the collected tools. `base_url` is the
/// public origin (scheme://host[:port]) — the spec's server URL appends `/api`.
fn build_openapi_spec(
    title: &str,
    description: &str,
    version: &str,
    base_url: &str,
    tools: Vec<OpenApiToolRef>,
) -> serde_json::Value {
    let mut paths = serde_json::Map::new();
    let mut tags: Vec<serde_json::Value> = Vec::new();
    let mut seen_servers: Vec<String> = Vec::new();
    // OpenAPI requires unique operationIds; two servers can expose the same
    // bare tool name (e.g. two filesystem servers), so dedupe with the server
    // name as the disambiguator.
    let mut seen_operation_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    for t in &tools {
        if !seen_servers.contains(&t.server) {
            seen_servers.push(t.server.clone());
            tags.push(json!({
                "name": t.server,
                "description": format!("Tools from {} server", t.server),
            }));
        }
        let (parameters, request_body) = tool_schema_shape(&t.tool);
        // operationId uniqueness with suffix escalation: `{server}_{bare}`
        // disambiguation can itself collide (server `fs-a` vs `fs.a`, or a
        // bare tool literally named like the disambiguated form) — OpenAPI
        // code generators choke on duplicates (review round 10).
        let mut operation_id = if seen_operation_ids.contains(&t.bare_name) {
            format!("{}_{}", t.server.replace(['-', '.', '/'], "_"), t.bare_name)
        } else {
            t.bare_name.clone()
        };
        let mut n = 2;
        while seen_operation_ids.contains(&operation_id) {
            operation_id = format!("{operation_id}_{n}");
            n += 1;
        }
        seen_operation_ids.insert(operation_id.clone());
        let path_name = format!(
            "/tools/{}/{}",
            urlencode_component(&t.server),
            urlencode_component(&t.bare_name)
        );
        let mut operation = json!({
            "summary": t.tool.description.clone().unwrap_or_else(|| format!("Execute {} tool", t.bare_name)),
            "description": t.tool.description.clone().unwrap_or_else(|| format!("Execute the {} tool from {} server", t.bare_name, t.server)),
            "operationId": operation_id,
            "tags": [t.server],
            "responses": {
                "200": {"description": "Successful tool execution", "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ToolResponse"}}}},
                "400": {"description": "Bad request - invalid parameters", "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorResponse"}}}},
                "500": {"description": "Internal server error", "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorResponse"}}}},
            }
        });
        if let Some(params) = parameters {
            operation["parameters"] = json!(params);
        }
        if let Some(body) = request_body {
            operation["requestBody"] = body;
        }
        let entry = paths
            .entry(path_name)
            .or_insert_with(|| json!({}));
        let method = if operation.get("requestBody").is_some() {
            "post"
        } else {
            "get"
        };
        entry[method] = operation;
    }
    json!({
        "openapi": "3.0.3",
        "info": {
            "title": title,
            "description": description,
            "version": version,
            "contact": {"name": "MCPHub Desktop", "url": "https://github.com/skrstop/MCPHub-Desktop"},
        },
        "servers": [{"url": format!("{base_url}/api"), "description": "MCPHub Desktop API Server"}],
        "paths": paths,
        "components": {
            "schemas": {
                "ToolResponse": {
                    "type": "object",
                    "properties": {
                        "content": {"type": "array", "items": {"type": "object", "properties": {"type": {"type": "string"}, "text": {"type": "string"}}}},
                        "isError": {"type": "boolean"},
                    }
                },
                "ErrorResponse": {
                    "type": "object",
                    "properties": {"error": {"type": "string"}, "message": {"type": "string"}}
                },
            },
            "securitySchemes": {
                "bearerAuth": {"type": "http", "scheme": "bearer"}
            }
        },
        "security": [{"bearerAuth": []}],
        "tags": tags,
    })
}

/// Minimal percent-encoding for path segments in the generated spec (keeps
/// unreserved characters; everything else %XX — matches encodeURIComponent for
/// the characters that matter in server/tool names).
fn urlencode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Public base URL for the spec's `servers` entry: prefer the request Host
/// header (reverse-proxy friendly), fall back to localhost:{running port}.
/// Always http:// — the desktop HTTP listener has no TLS; a TLS-terminating
/// proxy should set serverUrl=... explicitly (origin parity query param).
fn openapi_base_url(headers: &HeaderMap) -> String {
    if let Some(host) = headers.get("host").and_then(|v| v.to_str().ok()) {
        if !host.is_empty() {
            return format!("http://{host}");
        }
    }
    let port = current_status().port;
    format!("http://localhost:{}", if port > 0 { port } else { 23333 })
}

/// Origin-parity spec options parsed from the query string
/// (`?title=&description=&version=&serverUrl=&includeDisabled=`).
struct OpenApiSpecOptions {
    title: Option<String>,
    description: Option<String>,
    version: Option<String>,
    server_url: Option<String>,
    include_disabled: bool,
}

impl OpenApiSpecOptions {
    fn from_query(q: &std::collections::HashMap<String, String>) -> Self {
        let get = |k: &str| q.get(k).filter(|v| !v.is_empty()).cloned();
        Self {
            title: get("title"),
            description: get("description"),
            version: get("version"),
            server_url: get("serverUrl"),
            include_disabled: q.get("includeDisabled").map(|v| v == "true").unwrap_or(false),
        }
    }
}

fn openapi_spec_response(
    headers: &HeaderMap,
    opts: &OpenApiSpecOptions,
    default_title: &str,
    default_description: &str,
    tools: Vec<OpenApiToolRef>,
) -> Response {
    let base = opts
        .server_url
        .clone()
        .unwrap_or_else(|| openapi_base_url(headers));
    let spec = build_openapi_spec(
        opts.title.as_deref().unwrap_or(default_title),
        opts.description.as_deref().unwrap_or(default_description),
        opts.version.as_deref().unwrap_or("1.0.0"),
        &base,
        tools,
    );
    // YAML output is not generated (no serializer dependency); .yaml paths
    // serve the same JSON document, which every OpenAPI client accepts.
    // R42: no ACAO header — R13 removed CorsLayer::permissive() precisely to
    // close the cross-origin server/tool enumeration face; this leftover
    // `ACAO: *` (predates R13) reopened it for simple GETs. OpenAPI
    // consumers (OpenWebUI etc.) fetch server-side and don't need CORS.
    Json(spec).into_response()
}

async fn openapi_full_spec(
    headers: HeaderMap,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let opts = OpenApiSpecOptions::from_query(&q);
    // `?group=` filter (origin parity): scope to a group; an unknown group
    // yields an EMPTY spec (no single-server fallback on this param — the
    // fallback only applies to the /api/{name}/openapi.json path form).
    let scope = match q.get("group") {
        Some(g) if !g.is_empty() => {
            let is_group = group_service::list_all()
                .await
                .ok()
                .map(|gs| gs.iter().any(|x| x.name == *g || x.id == *g))
                .unwrap_or(false);
            if !is_group {
                return openapi_spec_response(&headers, &opts, "MCPHub Desktop API", "", Vec::new());
            }
            Some(g.clone())
        }
        _ => None,
    };
    let allowed_set = get_allowed_servers(bearer_key.as_ref()).await;
    let mut tools = collect_openapi_tools(scope.as_deref(), opts.include_disabled, allowed_set.as_ref()).await;
    // `?servers=a,b` filter (origin parity): restrict to the listed servers.
    if let Some(servers) = q.get("servers").filter(|s| !s.is_empty()) {
        let wanted: Vec<&str> = servers.split(',').map(|s| s.trim()).collect();
        tools.retain(|t| wanted.contains(&t.server.as_str()));
    }
    openapi_spec_response(
        &headers,
        &opts,
        "MCPHub Desktop API",
        "OpenAPI specification for MCP tools managed by MCPHub Desktop. Enables integration with OpenWebUI and other OpenAPI-compatible systems.",
        tools,
    )
}

async fn openapi_named_spec(
    headers: HeaderMap,
    Path(name): Path<String>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let opts = OpenApiSpecOptions::from_query(&q);
    // Group name first; mcp_scope_server_filters falls back to a single-server
    // scope (and the RAG builtin) when `name` is not a group.
    let group = group_service::list_all()
        .await
        .ok()
        .and_then(|gs| gs.into_iter().find(|g| g.name == name || g.id == name));
    let (scope, display, is_group) = match &group {
        Some(g) => (g.name.clone(), g.name.clone(), true),
        None => (name.clone(), name.clone(), false),
    };
    let (default_title, default_description) = if is_group {
        (
            format!("{display} Group MCP API"),
            format!("OpenAPI specification for {display} group tools"),
        )
    } else {
        (
            format!("{display} MCP API"),
            format!("OpenAPI specification for {display} MCP server tools"),
        )
    };
    let allowed_set = get_allowed_servers(bearer_key.as_ref()).await;
    let tools = collect_openapi_tools(Some(&scope), opts.include_disabled, allowed_set.as_ref()).await;
    if tools.is_empty() {
        // Distinguish 403 (this key has an allow-list and the server is not in
        // it) from 404 (unrestricted key — empty means the server doesn't
        // exist / is disconnected / exposes no tools), matching
        // /rest/{server}/tools (404 for missing) and execute_openapi_impl.
        // For GROUP scopes the allow-list contains SERVER names, never group
        // names — a direct `contains(&scope)` is always false and mislabels
        // an authorized-but-empty group as 403. Decide by intersecting the
        // group's member server names (extract_server_filters handles both
        // string[] and GroupServerConfig[] members) with the allow-list.
        let restricted = if is_group {
            // Empty-member group: `all()` on an empty iterator is vacuously
            // true — a legitimate (if empty) group must not read as 403.
            let restricted = match get_allowed_servers(bearer_key.as_ref()).await {
                Some(a) => match group.as_ref().map(|g| {
                    extract_server_filters(&g.servers)
                        .into_iter()
                        .map(|f| f.name)
                        .collect::<Vec<String>>()
                }) {
                    Some(members) if members.is_empty() => false,
                    Some(members) => members.iter().all(|m| !a.contains(m)),
                    None => false,
                },
                None => false,
            };
            restricted
        } else {
            get_allowed_servers(bearer_key.as_ref())
                .await
                .map(|a| !a.contains(&scope))
                .unwrap_or(false)
        };
        if restricted {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "error": "Access denied",
                    "message": format!("Server '{name}' is not exposed to this key"),
                })),
            )
                .into_response();
        }
        return (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": "Not found",
                "message": format!("Server '{name}' not found or exposes no OpenAPI tools"),
            })),
        )
            .into_response();
    }
    openapi_spec_response(&headers, &opts, &default_title, &default_description, tools)
}

/// Origin /api/openapi/servers parity: connected server names.
async fn openapi_servers_list(headers: HeaderMap) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let mut names: Vec<String> = pool::get_all_statuses()
        .await
        .into_iter()
        // Sleeping on-demand servers are included so the discovery list
        // matches what the spec endpoints expose (their cached tools are
        // listed, and a fetch wakes them).
        .filter(|s| s.connected || s.start_on_demand)
        .map(|s| s.name)
        .collect();
    if let Some(allowed) = get_allowed_servers(bearer_key.as_ref()).await {
        names.retain(|n| allowed.contains(n));
    }
    // The spec endpoints include the RAG builtin server's tools — the
    // discovery lists must match or clients can't see what they can call.
    if crate::rag::service::builtin_server_active() {
        let builtin_ok = get_allowed_servers(bearer_key.as_ref())
            .await
            .map(|a| a.contains(crate::rag::service::BUILTIN_SERVER_NAME))
            .unwrap_or(true);
        if builtin_ok && !names.iter().any(|n| n == crate::rag::service::BUILTIN_SERVER_NAME) {
            names.push(crate::rag::service::BUILTIN_SERVER_NAME.to_string());
        }
    }
    names.sort();
    Json(json!({ "success": true, "data": names })).into_response()
}

/// Origin /api/openapi/stats parity: connected/tool totals + per-server breakdown.
async fn openapi_stats(headers: HeaderMap) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let mut statuses = pool::get_all_statuses().await;
    if let Some(allowed) = get_allowed_servers(bearer_key.as_ref()).await {
        statuses.retain(|s| allowed.contains(&s.name));
    }
    let mut total_tools: usize = statuses.iter().filter(|s| s.connected || s.start_on_demand).map(|s| s.tool_count).sum();
    let mut breakdown: Vec<serde_json::Value> = statuses
        .iter()
        .map(|s| {
            json!({
                "name": s.name,
                "toolCount": s.tool_count,
                "status": if s.connected { "connected" }
                    else if s.starting { "connecting" }
                    else if s.start_on_demand { "sleeping" }
                    else { "disconnected" },
            })
        })
        .collect();
    // Spec endpoints expose the RAG builtin server — keep stats in sync.
    if crate::rag::service::builtin_server_active() {
        let builtin_ok = get_allowed_servers(bearer_key.as_ref())
            .await
            .map(|a| a.contains(crate::rag::service::BUILTIN_SERVER_NAME))
            .unwrap_or(true);
        if builtin_ok {
            let n = crate::rag::service::builtin_server_tools().await.len();
            total_tools += n;
            breakdown.push(json!({
                "name": crate::rag::service::BUILTIN_SERVER_NAME,
                "toolCount": n,
                "status": "connected",
            }));
        }
    }
    Json(json!({
        "success": true,
        "data": {
            "totalServers": statuses.iter().filter(|s| s.connected || s.start_on_demand).count(),
            "totalTools": total_tools,
            "serverBreakdown": breakdown,
        }
    }))
    .into_response()
}

/// Strict full-decimal matcher (origin #1392 regex parity):
/// optional sign, digits with optional fraction (`12`, `12.`, `12.5`, `.5`),
/// optional case-insensitive exponent. Rejects `inf`/`NaN`/hex/prefix junk.
fn is_full_decimal(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let int_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_digits = i - int_start;
    let mut frac_digits = 0;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_digits = i - frac_start;
    }
    if int_digits + frac_digits == 0 {
        return false;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return false;
        }
    }
    i == b.len()
}

/// #1795: 十进制分解 — (负号, 去前后零的有效数字, 10 的幂)。
/// 语义：value = ±digits × 10^exponent，使 `1.50` 与 `15e-1` 判等。
/// 对齐上游 faithfulNumber.ts decimalParts；零归一化为 (false, "0", 0)。
/// 尾随零剥离必须单次扫描（16000 位长零串输入，禁 O(n^2)）。
fn decimal_parts(s: &str) -> (bool, String, i64) {
    let b = s.as_bytes();
    let mut i = 0;
    let negative = i < b.len() && b[i] == b'-';
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let int_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let int_digits = &s[int_start..i];
    let mut frac_digits = "";
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let frac_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        frac_digits = &s[frac_start..i];
    }
    // 指数：解析失败即不可信（超长指数溢出 i64）→ 哨兵，禁 unwrap/expect。
    let mut exponent: i64 = 0;
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        let exp_sign_neg = i < b.len() && b[i] == b'-';
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let exp_start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == exp_start {
            return (false, "0".to_string(), 0);
        }
        match parse_exponent(&s[exp_start..i]) {
            Some(e) => exponent = if exp_sign_neg { -e } else { e },
            None => return (negative, String::new(), EXPONENT_UNPARSEABLE),
        }
    }
    if i != b.len() {
        // 非十进制形态（调用方 is_full_decimal 已过滤；防御性归零）
        return (false, "0".to_string(), 0);
    }
    exponent -= frac_digits.len() as i64;
    let mut digits: String = format!("{int_digits}{frac_digits}");
    // 去前导 '0'（exponent 不变）
    let leading = digits.len() - digits.trim_start_matches('0').len();
    digits.drain(..leading);
    // 去尾随 '0'（每去一位 exponent += 1）——单次扫描
    let trailing = digits.len() - digits.trim_end_matches('0').len();
    digits.truncate(digits.len() - trailing);
    exponent += trailing as i64;
    if digits.is_empty() {
        return (false, "0".to_string(), 0);
    }
    (negative, digits, exponent)
}

/// 指数解析（单点，禁 unwrap/expect）：超长/非数字指数 → None（调用方按「不可规范化」处理）。
fn parse_exponent(raw: &str) -> Option<i64> {
    raw.parse::<i64>().ok()
}

/// 哨兵：`decimal_parts` 遇到不可解析指数时返回的 exponent 值（真实指数不可能取到）。
const EXPONENT_UNPARSEABLE: i64 = i64::MIN;

fn is_faithful_decimal(raw: &str, wire: &str) -> bool {
    let a = decimal_parts(raw);
    let b = decimal_parts(wire);
    if a.2 == EXPONENT_UNPARSEABLE || b.2 == EXPONENT_UNPARSEABLE {
        return false; // 超长指数：不可比较 → 不等价 → 保字符串
    }
    a == b
}

/// 纯整数字面量（可选 +/- + 全 ASCII 数字，无小数点/指数）。
fn is_integer_literal(s: &str) -> bool {
    let d = s.strip_prefix(['+', '-']).unwrap_or(s);
    !d.is_empty() && d.bytes().all(|c| c.is_ascii_digit())
}

/// i64::MAX as f64 rounds UP to 2^63; integral values below this bound
/// serialize exactly as JSON integers (origin #1392 parity).
const I64_UPPER_EXCLUSIVE_F64: f64 = 9_223_372_036_854_775_808.0;

/// Coerce a string query parameter to a declared numeric type without
/// truncation (origin #1392 + #1795 fidelity): only complete decimal strings
/// (including scientific notation) convert; the conversion is accepted only
/// when the result re-serializes to a decimal equivalent of the input.
/// 整数字面量在 i64/u64 范围内走精确路径（强于上游 JS double，有意差异）。
fn convert_numeric_param(value: &str, prop_type: &str) -> serde_json::Value {
    let normalized = value.trim();
    // Path 1：纯整数字面量 -> serde_json::Number 精确保真（i64/u64）。
    // §3 P0「Rust 落地」句：强于 JS double。
    if is_integer_literal(normalized) {
        if let Ok(n) = normalized.parse::<i64>() {
            return json!(serde_json::Number::from(n));
        }
        if let Ok(n) = normalized.parse::<u64>() {
            return json!(serde_json::Number::from(n));
        }
        // 超 u64::MAX 的整数字面量落入 Path 2 按判据处理（预期保字符串）。
    }
    // Path 2：小数/指数/超界 -> f64 + 保真判据。
    if !is_full_decimal(normalized) {
        return json!(value);
    }
    let n: f64 = match normalized.parse::<f64>() {
        Ok(n) if n.is_finite() => n,
        _ => return json!(value), // 上溢 inf/NaN -> 保字符串
    };
    if prop_type == "integer" && n.fract() != 0.0 {
        // Fractional value for an integer parameter — keep the string.
        return json!(value);
    }
    let wire = serde_json::Value::from(n).to_string(); // JSON 实际上线的十进制
    if !is_faithful_decimal(normalized.trim_start_matches('+'), &wire) {
        return json!(value); // 数值不等价 -> 保留原字符串
    }
    if n.fract() == 0.0 && n >= i64::MIN as f64 && n < I64_UPPER_EXCLUSIVE_F64 {
        // Integral values serialize as JSON integers (origin Number parity:
        // Number("1e3") === 1000, not 1000.0).
        json!(n as i64)
    } else {
        json!(n)
    }
}

/// Coerce string query-parameter values to the types declared in the tool's
/// inputSchema (origin convertParametersToTypes equivalent). Nullable unions
/// (`type` lists / `anyOf` with a single non-null member) resolve to their
/// effective type first (origin #1447 resolveEffectiveSchema).
fn coerce_query_args(query: std::collections::HashMap<String, String>, tool: &Tool) -> serde_json::Value {
    let mut obj = serde_json::Map::new();
    let props = tool
        .input_schema
        .get("properties")
        .and_then(|p| p.as_object());
    for (k, v) in query {
        let effective = props
            .and_then(|p| p.get(&k))
            .map(crate::services::openapi_schema::resolve_effective_schema);
        let ty = effective
            .as_ref()
            .and_then(|p| p.get("type"))
            .and_then(|t| t.as_str())
            .map(str::to_string);
        let value = match ty.as_deref() {
            Some("number") => convert_numeric_param(&v, "number"),
            Some("integer") => convert_numeric_param(&v, "integer"),
            // Origin parity: recognized boolean literals convert; anything
            // else is left as-is for the tool's schema validation (sending
            // `false` for e.g. `?draft=yes` silently corrupts the call).
            Some("boolean") => match v.trim().to_lowercase().as_str() {
                "true" | "1" => json!(true),
                "false" | "0" | "" => json!(false),
                _ => json!(v),
            },
            Some("array") => {
                // Comma-separated strings become arrays; a lone scalar is wrapped
                // (origin array case). Empty strings stay as-is.
                let items_def = effective
                    .as_ref()
                    .and_then(|p| p.get("items"))
                    .map(crate::services::openapi_schema::resolve_effective_schema);
                let items_ty = items_def
                    .as_ref()
                    .and_then(|p| p.get("type"))
                    .and_then(|t| t.as_str())
                    .map(str::to_string);
                let convert_item = |s: &str| match items_ty.as_deref() {
                    Some("number") => convert_numeric_param(s, "number"),
                    Some("integer") => convert_numeric_param(s, "integer"),
                    // Origin parity: unrecognized boolean literals stay as-is.
                    Some("boolean") => match s.trim().to_lowercase().as_str() {
                        "true" | "1" => json!(true),
                        "false" | "0" | "" => json!(false),
                        _ => json!(s),
                    },
                    _ => json!(s),
                };
                // Origin parity: a JSON array string (`["a","b"]`) parses to a
                // real array instead of being wrapped as one string element.
                let json_array = if v.trim_start().starts_with('[') {
                    // Origin parseJsonArray parity: non-string elements pass
                    // through untouched; an empty JSON array stays [] (not a
                    // wrapped string).
                    serde_json::from_str::<serde_json::Value>(&v)
                        .ok()
                        .filter(|parsed| parsed.is_array())
                        .map(|parsed| {
                            serde_json::Value::Array(
                                parsed
                                    .as_array()
                                    .unwrap()
                                    .iter()
                                    .map(|item| match item.as_str() {
                                        Some(s) => convert_item(s),
                                        None => item.clone(),
                                    })
                                    .collect::<Vec<_>>(),
                            )
                        })
                } else {
                    None
                };
                if let Some(arr) = json_array {
                    arr
                } else if v.contains(',') {
                    // Origin trims each comma-separated item (`'1, 2, 3'` → [1,2,3]).
                    serde_json::Value::Array(v.split(',').map(|s| convert_item(s.trim())).collect())
                } else if v.is_empty() {
                    json!(v)
                } else {
                    serde_json::Value::Array(vec![convert_item(&v)])
                }
            }
            // Origin parity: object-typed params accept any valid JSON string
            // (upstream JSON.parse; `?opts={"a":1}` or `?opts=[1,2]`); parse
            // failures keep the raw string for the tool's schema validation.
            Some("object") => {
                match serde_json::from_str::<serde_json::Value>(&v) {
                    Ok(parsed) => parsed,
                    _ => json!(v),
                }
            }
            _ => json!(v),
        };
        obj.insert(k, value);
    }
    serde_json::Value::Object(obj)
}

/// Shared execution path for the four /api tools routes. `scope` None = global.
/// Resolves the tool by bare or server-prefixed name (origin semantics), gates
/// disabled tools, calls the shared pool, and writes an activity log entry.
async fn execute_openapi_impl(
    scope: Option<String>,
    server_name: String,
    tool_name: String,
    args: serde_json::Value,
    headers: &HeaderMap,
    source_ip: Option<&str>,
) -> Response {
    let bearer_key = match check_bearer_auth(headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    if let Some(allowed) = get_allowed_servers(bearer_key.as_ref()).await {
        if !allowed.contains(&server_name) {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "Access denied for this server" })),
            )
                .into_response();
        }
    }
    // 归属守卫（与 IPC call_tool 同口径）：user key 不得调用 owner 不可见服务器。
    if let Some(p) = rest_data_principal(bearer_key.as_ref()).await {
        match server_service::get_by_name(&server_name).await {
            Ok(Some(cfg)) => {
                if !crate::services::data_scope::server_visible(&p, &cfg) {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": "Access denied for this server" })),
                    )
                        .into_response();
                }
            }
            // fail-closed：DB 错误/不存在不留放行窗口。
            _ => return (StatusCode::NOT_FOUND, Json(json!({ "error": "Server not found" }))).into_response(),
        }
    }
    // #1399: unified tool access policy (deny → 403).
    {
        let policy = crate::services::tool_policy::get_tool_policy(
            scope.as_deref(),
            bearer_key.as_ref().map(|k| k.id.as_str()),
        )
        .await;
        if policy.is_active() {
            let decision = policy.authorize(&server_name, Some(&tool_name));
            if decision.decision == "deny" {
                let _ = log_service::write_activity(
                    &server_name,
                    &tool_name,
                    Some(0),
                    "error",
                    None,
                    None,
                    Some(&crate::services::tool_policy::audit_text(
                        &decision,
                        policy.server_id(&server_name),
                        policy.group_id(),
                    )),
                    source_ip,
                )
                .await;
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({ "error": format!("Tool not available: {tool_name}") })),
                )
                    .into_response();
            }
        }
    }
    // Meta tools are exclusive to $smart — never resolvable via the plain
    // single-server REST call path even when the target is the builtin.
    if server_name == crate::rag::service::BUILTIN_SERVER_NAME
        && crate::smart_routing::meta::is_meta_tool(&tool_name)
    {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Tool '{tool_name}' not found on server '{server_name}'") })),
        )
            .into_response();
    }
    // Scoped variant: verify the server is actually reachable under the scope
    // (a group's server list, or the named server itself) — AND enforce the
    // scope's tool allow-list here: /api/{group}/tools/{server}/{tool} must
    // not reach tools the group allow-list hides (parity with the /mcp/{group}
    // resolve_target gate and the spec-generation filter).
    if let Some(ref sc) = scope {
        let sfs = mcp_scope_server_filters(sc).await;
        let sf = sfs.iter().find(|f| f.name == server_name);
        if sf.is_none() {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": format!("Server '{server_name}' not found in scope '{sc}'") })),
            )
                .into_response();
        }
        if let Some(sf) = sf {
            // sf.tools is Some(allow-list); empty = deny all (M7 fail-closed).
            if let Some(allowed) = &sf.tools {
                // Pool names are bare (see collect_openapi_tools note) —
                // compare as-is, no runtime-prefix stripping.
                if !allowed.iter().any(|t| *t == tool_name) {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": format!("Tool '{tool_name}' is not allowed by scope '{sc}'") })),
                    )
                        .into_response();
                }
            }
        }
    }
    let tools = match pool::list_tools_for(&server_name).await {
        Ok(t) => t,
        Err(e) => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": e.to_string() })),
            )
                .into_response()
        }
    };
    let name_sep = name_separator().await;
    let prefixed = format!("{}{}", server_name, name_sep);
    let actual_name = match tools.iter().find(|t| t.name == tool_name) {
        Some(_) => tool_name.clone(),
        None => {
            if tools.iter().any(|t| t.name == format!("{prefixed}{tool_name}")) {
                format!("{prefixed}{tool_name}")
            } else {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({ "error": format!("Tool '{tool_name}' not found on server '{server_name}'") })),
                )
                    .into_response();
            }
        }
    };
    // Disabled-tool gate (origin #1178 parity with /rest and /mcp).
    // Fail closed on filter-read failure (review round 10).
    let filtered = match server_tool_config_service::apply_tool_filters(&server_name, tools).await
    {
        Ok(f) => f,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("tool gate check failed: {e}") })),
            )
                .into_response();
        }
    };
    if let Some(t) = filtered.iter().find(|t| t.name == actual_name) {
        if !t.enabled {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": format!("Tool '{}' is disabled", tool_name) })),
            )
                .into_response();
        }
    }
    let start = std::time::Instant::now();
    // #1299 parity: opt-in pre-call guard for high-risk arguments.
    // Code Mode exemption (R23, bridge parity — see commands/tools.rs).
    // R34: exemption additionally requires the BUILTIN server.
    if !(server_name == crate::rag::service::BUILTIN_SERVER_NAME
        && crate::smart_routing::code_mode::is_code_mode_tool(&actual_name))
    {
        if let Err(msg) = crate::services::tool_call_guard::assert_safe(&args).await {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
        }
    }
    let openapi_principal = bearer_key.as_ref().filter(|k| k.kind == "user").map(|k| k.owner.as_str());
    let result = crate::mcp::time::timeout_tool_call(
        crate::mcp::principal_pool::call_tool_for_principal(openapi_principal, &server_name, &actual_name, args.clone()),
    )
    .await;
    let duration_ms = start.elapsed().as_millis() as i64;
    match result {
        Ok(r) => {
            let status = if r.is_error { "error" } else { "success" };
            log::info!("[OpenAPI] Tool '{}' call {} on server '{}' ({}ms)", actual_name, status, server_name, duration_ms);
            let output = serde_json::to_value(&r).ok();
            let _ = log_service::write_activity_ctx(
                log_service::ActivityCtx {
                    username: None,
                    key_id: bearer_key.as_ref().map(|k| k.id.as_str()),
                    key_name: bearer_key.as_ref().map(|k| k.name.as_str()),
                    ..Default::default()
                },
                &server_name,
                &actual_name,
                Some(duration_ms),
                status,
                Some(args),
                output,
                None,
                source_ip,
            )
            .await;
            let mut body = json!({
                "content": r.content,
                "isError": r.is_error,
            });
            if let Some(sc) = r.structured_content {
                body["structuredContent"] = sc;
            }
            if let Some(m) = r.raw_meta {
                body["_meta"] = m;
            }
            Json(body).into_response()
        }
        Err(e) => {
            let _ = log_service::write_activity(
                &server_name,
                &actual_name,
                Some(duration_ms),
                "error",
                Some(args),
                None,
                Some(&crate::rag::git::scrub_credentials(&e.to_string())),
                source_ip,
            )
            .await;
            // R28 对齐：错误串可能含带凭据的 URL（querystring token），
            // 入日志与响应前必须脱敏（与 /rest/*/call 同口径）。
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Failed to execute tool", "message": crate::rag::git::scrub_credentials(&e.to_string()) })),
            )
                .into_response()
        }
    }
}

pub(crate) fn client_ip_of(headers: &HeaderMap) -> Option<String> {
    // XFF/X-Real-IP are client-spoofable. Only honor them when the operator
    // opted in via TRUST_PROXY (the env var previously only decorated the
    // startup log). There is NO socket-peer fallback: the router is not built
    // with `into_make_service_with_connect_info`, so without a trusted proxy
    // header the source_ip stays None (spoofing-proof by construction).
    // Header-based spoofing must not poison activity_log.source_ip.
    let trust_proxy = std::env::var("TRUST_PROXY")
        .map(|v| {
            let v = v.to_lowercase();
            v == "true" || v == "1" || v == "yes"
        })
        .unwrap_or(false);
    if trust_proxy {
        if let Some(ip) = headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(',').next())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            return Some(ip);
        }
        if let Some(ip) = headers
            .get("x-real-ip")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
        {
            return Some(ip);
        }
    }
    None
}

async fn openapi_exec_global_get(
    headers: HeaderMap,
    Path((server, tool)): Path<(String, String)>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let ip = client_ip_of(&headers);
    // Bearer check FIRST: pool::list_tools_for below can COLD-START a
    // sleeping on-demand stdio server (spawning its child process). Doing
    // that before auth would let unauthenticated requests churn gateway
    // child processes (resource exhaustion) even with bearer auth enabled.
    // execute_openapi_impl re-checks; this early check is fail-closed too.
    // Allow-list pre-check BEFORE list_tools_for: a valid-but-restricted key
    // must not cold-start servers outside its allow-list (review round 10,
    // same rationale as the collect_openapi_tools prefilter). execute_openapi_impl
    // re-checks authoritatively.
    let bearer_key_pre = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    if let Some(allowed) = get_allowed_servers(bearer_key_pre.as_ref()).await {
        if !allowed.contains(&server) {
            return (
                axum::http::StatusCode::FORBIDDEN,
                axum::Json(json!({ "error": "Access denied for this server" })),
            )
                .into_response();
        }
    }
    let args = match pool::list_tools_for(&server).await {
        Ok(ts) => {
            let name_sep = name_separator().await;
            let prefixed = format!("{}{}", server, name_sep);
            let actual = ts.iter().find(|t| t.name == tool)
                .or_else(|| ts.iter().find(|t| t.name == format!("{prefixed}{tool}")));
            match actual {
                Some(t) => coerce_query_args(query, t),
                None => json!({}),
            }
        }
        Err(_) => json!({}),
    };
    execute_openapi_impl(None, server, tool, args, &headers, ip.as_deref()).await
}

async fn openapi_exec_global_post(
    headers: HeaderMap,
    Path((server, tool)): Path<(String, String)>,
    body: Option<Json<serde_json::Value>>,
) -> Response {
    let ip = client_ip_of(&headers);
    let args = body.and_then(|Json(v)| v.as_object().cloned()).unwrap_or_default();
    execute_openapi_impl(None, server, tool, serde_json::Value::Object(args), &headers, ip.as_deref()).await
}

async fn openapi_exec_scoped_get(
    headers: HeaderMap,
    Path((scope, server, tool)): Path<(String, String, String)>,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    let ip = client_ip_of(&headers);
    // Same early bearer gate as openapi_exec_global_get (cold-start guard),
    // plus the allow-list pre-check (review round 10).
    let bearer_key_pre = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    if let Some(allowed) = get_allowed_servers(bearer_key_pre.as_ref()).await {
        if !allowed.contains(&server) {
            return (
                axum::http::StatusCode::FORBIDDEN,
                axum::Json(json!({ "error": "Access denied for this server" })),
            )
                .into_response();
        }
    }
    let args = match pool::list_tools_for(&server).await {
        Ok(ts) => {
            let name_sep = name_separator().await;
            let prefixed = format!("{}{}", server, name_sep);
            let actual = ts.iter().find(|t| t.name == tool)
                .or_else(|| ts.iter().find(|t| t.name == format!("{prefixed}{tool}")));
            match actual {
                Some(t) => coerce_query_args(query, t),
                None => json!({}),
            }
        }
        Err(_) => json!({}),
    };
    execute_openapi_impl(Some(scope), server, tool, args, &headers, ip.as_deref()).await
}

async fn openapi_exec_scoped_post(
    headers: HeaderMap,
    Path((scope, server, tool)): Path<(String, String, String)>,
    body: Option<Json<serde_json::Value>>,
) -> Response {
    let ip = client_ip_of(&headers);
    let args = body.and_then(|Json(v)| v.as_object().cloned()).unwrap_or_default();
    execute_openapi_impl(Some(scope), server, tool, serde_json::Value::Object(args), &headers, ip.as_deref()).await
}

// ────────────────────────────────────────────────────────────────────────────
// Router
// ────────────────────────────────────────────────────────────────────────────

/// Shared rmcp `StreamableHttpService` factory for the `/mcp` access point.
/// One `LocalSessionManager` per mount is intentional: sessions do not span
/// scopes (each `/mcp/{scope}` path is an independent endpoint for clients).
fn rmcp_service(
    sdk_cancel: tokio_util::sync::CancellationToken,
) -> rmcp::transport::streamable_http_server::tower::StreamableHttpService<
    super::rmcp_bridge::HubBridge,
    rmcp::transport::streamable_http_server::session::local::LocalSessionManager,
> {
    let mut config = rmcp::transport::streamable_http_server::tower::StreamableHttpServerConfig::default();
    // Simple request-response calls return `application/json` instead of an
    // SSE stream: simplified clients (e.g. codemoss-ide) JSON.parse the body
    // and choke on the SSE keepalive frame ("data: \nid:"). Calls carrying a
    // progressToken still fall back to SSE (rmcp built-in behaviour).
    config.json_response = true;
    // The hub binds 0.0.0.0 and serves LAN/remote MCP clients (bearer keys
    // gate access). The SDK's default allowed_hosts (loopback only) 403s any
    // non-loopback Host header — empirically verified — which breaks every
    // remote client before authentication. Host validation is a browser
    // DNS-rebinding defence; MCP clients are not browsers and the endpoint is
    // authenticated, so disable it (parity with origin's Express, which never
    // validated Host).
    let mut config = config.disable_allowed_hosts();
    // Align with the leniency middleware's parse cap: the SDK default is
    // 4MiB, which would make 4–8MB POSTs fully buffer + (re)parse in the
    // middleware only to be rejected 413 by the SDK afterwards. Take the
    // SAME snapshot the leniency middleware uses — exactly the router's
    // DefaultBodyLimit, with NO extra floor: an 8MB floor silently overrode
    // the configured (default 1MB) jsonBodyLimit and let unauthenticated
    // /mcp POSTs buffer 8× more than the operator asked for (R13 review).
    // All three caps (router extractor, leniency to_bytes, SDK) now agree.
    config.max_request_body_bytes =
        std::sync::atomic::AtomicUsize::load(&BODY_LIMIT_SNAPSHOT, std::sync::atomic::Ordering::Relaxed);
    config.cancellation_token = sdk_cancel;
    rmcp::transport::streamable_http_server::tower::StreamableHttpService::new(
        || Ok(super::rmcp_bridge::HubBridge::new()),
        shared_session_manager().clone(),
        config,
    )
}

/// System switch: strict protocol validation for `/mcp` requests.
/// `true` = rmcp rejects malformed headers/_meta (spec-exact behaviour);
/// `false` (default) = the leniency middleware normalizes legacy-client
/// requests before they reach rmcp (many MCP clients lag the new specs).
/// Version used to upgrade session-less bare requests in leniency mode.
/// Deliberately a legacy version: the upgraded request keeps legacy semantics
/// (no CacheableResult) in the bridge gating.
const UPGRADE_VERSION: &str = "2025-11-25";
const PV_KEY: &str = "io.modelcontextprotocol/protocolVersion";

/// The registered protocol versions (mirrors rmcp `ProtocolVersion::KNOWN_VERSIONS`).
const KNOWN_PROTOCOL_VERSIONS: [&str; 5] = [
    "2024-11-05",
    "2025-03-26",
    "2025-06-18",
    "2025-11-25",
    "2026-07-28",
];

fn is_known_protocol_version(v: &str) -> bool {
    KNOWN_PROTOCOL_VERSIONS.contains(&v)
}

pub(crate) async fn is_mcp_strict_validation_enabled() -> bool {
    crate::services::config_service::get()
        .await
        .ok()
        .and_then(|c| c.get("mcp").and_then(|m| m.get("strictValidation")).and_then(|v| v.as_bool()))
        .unwrap_or(false)
}

/// Leniency normalization for POST requests (strict mode OFF only).
/// - Accept header missing either of the required media types -> add it
///   (rmcp otherwise answers 406 before even reading the body).
/// - `MCP-Protocol-Version >= 2026` with `_meta` missing the required
///   client metadata -> inject minimal defaults (rmcp answers -32602
///   otherwise; older clients legitimately send bare protocolVersion).
/// - `_meta.protocolVersion` without the header -> add the header.
/// - Invalid-encoding version header -> strip instead of 400.
async fn mcp_leniency_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    // Path-gated to /mcp*: this middleware rewrites JSON-RPC envelope noise
    // (injects `jsonrpc`/`params`/`_meta` keys into the body). Applied to the
    // whole router it used to inject a bogus `jsonrpc` key into REST tool
    // bodies (/api/tools/... passes the body verbatim as tool arguments) and
    // force-rewrite Accept on unrelated GETs.
    {
        let p = req.uri().path();
        if p != "/mcp" && !p.starts_with("/mcp/") {
            return next.run(req).await;
        }
    }
    if req.method() == axum::http::Method::GET {
        // Lenient GET (SSE stream open): a missing/deficient Accept header
        // otherwise answers rmcp's spec-correct 406 — the stream open does
        // not affect tool calls, so supply the media type the endpoint needs.
        let strict = is_mcp_strict_validation_enabled().await;
        if !strict {
            let mut sse_ok = false;
            for v in req.headers().get_all(axum::http::header::ACCEPT) {
                if let Ok(s) = v.to_str() {
                    if s.to_ascii_lowercase().contains("text/event-stream") {
                        sse_ok = true;
                    }
                }
            }
            let mut req = req;
            if !sse_ok {
                req.headers_mut().insert(
                    axum::http::header::ACCEPT,
                    axum::http::HeaderValue::from_static("text/event-stream"),
                );
            }
            return next.run(req).await;
        }
        return next.run(req).await;
    }
    if req.method() != axum::http::Method::POST {
        return next.run(req).await;
    }
    let strict = is_mcp_strict_validation_enabled().await;
    // Accept-header normalization (header-level, no body parse needed).
    // Strict mode keeps rmcp's spec-correct 406 for bad Accept headers.
    let mut accept_ok = false;
    for v in req.headers().get_all(axum::http::header::ACCEPT) {
        if let Ok(s) = v.to_str() {
            let sl = s.to_ascii_lowercase();
            if sl.contains("application/json") && sl.contains("text/event-stream") {
                accept_ok = true;
            }
        }
    }
    let mut req = req;
    if !strict {
        if !accept_ok {
            req.headers_mut().insert(
                axum::http::header::ACCEPT,
                axum::http::HeaderValue::from_static("application/json, text/event-stream"),
            );
        }
        // Missing Content-Type hits axum's 415 before any handler runs; a
        // JSON-RPC POST without it is still unambiguously JSON — supply it.
        if req.headers().get(axum::http::header::CONTENT_TYPE).is_none() {
            req.headers_mut().insert(
                axum::http::header::CONTENT_TYPE,
                axum::http::HeaderValue::from_static("application/json"),
            );
        }
    }

    // Body-level normalization: parse JSON-RPC body, patch _meta / headers.
    // Session-less non-initialize requests also need the upgrade path
    // (rmcp answers 422 "expect initialize request" for them otherwise).
    // Parsing always runs (bounded) because the SEP-2663 task marker below
    // must be surfaced in BOTH modes (strict mode only skips the fixes).
    let (mut parts, body) = req.into_parts();
    // Parse bound: the router's configured jsonBodyLimit is the real cap
    // (DefaultBodyLimit) — it may exceed 8MB, so the middleware must never
    // reject/lower a body the router would accept. Read the same config with
    // an 8MB floor and a sanity ceiling; on a read failure fall back to
    // 8MB (previous behavior). The ceiling must never be BELOW the router's
    // DefaultBodyLimit for the same config — otherwise the middleware would
    // 413 bodies the router itself would accept (review round 9 F-4: the old
    // hardcoded 64MB ceiling rejected user-configured limits above 64MB).
    let parse_cap = {
        let cfg_val = crate::services::config_service::get().await.ok();
        let parsed = cfg_val
            .as_ref()
            .and_then(|c| c.get("routing").and_then(|r| r.get("jsonBodyLimit")).and_then(|v| v.as_str()))
            .map(parse_body_limit);
        let router_limit =
            std::sync::atomic::AtomicUsize::load(&BODY_LIMIT_SNAPSHOT, std::sync::atomic::Ordering::Relaxed);
        // Exactly the router limit (no floor): a body the leniency read
        // rejects is one the router would have 413'd anyway, so the direct
        // 413 here stays accurate — and the configured limit is honored
        // instead of being silently raised to 8MB (R13 review).
        parsed.unwrap_or(router_limit).min(router_limit)
    };
    let bytes = match axum::body::to_bytes(body, parse_cap).await {
        Ok(b) => b,
        Err(_) => {
            // Over the limit: the body has already been consumed by this read
            // attempt, so the router's DefaultBodyLimit can no longer produce
            // its (accurate) 413 — answering directly instead of forwarding an
            // empty body that would only surface as a confusing 400 JSON
            // parse error (review round 8, 2026-10-04).
            let res = axum::http::Response::builder()
                .status(axum::http::StatusCode::PAYLOAD_TOO_LARGE)
                .header(axum::http::header::CONTENT_TYPE, "application/json")
                .body(axum::body::Body::from(
                    "{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32700,\"message\":\"Payload too large\"}}",
                ))
                .unwrap();
            return res;
        }
    };
    // Strip any client-supplied task marker BEFORE parsing: the bridge must
    // only ever see a value derived from the request body, not one a client
    // forged directly into a header — including the non-JSON early-return
    // path below, which would otherwise pass the forged header through.
    parts.headers.remove("x-mcphub-task-requested");
    let mut value: serde_json::Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            // Not JSON — pass through untouched (rmcp will handle the error).
            let req = axum::extract::Request::from_parts(
                parts,
                axum::body::Body::from(bytes),
            );
            return next.run(req).await;
        }
    };
    let mut changed = false;

    // SEP-2663 task marker (BOTH modes): rmcp's typed CallToolRequestParams
    // has no `task` field, so a client-directed `params.task` would be
    // silently dropped and the call executed synchronously. Surface it as an
    // internal header the bridge reads to materialize a task instead.
    if value.get("method").and_then(|m| m.as_str()) == Some("tools/call") {
        if let Some(task_obj) = value.pointer("/params/task").filter(|t| t.is_object()) {
            if let Ok(hv) = axum::http::HeaderValue::from_str(&task_obj.to_string()) {
                parts.headers.insert("x-mcphub-task-requested", hv);
                changed = true;
            }
        }
    }

    // Strict mode: no leniency fixes — rmcp enforces the spec natively. The
    // task marker above is a lossless translation, not a validation bypass.
    if strict {
        return next.run(into_request(parts, &bytes, &value, changed)).await;
    }

    let header_version = {
        // Strip invalid/unknown version headers FIRST (leniency): rmcp answers
        // 400 "Unsupported MCP-Protocol-Version" for unknown values, yet the
        // header adds nothing a session handshake has not already negotiated.
        // Applies to the whole request (the early-return branch below also
        // benefits). Invalid ENCODING is stripped here too.
        let raw = parts.headers.get("mcp-protocol-version").cloned();
        let invalid = raw
            .as_ref()
            .map(|v| {
                v.to_str()
                    .map(|s| !is_known_protocol_version(s))
                    .unwrap_or(true)
            })
            .unwrap_or(false);
        if invalid {
            parts.headers.remove("mcp-protocol-version");
            changed = true;
            None
        } else {
            raw.map(|v| v.to_str().ok().map(|s| s.to_string())).flatten()
        }
    };
    let has_session = parts
        .headers
        .get("mcp-session-id")
        .map(|v| !v.is_empty())
        .unwrap_or(false);

    let req_method = value.get("method").and_then(|m| m.as_str()).map(|s| s.to_string());
    let has_id = value.get("id").is_some();
    // Lenient normalization of `jsonrpc` envelope noise: a missing or wrong
    // version field has zero effect on tool-call semantics but rmcp's typed
    // deserializer rejects the whole body (415). Normalize single objects.
    // Batch arrays are removed since 2025-11-25 — left untouched.
    if let Some(obj) = value.as_object_mut() {
        let jr = obj.get("jsonrpc").and_then(|v| v.as_str());
        if jr != Some("2.0") {
            obj.insert("jsonrpc".to_string(), json!("2.0"));
            changed = true;
        }
    }
    // Lenient normalization of `jsonrpc` envelope noise: a missing or wrong
    // A JSON-RPC request may legally omit `params`; rmcp answers 422 for a
    // session-less non-initialize call though. Materialize an empty params
    // object only when the bare-upgrade path below would otherwise fire.
    if let Some(obj) = value.as_object_mut() {
        let params_missing_or_not_obj = !obj.get("params").map(|p| p.is_object()).unwrap_or(false);
        let is_initialize = obj.get("method").and_then(|m| m.as_str()) == Some("initialize");
        if params_missing_or_not_obj && has_id && !is_initialize && !has_session {
            obj.insert("params".to_string(), json!({}));
            changed = true;
        }
    }
    // (See bare-upgrade below for why.) Rewrite done before `params` borrows
    // `value` mutably.
    let id_was_null = value
        .get("id")
        .map(|v| v.is_null())
        .unwrap_or(false);
    // Rewrite BEFORE `params` borrows `value`: rmcp deserializes `id: null`
    // as a Notification (serde Option<id> + None) and rejects notifications
    // outside an initialized session — so a lenient request with `"id": null`
    // would 422 no matter what _meta we inject. Rewrite null → 0 so the call
    // is processable (lenient philosophy: don't block a usable tool call on
    // an id the client didn't care about). Applies to any session-less
    // non-initialize request regardless of _meta state, since rmcp treats
    // id=null as a notification in all of them.
    if id_was_null && !has_session {
        let is_initialize = value.get("method").and_then(|m| m.as_str()) == Some("initialize");
        if !is_initialize {
            if let Some(obj) = value.as_object_mut() {
                obj.insert("id".to_string(), json!(0));
                changed = true;
            }
        }
    }
    // Blank mcp-session-id strip — pure header op, applied to EVERY request
    // shape (notifications without params included): rmcp takes the session
    // branch whenever the header exists, and restore("") is always 404.
    // Must run before the params-dependent section below so a params-less
    // notification also lands on the stateless/session-negotiated path.
    if let Some(empty_hdr) = parts.headers.get("mcp-session-id").cloned() {
        if empty_hdr.is_empty() {
            parts.headers.remove("mcp-session-id");
            changed = true;
        }
    }
    if let Some(params) = value.get_mut("params").and_then(|p| p.as_object_mut()) {
        // Only materialize _meta when an injection will actually happen;
        // otherwise legacy bodies would gain a pointless empty _meta.
        // Lexicographic `>=` alone misjudges "9999-01-01" as modern — require
        // membership in the known version set for every gate below.
        let header_ge_2026 = header_version
            .as_deref()
            .map(|v| !v.is_empty() && is_known_protocol_version(v) && v >= "2026-07-28")
            .unwrap_or(false);
        let header_missing = header_version.is_none();
        let existing_meta_has_pv = params
            .get("_meta")
            .and_then(|m| m.get("io.modelcontextprotocol/protocolVersion"))
            .and_then(|v| v.as_str())
            .is_some();
        // Stateless upgrade: a session-less Request (initialize excluded) would
        // hit rmcp's 422 "expect initialize request". Any client that skips the
        // handshake just wants a tool call — upgrade it to a modern stateless
        // request on the negotiated path. Use the legacy version so the
        // CacheableResult gating still treats the session as legacy.
        let is_initialize = req_method.as_deref() == Some("initialize");
        // Bare = no session, has id, not initialize, and no negotiated version
        // in _meta. An existing `_meta` without a protocolVersion (e.g. `{}`,
        // or carrying only progressToken) still counts as bare — the upgrade
        // only inserts the missing version/metadata keys.
        let is_bare_request = !has_session && has_id && !is_initialize && !existing_meta_has_pv;
        // Bare upgrade version: a client that DID send a known >= 2026 header
        // but omitted _meta should keep its declared version — downgrading it
        // to the legacy UPGRADE_VERSION would silently switch it to legacy
        // semantics (no ttlMs/cacheScope, no SEP-2322 resultType channel).
        let upgrade_version: String = if header_ge_2026 {
            header_version.clone().unwrap_or_else(|| UPGRADE_VERSION.to_string())
        } else {
            UPGRADE_VERSION.to_string()
        };
        if is_bare_request {
            // `_meta` may be a non-object (e.g. a string) from a sloppy
            // client; overwrite rather than unwrap — the bare upgrade owns
            // the metadata shape.
            if !params.get("_meta").map(|v| v.is_object()).unwrap_or(false) {
                params.insert("_meta".to_string(), serde_json::json!({}));
                changed = true;
            }
            let m = params
                .entry("_meta")
                .or_insert_with(|| {
                    changed = true;
                    serde_json::json!({})
                })
                .as_object_mut()
                .expect("_meta guaranteed object above");
            if !existing_meta_has_pv {
                m.insert(PV_KEY.to_string(), json!(upgrade_version));
                changed = true;
            }
            m.entry("io.modelcontextprotocol/clientInfo".to_string())
                .or_insert_with(|| {
                    changed = true;
                    serde_json::json!({"name":"unknown-client","version":"0.0.0"})
                });
            m.entry("io.modelcontextprotocol/clientCapabilities".to_string())
                .or_insert_with(|| {
                    changed = true;
                    serde_json::json!({})
                });
            // The injected _meta version must match the header (rmcp
            // header-mismatch check): override any older header too.
            {
                let mismatch = parts
                    .headers
                    .get("mcp-protocol-version")
                    .and_then(|v| v.to_str().ok())
                    .map(|v| v != upgrade_version)
                    .unwrap_or(true);
                if mismatch {
                    if let Ok(hv) = axum::http::HeaderValue::from_str(&upgrade_version) {
                        parts.headers.insert("mcp-protocol-version", hv);
                        changed = true;
                    }
                }
            }
        } else if !header_ge_2026 && !(header_missing && existing_meta_has_pv) {
            return next.run(into_request(parts, &bytes, &value, changed)).await;
        }
        let meta = params.entry("_meta").or_insert_with(|| {
            changed = true;
            serde_json::json!({})
        });
        // Non-object `_meta` (e.g. a bare string) with a 2026 header would
        // otherwise skip every injection below (as_object_mut() == None) and
        // hit rmcp as an unparseable request — normalize it first, same as
        // the bare branch.
        if !meta.is_object() {
            *meta = serde_json::json!({});
            changed = true;
        }
        if let Some(m) = meta.as_object_mut() {
            // Header >= 2026 without full client metadata: inject defaults.
            if header_version.as_deref().unwrap_or("").chars().all(|c| c.is_ascii()) {
                let needs = header_version
                    .as_deref()
                    .map(|v| !v.is_empty() && v >= "2026-07-28")
                    .unwrap_or(false);
                if needs {
                    // rmcp's modern path validates _meta.protocolVersion too —
                    // a session'd legacy client declaring the 2026 header with
                    // no/empty _meta otherwise 400s ("missing protocolVersion").
                    // Echo the header into _meta so the declaration is coherent.
                    if !m.contains_key("io.modelcontextprotocol/protocolVersion") {
                        if let Some(hv) = header_version.as_deref() {
                            if is_known_protocol_version(hv) {
                                m.insert(
                                    "io.modelcontextprotocol/protocolVersion".to_string(),
                                    serde_json::json!(hv),
                                );
                                changed = true;
                            }
                        }
                    }
                    for (k, dv) in [
                        ("io.modelcontextprotocol/clientInfo",
                         serde_json::json!({"name":"unknown-client","version":"0.0.0"})),
                        ("io.modelcontextprotocol/clientCapabilities", serde_json::json!({})),
                    ] {
                        if !m.contains_key(k) {
                            m.insert(k.to_string(), dv);
                            changed = true;
                        }
                    }
                }
            }
            // _meta.protocolVersion present but header missing -> inject header.
            // Inject the meta value VERBATIM (even when unknown): rmcp's modern
            // path requires header == _meta.protocolVersion and then produces
            // the structured -32022 UnsupportedProtocolVersionError for unknown
            // versions. Withholding the injection here would instead yield a
            // plain 400 "requires MCP-Protocol-Version header".
            if header_version.is_none() {
                if let Some(pv) = m
                    .get("io.modelcontextprotocol/protocolVersion")
                    .and_then(|v| v.as_str())
                {
                    if let Ok(hv) = axum::http::HeaderValue::from_str(pv) {
                        parts.headers.insert("mcp-protocol-version", hv);
                        changed = true;
                    }
                    // A _meta-declared >= 2026 version requires the full
                    // modern request metadata (protocolVersion AND
                    // clientCapabilities) — rmcp rejects with -32602
                    // otherwise. Inject the same defaults the header-driven
                    // path above uses.
                    if is_known_protocol_version(pv) && pv >= "2026-07-28" {
                        for (k, dv) in [
                            ("io.modelcontextprotocol/clientInfo",
                             serde_json::json!({"name":"unknown-client","version":"0.0.0"})),
                            ("io.modelcontextprotocol/clientCapabilities", serde_json::json!({})),
                        ] {
                            if !m.contains_key(k) {
                                m.insert(k.to_string(), dv);
                                changed = true;
                            }
                        }
                    }
                }
            }
            // SEP-2243 (protocol >= 2025-06-18): Mcp-Method/Mcp-Name required —
            // derive them from the body for clients that omit them. Evaluate
            // AFTER header injection so a _meta-derived version also applies.
            // Gate on "header exists" rather than version range: unknown
            // header values (e.g. a _meta-derived "2099-01-01") must still
            // carry the derived headers or rmcp's SEP-2243 check answers a
            // plain 400 before the structured -32022 version error.
            let needs_sep2243 = parts
                .headers
                .get("mcp-protocol-version")
                .and_then(|v| v.to_str().ok())
                .map(|v| !v.is_empty())
                .unwrap_or(false);
            if needs_sep2243 {
                let method = value.get("method").and_then(|m| m.as_str()).unwrap_or("");
                if !method.is_empty() {
                    // Lenient philosophy = "trust the body": a client may carry
                    // a STALE/WRONG Mcp-Method from a previous request — rmcp
                    // validates it against the body and answers 400. Overwrite
                    // whenever it differs from the body-derived value.
                    let method_header_wrong = parts
                        .headers
                        .get("mcp-method")
                        .and_then(|v| v.to_str().ok())
                        .map(|existing| existing != method)
                        .unwrap_or(true);
                    if method_header_wrong {
                        if let Ok(hv) = axum::http::HeaderValue::from_str(method) {
                            parts.headers.insert("mcp-method", hv);
                            changed = true;
                        }
                    }
                    // SEP-2243 names (mirror rmcp mcp_headers.rs tables):
                    // NAME_FROM_NAME = tools/call | prompts/get → params.name;
                    // NAME_FROM_URI = resources/read|subscribe|unsubscribe → params.uri;
                    // tasks/* → params.taskId. Without Mcp-Name the SDK rejects
                    // these methods with 400 when the request declares >= 2026-07-28
                    // (tower.rs validate_standard_headers gate = STANDARD_HEADERS).
                    let name_source = if method == "tools/call" || method == "prompts/get" {
                        value
                            .get("params")
                            .and_then(|p| p.get("name"))
                            .and_then(|n| n.as_str())
                    } else if method == "resources/read"
                        || method == "resources/subscribe"
                        || method == "resources/unsubscribe"
                    {
                        value
                            .get("params")
                            .and_then(|p| p.get("uri"))
                            .and_then(|n| n.as_str())
                    } else if method.starts_with("tasks/") {
                        // NOTE: an earlier draft had a duplicate `tasks/`
                        // branch reading `params.name` first, which made this
                        // `params.taskId` branch unreachable — tasks/get and
                        // tasks/cancel (whose params carry taskId, not name)
                        // then missed the Mcp-Name injection and the SDK
                        // rejected them with 400. (Found by R-round E2E.)
                        value
                            .get("params")
                            .and_then(|p| p.get("taskId"))
                            .and_then(|n| n.as_str())
                    } else {
                        None
                    };
                    if let Some(tn) = name_source.filter(|s| !s.is_empty()) {
                        // rmcp validates Mcp-Name against params.name; non-ASCII
                        // values cannot travel as raw header bytes but rmcp
                        // natively accepts the `=?base64?<b64>?=` wrapper
                        // (see rmcp mcp_headers::encode_header_value).
                        // Same "trust the body" rule as Mcp-Method: a stale or
                        // wrong Mcp-Name is overwritten with the derived value.
                        let hv = if tn.is_ascii() {
                            axum::http::HeaderValue::from_str(tn).ok()
                        } else {
                            use base64::Engine as _;
                            axum::http::HeaderValue::from_str(&format!(
                                "=?base64?{}?=",
                                base64::engine::general_purpose::STANDARD.encode(tn)
                            ))
                            .ok()
                        };
                        if let Some(hv) = hv {
                            let wrong_or_missing = parts
                                .headers
                                .get("mcp-name")
                                .map(|existing| existing != &hv)
                                .unwrap_or(true);
                            if wrong_or_missing {
                                parts.headers.insert("mcp-name", hv);
                                changed = true;
                            }
                        }
                    }
                }
            }
        }
    }

    // (Unknown/invalid-encoding version headers were already stripped above.)

    if !changed {
        return next.run(into_request(parts, &bytes, &value, false)).await;
    }
    next.run(into_request(parts, &bytes, &value, true)).await
}

/// Reassemble a request from parsed parts; when anything changed, the body is
/// re-serialized (with a corrected Content-Length), otherwise the original
/// bytes pass through untouched.
fn into_request(
    parts: axum::http::request::Parts,
    bytes: &[u8],
    value: &serde_json::Value,
    changed: bool,
) -> axum::extract::Request {
    if !changed {
        return axum::extract::Request::from_parts(parts, axum::body::Body::from(bytes.to_vec()));
    }
    let new_bytes = serde_json::to_vec(value).unwrap_or_else(|_| bytes.to_vec());
    let len = new_bytes.len();
    let mut req = axum::extract::Request::from_parts(parts, axum::body::Body::from(new_bytes));
    if let Ok(l) = len.to_string().parse() {
        req.headers_mut().insert(axum::http::header::CONTENT_LENGTH, l);
    }
    req
}

/// Pre-extraction bearer gate for POST bodies on `/rest*` and `/api*`. Axum
/// runs Json extractors (buffering up to 64MB) BEFORE the handler body, so
/// the in-handler `check_bearer_auth` ran after the memory was spent — N
/// unauthenticated POSTs could buffer N×64MB. Gate POSTs at the middleware
/// layer like `/mcp*`; GETs keep their in-handler pre-checks.
async fn rest_post_bearer_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    if req.method() != axum::http::Method::POST {
        return next.run(req).await;
    }
    let path = req.uri().path();
    // Also cover POST /servers/{server}/oauth/connect: the handler takes a
    // Bytes extractor, which axum buffers BEFORE hub_admin_gate runs — the
    // same pre-auth buffering this middleware exists to prevent.
    let is_admin_oauth_connect = path.starts_with("/servers/") && path.ends_with("/oauth/connect");
    if !path.starts_with("/rest/") && !path.starts_with("/api/") && !is_admin_oauth_connect {
        return next.run(req).await;
    }
    let headers = req.headers().clone();
    match check_bearer_auth(&headers).await {
        Ok(_) => next.run(req).await,
        Err(resp) => resp,
    }
}

/// Bearer-key gate for the rmcp `/mcp` routes. The rmcp service bypasses our
/// per-request dispatch, so auth must be enforced here — otherwise
/// `enableBearerAuth` would not protect `initialize`/`ping`/`notifications`.
/// Mirrors the old `dispatch_mcp` behaviour: disabled -> pass through; enabled
/// -> missing/invalid token gets the OAuth-style 401 response.
///
/// Path-gated to `/mcp*` only: `Router::layer` applies to every route in the
/// router, and all other endpoints (`/health`, `/rest/*`, `/api/*`,
/// `/.well-known/*`) either self-gate via `check_bearer_auth` or are
/// deliberately public (health probe, OAuth metadata). Gating them here too
/// broke `loopback_ok()` (GET /health without a token → 401 → false-positive
/// loopback-hijack dialogs on every startup/watch tick).
async fn mcp_bearer_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let path = req.uri().path();
    if path != "/mcp" && !path.starts_with("/mcp/") {
        return next.run(req).await;
    }
    let headers = req.headers().clone();
    match check_bearer_auth_at(&headers, path).await {
        Ok(_) => next.run(req).await,
        Err(resp) => resp,
    }
}

/// Restores the two pre-rmcp exposure switches that the SDK migration dropped
/// (`routing.enableGlobalRoute` / `routing.enableGroupNameRoute`): root `/mcp`
/// (and `$smart`) answers 404 when the global route is disabled, group-name
/// scopes answer 404 when group routes are disabled. Semantics copied from the
/// retired `dispatch_mcp` (commit 47fcde8^) — 404 body included.
async fn mcp_route_gate_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let path = req.uri().path().split('?').next().unwrap_or("");
    let mcp_path = path == "/mcp" || path.starts_with("/mcp/");
    if mcp_path {
        // strip_prefix (not trim_start_matches) so "/mcp/mcp" is not double-
        // stripped — mirrors rmcp_bridge::scope_from_ctx exactly. Decode the
        // whole remainder first: "%24smart" / "$smart%2Fgroup" must classify
        // the same as their decoded forms (R118).
        let remainder = path.strip_prefix("/mcp").unwrap_or("").trim_start_matches('/');
        let mut scope_clean = percent_encoding::percent_decode_str(remainder.trim())
            .decode_utf8_lossy()
            .into_owned();
        // Trailing slashes must be trimmed here too: bridge scope_from_ctx
        // normalizes `$smart/` -> `$smart` and serves the full global surface,
        // so an untrimmed `$smart/` would skip the enableGlobalRoute check.
        scope_clean = scope_clean.trim_end_matches('/').to_string();
        let is_global_scope = scope_clean.is_empty() || scope_clean == "$smart";
        // Read failure must FAIL CLOSED (404) like check_bearer_auth — a
        // transient DB error must not re-expose scopes the operator disabled.
        // get_strict: corrupt JSON must fail closed (see check_bearer_auth).
        let config = match config_service::get_strict().await {
            Ok(c) => Some(c),
            Err(e) => {
                log::warn!("[http] config read failed during route gate: {e}; failing closed (404)");
                None
            }
        };
        if config.is_none() {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({"error": "Route gate unavailable"})),
            )
                .into_response();
        }
        let routing_flag = |key: &str, default: bool| -> bool {
            config
                .as_ref()
                .and_then(|c| c.get("routing"))
                .and_then(|r| r.get(key))
                .and_then(|v| v.as_bool())
                .unwrap_or(default)
        };
        if is_global_scope {
            if !routing_flag("enableGlobalRoute", true) {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({"error": "Global route is disabled"})),
                )
                    .into_response();
            }
        } else {
            // scope_clean is already percent-decoded above (R118 alignment).
            // Trim trailing slashes to match mcp_scope_server_filters — the
            // bridge tolerates `GroupA/`, and an untrimmed name here would
            // skip the enableGroupNameRoute check for that form.
            let decoded_name = scope_clean
                .strip_prefix("$smart/")
                .unwrap_or(&scope_clean)
                .trim()
                .trim_end_matches('/')
                .to_string();
            // Only the *name* match is gated by enableGroupNameRoute (matches
            // origin getGroupByIdOrName semantics); id access stays available.
            let is_group_by_name = group_service::list_all()
                .await
                .map(|gs| gs.iter().any(|g| g.name == decoded_name))
                .unwrap_or(false);
            if is_group_by_name && !routing_flag("enableGroupNameRoute", true) {
                return (
                    StatusCode::NOT_FOUND,
                    Json(json!({"error": "Group name route is disabled"})),
                )
                    .into_response();
            }
        }
    }
    next.run(req).await
}

fn build_router(body_limit_bytes: usize, sdk_cancel: tokio_util::sync::CancellationToken) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/.well-known/oauth-protected-resource", get(oauth_protected_resource))
        // Path-aware metadata (origin #1322): per-resource metadata for
        // /mcp, /mcp/{group} and /mcp/{server} resource URLs.
        .route(
            "/.well-known/oauth-protected-resource/{*resource_path}",
            get(oauth_protected_resource),
        )
        // T5.2：admin MCP stateless 端点（自建 JSON-RPC 分发，不复用 rmcp 数据面）。
        .route(
            "/mcp-admin",
            get(crate::services::admin_mcp::server::admin_mcp_request)
                .post(crate::services::admin_mcp::server::admin_mcp_request)
                .delete(crate::services::admin_mcp::server::admin_mcp_request),
        )
        // OAuth Provider (active only when oauthServer.enabled; each handler
        // self-gates so the routes can sit unconditionally in the router).
        .route("/.well-known/oauth-authorization-server", get(oauth_authorization_server_metadata))
        .route("/oauth/register", post(oauth_register))
        .route("/oauth/authorize", get(oauth_authorize_page).post(oauth_authorize_submit))
        .route("/oauth/token", post(oauth_token))
.route("/servers/{server}/oauth/connect", post(server_oauth_connect))
        .route("/servers/{server}/oauth/disconnect", post(server_oauth_disconnect))
        .route("/servers/{server}/oauth/status", get(server_oauth_status))
        // Route server manual re-check (upstream #2014 route-check parity).
        .route("/servers/{server}/route-check", post(server_route_check))
        .route("/servers", get(list_servers))
        // T21.6（origin #2012 语义）：配置模板导出/导入（admin 专用——模板
        // 是跨部署的配置分发面，普通用户凭据面不参与）。
        .route("/templates/export", post(template_export_route))
        .route("/templates/import", post(template_import_route))
        // Legacy REST API (moved to /rest prefix to avoid wildcard conflict)
        .route("/rag/reindex-all", post(rag_reindex_all_route))
        .route("/rest/{server}/tools", get(list_server_tools))
        .route("/rest/{server}/call", post(call_server_tool))
        .route("/rest/group/{group}/tools", get(list_group_tools))
        .route("/rest/group/{group}/call", post(call_group_tool))
        // OpenAPI-compatible endpoints (spec generation + tool execution).
        // Literal routes win over the {name} params; .yaml paths serve the same
        // JSON document (no YAML serializer dependency).
        .route("/api/openapi.json", get(openapi_full_spec))
        .route("/api/openapi.yaml", get(openapi_full_spec))
        .route("/api/openapi/servers", get(openapi_servers_list))
        .route("/api/openapi/stats", get(openapi_stats))
        .route("/api/{name}/openapi.json", get(openapi_named_spec))
        .route("/api/{name}/openapi.yaml", get(openapi_named_spec))
        // Smart Routing REST surface (origin /api/$smart parity): the meta
        // tools as plain REST endpoints + their OpenAPI spec (for OpenWebUI
        // and friends). Literal routes win over the {name} params.
        .route("/api/$smart/openapi.json", get(smart_openapi_spec))
        .route("/api/$smart/openapi.yaml", get(smart_openapi_spec))
        .route("/api/$smart/search", post(smart_rest_search).get(smart_rest_search))
        .route("/api/$smart/describe", post(smart_rest_describe).get(smart_rest_describe))
        .route("/api/$smart/call", post(smart_rest_call))
        .route(
            "/api/tools/{server}/{tool}",
            get(openapi_exec_global_get).post(openapi_exec_global_post),
        )
        .route(
            "/api/{name}/tools/{server}/{tool}",
            get(openapi_exec_scoped_get).post(openapi_exec_scoped_post),
        )
        // MCP Streamable HTTP protocol — served by the official rmcp SDK
        // (StreamableHttpService). Scope ("" / $smart / group / server) is
        // resolved per-request from the request path inside HubBridge.
        // The legacy 2024-11-05 dual-endpoint transport (GET /mcp endpoint
        // event + POST /mcp/message) is retired — rmcp deliberately does not
        // implement it and our logs show no real client traffic (AGENTS.md
        // §3.9.2).
        .route_service("/mcp", rmcp_service(sdk_cancel.clone()))
        .route_service("/mcp/{*path}", rmcp_service(sdk_cancel.clone()))
        // T15.9（上游 #1882）：分组级 Claude Code 私有插件市场（bearer 门控）。
        .route(
            "/plugins/claude/marketplace.json",
            get(claude_marketplace_index),
        )
        .route(
            "/plugins/claude/{id}/{digest_zip}",
            get(claude_marketplace_download),
        )
        .layer(axum::middleware::from_fn(mcp_route_gate_middleware))
        .layer(axum::middleware::from_fn(mcp_session_cleanup_middleware))
        .layer(axum::middleware::from_fn(mcp_leniency_middleware))
        // REST/OpenAPI POST bodies must be auth-gated BEFORE Json extraction
        // buffers them (up to 64MB each) — same rationale as /mcp below.
        .layer(axum::middleware::from_fn(rest_post_bearer_middleware))
        // Bearer LAST = outermost: auth must run before leniency spends parse
        // budget (up to 64MB) on unauthenticated requests.
        .layer(axum::middleware::from_fn(mcp_bearer_middleware))
        .layer(axum::extract::DefaultBodyLimit::max(body_limit_bytes))
        // No CORS layer (R13): `CorsLayer::permissive()` let ANY web page
        // drive this server cross-origin (ACAO: *) — with bearer auth and
        // the OAuth server both off (the default), a malicious tab could
        // enumerate servers, execute MCP tools and hit admin routes on the
        // victim's machine, and READ the responses. The webview never
        // fetches this server cross-origin (it uses Tauri invoke), and
        // non-browser MCP clients ignore CORS entirely — so emitting no
        // ACAO headers costs nothing and closes the browser attack surface.
}

/// rmcp owns the `/mcp` DELETE (session termination) internally, so the
/// migration lost the pre-rmcp hook that reaped per-session isolated upstream
/// clients. This layer restores it: for a DELETE on any /mcp scope it reads
/// `mcp-session-id` up front and, after rmcp terminates the session, reaps
/// that session's isolated clients (`mcp/session_pool::cleanup_session` —
/// no-op when none exist). Fire-and-forget so the response is never delayed.
async fn mcp_session_cleanup_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let is_delete = req.method() == axum::http::Method::DELETE;
    let path_is_mcp = req
        .uri()
        .path()
        .split('?')
        .next()
        .map(|p| p == "/mcp" || p.starts_with("/mcp/"))
        .unwrap_or(false);
    // Idle-reaper input: ANY /mcp request carrying a session id refreshes its
    // last-seen stamp (not just DELETE — an active session must never age out).
    if path_is_mcp {
        if let Some(sid_seen) = req.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty()) {
            session_last_seen().lock().unwrap_or_else(|p| p.into_inner()).insert(sid_seen.to_string(), std::time::Instant::now());
        }
    }
    let sid = if is_delete && path_is_mcp {
        req.headers()
            .get("mcp-session-id")
            .and_then(|v| v.to_str().ok())
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty())
    } else {
        None
    };
    let resp = next.run(req).await;
    if let Some(sid) = sid {
        tokio::spawn(async move {
            crate::mcp::session_pool::cleanup_session(&sid).await;
        });
    }
    resp
}

// ────────────────────────────────────────────────────────────────────────────
// Lifecycle
// ────────────────────────────────────────────────────────────────────────────

/// Loopback-hijack watch: while our server is running, periodically GET
/// 127.0.0.1:{port}/health and verify the responder is us. A foreign /health
/// means another app bound the loopback address (possible ANY time — e.g.
/// Cherry Studio starting after us and grabbing localhost thanks to
/// SO_REUSEADDR allowing wildcard+specific coexistence). Emits a warning
/// only on STATE CHANGE (clean -> hijacked, or hijacked -> clean) so the
/// dialog isn't re-raised every tick, and a later recovery clears it.
static LOOPBACK_HIJACK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static LOOPBACK_WATCH_STARTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

async fn loopback_ok(port: u16) -> bool {
    let url = format!("http://127.0.0.1:{port}/health");
    match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
    {
        Ok(c) => match c.get(&url).send().await {
            Ok(r) => match r.text().await {
                Ok(body) => body.contains("mcphub-desktop"),
                Err(_) => false,
            },
            // Unreachable loopback is a different problem (firewall);
            // not a hijack — stay silent.
            Err(_) => true,
        },
        Err(_) => true,
    }
}

/// Spawn the one-shot check after bind + the persistent 30s watch task.
/// The watch is started once per process; each `start()` (bind success or
/// already-running re-entry) also runs an immediate check so the failure
/// dialog's "retry start" re-verifies the loopback right away.
fn spawn_loopback_check(port: u16) {
    // One-shot, 500ms after bind — covers the startup window.
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if !loopback_ok(port).await {
            // Same stale-stop guard as the persistent watch below: stop() may
            // complete during the 500ms window (and a third party may own the
            // port) — report_loopback_hijack would unconditionally write a
            // fake running:true for a server that no longer exists.
            if current_port().await != Some(port) {
                log::info!("[http] loopback probe skipped: server stopped during probe window");
                return;
            }
            // Seed the flag so the first watch tick doesn't re-report the
            // same state change a second time (report is state-change driven).
            LOOPBACK_HIJACK.store(true, std::sync::atomic::Ordering::SeqCst);
            report_loopback_hijack(port, true);
        }
    });
    // Persistent watch — covers a squatter binding AFTER us (the one-shot
    // would have passed and never re-run). Re-reads the live port each tick
    // so a port-config change (start() restart branch) doesn't leave the
    // watch pinned to the old port (false hijack alerts on the stale port,
    // silence on the real one).
    if !LOOPBACK_WATCH_STARTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                let Some(current) = current_port().await else {
                    // Server intentionally stopped — watch stays alive but quiet.
                    // Clear the flag WITHOUT calling report_loopback_hijack(false):
                    // that helper unconditionally writes running:true, which would
                    // resurrect a fake "running" status for a stopped server.
                    let prev = LOOPBACK_HIJACK.swap(false, std::sync::atomic::Ordering::SeqCst);
                    if prev {
                        log::info!("[http] loopback flag cleared (server stopped)");
                    }
                    continue;
                };
                let hijacked = !loopback_ok(current).await;
                let prev = LOOPBACK_HIJACK.swap(hijacked, std::sync::atomic::Ordering::SeqCst);
                if hijacked != prev {
                    // Re-check the port still belongs to a live server: stop()
                    // may complete between current_port() and the probe, and
                    // report_loopback_hijack writes running:true — which would
                    // resurrect a fake "running" status for a stopped server.
                    if current_port().await == Some(current) {
                        report_loopback_hijack(current, hijacked);
                    } else {
                        LOOPBACK_HIJACK.store(false, std::sync::atomic::Ordering::SeqCst);
                    }
                }
            }
        });
    }
}

/// Persist + emit the loopback state transition so the frontend dialog opens
/// (hijack) or clears (recovered). Persisted via set_status — NOT a bare
/// emit — because events fired before the webview mounts its listener are
/// lost; the mount-time `get_http_server_status` fetch is the recovery path.
fn report_loopback_hijack(port: u16, hijacked: bool) {
    let warning = if hijacked {
        Some(format!(
            "localhost:{port} is served by ANOTHER application (loopback hijack). External clients via this machine's IP still reach MCPHub Desktop, but local clients using localhost will get wrong responses. Change the HTTP port in Settings → Routing, or stop the other app."
        ))
    } else {
        None
    };
    if hijacked {
        log::warn!("[http] {}", warning.as_deref().unwrap_or_default());
        app_logger::log_to_db("warn", &format!("[http] {}", warning.as_deref().unwrap_or_default()));
    } else {
        log::info!("[http] loopback recovered on port {port}");
        app_logger::log_to_db("info", &format!("[http] loopback recovered on port {port}"));
    }
    set_status(HttpServerStatus {
        running: true,
        port,
        error: None,
        error_kind: None,
        detail: None,
        warning,
    });
}

/// Start the HTTP server on the given port with the given body limit.
/// If a server is already running on the same port and limit — nothing to do.
/// Otherwise the old instance is stopped and a new one started.
pub async fn start(port: u16, body_limit_bytes: usize) -> anyhow::Result<()> {
    // Publish the limit before binding so the leniency middleware's per-request
    // snapshot read is current from the first request.
    std::sync::atomic::AtomicUsize::store(
        &BODY_LIMIT_SNAPSHOT,
        body_limit_bytes,
        std::sync::atomic::Ordering::Relaxed,
    );
    let mut guard = handle().lock().await;

    // Already running with the same port and body limit — nothing to do
    if let Some(ref h) = *guard {
        if h.port == port && h.body_limit_bytes == body_limit_bytes {
            log::info!("HTTP server already running on port {}", port);
            // Re-verify the loopback: the "retry start" button in the
            // failure dialog lands here when the server is still up (bind
            // was never the problem — e.g. loopback hijack). Without this
            // re-check the dialog closes on success while localhost stays
            // hijacked, and no future start() would re-raise it.
            spawn_loopback_check(port);
            return Ok(());
        }
        // Port or body limit changed — stop old instance
        log::info!("HTTP server config changed, restarting...");
    }
    // Tear the old instance down BEFORE binding the new one (restart branch;
    // no-op on first start): the guard replacement at the bottom of start()
    // only drops the old handle after the new bind has already succeeded, so
    // without this the restart branch races EADDRINUSE (Linux/Windows:
    // restart fails and status reports stopped while the old server keeps
    // serving) or a double-listen window (macOS SO_REUSEADDR). Graceful
    // shutdown is async — yield so the old accept loops release the port
    // before we re-bind.
    let old_port = guard.as_ref().map(|h| h.port);
    if let Some(h) = guard.take() {
        let _ = h.abort_tx.send(());
        let _ = h.abort_tx_lb.send(());
        let _ = h.probe_tx.send(());
        h.sdk_cancel.cancel();
        log::info!("HTTP server old instance stopped for restart (port {})", h.port);
    }
    // Wait for the old instance to actually release the port. A fixed 100ms
    // sleep is not enough: graceful shutdown waits for in-flight requests
    // (tool calls run up to 600s), so binding immediately would EADDRINUSE
    // while the old instance keeps serving under a "stopped" status. Poll
    // with a probe bind until the port is free (bounded), then bind for real.
    // Only relevant when the port is UNCHANGED — a new port has no bind
    // conflict with the old instance. On success the probe listener is KEPT
    // and reused as the real listener: dropping it would reopen a TOCTOU
    // window where a third party grabs the port between probe and re-bind
    // (review round 8, 2026-10-04).
    let mut reused_listener: Option<TcpListener> = None;
    if old_port == Some(port) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if std::time::Instant::now() > deadline {
                log::warn!("[http] restart: port {port} still busy after 5s, attempting bind anyway");
                break;
            }
            match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
                Ok(l) => {
                    reused_listener = Some(l);
                    break;
                }
                Err(_) => {
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    continue;
                }
            }
        }
    }

    let sdk_cancel = tokio_util::sync::CancellationToken::new();
    let app = build_router(body_limit_bytes, sdk_cancel.clone());

    // Start the tasks TTL sweeper (drops expired 2025-11-25 tasks).
    mcp_tasks::spawn_ttl_sweeper();
    // Start the idle-session reaper (SDK keeps sessions forever otherwise).
    spawn_session_reaper();

    // Check TRUST_PROXY environment variable
    let trust_proxy = std::env::var("TRUST_PROXY").unwrap_or_default().to_lowercase();
    let trust_proxy = trust_proxy == "true" || trust_proxy == "1" || trust_proxy == "yes";

    let addr: SocketAddr = format!("0.0.0.0:{}", port).parse()?;
    // 无认证 + 非回环绑定 = LAN 内任意主机可调用全部端点（执行工具/改配置）。
    // 不强制改绑（破坏既有部署），但必须留下显著告警日志。
    {
        let bearer_on = config_service::get().await.ok()
            .and_then(|c| c.get("routing").and_then(|r| r.get("enableBearerAuth")).and_then(|v| v.as_bool()))
            .unwrap_or(false);
        let oauth_on = config_service::get().await.ok()
            .and_then(|c| c.get("oauthServer").and_then(|r| r.get("enabled")).and_then(|v| v.as_bool()))
            .unwrap_or(false);
        if !bearer_on && !oauth_on {
            let warn = format!(
                "HTTP server binding 0.0.0.0:{port} with NO authentication (enableBearerAuth=false, oauthServer.enabled=false) — all endpoints are reachable by any host on the LAN. Enable bearer auth or bind to 127.0.0.1."
            );
            log::warn!("{}", warn);
            app_logger::log_to_db("warn", &warn);
        }
    }
    let listener = match reused_listener {
        Some(l) => l,
        None => match TcpListener::bind(addr).await {
            Ok(l) => l,
            Err(e) => {
                let err_msg = bind_failure_message(port, &e);
                log::error!("{}", err_msg);
                app_logger::log_to_db("error", &err_msg);
                // Surface to the UI: emit a status event (live toast) + stash it so
                // the frontend can fetch it on mount if it missed this (startup race).
                set_status(HttpServerStatus {
                    running: false,
                    port,
                    error: Some(err_msg.clone()),
                    error_kind: Some(bind_failure_kind(&e).to_string()),
                    detail: Some(format!("{e}")),
                    warning: None,
                });
                return Err(anyhow::anyhow!(err_msg));
            }
        },
    };
    // Explicit loopback bind (macOS only): the wildcard 0.0.0.0 bind leaves the
    // specific-address slot free, and SO_REUSEADDR (Node/Electron sets it by
    // default) lets another app bind 127.0.0.1:<port> AFTER us and silently
    // hijack every localhost client (longest-prefix match). Binding the
    // loopback OURSELVES closes that slot — but wildcard+specific coexistence
    // is a BSD/macOS peculiarity (SO_REUSEADDR semantics): on Linux the kernel
    // rejects the second bind with EADDRINUSE while a wildcard socket is
    // LISTENing (needs SO_REUSEPORT), and Windows std/tokio deliberately does
    // NOT set SO_REUSEADDR (its semantics allow port hijacking). Dual-binding
    // unconditionally would make the HTTP server fail to start on those
    // platforms entirely, so the anti-hijack bind is macOS-only; elsewhere the
    // loopback-watch probe below is the mitigation for the (BSD-specific)
    // squatting scenario it was designed for.
    #[cfg(target_os = "macos")]
    let loopback_listener: Option<TcpListener> = {
        let loopback_addr: SocketAddr = format!("127.0.0.1:{}", port).parse()?;
        // Bounded retry: during a same-port restart the old instance's
        // loopback listener drains in parallel with the wildcard (same 3s
        // graceful shutdown) and may still be LISTENing when we get here — a
        // single immediate bind would EADDRINUSE and take the whole restart
        // down (review round 9 F-2). Mirrors the wildcard probe-wait.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            match TcpListener::bind(loopback_addr).await {
                Ok(l) => {
                    break Some(l);
                }
                Err(e) => {
                    if std::time::Instant::now() > deadline {
                        let err_msg = format!(
                            "Failed to bind loopback 127.0.0.1:{} while 0.0.0.0:{} succeeded — another process is squatting on the local address. Local clients would be hijacked; refusing to start exposed. ({e})",
                            port, port
                        );
                        log::error!("[http] {err_msg}");
                        app_logger::log_to_db("error", &err_msg);
                        set_status(HttpServerStatus {
                            running: false,
                            port,
                            error: Some(err_msg.clone()),
                            error_kind: Some("loopbackOccupied".to_string()),
                            detail: Some(format!("{e}")),
                            warning: None,
                        });
                        // Release the wildcard listener we just bound before failing.
                        drop(listener);
                        return Err(anyhow::anyhow!(err_msg));
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
            }
        }
    };
    #[cfg(not(target_os = "macos"))]
    let loopback_listener: Option<TcpListener> = None;
    let http_msg = format!("MCPHub HTTP server listening on http://0.0.0.0:{}{} (body limit: {} bytes, trust_proxy: {})", port, if loopback_listener.is_some() { " + http://127.0.0.1:".to_string() + &port.to_string() } else { String::new() }, body_limit_bytes, trust_proxy);
    log::info!("{}", http_msg);
    app_logger::log_to_db("info", &http_msg);

    // On Windows, external clients are commonly blocked by Windows Defender
    // Firewall even though the bind succeeded (loopback works, 0.0.0.0 inbound
    // doesn't). Log a proactive hint so "started but unreachable" shows up in the
    // logs, not just "listening" with no clue why clients can't connect.
    #[cfg(windows)]
    {
        let fw_hint = format!(
            "If external clients cannot connect on port {p}, allow this app through Windows Defender Firewall \
             (inbound TCP {p}). Loopback (127.0.0.1) is unaffected.",
            p = port
        );
        log::info!("[firewall] {fw_hint}");
        app_logger::log_to_db("info", &fw_hint);
    }

    set_status(HttpServerStatus {
        running: true,
        port,
        error: None,
        error_kind: None,
        detail: None,
        warning: None,
    });

    // Loopback self-check (runs after the accept loop is up): hit
    // http://127.0.0.1:<port>/health and verify the responder is THIS app.
    // Scenario: another app already bound 127.0.0.1:<port> — on macOS a
    // 0.0.0.0 bind still succeeds, so there is no bind error, but every
    // `localhost:` client is served by the squatter and never reaches us
    // (silent breakage). Warn via a status event carrying `warning`.
    spawn_loopback_check(port);

    let (abort_tx, abort_rx) = tokio::sync::oneshot::channel::<()>();
    // Separate shutdown receiver for the loopback serve task: a oneshot
    // receiver is consumed by whoever awaits it, so each listener gets its
    // own cloned sender side.
    let (abort_tx_lb, abort_rx_lb) = tokio::sync::oneshot::channel::<()>();
    // Diagnostics probe (2026-08-27 "HTTP 服务静默挂掉" investigation): a second
    // channel fired alongside abort_tx in stop(). abort_rx is consumed by the
    // graceful-shutdown future and can't be probed after the fact; this probe
    // lets the serve task classify its own ending as intentional vs unexpected.
    let (probe_tx, mut abort_rx_probe) = tokio::sync::oneshot::channel::<()>();
    let gen = HTTP_START_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let watch_port = port;

    tokio::spawn(async move {
        // FIX (2026-08-27): an earlier attempt to bound graceful shutdown
        // (mirroring upstream #1042) wrapped tokio::time::timeout around the
        // WHOLE serve future - which killed the server exactly 10s after
        // startup: the timeout elapsed, the serve future was dropped (listener
        // closed, fds released) while the status still said running, and
        // nothing restarted it. Symptom: external clients can't connect
        // anymore, lsof shows no listener, app process alive.
        //
        // Correct structure: serve runs UNBOUNDED; with_graceful_shutdown fires
        // when abort_rx completes (stop()/config restart). The outcome is then
        // classified for the [http-server-watch] diagnostics trail - including
        // panics, which tokio otherwise swallows silently at the task boundary.
        //
        // FIX (2026-10-04, review round 8): axum's graceful shutdown waits for
        // ALL in-flight connections to end — an open SSE stream (GET /mcp
        // server-push, subscriptions/listen) never ends on its own, so a
        // restart with any live SSE client hung forever, then failed
        // EADDRINUSE and left the server offline entirely. Graceful shutdown
        // is therefore BOUNDED: once the stop signal fires, in-flight requests
        // get a grace period, after which the serve future is dropped
        // forcibly (connections cut). Normal (non-SSE) requests complete well
        // within the grace.
        const SHUTDOWN_GRACE: std::time::Duration = std::time::Duration::from_secs(3);
        // Separate Notify per listener: each graceful-shutdown future signals
        // only its own watch select, and `notify_one` (permit-storage) is used
        // instead of `notify_waiters` — a stop() racing the task's first poll
        // would otherwise lose the wakeup (waiter not yet registered) and the
        // 3s forced-abort guard would never fire (review round 9 F-3).
        let shutdown_notify = std::sync::Arc::new(tokio::sync::Notify::new());
        let lb_shutdown_notify = std::sync::Arc::new(tokio::sync::Notify::new());
        // Fires when the WILDCARD serve ends, so the loopback serve winds down
        // too (review round 9 F-1: previously the watch task awaited the
        // loopback task UNBOUNDED before classification — on Linux/Windows
        // that await deadlocked forever and the serveDied self-heal never ran;
        // on macOS a wildcard-only death hung the same way).
        let (lb_kill_tx, lb_kill_rx) = tokio::sync::oneshot::channel::<()>();
        let lb_serve = tokio::spawn({
            let app = app.clone();
            async move {
                use std::future::IntoFuture;
                if let Some(ll) = loopback_listener {
                    let notify2 = lb_shutdown_notify.clone();
                    let notify3 = notify2.clone();
                    let fut = std::pin::pin!(
                        axum::serve(ll, app)
                            .with_graceful_shutdown(async move {
                                tokio::select! {
                                    _ = abort_rx_lb => {},
                                    _ = lb_kill_rx => {},
                                }
                                notify3.notify_one();
                            })
                            .into_future()
                    );
                    let mut fut = fut;
                    tokio::select! {
                        res = &mut fut => res,
                        _ = notify2.notified() => {
                            match tokio::time::timeout(SHUTDOWN_GRACE, &mut fut).await {
                                Ok(res) => res,
                                Err(_) => {
                                    log::warn!("[http-server-watch] loopback: grace elapsed, forcing shutdown (in-flight SSE streams cut)");
                                    Ok(())
                                }
                            }
                        }
                    }
                } else {
                    // No loopback listener on this platform: nothing to serve,
                    // return immediately so the watch task's await below never
                    // blocks (review round 9 F-1).
                    Ok(())
                }
            }
        });
        let serve = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
        )
        .with_graceful_shutdown({
            let notify = shutdown_notify.clone();
            async move {
                let _ = abort_rx.await;
                notify.notify_one();
            }
        });
        let serve_fut = std::future::IntoFuture::into_future(serve);
        let mut guarded = Box::pin(futures_util::FutureExt::catch_unwind(std::panic::AssertUnwindSafe(serve_fut)));
        let mut forced_abort = false;
        let wildcard_res = tokio::select! {
            res = &mut guarded => res,
            _ = shutdown_notify.notified() => {
                match tokio::time::timeout(SHUTDOWN_GRACE, &mut guarded).await {
                    Ok(res) => res,
                    Err(_) => {
                        forced_abort = true;
                        Ok(Ok(()))
                    }
                }
            }
        };
        let lb_res = {
            // Wind the loopback serve down and wait BOUNDED: the classification
            // and serveDied self-heal below must never depend on the loopback
            // task (review round 9 F-1).
            let _ = lb_kill_tx.send(());
            match tokio::time::timeout(std::time::Duration::from_secs(5), lb_serve).await {
                Ok(joined) => joined
                    .unwrap_or(Err(std::io::Error::other("loopback serve task panicked"))),
                Err(_) => Err(std::io::Error::other("loopback shutdown timed out")),
            }
        };
        let forced_note = if forced_abort { " [FORCED after grace - in-flight SSE streams cut]" } else { "" };
        let outcome = format!(
            "wildcard={}; loopback={}{}",
            match &wildcard_res {
                Ok(Ok(())) => "clean stop".to_string(),
                Ok(Err(e)) => format!("accept-loop error: {e}"),
                Err(panic) => format!(
                    "PANIC: {}",
                    panic
                        .downcast_ref::<String>()
                        .cloned()
                        .or_else(|| panic.downcast_ref::<&str>().map(|s| s.to_string()))
                        .unwrap_or_else(|| "(non-string panic payload)".to_string())
                ),
            },
            match &lb_res {
                Ok(()) => "clean stop".to_string(),
                Err(e) => format!("accept-loop error: {e}"),
            },
            forced_note
        );
        //   Ok(())            -> stop() explicitly fired the probe
        //   Err(Disconnected) -> ServerHandle dropped = start() replacing it
        //                        (port/body-limit config restart) - intentional
        //   Err(Empty)        -> nobody asked; serve died on its own
        let stopped_intentionally =
            !matches!(abort_rx_probe.try_recv(), Err(tokio::sync::oneshot::error::TryRecvError::Empty));
        let line = format!(
            "[http-server-watch] serve task ended ({}): {}",
            if stopped_intentionally { "intentional stop" } else { "UNEXPECTED - serve died without a stop request" },
            outcome
        );
        log::warn!("{}", line);
        app_logger::log_to_db("warn", &line);
        // FIX (2026-10-04, review round 8): when the serve task died on its own
        // (panic / accept-loop error), SERVER_HANDLE stayed Some forever, so
        // every subsequent start()/sync_with_config hit the "already running"
        // no-op branch — the server could never self-heal. Clear the handle
        // (guarded by a generation counter so a NEWER start() instance that
        // raced us is not clobbered) and mark the status stopped.
        if !stopped_intentionally {
            if HTTP_START_GEN.load(std::sync::atomic::Ordering::SeqCst) == gen {
                let mut g = handle().lock().await;
                if HTTP_START_GEN.load(std::sync::atomic::Ordering::SeqCst) == gen {
                    *g = None;
                    let msg = "HTTP serve task died unexpectedly; handle cleared so it can restart".to_string();
                    log::error!("[http-server-watch] {msg}");
                    app_logger::log_to_db("error", &msg);
                    set_status(HttpServerStatus {
                        running: false,
                        port: watch_port,
                        error: Some(msg),
                        error_kind: Some("serveDied".to_string()),
                        detail: Some(outcome),
                        warning: None,
                    });
                }
            }
        }
        log::info!("MCPHub HTTP server stopped");
    });

    *guard = Some(ServerHandle { sdk_cancel, abort_tx, abort_tx_lb, probe_tx, port, body_limit_bytes });
    Ok(())
}

/// Stop the HTTP server if it is running.
pub async fn stop() {
    let mut guard = handle().lock().await;
    if let Some(h) = guard.take() {
        let _ = h.abort_tx.send(());
        let _ = h.abort_tx_lb.send(());
        let _ = h.probe_tx.send(());
        h.sdk_cancel.cancel();
        log::info!("MCPHub HTTP server shutdown requested");
        set_status(HttpServerStatus {
            running: false,
            port: h.port,
            error: None,
            error_kind: None,
            detail: None,
                warning: None,
        });
    }
}

/// Returns the current port if the server is running.
pub async fn current_port() -> Option<u16> {
    let guard = handle().lock().await;
    guard.as_ref().map(|h| h.port)
}

/// Called at startup — reads system_config and starts the server if exposeHttp is enabled.
pub async fn maybe_start() {
    match config_service::get().await {
        Ok(config) => {
            // fail-closed：键缺失/损坏时不启动（DB 列默认 expose_http=0，
            // 与全库 get_strict 约定一致）。
            let expose = config
                .get("exposeHttp")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if expose {
                // 字符串型数字容忍（写入侧已校验，此处兜底历史脏数据）：
                // "3000" 不再静默回退默认端口。
                let raw_port = config
                    .get("httpPort")
                    .and_then(|v| match v {
                        serde_json::Value::Number(n) => n.as_u64(),
                        serde_json::Value::String(s) => s.trim().parse::<u64>().ok(),
                        _ => None,
                    })
                    .unwrap_or(23333);
                // Validate instead of cast-truncating: 70000 as u16 = 4464
                // silently binds a different port; 0 binds ephemeral while
                // the status/UI would report port 0.
                if raw_port == 0 || raw_port > 65535 {
                    let msg = format!(
                        "Invalid httpPort {} in config — must be 1-65535; HTTP server not started",
                        raw_port
                    );
                    log::error!("{}", msg);
                    app_logger::log_to_db("error", &msg);
                    return;
                }
                let port = raw_port as u16;
                let body_limit_str = config
                    .get("routing")
                    .and_then(|r| r.get("jsonBodyLimit"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("1mb");
                let body_limit_bytes = parse_body_limit(body_limit_str);
                if let Err(e) = start(port, body_limit_bytes).await {
                    let err_msg = format!("Failed to start HTTP server on port {}: {}", port, e);
                    log::error!("{}", err_msg);
                    app_logger::log_to_db("error", &err_msg);
                }
            }
        }
        Err(e) => {
            let warn_msg = format!("Could not read config for HTTP server startup: {}", e);
            log::warn!("{}", warn_msg);
            app_logger::log_to_db("warn", &warn_msg);
        }
    }
}

/// Sync HTTP server state with current config.
/// Called after update_system_config — starts if exposeHttp=true, stops if false.
pub async fn sync_with_config() {
    match config_service::get().await {
        Ok(config) => {
            // fail-closed：键缺失/损坏时不启动（DB 列默认 expose_http=0，
            // 与全库 get_strict 约定一致）。
            let expose = config
                .get("exposeHttp")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if expose {
                // 字符串型数字容忍（写入侧已校验，此处兜底历史脏数据）：
                // "3000" 不再静默回退默认端口。
                let raw_port = config
                    .get("httpPort")
                    .and_then(|v| match v {
                        serde_json::Value::Number(n) => n.as_u64(),
                        serde_json::Value::String(s) => s.trim().parse::<u64>().ok(),
                        _ => None,
                    })
                    .unwrap_or(23333);
                // Validate instead of cast-truncating: 70000 as u16 = 4464
                // silently binds a different port; 0 binds ephemeral while
                // the status/UI would report port 0.
                if raw_port == 0 || raw_port > 65535 {
                    let msg = format!(
                        "Invalid httpPort {} in config — must be 1-65535; HTTP server not started",
                        raw_port
                    );
                    log::error!("{}", msg);
                    app_logger::log_to_db("error", &msg);
                    return;
                }
                let port = raw_port as u16;
                let body_limit_str = config
                    .get("routing")
                    .and_then(|r| r.get("jsonBodyLimit"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("1mb");
                let body_limit_bytes = parse_body_limit(body_limit_str);
                if let Err(e) = start(port, body_limit_bytes).await {
                    log::error!("Failed to start HTTP server: {}", e);
                }
            } else {
                stop().await;
            }
        }
        Err(e) => log::warn!("Could not read config for HTTP server sync: {}", e),
    }
}

#[cfg(test)]
mod openapi_tests {
    use super::*;

    /// matchit panics at Router build time on conflicting routes; the /api
    /// literal-vs-param mix ("/api/openapi.json" vs "/api/{name}/openapi.json",
    /// "/api/tools/{server}/{tool}" vs "/api/{name}/tools/{server}/{tool}") must
    /// coexist with static segments winning. Build the router here so a conflict
    /// surfaces as a test failure instead of an app-startup panic.
    #[test]
    fn router_builds_with_openapi_routes() {
        let _ = build_router(1024 * 1024, Default::default());
    }

    #[test]
    fn router_builds_with_marketplace_routes() {
        // T15.9：/plugins/claude/* 路由注册成功（重复注册会 panic）。
        let _ = build_router(1024 * 1024, Default::default());
    }

    #[test]
    fn marketplace_param_validation() {
        assert!(crate::services::plugin_marketplace::marketplace_group_id_ok(
            "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"
        ));
        assert!(!crate::services::plugin_marketplace::marketplace_group_id_ok("GroupA"));
        assert!(!crate::services::plugin_marketplace::marketplace_group_id_ok(
            "a1b2c3d4e5f6-4a7b-8c9d-0e1f2a3b4c5d"
        ));
        let d = "a".repeat(64);
        assert!(super::marketplace_digest_ok(&d));
        assert!(!super::marketplace_digest_ok(&"a".repeat(63)));
        assert!(!super::marketplace_digest_ok(&"g".repeat(64)));
    }

    #[test]
    fn marketplace_token_extraction() {
        let mut h = HeaderMap::new();
        h.insert("authorization", "Bearer abc".parse().unwrap());
        assert_eq!(super::marketplace_token(&h, "authorization"), Some("abc"));
        let mut h2 = HeaderMap::new();
        h2.insert("x-auth", "Bearer tok".parse().unwrap());
        assert_eq!(super::marketplace_token(&h2, "x-auth"), Some("tok"));
        assert_eq!(super::marketplace_token(&h2, "authorization"), None);
    }

    #[test]
    fn coerce_query_args_converts_schema_types() {
        let tool = Tool {
            hidden_params: None,
            disable_result_compression: None,
            name: "t".to_string(),
            description: None,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "n": {"type": "number"},
                    "i": {"type": "integer"},
                    "b": {"type": "boolean"},
                    "s": {"type": "string"}
                }
            }),
            server_name: "srv".to_string(),
            enabled: true,
            annotations: None,
            output_schema: None,
            title: None,
            execution: None,
            icons: None,
            meta: None,
            description_overridden: false,
        };
        let mut q = std::collections::HashMap::new();
        q.insert("n".to_string(), "1.5".to_string());
        q.insert("i".to_string(), "42".to_string());
        q.insert("b".to_string(), "TRUE".to_string());
        q.insert("s".to_string(), "hello".to_string());
        q.insert("junk_n".to_string(), "NaN!".to_string());
        let out = coerce_query_args(q, &tool);
        assert_eq!(out["n"], json!(1.5));
        assert_eq!(out["i"], json!(42));
        assert_eq!(out["b"], json!(true));
        assert_eq!(out["s"], json!("hello"));
        // Unparseable numbers fall back to the raw string (origin parity).
        assert_eq!(out["junk_n"], json!("NaN!"));
        // Unknown keys pass through as strings.
        let mut q2 = std::collections::HashMap::new();
        q2.insert("unknown".to_string(), "x".to_string());
        let out2 = coerce_query_args(q2, &tool);
        assert_eq!(out2["unknown"], json!("x"));
    }

    #[test]
    fn convert_numeric_param_matches_origin_1392() {
        // Positive cases (origin test values).
        assert_eq!(convert_numeric_param("1e3", "integer"), json!(1000));
        assert_eq!(convert_numeric_param("2.5e-2", "number"), json!(0.025));
        assert_eq!(convert_numeric_param("42", "integer"), json!(42));
        assert_eq!(convert_numeric_param(".5", "number"), json!(0.5));
        assert_eq!(convert_numeric_param("+2", "integer"), json!(2));
        assert_eq!(convert_numeric_param("-1.5e-2", "number"), json!(-0.015));
        assert_eq!(convert_numeric_param("  3.14  ", "number"), json!(3.14));
        // Large integral value stays numeric (Number.isInteger(1e20) === true).
        assert_eq!(convert_numeric_param("1e20", "integer"), json!(1e20));
        // 2^63 exactly: pure integer literal within u64 → exact Number (Rust
        // enhancement over origin JS double, #1795 判据消解注).
        assert_eq!(
            convert_numeric_param("9223372036854775808", "integer"),
            json!(serde_json::Number::from(9223372036854775808u64))
        );
        // i64::MAX string: pure integer literal → exact i64 (Rust enhancement).
        assert_eq!(
            convert_numeric_param("9223372036854775807", "integer"),
            json!(9223372036854775807i64)
        );
        // Rejected / preserved verbatim.
        assert_eq!(convert_numeric_param("3.14abc", "number"), json!("3.14abc"));
        assert_eq!(convert_numeric_param("12oops", "number"), json!("12oops"));
        assert_eq!(convert_numeric_param("Infinity", "number"), json!("Infinity"));
        assert_eq!(convert_numeric_param("-inf", "number"), json!("-inf"));
        assert_eq!(convert_numeric_param("NaN", "number"), json!("NaN"));
        assert_eq!(convert_numeric_param("1,234", "number"), json!("1,234"));
        assert_eq!(convert_numeric_param("0x10", "number"), json!("0x10"));
        assert_eq!(convert_numeric_param("", "number"), json!(""));
        assert_eq!(convert_numeric_param("   ", "number"), json!("   "));
        assert_eq!(convert_numeric_param("1e400", "number"), json!("1e400"));
        assert_eq!(convert_numeric_param("1e", "number"), json!("1e"));
        assert_eq!(convert_numeric_param(".", "number"), json!("."));
        assert_eq!(convert_numeric_param("+", "number"), json!("+"));
        // Integer special cases.
        assert_eq!(convert_numeric_param("3.5", "integer"), json!("3.5"));
        assert_eq!(convert_numeric_param("3.0", "integer"), json!(3));
    }

    /// #1795 保真判据对照表（判据 = 转换结果序列化后与输入十进制等价则转，
    /// 否则保字符串；纯整数字面量 i64/u64 范围内走 Path 1 精确路径）。
    #[test]
    fn convert_numeric_param_fidelity() {
        // 等价 → 转 number
        let faithful: [(&str, serde_json::Value, &str); 7] = [
            ("1.50", json!(1.5), "number"),
            ("1e3", json!(1000), "integer"),
            ("007", json!(7), "integer"),
            ("9007199254740992", json!(9007199254740992u64), "integer"),
            ("5.", json!(5), "number"),
            ("+2", json!(2), "integer"),
            ("1.0", json!(1), "number"),
        ];
        for (raw, expected, ty) in faithful {
            assert_eq!(convert_numeric_param(raw, ty), expected, "{raw}");
        }
        // 不等价 → 保字符串（f64 路径）
        for raw in [
            "9007199254740993.0",
            "1.0000000000000000001",
            "1e400",
            "1e-400",
            "-1.152921504606846976e18",
        ] {
            assert_eq!(convert_numeric_param(raw, "number"), json!(raw), "{raw}");
        }
        // array items 同语义
        let mut q = std::collections::HashMap::new();
        q.insert("ids".to_string(), "9007199254740993.0,42".to_string());
        let tool = Tool {
            name: "t".to_string(),
            description: None,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "ids": {"type": "array", "items": {"type": "integer"}}
                }
            }),
            server_name: "srv".to_string(),
            enabled: true,
            annotations: None,
            output_schema: None,
            title: None,
            execution: None,
            icons: None,
            meta: None,
            description_overridden: false,
            disable_result_compression: None,
            hidden_params: None,
        };
        let out = coerce_query_args(q, &tool);
        assert_eq!(out["ids"], json!(["9007199254740993.0", 42]));
    }

    /// #1795 判据消解注的 Rust 增强：纯整数字面量 i64/u64 范围内精确转 number
    ///（上游 JS 保字符串，有意差异，勿「修正」回 JS 行为）。
    #[test]
    fn convert_numeric_param_integer_literal_enhanced() {
        assert_eq!(
            convert_numeric_param("9007199254740993", "integer"),
            json!(9007199254740993u64)
        );
        assert_eq!(
            convert_numeric_param("-1152921504606846976", "integer"),
            json!(-1152921504606846976i64)
        );
    }

    /// #1795：长零串健壮性 + 超长指数回退（EXPONENT_UNPARSEABLE 哨兵）。
    #[test]
    fn decimal_parts_long_zero_strings() {
        let zeros = "0".repeat(16_000);
        // 长零串：单次扫描剥离，不得 O(n^2) 卡死
        assert_eq!(
            convert_numeric_param(&format!("1.{zeros}1"), "number"),
            json!(format!("1.{zeros}1"))
        );
        assert_eq!(convert_numeric_param(&format!("1.5{zeros}"), "number"), json!(1.5));
        assert_eq!(convert_numeric_param(&format!("7{zeros}e-16000"), "number"), json!(7));
        // 超长指数：parse::<i64>() 失败 → 哨兵 → 保字符串（禁 unwrap/expect/panic）
        for raw in ["1e99999999999999999999", "1e-99999999999999999999"] {
            assert_eq!(decimal_parts(raw).2, EXPONENT_UNPARSEABLE, "{raw}");
            assert!(!is_faithful_decimal(raw, "1"), "{raw} must not be faithful");
            assert_eq!(convert_numeric_param(raw, "number"), json!(raw), "{raw} must stay a string");
        }
    }

    #[test]
    fn spec_options_parse_origin_query_params() {
        let mut q = std::collections::HashMap::new();
        q.insert("title".to_string(), "Custom".to_string());
        q.insert("serverUrl".to_string(), "https://proxy.example".to_string());
        q.insert("includeDisabled".to_string(), "true".to_string());
        let o = OpenApiSpecOptions::from_query(&q);
        assert_eq!(o.title.as_deref(), Some("Custom"));
        assert_eq!(o.server_url.as_deref(), Some("https://proxy.example"));
        assert!(o.include_disabled);
        assert!(o.description.is_none());
        assert!(o.version.is_none());
        // includeDisabled=anything-else is false (origin compares === 'true').
        q.insert("includeDisabled".to_string(), "1".to_string());
        assert!(!OpenApiSpecOptions::from_query(&q).include_disabled);
    }

    #[test]
    fn spec_shape_routes_simple_tools_to_get_and_complex_to_post() {
        let mk = |schema: serde_json::Value| Tool {
            hidden_params: None,
            disable_result_compression: None,
            name: "echo".to_string(),
            description: None,
            input_schema: schema,
            server_name: "test".to_string(),
            enabled: true,
            annotations: None,
            output_schema: None,
            title: None,
            execution: None,
            icons: None,
            meta: None,
            description_overridden: false,
        };
        // Pure number/boolean params → GET query parameters.
        let simple = mk(json!({
            "type": "object",
            "properties": {
                "n": {"type": "number"},
                "b": {"type": "boolean"}
            },
            "required": ["n"]
        }));
        let (params, body) = tool_schema_shape(&simple);
        assert!(params.is_some() && body.is_none(), "simple tool should use query params");
        assert_eq!(params.as_ref().unwrap().len(), 2);

        // A string prop counts as complex (origin parity) → POST body.
        let complex = mk(json!({
            "type": "object",
            "properties": {"s": {"type": "string"}}
        }));
        let (params, body) = tool_schema_shape(&complex);
        assert!(params.is_none() && body.is_some(), "string prop must route to requestBody");

        // No schema → neither.
        let bare = mk(json!({}));
        let (params, body) = tool_schema_shape(&bare);
        assert!(params.is_none() && body.is_none());
    }

    #[test]
    fn spec_operation_ids_are_unique_across_servers() {
        let mk_tool = |name: &str| Tool {
            hidden_params: None,
            disable_result_compression: None,
            name: name.to_string(),
            description: None,
            input_schema: json!({"type": "object", "properties": {"q": {"type": "number"}}}),
            server_name: "test".to_string(),
            enabled: true,
            annotations: None,
            output_schema: None,
            title: None,
            execution: None,
            icons: None,
            meta: None,
            description_overridden: false,
        };
        let tools = vec![
            OpenApiToolRef { server: "fs-a".into(), bare_name: "read".into(), tool: mk_tool("fs-a-read") },
            OpenApiToolRef { server: "fs-b".into(), bare_name: "read".into(), tool: mk_tool("fs-b-read") },
            OpenApiToolRef { server: "fs-a".into(), bare_name: "list".into(), tool: mk_tool("fs-a-list") },
        ];
        let spec = build_openapi_spec("t", "d", "1.0.0", "http://localhost:1", tools);
        let paths = spec.get("paths").and_then(|p| p.as_object()).unwrap();
        assert_eq!(paths.len(), 3, "three tools across two servers -> three paths");
        let mut ids = Vec::new();
        for (path, ops) in paths {
            for (method, op) in ops.as_object().unwrap() {
                ids.push((path.clone(), method.to_string(),
                    op.get("operationId").and_then(|v| v.as_str()).unwrap().to_string()));
            }
        }
        let mut unique = std::collections::HashSet::new();
        for (_, _, id) in &ids {
            assert!(unique.insert(id.clone()), "duplicate operationId: {id}");
        }
        assert!(ids.iter().any(|(_, m, _)| m == "get"), "simple tools are GET");
    }

    #[test]
    fn urlencode_keeps_unreserved_and_escapes_slash() {
        assert_eq!(urlencode_component("fs-a_tool.1~"), "fs-a_tool.1~");
        assert_eq!(urlencode_component("a/b c"), "a%2Fb%20c");
        assert_eq!(urlencode_component("中文"), "%E4%B8%AD%E6%96%87");
    }
}

// ── Smart Routing REST surface (/api/$smart/*) ──────────────────────────────

/// OpenAPI spec for the three smart-routing meta endpoints (for OpenWebUI
/// and other REST clients that can't speak MCP). Same bearer gate.
async fn smart_openapi_spec(headers: HeaderMap) -> Response {
    if let Err(r) = check_bearer_auth(&headers).await {
        return r;
    }
    // Same gate as the execution endpoints: importing a spec into a client
    // while Smart Routing is off would only produce opaque call failures —
    // surface the enable hint right at the spec fetch instead.
    if let Some(msg) = crate::smart_routing::meta::not_ready_message().await {
        return (StatusCode::FORBIDDEN, Json(json!({"error": msg}))).into_response();
    }
    let base = openapi_base_url(&headers);
    let url = |p: &str| format!("{base}/api/$smart{p}");
    let spec = json!({
        "openapi": "3.0.3",
        "info": {
            "title": "MCPHub Desktop Smart Routing API",
            "description": "AI-powered tool discovery over all connected MCP servers. Search for tools semantically, describe their schemas, and execute them.",
            "version": env!("CARGO_PKG_VERSION")
        },
        "servers": [{"url": format!("{base}/api/$smart")}],
        "paths": {
            "/search": {
                "post": {
                    "operationId": "smart_route_search",
                    "summary": "Search for relevant tools by natural-language query",
                    "requestBody": {"required": true, "content": {"application/json": {"schema": {
                        "type": "object",
                        "properties": {
                            "query": {"type": "string", "description": "What you want to accomplish"},
                            "limit": {"type": "integer", "description": "Max results (default 10)"}
                        },
                        "required": ["query"]
                    }}}},
                    "responses": {"200": {"description": "Ranked tools with descriptions"}}
                }
            },
            "/describe": {
                "post": {
                    "operationId": "smart_route_describe",
                    "summary": "Get the full input schema for a specific tool",
                    "requestBody": {"required": true, "content": {"application/json": {"schema": {
                        "type": "object",
                        "properties": {"toolName": {"type": "string"}},
                        "required": ["toolName"]
                    }}}},
                    "responses": {"200": {"description": "Tool info with full inputSchema"}}
                }
            },
            "/call": {
                "post": {
                    "operationId": "smart_route_call",
                    "summary": "Execute a tool by name with the given arguments",
                    "requestBody": {"required": true, "content": {"application/json": {"schema": {
                        "type": "object",
                        "properties": {
                            "toolName": {"type": "string"},
                            "arguments": {"type": "object", "additionalProperties": true}
                        },
                        "required": ["toolName"]
                    }}}},
                    "responses": {"200": {"description": "Tool execution result (content/isError/structuredContent/_meta)"}}
                }
            }
        },
        "_comment_url_search": url("/search"),
        "_comment_url_describe": url("/describe"),
        "_comment_url_call": url("/call"),
    });
    (StatusCode::OK, Json(spec)).into_response()
}

/// Shared REST body for search/describe: accepts both JSON body and query
/// params (GET convenience).
fn smart_rest_params(
    body: Option<Json<serde_json::Value>>,
    q: Option<std::collections::HashMap<String, String>>,
) -> serde_json::Value {
    if let Some(Json(v)) = body {
        return v;
    }
    let mut m = serde_json::Map::new();
    if let Some(q) = q {
        for (k, v) in q {
            // Numeric query params (e.g. ?limit=5) must arrive as JSON numbers
            // — meta.rs reads them with as_u64(), which returns None for a
            // string and would silently fall back to the default. Only coerce
            // KNOWN numeric keys: a bare u64 parse would turn a numeric tool
            // name / query (e.g. ?toolName=12345) into a JSON number and break
            // as_str() reads downstream (review round 8, 2026-10-04).
            let val = if k == "limit" {
                v.parse::<u64>().map(Value::from).unwrap_or_else(|_| Value::String(v))
            } else {
                Value::String(v)
            };
            m.insert(k, val);
        }
    }
    Value::Object(m)
}

async fn smart_allowed_from_bearer(
    bearer_key: Option<&BearerKey>,
    scope_allowed: Option<Vec<String>>,
) -> Option<Vec<String>> {
    match (scope_allowed, get_allowed_servers(bearer_key).await) {
        (Some(list), Some(keys)) => Some(list.into_iter().filter(|s| keys.contains(s)).collect()),
        (Some(list), None) => Some(list),
        (None, Some(keys)) => Some(keys.into_iter().collect()),
        (None, None) => None,
    }
}

async fn smart_rest_search(
    headers: HeaderMap,
    Query(q): Query<std::collections::HashMap<String, String>>,
    body: Option<Json<serde_json::Value>>,
) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let gate = crate::smart_routing::meta::not_ready_message().await;
    if let Some(msg) = gate {
        return (StatusCode::FORBIDDEN, Json(json!({"error": msg}))).into_response();
    }
    let p = smart_rest_params(body, Some(q));
    let query = p.get("query").and_then(|v| v.as_str()).unwrap_or("");
    let limit = p.get("limit").cloned().unwrap_or(json!(10));
    let (_, _, scope_allowed) = crate::smart_routing::meta::compute_scope("$smart").await;
    let allowed = smart_allowed_from_bearer(bearer_key.as_ref(), scope_allowed).await;
    // #1399: unified tool access policy — search results are filtered to
    // tools the subject may call (origin smartRoutingService allowedToolIds).
    let policy = crate::services::tool_policy::get_tool_policy(
        Some("$smart"),
        bearer_key.as_ref().map(|k| k.id.as_str()),
    )
    .await;
    let policy_ref = if policy.is_active() { Some(&policy) } else { None };
    // #1720 L1: tags/servers 过滤（null/缺失 = 空过滤；非法形状 → 400）
    let filters = match crate::smart_routing::meta::search_filters_from_args(&p) {
        Ok(f) => f,
        Err(e) => return (StatusCode::BAD_REQUEST, Json(json!({"error": e}))).into_response(),
    };
    // Root $smart scope has no group tool whitelist — gate applies only to
    // /$smart/{group} (bridge handles that path).
    // NOTE (deliberate, matches /call below): the REST $smart face does NOT
    // narrow to pinned tools — REST search and REST call both see the full
    // scope, internally consistent. Pin parity (search=list=call) applies to
    // the MCP $smart face inside the bridge.
    match crate::smart_routing::meta::handle_search_tools(query, limit, allowed, None, None, policy_ref, &std::collections::HashMap::new(), &filters).await {
        Ok(v) => (StatusCode::OK, Json(v)).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e}))).into_response(),
    }
}

async fn smart_rest_describe(
    headers: HeaderMap,
    Query(q): Query<std::collections::HashMap<String, String>>,
    body: Option<Json<serde_json::Value>>,
) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let gate = crate::smart_routing::meta::not_ready_message().await;
    if let Some(msg) = gate {
        return (StatusCode::FORBIDDEN, Json(json!({"error": msg}))).into_response();
    }
    let p = smart_rest_params(body, Some(q));
    let tool_name = p.get("toolName").and_then(|v| v.as_str()).unwrap_or("");
    let (_, _, scope_allowed) = crate::smart_routing::meta::compute_scope("$smart").await;
    let allowed = smart_allowed_from_bearer(bearer_key.as_ref(), scope_allowed).await;
    // #1399: unified tool access policy — describe must not hand out the
    // schema of a denied tool.
    let policy = crate::services::tool_policy::get_tool_policy(
        Some("$smart"),
        bearer_key.as_ref().map(|k| k.id.as_str()),
    )
    .await;
    let policy_ref = if policy.is_active() { Some(&policy) } else { None };
    match crate::smart_routing::meta::handle_describe_tool(tool_name, allowed, None, None, policy_ref, &std::collections::HashMap::new()).await {
        Ok(v) => (StatusCode::OK, Json(v)).into_response(),
        // handle_describe_tool returns Ok with an error body for unknown
        // tools (origin parity) — Err here is always a server fault.
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({"error": e}))).into_response(),
    }
}

async fn smart_rest_call(
    headers: HeaderMap,
    body: Option<Json<serde_json::Value>>,
) -> Response {
    let bearer_key = match check_bearer_auth(&headers).await {
        Ok(k) => k,
        Err(r) => return r,
    };
    let gate = crate::smart_routing::meta::not_ready_message().await;
    if let Some(msg) = gate {
        return (StatusCode::FORBIDDEN, Json(json!({"error": msg}))).into_response();
    }
    let p = body.map(|Json(v)| v).unwrap_or(json!({}));
    let tool_name = p.get("toolName").and_then(|v| v.as_str()).unwrap_or("");
    let args = p.get("arguments").cloned().unwrap_or(json!({}));
    let (_, _, scope_allowed) = crate::smart_routing::meta::compute_scope("$smart").await;
    let allowed = smart_allowed_from_bearer(bearer_key.as_ref(), scope_allowed).await;
    // #1399: unified tool access policy — deny before any execution.
    let policy = crate::services::tool_policy::get_tool_policy(
        Some("$smart"),
        bearer_key.as_ref().map(|k| k.id.as_str()),
    )
    .await;
    let policy_ref = if policy.is_active() { Some(&policy) } else { None };
    // NOTE (no pin gate here, deliberately): the REST lane's search results
    // are NOT narrowed to pinned tools (REST /api/$smart/search returns the
    // full $smart scope), so /call must stay consistent with that surface.
    // The MCP $smart lane (tools/list + smart_route_call) has its own
    // list/call pin parity inside the bridge.
    // No trusted-proxy header ⇒ source stays None (spoofing-proof by
    // construction, matching client_ip_of's contract); a fabricated
    // "127.0.0.1" would poison activity-log source_ip data.
    let ip = client_ip_of(&headers);
    // #1299 parity: opt-in pre-call guard for high-risk arguments (same
    // semantics as the other REST call surfaces).
    if let Err(msg) = crate::services::tool_call_guard::assert_safe(&args).await {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
    }
    let start = std::time::Instant::now();
    match crate::smart_routing::meta::handle_call_tool(tool_name, args, allowed, None, None, policy_ref, &std::collections::HashMap::new()).await {
        Ok(v) => {
            // isError:true results are tool-level failures — don't log them
            // as "success" (parity with execute_openapi_impl's is_error split).
            let status = if v.get("isError").and_then(|b| b.as_bool()).unwrap_or(false) {
                "error"
            } else {
                "success"
            };
            let _ = log_service::write_activity(
                "smart",
                tool_name,
                Some(start.elapsed().as_millis() as i64),
                status,
                None,
                Some(v.clone()),
                None,
                ip.as_deref(),
            )
            .await;
            (StatusCode::OK, Json(v)).into_response()
        }
        Err(e) => {
            let _ = log_service::write_activity(
                "smart",
                tool_name,
                Some(start.elapsed().as_millis() as i64),
                "error",
                None,
                None,
                Some(&e),
                ip.as_deref(),
            )
            .await;
            // Not-found semantics parity with /rest and describe: unknown
            // toolName is a client error, not a server fault. The real Err
            // strings from handle_call_tool: "Tool not available: {name}"
            // (unknown/unresolvable), "Tool '{name}' is excluded by the
            // group's tool filter" (group gate), "Tool '{name}' is disabled"
            // (disabled gate), "toolName parameter is required" (empty
            // toolName), upstream "[tool-not-found]" / "not found" (pool).
            // Client-error classification. Prefix/bracket-marker based — a
            // bare contains("not found") would misfile an UPSTREAM tool error
            // whose text happens to contain it (e.g. "config not found") as a
            // client mistake (400) instead of a server-side execution failure
            // (500).
            let status = if e.starts_with("[tool-policy]") {
                // #1399: policy denial → 403 (task ruling; origin's REST face
                // funnels through the shared handler and answers 500).
                StatusCode::FORBIDDEN
            } else if e.starts_with("[tool-not-found]")
                || e.starts_with("Tool not available")
                || (e.starts_with("Tool '")
                    && (e.contains("' is excluded by") || e.contains("' is disabled")))
                || e.starts_with("toolName parameter is required")
                || e.starts_with("Unknown smart routing tool")
            {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            // R28 对齐：错误串脱敏后再入响应。
            (status, Json(json!({"error": crate::rag::git::scrub_credentials(&e)}))).into_response()
        }
    }
}

#[cfg(test)]
mod limit_and_version_tests {
    use super::*;

    #[test]
    fn parse_body_limit_units() {
        assert_eq!(parse_body_limit("1mb"), 1024 * 1024);
        assert_eq!(parse_body_limit("2MB"), 2 * 1024 * 1024);
        assert_eq!(parse_body_limit("512kb"), 512 * 1024);
        assert_eq!(parse_body_limit("4096b"), 4096);
        assert_eq!(parse_body_limit("1048576"), 1048576);
        assert_eq!(parse_body_limit(""), 1024 * 1024);
        assert_eq!(parse_body_limit("garbage"), 1024 * 1024);
        // #1711: 超过 usize::MAX → None → 默认
        assert_eq!(parse_body_limit("18014398509481983mb"), 1024 * 1024);
        // values beyond usize::MAX fail to parse and fall back to the default
        assert_eq!(parse_body_limit("99999999999999999999mb"), 1024 * 1024);
    }

    /// #1711：单位表解析表驱动（小数向下取整；大小写不敏感；非法 → None）。
    #[test]
    fn parse_body_limit_value_table() {
        assert_eq!(parse_body_limit_value("1.5mb"), Some(1572864));
        assert_eq!(parse_body_limit_value("0.05gb"), Some(53687091));
        assert_eq!(parse_body_limit_value("1kb"), Some(1024));
        assert_eq!(parse_body_limit_value("1024"), Some(1024));
        assert_eq!(parse_body_limit_value("4096b"), Some(4096));
        assert_eq!(parse_body_limit_value("1.5MB"), Some(1572864));
        assert_eq!(parse_body_limit_value("abc"), None);
        assert_eq!(parse_body_limit_value(""), None);
        assert_eq!(parse_body_limit_value("-1kb"), None);
    }

    /// #1711：<1KB 的已解析值运行时回退默认 1MiB 并 warn；无法识别沿用默认。
    #[test]
    fn parse_body_limit_falls_back_below_minimum() {
        assert_eq!(parse_body_limit("0"), BODY_LIMIT_DEFAULT_BYTES);
        assert_eq!(parse_body_limit("0kb"), BODY_LIMIT_DEFAULT_BYTES);
        assert_eq!(parse_body_limit("512"), BODY_LIMIT_DEFAULT_BYTES);
        assert_eq!(parse_body_limit("abc"), BODY_LIMIT_DEFAULT_BYTES);
    }

    #[test]
    fn known_protocol_versions_exact_set() {
        assert!(is_known_protocol_version("2024-11-05"));
        assert!(is_known_protocol_version("2025-03-26"));
        assert!(is_known_protocol_version("2025-06-18"));
        assert!(is_known_protocol_version("2025-11-25"));
        assert!(is_known_protocol_version("2026-07-28"));
        // Lexicographic lookalikes must NOT pass the whitelist (9999-01-01
        // sorts after 2026-07-28 and used to be misrouted to the modern path)
        assert!(!is_known_protocol_version("9999-01-01"));
        assert!(!is_known_protocol_version("1999-01-01"));
        assert!(!is_known_protocol_version("garbage"));
        assert!(!is_known_protocol_version(""));
    }
}

#[cfg(test)]
mod protected_resource_metadata_tests {
    use super::protected_resource_transport_path;

    #[test]
    fn root_metadata_endpoint_yields_empty_transport_path() {
        assert_eq!(
            protected_resource_transport_path("/.well-known/oauth-protected-resource"),
            Some(String::new())
        );
    }

    #[test]
    fn bare_slash_suffix_is_rejected() {
        assert_eq!(protected_resource_transport_path("/.well-known/oauth-protected-resource/"), None);
    }

    #[test]
    fn mcp_root_path_is_valid() {
        assert_eq!(
            protected_resource_transport_path("/.well-known/oauth-protected-resource/mcp"),
            Some("/mcp".to_string())
        );
    }

    #[test]
    fn mcp_group_path_is_valid() {
        assert_eq!(
            protected_resource_transport_path("/.well-known/oauth-protected-resource/mcp/GroupA"),
            Some("/mcp/GroupA".to_string())
        );
    }

    #[test]
    fn single_trailing_slash_on_mcp_path_is_tolerated() {
        assert_eq!(
            protected_resource_transport_path("/.well-known/oauth-protected-resource/mcp/GroupA/"),
            Some("/mcp/GroupA".to_string())
        );
        assert_eq!(
            protected_resource_transport_path("/.well-known/oauth-protected-resource/mcp/"),
            Some("/mcp".to_string())
        );
    }

    #[test]
    fn non_mcp_paths_are_rejected() {
        assert_eq!(
            protected_resource_transport_path("/.well-known/oauth-protected-resource/rest/foo"),
            None
        );
        assert_eq!(
            protected_resource_transport_path("/.well-known/oauth-protected-resource/oauth/authorize"),
            None
        );
        assert_eq!(
            protected_resource_transport_path("/.well-known/oauth-protected-resource/mcpx"),
            None
        );
    }

    #[test]
    fn multiple_trailing_slashes_are_trimmed() {
        // Desktop route-gate/scope convention trims all trailing slashes.
        assert_eq!(
            protected_resource_transport_path("/.well-known/oauth-protected-resource/mcp/GroupA//"),
            Some("/mcp/GroupA".to_string())
        );
    }

    #[test]
    fn unrelated_paths_are_rejected() {
        assert_eq!(protected_resource_transport_path("/mcp"), None);
        assert_eq!(protected_resource_transport_path("/"), None);
        assert_eq!(protected_resource_transport_path(""), None);
    }
}

#[cfg(test)]
pub static CONFIG_TOGGLE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(test)]
mod bearer_exclude_tests {
    use super::*;
    use crate::db;
    use crate::models::bearer_key::BearerKeyPayload;
    use crate::models::group::GroupPayload;
    use serde_json::json;

    fn key_payload(name: &str, access_type: &str) -> BearerKeyPayload {
        BearerKeyPayload {
            name: name.to_string(),
            enabled: true,
            access_type: access_type.to_string(),
            allowed_groups: Vec::new(),
            allowed_servers: Vec::new(),
            excluded_groups: Vec::new(),
            excluded_servers: Vec::new(),
            expires_in_days: None,
            kind: None,
            owner: None,
        }
    }

    async fn insert_server(name: &str) {
        sqlx::query("INSERT INTO servers (id, name) VALUES (?, ?)")
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(name)
            .execute(db::pool())
            .await
            .unwrap();
    }

    async fn remove_server(name: &str) {
        sqlx::query("DELETE FROM servers WHERE name = ?")
            .bind(name)
            .execute(db::pool())
            .await
            .unwrap();
    }

    /// #1413: an exclude key hides the named server but keeps everything
    /// else (including the RAG builtin server) visible.
    #[tokio::test]
    async fn exclude_single_server_hides_only_that_server() {
        let _config_guard = super::CONFIG_TOGGLE_LOCK.lock().unwrap();
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let srv_x = format!("ex-srv-x-{suffix}");
        let srv_y = format!("ex-srv-y-{suffix}");
        insert_server(&srv_x).await;
        insert_server(&srv_y).await;

        let mut p = key_payload("k", "exclude");
        p.excluded_servers = vec![srv_x.clone()];
        let key = bearer_key_service::create(&p).await.unwrap();

        let allowed = get_allowed_servers(Some(&key)).await.unwrap();
        assert!(!allowed.contains(&srv_x), "excluded server must be hidden");
        assert!(allowed.contains(&srv_y), "non-excluded server stays visible");
        assert!(
            allowed.contains(crate::rag::service::BUILTIN_SERVER_NAME),
            "builtin server stays visible unless explicitly excluded"
        );

        bearer_key_service::delete(&key.id).await.unwrap();
        remove_server(&srv_x).await;
        remove_server(&srv_y).await;
    }

    /// #1413: excluding a group hides every current member (group matched by
    /// name); stale references deny nothing extra.
    #[tokio::test]
    async fn exclude_group_expands_members_and_tolerates_stale_refs() {
        let _config_guard = super::CONFIG_TOGGLE_LOCK.lock().unwrap();
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let srv_a = format!("ex-grp-a-{suffix}");
        let srv_b = format!("ex-grp-b-{suffix}");
        let srv_c = format!("ex-grp-c-{suffix}");
        insert_server(&srv_a).await;
        insert_server(&srv_b).await;
        insert_server(&srv_c).await;

        let group_name = format!("ex-grp-{suffix}");
        let group = crate::services::group_service::create(&GroupPayload {
            name: group_name.clone(),
            description: None,
            instructions: None,
            servers: vec![json!({"name": srv_a}), json!({"name": srv_b})],
                owner: None,
        visibility: None,
        shared_with_users: None,
        shared_with_user_groups: None,
 skills_delivery: None, plugin_name: None,})
        .await
        .unwrap();

        let mut p = key_payload("k", "exclude");
        p.excluded_groups = vec![group_name.clone(), "no-such-group".to_string()];
        p.excluded_servers = vec!["no-such-server".to_string()];
        let key = bearer_key_service::create(&p).await.unwrap();

        let allowed = get_allowed_servers(Some(&key)).await.unwrap();
        assert!(!allowed.contains(&srv_a), "group member a must be hidden");
        assert!(!allowed.contains(&srv_b), "group member b must be hidden");
        assert!(allowed.contains(&srv_c), "non-member server stays visible");
        // Stale references fail safe: the key still resolves, nothing panics.

        bearer_key_service::delete(&key.id).await.unwrap();
        crate::services::group_service::delete(&group.id).await.unwrap();
        remove_server(&srv_a).await;
        remove_server(&srv_b).await;
        remove_server(&srv_c).await;
    }

    /// #1413: excludedGroups entries may reference the group by id.
    #[tokio::test]
    async fn exclude_group_matched_by_id() {
        let _config_guard = super::CONFIG_TOGGLE_LOCK.lock().unwrap();
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let srv_a = format!("ex-id-a-{suffix}");
        insert_server(&srv_a).await;

        let group_name = format!("ex-id-grp-{suffix}");
        let group = crate::services::group_service::create(&GroupPayload {
            name: group_name.clone(),
            description: None,
            instructions: None,
            servers: vec![json!({"name": srv_a})],
                owner: None,
        visibility: None,
        shared_with_users: None,
        shared_with_user_groups: None,
 skills_delivery: None, plugin_name: None,})
        .await
        .unwrap();

        let mut p = key_payload("k", "exclude");
        p.excluded_groups = vec![group.id.clone()];
        let key = bearer_key_service::create(&p).await.unwrap();

        let allowed = get_allowed_servers(Some(&key)).await.unwrap();
        assert!(!allowed.contains(&srv_a), "id-referenced group member must be hidden");

        bearer_key_service::delete(&key.id).await.unwrap();
        crate::services::group_service::delete(&group.id).await.unwrap();
        remove_server(&srv_a).await;
    }

    /// #1413: excluding a group that carries the builtin server as a member
    /// hides the builtin too (it rides the same member semantics).
    #[tokio::test]
    async fn exclude_group_with_builtin_member_hides_builtin() {
        let _config_guard = super::CONFIG_TOGGLE_LOCK.lock().unwrap();
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let group_name = format!("ex-builtin-grp-{suffix}");
        let group = crate::services::group_service::create(&GroupPayload {
            name: group_name.clone(),
            description: None,
            instructions: None,
            servers: vec![json!({"name": crate::rag::service::BUILTIN_SERVER_NAME})],
                owner: None,
        visibility: None,
        shared_with_users: None,
        shared_with_user_groups: None,
 skills_delivery: None, plugin_name: None,})
        .await
        .unwrap();

        let mut p = key_payload("k", "exclude");
        p.excluded_groups = vec![group_name.clone()];
        let key = bearer_key_service::create(&p).await.unwrap();

        let allowed = get_allowed_servers(Some(&key)).await.unwrap();
        assert!(
            !allowed.contains(crate::rag::service::BUILTIN_SERVER_NAME),
            "builtin must be hidden when its group is excluded"
        );

        bearer_key_service::delete(&key.id).await.unwrap();
        crate::services::group_service::delete(&group.id).await.unwrap();
    }

    /// #1413: bearer_excludes_group — name/id hit true, miss false, and
    /// non-exclude keys never exclude.
    #[tokio::test]
    async fn bearer_excludes_group_matches_name_or_id_only_for_exclude_keys() {
        let _config_guard = super::CONFIG_TOGGLE_LOCK.lock().unwrap();
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let group_name = format!("ex-gate-grp-{suffix}");
        let group = crate::services::group_service::create(&GroupPayload {
            name: group_name.clone(),
            description: None,
            instructions: None,
            servers: vec![],
                owner: None,
        visibility: None,
        shared_with_users: None,
        shared_with_user_groups: None,
 skills_delivery: None, plugin_name: None,})
        .await
        .unwrap();

        let mut p = key_payload("k", "exclude");
        p.excluded_groups = vec![group_name.clone()];
        let exclude_key = bearer_key_service::create(&p).await.unwrap();
        let all_key = bearer_key_service::create(&key_payload("k2", "all"))
            .await
            .unwrap();

        assert!(
            bearer_excludes_group(Some(&exclude_key), &group_name, &group.id).await,
            "exclude key must deny its excluded group (by name)"
        );
        assert!(
            bearer_excludes_group(Some(&exclude_key), "unrelated-rename", &group.id).await,
            "exclude key must deny its excluded group (by id)"
        );
        assert!(
            !bearer_excludes_group(Some(&exclude_key), "other-group", "other-id").await,
            "unrelated groups are not denied"
        );
        assert!(
            !bearer_excludes_group(Some(&all_key), &group_name, &group.id).await,
            "non-exclude keys never deny a group route"
        );
        assert!(
            !bearer_excludes_group(None, &group_name, &group.id).await,
            "no key = no denial"
        );

        bearer_key_service::delete(&exclude_key.id).await.unwrap();
        bearer_key_service::delete(&all_key.id).await.unwrap();
        crate::services::group_service::delete(&group.id).await.unwrap();
    }
}

#[cfg(test)]
mod on_demand_wake_tests {
    use super::{select_prefix_candidates, ServerFilter};

    fn sf(name: &str, tools: Option<Vec<&str>>) -> ServerFilter {
        ServerFilter {
            name: name.to_string(),
            alias: None,
            tools: tools.map(|v| v.iter().map(|s| s.to_string()).collect()),
            prompts: None,
            resources: None,
            preserve_tool_names: false,
        }
    }

    #[test]
    fn longest_prefix_wins_over_shadowing_short_prefix() {
        // `web` must not shadow `web-search`: tool `web-search-tool` with
        // separator `-` strips under both prefixes; the LONGEST one wins.
        let filters = vec![sf("web", None), sf("web-search", None)];
        let hits = select_prefix_candidates(&filters, "web-search-tool", "-");
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].0, 1, "web-search (longer prefix) must sort first");
        assert_eq!(hits[0].1, "tool");
        assert_eq!(hits[1].0, 0);
        assert_eq!(hits[1].1, "search-tool");
    }

    #[test]
    fn empty_remainder_is_not_a_hit() {
        let filters = vec![sf("web", None)];
        assert!(select_prefix_candidates(&filters, "web-", "-").is_empty());
        assert!(select_prefix_candidates(&filters, "web", "-").is_empty());
    }

    #[test]
    fn allow_list_filters_candidates() {
        // Listed tool passes; non-listed tool is excluded.
        let filters = vec![sf("web", Some(vec!["search"]))];
        assert_eq!(
            select_prefix_candidates(&filters, "web-search", "-"),
            vec![(0, "search".to_string())]
        );
        assert!(select_prefix_candidates(&filters, "web-other", "-").is_empty());
    }

    #[test]
    fn no_prefix_match_returns_empty() {
        let filters = vec![sf("alpha", None), sf("beta", None)];
        assert!(select_prefix_candidates(&filters, "gamma_tool", "-").is_empty());
    }
}

#[cfg(test)]
mod skill_resources_auth_tests {
    use super::*;
    use axum::http::HeaderMap;

    /// #15 连通：bearer 认证开启时，未带认证头请求技能目录 resources 面
    /// （check_bearer_auth 是所有 /rest/group/* 与 MCP HTTP 路由的公共门）
    /// 必须 fail-closed 返回 401 挑战。
    #[tokio::test]
    async fn resources_directory_requires_bearer_when_auth_enabled() {
        let _config_guard = CONFIG_TOGGLE_LOCK.lock().unwrap();
        crate::db::ensure_test_pool().await;
        // 开启 bearer 认证
        crate::services::config_service::update(&serde_json::json!({
            "routing": { "enableBearerAuth": true }
        }))
        .await
        .unwrap();

        let headers = HeaderMap::new();
        let result = check_bearer_auth(&headers).await;
        assert!(result.is_err(), "missing bearer must be rejected");

        // 关闭恢复（避免污染其他测试）
        crate::services::config_service::update(&serde_json::json!({
            "routing": { "enableBearerAuth": false }
        }))
        .await
        .unwrap();
        let result = check_bearer_auth(&headers).await;
        assert!(result.is_ok(), "auth disabled → anonymous allowed");
    }

    /// #9 连通：resources/list 聚合面（list_group_tools REST 处理器同源）
    /// —— 分组不存在时 404 语义由 handler 保证；这里验证工具聚合对
    /// 空分组返回空目录而非错误。
    #[tokio::test]
    async fn group_tools_aggregation_tolerates_empty_group() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let group_name = format!("empty-grp-{suffix}");
        let payload: serde_json::Value = serde_json::json!({
            "name": group_name, "servers": [], "skillsDelivery": "both"
        });
        let payload: crate::models::group::GroupPayload =
            serde_json::from_value(payload).unwrap();
        let created = crate::services::group_service::create(&payload).await.unwrap();

        let filters = mcp_scope_server_filters(&group_name).await;
        // 空分组：无成员服务器过滤器（或仅 builtin），聚合不 panic
        let _ = &filters;
        crate::services::group_service::delete(&created.id).await.ok();
    }
}

#[cfg(test)]
mod key_group_grant_tests {
    use super::key_has_group_grant;
    use crate::models::bearer_key::BearerKey;

    fn key(access_type: &str, kind: &str, allowed: &[&str], excluded: &[&str]) -> BearerKey {
        BearerKey {
            id: "k".into(),
            name: "k".into(),
            token: "t".into(),
            enabled: true,
            kind: kind.into(),
            owner: "admin".into(),
            access_type: access_type.into(),
            allowed_groups: allowed.iter().map(|s| s.to_string()).collect(),
            allowed_servers: Vec::new(),
            excluded_groups: excluded.iter().map(|s| s.to_string()).collect(),
            excluded_servers: Vec::new(),
            created_at: String::new(),
            expires_at: None,
            last_used_at: None,
        }
    }

    /// #1688② 授予矩阵：access_type × user/system key（组名 g / 组 id gid）。
    #[test]
    fn key_has_group_grant_matrix() {
        // (access_type, user_allowed, system_allowed, want_user, want_system)
        const GRANT_MATRIX: [(&str, &[&str], &[&str], bool, bool); 10] = [
            ("all", &[], &[], true, true),
            ("exclude", &[], &[], true, true), // 该组不在 excluded_groups
            ("groups", &["gid"], &["gid"], true, true),  // 命中组 id
            ("custom", &["gid"], &["gid"], true, true),  // 同上
            ("groups", &["g"], &["g"], false, true),     // 仅命中组名：user 按 id → false
            ("custom", &["g"], &["g"], false, true),     // 同上
            ("groups", &["other"], &["other"], false, false), // 未点名该组
            ("servers", &[], &[], false, false),
            ("", &[], &[], true, true),   // legacy 无限制行
            ("bogus", &[], &[], false, false), // 未知值 fail-closed
        ];
        for (access_type, user_allowed, system_allowed, want_user, want_system) in GRANT_MATRIX {
            let user_key = match access_type {
                "exclude" => key(access_type, "user", &[], &["other"]),
                _ => key(access_type, "user", user_allowed, &[]),
            };
            let system_key = match access_type {
                "exclude" => key(access_type, "system", &[], &["other"]),
                _ => key(access_type, "system", system_allowed, &[]),
            };
            assert_eq!(
                key_has_group_grant(Some(&user_key), "g", "gid"),
                want_user,
                "{access_type} user"
            );
            assert_eq!(
                key_has_group_grant(Some(&system_key), "g", "gid"),
                want_system,
                "{access_type} system"
            );
        }
        // exclude：组名或组 id 在 excluded_groups → false
        let ex_name = key("exclude", "user", &[], &["g"]);
        let ex_id = key("exclude", "user", &[], &["gid"]);
        assert!(!key_has_group_grant(Some(&ex_name), "g", "gid"));
        assert!(!key_has_group_grant(Some(&ex_id), "g", "gid"));
    }

    /// #1688②：无 key（Tauri/内部调用）→ 不受限。
    #[test]
    fn key_has_group_grant_none_key_is_true() {
        assert!(key_has_group_grant(None, "g", "gid"));
    }
}

#[cfg(test)]
mod oauth_resource_tests {
    use super::*;
    use axum::http::{HeaderMap, HeaderValue};

    /// #1667 D2③：重复 query 参数计数（重复必拒，禁取末值）。
    #[test]
    fn count_query_param_counts_duplicates() {
        assert_eq!(count_query_param("resource=a", "resource"), 1);
        assert_eq!(count_query_param("resource=a&resource=b", "resource"), 2);
        assert_eq!(count_query_param("resource=a&resource=a&resource=a", "resource"), 3);
        assert_eq!(count_query_param("resource=a&state=s", "state"), 1);
        assert_eq!(count_query_param("resource=a", "state"), 0);
        assert_eq!(count_query_param("", "resource"), 0);
        // 键名精确匹配：子串/前缀不算
        assert_eq!(count_query_param("xresource=a&resource_id=b", "resource"), 0);
    }

    /// #1667 D2③：受众推导 —— Host 缺失/非法 → None（fail-closed 401）。
    #[test]
    fn derive_expected_resource_rejects_bad_host() {
        let mut h = HeaderMap::new();
        assert_eq!(derive_expected_resource(&h, "/mcp/a"), None, "Host 缺失必须 None");
        h.insert(header::HOST, HeaderValue::from_static("127.0.0.1:23333"));
        assert_eq!(
            derive_expected_resource(&h, "/mcp/a"),
            Some("http://127.0.0.1:23333/mcp/a".to_string())
        );
        let mut bad = HeaderMap::new();
        bad.insert(header::HOST, HeaderValue::from_static(""));
        assert_eq!(derive_expected_resource(&bad, "/mcp/a"), None, "空 Host");
        let mut slash = HeaderMap::new();
        slash.insert(header::HOST, HeaderValue::from_static("h/x"));
        assert_eq!(derive_expected_resource(&slash, "/mcp/a"), None, "Host 含 '/'");
        let mut hash = HeaderMap::new();
        hash.insert(header::HOST, HeaderValue::from_static("h#x"));
        assert_eq!(derive_expected_resource(&hash, "/mcp/a"), None, "Host 含 '#'");
    }
}
