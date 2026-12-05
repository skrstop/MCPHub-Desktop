use crate::{
    commands::auth::SessionState,
    models::resource::{BuiltinResource, BuiltinResourcePayload, ResourcePage},
    services::resource_service,
};
use tauri::State;

#[tauri::command]
pub async fn list_builtin_resources(session: State<'_, SessionState>) -> Result<Vec<BuiltinResource>, String> {
    // Read op: backend enforcement of the `resources` permission point
    // (upstream #1661 parity: enforce discover/read actions).
    crate::commands::config::require_access(&session, "resources").await?;
    resource_service::list_all().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_builtin_resource(
    session: State<'_, SessionState>,
    id: String,
) -> Result<Option<BuiltinResource>, String> {
    crate::commands::config::require_access(&session, "resources").await?;
    resource_service::find_by_id(&id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_builtin_resource(
    session: State<'_, SessionState>,
    payload: BuiltinResourcePayload,
) -> Result<BuiltinResource, String> {
    // Write op: shared builtin resources are exposed to every MCP client —
    // non-admin sessions must not create them (review round 8, 2026-10-04).
    crate::commands::config::require_access(&session, "resources.manage").await?;
    resource_service::create(&payload)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_builtin_resource(
    session: State<'_, SessionState>,
    id: String,
    payload: BuiltinResourcePayload,
) -> Result<BuiltinResource, String> {
    crate::commands::config::require_access(&session, "resources.manage").await?;
    resource_service::update(&id, &payload)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Resource '{}' not found", id))
}

#[tauri::command]
pub async fn delete_builtin_resource(
    session: State<'_, SessionState>,
    id: String,
) -> Result<bool, String> {
    crate::commands::config::require_access(&session, "resources.manage").await?;
    resource_service::delete(&id)
        .await
        .map_err(|e| e.to_string())
}

/// Paginated builtin-resource search for the Resources page's toolbar:
/// `search_key` (uri/name/description substring, empty = all) + `filter`
/// ("all" | "active" | "inactive"), SQL-level LIMIT/OFFSET. `page` is 0-based.
#[tauri::command]
pub async fn search_builtin_resources(
    session: State<'_, SessionState>,
    search_key: String,
    filter: String,
    page: u32,
    page_size: u32,
) -> Result<ResourcePage, String> {
    crate::commands::config::require_access(&session, "resources").await?;
    resource_service::search_paged(&search_key, &filter, page, page_size)
        .await
        .map_err(|e| e.to_string())
}
