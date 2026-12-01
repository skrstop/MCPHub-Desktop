use tauri::State;

use crate::commands::auth::SessionState;
use crate::{models::group::{Group, GroupPayload, GroupPage}, services::group_service};

#[tauri::command]
pub async fn list_groups(session: State<'_, SessionState>) -> Result<Vec<Group>, String> {
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?;
    let groups = group_service::list_all().await.map_err(|e| e.to_string())?;
    Ok(match &principal {
        // admin/免登录全可见；非 admin 按归属过滤（多用户体系第二层门控）
        Some(p) if p.is_admin => groups,
        Some(p) => groups
            .into_iter()
            .filter(|g| crate::services::data_scope::group_visible(p, g))
            .collect(),
        None => Vec::new(),
    })
}

/// Reject names that would make the group unreachable or ambiguous via the
/// MCP scope paths: empty/whitespace-only, names containing `/` (scope
/// separator — `/mcp/{group}` would truncate and silently yield an empty
/// tools/list), and leading `$` (`$smart` is the reserved meta scope).
fn validate_group_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("group name cannot be empty".to_string());
    }
    if name.contains('/') {
        return Err("group name cannot contain '/'".to_string());
    }
    if name.starts_with('$') {
        return Err("group name cannot start with '$' (reserved for $smart)".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn add_group(
    session: State<'_, SessionState>,
    payload: GroupPayload,
) -> Result<Group, String> {
    crate::commands::config::require_access(&session, "groups.manage").await?;
    validate_group_name(&payload.name)?;
    // 归属注入：owner=创建者（admin/免登录创建的归 admin）；普通用户强制本人
    let mut payload = payload;
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    if principal.is_admin {
        if payload.owner.is_none() {
            payload.owner = Some(principal.username.clone());
        }
    } else {
        payload.owner = Some(principal.username.clone());
    }
    group_service::create(&payload).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_group(
    session: State<'_, SessionState>,
    id: String,
    mut payload: GroupPayload,
) -> Result<Group, String> {
    crate::commands::config::require_access(&session, "groups.manage").await?;
    validate_group_name(&payload.name)?;
    // 归属守卫：仅 owner 或 admin 可改；普通用户不能改归属
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("Not authenticated")?;
        if let Some(prev) = group_service::find_by_name_or_id(&id).await.map_err(|e| e.to_string())? {
            if !crate::services::data_scope::can_edit_group(&principal, &prev) {
                return Err("Permission denied".to_string());
            }
            if !principal.is_admin {
                payload.owner = prev.owner.clone();
            }
        }
    }
    group_service::update(&id, &payload).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_group(
    session: State<'_, SessionState>,
    id: String,
) -> Result<(), String> {
    crate::commands::config::require_access(&session, "groups.manage").await?;
    // 归属守卫：仅 owner 或 admin 可删
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("Not authenticated")?;
        if let Some(prev) = group_service::find_by_name_or_id(&id).await.map_err(|e| e.to_string())? {
            if !crate::services::data_scope::can_edit_group(&principal, &prev) {
                return Err("Permission denied".to_string());
            }
        }
    }
    group_service::delete(&id).await.map_err(|e| e.to_string())
}

/// Paginated group search (name/description substring, empty = all).
/// `page` is 0-based. Backs the ServerForm group dropdown.
#[tauri::command]
pub async fn search_groups(
    session: State<'_, SessionState>,
    search_key: String,
    page: u32,
    page_size: u32,
) -> Result<GroupPage, String> {
    let mut result = group_service::search_paged(&search_key, page, page_size)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(p) = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
    {
        if !p.is_admin {
            result.items.retain(|g| crate::services::data_scope::group_visible(&p, g));
            result.total = result.items.len() as u64;
        }
    }
    Ok(result)
}
