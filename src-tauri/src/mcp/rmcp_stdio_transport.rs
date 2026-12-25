//! rmcp-backed stdio transport — replaces the hand-written JSON-RPC framing in
//! `stdio_transport.rs` with the official rmcp client while keeping every
//! desktop-specific behaviour byte-for-byte:
//!
//! - `runtime_env::resolve_command` / `env_overrides` (bundled Node/Python)
//! - merged environment (inherit + runtime overrides + user env, PATH priority)
//! - process-group spawn (Unix) + CREATE_NO_WINDOW (Windows)
//! - stderr drain: download-progress events for npx/uvx, 32KB rolling tail
//!   (§3.9 upstream stderr in handshake errors), 2000-byte line cap
//! - process-tree kill on disconnect (npx/uvx wrapper children)
//! - `serverInfo.version` capture for the update-available check
//!
//! What changes: request framing, pending-request map, initialize handshake
//! and response correlation are delegated to rmcp (`serve_client` +
//! `Peer<RoleClient>`). MRTR `input_required` retry is native
//! (`Peer::call_tool` drives `inputResponses` round-trips).

use std::collections::HashMap;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};

use anyhow::{anyhow, Result};
use async_trait::async_trait;
use rmcp::model::{CallToolRequestParams, RequestMetaObject};
use rmcp::service::{Peer, RoleClient, RunningServiceCancellationToken};use rmcp::transport::child_process::TokioChildProcess;
use serde_json::Value;
use tokio::process::Command;
use std::process::Stdio;

use crate::mcp::client::McpTransport;
use crate::models::server::{Tool, ToolCallResult};
use crate::services::{app_logger, runtime_env};

/// Client handler for the upstream rmcp connection. The hub only makes
/// requests upstream; the one server-initiated request it handles is
/// `elicitation/create`, forwarded to the downstream client when a per-call
/// relay is registered (isolated perSessionClient calls, origin #1370).
/// Without an active relay (shared pool / no call in flight) the request is
/// rejected, mirroring origin's "Elicitation requires an active tool call".
struct BridgeClientHandler {
    /// Per-connection elicitation relay slot (see mcp::elicitation).
    elicitation: crate::mcp::elicitation::ElicitationSlot,
    /// Connection-lifetime URL-mode completion forwarder (survives the call).
    elicitation_notify: crate::mcp::elicitation::ElicitNotifySlot,
    /// T20.10：上游资源更新通知归属的服务器名（on_resource_updated 用）。
    server_name: String,
}

impl BridgeClientHandler {
    /// Slots are created by the OWNING transport and shared here — the
    /// session pool registers relays via the transport's accessors, so the
    /// handler MUST read the same Arcs (separate slots would silently
    /// disable all forwarding).
    fn new(
        elicitation: crate::mcp::elicitation::ElicitationSlot,
        elicitation_notify: crate::mcp::elicitation::ElicitNotifySlot,
        server_name: String,
    ) -> Self {
        Self {
            elicitation,
            elicitation_notify,
            server_name,
        }
    }
}

impl rmcp::ClientHandler for BridgeClientHandler {
    // Advertise form+url elicitation so elicitation-capable upstream servers
    // may ask; per-request gating happens in create_elicitation (relay
    // presence + downstream-declared modes). Deviation from origin: shared
    // connections also advertise — requests there fail with the
    // no-active-call error, which is origin's shared-path behaviour anyway.
    fn get_info(&self) -> rmcp::model::ClientConfig {
        let mut info = rmcp::model::ClientConfig::default();
        info.capabilities.elicitation = Some(
            rmcp::model::ElicitationCapability::new()
                .with_form(rmcp::model::FormElicitationCapability::new())
                .with_url(rmcp::model::UrlElicitationCapability::new()),
        );
        // MCP Apps (origin #1600): declare ui support under BOTH `extensions`
        // (SEP-1724 standard map) and `experimental` (legacy key) — upstream
        // servers that gate app-only tools on client capability then serve
        // them to the bridge, so end clients keep their widgets.
        let mut extensions = rmcp::model::ExtensionCapabilities::new();
        crate::mcp::mcp_apps::insert_ui_extension(&mut extensions);
        info.capabilities.extensions = Some(extensions);
        let mut experimental = rmcp::model::ExperimentalCapabilities::new();
        crate::mcp::mcp_apps::insert_ui_experimental(&mut experimental);
        info.capabilities.experimental = Some(experimental);
        info
    }

    fn create_elicitation(
        &self,
        request: rmcp::model::ElicitRequestParams,
        _context: rmcp::service::RequestContext<RoleClient>,
    ) -> impl std::future::Future<Output = Result<rmcp::model::ElicitResult, rmcp::ErrorData>> + Send + '_ {
        let relay = crate::mcp::elicitation::take_active(&self.elicitation);
        async move {
            match relay {
                None => Err(crate::mcp::elicitation::elicitation_error(
                    crate::mcp::elicitation::NO_ACTIVE_TOOL_CALL_MSG,
                )),
                Some(relay) => relay.forward(request).await,
            }
        }
    }

    /// T20.10（origin #1965）：上游 `notifications/resources/updated` 接收 →
    /// subscription_hub（复用既有下游扇出：legacy registry + subscriptions/listen）。
    fn on_resource_updated(
        &self,
        params: rmcp::model::ResourceUpdatedNotificationParam,
        _context: rmcp::service::NotificationContext<RoleClient>,
    ) -> impl std::future::Future<Output = ()> + Send + '_ {
        let server = self.server_name.clone();
        let uri = params.uri.to_string();
        async move {
            crate::services::resource_subscription_forward::handle_upstream_resource_updated(
                &server, &uri,
            )
            .await;
        }
    }

    fn on_custom_notification(
        &self,
        notification: rmcp::model::CustomNotification,
        _context: rmcp::service::NotificationContext<RoleClient>,
    ) -> impl std::future::Future<Output = ()> + Send + '_ {
        let relay = crate::mcp::elicitation::take_active(&self.elicitation);
        // Connection-lifetime fallback: URL-mode completions commonly arrive
        // AFTER the tool call returned (the user is still on the auth page) —
        // origin installs its completion handler for the client's lifetime,
        // so mirror that instead of dropping outside the per-call window.
        let lifetime_notify = relay
            .as_ref()
            .and_then(|r| r.notify_fn())
            .or_else(|| {
                self.elicitation_notify
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
            });
        async move {
            if notification.method == "notifications/elicitation/complete" {
                match lifetime_notify {
                    Some(notify) => notify(notification.params),
                    None => log::debug!(
                        "[{}] dropping notifications/elicitation/complete (no downstream owner)",
                        "rmcp-stdio"
                    ),
                }
            }
        }
    }
}

