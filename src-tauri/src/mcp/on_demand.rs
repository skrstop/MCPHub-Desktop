//! On-demand stdio server spawning - Rust mirror of origin PR #1012.
//!
//! When a stdio server config has `startOnDemand: true`, the shared pool
//! **does not** connect it at startup. Instead it sits "sleeping" (a pool
//! placeholder with `client: None`, `connected: false`, `start_on_demand: true`)
//! until a tool call arrives. The first tool call lazily builds + connects the
//! client here, caches it, runs the call, and arms an idle-shutdown timer. After
//! `idleTimeoutMs` (default 5 min) with no further calls the process is torn down
//! but the cached tool list is preserved in the pool placeholder so the server
//! stays discoverable and re-wakes on the next call.
//!
//! Scope (matches origin):
//! - Only stdio servers benefit (HTTP/SSE servers have no heavy process to keep
//!   alive). `pool::connect_server` gates the sleeping placeholder on
//!   `ServerType::Stdio`.
//! - Applies to the shared-pool call path (Tauri `call_tool` command + HTTP
//!   non-isolated `tools/call`). `perSessionClient` + `startOnDemand` is
//!   rejected at the service layer (mutually exclusive).
//!
//! Storage: a process-global `RwLock<HashMap<server_name, OnDemandEntry>>`. The
//! live client lives here (not in `PoolEntry.client`, which stays `None` for
//! on-demand servers); the pool entry is a "shadow" carrying status + cached
//! tools + the `start_on_demand` flag. A per-server creation lock mirrors
//! `session_pool::CREATE_LOCKS` so concurrent first-calls don't double-spawn.

use super::client::McpClient;
use super::pool;
use super::progress;
use crate::models::server::{Tool, ToolCallResult};
use crate::services::{app_logger, server_service};
use anyhow::{anyhow, Result};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
    time::Instant,
};
use tokio::sync::{Mutex, RwLock};
use tokio::task::JoinHandle;
use tokio::time::{timeout, Duration};

/// Connect timeout for a freshly spawned on-demand client. Matches the shared
/// pool's 120s budget (npx/uvx first-run package downloads can be slow).
const CONNECT_TIMEOUT: Duration = Duration::from_secs(120);
/// Cap on the post-connect tools/list sweep (rmcp peer requests have no
/// default timeout); creation lock is held until this completes.
const TOOLS_LIST_TIMEOUT: Duration = Duration::from_secs(60);

/// Default idle-shutdown delay when `idle_timeout_ms` is unset (5 min).
const DEFAULT_IDLE_MS: u64 = 300_000;

/// 快路径判定（纯函数，可单测）：store 中存在该 server 的 entry 才可能复用；
/// 返回 None → 下次调用必走慢路径冷启动（真 spawn 由人工冒烟覆盖，单测不启子进程）。
fn reusable_entry(
    map: &HashMap<String, OnDemandEntry>,
    server_name: &str,
) -> Option<(Arc<Mutex<McpClient>>, u64)> {
    map.get(server_name).map(|e| (e.client.clone(), e.idle_ms))
}

/// #1806：exit watcher——watch future 完成（= child 自退出/连接关闭）→
/// Arc::ptr_eq 守卫只移除本代 entry → 下次调用自然走冷启动。
/// 锁纪律：watch.await 全程不持 store 锁；remove 在锁内幂等（tear_down 语义）。
fn spawn_exit_watcher(
    server_name: String,
    client_arc: Arc<Mutex<McpClient>>,
    watch: impl std::future::Future<Output = ()> + Send + 'static,
) {
    tokio::spawn(async move {
        watch.await; // 生产=rmcp 关闭通知 future；测试=oneshot future
        let is_current = {
            let map = store().read().await;
            map.get(&server_name).map(|e| Arc::ptr_eq(&e.client, &client_arc)) == Some(true)
        };
        if is_current {
            let _removed = tear_down_on_demand_client(&server_name).await; // 幂等 remove
            // 自退出 child 无需 disconnect I/O（连接已死）；如需收尾在锁外做（锁内禁 I/O）
            log::info!("[on-demand] '{}' child exited on its own; entry removed", server_name);
        }
    });
}

struct OnDemandEntry {
    client: Arc<Mutex<McpClient>>,
    /// Timestamp of the last successful tool call. Captured into idle-timer
    /// tasks as a "generation" so a stale timer can detect a newer call arrived.
    last_used: Instant,
    /// Cached idle-shutdown delay (ms) from the server config.
    idle_ms: u64,
    /// Handle to the pending idle-shutdown task. Aborted + replaced on every
    /// successful call to push the shutdown out.
    idle_handle: Mutex<Option<JoinHandle<()>>>,
    /// Number of tool calls currently in flight (COUNTER, not a bool). The
    /// idle timer must not tear the client down while this is > 0 — a call can
    /// legally run longer than `idle_ms` (pool upstream calls may take up to
    /// 600s), and the pre-call `last_used` bump otherwise keeps the timer's
    /// generation snapshot matching for the entire call duration, causing a
    /// deterministic teardown right after the call returns. A bool was wrong
    /// for CONCURRENT calls: the first finisher cleared the flag while the
    /// second was still running, letting the timer disconnect a live call.
    in_flight: u32,
}

type Store = Arc<RwLock<HashMap<String, OnDemandEntry>>>;

static ON_DEMAND_CLIENTS: OnceLock<Store> = OnceLock::new();

fn store() -> &'static Store {
    ON_DEMAND_CLIENTS.get_or_init(|| Arc::new(RwLock::new(HashMap::new())))
}

/// Per-server creation locks - prevents concurrent duplicate spawns for the
/// same server (mirrors `session_pool::CREATE_LOCKS`).
type CreateLocks = Arc<Mutex<HashMap<String, Arc<Mutex<()>>>>>;

static CREATE_LOCKS: OnceLock<CreateLocks> = OnceLock::new();

fn create_locks() -> &'static CreateLocks {
    CREATE_LOCKS.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

