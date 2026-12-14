//! Per-principal upstream client pool (P3-6 personal upstream OAuth).
//!
//! Mirrors `session_pool` but keys clients by `(username, server_name)`:
//! a logged-in user with their own upstream OAuth grant gets a dedicated
//! connection built with THEIR token; admin/skipAuth and servers without a
//! personal grant keep using the shared pool (`pool.rs`) — the single-user
//! status quo is just the degenerate one-principal case of this model.
//!
//! Lifecycle: entries live until evicted (connection-class failure, server
//! disable/delete, personal grant disconnect). No idle reaper — desktop
//! principals are few and remote connections are cheap.

use super::client::McpClient;
use super::pool;
use crate::models::server::ToolCallResult;
use crate::services::{app_logger, server_service};
use anyhow::{anyhow, Result};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
};
use tokio::sync::{Mutex, RwLock};
use tokio::time::{timeout, Duration};

/// Connect timeout for a freshly created principal client (matches the shared
/// pool's 120s budget).
const CONNECT_TIMEOUT: Duration = Duration::from_secs(120);

type PrincipalKey = (String, String); // (username, server_name)

type Store = Arc<RwLock<HashMap<PrincipalKey, Arc<Mutex<McpClient>>>>>;

static PRINCIPAL_CLIENTS: OnceLock<Store> = OnceLock::new();

fn store() -> &'static Store {
    PRINCIPAL_CLIENTS.get_or_init(|| Arc::new(RwLock::new(HashMap::new())))
}

type CreateLocks = Arc<Mutex<HashMap<PrincipalKey, Arc<Mutex<()>>>>>;

static CREATE_LOCKS: OnceLock<CreateLocks> = OnceLock::new();

fn create_locks() -> &'static CreateLocks {
    CREATE_LOCKS.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

/// Whether tool calls from `username` to `server_name` must use a
/// principal-isolated client: true only when the user has their own upstream
/// OAuth grant (a personal token row exists). Admin/skipAuth ('admin') always
/// use the shared pool — the global grant IS the admin grant.
pub async fn needs_principal_client(username: &str, server_name: &str) -> bool {
    if username == "admin" || username.is_empty() {
        return false;
    }
    if crate::services::oauth_upstream::has_credentials_for(server_name, username).await {
        return true;
    }
    // 个人凭据绑定（credentialTemplate 槽位/自定义字段）也要按用户注入；
    // 共享客户端是 admin 身份，装不下别的用户的值 → 需要独立客户端。
    !crate::services::user_prefs::credentials_for_connection(username, server_name)
        .await
        .is_empty()
}

/// Routing entry: call a tool as the given principal. `principal` is the
/// username when the request acts as a personal identity (user-kind bearer
/// key owner); None/'admin' → shared pool (status quo). Routes to the
/// principal pool only when that user holds their own upstream OAuth grant.
pub async fn call_tool_for_principal(
    principal: Option<&str>,
    server_name: &str,
    tool: &str,
    arguments: Value,
) -> Result<ToolCallResult> {
    if let Some(user) = principal.filter(|u| !u.is_empty() && *u != "admin") {
        if needs_principal_client(user, server_name).await {
            return call_tool_as_principal(user, server_name, tool, arguments, None).await;
        }
    }
    // 非 admin 主体把用户名透传给内置通道（技能工具按 skill_visible 过滤，
    // 防跨用户越权读；admin/None 保持全库面）。
    pool::call_tool_for_viewer(server_name, tool, arguments, principal).await
}

