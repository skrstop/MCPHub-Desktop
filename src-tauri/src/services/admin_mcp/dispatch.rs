//! admin MCP 派发层：权限门（principal 化 require_access）+ 27 工具真实 handler +
//! tools/list 过滤 + tools/call 派发 + app_log 留痕单点。
//! handler 是同步 fn 指针（静态注册表约束），内部经 block_in_place 桥接异步 service。

use crate::services::admin_mcp::contract::INSTRUCTIONS;
use crate::services::admin_mcp::settings::{find_non_writable_config_paths, resolved_admin_mcp_settings};
use crate::services::admin_mcp::tool_catalog::{
    admin_tools, changed, dispatch_tool, AdminToolDef, AdminToolError, ConfirmMode,
    ToolKind,
};
use crate::services::admin_mcp::{projections, projections::project_tool, ToolCtx};
use crate::services::data_scope::DataPrincipal;
use serde_json::{json, Value};

/// 同步 handler 桥接异步 service（Tauri 默认 multi-thread tokio runtime）。
fn block_on<F: std::future::Future>(fut: F) -> F::Output {
    tokio::task::block_in_place(|| tokio::runtime::Handle::current().block_on(fut))
}

/// admin MCP 主体恒为 admin 等价（authenticator 只放行 LocalAdmin / system key /
/// 绑定 /mcp-admin 受众的 OAuth token → User{role:"admin"}）。
fn admin_principal() -> DataPrincipal {
    DataPrincipal::admin()
}

// ---------------------------------------------------------------------------
// 权限门（require_access 的 principal 化；语义与 commands/config.rs 同款前缀匹配）
// ---------------------------------------------------------------------------

