use crate::{
    auth as auth_util,
    models::{
        auth::{AuthToken, LoginRequest, LoginResponse},
        user::{UserInfo, UserRole},
    },
    services::{config_service, user_service},
};
use tauri::State;
use tokio::sync::Mutex;

/// In-memory session: stores current user token
pub struct SessionState(pub Mutex<Option<AuthToken>>);

/// Check if skipAuth is enabled in config.
/// Defaults to true (desktop): when the config read fails, the frontend enters
/// guest mode while require_admin would reject — a mismatch that breaks
/// settings export / bearer-key management. Migration 0005 seeds this key, so
/// the fallback only triggers on corrupted configs.
pub(crate) async fn is_skip_auth_enabled() -> bool {
    // Use get_strict(): config_service::get() backs up corrupt JSON and returns
    // Ok({}) — an auth-enabled deployment would silently flip to guest mode
    // (skipAuth=true) on bit-rot, propping open every require_admin gate
    // (round 15 review; mirrors http_server's hub_admin_gate). NULL config is
    // still Ok({}) here, so fresh installs keep the default-true behavior.
    match config_service::get_strict().await {
        Ok(c) => c
            .get("routing")
            .and_then(|r| r.get("skipAuth"))
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        // DB read failure: fail CLOSED — an auth-enabled deployment must not
        // have every require_admin gate propped open by a transient DB error
        // (round 14 review). In skipAuth desktops the DB being unreadable
        // breaks every command anyway, so no new lock-out is introduced.
        Err(e) => {
            log::warn!("[auth] skipAuth config read failed ({e}); failing closed (skipAuth=false)");
            false
        }
    }
}

