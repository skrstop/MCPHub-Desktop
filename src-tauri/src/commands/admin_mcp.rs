//! admin MCP 文档命令（UI 只读展示用；documentation command 先例：rag_tools/decision_tools）。

use tauri::State;

use crate::commands::auth::SessionState;
use crate::services::admin_mcp::contract::INSTRUCTIONS;
use crate::services::admin_mcp::settings::resolved_admin_mcp_settings;
use crate::services::admin_mcp::tool_catalog::admin_tools;

/// 门控 servers.view（文档性展示）；返回 T5.1 步骤 5 定义的形状
/// （enabled/readOnly 走 resolve 生效值）。
#[tauri::command]
pub async fn admin_tools_docs(session: State<'_, SessionState>) -> Result<serde_json::Value, String> {
    crate::commands::config::require_access(&session, "servers.view").await?;
    let resolved = resolved_admin_mcp_settings().await;
    let tools: Vec<serde_json::Value> = admin_tools()
        .iter()
        .map(crate::services::admin_mcp::server::tool_doc)
        .collect();
    Ok(serde_json::json!({
        "enabled": resolved.enabled,
        "readOnly": resolved.read_only,
        "envOverridden": resolved.env_overridden,
        "instructions": INSTRUCTIONS,
        "tools": tools,
    }))
}
