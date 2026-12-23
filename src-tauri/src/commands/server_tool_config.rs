use tauri::State;

use crate::commands::auth::SessionState;
use crate::services::server_tool_config_service;
use crate::mcp::pool;

/// Toggle a tool/prompt/resource enabled state for a server.
/// POST /servers/:serverName/tools/:toolName/toggle
#[tauri::command]
pub async fn toggle_server_item(
    session: State<'_, SessionState>,
    server_name: String,
    item_type: String, // tool | prompt | resource
    item_name: String,
    enabled: bool,
) -> Result<serde_json::Value, String> {
    // Write op: non-admin sessions must not re-enable admin-disabled tools.
    crate::commands::config::require_access(&session, "servers.tools").await?;
    // 归属守卫：非 admin 不得修改不可见（他人 private）服务器的工具配置。
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(p) = &principal {
            if let Some(cfg) = crate::services::server_service::get_by_name(&server_name).await.map_err(|e| e.to_string())? {
                if !crate::services::data_scope::can_edit_server(p, &cfg) {
                    return Err("Permission denied".to_string());
                }
            }
        }
    }
    let payload = crate::models::server_tool_config::ServerToolConfigPayload {
        server_name,
        item_type,
        item_name,
        enabled,
        description: None,
        pinned: None,
    };
    let cfg = server_tool_config_service::upsert(&payload)
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "enabled": cfg.enabled, "itemName": cfg.item_name }))
}

/// Update tool/prompt/resource description override.
/// PUT /servers/:serverName/tools/:toolName/description
#[tauri::command]
pub async fn update_server_item_description(
    session: State<'_, SessionState>,
    server_name: String,
    item_type: String,
    item_name: String,
    description: Option<String>,
) -> Result<serde_json::Value, String> {
    // Write op: non-admin sessions must not re-enable admin-disabled tools.
    crate::commands::config::require_access(&session, "servers.tools").await?;
    // 归属守卫：非 admin 不得修改不可见（他人 private）服务器的工具配置。
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(p) = &principal {
            if let Some(cfg) = crate::services::server_service::get_by_name(&server_name).await.map_err(|e| e.to_string())? {
                if !crate::services::data_scope::can_edit_server(p, &cfg) {
                    return Err("Permission denied".to_string());
                }
            }
        }
    }
    server_tool_config_service::update_description(
        &server_name,
        &item_type,
        &item_name,
        description.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "success": true, "description": description }))
}

/// Reset tool/prompt/resource description override (DELETE).
/// 重置后会从连接池缓存中读取该 item 的原始描述并返回，
/// 避免前端在恢复默认时把字段误清空。
#[tauri::command]
pub async fn reset_server_item_description(
    session: State<'_, SessionState>,
    server_name: String,
    item_type: String,
    item_name: String,
) -> Result<serde_json::Value, String> {
    // Write op: non-admin sessions must not re-enable admin-disabled tools.
    crate::commands::config::require_access(&session, "servers.tools").await?;
    // 归属守卫：非 admin 不得修改不可见（他人 private）服务器的工具配置。
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(p) = &principal {
            if let Some(cfg) = crate::services::server_service::get_by_name(&server_name).await.map_err(|e| e.to_string())? {
                if !crate::services::data_scope::can_edit_server(p, &cfg) {
                    return Err("Permission denied".to_string());
                }
            }
        }
    }
    server_tool_config_service::reset_description(&server_name, &item_type, &item_name)
        .await
        .map_err(|e| e.to_string())?;

    // 取回该 item 的原始描述（仅 tool 类型支持，prompt/resource 暂返回 null）
    let original_description = if item_type == "tool" {
        pool::list_tools_for(&server_name)
            .await
            .ok()
            .and_then(|tools| {
                tools
                    .into_iter()
                    .find(|t| t.name == item_name)
                    .and_then(|t| t.description)
            })
    } else {
        None
    };

    Ok(serde_json::json!({
        "success": true,
        "description": original_description,
    }))
}

/// List all tool config overrides for a server.
#[tauri::command]
pub async fn list_server_item_configs(
    session: tauri::State<'_, crate::commands::auth::SessionState>,
    server_name: String,
    item_type: Option<String>,
) -> Result<Vec<crate::models::server_tool_config::ServerToolConfig>, String> {
    // 与同文件写命令同级门控：工具配置（禁用态/描述覆写）属 servers.view 可见域。
    crate::commands::config::require_access(&session, "servers.view").await?;
    server_tool_config_service::list_for_server(&server_name, item_type.as_deref())
        .await
        .map_err(|e| e.to_string())
}

