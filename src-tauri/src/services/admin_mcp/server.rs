//! /mcp-admin stateless Axum 路由：极简 JSON-RPC 分发（initialize / notifications/initialized
//! / ping / tools/list / tools/call），不下发会话、不落任何状态。
//! 禁止复用 rmcp_service/HubBridge（数据面与管理面隔离）。

use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{json, Value};

use crate::services::admin_mcp::authenticator::{
    authenticate_admin_mcp, AdminMcpAuthError, AdminMcpPrincipal,
};
use crate::services::admin_mcp::contract::INSTRUCTIONS;
use crate::services::admin_mcp::dispatch::{call_tool, tool_to_json, visible_tools};
use crate::services::admin_mcp::settings::resolved_admin_mcp_settings;

const SUPPORTED_PROTOCOL_VERSIONS: [&str; 3] = ["2024-11-05", "2025-03-26", "2025-06-18"];

fn json_response(status: StatusCode, body: Value) -> Response {
    (status, axum::Json(body)).into_response()
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn unauthorized(headers: &HeaderMap, reason: &str) -> Response {
    crate::services::http_server::build_oauth_401_at(headers, "/mcp-admin", reason)
}

/// GET/DELETE → 405（stateless 无 SSE 流、无会话可终止）。
pub async fn admin_mcp_request(method: axum::http::Method, headers: HeaderMap, body: String) -> Response {
    if method != axum::http::Method::POST {
        return json_response(
            StatusCode::METHOD_NOT_ALLOWED,
            json!({ "error": "method not allowed" }),
        );
    }
    handle_admin_mcp_request(&headers, &body).await
}

/// 路由层开关：enabled=false（生效值）→ 404（照上游）。
async fn handle_admin_mcp_request(headers: &HeaderMap, body: &str) -> Response {
    let resolved = resolved_admin_mcp_settings().await;
    if !resolved.enabled {
        return json_response(StatusCode::NOT_FOUND, json!({ "error": "not_found" }));
    }
    let principal = match authenticate_admin_mcp(headers, "mcp-admin").await {
        Ok(p) => p,
        Err(AdminMcpAuthError::Missing) => return unauthorized(headers, "missing"),
        Err(AdminMcpAuthError::Invalid) => return unauthorized(headers, "invalid"),
    };

    // 批数组按 mcp_leniency_middleware 同口径解析；单条对象按单条处理。
    let parsed: Result<Value, _> = serde_json::from_str(body);
    let Ok(payload) = parsed else {
        return json_response(
            StatusCode::BAD_REQUEST,
            rpc_error(Value::Null, -32700, "Parse error"),
        );
    };
    match payload {
        Value::Array(batch) => {
            let mut responses = Vec::new();
            for item in batch {
                if let Some(resp) = handle_single(&principal, item).await {
                    responses.push(resp);
                }
            }
            if responses.is_empty() {
                return StatusCode::ACCEPTED.into_response();
            }
            json_response(StatusCode::OK, Value::Array(responses))
        }
        item => match handle_single(&principal, item).await {
            Some(resp) => json_response(StatusCode::OK, resp),
            // notification：202 空 body
            None => StatusCode::ACCEPTED.into_response(),
        },
    }
}

/// 单条 JSON-RPC；None = notification（无响应）。
async fn handle_single(principal: &AdminMcpPrincipal, item: Value) -> Option<Value> {
    let id = item.get("id").cloned().unwrap_or(Value::Null);
    let method = item.get("method").and_then(Value::as_str).unwrap_or_default().to_string();
    let params = item.get("params").cloned().unwrap_or(json!({}));
    match method.as_str() {
        "initialize" => {
            let requested = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or("2025-06-18");
            // 取客户端所报、且在支持集内的最高版本；不支持则回落最新支持版。
            let negotiated = if SUPPORTED_PROTOCOL_VERSIONS.contains(&requested) {
                requested
            } else {
                SUPPORTED_PROTOCOL_VERSIONS[2]
            };
            Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": negotiated,
                    "capabilities": { "tools": {} },
                    "serverInfo": {
                        "name": "mcphub-admin",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "instructions": INSTRUCTIONS
                }
            }))
        }
        "notifications/initialized" => None,
        "ping" => Some(json!({ "jsonrpc": "2.0", "id": id, "result": {} })),
        "tools/list" => {
            let resolved = resolved_admin_mcp_settings().await;
            let tools = visible_tools(principal, resolved.read_only);
            Some(json!({ "jsonrpc": "2.0", "id": id, "result": { "tools": tools } }))
        }
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
            let args = params.get("arguments").cloned();
            let result = call_tool(principal, &name, args.as_ref()).await;
            let body = match result {
                Ok(value) => json!({
                    "content": [{ "type": "text", "text": serde_json::to_string(&value).unwrap_or_default() }],
                    "structuredContent": value,
                }),
                Err(message) => json!({
                    "content": [{ "type": "text", "text": message }],
                    "isError": true,
                }),
            };
            Some(json!({ "jsonrpc": "2.0", "id": id, "result": body }))
        }
        other if other.starts_with("notifications/") => None,
        _ => Some(rpc_error(id, -32601, "Method not found")),
    }
}

/// tools/list 的单工具 JSON（供文档命令复用）。
pub fn tool_doc(def: &crate::services::admin_mcp::tool_catalog::AdminToolDef) -> Value {
    tool_to_json(def)
}