/// Get-or-spawn the on-demand client for `server_name`. Shared by the
/// tool-call and resource-read paths (MCP Apps #1303): fast-path reuse,
/// per-server create lock, double-checks, connect-lock serialization, cold
/// start and post-connect enabled re-check are identical for both — the
/// operation only differs in the log label (`op_label`, e.g. `tool 'x'` /
/// `read 'ui://...'`) and in what the caller runs on the returned client.
async fn ensure_on_demand_client(
    server_name: &str,
    op_label: &str,
) -> Result<(Arc<Mutex<McpClient>>, u64)> {
    // Fast path: a cached client exists. Clone the Arc + read idle_ms under a
    // read lock, then run the operation outside the store lock.
    {
        let map = store().read().await;
        if let Some((client_arc, idle_ms)) = reusable_entry(&map, server_name) {
            drop(map);
            log::debug!(
                "[on-demand] Reusing spawned client for '{}' ({})",
                server_name, op_label
            );
            return Ok((client_arc, idle_ms));
        }
    }

    // Slow path: acquire (or reuse) a per-server creation lock so concurrent
    // first-calls serialize instead of each spawning a duplicate process.
    let create_lock = {
        let mut locks = create_locks().lock().await;
        locks
            .entry(server_name.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let _guard = create_lock.lock().await;

    // Double-check after acquiring the lock: another holder may have just
    // finished spawning the client.
    {
        let map = store().read().await;
        if let Some(entry) = map.get(server_name) {
            let client_arc = entry.client.clone();
            let idle_ms = entry.idle_ms;
            drop(map);
            log::debug!(
                "[on-demand] Spawned client created by a concurrent call for '{}' ({})",
                server_name, op_label
            );
            return Ok((client_arc, idle_ms));
        }
    }

    log::info!(
        "[on-demand] No cached client for '{}', cold-starting ({})",
        server_name, op_label
    );
    app_logger::log_to_db(
        "info",
        &format!(
            "[on-demand] Cold-starting on-demand server '{}' ({})",
            server_name, op_label
        ),
    );

    // Serialize with connect/disconnect on the same server so the cold start
    // cannot interleave with a disable/reload/delete cycle: without this, a
    // `disconnect_server` running concurrently would clean the pool shadow and
    // terminate lifecycle management while we spawn a fresh client — producing
    // an orphaned client that keeps its process alive until the idle timer
    // fires (and the late timer would then stomp on whatever entry replaced
    // the shadow). Holding the connect lock spans config load + spawn +
    // insert; mark_* mutators now also guard on entry identity.
    // MUST .lock() the returned Arc — binding the guard alone acquires
    // nothing (bug present since introduction), letting disable/reload/delete
    // interleave mid-cold-start exactly as the comment above forbids.
    let connect_lock = pool::pool_connect_lock(server_name).await;
    let _connect_guard = connect_lock.lock().await;

    // Re-check the store after acquiring the connect lock: a racing cold
    // start that held the lock before us may have already spawned.
    {
        let map = store().read().await;
        if let Some(entry) = map.get(server_name) {
            let client_arc = entry.client.clone();
            let idle_ms = entry.idle_ms;
            drop(map);
            log::debug!(
                "[on-demand] Client for '{}' appeared while waiting for connect lock ({})",
                server_name, op_label
            );
            return Ok((client_arc, idle_ms));
        }
    }

    // Build + connect a fresh client. The DB read happens only here (once per
    // wake), not on every call.
    let cfg = server_service::get_by_name(server_name)
        .await
        .map_err(|e| {
            let msg = format!("[on-demand] Failed to load config for '{}': {}", server_name, e);
            log::error!("{}", msg);
            crate::services::app_logger::log_to_db_ctx("error", &msg, Some(server_name), None);
            anyhow!("Failed to load config for on-demand server '{}': {}", server_name, e)
        })?
        .ok_or_else(|| {
            let msg = format!("[on-demand] Server '{}' not found", server_name);
            log::error!("{}", msg);
            crate::services::app_logger::log_to_db_ctx("error", &msg, Some(server_name), None);
            anyhow!("Server '{}' not found for on-demand call", server_name)
        })?;

    let idle_ms = cfg.idle_timeout_ms.unwrap_or(DEFAULT_IDLE_MS);

    // 上游 #1628：按需冷启动同样受 stdio 运行时资格门控。
    if let Err(e) = crate::services::server_service::stdio_runtime_eligible(&cfg).await {
        return Err(e);
    }
    let (client, tools, server_version, protocol_version) = match build_and_connect(&cfg).await {
        Ok(t) => t,
        Err(e) => {
            let msg = format!(
                "[on-demand] Cold-start connect failed for '{}': {}",
                server_name, e
            );
            log::warn!("{}", msg);
            crate::services::app_logger::log_to_db_ctx("warn", &msg, Some(server_name), None);
            // Reflect the failure on the pool placeholder so the frontend can
            // surface it (sleeping + error).
            pool::mark_on_demand_error(server_name, e.to_string()).await;
            return Err(e);
        }
    };

    let client_arc = Arc::new(Mutex::new(client));
    // Mirror session_pool round-8: a disable/delete may land between the
    // shadow check above and connect completion (connect can take minutes for
    // slow npx/uvx installs) — inserting would keep a live process serving a
    // disabled server until the idle timer recycles it.
    match server_service::get_by_name(server_name).await {
        Ok(Some(c)) if c.enabled => {}
        _ => {
            let msg = format!(
                "[on-demand] Server '{}' disabled/removed during cold start; discarding fresh client ({})",
                server_name, op_label
            );
            log::warn!("{}", msg);
            crate::services::app_logger::log_to_db_ctx("warn", &msg, Some(server_name), None);
            let _ = client_arc.lock().await.disconnect().await;
            pool::mark_on_demand_error(server_name, "server is disabled or removed".to_string())
                .await;
            return Err(anyhow!("Server '{}' is disabled or removed", server_name));
        }
    }
    {
        let mut map = store().write().await;
        map.insert(
            server_name.to_string(),
            OnDemandEntry {
                client: client_arc.clone(),
                last_used: Instant::now(),
                idle_ms,
                idle_handle: Mutex::new(None),
                in_flight: 0,
            },
        );
    }
    // #1806: child 自退出监视——rmcp transport 关闭通知（非 rmcp 传输为
    // None → future 永不完成，不做自退出检测）。
    let watch = {
        let client = client_arc.lock().await;
        let rx = client.closed_notified();
        async move { if let Some(mut rx) = rx { let _ = rx.changed().await; } }
    };
    spawn_exit_watcher(server_name.to_string(), client_arc.clone(), watch);
    // Mark the pool placeholder awake so status + cached tools reflect reality.
    // Fingerprint from the cfg actually spawned (R24): never re-read the DB,
    // or a mid-cold-start edit could pair a new fingerprint with old tools.
    let launch_fp = crate::services::capability_snapshot_service::launch_fingerprint(&cfg);
    // Mirror the shared pool's post-connect update check (pool.rs): on-demand
    // wake connects bypass `connect_server` entirely, so without this an
    // npx/uvx server that is only ever woken on demand would never be checked
    // for package updates. Fire-and-forget; independent of process state.
    if progress::is_package_manager(&cfg.command) {
        progress::spawn_update_check(
            server_name.to_string(),
            cfg.command.clone().unwrap_or_default(),
            cfg.args.clone().unwrap_or_default(),
            server_version.clone(),
        );
    }
    pool::mark_on_demand_awake(server_name, tools, server_version, protocol_version, launch_fp)
        .await;

    // Release the connect lock BEFORE the caller runs the operation: the
    // self-heal retry inside run_call/run_read re-enters the public entry
    // point, which would self-deadlock on the non-reentrant tokio Mutex
    // (insert above is the lock's last duty).
    drop(_connect_guard);

    let msg = format!(
        "[on-demand] Server '{}' cold-started, ready for {}",
        server_name, op_label
    );
    log::info!("{}", msg);
    crate::services::app_logger::log_to_db_ctx("info", &msg, Some(server_name), None);

    Ok((client_arc, idle_ms))
}

/// Get-or-spawn the on-demand client for `server_name` and call `tool` with
/// `arguments`. On a connection-class failure the entry is evicted so the next
/// call rebuilds it. After a successful call the idle-shutdown timer is reset.
pub async fn call_tool_on_demand(
    server_name: &str,
    tool: &str,
    arguments: Value,
) -> Result<ToolCallResult> {
    let (client_arc, idle_ms) =
        ensure_on_demand_client(server_name, &format!("tool '{}'", tool)).await?;
    run_call(server_name, &client_arc, tool, arguments, idle_ms).await
}

/// Read an upstream resource on a (possibly sleeping) on-demand server
/// (MCP Apps #1303): identical wake/idle-hold semantics to the tool path —
/// the read is covered by the same `in_flight` busy counter so an armed idle
/// timer or an overlapping read cannot close the server mid-read.
pub async fn read_resource_on_demand(
    server_name: &str,
    uri: &str,
) -> Result<Vec<rmcp::model::ResourceContents>> {
    let (client_arc, idle_ms) =
        ensure_on_demand_client(server_name, &format!("read '{}'", uri)).await?;
    run_read(server_name, &client_arc, uri, idle_ms).await
}

/// RAII guard for the `in_flight` busy flag (see `run_call`). On Drop —
/// including future cancellation — spawns a detached task that clears the
/// flag (generation-guarded) and re-arms the idle timer.
struct InFlightGuard {
    server_name: String,
    client_arc: Arc<Mutex<McpClient>>,
    idle_ms: u64,
    /// Set false on the normal completion path so Drop is a no-op.
    armed: bool,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let server_name = self.server_name.clone();
        let client_arc = self.client_arc.clone();
        let idle_ms = self.idle_ms;
        let _ = tokio::spawn(async move {
            let mut map = store().write().await;
            if let Some(entry) = map.get_mut(&server_name) {
                if Arc::ptr_eq(&entry.client, &client_arc) {
                    entry.in_flight = entry.in_flight.saturating_sub(1);
                    entry.last_used = Instant::now();
                }
            }
            drop(map);
            schedule_idle(&server_name, idle_ms).await;
        });
    }
}

/// Run `call_tool` on a cached on-demand client. On a connection-class error
/// the entry is evicted so the next call rebuilds. On success the idle-shutdown
/// timer is reset.
async fn run_call(
    server_name: &str,
    client_arc: &Arc<Mutex<McpClient>>,
    tool: &str,
    arguments: Value,
    idle_ms: u64,
) -> Result<ToolCallResult> {
    let call_start = Instant::now();
    // Mark the entry busy + bump `last_used` before the call starts. The busy
    // flag is what actually protects long calls: a tool can legally run longer
    // than `idle_ms` (upstream calls may take up to 600s while the default
    // idle is 300s), and during the call `last_used` does not change — so the
    // timer's generation snapshot would keep matching and the entry would be
    // torn down the moment the call returned. The idle timer skips removal
    // while `in_flight` is set and re-arms instead.
    {
        let mut map = store().write().await;
        if let Some(entry) = map.get_mut(server_name) {
            // Generation guard (mirrors the clear path below): if this call's
            // entry was torn down (lifecycle) and cold-start-rebuilt before we
            // even got here, the map now holds the NEW generation — blindly
            // setting in_flight=true on it would stick forever (the stale
            // call's clear is ptr_eq-guarded), and the new generation's idle
            // timer would then never tear it down (process leak).
            if !Arc::ptr_eq(&entry.client, client_arc) {
                // The entry was lifecycle-torn-down and cold-start-rebuilt
                // while we were setting up. The comment above explains why we
                // must NOT touch the new generation here — but surfacing this
                // avoidable race to the downstream client is worse than
                // transparently re-entering the cold-start path against the
                // rebuilt entry (bounded: rebuild is rare, and the recursive
                // call re-runs the full generation checks).
                log::debug!("[on-demand] '{}' entry rebuilt during call setup; retrying", server_name);
                return Box::pin(call_tool_on_demand(server_name, tool, arguments)).await;
            }
            entry.last_used = Instant::now();
            entry.in_flight += 1;
        } else {
            // The entry was lifecycle-torn-down (disable/reload/delete won the
            // connect-lock race between `ensure_on_demand_client` dropping its
            // guard and this counting block) and NOT rebuilt. Calling the now-
            // disconnected client would fail with a connection error the user
            // would have to retry manually — re-enter the cold-start path
            // instead (same bounded transparent retry as the rebuilt case).
            log::debug!("[on-demand] '{}' entry removed during call setup; retrying", server_name);
            return Box::pin(call_tool_on_demand(server_name, tool, arguments)).await;
        }
    }
    // NOTE: no await between the increment above and the guard construction
    // below — a cancellation in that window would leak the counter (neither
    // the manual clear nor the guard Drop would run). schedule_idle moved
    // after the guard for exactly this reason.
    // Cancellation guard: if this future is dropped mid-await (e.g. the 600s
    // `timeout_tool_call` wrapper fires while we're parked on the client
    // mutex or the upstream call), the manual clear below never runs and
    // `in_flight` would stick true forever — the idle timer would then never
    // tear the entry down (process leak). The guard's Drop spawns a detached
    // clear (ptr_eq-guarded) that runs even on cancellation. Disarmed on the
    // normal path so the manual clear below is the only actor.
    let mut guard = InFlightGuard {
        server_name: server_name.to_string(),
        client_arc: client_arc.clone(),
        idle_ms,
        armed: true,
    };
    // Re-arm AFTER the guard exists (moved from before it): the store
    // read/entry-mutex awaits are now covered — a cancellation there runs the
    // guard's Drop decrement instead of leaking the counter.
    schedule_idle(server_name, idle_ms).await;
    let result = {
        let client = client_arc.lock().await;
        client.call_tool(tool, arguments).await
    };
    guard.armed = false;
    // Clear the busy flag (both Ok and Err paths) before re-arming the timer.
    // Generation guard: if this call's entry was torn down (lifecycle) and
    // cold-start-rebuilt during the call, `map[server_name]` now holds the NEW
    // generation whose own run_call has set in_flight=true — blindly clearing
    // it by name would let the new generation's idle timer tear down a live
    // in-flight call.
    {
        let mut map = store().write().await;
        if let Some(entry) = map.get_mut(server_name) {
            if Arc::ptr_eq(&entry.client, client_arc) {
                entry.in_flight = entry.in_flight.saturating_sub(1);
                if result.is_ok() {
                    entry.last_used = Instant::now();
                }
            }
        }
    }
    match result {
        Ok(r) => {
            let status = if r.is_error { "error" } else { "success" };
            log::debug!(
                "[on-demand] Tool '{}' on '{}' {} ({}ms)",
                tool,
                server_name,
                status,
                call_start.elapsed().as_millis()
            );
            // Reset the idle timer (last_used + in_flight already updated above).
            schedule_idle(server_name, idle_ms).await;
            Ok(r)
        }
        Err(e) => {
            // Evict ONLY on a genuinely broken connection (see session_pool
            // run_call): upstream JSON-RPC application errors keep the client
            // alive so the on-demand process (and any state it holds) survives
            // tool-level failures. NOTE: `is_connected()` only flips on
            // explicit connect/disconnect — upstream process death does not
            // lower it (best-effort check; the idle timer is the real reaper).
            let still_connected = client_arc.lock().await.is_connected();
            if still_connected {
                log::warn!(
                    "[on-demand] Tool '{}' failed on '{}' but connection healthy, keeping client: {}",
                    tool, server_name, e
                );
                return Err(e);
            }
            let client_to_disconnect = {
                let mut map = store().write().await;
                // Only evict THIS client (ptr_eq) — a concurrent cold start
                // may have replaced the entry between our read and now.
                let evict = map
                    .get(server_name)
                    .map(|e| Arc::ptr_eq(&e.client, client_arc))
                    .unwrap_or(false);
                if evict {
                    map.remove(server_name).map(|e| e.client)
                } else {
                    None
                }
            };
            let evicted = client_to_disconnect.is_some();
            if let Some(arc) = client_to_disconnect {
                let mut client = arc.lock().await;
                let _ = client.disconnect().await;
            }
            // Mark the pool placeholder sleeping (keep cached tools) only when
            // we actually evicted OUR entry — if the ptr_eq guard refused
            // (a concurrent cold start already replaced it), the store holds a
            // live awake client and the pool placeholder must not flip to
            // sleeping.
            if evicted {
                pool::mark_on_demand_sleeping(server_name).await;
            }
            let msg = format!(
                "[on-demand] Tool '{}' call failed on '{}' ({}ms), evicted client: {}",
                tool,
                server_name,
                call_start.elapsed().as_millis(),
                e
            );
            log::warn!("{}", msg);
            crate::services::app_logger::log_to_db_ctx("warn", &msg, Some(server_name), None);
            Err(e)
        }
    }
}
/// Run `read_resource` on a cached on-demand client (MCP Apps #1303). Mirror
/// of [`run_call`] with the resource URI as the operation: same busy-counter
/// increment + `last_used` bump, same `InFlightGuard` cancellation protection,
/// same generation guards, same eviction-on-connection-loss semantics.
async fn run_read(
    server_name: &str,
    client_arc: &Arc<Mutex<McpClient>>,
    uri: &str,
    idle_ms: u64,
) -> Result<Vec<rmcp::model::ResourceContents>> {
    let read_start = Instant::now();
    // Mark the entry busy + bump `last_used` before the read starts (see the
    // long comment in `run_call` — identical rationale, shared machinery).
    {
        let mut map = store().write().await;
        if let Some(entry) = map.get_mut(server_name) {
            if !Arc::ptr_eq(&entry.client, client_arc) {
                log::debug!("[on-demand] '{}' entry rebuilt during read setup; retrying", server_name);
                return Box::pin(read_resource_on_demand(server_name, uri)).await;
            }
            entry.last_used = Instant::now();
            entry.in_flight += 1;
        } else {
            // Lifecycle-torn-down and not rebuilt (see run_call's else branch
            // for the race window and rationale) — transparent cold-start
            // retry instead of failing on the disconnected client.
            log::debug!("[on-demand] '{}' entry removed during read setup; retrying", server_name);
            return Box::pin(read_resource_on_demand(server_name, uri)).await;
        }
    }
    // No await between the increment and the guard (see run_call).
    let mut guard = InFlightGuard {
        server_name: server_name.to_string(),
        client_arc: client_arc.clone(),
        idle_ms,
        armed: true,
    };
    schedule_idle(server_name, idle_ms).await;
    let result = {
        let client = client_arc.lock().await;
        client.read_resource(uri).await
    };
    guard.armed = false;
    {
        let mut map = store().write().await;
        if let Some(entry) = map.get_mut(server_name) {
            if Arc::ptr_eq(&entry.client, client_arc) {
                entry.in_flight = entry.in_flight.saturating_sub(1);
                if result.is_ok() {
                    entry.last_used = Instant::now();
                }
            }
        }
    }
    match result {
        Ok(contents) => {
            log::debug!(
                "[on-demand] Read '{}' on '{}' success ({}ms)",
                uri,
                server_name,
                read_start.elapsed().as_millis()
            );
            schedule_idle(server_name, idle_ms).await;
            Ok(contents)
        }
        Err(e) => {
            // Same eviction policy as run_call: only evict on a genuinely
            // broken connection; upstream application errors (e.g. "resource
            // not found" — expected while probing ui:// candidates) keep the
            // client alive.
            let still_connected = client_arc.lock().await.is_connected();
            if still_connected {
                log::warn!(
                    "[on-demand] Read '{}' failed on '{}' but connection healthy, keeping client: {}",
                    uri, server_name, e
                );
                return Err(e);
            }
            let client_to_disconnect = {
                let mut map = store().write().await;
                let evict = map
                    .get(server_name)
                    .map(|e| Arc::ptr_eq(&e.client, client_arc))
                    .unwrap_or(false);
                if evict {
                    map.remove(server_name).map(|e| e.client)
                } else {
                    None
                }
            };
            let evicted = client_to_disconnect.is_some();
            if let Some(arc) = client_to_disconnect {
                let mut client = arc.lock().await;
                let _ = client.disconnect().await;
            }
            if evicted {
                pool::mark_on_demand_sleeping(server_name).await;
            }
            let msg = format!(
                "[on-demand] Read '{}' failed on '{}' ({}ms), evicted client: {}",
                uri,
                server_name,
                read_start.elapsed().as_millis(),
                e
            );
            log::warn!("{}", msg);
            crate::services::app_logger::log_to_db_ctx("warn", &msg, Some(server_name), None);
            Err(e)
        }
    }
}


/// Get an upstream prompt on a (possibly sleeping) on-demand server
/// (#281 镜像 + #1921 桌面等价物): identical wake/idle-hold semantics to the
/// tool/read paths — the get is covered by the same `in_flight` busy counter
/// so an armed idle timer or an overlapping call cannot close the server
/// mid-get (upstream #1921: a slow prompts/get used to race the idle reaper).
pub async fn get_prompt_on_demand(
    server_name: &str,
    prompt: &str,
    arguments: Value,
) -> Result<rmcp::model::GetPromptResult> {
    let (client_arc, idle_ms) =
        ensure_on_demand_client(server_name, &format!("prompt '{}'", prompt)).await?;
    run_prompt_get(server_name, &client_arc, prompt, arguments, idle_ms).await
}

/// Run `get_prompt` on a cached on-demand client. Same guard/eviction
/// machinery as `run_read` (see its comments for the race-window rationale).
async fn run_prompt_get(
    server_name: &str,
    client_arc: &Arc<Mutex<McpClient>>,
    prompt: &str,
    arguments: Value,
    idle_ms: u64,
) -> Result<rmcp::model::GetPromptResult> {
    let get_start = Instant::now();
    {
        let mut map = store().write().await;
        if let Some(entry) = map.get_mut(server_name) {
            if !Arc::ptr_eq(&entry.client, client_arc) {
                log::debug!("[on-demand] '{}' entry rebuilt during prompt setup; retrying", server_name);
                return Box::pin(get_prompt_on_demand(server_name, prompt, arguments)).await;
            }
            entry.last_used = Instant::now();
            entry.in_flight += 1;
        } else {
            log::debug!("[on-demand] '{}' entry removed during prompt setup; retrying", server_name);
            return Box::pin(get_prompt_on_demand(server_name, prompt, arguments)).await;
        }
    }
    // No await between the increment and the guard (see run_call).
    let mut guard = InFlightGuard {
        server_name: server_name.to_string(),
        client_arc: client_arc.clone(),
        idle_ms,
        armed: true,
    };
    schedule_idle(server_name, idle_ms).await;
    let result = {
        let client = client_arc.lock().await;
        client.get_prompt(prompt, arguments).await
    };
    guard.armed = false;
    {
        let mut map = store().write().await;
        if let Some(entry) = map.get_mut(server_name) {
            if Arc::ptr_eq(&entry.client, client_arc) {
                entry.in_flight = entry.in_flight.saturating_sub(1);
                if result.is_ok() {
                    entry.last_used = Instant::now();
                }
            }
        }
    }
    match result {
        Ok(r) => {
            log::debug!(
                "[on-demand] Prompt '{}' on '{}' success ({}ms)",
                prompt,
                server_name,
                get_start.elapsed().as_millis()
            );
            schedule_idle(server_name, idle_ms).await;
            Ok(r)
        }
        Err(e) => {
            // Same eviction policy as run_call/run_read: only evict on a
            // genuinely broken connection; upstream application errors keep
            // the client alive.
            let still_connected = client_arc.lock().await.is_connected();
            if still_connected {
                log::warn!(
                    "[on-demand] Prompt '{}' failed on '{}' but connection healthy, keeping client: {}",
                    prompt, server_name, e
                );
                return Err(e);
            }
            let client_to_disconnect = {
                let mut map = store().write().await;
                let evict = map
                    .get(server_name)
                    .map(|e| Arc::ptr_eq(&e.client, client_arc))
                    .unwrap_or(false);
                if evict {
                    map.remove(server_name).map(|e| e.client)
                } else {
                    None
                }
            };
            let evicted = client_to_disconnect.is_some();
            if let Some(arc) = client_to_disconnect {
                let mut client = arc.lock().await;
                let _ = client.disconnect().await;
            }
            if evicted {
                pool::mark_on_demand_sleeping(server_name).await;
            }
            let msg = format!(
                "[on-demand] Prompt '{}' failed on '{}' ({}ms), evicted client: {}",
                prompt,
                server_name,
                get_start.elapsed().as_millis(),
                e
            );
            log::warn!("{}", msg);
            crate::services::app_logger::log_to_db_ctx("warn", &msg, Some(server_name), None);
            Err(e)
        }
    }
}


/// T20.3 (origin #1996 spirit): a transient tools/list failure must not blank
/// the tool face when a good snapshot exists. Restore the last-known list
/// (the snapshot loader verifies the launch fingerprint, so a stale config's
/// tools are never advertised); the freshness record stays None either way,
/// and the next successful reconnect refreshes for real.
async fn tools_or_snapshot(cfg: &crate::models::server::ServerConfig, list_error: &str) -> Vec<Tool> {
    match crate::services::capability_snapshot_service::load_snapshot(cfg).await {
        Some(snapshot) if !snapshot.is_empty() => {
            log::warn!(
                "[on-demand] '{}' tools/list failed ({}) — advertising {} tool(s) from the last-known capability snapshot",
                cfg.name,
                list_error,
                snapshot.len()
            );
            snapshot
        }
        _ => Vec::new(),
    }
}

/// Build a client from config, connect it within `CONNECT_TIMEOUT`, and fetch
/// its tool list + server version. On ANY failure (handshake error or timeout)
/// the half-built client is explicitly `disconnect()`-ed before returning the
/// error so the child process tree is reaped (not orphaned).
async fn build_and_connect(
    cfg: &crate::models::server::ServerConfig,
) -> Result<(McpClient, Vec<Tool>, Option<String>, Option<String>)> {
    log::info!(
        "[on-demand] Building + connecting on-demand client for '{}' (type={:?})",
        cfg.name, cfg.server_type
    );
    let mut client = pool::build_client(cfg).await?;
    match timeout(CONNECT_TIMEOUT, client.connect()).await {
        Ok(Ok(())) => {
            // 60s cap on tools/list: rmcp peer requests have no default
            // timeout, and a server that completes initialize then stalls on
            // tools/list would hang here while the per-server creation lock is
            // still held — queuing every subsequent first-call forever.
            // Same guard as pool::connect_server; timeout counts as failure so
            // the half-built client is reaped.
            let tools = match timeout(TOOLS_LIST_TIMEOUT, client.list_tools_with_ttl()).await {
                Ok(Ok((ts, ttl))) => {
                    crate::services::list_freshness::record(&cfg.name, "tools", ttl);
                    ts
                }
                Ok(Err(e)) => {
                    log::warn!("[on-demand] '{}' tools/list failed: {}", cfg.name, e);
                    crate::services::list_freshness::record(&cfg.name, "tools", None);
                    tools_or_snapshot(cfg, &e.to_string()).await
                }
                Err(_) => {
                    log::warn!(
                        "[on-demand] '{}' tools/list timed out after {}s; disconnecting half-built client",
                        cfg.name,
                        TOOLS_LIST_TIMEOUT.as_secs()
                    );
                    let _ = client.disconnect().await;
                    return Err(anyhow::anyhow!(
                        "tools/list timed out after {}s",
                        TOOLS_LIST_TIMEOUT.as_secs()
                    ));
                }
            };
            let server_version = client.server_version();
            let protocol_version = client.protocol_version();
            Ok((client, tools, server_version, protocol_version))
        }
        Ok(Err(e)) => {
            log::warn!(
                "[on-demand] Connect handshake failed for '{}', disconnecting half-built client: {}",
                cfg.name, e
            );
            let _ = client.disconnect().await;
            Err(e)
        }
        Err(_) => {
            log::warn!(
                "[on-demand] Connect timed out for '{}' ({}s), disconnecting half-built client",
                cfg.name,
                CONNECT_TIMEOUT.as_secs()
            );
            let _ = client.disconnect().await;
            Err(anyhow!(
                "On-demand client connect timed out after {}s",
                CONNECT_TIMEOUT.as_secs()
            ))
        }
    }
}

/// (Re)arm the idle-shutdown timer for `server_name`. Aborts any pending timer
/// first so each successful call pushes shutdown out by `idle_ms`. The timer
/// task captures the current `last_used` as a generation; if a newer call
/// resets `last_used` before the timer fires, the shutdown is skipped.
/// Non-async timer spawner: keeps the schedule/shutdown future types from
/// forming a recursive opaque-type cycle (shutdown re-arms through this).
/// Re-arm path used by `shutdown_on_demand_idle`'s "newer call arrived"
/// branch: spawn the timer AND register its handle in the entry's
/// `idle_handle` slot, so a later `schedule_idle` can abort it via the
/// normal handle swap. An unregistered fire-and-forget re-arm would dodge
/// that mechanism for the rest of the entry's life.
#[allow(clippy::type_complexity)]
fn spawn_idle_timer_registered(
    server_name: String,
    idle_ms: u64,
    snapshot: Instant,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>> {
    // Returned as a type-erased boxed future: an `async fn` here would create
    // a compile-time type cycle with `shutdown_on_demand_idle` (shutdown →
    // re-arm → shutdown) that also fails the `Send` bound inference.
    Box::pin(async move {
        let map_key = server_name.clone();
        let new_handle = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(idle_ms)).await;
            shutdown_on_demand_idle(&server_name, snapshot).await;
        });
        let old = match store().write().await.get_mut(&map_key) {
            Some(entry) => entry.idle_handle.lock().await.replace(new_handle),
            None => {
                // Entry evicted between snapshot and now: abort the orphan
                new_handle.abort();
                None
            }
        };
        if let Some(old) = old {
            old.abort();
        }
    })
}