/// Get-or-create the principal client for (username, server_name) and call
/// `tool`. On a connection-class failure the entry is evicted so the next
/// call rebuilds with fresh tokens.
pub async fn call_tool_as_principal(
    username: &str,
    server_name: &str,
    tool: &str,
    arguments: Value,
    elicitation: Option<crate::mcp::elicitation::ElicitationRelay>,
) -> Result<ToolCallResult> {
    let arguments = crate::services::server_tool_config_service::strip_hidden_arguments(
        server_name, tool, arguments,
    )
    .await;
    let key = (username.to_string(), server_name.to_string());

    // Fast path: cached client.
    {
        let map = store().read().await;
        if let Some(client_arc) = map.get(&key) {
            let client_arc = client_arc.clone();
            drop(map);
            return run_call(&key, &client_arc, tool, arguments, elicitation).await;
        }
    }

    // Slow path: serialize creation per key.
    let create_lock = {
        let mut locks = create_locks().lock().await;
        locks
            .entry(key.clone())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    let _guard = create_lock.lock().await;

    // Double-check after the lock.
    {
        let map = store().read().await;
        if let Some(client_arc) = map.get(&key) {
            let client_arc = client_arc.clone();
            drop(map);
            return run_call(&key, &client_arc, tool, arguments, elicitation).await;
        }
    }

    let cfg = server_service::get_by_name(server_name)
        .await
        .map_err(|e| anyhow!("Failed to load config for '{}': {}", server_name, e))?
        .ok_or_else(|| anyhow!("Server '{}' not found", server_name))?;

    let client = match build_and_connect(&cfg, username).await {
        Ok(c) => c,
        Err(e) => {
            log::warn!(
                "[principal-pool] Connect failed for {} -> {}: {}",
                username, server_name, e
            );
            return Err(e);
        }
    };
    let client_arc = Arc::new(Mutex::new(client));

    // Server must still be enabled/registered (mirrors session_pool).
    match server_service::get_by_name(server_name).await {
        Ok(Some(cfg)) if cfg.enabled => {}
        _ => {
            let _ = client_arc.lock().await.disconnect().await;
            return Err(anyhow!("Server '{server_name}' is disabled or removed"));
        }
    }
    {
        let mut map = store().write().await;
        map.insert(key.clone(), client_arc.clone());
    }
    log::info!(
        "[principal-pool] Created principal client for {} -> {}",
        username, server_name
    );

    run_call(&key, &client_arc, tool, arguments, elicitation).await
}

async fn build_and_connect(
    cfg: &crate::models::server::ServerConfig,
    username: &str,
) -> Result<McpClient> {
    let mut client = pool::build_client_for(cfg, username).await?;
    match timeout(CONNECT_TIMEOUT, client.connect()).await {
        Ok(Ok(())) => Ok(client),
        Ok(Err(e)) => {
            let _ = client.disconnect().await;
            Err(e)
        }
        Err(_) => {
            let _ = client.disconnect().await;
            Err(anyhow!(
                "Principal client connect timed out after {}s",
                CONNECT_TIMEOUT.as_secs()
            ))
        }
    }
}

async fn run_call(
    key: &PrincipalKey,
    client_arc: &Arc<Mutex<McpClient>>,
    tool: &str,
    arguments: Value,
    elicitation: Option<crate::mcp::elicitation::ElicitationRelay>,
) -> Result<ToolCallResult> {
    let result = {
        let client = client_arc.lock().await;
        let _elicitation_guard = match elicitation.as_ref().zip(client.elicitation_slot()) {
            Some((relay, slot)) => {
                if let Some(notify_slot) = client.elicitation_notify_slot() {
                    if let Ok(mut g) = notify_slot.lock() {
                        *g = relay.notify_fn();
                    }
                }
                Some(crate::mcp::elicitation::SlotClearGuard::set(&slot, relay.clone()))
            }
            None => None,
        };
        client.call_tool(tool, arguments).await
    };
    match result {
        Ok(r) => Ok(r),
        Err(e) => {
            // Evict only on a broken connection (mirrors session_pool).
            let still_connected = client_arc.lock().await.is_connected();
            if still_connected {
                return Err(e);
            }
            let mut map = store().write().await;
            let evict = map
                .get(key)
                .map(|c| Arc::ptr_eq(c, client_arc))
                .unwrap_or(false);
            if evict {
                map.remove(key);
            }
            drop(map);
            let mut client = client_arc.lock().await;
            let _ = client.disconnect().await;
            Err(e)
        }
    }
}

/// Disconnect and drop the principal's client for a server (personal grant
/// disconnected / rotated).
pub async fn evict_principal(username: &str, server_name: &str) {
    let key = (username.to_string(), server_name.to_string());
    let client_arc = {
        let mut map = store().write().await;
        map.remove(&key)
    };
    if let Some(client_arc) = client_arc {
        // 有界等待（同 pool::disconnect_server_inner）：凭据轮换/驱逐命令
        // 不应被在途慢调用挂起；超时转后台 disconnect。
        const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(5);
        let locked = tokio::time::timeout(LOCK_WAIT, client_arc.lock()).await;
        match locked {
            Ok(mut c) => {
                let _ = c.disconnect().await;
            }
            Err(_) => {
                drop(locked);
                log::warn!("[principal-pool] client busy; deferring evict disconnect to background for {} -> {}", username, server_name);
                tokio::spawn(async move {
                    let mut c = client_arc.lock().await;
                    let _ = c.disconnect().await;
                });
            }
        }
        log::info!("[principal-pool] Evicted principal client for {} -> {}", username, server_name);
    }
}

/// Disconnect and drop ALL principal clients for a server (server
/// disabled/deleted/config changed).
pub async fn cleanup_server(server_name: &str) {
    let victims: Vec<PrincipalKey> = {
        let map = store().read().await;
        map.keys()
            .filter(|(_, s)| s == server_name)
            .cloned()
            .collect()
    };
    for key in victims {
        evict_principal(&key.0, &key.1).await;
    }
}

/// Disconnect and drop ALL principal clients for a user (user deleted /
/// suspended / credentials cascade).
pub async fn cleanup_user(username: &str) {
    let victims: Vec<PrincipalKey> = {
        let map = store().read().await;
        map.keys()
            .filter(|(u, _)| u == username)
            .cloned()
            .collect()
    };
    for key in victims {
        evict_principal(&key.0, &key.1).await;
    }
}

/// Test/teardown helper: drop everything.
pub async fn cleanup_all() {
    let keys: Vec<PrincipalKey> = {
        let map = store().read().await;
        map.keys().cloned().collect()
    };
    for (u, s) in keys {
        evict_principal(&u, &s).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn admin_never_uses_principal_pool() {
        assert!(!needs_principal_client("admin", "any-server").await);
        assert!(!needs_principal_client("", "any-server").await);
    }

    #[tokio::test]
    async fn user_without_grant_uses_shared_pool() {
        // 唯一随机对：共享测试 DB 下并行测试可能写入同名行（50 轮验证
        // 偶发），固定 fixture 名不可靠；uuid 后缀保证该对绝无存量凭据。
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        assert!(
            !needs_principal_client(&format!("someone-{suffix}"), &format!("no-such-server-{suffix}"))
                .await
        );
    }
}