/// Downstream-driven MRTR retry fields (hub wire convention: inside `_meta`).
/// Mirrors rmcp_http_transport::downstream_mrtr_retry.
fn downstream_mrtr_retry(
    meta: &Value,
) -> Option<(std::collections::BTreeMap<String, Value>, Option<String>)> {
    let obj = meta.as_object()?;
    let ir = obj
        .get("io.modelcontextprotocol/inputResponses")
        .or_else(|| obj.get("inputResponses"))?;
    let rs = obj
        .get("io.modelcontextprotocol/requestState")
        .or_else(|| obj.get("requestState"))
        .and_then(|v| v.as_str().map(|s| s.to_string()));
    ir.as_object().map(|m| {
        (
            m.iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect::<std::collections::BTreeMap<String, Value>>(),
            rs,
        )
    })
}

fn request_meta_from_value(meta: Option<Value>) -> Option<RequestMetaObject> {
    meta.and_then(|m| serde_json::from_value(m).ok())
}

pub struct RmcpStdioTransport {
    server_name: String,
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    peer: Option<Peer<RoleClient>>,
    cancel_token: Option<RunningServiceCancellationToken>,
    /// 关闭通知出口（#1806）：child 自退出 / 主动 cancel 都会让 connect 时
    /// spawn 的 watcher 里 `waiting()` 返回，此处 send(()) 通知 on_demand。
    closed_tx: tokio::sync::watch::Sender<()>,
    /// Per-connection elicitation relay slot (origin #1370).
    elicitation_slot: crate::mcp::elicitation::ElicitationSlot,
    elicitation_notify_slot: crate::mcp::elicitation::ElicitNotifySlot,
    pid: Mutex<Option<u32>>,
    connected: std::sync::atomic::AtomicBool,
    /// Rolling stderr tail (~32KB) so handshake failures include the upstream
    /// stderr (mirrors origin #1015 behaviour of StdioTransport).
    stderr_tail: Arc<Mutex<String>>,
    server_version: Option<String>,
    protocol_version: Option<String>,
    intentional_disconnect: Arc<AtomicBool>,
    /// Bumped on every connect so an old drain task (pipe closing late after
    /// an intentional kill + reconnect reset) can tell it is stale and skip
    /// the "child stderr closed" warn.
    drain_generation: Arc<AtomicU64>,
    /// Upstream-advertised TTL from the most recent list_tools fetch
    /// (only positive single-page TTLs recorded — origin #1277 freshness).
    last_list_ttl: std::sync::Mutex<Option<u64>>,
}

impl RmcpStdioTransport {
    pub fn new(server_name: impl Into<String>, command: String, args: Vec<String>, env: HashMap<String, String>) -> Self {
        Self {
            server_name: server_name.into(),
            command,
            args,
            env,
            peer: None,
            cancel_token: None,
            closed_tx: {
                let (closed_tx, _) = tokio::sync::watch::channel(());
                closed_tx
            },
            elicitation_slot: crate::mcp::elicitation::new_slot(),
            elicitation_notify_slot: crate::mcp::elicitation::new_notify_slot(),
            pid: Mutex::new(None),
            connected: std::sync::atomic::AtomicBool::new(false),
            stderr_tail: Arc::new(Mutex::new(String::new())),
            server_version: None,
            protocol_version: None,
            intentional_disconnect: Arc::new(AtomicBool::new(false)),
            drain_generation: Arc::new(AtomicU64::new(0)),
            last_list_ttl: std::sync::Mutex::new(None),
        }
    }

