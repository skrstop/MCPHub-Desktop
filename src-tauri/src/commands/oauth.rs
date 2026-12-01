//! OAuth Tauri commands (v1.1.1004 §A4).
//!
//! Thin admin-gated wrappers over `services::oauth_upstream`:
//! - `oauth_connect`: start the authorization flow (discovery + registration +
//!   PKCE + system browser + loopback listener). The flow completes
//!   asynchronously; the frontend listens for `server://oauth-connected` /
//!   `server://oauth-error` events.
//! - `oauth_disconnect`: clear stored credentials/pending state.
//! - `get_server_oauth_status`: persisted flow status (disabled/pending/
//!   connected/error) for the server card badge.

use tauri::State;

use crate::commands::config::require_admin;
use crate::models::server::ServerConfig;
use crate::services::{oauth_upstream, server_service};

/// Start the OAuth authorization flow for a server. The upstream URL is read
/// from the stored config; the optional `challenge` (a captured
/// `WWW-Authenticate` value) seeds discovery when the frontend passes one.
#[tauri::command]
pub async fn oauth_connect(
    session: State<'_, crate::commands::auth::SessionState>,
    server_name: String,
    challenge: Option<String>,
) -> Result<String, String> {
    require_admin(&session).await?;

    let cfg: ServerConfig = server_service::get_by_name(&server_name)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Server '{server_name}' not found"))?;

    let oauth_cfg = cfg
        .oauth
        .as_ref()
        .ok_or_else(|| format!("Server '{server_name}' has no OAuth configuration"))?;
    if oauth_cfg.access_token.as_deref().map_or(false, |t| !t.is_empty()) {
        return Err(format!(
            "Server '{server_name}' uses a static access token; clear it in the server form to use the authorization flow"
        ));
    }
    let upstream_url = cfg
        .url
        .clone()
        .filter(|u| !u.is_empty())
        .ok_or_else(|| format!("Server '{server_name}' has no upstream URL (OAuth applies to sse/streamable-http/openapi servers)"))?;

    oauth_upstream::start_authorization(&server_name, &upstream_url, oauth_cfg, challenge.as_deref())
        .await
        .map(|_| format!("authorization started for '{server_name}'"))
        .map_err(|e| e.to_string())
}

/// Clear stored OAuth credentials / pending authorization state for a server.
#[tauri::command]
pub async fn oauth_disconnect(
    session: State<'_, crate::commands::auth::SessionState>,
    server_name: String,
) -> Result<(), String> {
    require_admin(&session).await?;
    oauth_upstream::disconnect(&server_name).await
}

/// Persisted OAuth flow status for a server: disabled | pending | connected | error.
#[tauri::command]
pub async fn get_server_oauth_status(
    session: State<'_, crate::commands::auth::SessionState>,
    server_name: String,
) -> Result<String, String> {
    require_admin(&session).await?;
    Ok(oauth_upstream::status_of(&server_name).await)
}

// ── Personal upstream OAuth (P3-6, upstream #1503/#1546 parity) ─────────────

/// Resolve the acting principal username from the session: skipAuth → 'admin'
/// (the global grant owner); logged-in user → their username.
async fn principal_username(session: &crate::commands::auth::SessionState) -> Result<String, String> {
    if crate::commands::auth::is_skip_auth_enabled().await {
        return Ok("admin".to_string());
    }
    let token_str = {
        let guard = session.0.lock().await;
        guard.as_ref().ok_or("Not authenticated")?.token.clone()
    };
    let claims = crate::auth::verify_token_fresh(&token_str)
        .await
        .map_err(|e| e.to_string())?;
    Ok(claims.username)
}