async fn schedule_idle(server_name: &str, idle_ms: u64) {
    let snapshot = {
        let map = store().read().await;
        map.get(server_name).map(|e| e.last_used)
    };
    let snapshot = match snapshot {
        Some(s) => s,
        None => return, // entry evicted; nothing to schedule
    };
    let name = server_name.to_string();
    let new_handle = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(idle_ms)).await;
        shutdown_on_demand_idle(&name, snapshot).await;
    });
    // Swap the new handle in, aborting the previous one.
    let old_handle = {
        let map = store().read().await;
        if let Some(entry) = map.get(server_name) {
            let mut handle = entry.idle_handle.lock().await;
            handle.replace(new_handle)
        } else {
            // Entry evicted between the snapshot read and now: abort the timer
            // we just spawned (its shutdown will no-op anyway).
            new_handle.abort();
            None
        }
    };
    if let Some(old) = old_handle {
        old.abort();
    }
}

/// Idle-timer callback: shut the server down (disconnect process, keep cached
/// tools) unless a newer call reset `last_used` since this timer was armed.
pub async fn shutdown_on_demand_idle(server_name: &str, snapshot: Instant) {
    // T20.10（origin #1965 on-demand hold）：该服务器有活跃的资源订阅时，
    // 闲置关停必须跳过——上游订阅随进程存活，拆掉 entry 会把健康的订阅
    // 静默杀掉。跳过路径走下方既有的 re-arm 分支（订阅全部退订后，下一次
    // idle 触发自然回收）。
    let sub_held =
        crate::services::resource_subscription_forward::has_active_subscriptions(server_name).await;
    if sub_held {
        log::debug!(
            "[on-demand] Idle shutdown for '{}' skipped (active resource subscriptions hold the entry)",
            server_name
        );
    }
    // Re-check last_used under the write lock. If it changed, a newer call
    // arrived after this timer was armed - abort the shutdown. A call in
    // flight (`in_flight`) also blocks removal: it may legally outlast
    // idle_ms, and tearing down right after it returns would drop a healthy
    // client and lose stateful server state.
    let client_to_disconnect = {
        let mut map = store().write().await;
        let remove = match map.get(server_name) {
            Some(entry) => entry.last_used == snapshot && entry.in_flight == 0 && !sub_held,
            None => false,
        };
        if remove {
            map.remove(server_name).map(|e| e.client)
        } else {
            None
        }
    };
    let client_arc = match client_to_disconnect {
        Some(c) => c,
        None => {
            // A newer call reset last_used — but through the handle-swap race
            // in schedule_idle the surviving timer may be THIS (stale) one,
            // leaving NO live timer for the newer generation. Re-arm here so
            // idle shutdown can never be lost permanently.
            let idle_ms = {
                let map = store().read().await;
                map.get(server_name).map(|e| (e.idle_ms, e.last_used))
            };
            if let Some((idle_ms, last_used)) = idle_ms {
                log::debug!(
                    "[on-demand] Idle shutdown for '{}' skipped (newer call); re-arming timer",
                    server_name
                );
                // Re-arm via the registered helper: awaiting schedule_idle
                // here would form a recursive future (schedule → spawned timer
                // → this fn → schedule) whose opaque type never computes.
                spawn_idle_timer_registered(server_name.to_string(), idle_ms, last_used).await;
            }
            return;
        }
    };
    {
        let mut client = client_arc.lock().await;
        if let Err(e) = client.disconnect().await {
            log::warn!("[on-demand] Error disconnecting idle client for '{}': {}", server_name, e);
        }
    }
    // Mark the pool placeholder sleeping but KEEP cached tools discoverable.
    pool::mark_on_demand_sleeping(server_name).await;
    let msg = format!(
        "[on-demand] Server '{}' shut down after idle (tools cached for next wake-up)",
        server_name
    );
    log::info!("{}", msg);
    crate::services::app_logger::log_to_db_ctx("info", &msg, Some(server_name), None);
}