/// Multi-user mode: when off (default), only the fixed admin account can log
/// in — the login page keeps a readonly username and any crafted IPC call
/// naming another user is redirected to "admin" here.
pub(crate) async fn is_multi_user_enabled() -> bool {
    // 免登录模式与多用户体系互斥：skipAuth 开启时多用户一律视为关闭
    //（与 update_system_config 的保存端清零互为双保险）。
    if is_skip_auth_enabled().await {
        return false;
    }
    match config_service::get_strict().await {
        Ok(c) => c
            .get("routing")
            .and_then(|r| r.get("multiUser"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        Err(e) => {
            log::warn!("[auth] multiUser config read failed ({e}); failing closed (multiUser=false)");
            false
        }
    }
}

#[tauri::command]
pub async fn login(
    request: LoginRequest,
    session: State<'_, SessionState>,
) -> Result<LoginResponse, String> {
    // Single-user mode pins the username to the fixed admin account.
    let username = if is_multi_user_enabled().await {
        request.username
    } else {
        "admin".to_string()
    };
    let user = match user_service::find_by_username(&username).await {
        Ok(Some(u)) => Some(u),
        Ok(None) => None,
        Err(e) => return Err(e.to_string()),
    };

    // Constant-time-ish login: when the user doesn't exist, verify against a
    // dummy hash so the response time matches the "wrong password" path
    // (prevents username enumeration via bcrypt timing).
    let (password_hash, user) = match user {
        Some(u) => (u.password_hash.clone(), Some(u)),
        None => (
            // bcrypt hashes are exactly 60 bytes (7-byte prefix + 53 chars);
            // bcrypt::verify rejects any other length in microseconds without
            // running the KDF, which would reintroduce the timing oracle.
            "$2b$12$00000000000000000000000000000000000000000000000000000"
                .to_string(),
            None,
        ),
    };
    let valid = auth_util::verify_password(&request.password, &password_hash)
        // A malformed stored hash (or the dummy) must NOT leak a different
        // error string than the wrong-password path — that difference is a
        // username-enumeration oracle. Treat verify errors as "invalid".
        .unwrap_or(false);

    let Some(user) = user.filter(|_| valid) else {
        return Err("Invalid username or password".to_string());
    };

    // Suspended accounts are rejected after credential verification so the
    // error is unambiguous (and the timing profile stays uniform).
    if user.suspended {
        return Err("Account is suspended".to_string());
    }

    let role_str = match user.role {
        crate::models::user::UserRole::Admin => "admin",
        crate::models::user::UserRole::User => "user",
        crate::models::user::UserRole::Guest => "guest",
    };

    let token = auth_util::issue_token(&user.id, &user.username, role_str, &user.password_hash)
        .map_err(|e| e.to_string())?;

    let mut guard = session.0.lock().await;
    *guard = Some(token.clone());

    // Return the permission list alongside the token so the frontend never
    // has to rely on a second get_current_user round-trip to render menus.
    // 默认密码检测：admin/admin 存续时前端弹强制改密提醒（此前字段从未
    // 设置，弹窗是死代码）。
    let is_using_default_password = user.username == "admin"
        && auth_util::verify_password("admin", &user.password_hash).unwrap_or(false);
    Ok(LoginResponse {
        token,
        permissions: user.permissions,
        is_using_default_password,
    })
}

// Logout user
#[tauri::command]
pub async fn logout(session: State<'_, SessionState>) -> Result<(), String> {
    let mut guard = session.0.lock().await;
    *guard = None;
    Ok(())
}

/// Register a new (non-admin) user. Disabled on desktop: the app ships a
/// fixed admin account and has no open-registration flow — leaving the
/// endpoint ungated would let any local IPC caller create accounts in
/// auth-enabled mode.
#[tauri::command]
pub async fn register(
    username: String,
    password: String,
    session: State<'_, SessionState>,
) -> Result<AuthToken, String> {
    let _ = (username, password, session);
    Err("Registration is disabled in the desktop app".to_string())
}

#[tauri::command]
pub async fn get_current_user(session: State<'_, SessionState>) -> Result<Option<UserInfo>, String> {
    // Clone the token string while holding the lock, then release before any async work
    let token_str = {
        let guard = session.0.lock().await;
        guard.as_ref().map(|t| t.token.clone())
    };
    let Some(token_str) = token_str else {
        // If no token and skipAuth is enabled, return a guest user
        if is_skip_auth_enabled().await {
            let guest_token = auth_util::issue_guest_token().map_err(|e| e.to_string())?;
            let mut guard = session.0.lock().await;
            *guard = Some(guest_token);
            return Ok(Some(UserInfo {
                id: "guest".to_string(),
                username: "guest".to_string(),
                role: UserRole::Guest,
                suspended: false,
                suspended_until: None,
                permissions: None,
                user_groups: None,
                allow_user_skill_import: false,
                allow_stdio_install: false,
                created_at: chrono::Utc::now().to_rfc3339(),
            }));
        }
        return Ok(None);
    };
    let claims = auth_util::verify_token_fresh(&token_str).await.map_err(|e| e.to_string())?;
    let user = user_service::find_by_username(&claims.username)
        .await
        .map_err(|e| e.to_string())?;
    Ok(user.map(UserInfo::from))
}

#[tauri::command]
pub async fn change_password(
    old_password: String,
    new_password: String,
    session: State<'_, SessionState>,
) -> Result<(), String> {
    // Clone the token string while holding the lock, then release before any async work
    let token_str = {
        let guard = session.0.lock().await;
        guard.as_ref().ok_or("Not authenticated")?.token.clone()
    };
    let claims = auth_util::verify_token_fresh(&token_str).await.map_err(|e| e.to_string())?;

    let user = user_service::find_by_username(&claims.username)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("User not found")?;

    // Verify errors (corrupt hash) must read as "incorrect", not a
    // distinguishable InvalidHash oracle — same decision as login (round 14).
    let valid = auth_util::verify_password(&old_password, &user.password_hash).unwrap_or(false);
    if !valid {
        return Err("Current password is incorrect".to_string());
    }

    user_service::update_password(&user.id, &new_password)
        .await
        .map_err(|e| e.to_string())?;

    // 改密使 session_version 立即失配：不重签的话当前会话在下一次
    // get_current_user 就被踢出（用户看到"修改成功"后 2s 被甩到登录页）。
    // 重签并写回 SessionState，参照 update_user 自改名的处理。
    let role_str = match user.role {
        crate::models::user::UserRole::Admin => "admin",
        crate::models::user::UserRole::User => "user",
        crate::models::user::UserRole::Guest => "guest",
    };
    let fresh = user_service::find_by_username(&user.username)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("User not found")?;
    let new_token = auth_util::issue_token(&fresh.id, &fresh.username, role_str, &fresh.password_hash)
        .map_err(|e| e.to_string())?;
    {
        let mut guard = session.0.lock().await;
        *guard = Some(new_token);
    }
    Ok(())
}