/// AdminMcpPrincipal 等价权限门：LocalAdmin / role==admin 全过；其余 User 按
/// `user.permissions` 子树前缀匹配（`k == point || k.starts_with("{point}.")`）；
/// 查无用户 / permissions=None / 任意异常 → 拒绝（fail-closed）。
pub async fn require_access_principal(
    principal: &crate::services::admin_mcp::authenticator::AdminMcpPrincipal,
    point: &str,
) -> Result<(), crate::services::admin_mcp::authenticator::AdminMcpAuthError> {
    use crate::services::admin_mcp::authenticator::{AdminMcpAuthError, AdminMcpPrincipal};
    match principal {
        AdminMcpPrincipal::LocalAdmin { .. } => Ok(()),
        AdminMcpPrincipal::User { role, .. } if role == "admin" => Ok(()),
        AdminMcpPrincipal::User { username, .. } => {
            let user = crate::services::user_service::find_by_username(username)
                .await
                .map_err(|_| AdminMcpAuthError::Invalid)?
                .ok_or(AdminMcpAuthError::Invalid)?;
            let granted = user
                .permissions
                .as_ref()
                .map(|list| {
                    list.iter().any(|k| k == point || k.starts_with(&format!("{point}.")))
                })
                .unwrap_or(false);
            if granted {
                Ok(())
            } else {
                Err(AdminMcpAuthError::Invalid)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 端点参数与传输一致性（纯函数；T5.4 use 清单硬依赖此符号）
// ---------------------------------------------------------------------------

/// 端点参数与传输类型一致性校验（上游 writeTools.ts 等价）。
/// `server_type` = 归一化小写类型串；stdio 已在更外层被拒，不进本函数。
pub fn assert_endpoint_fits_transport(
    server_type: &str,
    args: &Value,
) -> Result<(), AdminToolError> {
    let has = |k: &str| args.get(k).map(|v| !v.is_null()).unwrap_or(false);
    let non_empty = |k: &str| {
        args.get(k).and_then(|v| v.as_str()).map(|s| !s.trim().is_empty()).unwrap_or(false)
    };
    if server_type == "openapi" && has("url") {
        return Err(AdminToolError(
            "openapi servers do not accept a 'url' parameter".to_string(),
        ));
    }
    if server_type != "openapi" && has("openapi_url") {
        return Err(AdminToolError(format!(
            "{server_type} servers do not accept an 'openapi_url' parameter"
        )));
    }
    if matches!(server_type, "sse" | "streamable-http") && !non_empty("url") {
        return Err(AdminToolError(format!(
            "{server_type} servers require a 'url' parameter"
        )));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 服务器/工具检视装配（投影输入形状对齐上游管理 API）
// ---------------------------------------------------------------------------

/// ServerStatus → 上游口径状态串（connected/connecting/disconnected/waiting-oauth/disabled）。
fn status_of(enabled: bool, connected: bool, starting: bool, has_error: bool) -> &'static str {
    if !enabled {
        return "disabled";
    }
    if connected {
        return "connected";
    }
    if starting {
        return "connecting";
    }
    if has_error {
        return "waiting-oauth";
    }
    "disconnected"
}

fn status_label(status: &crate::models::server::ServerStatus, enabled: bool) -> &'static str {
    status_of(enabled, status.connected, status.starting, status.error.is_some())
}

/// 单服务器检视 JSON（config + status + tools），供 summary/detail 投影。
async fn server_view(name: &str) -> Result<Option<Value>, String> {
    let Some(config) = crate::services::server_service::get_by_name(name)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    let enabled = config.enabled;
    let status = crate::mcp::pool::get_status(name).await;
    let tools = crate::mcp::pool::list_tools_for(name).await.unwrap_or_default();
    let configs =
        crate::services::server_tool_config_service::list_for_server(name, Some("tool"))
            .await
            .unwrap_or_default();
    let config_map: std::collections::HashMap<&str, &crate::models::server_tool_config::ServerToolConfig> =
        configs.iter().map(|c| (c.item_name.as_str(), c)).collect();
    let tools_json: Vec<Value> = tools
        .iter()
        .map(|tool| {
            let cfg = config_map.get(tool.name.as_str());
            let effective = cfg
                .and_then(|c| c.description.as_ref().filter(|d| !d.is_empty()))
                .cloned()
                .or_else(|| tool.description.clone());
            json!({
                "name": tool.name,
                "enabled": cfg.map(|c| c.enabled).unwrap_or(tool.enabled),
                "description": effective,
                "hasDescriptionOverride": tool.description_overridden || cfg.and_then(|c| c.description.as_ref().filter(|d| !d.is_empty())).is_some(),
                "defaultDescription": tool.description,
                "inputSchema": tool.input_schema,
            })
        })
        .collect();
    let status_json = match &status {
        Some(s) => json!({
            "status": status_label(s, enabled),
            "connected": s.connected,
            "error": s.error,
        }),
        None => json!({ "status": "disconnected", "connected": false, "error": null }),
    };
    Ok(Some(json!({
        "name": name,
        "config": serde_json::to_value(&config).unwrap_or(Value::Null),
        "enabled": enabled,
        "tools": tools_json,
        "status": status_json["status"],
        "connected": status_json["connected"],
        "error": status_json["error"],
    })))
}

fn transport_of(config: &Value) -> Option<String> {
    if let Some(t) = config.get("type").and_then(Value::as_str) {
        return Some(t.to_string());
    }
    if config.get("openapi").and_then(|o| o.get("url")).is_some()
        || config.get("openapi").and_then(|o| o.get("schema")).is_some()
    {
        return Some("openapi".to_string());
    }
    if config.get("graphql").is_some() {
        return Some("graphql".to_string());
    }
    if config.get("url").is_some() {
        return Some("sse".to_string());
    }
    None
}

fn is_stdio(config: &Value) -> bool {
    config.get("type").and_then(Value::as_str) == Some("stdio")
        || (config.get("type").is_none() && config.get("command").is_some())
}

// ---------------------------------------------------------------------------
// 27 工具 handler（业务编排：查数/投影/调共享 service；confirm 闸门在 govern）
// ---------------------------------------------------------------------------

fn err_string<E: ToString>(e: E) -> AdminToolError {
    AdminToolError(e.to_string())
}

pub(crate) fn h_list_servers(_ctx: &ToolCtx, _args: Value) -> Result<Value, AdminToolError> {
    block_on(async {
        let statuses = crate::mcp::pool::get_all_statuses().await;
        let mut servers = Vec::new();
        for status in &statuses {
            if let Some(view) = server_view(&status.name).await.map_err(err_string)? {
                servers.push(projections::project_server_summary(&view));
            }
        }
        Ok(json!({ "servers": servers }))
    })
}

pub(crate) fn h_get_server(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let name = args["name"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        let view = server_view(&name)
            .await
            .map_err(err_string)?
            .ok_or_else(|| AdminToolError(format!("Server '{name}' not found")))?;
        Ok(projections::project_server_detail(&view))
    })
}

pub(crate) fn h_add_server(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let server_type = args["type"].as_str().unwrap_or_default().to_string();
    assert_endpoint_fits_transport(&server_type, &args)?;
    let mut config = json!({ "name": args["name"], "type": server_type });
    if args.get("url").map(|v| !v.is_null()).unwrap_or(false) {
        config["url"] = args["url"].clone();
    }
    if args.get("openapi_url").map(|v| !v.is_null()).unwrap_or(false) {
        config["openapi"] = json!({ "url": args["openapi_url"] });
    }
    if let Some(headers) = args.get("headers").filter(|h| h.is_object()) {
        // 值为 null 的头丢弃（照上游 add_server 过滤）
        let kept: serde_json::Map<String, Value> = headers
            .as_object()
            .unwrap()
            .iter()
            .filter(|(_, v)| v.is_string())
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        config["headers"] = Value::Object(kept);
    }
    if args.get("description").map(|v| !v.is_null()).unwrap_or(false) {
        config["description"] = args["description"].clone();
    }
    if args.get("enabled").map(|v| !v.is_null()).unwrap_or(false) {
        config["enabled"] = args["enabled"].clone();
    }
    let config: crate::models::server::ServerConfig =
        serde_json::from_value(config).map_err(|e| AdminToolError(e.to_string()))?;
    let name = config.name.clone();
    block_on(async move {
        crate::services::server_service::add_server_service(config, &admin_principal())
            .await
            .map_err(err_string)?;
        Ok(changed(&format!("Server '{name}' added"), json!({ "name": name })))
    })
}

pub(crate) fn h_update_server(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let name = args["name"].as_str().unwrap_or_default().to_string();
    let new_name = args
        .get("new_name")
        .and_then(Value::as_str)
        .map(str::to_string);
    block_on(async move {
        let stored = crate::services::server_service::get_by_name(&name)
            .await
            .map_err(err_string)?
            .ok_or_else(|| AdminToolError(format!("Server '{name}' not found")))?;
        let mut config = serde_json::to_value(&stored).unwrap_or(json!({}));
        if is_stdio(&config) {
            return Err(AdminToolError(
                "Stdio servers are managed from the dashboard or the REST API, not through the admin MCP endpoint"
                    .to_string(),
            ));
        }
        if let Some(t) = args.get("type").filter(|v| !v.is_null()) {
            config["type"] = t.clone();
        }
        if let Some(u) = args.get("url").filter(|v| !v.is_null()) {
            config["url"] = u.clone();
        }
        if let Some(o) = args.get("openapi_url").filter(|v| !v.is_null()) {
            let mut openapi = config.get("openapi").cloned().unwrap_or(json!({}));
            openapi["url"] = o.clone();
            config["openapi"] = openapi;
        }
        if let Some(d) = args.get("description").filter(|v| !v.is_null()) {
            config["description"] = d.clone();
        }
        if let Some(headers) = args.get("headers") {
            let mut merged = config.get("headers").cloned().unwrap_or(json!({}));
            if let (Some(src), Some(dst)) = (headers.as_object(), merged.as_object_mut()) {
                for (key, value) in src {
                    if value.is_null() {
                        dst.remove(key);
                    } else {
                        dst.insert(key.clone(), value.clone());
                    }
                }
            }
            config["headers"] = merged;
        }
        if let Some(n) = &new_name {
            config["name"] = json!(n);
        }
        let transport = transport_of(&config).unwrap_or_default();
        assert_endpoint_fits_transport(&transport, &args)?;
        let config: crate::models::server::ServerConfig =
            serde_json::from_value(config).map_err(|e| AdminToolError(e.to_string()))?;
        crate::services::server_service::update_server_service(
            &name,
            config,
            new_name.as_deref(),
            &admin_principal(),
        )
        .await
        .map_err(err_string)?;
        let final_name = new_name.unwrap_or(name);
        Ok(changed(&format!("Server '{final_name}' updated"), json!({ "name": final_name })))
    })
}

pub(crate) fn h_toggle_server(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let name = args["name"].as_str().unwrap_or_default().to_string();
    let enabled = args["enabled"].as_bool().unwrap_or(false);
    block_on(async move {
        crate::services::server_service::toggle_server_service(&name, enabled, &admin_principal())
            .await
            .map_err(err_string)?;
        Ok(changed(
            &format!("Server '{name}' {}", if enabled { "enabled" } else { "disabled" }),
            json!({}),
        ))
    })
}

pub(crate) fn h_reload_server(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let name = args["name"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        crate::services::server_service::reload_server_service(&name, &admin_principal())
            .await
            .map_err(err_string)?;
        Ok(changed(&format!("Server '{name}' reloaded"), json!({})))
    })
}

pub(crate) fn h_remove_server(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let name = args["name"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        crate::services::server_service::delete_server_service(&name, &admin_principal())
            .await
            .map_err(err_string)?;
        Ok(changed(&format!("Server '{name}' deleted"), json!({})))
    })
}

pub(crate) fn preview_remove_server(_ctx: &ToolCtx, args: &Value) -> (String, Value) {
    let name = args["name"].as_str().unwrap_or_default().to_string();
    let groups = block_on(async {
        crate::services::group_service::list_all().await.unwrap_or_default()
    });
    let affected: Vec<String> = groups
        .iter()
        .filter(|g| {
            g.servers.iter().any(|s| {
                s.as_str() == Some(name.as_str())
                    || s.get("name").and_then(Value::as_str) == Some(name.as_str())
            })
        })
        .map(|g| g.name.clone())
        .collect();
    (format!("Delete server '{name}'"), json!({ "groupsLosingServer": affected }))
}

pub(crate) fn h_list_tools(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let server = args.get("server").and_then(Value::as_str).map(str::to_string);
    let group = args.get("group").and_then(Value::as_str).map(str::to_string);
    let include_upstream = args["include_upstream_description"].as_bool() == Some(true);
    if server.is_some() == group.is_some() {
        return Err(AdminToolError("Give exactly one of server or group".to_string()));
    }
    block_on(async move {
        if let Some(server) = server {
            let view = server_view(&server)
                .await
                .map_err(err_string)?
                .ok_or_else(|| AdminToolError(format!("Server '{server}' not found")))?;
            let tools: Vec<Value> = view["tools"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .map(|t| {
                    project_tool(
                        &t,
                        projections::ProjectToolOpts {
                            include_upstream_description: include_upstream,
                            selected: None,
                        },
                    )
                })
                .collect();
            return Ok(json!({ "server": server, "tools": tools }));
        }
        let group_ref = group.unwrap_or_default();
        let group = crate::services::group_service::find_by_name_or_id(&group_ref)
            .await
            .map_err(err_string)?
            .ok_or_else(|| AdminToolError(format!("Group '{group_ref}' not found")))?;
        let mut servers_out = Vec::new();
        for entry in &group.servers {
            let (name, selection): (String, Value) = match entry {
                Value::String(s) => (s.clone(), json!("all")),
                Value::Object(map) => (
                    map.get("name").and_then(Value::as_str).unwrap_or_default().to_string(),
                    map.get("tools").cloned().unwrap_or_else(|| json!("all")),
                ),
                _ => continue,
            };
            let tools: Vec<Value> = match server_view(&name).await.map_err(err_string)? {
                Some(view) => view["tools"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|t| {
                        let selected = selection == json!("all")
                            || selection
                                .as_array()
                                .map(|a| a.contains(&json!(t["name"])))
                                .unwrap_or(false);
                        project_tool(
                            &t,
                            projections::ProjectToolOpts {
                                include_upstream_description: include_upstream,
                                selected: Some(selected),
                            },
                        )
                    })
                    .collect(),
                None => Vec::new(),
            };
            servers_out.push(json!({
                "server": name,
                "toolSelection": if selection == json!("all") { "all" } else { "subset" },
                "tools": tools,
            }));
        }
        Ok(json!({
            "group": { "id": group.id, "name": group.name },
            "servers": servers_out,
        }))
    })
}

pub(crate) fn h_set_tool_enabled(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let server = args["server"].as_str().unwrap_or_default().to_string();
    let tool = args["tool"].as_str().unwrap_or_default().to_string();
    let enabled = args["enabled"].as_bool().unwrap_or(false);
    block_on(async move {
        let payload = crate::models::server_tool_config::ServerToolConfigPayload {
            server_name: server.clone(),
            item_type: "tool".to_string(),
            item_name: tool.clone(),
            enabled,
            description: None,
            pinned: None,
        };
        crate::services::server_tool_config_service::upsert(&payload)
            .await
            .map_err(err_string)?;
        crate::services::subscription_hub::notify_tools_list_changed().await;
        Ok(changed(
            &format!("Tool '{tool}' {}", if enabled { "enabled" } else { "disabled" }),
            json!({}),
        ))
    })
}

pub(crate) fn h_set_tool_description(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let server = args["server"].as_str().unwrap_or_default().to_string();
    let tool = args["tool"].as_str().unwrap_or_default().to_string();
    let description: Option<String> = args["description"].as_str().map(str::to_string);
    let is_reset = args.get("description").map(Value::is_null).unwrap_or(false);
    block_on(async move {
        if is_reset {
            crate::services::server_tool_config_service::reset_description(
                &server, "tool", &tool,
            )
            .await
            .map_err(err_string)?;
        } else {
            crate::services::server_tool_config_service::update_description(
                &server,
                "tool",
                &tool,
                description.as_deref(),
            )
            .await
            .map_err(err_string)?;
        }
        crate::services::subscription_hub::notify_tools_list_changed().await;
        let summary = if is_reset {
            format!("Tool '{tool}' uses its upstream description again")
        } else {
            format!("Tool '{tool}' description updated")
        };
        Ok(changed(&summary, json!({})))
    })
}

pub(crate) fn h_list_groups(_ctx: &ToolCtx, _args: Value) -> Result<Value, AdminToolError> {
    block_on(async {
        let groups = crate::services::group_service::list_all().await.map_err(err_string)?;
        let groups: Vec<Value> = groups
            .iter()
            .map(|g| {
                projections::project_group(&serde_json::to_value(g).unwrap_or(Value::Null), false)
            })
            .collect();
        Ok(json!({ "groups": groups }))
    })
}

pub(crate) fn h_get_group(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let group_ref = args["group"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        let group = crate::services::group_service::find_by_name_or_id(&group_ref)
            .await
            .map_err(err_string)?
            .ok_or_else(|| AdminToolError(format!("Group '{group_ref}' not found")))?;
        Ok(projections::project_group(
            &serde_json::to_value(&group).unwrap_or(Value::Null),
            true,
        ))
    })
}

fn group_payload_from_args(args: &Value) -> crate::models::group::GroupPayload {
    crate::models::group::GroupPayload {
        name: args["name"].as_str().unwrap_or_default().to_string(),
        description: args.get("description").and_then(Value::as_str).map(str::to_string),
        instructions: args.get("instructions").and_then(Value::as_str).map(str::to_string),
        servers: args
            .get("servers")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
        owner: None,
        visibility: None,
        shared_with_users: None,
        shared_with_user_groups: None,
        skills_delivery: None,
        plugin_name: args.get("pluginName").and_then(Value::as_str).map(str::to_string),
    }
}

pub(crate) fn h_create_group(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let payload = group_payload_from_args(&args);
    let name = payload.name.clone();
    block_on(async move {
        let group = crate::services::group_service::add_group_service(payload, &admin_principal())
            .await
            .map_err(err_string)?;
        Ok(changed(
            &format!("Group '{name}' created"),
            json!({ "id": group.id, "name": group.name }),
        ))
    })
}

pub(crate) fn h_update_group(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let group_ref = args["group"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        let group = crate::services::group_service::find_by_name_or_id(&group_ref)
            .await
            .map_err(err_string)?
            .ok_or_else(|| AdminToolError(format!("Group '{group_ref}' not found")))?;
        let mut payload = crate::models::group::GroupPayload {
            name: group.name.clone(),
            description: group.description.clone(),
            instructions: group.instructions.clone(),
            servers: group.servers.clone(),
            owner: group.owner.clone(),
            visibility: Some(group.visibility.clone()),
            shared_with_users: group.shared_with_users.clone(),
            shared_with_user_groups: group.shared_with_user_groups.clone(),
            skills_delivery: group.skills_delivery.clone(),
            plugin_name: group.plugin_name.clone(),
        };
        if let Some(n) = args.get("name").filter(|v| !v.is_null()) {
            payload.name = n.as_str().unwrap_or_default().to_string();
        }
        if let Some(d) = args.get("description").filter(|v| !v.is_null()) {
            payload.description = d.as_str().map(str::to_string);
        }
        if let Some(i) = args.get("instructions").filter(|v| !v.is_null()) {
            payload.instructions = i.as_str().map(str::to_string);
        }
        if let Some(v) = args.get("visibility").filter(|v| !v.is_null()) {
            payload.visibility = v.as_str().map(str::to_string);
        }
        if let Some(v) = args.get("shared_with_users").filter(|v| !v.is_null()) {
            payload.shared_with_users = Some(
                v.as_array()
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                    .unwrap_or_default(),
            );
        }
        if let Some(v) = args.get("shared_with_user_groups").filter(|v| !v.is_null()) {
            payload.shared_with_user_groups = Some(
                v.as_array()
                    .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                    .unwrap_or_default(),
            );
        }
        crate::services::group_service::update_group_service(&group.id, payload, &admin_principal())
            .await
            .map_err(err_string)?;
        Ok(changed(&format!("Group '{}' updated", group.name), json!({})))
    })
}