/// Lifecycle teardown (disable / reload / delete / update): remove the on-demand
/// client and disconnect its process. Does NOT touch the pool placeholder - the
/// caller (`pool::disconnect_server`) owns that. No-op if no client is cached.
pub async fn shutdown_on_demand_lifecycle(server_name: &str) {
    let client_to_disconnect = tear_down_on_demand_client(server_name).await;
    if let Some(client_arc) = client_to_disconnect {
        // 有界等待（pool::disconnect_server_inner 同模式）：慢工具调用持锁时
        // 不阻塞禁用/删除/换凭据命令；超时转后台 disconnect。
        const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(5);
        let locked = tokio::time::timeout(LOCK_WAIT, client_arc.lock()).await;
        let mut client = match locked {
            Ok(c) => c,
            Err(_) => {
                drop(locked);
                log::warn!("[on-demand] client busy; deferring disconnect to background for '{}'", server_name);
                tokio::spawn(async move {
                    let mut c = client_arc.lock().await;
                    let _ = c.disconnect().await;
                });
                return;
            }
        };
        if let Err(e) = client.disconnect().await {
            log::warn!(
                "[on-demand] Error disconnecting client for '{}' (lifecycle): {}",
                server_name, e
            );
        } else {
            log::info!("[on-demand] Disconnected client for '{}' (lifecycle)", server_name);
        }
    }
}

