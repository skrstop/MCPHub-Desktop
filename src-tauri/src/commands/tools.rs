use tauri::State;

use crate::{
    mcp::pool,
    models::server::{Tool, ToolCallResult},
    services::{app_logger, log_service, server_tool_config_service},
};
use crate::commands::auth::SessionState;
use crate::services::server_service;
use std::collections::HashMap;
use serde_json::Value;

#[tauri::command]
pub async fn list_tools(
    session: State<'_, SessionState>,
    server_name: Option<String>,
) -> Result<Vec<Tool>, String> {
    // 与 list_servers 同级门控：工具面（名称/描述/inputSchema）属 servers.view
    // 可见域，未授权会话不得枚举。
    crate::commands::config::require_access(&session, "servers.view").await?;
    // 归属过滤：非 admin 不得枚举他人 private 服务器的工具面（与 list_servers 同口径）
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(name) = &server_name {
            if let Some(p) = &principal {
                if let Some(cfg) = server_service::get_by_name(name).await.map_err(|e| e.to_string())? {
                    if !crate::services::data_scope::server_visible(p, &cfg) {
                        return Err("Permission denied".to_string());
                    }
                }
            }
        }
    }
    if let Some(name) = server_name {
        let tools = pool::list_tools_for(&name).await.map_err(|e| e.to_string())?;
        server_tool_config_service::apply_tool_filters(&name, tools)
            .await
            .map_err(|e| e.to_string())
    } else {
        let all_tools = pool::list_all_tools().await;
        // 归属过滤（与 Some 分支同口径）：非 admin 不得枚举他人 private
        // 服务器的工具面。
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        let visible: std::collections::HashSet<String> = match &principal {
            Some(p) if p.is_admin => all_tools.iter().map(|t| t.server_name.clone()).collect(),
            Some(p) => {
                let mut set = std::collections::HashSet::new();
                for name in all_tools.iter().map(|t| t.server_name.clone()).collect::<std::collections::HashSet<_>>() {
                    if let Ok(Some(cfg)) = server_service::get_by_name(&name).await {
                        if crate::services::data_scope::server_visible(p, &cfg) {
                            set.insert(name);
                        }
                    }
                }
                set
            }
            None => std::collections::HashSet::new(),
        };
        // Group by server and apply per-server filters
        let mut by_server: HashMap<String, Vec<Tool>> = HashMap::new();
        for tool in all_tools {
            if !visible.contains(&tool.server_name) {
                continue;
            }
            by_server.entry(tool.server_name.clone()).or_default().push(tool);
        }
        let mut filtered: Vec<Tool> = Vec::new();
        for (sname, stools) in by_server {
            let f = server_tool_config_service::apply_tool_filters(&sname, stools)
                .await
                .unwrap_or_default();
            filtered.extend(f);
        }
        Ok(filtered)
    }
}