pub(crate) fn preview_update_group(_ctx: &ToolCtx, args: &Value) -> (String, Value) {
    let group_ref = args["group"].as_str().unwrap_or_default().to_string();
    let group = block_on(async {
        crate::services::group_service::find_by_name_or_id(&group_ref)
            .await
            .ok()
            .flatten()
    });
    let Some(group) = group else {
        return (format!("Change who can use group '{group_ref}'"), json!({}));
    };
    let before = json!({
        "visibility": group.visibility,
        "sharedWithUsers": group.shared_with_users.clone().unwrap_or_default(),
        "sharedWithUserGroups": group.shared_with_user_groups.clone().unwrap_or_default(),
    });
    let mut after = serde_json::Map::new();
    if let Some(v) = args.get("visibility").filter(|v| !v.is_null()) {
        after.insert("visibility".to_string(), v.clone());
    }
    if let Some(v) = args.get("shared_with_users").filter(|v| !v.is_null()) {
        after.insert("sharedWithUsers".to_string(), v.clone());
    }
    if let Some(v) = args.get("shared_with_user_groups").filter(|v| !v.is_null()) {
        after.insert("sharedWithUserGroups".to_string(), v.clone());
    }
    (
        format!("Change who can use group '{}'", group.name),
        json!({ "before": before, "after": Value::Object(after) }),
    )
}

