//! #1777 用户组命令层（薄壳）：require_admin 门 -> service 透传 ->
//! UserGroupError -> Err(String) -> 审计。零业务逻辑（校验/级联/投影全在 service）。

use crate::commands::auth::SessionState;
use crate::commands::config::require_admin;
use crate::models::user_group::{UserGroupMember, UserGroupSummary};
use crate::services::{app_logger, user_group_service};
use tauri::State;

/// 审计落 app_log（4 处共用；禁止各命令自拼 format 串）。
fn audit_user_group(action: &str, detail: &str) {
    app_logger::log_to_db("info", &format!("[user_group] {action} {detail}"));
}

/// actor 提取（照抄 commands/users.rs::set_user_suspended 头部；空则空串）。
async fn current_actor(session: &State<'_, SessionState>) -> String {
    let guard = session.0.lock().await;
    guard
        .as_ref()
        .and_then(|t| crate::auth::verify_token(&t.token).ok())
        .map(|c| c.username)
        .unwrap_or_default()
}

#[tauri::command]
pub async fn list_user_groups(
    session: State<'_, SessionState>,
) -> Result<Vec<UserGroupSummary>, String> {
    require_admin(&session).await?;
    user_group_service::list_user_groups()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_user_group(
    session: State<'_, SessionState>,
    name: String,
) -> Result<UserGroupSummary, String> {
    require_admin(&session).await?;
    user_group_service::get_user_group(&name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_user_group(
    session: State<'_, SessionState>,
    name: String,
    description: Option<String>,
) -> Result<UserGroupSummary, String> {
    require_admin(&session).await?;
    let actor = current_actor(&session).await;
    let created = user_group_service::create_user_group(&name, description.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    audit_user_group("create", &format!("name='{}' by {}", created.name, actor));
    Ok(created)
}

#[tauri::command]
pub async fn update_user_group(
    session: State<'_, SessionState>,
    name: String,
    new_name: Option<String>,
    description: Option<String>,
) -> Result<UserGroupSummary, String> {
    require_admin(&session).await?;
    let actor = current_actor(&session).await;
    let updated = user_group_service::update_user_group(&name, new_name.as_deref(), description.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    let detail = match new_name.as_deref() {
        Some(new) if new != name => format!("name='{}' -> '{}' by {}", name, updated.name, actor),
        _ => format!("name='{}' by {}", updated.name, actor),
    };
    audit_user_group("update", &detail);
    Ok(updated)
}

#[tauri::command]
pub async fn delete_user_group(
    session: State<'_, SessionState>,
    name: String,
) -> Result<(), String> {
    require_admin(&session).await?;
    let actor = current_actor(&session).await;
    user_group_service::delete_user_group(&name)
        .await
        .map_err(|e| e.to_string())?;
    audit_user_group("delete", &format!("name='{}' by {}", name, actor));
    Ok(())
}

#[tauri::command]
pub async fn get_user_group_members(
    session: State<'_, SessionState>,
    name: String,
) -> Result<Vec<UserGroupMember>, String> {
    require_admin(&session).await?;
    user_group_service::list_user_group_members(&name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_user_group_members(
    session: State<'_, SessionState>,
    name: String,
    usernames: Vec<String>,
) -> Result<Vec<UserGroupMember>, String> {
    require_admin(&session).await?;
    let actor = current_actor(&session).await;
    let members = user_group_service::set_user_group_members(&name, &usernames, Some(&actor))
        .await
        .map_err(|e| e.to_string())?;
    audit_user_group(
        "members.update",
        &format!("name='{}' count={} by {}", name, members.len(), actor),
    );
    Ok(members)
}