/// Set the server-level $smart pin for a tool.
/// POST /servers/:serverName/tools/:toolName/pin
#[tauri::command]
pub async fn set_server_tool_pinned(
    session: State<'_, SessionState>,
    server_name: String,
    item_type: String,
    item_name: String,
    pinned: bool,
) -> Result<serde_json::Value, String> {
    // Write op: same admin gate as toggle/description.
    crate::commands::config::require_access(&session, "servers.tools").await?;
    // 归属守卫：非 admin 不得修改不可见（他人 private）服务器的工具配置。
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(p) = &principal {
            if let Some(cfg) = crate::services::server_service::get_by_name(&server_name).await.map_err(|e| e.to_string())? {
                if !crate::services::data_scope::can_edit_server(p, &cfg) {
                    return Err("Permission denied".to_string());
                }
            }
        }
    }
    // Pins are a tool-only concept (list_pinned_tools reads item_type='tool');
    // writing other types would create dead rows.
    if item_type != "tool" {
        return Err("pin is only supported for tools".to_string());
    }
    // Smart Routing meta tools are unreachable on every $smart surface
    // (listing/resolve both skip meta names) — persisting one would be a
    // lazy dead row; reject at the write side instead.
    if crate::smart_routing::meta::is_meta_tool(&item_name) {
        return Err("smart routing meta tools cannot be pinned".to_string());
    }
    // Un-pin must always succeed (dead-row cleanup); pin must reference a real
    // server+tool or the row is unlistable/unremovable from the UI.
    if pinned {
        let exists = crate::services::server_service::get_by_name(&server_name)
            .await
            .map(|s| s.is_some())
            .unwrap_or(false);
        if !exists {
            return Err(format!("server '{server_name}' not found"));
        }
        let cached = crate::mcp::pool::list_tools_for(&server_name)
            .await
            .unwrap_or_default();
        // A sleeping on-demand server has an empty cache — pinning is
        // allowed (call path cold-starts it). Same for a server with no
        // pool entry yet (never connected since restart): the pin stays
        // hidden from listings until the server connects, but un-pinning
        // always works, so accepting it is safe.
        if !cached.is_empty() && !cached.iter().any(|t| t.name == item_name) {
            return Err(format!("tool '{item_name}' not found on server '{server_name}'"));
        }
    }
    server_tool_config_service::set_pinned(&server_name, &item_type, &item_name, pinned)
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "success": true, "pinned": pinned }))
}

/// List server-level pinned tool names.
/// GET /servers/:serverName/tools/pins
#[tauri::command]
pub async fn list_server_tool_pins(
    session: State<'_, SessionState>,
    server_name: String,
) -> Result<Vec<String>, String> {
    let _ = session; // read op: desktop single-user, parity with list_servers
    server_tool_config_service::list_pinned_tools(&server_name)
        .await
        .map_err(|e| e.to_string())
}

/// Set the top-level input parameters of a tool that models do not see
/// (#1343 parity). PUT /servers/:serverName/tools/:toolName/hidden-params
#[tauri::command]
pub async fn update_server_tool_hidden_params(
    session: State<'_, SessionState>,
    server_name: String,
    tool_name: String,
    hidden_params: Vec<String>,
) -> Result<serde_json::Value, String> {
    // Write op: same admin gate as toggle/description/pin.
    crate::commands::config::require_access(&session, "servers.tools").await?;
    // 归属守卫：非 admin 不得修改不可见（他人 private）服务器的工具配置。
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(p) = &principal {
            if let Some(cfg) = crate::services::server_service::get_by_name(&server_name).await.map_err(|e| e.to_string())? {
                if !crate::services::data_scope::can_edit_server(p, &cfg) {
                    return Err("Permission denied".to_string());
                }
            }
        }
    }
    if server_name.is_empty() || tool_name.is_empty() {
        return Err("Server name and tool name are required".to_string());
    }
    if hidden_params.iter().any(|n| n.is_empty()) {
        return Err("hiddenParams must be an array of parameter names".to_string());
    }
    // The dashboard sends the bare upstream name (pool caches bare names);
    // accept a runtime (prefixed) name too, as a direct caller may send it.
    let prefix = format!("{server_name}{}", crate::smart_routing::meta::tool_name_separator().await);
    let bare = tool_name.strip_prefix(&prefix).unwrap_or(&tool_name);
    // Validated against the live schema when the tool is known; a
    // disconnected server's settings are stored as given, and required ones
    // are never hidden (read-time filtering enforces that too).
    let cached = pool::list_tools_for(&server_name).await.unwrap_or_default();
    if !cached.is_empty() {
        let live = cached.iter().find(|t| t.name == bare);
        if let Some(live) = live {
            let required: Vec<String> = live
                .input_schema
                .get("required")
                .and_then(|r| r.as_array())
                .map(|a| a.iter().filter_map(|v| v.as_str().map(String::from)).collect())
                .unwrap_or_default();
            let props = live
                .input_schema
                .get("properties")
                .and_then(|p| p.as_object());
            for name in &hidden_params {
                if required.iter().any(|r| r == name) {
                    return Err(format!("Parameter '{name}' is required and cannot be hidden"));
                }
                if props.map(|p| !p.contains_key(name)).unwrap_or(true) {
                    return Err(format!("Tool {tool_name} has no parameter '{name}'"));
                }
            }
        }
    }
    let stored = server_tool_config_service::update_hidden_params(&server_name, bare, hidden_params)
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "success": true, "hiddenParams": stored }))
}