pub(crate) fn h_delete_group(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let group_ref = args["group"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        crate::services::group_service::delete_group_service(&group_ref, &admin_principal())
            .await
            .map_err(err_string)?;
        Ok(changed(&format!("Group '{group_ref}' deleted"), json!({})))
    })
}

pub(crate) fn preview_delete_group(_ctx: &ToolCtx, args: &Value) -> (String, Value) {
    let group_ref = args["group"].as_str().unwrap_or_default().to_string();
    let group = block_on(async {
        crate::services::group_service::find_by_name_or_id(&group_ref)
            .await
            .ok()
            .flatten()
    });
    let Some(group) = group else {
        return (format!("Delete group '{group_ref}'"), json!({}));
    };
    (
        format!("Delete group '{}'", group.name),
        json!({
            "group": {
                "id": group.id,
                "name": group.name,
                "visibility": group.visibility,
            },
            "serverCount": group.servers.len(),
        }),
    )
}

pub(crate) fn h_add_server_to_group(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let group = args["group"].as_str().unwrap_or_default().to_string();
    let server = args["server"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        crate::services::group_service::add_server_to_group_service(
            &group,
            &server,
            &admin_principal(),
        )
        .await
        .map_err(err_string)?;
        Ok(changed(
            &format!("Server '{server}' added to group '{group}'"),
            json!({}),
        ))
    })
}