/// Remove the on-demand entry for `server_name` under the store write lock and
/// return its client Arc (caller does the disconnect I/O outside the lock).
/// The per-server creation lock is intentionally KEPT in the map: a cold-start
/// holds that lock across connect(120s)+list_tools(60s), and removing it
/// mid-flight lets a concurrent call create a second lock and a second
/// cold-start — the loser's client then overwrites the winner's store entry
/// and is abandoned without disconnect (orphaned stdio grandchildren). The
/// map is bounded by the server count; reuse across re-enables is harmless.
async fn tear_down_on_demand_client(server_name: &str) -> Option<Arc<Mutex<McpClient>>> {
    // T20.10：显式生命周期拆除（disable/delete）时上游订阅随进程消失，
    // 清空引用计数——后续重新订阅会发全新请求（区别于意外断连：那条路
    // 保留计数，由重连后的 resubscribe_server 恢复）。
    crate::services::resource_subscription_forward::clear_server(server_name).await;
    let removed = {
        let mut map = store().write().await;
        map.remove(server_name).map(|e| e.client)
    };
    removed
}

/// Remove and disconnect **every** on-demand client. Called from
/// `pool::disconnect_all` at application shutdown so child processes are reaped
/// via `kill_process_tree` rather than relying solely on `kill_on_drop`. Best
/// effort: disconnect errors are logged, not propagated.
pub async fn cleanup_all_on_demand() {
    let removed: Vec<(String, Arc<Mutex<McpClient>>)> = {
        let mut map = store().write().await;
        map.drain().map(|(name, e)| (name, e.client)).collect()
    };
    {
        let mut locks = create_locks().lock().await;
        locks.clear();
    }
    if removed.is_empty() {
        return;
    }
    let msg = format!("[on-demand] Cleaning up {} on-demand client(s) (shutdown)", removed.len());
    log::info!("{}", msg);
    crate::services::app_logger::log_to_db_ctx("info", &msg, None, None);
    for (name, client_arc) in removed {
        let mut client = client_arc.lock().await;
        if let Err(e) = client.disconnect().await {
            log::warn!("[on-demand] Error disconnecting client for '{}' (shutdown): {}", name, e);
        }
    }
}