#[tauri::command]
pub async fn call_tool(
    session: State<'_, SessionState>,
    server_name: String,
    tool_name: String,
    arguments: Value,
) -> Result<ToolCallResult, String> {
    // Executes arbitrary upstream tools; admin-gated in multi-user mode
    // (skipAuth short-circuits).
    crate::commands::config::require_access(&session, "servers.call").await?;
    // MCP 规范：arguments 必须为对象；缺失/Null 补 {}，数组/标量明确拒绝（#1762）。
    let arguments = crate::services::call_args::validate_call_arguments(Some(arguments))
        .map_err(|e| e.to_string())?;
    // 归属守卫：非 admin 不得以服务器 owner 配置的凭据调用他人 private 服务器
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?;
        if let Some(p) = &principal {
            if let Some(cfg) = server_service::get_by_name(&server_name).await.map_err(|e| e.to_string())? {
                if !crate::services::data_scope::server_visible(p, &cfg) {
                    return Err("Permission denied".to_string());
                }
            }
        }
    }
    // #1299 parity: opt-in pre-call guard for high-risk arguments.
    // Code Mode exemption (R23, bridge parity): the `code` field holds
    // sandboxed JS whose template literals false-positive the shell-injection
    // heuristics; the sandbox's inner `tools.call` re-enters the guarded
    // dispatch and is checked strictly there.
    // R34: exemption additionally requires the BUILTIN server — an upstream
    // server naming its tool `smart_code_execute` must NOT skip the guard.
    if !(server_name == crate::rag::service::BUILTIN_SERVER_NAME
        && crate::smart_routing::code_mode::is_code_mode_tool(&tool_name))
    {
        crate::services::tool_call_guard::assert_safe(&arguments)
            .await
            .map_err(|e| e)?;
    }
    // Check if tool is enabled before calling
    let tools = pool::list_tools_for(&server_name).await.map_err(|e| e.to_string())?;
    let filtered = server_tool_config_service::apply_tool_filters(&server_name, tools)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(tool) = filtered.iter().find(|t| t.name == tool_name) {
        if !tool.enabled {
            return Err(format!("Tool '{}' is disabled", tool_name));
        }
    }

    // #1399: unified tool access policy. The Tauri face has no bearer-key
    // context (subject key_id = None): key-scoped rules never apply here,
    // global rules do — same semantics as origin's keyless callers.
    {
        let policy = crate::services::tool_policy::get_tool_policy(None, None).await;
        if policy.is_active() {
            let decision = policy.authorize(&server_name, Some(&tool_name));
            if decision.decision == "deny" {
                let _ = log_service::write_activity(
                    &server_name,
                    &tool_name,
                    Some(0),
                    "error",
                    Some(arguments.clone()),
                    None,
                    Some(&crate::services::tool_policy::audit_text(
                        &decision,
                        policy.server_id(&server_name),
                        policy.group_id(),
                    )),
                    None,
                )
                .await;
                return Err(format!("Tool not available: {tool_name}"));
            }
        }
    }

    let start = std::time::Instant::now();
    // 600s dead-transport guard (mcp::time): the rmcp HTTP upstream has no
    // internal call timeout; without this the UI tool-call command pends
    // forever on a hung upstream. Same budget as the HTTP /mcp bridge path.
    // 凭据按用户注入：非 admin 且持有个人凭据/OAuth 时走 principal 池
    //（与 HTTP 桥接同一路由语义），否则共享池（admin 身份）。
    let actor = crate::services::data_scope::principal_from_session(&session)
        .await
        .ok()
        .flatten()
        .map(|p| p.username);
    let result = crate::mcp::time::timeout_tool_call(
        crate::mcp::principal_pool::call_tool_for_principal(
            actor.as_deref(),
            &server_name,
            &tool_name,
            arguments.clone(),
        ),
    )
    .await;
    let duration_ms = start.elapsed().as_millis() as i64;

    match result {
        Ok(tool_result) => {
            let status = if tool_result.is_error { "error" } else { "success" };
            let output = serde_json::to_value(&tool_result).ok();

            // Log to system logs (app_log)
            let log_msg = format!("[{}] Tool '{}' call {} ({}ms)", server_name, tool_name, status, duration_ms);
            if tool_result.is_error {
                app_logger::log_to_db("warn", &log_msg);
            } else {
                app_logger::log_to_db("info", &log_msg);
            }

            // Log to activity_log
            let _ = log_service::write_activity(
                &server_name,
                &tool_name,
                Some(duration_ms),
                status,
                Some(arguments),
                output,
                None,
                None, // No client IP for Tauri commands
            )
            .await;
            Ok(tool_result)
        }
        Err(e) => {
            let err_msg = e.to_string();

            // Log to system logs (app_log)
            let log_msg = format!("[{}] Tool '{}' call failed ({}ms): {}", server_name, tool_name, duration_ms, err_msg);
            app_logger::log_to_db("error", &log_msg);

            // Log to activity_log
            let _ = log_service::write_activity(
                &server_name,
                &tool_name,
                Some(duration_ms),
                "error",
                Some(arguments),
                None,
                Some(&err_msg),
                None, // No client IP for Tauri commands
            )
            .await;
            Err(err_msg)
        }
    }
}