pub(crate) fn h_remove_server_from_group(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let group = args["group"].as_str().unwrap_or_default().to_string();
    let server = args["server"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        crate::services::group_service::remove_server_from_group_service(
            &group,
            &server,
            &admin_principal(),
        )
        .await
        .map_err(err_string)?;
        Ok(changed(
            &format!("Server '{server}' removed from group '{group}'"),
            json!({}),
        ))
    })
}

pub(crate) fn preview_remove_server_from_group(_ctx: &ToolCtx, args: &Value) -> (String, Value) {
    let group_ref = args["group"].as_str().unwrap_or_default().to_string();
    let server = args["server"].as_str().unwrap_or_default().to_string();
    let group = block_on(async {
        crate::services::group_service::find_by_name_or_id(&group_ref)
            .await
            .ok()
            .flatten()
    });
    let Some(group) = group else {
        return (format!("Remove server '{server}' from group '{group_ref}'"), json!({}));
    };
    (
        format!("Remove server '{server}' from group '{}'", group.name),
        json!({ "group": { "id": group.id, "name": group.name }, "server": server }),
    )
}

pub(crate) fn h_set_group_server_tools(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let group = args["group"].as_str().unwrap_or_default().to_string();
    let server = args["server"].as_str().unwrap_or_default().to_string();
    let tools = args["tools"].clone();
    block_on(async move {
        crate::services::group_service::set_group_server_tools_service(
            &group,
            &server,
            &tools,
            &admin_principal(),
        )
        .await
        .map_err(err_string)?;
        Ok(changed(
            &format!("Tool selection of '{server}' in group '{group}' updated"),
            json!({}),
        ))
    })
}