/// Per-tool result-compression opt-out (origin #1627). `disable` true skips
/// compression for this tool; false inherits/re-enables the global setting.
#[tauri::command]
pub async fn set_tool_result_compression(
    session: State<'_, SessionState>,
    server_name: String,
    tool_name: String,
    disable_result_compression: bool,
) -> Result<serde_json::Value, String> {
    // Write op: same admin gate as toggle/description/pin.
    crate::commands::config::require_access(&session, "servers.tools").await?;
    // 归属守卫：非 admin 不得修改不可见（他人 private）服务器的工具配置。
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(p) = &principal {
            if let Some(cfg) = crate::services::server_service::get_by_name(&server_name).await.map_err(|e| e.to_string())? {
                if !crate::services::data_scope::can_edit_server(p, &cfg) {
                    return Err("Permission denied".to_string());
                }
            }
        }
    }
    if server_name.is_empty() || tool_name.is_empty() {
        return Err("Server name and tool name are required".to_string());
    }
    // The dashboard sends the bare upstream name (pool caches bare names);
    // accept a runtime (prefixed) name too, as a direct caller may send it.
    let prefix = format!("{server_name}{}", crate::smart_routing::meta::tool_name_separator().await);
    let bare = tool_name.strip_prefix(&prefix).unwrap_or(&tool_name);
    let saved = server_tool_config_service::set_disable_result_compression(
        &server_name,
        bare,
        disable_result_compression,
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "success": true, "disableResultCompression": saved }))
}

/// 读工具级标签（ToolCard 标签编辑初始值）。
/// GET /servers/:serverName/tools/:toolName/tags
#[tauri::command]
pub async fn get_server_tool_tags(
    session: State<'_, SessionState>,
    server_name: String,
    item_name: String,
) -> Result<Vec<String>, String> {
    // 门禁与 update_server_item_description 一致
    crate::commands::config::require_access(&session, "servers.tools").await?;
    Ok(
        server_tool_config_service::tool_tags(&server_name, "tool", &item_name)
            .await
            .map_err(|e| e.to_string())?
            .unwrap_or_default(),
    )
}

/// 写工具级标签（normalize + 落库）。非法标签（超长）-> Err(String) 原样透出。
/// 对齐既有 update_server_item_description：service 返回 ()、命令层回显入参。
/// PUT /servers/:serverName/tools/:toolName/tags
#[tauri::command]
pub async fn update_server_tool_tags(
    session: State<'_, SessionState>,
    server_name: String,
    item_name: String,
    tags: Vec<String>,
) -> Result<serde_json::Value, String> {
    // 门禁同上；归属守卫同 update_server_item_description
    crate::commands::config::require_access(&session, "servers.tools").await?;
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(p) = &principal {
            if let Some(cfg) = crate::services::server_service::get_by_name(&server_name).await.map_err(|e| e.to_string())? {
                if !crate::services::data_scope::can_edit_server(p, &cfg) {
                    return Err("Permission denied".to_string());
                }
            }
        }
    }
    // 上游 #1753 partial re-embedding：标签实际变更时仅重嵌该工具
    // （fire-and-forget；失败仅记日志，不影响命令结果）。
    let previous =
        server_tool_config_service::tool_tags(&server_name, "tool", &item_name)
            .await
            .map_err(|e| e.to_string())?
            .unwrap_or_default();
    server_tool_config_service::update_tags(&server_name, "tool", &item_name, &tags)
        .await
        .map_err(|e| e.to_string())?;
    if previous != tags {
        let srv = server_name.clone();
        let tool = item_name.clone();
        tokio::spawn(async move {
            if let Err(e) =
                crate::smart_routing::index::sync_tool_embedding(&srv, &tool).await
            {
                log::warn!("[smart] partial tool sync '{}:{}': {}", srv, tool, e);
            }
        });
    }
    Ok(serde_json::json!({ "success": true, "tags": tags }))
}