    /// Drain stderr with the same behaviour as StdioTransport: log lines,
    /// accumulate the tail, emit throttled download-progress events for
    /// npx/uvx. Runs until the pipe closes.
    fn spawn_stderr_drain(
        &self,
        stderr: tokio::process::ChildStderr,
        is_pkg_mgr: bool,
    ) {
        let server_name = self.server_name.clone();
        let stderr_tail = self.stderr_tail.clone();
        let intentional = self.intentional_disconnect.clone();
        let generation = self.drain_generation.clone();
        let my_gen = generation.load(Ordering::SeqCst);
        tokio::spawn(async move {
            let mut last_emit: Option<std::time::Instant> = None;
            let mut last_pct: Option<u8> = None;
            let mut last_msg = String::new();
            // 坏行不中断：read_until 聚积原始字节、整行 lossy 解码（#1692）。
            drain_stderr_loop(
                tokio::io::BufReader::new(stderr),
                |line: &str| {
                let shown = truncate_display(line, 2000);
                log::info!("[{}] stderr: {}", server_name, shown);
                // #1821/#1876：stderr 行显式归属所属服务器 + 唯一运行中工具
                // （并发多工具运行时不标注，宁缺勿猜）。
                let running_tool = crate::services::app_logger::sole_running_tool(&server_name);
                crate::services::app_logger::log_to_db_ctx(
                    "info",
                    &format!("[stderr] {}", shown),
                    Some(&server_name),
                    running_tool.as_deref(),
                );
                {
                    let mut tail = stderr_tail.lock().unwrap_or_else(|p| p.into_inner());
                    tail.push_str(line);
                    tail.push('\n');
                    const CAP: usize = 32_768;
                    if tail.len() > CAP {
                        // Byte-offset truncation: advance to the next char
                        // boundary so drain() never panics on multi-byte UTF-8
                        // (a panic here would poison the mutex and break all
                        // future reconnections for this server).
                        let mut start = tail.len() - CAP;
                        while start < tail.len() && !tail.is_char_boundary(start) {
                            start += 1;
                        }
                        tail.drain(..start);
                    }
                }
                if is_pkg_mgr && super::stdio_transport::looks_like_download_progress(line) {
                    let pct = super::stdio_transport::parse_progress_pct(line);
                    let now = std::time::Instant::now();
                    let time_ok = last_emit
                        .map(|t| now.duration_since(t) >= std::time::Duration::from_millis(300))
                        .unwrap_or(true);
                    let pct_changed = pct != last_pct;
                    let msg_changed = line != last_msg;
                    if pct_changed || (pct.is_none() && time_ok && msg_changed) {
                        last_emit = Some(now);
                        last_pct = pct;
                        last_msg = line.to_string();
                        crate::mcp::progress::emit_install_progress(&crate::mcp::progress::ServerInstallProgress {
                            server: server_name.clone(),
                            phase: "downloading".to_string(),
                            progress: pct,
                            message: Some(line.to_string()),
                        });
                    }
                }
                },
            )
            .await;
            // Suppress the warn for an intentional kill (flag set before the
            // tree is killed) or a stale drain (a reconnect already bumped the
            // generation — the fresh process owns the diagnostics now).
            if !intentional.load(Ordering::SeqCst) && generation.load(Ordering::SeqCst) == my_gen {
                crate::services::app_logger::log_to_db_ctx(
                    "warn",
                    &format!("[{}] child stderr closed (process exited?)", server_name),
                    Some(&server_name),
                    None,
                );
            }
        });
    }
}

/// 展示截断（纯函数）。参数名是 `max_bytes` 不是 `max_chars`——现实现判的是
/// `line.len() > 2000`（字节数），本卡沿用该字节口径。禁 byte 硬切
/// （`&line[..n]` 在非边界处 panic）——必须 `is_char_boundary` 推进。
fn truncate_display(line: &str, max_bytes: usize) -> &str {
    if line.len() <= max_bytes {
        return line;
    }
    let mut end = max_bytes;
    while !line.is_char_boundary(end) {
        end += 1;
    }
    &line[..end]
}

/// 逐行读取 stderr：read_until(b'\n') 聚积原始字节，整行 from_utf8_lossy 解码。
/// 非法 UTF-8 → U+FFFD 替换（不中断循环）；IO 错误 → 记日志退出（不 panic）。
pub(crate) async fn drain_stderr_loop<R, F>(mut reader: R, mut on_line: F)
where
    R: tokio::io::AsyncBufRead + Unpin,
    F: FnMut(&str),
{
    use tokio::io::AsyncBufReadExt;
    let mut buf: Vec<u8> = Vec::new();
    loop {
        buf.clear();
        match reader.read_until(b'\n', &mut buf).await {
            Ok(0) => break, // EOF
            Ok(_) => {
                let line = String::from_utf8_lossy(&buf);
                let line = line.trim_end_matches('\n').trim_end_matches('\r');
                on_line(line);
            }
            Err(e) => {
                log::warn!("[stdio] stderr read error, drain stopped: {e}");
                break;
            }
        }
    }
}