pub(crate) fn h_list_keys(_ctx: &ToolCtx, _args: Value) -> Result<Value, AdminToolError> {
    block_on(async {
        let keys = crate::services::bearer_key_service::list_all()
            .await
            .map_err(err_string)?;
        let keys: Vec<Value> = keys
            .iter()
            .map(|k| projections::project_key(&serde_json::to_value(k).unwrap_or(Value::Null)))
            .collect();
        Ok(json!({ "keys": keys }))
    })
}

pub(crate) fn h_update_key(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let id = args["id"].as_str().unwrap_or_default().to_string();
    let narrow = crate::services::bearer_key_service::BearerKeyNarrowUpdate {
        name: args.get("name").and_then(Value::as_str).map(str::to_string),
        enabled: args.get("enabled").and_then(Value::as_bool),
        expires_at: args.get("expires_at").and_then(Value::as_str).map(str::to_string),
    };
    block_on(async move {
        let key = crate::services::bearer_key_service::update_bearer_key_service(
            &id,
            &narrow,
            &admin_principal(),
        )
        .await
        .map_err(err_string)?;
        Ok(json!({
            "applied": true,
            "summary": format!("Key '{}' updated", key.name),
            "key": projections::project_key(&serde_json::to_value(&key).unwrap_or(Value::Null)),
        }))
    })
}

pub(crate) fn h_delete_key(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let id = args["id"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        crate::services::bearer_key_service::delete_bearer_key_service(&id, &admin_principal())
            .await
            .map_err(err_string)?;
        Ok(changed(&format!("Key '{id}' deleted"), json!({})))
    })
}

pub(crate) fn preview_delete_key(_ctx: &ToolCtx, args: &Value) -> (String, Value) {
    let id = args["id"].as_str().unwrap_or_default().to_string();
    let key = block_on(async {
        crate::services::bearer_key_service::list_all()
            .await
            .ok()
            .and_then(|keys| keys.into_iter().find(|k| k.id == id))
    });
    let Some(key) = key else {
        return (format!("Delete key '{id}'"), json!({}));
    };
    (
        format!("Delete key '{}'", key.name),
        json!({ "key": projections::project_key(&serde_json::to_value(&key).unwrap_or(Value::Null)) }),
    )
}

pub(crate) fn h_get_system_config(_ctx: &ToolCtx, _args: Value) -> Result<Value, AdminToolError> {
    block_on(async {
        let config = crate::services::config_service::get().await.map_err(err_string)?;
        Ok(projections::project_system_config(Some(&config)))
    })
}

pub(crate) fn h_get_settings_overview(_ctx: &ToolCtx, _args: Value) -> Result<Value, AdminToolError> {
    block_on(async {
        let servers = crate::services::server_service::list_all()
            .await
            .map_err(err_string)?;
        let groups = crate::services::group_service::list_all().await.map_err(err_string)?;
        let users = crate::services::user_service::list_all().await.map_err(err_string)?;
        let keys = crate::services::bearer_key_service::list_all().await.map_err(err_string)?;
        Ok(json!({
            "servers": servers.len(),
            "groups": groups.len(),
            "users": users.len(),
            "bearerKeys": keys.len(),
        }))
    })
}

pub(crate) fn h_update_system_config(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let changes = args.get("changes").cloned().unwrap_or(json!({}));
    if changes.as_object().map(|m| m.is_empty()).unwrap_or(true) {
        return Err(AdminToolError("No change requested".to_string()));
    }
    let refused = find_non_writable_config_paths(&changes);
    if !refused.is_empty() {
        return Err(AdminToolError(format!(
            "These settings cannot be changed through the admin MCP endpoint: {}. Nothing was changed.",
            refused.join(", ")
        )));
    }
    block_on(async move {
        crate::services::config_service::update_system_config_service(changes)
            .await
            .map_err(err_string)?;
        Ok(json!({ "applied": true, "summary": "System configuration updated" }))
    })
}