#[cfg(test)]
mod exit_watcher_tests {
    use super::*; // OnDemandEntry / store() / tear_down_on_demand_client / McpClient / Mutex / Arc / Instant / HashMap
    use crate::mcp::client::McpTransport;
    use crate::models::server::Tool;

    /// 假 transport：只实现 trait 的 4 个必需方法，不做任何 I/O、不启子进程。
    struct FakeTransport;

    #[async_trait::async_trait]
    impl McpTransport for FakeTransport {
        async fn connect(&mut self) -> anyhow::Result<()> {
            Ok(())
        }
        async fn disconnect(&mut self) -> anyhow::Result<()> {
            Ok(())
        }
        fn is_connected(&self) -> bool {
            false
        }
        async fn list_tools(&self) -> anyhow::Result<Vec<Tool>> {
            Ok(Vec::new())
        }
    }

    fn fake_client(name: &str) -> Arc<Mutex<McpClient>> {
        Arc::new(Mutex::new(McpClient::new(name, Box::new(FakeTransport))))
    }

    fn fake_entry(client_arc: Arc<Mutex<McpClient>>) -> OnDemandEntry {
        OnDemandEntry {
            client: client_arc,
            last_used: Instant::now(),
            idle_ms: 60_000,
            idle_handle: Mutex::new(None),
            in_flight: 0,
        }
    }

