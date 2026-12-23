//! 用户偏好 + 用户凭据命令（P3）。
//!
//! 权限口径：
//! - 本人读写自己的偏好/凭据（登录用户；免登录=admin）。
//! - admin 可代管任意用户的凭据（`target_username` 参数）。
//! - multiUser 关闭：仅 admin（登录已钉死 admin，自然满足）。

use tauri::State;

use crate::commands::auth::SessionState;
use crate::services::user_prefs::{self, CredentialBinding};

/// 解析当前操作者（免登录=admin）。
async fn actor(session: &State<'_, SessionState>) -> Result<String, String> {
    let principal = crate::services::data_scope::principal_from_session(session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    Ok(principal.username)
}

/// 解析目标用户：admin 可代管他人；非 admin 强制本人。
async fn resolve_target(
    session: &State<'_, SessionState>,
    target_username: Option<String>,
) -> Result<String, String> {
    let principal = crate::services::data_scope::principal_from_session(session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    match target_username {
        Some(t) if t != principal.username => {
            if !principal.is_admin {
                return Err("Permission denied".to_string());
            }
            Ok(t)
        }
        _ => Ok(principal.username),
    }
}

// ─────────────────────────── user_configs ───────────────────────────

#[tauri::command]
pub async fn get_user_config(
    session: State<'_, SessionState>,
    target_username: Option<String>,
) -> Result<serde_json::Value, String> {
    let target = resolve_target(&session, target_username).await?;
    user_prefs::get_user_config(&target).await
}

#[tauri::command]
pub async fn set_user_config(
    session: State<'_, SessionState>,
    config: serde_json::Value,
    target_username: Option<String>,
) -> Result<(), String> {
    let target = resolve_target(&session, target_username).await?;
    user_prefs::set_user_config(&target, config).await
}

// ───────────────────────── credential_bindings ─────────────────────────

#[tauri::command]
pub async fn list_user_credentials(
    session: State<'_, SessionState>,
    target_username: Option<String>,
) -> Result<Vec<CredentialBinding>, String> {
    let target = resolve_target(&session, target_username).await?;
    user_prefs::list_credentials(&target).await
}

#[tauri::command]
pub async fn set_user_credential(
    session: State<'_, SessionState>,
    server_name: String,
    cred_name: String,
    cred_value: String,
    target_username: Option<String>,
) -> Result<(), String> {
    let target = resolve_target(&session, target_username).await?;
    user_prefs::set_credential(&target, &server_name, &cred_name, &cred_value).await?;
    // 凭据轮换：principal 独立客户端在连接时把绑定值烘进 env/headers/args/url,
    // 不驱逐则旧值一直被注入（已删除/已改的凭据继续对上游生效）。
    crate::mcp::principal_pool::evict_principal(&target, &server_name).await;
    Ok(())
}

#[tauri::command]
pub async fn delete_user_credential(
    session: State<'_, SessionState>,
    server_name: String,
    cred_name: String,
    target_username: Option<String>,
) -> Result<bool, String> {
    let target = resolve_target(&session, target_username).await?;
    let removed = user_prefs::delete_credential(&target, &server_name, &cred_name).await?;
    // 删除后同样驱逐（旧值不得继续注入）。
    crate::mcp::principal_pool::evict_principal(&target, &server_name).await;
    Ok(removed)
}

#[tauri::command]
pub async fn copy_user_credentials(
    session: State<'_, SessionState>,
    src_server: String,
    dst_server: String,
    target_username: Option<String>,
) -> Result<usize, String> {
    let target = resolve_target(&session, target_username).await?;
    let copied = user_prefs::copy_credentials_to_server(&target, &src_server, &dst_server).await?;
    if copied > 0 {
        crate::mcp::principal_pool::evict_principal(&target, &dst_server).await;
    }
    Ok(copied)
}

/// 掩码预览不暴露完整值；「取用」路径（把凭据注入上游连接）由 admin/本人
/// 显式触发时返回完整值。桌面当前凭据仅存储展示，注入随个人上游 OAuth
/// （P3-6）一起接入；此命令为 admin 代管视图的完整值读取口。
#[tauri::command]
pub async fn reveal_user_credential(
    session: State<'_, SessionState>,
    server_name: String,
    cred_name: String,
    target_username: Option<String>,
) -> Result<String, String> {
    let actor_name = actor(&session).await?;
    let target = resolve_target(&session, target_username).await?;
    // 仅本人或 admin 可取完整值（resolve_target 已保证 target==本人或 admin）
    let _ = actor_name;
    let _bindings = user_prefs::list_credentials(&target).await?;
    // list 返回的是掩码；完整值需单独查询
    crate::services::user_prefs::reveal_credential(&target, &server_name, &cred_name).await
}