pub(crate) fn h_get_system_status(_ctx: &ToolCtx, _args: Value) -> Result<Value, AdminToolError> {
    block_on(async {
        let statuses = crate::mcp::pool::get_all_statuses().await;
        let mut counts: serde_json::Map<String, Value> = serde_json::Map::new();
        for status in &statuses {
            let enabled = crate::services::server_service::get_by_name(&status.name)
                .await
                .ok()
                .flatten()
                .map(|c| c.enabled)
                .unwrap_or(false);
            let key = status_label(status, enabled).to_string();
            let n = counts.get(&key).and_then(Value::as_u64).unwrap_or(0) + 1;
            counts.insert(key, json!(n));
        }
        let config = crate::services::config_service::get().await.unwrap_or(json!({}));
        let http_port = config.get("httpPort").and_then(Value::as_u64);
        let expose_http = config.get("exposeHttp").and_then(Value::as_bool);
        Ok(json!({
            "version": env!("CARGO_PKG_VERSION"),
            "serverCount": statuses.len(),
            "servers": counts,
            "uptimeSeconds": uptime_seconds(),
            "httpPort": http_port,
            "exposeHttp": expose_http,
        }))
    })
}

fn uptime_seconds() -> u64 {
    app_start().elapsed().as_secs()
}

/// 进程运行时长起点（lib.rs setup 时记录；admin_get_system_status 装配用）。
pub fn app_start() -> std::time::Instant {
    static APP_START: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    *APP_START.get_or_init(std::time::Instant::now)
}

pub(crate) fn h_get_logs(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let server = match args.get("server") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        Some(_) => {
            return Err(AdminToolError(
                "server must be a non-empty string".to_string(),
            ))
        }
    };
    let level = args.get("level").and_then(Value::as_str).map(str::to_string);
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(50).clamp(1, 200) as u32;
    block_on(async move {
        let query = crate::models::log::LogQuery {
            page: None,
            page_size: Some(limit),
            level,
            server_name: server,
            tool_name: None,
            search: None,
        };
        let entries = crate::services::log_service::get_logs_service(&query)
            .await
            .map_err(err_string)?;
        let entries: Vec<Value> = entries
            .into_iter()
            .map(|entry| {
                let server_name = entry
                    .server_name
                    .as_ref()
                    .filter(|s| !s.is_empty())
                    .map(|s| json!(s))
                    .unwrap_or(Value::Null);
                json!({
                    "timestamp": entry.created_at,
                    "level": entry.level,
                    "message": entry.message.chars().take(500).collect::<String>(),
                    "serverName": server_name,
                })
            })
            .collect();
        Ok(json!({ "entries": entries }))
    })
}

pub(crate) fn h_get_context_cost(_ctx: &ToolCtx, args: Value) -> Result<Value, AdminToolError> {
    let scope = args["scope"].as_str().unwrap_or_default().to_string();
    block_on(async move {
        if scope == "groups" {
            let groups = crate::commands::cost::group_costs_service(None)
                .await
                .map_err(err_string)?;
            return Ok(json!({ "groups": groups }));
        }
        let servers = crate::commands::cost::server_costs_service(None)
            .await
            .map_err(err_string)?;
        let servers: Vec<Value> = servers
            .into_iter()
            .map(|s| {
                json!({
                    "name": s.name,
                    "connected": s.connected,
                    "exposedTokens": s.exposed,
                    "grossTokens": s.gross,
                    "items": s.items.iter().map(|i| json!({
                        "kind": i.kind,
                        "name": i.name,
                        "tokens": i.cost,
                        "enabled": i.enabled,
                    })).collect::<Vec<_>>(),
                })
            })
            .collect();
        Ok(json!({ "servers": servers }))
    })
}

// ---------------------------------------------------------------------------
// tools/list 过滤 + tools/call 派发（app_log 留痕单点）
// ---------------------------------------------------------------------------

/// tools/list 过滤（照上游 isVisible）：write && readOnly → 隐藏；权限不过 → 隐藏；
/// fail-closed（异常当不可见）。输出加 openWorldHint:false。
pub fn visible_tools(
    principal: &crate::services::admin_mcp::authenticator::AdminMcpPrincipal,
    read_only: bool,
) -> Vec<Value> {
    let check = |def: &AdminToolDef| -> Option<Value> {
        let write = matches!(def.kind, ToolKind::Write { .. });
        if write && read_only {
            return None;
        }
        if require_access_principal_blocking(principal, def.permission) {
            Some(tool_to_json(def))
        } else {
            None
        }
    };
    admin_tools().iter().filter_map(check).collect()
}

fn require_access_principal_blocking(
    principal: &crate::services::admin_mcp::authenticator::AdminMcpPrincipal,
    point: &str,
) -> bool {
    tokio::task::block_in_place(|| {
        tokio::runtime::Handle::current()
            .block_on(require_access_principal(principal, point))
            .is_ok()
    })
}