/// Start a PERSONAL upstream OAuth flow: the grant is stored under
/// (server, current user). Any logged-in user may connect their own account;
/// admin's personal flow writes the 'admin' row (the global grant).
#[tauri::command]
pub async fn personal_oauth_connect(
    session: State<'_, crate::commands::auth::SessionState>,
    server_name: String,
    challenge: Option<String>,
) -> Result<String, String> {
    let username = principal_username(&session).await?;
    let cfg: ServerConfig = server_service::get_by_name(&server_name)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Server '{server_name}' not found"))?;
    let oauth_cfg = cfg
        .oauth
        .as_ref()
        .ok_or_else(|| format!("Server '{server_name}' has no OAuth configuration"))?;
    if oauth_cfg.access_token.as_deref().map_or(false, |t| !t.is_empty()) {
        return Err(format!(
            "Server '{server_name}' uses a static access token; personal OAuth does not apply"
        ));
    }
    let upstream_url = cfg
        .url
        .clone()
        .filter(|u| !u.is_empty())
        .ok_or_else(|| format!("Server '{server_name}' has no upstream URL"))?;
    oauth_upstream::start_authorization_for(
        &server_name,
        &username,
        &upstream_url,
        oauth_cfg,
        challenge.as_deref(),
    )
    .await
    .map(|_| format!("personal authorization started for '{server_name}'"))
    .map_err(|e| e.to_string())
}

/// Personal flow status for the CURRENT user: disabled | pending | connected | error.
#[tauri::command]
pub async fn get_personal_oauth_status(
    session: State<'_, crate::commands::auth::SessionState>,
    server_name: String,
) -> Result<String, String> {
    let username = principal_username(&session).await?;
    Ok(oauth_upstream::status_of_for(&server_name, &username).await)
}

/// Disconnect the CURRENT user's personal grant (admin clears the global grant).
#[tauri::command]
pub async fn personal_oauth_disconnect(
    session: State<'_, crate::commands::auth::SessionState>,
    server_name: String,
) -> Result<(), String> {
    let username = principal_username(&session).await?;
    oauth_upstream::disconnect_for(&server_name, &username).await?;
    crate::mcp::principal_pool::evict_principal(&username, &server_name).await;
    Ok(())
}

// ── OAuth Provider client management (v1.1.1004 §B4) ────────────────────────

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthClientInfo {
    pub client_id: String,
    pub name: String,
    pub redirect_uris: Vec<String>,
    pub scopes: Vec<String>,
    pub created_at: i64,
    pub revoked: bool,
    /// 归属（多用户体系）：创建者 username。
    pub owner: String,
}

#[tauri::command]
pub async fn list_oauth_clients(
    session: State<'_, crate::commands::auth::SessionState>,
) -> Result<Vec<OAuthClientInfo>, String> {
    require_admin(&session).await?;
    let clients = crate::services::oauth_provider::list_clients().await?;
    Ok(clients
        .into_iter()
        .map(|c| OAuthClientInfo {
            redirect_uris: serde_json::from_str(&c.redirect_uris).unwrap_or_default(),
            scopes: c.scopes.split_whitespace().map(|s| s.to_string()).collect(),
            client_id: c.client_id,
            name: c.name,
            created_at: c.created_at,
            revoked: c.revoked,
            owner: c.owner,
        })
        .collect())
}

/// 撤销对某 client 的授权记忆（#1461）：下次该 client 请求授权时重新弹出
/// 同意页。admin 专用（与 revoke_oauth_client 同权限面）。
#[tauri::command]
pub async fn revoke_oauth_consent(
    session: State<'_, crate::commands::auth::SessionState>,
    client_id: String,
) -> Result<bool, String> {
    require_admin(&session).await?;
    crate::services::oauth_provider::revoke_approvals(&client_id).await?;
    Ok(true)
}

#[tauri::command]
pub async fn revoke_oauth_client(
    session: State<'_, crate::commands::auth::SessionState>,
    client_id: String,
) -> Result<bool, String> {
    require_admin(&session).await?;
    // 归属守卫：admin 可代管全部；此处调用方恒为 admin（require_admin），
    // 保留守卫语义与 bearer keys 一致以便未来放开非 admin 管理。
    crate::services::oauth_provider::revoke_client(&client_id).await
}