    async fn seed(name: &str, client_arc: Arc<Mutex<McpClient>>) {
        store().write().await.insert(name.to_string(), fake_entry(client_arc));
    }

    /// oneshot 接收端折成 watch future（与生产同型：生产传 rmcp 关闭通知）。
    fn exit_signal()
    -> (tokio::sync::oneshot::Sender<()>, impl std::future::Future<Output = ()> + Send + 'static) {
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        (tx, async move { let _ = rx.await; })
    }

    #[tokio::test]
    async fn spawn_exit_watcher_removes_entry_on_child_exit() {
        let name = "srv-exit-removes";
        let client_arc = fake_client(name);
        seed(name, client_arc.clone()).await;
        let (tx, watch) = exit_signal();
        spawn_exit_watcher(name.to_string(), client_arc.clone(), watch);
        tx.send(()).unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(store().read().await.get(name).is_none());
    }

    #[tokio::test]
    async fn spawn_exit_watcher_keeps_rebuilt_entry_on_stale_exit() {
        let name = "srv-exit-stale";
        let old = fake_client(name);
        seed(name, old.clone()).await;
        let (tx, watch) = exit_signal();
        spawn_exit_watcher(name.to_string(), old.clone(), watch);
        // 先以新 Arc 覆盖重建 entry，再发退出信号——Arc::ptr_eq 守卫拒删。
        let new_arc = fake_client(name);
        seed(name, new_arc.clone()).await;
        tx.send(()).unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        let map = store().read().await;
        let kept = map.get(name).expect("rebuilt entry must survive");
        assert!(Arc::ptr_eq(&kept.client, &new_arc));
    }