#[async_trait]
impl McpTransport for RmcpStdioTransport {
    async fn connect(&mut self) -> Result<()> {
        let connect_start = std::time::Instant::now();
        // Fresh tail per connect: the previous process's drain task may still
        // be flushing buffered lines into the shared Arc — swapping in a new
        // Arc keeps this connection's tail (and handshake-failure error)
        // free of stale lines (also makes a reused-instance reconnect sane).
        *self.stderr_tail.lock().unwrap_or_else(|p| p.into_inner()) = String::new();
        // Swap in a fresh Arc so a still-flushing previous drain task cannot
        // interleave stale lines into this connection's tail.
        self.stderr_tail = Arc::new(Mutex::new(String::new()));
        // A prior disconnect() on this instance must not suppress this
        // connection's crash diagnostics. Bump the drain generation so a
        // still-draining previous task (pipe closing late) knows it is stale.
        self.intentional_disconnect.store(false, Ordering::SeqCst);
        self.drain_generation.fetch_add(1, Ordering::SeqCst);

        // Resolve command to bundled binary if available (node, npx, uv, uvx, python…)
        let (resolved_cmd, resolved_args) = runtime_env::resolve_command(&self.command, &self.args);
        let resolve_msg = format!(
            "[{}] Command resolved: '{}' -> '{}', args: {:?}",
            self.server_name, self.command, resolved_cmd, resolved_args
        );
        log::info!("{}", resolve_msg);
        app_logger::log_to_db("info", &resolve_msg);

        // Merged environment: parent process + runtime overrides + user env.
        // PATH: user PATH is PREPENDED (user entries win) so users can pin a
        // specific node/python ahead of the bundled runtimes; resolve_command
        // already short-circuits to the bundled binary for known commands,
        // so this only affects PATH-only lookups (e.g. bare `npx` with no
        // bundled runtime installed).
        let mut merged_env: HashMap<String, String> = std::env::vars().collect();
        for (k, v) in runtime_env::env_overrides(&self.command, &self.server_name) {
            merged_env.insert(k, v);
        }
        for (k, v) in &self.env {
            if k.to_ascii_uppercase() == "PATH" {
                if let Some(existing) = merged_env.get("PATH") {
                    // Windows PATH separator is ';' — mirror resolve_in_path's
                    // platform handling (a hardcoded ':' fuses both sides into
                    // one bogus entry and breaks command resolution).
                    #[cfg(windows)]
                    let sep = ";";
                    #[cfg(not(windows))]
                    let sep = ":";
                    merged_env.insert(k.clone(), format!("{v}{sep}{existing}", v = v, sep = sep, existing = existing));
                } else {
                    merged_env.insert(k.clone(), v.clone());
                }
            } else {
                merged_env.insert(k.clone(), v.clone());
            }
        }

        // Resolve to a full path via the merged PATH.
        let final_cmd = if resolved_cmd.contains('/') || resolved_cmd.contains('\\') {
            resolved_cmd.clone()
        } else {
            match super::stdio_transport::resolve_in_path(
                &resolved_cmd,
                merged_env.get("PATH").map(|s| s.as_str()).unwrap_or(""),
            ) {
                Some(full_path) => full_path,
                None => resolved_cmd.clone(),
            }
        };
        log::info!(
            "[{}] Spawning process: {} {} (original: {} {})",
            self.server_name, final_cmd, resolved_args.join(" "), self.command, self.args.join(" ")
        );

        let mut cmd = Command::new(&final_cmd);
        cmd.args(&resolved_args)
            .envs(&merged_env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        {
            // tokio::process::Command 提供 Windows 原生 creation_flags（无需 std CommandExt）
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        #[cfg(unix)]
        {
            cmd.process_group(0);
        }
        if let Ok(cwd) = std::env::current_dir() {
            cmd.current_dir(cwd);
        }

        let is_pkg_mgr = self.command == "npx" || self.command == "uvx";
        // ⚠️ 必须在 builder 上声明 stderr(Stdio::piped())：rmcp 的
        // TokioChildProcessBuilder::spawn 会无条件用 builder 自己的 stdio
        // 配置覆盖 Command 的设置（child_process.rs:150-157），builder 默认
        // stderr=inherit —— 若只在 Command 上 piped，stderr 捕获为 None，
        // 下载进度事件 / 32KB stderr_tail / 日志截断全部静默失效。
        let (child_transport, stderr) =
            TokioChildProcess::builder(cmd).stderr(Stdio::piped()).spawn().map_err(|e| {
                let msg = format!(
                    "[{}] Failed to spawn process: {}\n  command: {}\n  args: {:?}",
                    self.server_name, e, resolved_cmd, resolved_args
                );
                log::error!("{}", msg);
                app_logger::log_to_db("error", &msg);
                anyhow!(msg)
            })?;
        let pid = child_transport.id().unwrap_or(0);
        *self.pid.lock().unwrap() = Some(pid);
        app_logger::log_to_db(
            "info",
            &format!("[{}] Process spawned (pid={}) in {:.1}s", self.server_name, pid, connect_start.elapsed().as_secs_f64()),
        );

        if let Some(stderr) = stderr {
            self.spawn_stderr_drain(stderr, is_pkg_mgr);
        }

        // rmcp runs the initialize handshake inside `serve_client`.
        let service = rmcp::service::serve_client(
            BridgeClientHandler::new(self.elicitation_slot.clone(), self.elicitation_notify_slot.clone(), self.server_name.clone()),
            child_transport,
        )
            .await
            .map_err(|e| {
                let elapsed = connect_start.elapsed();
                let msg = format!(
                    "[{}] MCP initialize handshake failed after {:.1}s: {}",
                    self.server_name,
                    elapsed.as_secs_f64(),
                    e
                );
                log::error!("{}", msg);
                app_logger::log_to_db("error", &msg);
                // Kill the process tree BEFORE clearing the pid: handshake
                // failure ≠ process exit (invalid initialize response /
                // version mismatch leave the child running), and once the pid
                // is cleared the pool's error-path disconnect becomes a no-op
                // (pid.filter(>0)) — npx/uvx grandchildren would orphan.
                let pid_now = *self.pid.lock().unwrap();
                if let Some(pid) = pid_now.filter(|p| *p > 0) {
                    super::stdio_transport::kill_process_tree(pid);
                }
                *self.pid.lock().unwrap() = None;
                let tail = self.stderr_tail.lock().unwrap_or_else(|p| p.into_inner()).trim_end().to_string();
                if !tail.is_empty() {
                    anyhow!("{}\n--- upstream stderr ---\n{}", msg, tail)
                } else {
                    anyhow!(msg)
                }
            })?;

        // Capture server-reported version for the update-available check.
        // Empty version string → None so the update check doesn't treat
        // "unknown" as a real recorded version.
        if let Some(info) = service.peer_info() {
            self.server_version = info
                .server_info
                .as_ref()
                .map(|i| i.version.clone())
                .filter(|v| !v.is_empty());
            self.protocol_version = Some(info.protocol_version.to_string());
        }

        // #1806: keep only the Peer + cancel token; the RunningService itself
        // is consumed by a watcher task whose `waiting()` resolves when the
        // child exits on its own (stdio EOF → transport closed) or the token
        // is cancelled — either way the close notification fires.
        let peer = service.peer().clone();
        let cancel = service.cancellation_token();
        let closed = self.closed_tx.clone();
        tokio::spawn(async move {
            let _reason = service.waiting().await;
            let _ = closed.send(());
        });
        self.peer = Some(peer);
        self.cancel_token = Some(cancel);
        self.connected
            .store(true, std::sync::atomic::Ordering::SeqCst);
        app_logger::log_to_db(
            "info",
            &format!(
                "[{}] Connected | total={:.1}s (rmcp stdio)",
                self.server_name,
                connect_start.elapsed().as_secs_f64()
            ),
        );
        Ok(())
    }

    async fn disconnect(&mut self) -> Result<()> {
        // Drop the connection-lifetime elicitation completion forwarder —
        // the downstream owner is gone with the connection.
        if let Ok(mut g) = self.elicitation_notify_slot.lock() {
            *g = None;
        }
        self.connected
            .store(false, std::sync::atomic::Ordering::SeqCst);
        self.intentional_disconnect.store(true, Ordering::SeqCst);
        // Kill the process tree first (npx/uvx wrapper children survive plain
        // kill-on-drop), then cancel the rmcp worker.
        let pid = *self.pid.lock().unwrap();
        if let Some(pid) = pid.filter(|p| *p > 0) {
            app_logger::log_to_db(
                "info",
                &format!("[{}] Killing process tree (pid={})...", self.server_name, pid),
            );
            super::stdio_transport::kill_process_tree_async(pid).await;
        }
        if let Some(token) = self.cancel_token.take() {
            // Bounded-wait semantics moved to the watcher task's `waiting()`;
            // cancel itself is synchronous (consumes the token).
            token.cancel();
        }
        self.peer = None;
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        *self.pid.lock().unwrap() = None;
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.connected
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Post-rmcp migration, `is_connected()` only flips on explicit
    /// connect/disconnect — a dead child process / dropped stream never
    /// lowered the flag, which left every eviction/rebuild consumer
    /// (session_pool / on_demand run_call, mcp_manager session_rebuild's
    /// `!s.connected` filter) dead code for rmcp transports. Connection-
    /// class call errors mark the transport disconnected so those existing
    /// paths go live again.

    fn server_version(&self) -> Option<String> {
        self.server_version.clone()
    }

    fn protocol_version(&self) -> Option<String> {
        self.protocol_version.clone()
    }

    async fn list_tools(&self) -> Result<Vec<Tool>> {
        let peer = self
            .peer
            .as_ref()
            .ok_or_else(|| anyhow!("[{}] not connected", self.server_name))?;
        // Follow pagination cursors so servers using a small page size are not
        // silently truncated to their first page. Guarded: a buggy/malicious
        // server may echo the same cursor forever (or never return None) —
        // cap pages and break on cursor repetition instead of looping
        // unboundedly (on_demand's connect path has no outer timeout).
        let mut all = Vec::new();
        let mut cursor: Option<String> = None;
        let mut seen_cursors = std::collections::HashSet::new();
        let mut last_ttl: Option<u64> = None;
        let mut was_paged = false;
        for _ in 0..100 {
            let params = cursor
                .clone()
                .map(|c| rmcp::model::PaginatedRequestParams::default().with_cursor(Some(c)));
            let result = match peer.list_tools(params).await {
                Ok(r) => r,
                Err(e) => {
                    self.mark_conn_loss(&e);
                    return Err(anyhow!("tools/list failed: {e}"));
                }
            };
            // Freshness only from a positive TTL on the final (non-paged) result.
            if !was_paged {
                last_ttl = result.ttl_ms.filter(|t| *t > 0).map(|t| t as u64);
            }
            all.extend(result.tools);
            match result.next_cursor {
                Some(next) if seen_cursors.insert(next.clone()) => {
                    cursor = Some(next);
                    // Paged lists carry no freshness (origin #1277) — the
                    // flag, not a None-then-overwrite, keeps a ttl-bearing
                    // FINAL page from restoring freshness after the fact.
                    last_ttl = None;
                    was_paged = true;
                }
                // None (done) or repeated/absent-progress cursor — stop.
                _ => break,
            }
        }
        *self.last_list_ttl.lock().unwrap() = last_ttl;
        Ok(all
            .into_iter()
            .map(|t| Tool {
                hidden_params: None,
            disable_result_compression: None,
                name: t.name.to_string(),
                description: t.description.map(|d| d.to_string()),
                input_schema: Value::Object(t.input_schema.as_ref().clone()),
                server_name: self.server_name.clone(),
                enabled: true,
                annotations: t
                    .annotations
                    .as_ref()
                    .and_then(|a| serde_json::to_value(a).ok())
                    .filter(|v| !v.is_null()),
                output_schema: t
                    .output_schema
                    .as_ref()
                    .map(|s| Value::Object(s.as_ref().clone()))
                    .filter(|v| !v.is_null()),
                title: t.title.clone().filter(|s| !s.is_empty()),
                // rmcp 3.4.1 Tool has no execution field (added in a later SDK)
                execution: None,
                icons: t
                    .icons
                    .as_ref()
                    .and_then(|i| serde_json::to_value(i).ok())
                    .filter(|v| !v.is_null()),
                meta: t
                    .meta
                    .as_ref()
                    .and_then(|m| serde_json::to_value(m).ok())
                    .filter(|v| !v.is_null()),
                description_overridden: false,
            })
            .collect())
    }

    async fn list_tools_with_ttl(&self) -> Result<(Vec<Tool>, Option<u64>)> {
        let tools = self.list_tools().await?;
        let ttl = *self.last_list_ttl.lock().unwrap();
        Ok((tools, ttl))
    }

    async fn call_tool_with_meta(
        &self,
        name: &str,
        arguments: Value,
        request_meta: Option<Value>,
    ) -> Result<ToolCallResult> {
        let peer = self
            .peer
            .as_ref()
            .ok_or_else(|| anyhow!("[{}] not connected", self.server_name))?;
        let mut params = CallToolRequestParams::new(name.to_string());
        params.arguments = Some(
            arguments
                .as_object()
                .cloned()
                .unwrap_or_default(),
        );
        // Downstream-driven MRTR retry: inputResponses/requestState travel in
        // _meta on the hub wire but rmcp servers read the typed params fields —
        // lift them out (mirrors rmcp_http_transport).
        let mut meta_for_wire = request_meta.clone();
        if let Some(meta) = &request_meta {
            if let Some((input_responses, request_state)) = downstream_mrtr_retry(meta) {
                params.input_responses = Some(input_responses);
                params.request_state = request_state;
                if let Some(obj) = meta_for_wire.as_mut().and_then(|v| v.as_object_mut()) {
                    // Remove both spellings: the helper accepts the bare
                    // fallbacks too — leaving them on the wire would make an
                    // upstream rmcp server see the retry payload twice.
                    obj.remove("io.modelcontextprotocol/inputResponses");
                    obj.remove("io.modelcontextprotocol/requestState");
                    obj.remove("inputResponses");
                    obj.remove("requestState");
                }
            }
        }
        params.meta = request_meta_from_value(meta_for_wire);
        // Use call_tool_once + explicit response mapping (mirrors the HTTP
        // transport contract): Peer::call_tool hard-errors on
        // CallToolResponse::Task (service/client.rs UnexpectedResponse), but a
        // 2026 upstream MAY answer a plain tools/call with a task
        // (SEP-2663 server's choice) — poll it to terminal like HTTP does.
        let response = peer
            .call_tool_once(params)
            .await
            .map_err(|e| {
                self.mark_conn_loss(&e);
                anyhow!("tools/call failed: {}", e)
            })?;
        // 既有响应映射（#1669 抽取：与 HTTP 传输同款契约，逐字搬移）
        self.map_call_response_once(response).await
    }

    /// #1669 (D7): drive the input_required fulfillment loop on top of the
    /// existing call/poll pipeline (isolated legacy-downstream calls only).
    async fn call_tool_with_input_fulfillment(
        &self,
        name: &str,
        arguments: Value,
        relay: crate::mcp::elicitation::ElicitationRelay,
    ) -> Result<ToolCallResult> {
        // 与既有 call_tool_with_meta 逐字同款构造
        let mut params = CallToolRequestParams::new(name.to_string());
        params.arguments = Some(arguments.as_object().cloned().unwrap_or_default());
        let host = StdioFulfillmentHost { transport: self };
        crate::mcp::input_fulfillment::drive_call_with_input_fulfillment(
            &host,
            params,
            &relay,
            &crate::mcp::input_fulfillment::FulfillmentLimits::default(),
        )
        .await
        .map_err(|e| anyhow!("{e}"))
    }

    async fn read_resource(&self, uri: &str) -> Result<Vec<rmcp::model::ResourceContents>> {
        let peer = self
            .peer
            .as_ref()
            .ok_or_else(|| anyhow!("[{}] not connected", self.server_name))?;
        let params = rmcp::model::ReadResourceRequestParams::new(uri);
        let result = peer
            .read_resource(params)
            .await
            .map_err(|e| {
                self.mark_conn_loss(&e);
                anyhow!("resources/read failed: {}", e)
            })?;
        Ok(result.contents)
    }

    async fn list_resources(&self) -> Result<Vec<rmcp::model::Resource>> {
        let peer = self
            .peer
            .as_ref()
            .ok_or_else(|| anyhow!("[{}] not connected", self.server_name))?;
        let result = peer
            .list_resources(None)
            .await
            .map_err(|e| anyhow!("resources/list failed: {}", e))?;
        Ok(result.resources)
    }

    async fn list_prompts(&self) -> Result<Vec<rmcp::model::Prompt>> {
        let peer = self
            .peer
            .as_ref()
            .ok_or_else(|| anyhow!("[{}] not connected", self.server_name))?;
        let result = peer
            .list_prompts(None)
            .await
            .map_err(|e| anyhow!("prompts/list failed: {}", e))?;
        Ok(result.prompts)
    }

    async fn get_prompt(
        &self,
        name: &str,
        arguments: Value,
    ) -> Result<rmcp::model::GetPromptResult> {
        let peer = self
            .peer
            .as_ref()
            .ok_or_else(|| anyhow!("[{}] not connected", self.server_name))?;
        let mut params = rmcp::model::GetPromptRequestParams::new(name);
        if let Some(obj) = arguments.as_object() {
            params = params.with_arguments(obj.clone());
        }
        let result = peer
            .get_prompt(params)
            .await
            .map_err(|e| {
                self.mark_conn_loss(&e);
                anyhow!("prompts/get failed: {}", e)
            })?;
        Ok(result)
    }

    fn elicitation_slot(&self) -> Option<crate::mcp::elicitation::ElicitationSlot> {
        Some(self.elicitation_slot.clone())
    }

    fn elicitation_notify_slot(&self) -> Option<crate::mcp::elicitation::ElicitNotifySlot> {
        Some(self.elicitation_notify_slot.clone())
    }

    fn closed_notified(&self) -> Option<tokio::sync::watch::Receiver<()>> {
        Some(self.closed_tx.subscribe())
    }
}
/// #1669：把 input_fulfillment 的三个钩子接到既有调用/轮询上（不含任何轮询实现）。
struct StdioFulfillmentHost<'a> {
    transport: &'a RmcpStdioTransport,
}

#[async_trait::async_trait]
impl crate::mcp::input_fulfillment::FulfillmentHost for StdioFulfillmentHost<'_> {
    async fn call_with_existing_pipeline(
        &self,
        params: rmcp::model::CallToolRequestParams,
    ) -> Result<ToolCallResult, String> {
        let peer = self
            .transport
            .peer
            .as_ref()
            .ok_or_else(|| format!("[{}] not connected", self.transport.server_name))?;
        let response = peer
            .call_tool_once(params)
            .await
            .map_err(|e| {
                self.transport.mark_conn_loss(&e);
                e.to_string()
            })?;
        // 既有映射（含 Task → poll_task_to_terminal、InputRequired → raw_meta 上抛）
        self.transport.map_call_response_once(response).await.map_err(|e| e.to_string())
    }

    async fn poll_existing_task(
        &self,
        task_id: &str,
        poll_interval_ms: u64,
    ) -> Result<ToolCallResult, String> {
        self.transport
            .poll_task_to_terminal(task_id.to_string(), poll_interval_ms)
            .await
            .map_err(|e| e.to_string())
    }

    async fn update_task(
        &self,
        params: rmcp::model::UpdateTaskParams,
    ) -> Result<(), rmcp::ServiceError> {
        let peer = self
            .transport
            .peer
            .as_ref()
            .ok_or(rmcp::ServiceError::TransportClosed)?;
        peer.update_task(params).await
    }
}
impl RmcpStdioTransport {
    /// Map a single `call_tool_once` response to a `ToolCallResult`
    /// (extracted verbatim from the former inline match in
    /// `call_tool_with_meta`; mirrors the HTTP transport contract):
    /// - `Task` -> poll to terminal via tasks/get
    /// - `InputRequired` -> raw_meta carries resultType/inputRequests so the
    ///   fulfillment layer / dispatcher can promote them
    /// - `Complete` -> plain mapping
    async fn map_call_response_once(&self, response: rmcp::model::CallToolResponse) -> Result<ToolCallResult> {
        match response {
            rmcp::model::CallToolResponse::Complete(r) => {
                let structured_content = r.structured_content.clone().filter(|v| !v.is_null());
                Ok(ToolCallResult {
                    content: r
                        .content
                        .iter()
                        .filter_map(|c| serde_json::to_value(c).ok())
                        .collect(),
                    is_error: r.is_error.unwrap_or(false),
                    structured_content,
                    raw_meta: r.meta.as_ref().and_then(|m| serde_json::to_value(m).ok()),
                })
            }
            rmcp::model::CallToolResponse::InputRequired(ir) => {
                let mut raw = serde_json::to_value(&ir).unwrap_or(Value::Object(Default::default()));
                if let Some(obj) = raw.as_object_mut() {
                    obj.insert(
                        "io.modelcontextprotocol/resultType".to_string(),
                        Value::String("input_required".into()),
                    );
                }
                Ok(ToolCallResult {
                    content: vec![serde_json::json!({"type":"text","text":"task requires input"})],
                    is_error: false,
                    structured_content: None,
                    raw_meta: Some(raw),
                })
            }
            rmcp::model::CallToolResponse::Task(create) => {
                // Upstream-supplied interval is clamped: 200ms floor (poll
                // storm) / 30s cap (a hostile huge value would blow the
                // 10min deadline in one sleep).
                let poll_interval =
                    create.task.poll_interval_ms.unwrap_or(1000).clamp(200, 30_000);
                let task_id = create.task.task_id.clone();
                self.poll_task_to_terminal(task_id, poll_interval).await
            }
            _ => Err(anyhow!("unexpected call_tool response")),
        }
    }

