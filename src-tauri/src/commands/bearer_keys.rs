use crate::{
    models::bearer_key::{BearerKey, BearerKeyPayload},
    services::bearer_key_service,
};
use tauri::State;
use crate::commands::auth::SessionState;

#[tauri::command]
pub async fn list_bearer_keys(
    session: State<'_, SessionState>,
) -> Result<Vec<BearerKey>, String> {
    // 权限点：settings.bearerKeys（admin/免登录放行）
    crate::commands::config::require_access(&session, "settings.bearerKeys").await?;
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    let keys = bearer_key_service::list_all().await.map_err(|e| e.to_string())?;
    // 非 admin 只能看到自己的个人 key（system key 与他人 key 隐藏）
    Ok(if principal.is_admin {
        keys
    } else {
        keys.into_iter()
            .filter(|k| k.kind == "user" && k.owner == principal.username)
            .collect()
    })
}

#[tauri::command]
pub async fn create_bearer_key(
    session: State<'_, SessionState>,
    mut payload: BearerKeyPayload,
) -> Result<BearerKey, String> {
    crate::commands::config::require_access(&session, "settings.bearerKeys").await?;
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    if principal.is_admin {
        // admin 缺省建 system key；可代管个人 key（指定 kind/owner）
        if payload.kind.is_none() {
            payload.kind = Some("system".to_string());
        }
        if payload.owner.is_none() {
            payload.owner = Some("admin".to_string());
        }
    } else {
        // 普通用户只能建自己的个人 key（归属强制本人，不可指定）
        payload.kind = Some("user".to_string());
        payload.owner = Some(principal.username.clone());
    }
    bearer_key_service::create(&payload)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_bearer_key(
    session: State<'_, SessionState>,
    id: String,
    payload: BearerKeyPayload,
) -> Result<BearerKey, String> {
    crate::commands::config::require_access(&session, "settings.bearerKeys").await?;
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    bearer_key_service::ensure_can_manage_key(&principal, &id).await?;
    bearer_key_service::update(&id, &payload)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Bearer key '{}' not found", id))
}

#[tauri::command]
pub async fn delete_bearer_key(
    session: State<'_, SessionState>,
    id: String,
) -> Result<bool, String> {
    crate::commands::config::require_access(&session, "settings.bearerKeys").await?;
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    bearer_key_service::delete_bearer_key_service(&id, &principal).await
}