    #[tokio::test]
    async fn call_after_self_exit_cold_starts_new_client() {
        let name = "srv-exit-cold";
        let client_arc = fake_client(name);
        seed(name, client_arc.clone()).await;
        let (tx, watch) = exit_signal();
        spawn_exit_watcher(name.to_string(), client_arc.clone(), watch);
        tx.send(()).unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        // entry 已移除 → reusable_entry 返回 None → 下次调用必走冷启动。
        let map = store().read().await;
        assert!(reusable_entry(&map, name).is_none());
        assert!(map.get(name).is_none());
    }

    /// T18.1（#281 镜像 + #1921 桌面等价物）：prompts/get 复用 in_flight
    /// 守卫——get 进行中 idle 定时器不得拆除 entry（守卫计数 >0 时跳过）。
    /// 用一个 get_prompt 挂起的 transport 验证：get 启动后 idle 到期，entry
    /// 仍存活；get 结束（守卫清除）后 in_flight 归零。
    #[tokio::test]
    async fn prompt_get_holds_in_flight_guard_against_idle_reaper() {
        use std::sync::atomic::{AtomicBool, Ordering};

        struct HangingPromptTransport {
            released: Arc<AtomicBool>,
        }

        #[async_trait::async_trait]
        impl McpTransport for HangingPromptTransport {
            async fn connect(&mut self) -> anyhow::Result<()> {
                Ok(())
            }
            async fn disconnect(&mut self) -> anyhow::Result<()> {
                Ok(())
            }
            fn is_connected(&self) -> bool {
                true
            }
            async fn list_tools(&self) -> anyhow::Result<Vec<Tool>> {
                Ok(Vec::new())
            }
            async fn get_prompt(
                &self,
                _name: &str,
                _arguments: serde_json::Value,
            ) -> anyhow::Result<rmcp::model::GetPromptResult> {
                // 挂起直到测试放行（模拟慢速上游 prompt）。
                while !self.released.load(Ordering::SeqCst) {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                Ok(rmcp::model::GetPromptResult::default())
            }
        }

        let name = "srv-prompt-guard";
        let released = Arc::new(AtomicBool::new(false));
        let client_arc = Arc::new(Mutex::new(McpClient::new(
            name,
            Box::new(HangingPromptTransport {
                released: released.clone(),
            }),
        )));
        seed(name, client_arc.clone()).await;

        // 极短 idle（10ms）：若无守卫，get 挂起期间定时器早已拆除 entry。
        {
            let mut map = store().write().await;
            map.get_mut(name).unwrap().idle_ms = 10;
        }

        let get_client = client_arc.clone();
        let get_task = tokio::spawn(async move {
            run_prompt_get(name, &get_client, "slow-prompt", serde_json::json!({}), 10).await
        });
        // 等 get 进入 in_flight 区间。
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(
            store().read().await.get(name).map(|e| e.in_flight).unwrap_or(0) > 0,
            "prompt get must hold the in_flight counter"
        );
        // idle（10ms）早已到期——entry 必须仍存活（守卫保护）。
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(
            store().read().await.get(name).is_some(),
            "idle reaper must NOT tear down the entry while a prompt get is in flight (#1921)"
        );
        // 放行 get → 正常完成 → in_flight 归零。
        released.store(true, Ordering::SeqCst);
        let _ = get_task.await.unwrap().unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        let map = store().read().await;
        assert_eq!(
            map.get(name).map(|e| e.in_flight).unwrap_or(0),
            0,
            "in_flight must be cleared after the prompt get completes"
        );
    }
}

/// T20.3（origin #1996 spirit）：冷启动 tools/list 失败时的快照兜底。
#[cfg(test)]
mod snapshot_fallback_tests {
    use super::tools_or_snapshot;
    use crate::models::server::{ServerConfig, Tool};

    fn test_cfg(name: &str) -> ServerConfig {
        serde_json::from_value(serde_json::json!({
            "name": name, "serverType": "stdio", "command": "node",
        }))
        .expect("cfg")
    }

    fn tool(name: &str) -> Tool {
        serde_json::from_value(serde_json::json!({
            "name": name,
            "description": format!("{} desc", name),
            "inputSchema": {"type": "object"},
            "serverName": "od-snap-srv"
        }))
        .expect("tool from json")
    }

    #[tokio::test]
    async fn list_failure_restores_last_known_snapshot() {
        crate::db::ensure_test_pool().await;
        let cfg = test_cfg("od-snap-srv");
        sqlx::query("DELETE FROM capability_snapshots WHERE server_name = 'od-snap-srv'")
            .execute(crate::db::pool())
            .await
            .unwrap();
        sqlx::query("DELETE FROM servers WHERE name = 'od-snap-srv'")
            .execute(crate::db::pool())
            .await
            .unwrap();
        sqlx::query("INSERT INTO servers (id, name) VALUES ('od-snap-srv-id', 'od-snap-srv')")
            .execute(crate::db::pool())
            .await
            .unwrap();

        // 无快照 → 空列表（现状语义不变）。
        let empty = tools_or_snapshot(&cfg, "boom").await;
        assert!(empty.is_empty(), "no snapshot must stay empty");

        // 落一份快照（fingerprint 由 launch_fingerprint 生成，与 load 校验配对）。
        let fp = crate::services::capability_snapshot_service::launch_fingerprint(&cfg);
        crate::services::capability_snapshot_service::save_snapshot(
            "od-snap-srv",
            &fp,
            &[tool("alpha"), tool("beta")],
        )
        .await
        .unwrap();

        let restored = tools_or_snapshot(&cfg, "boom").await;
        assert_eq!(restored.len(), 2, "snapshot tools must be advertised");
        assert_eq!(restored[0].name, "alpha");

        // 指纹不匹配（配置变更后）→ 不得使用旧快照。
        let mut drifted = cfg.clone();
        drifted.args = Some(vec!["--changed".to_string()]);
        let stale = tools_or_snapshot(&drifted, "boom").await;
        assert!(stale.is_empty(), "stale-fingerprint snapshot must not be used");

        sqlx::query("DELETE FROM capability_snapshots WHERE server_name = 'od-snap-srv'")
            .execute(crate::db::pool())
            .await
            .unwrap();
        sqlx::query("DELETE FROM servers WHERE name = 'od-snap-srv'")
            .execute(crate::db::pool())
            .await
            .unwrap();
    }
}