    /// Poll an existing task to a terminal state via `tasks/get`
    /// (extracted verbatim from the former inline loop in
    /// `call_tool_with_meta`: 10 min deadline, upstream pollInterval,
    /// 3 transient-failure tolerance).
    async fn poll_task_to_terminal(
        &self,
        task_id: String,
        poll_interval_ms: u64,
    ) -> Result<ToolCallResult> {
        let peer = self
            .peer
            .as_ref()
            .ok_or_else(|| anyhow!("[{}] not connected", self.server_name))?;
        let poll_interval = poll_interval_ms.clamp(200, 30_000);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(600);
        let mut transient_failures = 0u32;
        loop {
            tokio::time::sleep(std::time::Duration::from_millis(poll_interval)).await;
            // Recheck deadline AFTER the sleep — a clamped 30s sleep
            // must not overshoot the deadline check.
            if std::time::Instant::now() > deadline {
                return Err(anyhow!("modern task '{}' poll timed out (10min)", task_id));
            }
            // Bounded tolerance for transient errors (review round 9).
            let snap = match peer
                .get_task(rmcp::model::GetTaskParams::new(task_id.clone()))
                .await
            {
                Ok(s) => {
                    transient_failures = 0;
                    s
                }
                Err(e) => {
                    transient_failures += 1;
                    if transient_failures >= 3 {
                        self.mark_conn_loss(&e);
                        return Err(anyhow!("tasks/get failed: {}", e));
                    }
                    continue;
                }
            };
            match &snap.task.payload {
                rmcp::model::TaskPayload::Working => continue,
                rmcp::model::TaskPayload::InputRequired { input_requests } => {
                    let mut raw = serde_json::to_value(&snap)
                        .unwrap_or(Value::Object(Default::default()));
                    if let Some(obj) = raw.as_object_mut() {
                        obj.insert(
                            "io.modelcontextprotocol/inputRequests".to_string(),
                            serde_json::to_value(input_requests).unwrap_or_default(),
                        );
                        // Override GetTaskResult's flattened
                        // resultType:"complete" so the bridge's MRTR
                        // gate (resultType == "input_required") fires —
                        // same as the direct-path InputRequired arm.
                        obj.insert(
                            "io.modelcontextprotocol/resultType".to_string(),
                            Value::String("input_required".into()),
                        );
                    }
                    return Ok(ToolCallResult {
                        content: vec![serde_json::json!(
                            {"type":"text","text":"task requires input"}
                        )],
                        is_error: false,
                        structured_content: None,
                        raw_meta: Some(raw),
                    });
                }
                rmcp::model::TaskPayload::Completed { result } => {
                    let content = result
                        .get("content")
                        .and_then(|c| c.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let is_error = result
                        .get("isError")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    let structured_content = result
                        .get("structuredContent")
                        .cloned()
                        .filter(|v| !v.is_null());
                    let raw_meta = result.get("_meta").cloned().filter(|v| !v.is_null());
                    return Ok(ToolCallResult { content, is_error, structured_content, raw_meta });
                }
                rmcp::model::TaskPayload::Failed { error } => {
                    let msg = error
                        .get("message")
                        .and_then(|v| v.as_str())
                        .unwrap_or("upstream task failed");
                    return Err(anyhow!("modern task failed: {}", msg));
                }
                rmcp::model::TaskPayload::Cancelled => {
                    return Err(anyhow!("modern task '{}' was cancelled", task_id));
                }
                _ => return Err(anyhow!("unknown task status")),
            }
        }
    }

}

impl RmcpStdioTransport {
    /// Connection-loss classification by rmcp ServiceError VARIANT (the
    /// previous string-marker version was dead code: a dead stdio child
    /// surfaces as TransportClosed -> "Transport closed", which matched none
    /// of the old markers; "connection closed"/"send message error" exist
    /// only on initialize-time errors). Mark on transport-class failures —
    /// McpError is the SERVER's JSON-RPC error (its message text is
    /// server-controlled and often mentions "connection closed" for its own
    /// DB), and Timeout is our own cap: neither means the transport died.
    fn mark_conn_loss(&self, e: &rmcp::ServiceError) {
        use rmcp::ServiceError as SE;
        let conn_class = matches!(
            e,
            SE::TransportClosed { .. }
                | SE::TransportSend { .. }
                | SE::UnexpectedResponse { .. }
        );
        if conn_class {
            self.connected
                .store(false, std::sync::atomic::Ordering::SeqCst);
            crate::services::app_logger::log_to_db(
                "warn",
                &format!(
                    "[{}] connection-class error, marked disconnected: {e}",
                    self.server_name
                ),
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn transport() -> RmcpStdioTransport {
        RmcpStdioTransport::new("t", "true".to_string(), vec![], HashMap::new())
    }

    fn set_connected(t: &RmcpStdioTransport) {
        t.connected.store(true, std::sync::atomic::Ordering::SeqCst);
    }

    fn is_connected(t: &RmcpStdioTransport) -> bool {
        t.connected.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// mark_conn_loss must classify by ServiceError VARIANT: transport-class
    /// errors (TransportClosed/TransportSend/UnexpectedResponse) flip the
    /// connected flag; McpError (server's own JSON-RPC error, whose message
    /// may itself say "connection closed") and Timeout (our own cap) must NOT.
    #[test]
    fn mark_conn_loss_classifies_by_variant() {
        let t = transport();
        set_connected(&t);

        // Transport class → disconnect.
        t.mark_conn_loss(&rmcp::ServiceError::TransportClosed);
        assert!(!is_connected(&t));

        set_connected(&t);
        let dte = rmcp::transport::DynamicTransportError::from_parts(
            "test",
            std::any::TypeId::of::<()>(),
            Box::<std::io::Error>::new(std::io::Error::other("broken pipe")),
        );
        t.mark_conn_loss(&rmcp::ServiceError::TransportSend(dte));
        assert!(!is_connected(&t));

        set_connected(&t);
        t.mark_conn_loss(&rmcp::ServiceError::UnexpectedResponse);
        assert!(!is_connected(&t));

        // Non-transport class → stays connected even when the message text
        // mentions "connection closed" (server-controlled string).
        set_connected(&t);
        t.mark_conn_loss(&rmcp::ServiceError::McpError(
            rmcp::ErrorData::internal_error("connection closed by server db", None),
        ));
        assert!(is_connected(&t));

        set_connected(&t);
        t.mark_conn_loss(&rmcp::ServiceError::Timeout { timeout: Duration::from_secs(60) });
        assert!(is_connected(&t));
    }
    // ── T3.4 stderr drain 坏行不中断 ──
    async fn collect_lines(input: &[&[u8]]) -> Vec<String> {
        let data: Vec<u8> = input.iter().copied().flatten().copied().collect();
        let reader = tokio::io::BufReader::new(std::io::Cursor::new(data));
        let mut got: Vec<String> = Vec::new();
        drain_stderr_loop(reader, |line| got.push(line.to_string())).await;
        got
    }

    #[tokio::test]
    async fn drain_stderr_loop_bad_utf8_line_does_not_break() {
        let got = collect_lines(&[b"ok-1\n", b"bad-\xFF\xFE line\n", b"ok-2\n"]).await;
        assert_eq!(got.len(), 3, "all three lines must be delivered: {got:?}");
        assert_eq!(got[0], "ok-1");
        assert!(got[1].contains('\u{FFFD}'), "invalid bytes must become U+FFFD: {:?}", got[1]);
        assert!(got[1].contains("bad-") && got[1].contains(" line"));
        assert_eq!(got[2], "ok-2");
    }

    #[tokio::test]
    async fn drain_stderr_loop_final_line_without_newline_is_processed() {
        let got = collect_lines(&[b"tail-no-newline"]).await;
        assert_eq!(got, vec!["tail-no-newline".to_string()]);
    }

    #[tokio::test]
    async fn drain_stderr_loop_empty_input_zero_callbacks() {
        let got = collect_lines(&[b""]).await;
        assert!(got.is_empty());
    }

    #[test]
    fn truncate_display_is_byte_capped_and_boundary_safe() {
        assert_eq!(truncate_display("short", 2000), "short");
        let ascii = "a".repeat(3000);
        assert_eq!(truncate_display(&ascii, 2000).len(), 2000);
        // 多字节边界安全：2000 落在中文字符中间时推进到边界，不 panic。
        let cjk = "中".repeat(1500); // 3 bytes each
        let cut = truncate_display(&cjk, 2000);
        assert!(cut.len() >= 2000 && cut.len() < 2003);
        assert!(cut.chars().all(|c| c == '中'));
    }
}
