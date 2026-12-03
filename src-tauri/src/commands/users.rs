use crate::{auth, commands::config::require_admin, commands::auth::SessionState, models::user::{UserInfo, UserPayload}, services::user_service};
use tauri::State;

#[tauri::command]
pub async fn list_users(session: State<'_, SessionState>) -> Result<Vec<UserInfo>, String> {
    require_admin(&session).await?;
    user_service::list_all().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn add_user(session: State<'_, SessionState>, payload: UserPayload) -> Result<UserInfo, String> {
    require_admin(&session).await?;
    user_service::create(&payload).await.map_err(|e| e.to_string())
}

/// Update payload: user info plus an optional re-issued session token when
/// the caller renamed their own account (session_version embeds the username,
/// so the old token stops verifying after a self-rename).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateUserResult {
    #[serde(flatten)]
    pub user: UserInfo,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
}

/// Update a user by username. Supports renaming (new_username), changing role
/// (isAdmin), password, and per-domain permissions.
#[tauri::command]
pub async fn update_user(
    session: State<'_, SessionState>,
    username: String,
    is_admin: Option<bool>,
    new_password: Option<String>,
    permissions: Option<Vec<String>>,
    new_username: Option<String>,
    user_groups: Option<Vec<String>>,
    allow_user_skill_import: Option<bool>,
    allow_stdio_install: Option<bool>,
) -> Result<UpdateUserResult, String> {
    require_admin(&session).await?;
    // admin 是系统保留账户：任何模式下都禁止改名（登录/种子/单用户钉名
    // 都依赖它），只能改密码等其他字段。
    if let Some(nu) = &new_username {
        if username == "admin" && nu != "admin" {
            return Err("The 'admin' account is reserved and cannot be renamed".to_string());
        }
    }
    let result = user_service::update_by_username(
        &username,
        is_admin,
        new_password.as_deref(),
        permissions.as_ref(),
        new_username.as_deref(),
        user_groups.as_ref(),
        allow_user_skill_import,
        allow_stdio_install,
    )
    .await
    .map_err(|e| e.to_string())?;
    // Self-rename: re-issue the session token (and swap it into the in-memory
    // session) so the acting admin stays logged in.
    let token = if username == result.username {
        None
    } else {
        let actor = {
            let guard = session.0.lock().await;
            guard.as_ref().and_then(|t| auth::verify_token(&t.token).ok()).map(|c| c.username)
        };
        if actor.as_deref() == Some(username.as_str()) {
            let role_str = match result.role {
                crate::models::user::UserRole::Admin => "admin",
                crate::models::user::UserRole::User => "user",
                crate::models::user::UserRole::Guest => "guest",
            };
            let fresh = user_service::find_by_username(&result.username)
                .await
                .ok()
                .flatten();
            if let Some(u) = fresh {
                let t = auth::issue_token(&u.id, &u.username, role_str, &u.password_hash).ok();
                if let Some(t) = &t {
                    let mut guard = session.0.lock().await;
                    *guard = Some(t.clone());
                }
                t.map(|t| t.token)
            } else {
                None
            }
        } else {
            None
        }
    };
    Ok(UpdateUserResult { user: result, token })
}

/// Delete a user by username.
#[tauri::command]
pub async fn delete_user(session: State<'_, SessionState>, username: String) -> Result<(), String> {
    require_admin(&session).await?;
    // 自我保护（上游 parity）：不能删除自己的账号——admin 删掉自己会立刻
    // 失去会话且用户管理不可达。
    {
        let actor = {
            let guard = session.0.lock().await;
            guard
                .as_ref()
                .and_then(|t| auth::verify_token(&t.token).ok())
                .map(|c| c.username)
                .unwrap_or_default()
        };
        if !actor.is_empty() && actor == username {
            return Err("cannot delete your own account".to_string());
        }
    }
    user_service::delete_by_username(&username).await.map_err(|e| e.to_string())
}

/// Reversibly suspend / unsuspend a user (origin #1588 parity).
#[tauri::command]
pub async fn set_user_suspended(
    session: State<'_, SessionState>,
    username: String,
    suspended: bool,
    suspended_until: Option<String>,
) -> Result<UserInfo, String> {
    require_admin(&session).await?;
    let actor = {
        let guard = session.0.lock().await;
        guard
            .as_ref()
            .and_then(|t| auth::verify_token(&t.token).ok())
            .map(|c| c.username)
            .unwrap_or_default()
    };
    user_service::set_suspended_until(&actor, &username, suspended, suspended_until)
        .await
        .map_err(|e| e.to_string())
}
