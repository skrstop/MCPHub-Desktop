/// Context footprint calculation — estimates token counts for MCP tools/prompts/resources.
///
/// Token estimation uses a simple heuristic: ~4 characters per token (English text).
/// This matches the behavior of the original Node.js MCPHub backend.
use crate::{
    commands::auth::SessionState,
    mcp::pool,
    services::{server_service, server_tool_config_service},
};
use serde::Serialize;
use tauri::State;

/// Approximate tokens from a string (4 chars ≈ 1 token).
fn estimate_tokens(text: &str) -> u64 {
    ((text.len() as f64) / 4.0).ceil() as u64
}

/// Estimate tokens for a JSON value (serialized length).
fn estimate_json_tokens(value: &serde_json::Value) -> u64 {
    let s = serde_json::to_string(value).unwrap_or_default();
    estimate_tokens(&s)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemCost {
    pub kind: String,   // "tool" | "prompt" | "resource"
    pub name: String,
    pub cost: u64,
    pub enabled: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerCost {
    pub name: String,
    pub connected: bool,
    pub exposed: u64,   // tokens from enabled items
    pub gross: u64,     // tokens from all items
    pub items: Vec<ItemCost>,
}

/// Calculate context footprint for all connected servers.
#[tauri::command]
pub async fn get_server_costs(session: State<'_, SessionState>) -> Result<Vec<ServerCost>, String> {
    // 门控 + 归属过滤：cost 明细含全部工具/prompt/resource 名称与描述全文，
    // 未授权/不可见服务器不得枚举。
    crate::commands::config::require_access(&session, "servers.view").await?;
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?;
    server_costs_service(principal.as_ref()).await
}

/// 同源口径服务（admin_get_context_cost 与 Tauri 命令共用）。
pub async fn server_costs_service(
    principal: Option<&crate::services::data_scope::DataPrincipal>,
) -> Result<Vec<ServerCost>, String> {
        let all_statuses = pool::get_all_statuses().await;
    let mut result = Vec::new();

    for status in &all_statuses {
        if let Some(p) = principal {
            match server_service::get_by_name(&status.name).await.map_err(|e| e.to_string())? {
                // fail-closed：池中有状态但 DB 无行的服务器跳过。
                Some(cfg) => {
                    if !crate::services::data_scope::server_visible(p, &cfg) {
                        continue;
                    }
                }
                None => continue,
            }
        }
        let tools = pool::list_tools_for(&status.name).await.unwrap_or_default();

        // Get per-server tool/prompt/resource configs for enabled state
        let tool_configs = server_tool_config_service::list_for_server(&status.name, Some("tool"))
            .await
            .unwrap_or_default();

        let mut items: Vec<ItemCost> = Vec::new();

        // Calculate tool costs
        for tool in &tools {
            let mut cost: u64 = 0;
            // Tool description tokens
            if let Some(ref desc) = tool.description {
                cost += estimate_tokens(desc);
            }
            // Input schema tokens — cost what a model receives: hidden
            // parameters are not in the schema it sees (#1343 parity).
            let mut schema = tool.input_schema.clone();
            if let Ok(Some(cfg)) = server_tool_config_service::get_config(&status.name, "tool", &tool.name).await {
                if let Some(h) = cfg.hidden_params.as_ref().filter(|h| !h.is_empty()) {
                    let eff = server_tool_config_service::effective_hidden_params(Some(&tool.input_schema), h);
                    server_tool_config_service::hide_schema_params(&mut schema, &eff);
                }
            }
            cost += estimate_json_tokens(&schema);

            // Check if tool is enabled (default: true)
            let enabled = tool_configs.iter()
                .find(|c| c.item_type == "tool" && c.item_name == tool.name)
                .map(|c| c.enabled)
                .unwrap_or(true);

            items.push(ItemCost {
                kind: "tool".to_string(),
                name: tool.name.clone(),
                cost,
                enabled,
            });
        }

        let exposed: u64 = items.iter().filter(|i| i.enabled).map(|i| i.cost).sum();
        let gross: u64 = items.iter().map(|i| i.cost).sum();

        result.push(ServerCost {
            name: status.name.clone(),
            connected: status.connected,
            exposed,
            gross,
            items,
        });
    }

    Ok(result)
}

/// Calculate context footprint for all groups — upstream parity:
/// per-group {id, name, connectedCount, totalCount, direct:{exposed,gross},
/// smartRouting:{base, progressiveDisclosure}|null}. Selection-aware:
/// exposed counts only items enabled AND selected by the member config
/// (resources match by URI; tools/prompts by unprefixed short name).
#[tauri::command]
pub async fn get_group_costs(session: State<'_, SessionState>) -> Result<Vec<serde_json::Value>, String> {
    crate::commands::config::require_access(&session, "servers.view").await?;
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?;
    group_costs_service(principal.as_ref()).await
}

/// 同源口径服务（admin_get_context_cost 与 Tauri 命令共用）。
pub async fn group_costs_service(
    principal: Option<&crate::services::data_scope::DataPrincipal>,
) -> Result<Vec<serde_json::Value>, String> {
        let mut groups = crate::services::group_service::list_all().await
        .map_err(|e| e.to_string())?;
    // 归属过滤：非 admin 不得枚举未共享给自己的分组结构。
    if let Some(p) = principal {
        if !p.is_admin {
            groups.retain(|g| crate::services::data_scope::group_visible(p, g));
        }
    }
    let server_costs = server_costs_service(principal).await?;
    let cost_map: std::collections::HashMap<String, &ServerCost> = server_costs.iter()
        .map(|c| (c.name.clone(), c))
        .collect();
    let sep = crate::services::http_server::name_separator().await;
    let smart_settings = crate::smart_routing::models::get_settings().await;
    let smart_enabled = smart_settings.enabled;

    let mut result = Vec::new();
    for group in &groups {
        let members: Vec<serde_json::Value> = group.servers.iter()
            .filter_map(|s| {
                if s.is_string() {
                    Some(serde_json::json!({ "name": s.as_str().unwrap_or_default() }))
                } else {
                    Some(s.clone())
                }
            })
            .collect();

        let selection_of = |member: &serde_json::Value, kind: &str| -> Option<Vec<String>> {
            member.get(kind).and_then(|v| {
                if v.is_string() {
                    None // "all"
                } else {
                    v.as_array().map(|a| {
                        a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect()
                    })
                }
            })
        };
        let is_selected = |sel: &Option<Vec<String>>, key: &str| -> bool {
            match sel {
                None => true,
                Some(list) => list.iter().any(|a| a == key),
            }
        };
        let short_name = |full: &str, server: &str| -> String {
            let prefix = format!("{server}{sep}");
            full.strip_prefix(&prefix).unwrap_or(full).to_string()
        };

        let mut exposed: u64 = 0;
        let mut gross: u64 = 0;
        let mut pinned_cost: u64 = 0;
        let mut connected_count = 0u32;

        for member in &members {
            let name = member.get("name").and_then(|v| v.as_str()).unwrap_or_default().to_string();
            let Some(sc) = cost_map.get(&name) else { continue };
            if !sc.connected { continue; }
            connected_count += 1;
            let tools_sel = selection_of(member, "tools");
            let prompts_sel = selection_of(member, "prompts");
            let resources_sel = selection_of(member, "resources");
            let pinned: Vec<String> = member.get("pinnedTools")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            for item in &sc.items {
                gross += item.cost;
                let (sel, key) = match item.kind.as_str() {
                    "tool" => (&tools_sel, short_name(&item.name, &name)),
                    "prompt" => (&prompts_sel, short_name(&item.name, &name)),
                    _ => (&resources_sel, item.name.clone()),
                };
                if item.enabled && is_selected(sel, &key) {
                    exposed += item.cost;
                    if item.kind == "tool" && pinned.iter().any(|p| p == &key) {
                        pinned_cost += item.cost;
                    }
                }
            }
        }

        // Smart Routing lane cost: meta tool definitions for $smart/{group}
        // (flat + progressive) + pinned tool cost, mirroring upstream
        // smartRoutingCostFor. Null while Smart Routing is off.
        let smart_routing = if smart_enabled {
            // 按分组 scope 计算（上游 smartRoutingCostFor → computeSmartRoutingScope）：
            // meta 工具描述中的 servers 列表是 token 主体，必须与该分组实际
            // 服务路径（rmcp_bridge 的 compute_scope_with）一致，否则每组同值。
            let (scope_desc, servers_list, _) = crate::smart_routing::meta::compute_scope_with(
                &format!("$smart/{}", group.name),
                None,
            )
            .await;
            let full_n: Option<u32> = if smart_settings.progressive_disclosure {
                None
            } else {
                Some(smart_settings.full_schema_top_n.unwrap_or(3))
            };
            let sum_cost = |tools: &[serde_json::Value]| -> u64 {
                tools.iter()
                    .map(|t| {
                        let d = serde_json::json!({
                            "name": t.get("name"),
                            "description": t.get("description"),
                            "inputSchema": t.get("inputSchema"),
                        });
                        estimate_json_tokens(&d)
                    })
                    .sum()
            };
            let base = sum_cost(&crate::smart_routing::meta::build_meta_tools(&scope_desc, &servers_list, false, full_n, &[]))
                + pinned_cost;
            let pd = sum_cost(&crate::smart_routing::meta::build_meta_tools(&scope_desc, &servers_list, true, None, &[]))
                + pinned_cost;
            serde_json::json!({ "base": base, "progressiveDisclosure": pd })
        } else {
            serde_json::Value::Null
        };

        result.push(serde_json::json!({
            "id": group.id,
            "name": group.name,
            "connectedCount": connected_count,
            "totalCount": members.len(),
            "direct": { "exposed": exposed, "gross": gross },
            "smartRouting": smart_routing,
        }));
    }

    Ok(result)
}