/// 单工具 tools/list 输出（inputSchema 照 T5.1 注册表；annotations 补 openWorldHint:false）。
/// 描述按 tool_i18n 缓存语言本地化（admin_tool_description 译文；未知回退英文原文）。
pub fn tool_to_json(def: &AdminToolDef) -> Value {
    let (write, confirm) = match def.kind {
        ToolKind::Read => (false, ConfirmMode::Never),
        ToolKind::Write { confirm } => (true, confirm),
    };
    let lang = crate::services::tool_i18n::current_tool_language();
    let localized = crate::services::tool_i18n::admin_tool_description(def.name, &lang);
    let description = if localized.is_empty() { def.description } else { localized };
    json!({
        "name": def.name,
        "description": description,
        "inputSchema": (def.input_schema)(),
        "annotations": {
            "readOnlyHint": def.annotations.read_only,
            "destructiveHint": def.annotations.destructive,
            "idempotentHint": def.annotations.idempotent,
            "openWorldHint": false,
        },
        "write": write,
        "confirm": confirm,
        "permission": def.permission,
    })
}

/// tools/call 单点：权限门 → dispatch_tool → app_log 留痕（只记投影后摘要）。
pub async fn call_tool(
    principal: &crate::services::admin_mcp::authenticator::AdminMcpPrincipal,
    name: &str,
    args: Option<&Value>,
) -> Result<Value, String> {
    let def = admin_tools().iter().find(|d| d.name == name);
    let result = match def {
        // 未知/不可见工具：透出 dispatch_tool 的 unknown tool 文案（全小写）。
        None => dispatch_tool(name, &ToolCtx::default(), args),
        Some(def) => match require_access_principal(principal, def.permission).await {
            Ok(()) => {
                let resolved = resolved_admin_mcp_settings().await;
                let ctx = ToolCtx::new(actor_of(principal), resolved.read_only);
                dispatch_tool(name, &ctx, args)
            }
            Err(_) => Err(AdminToolError(format!("unknown tool: {name}"))),
        },
    };
    match &result {
        Ok(value) => {
            let summary = value
                .get("summary")
                .and_then(Value::as_str)
                .unwrap_or("");
            crate::services::app_logger::log_to_db(
                "info",
                &format!("[admin_mcp] tool={name} actor={} result=ok summary={summary}", actor_of(principal)),
            );
        }
        Err(AdminToolError(msg)) => {
            let result_label = if msg.starts_with("unknown tool") { "denied" } else { "error" };
            crate::services::app_logger::log_to_db(
                "warn",
                &format!("[admin_mcp] tool={name} actor={} result={result_label} summary={msg}", actor_of(principal)),
            );
        }
    }
    result.map_err(|AdminToolError(msg)| msg)
}

fn actor_of(principal: &crate::services::admin_mcp::authenticator::AdminMcpPrincipal) -> String {
    use crate::services::admin_mcp::authenticator::AdminMcpPrincipal;
    match principal {
        AdminMcpPrincipal::LocalAdmin { actor } => actor.clone(),
        AdminMcpPrincipal::User { username, .. } => username.clone(),
    }
}

/// 端点 instructions（tools/list initialize 用）。
pub fn instructions() -> &'static str {
    INSTRUCTIONS
}


#[cfg(test)]
mod tests {
    use super::assert_endpoint_fits_transport;
    use crate::services::admin_mcp::tool_catalog::AdminToolError;
    use serde_json::json;

    #[test]
    fn endpoint_fits_transport_rejects_mismatches() {
        // openapi 服务器拒 url 参数
        assert_eq!(
            assert_endpoint_fits_transport("openapi", &json!({"url": "http://x"})),
            Err(AdminToolError("openapi servers do not accept a 'url' parameter".to_string()))
        );
        // 非 openapi 拒 openapi_url 参数
        assert_eq!(
            assert_endpoint_fits_transport("sse", &json!({"openapi_url": "http://x"})),
            Err(AdminToolError(
                "sse servers do not accept an 'openapi_url' parameter".to_string()
            ))
        );
        // sse/streamable-http 必须有非空 url
        assert_eq!(
            assert_endpoint_fits_transport("streamable-http", &json!({})),
            Err(AdminToolError(
                "streamable-http servers require a 'url' parameter".to_string()
            ))
        );
        // 合法组合通过
        assert!(assert_endpoint_fits_transport("sse", &json!({"url": "http://x"})).is_ok());
        assert!(assert_endpoint_fits_transport("openapi", &json!({"openapi_url": "http://x"})).is_ok());
    }
}

/// deny 直接用例入口（T5.4 步骤 9）：与 HTTP `tools/call` 走同一个白名单闸门
/// （只认 ADMIN_TOOLS 注册表名字），不得绕开 dispatch_tool 直接调 handler。
#[cfg(test)]
pub(crate) fn dispatch_for_test(
    name: &str,
    ctx: &ToolCtx,
    args: Option<&serde_json::Value>,
) -> Result<serde_json::Value, AdminToolError> {
    dispatch_tool(name, ctx, args)
}
