//! GraphQL MCP transport — bridges the graphql service executor onto the
//! pool's `McpTransport` surface (same shape as `OpenapiTransport`: no
//! process, tools fully determined at connect time).

use async_trait::async_trait;
use serde_json::{json, Value};
use std::collections::HashMap;

use super::client::McpTransport;
use crate::models::server::{Tool, ToolCallResult};
use crate::services::graphql::executor::{GraphqlExecutor, GraphqlToolResult};
use crate::services::graphql::OperationTool;

pub struct GraphqlTransport {
    server_name: String,
    executor: tokio::sync::Mutex<GraphqlExecutor>,
    connected: bool,
}

impl GraphqlTransport {
    pub fn new(server_name: impl Into<String>, executor: GraphqlExecutor) -> Self {
        Self {
            server_name: server_name.into(),
            executor: tokio::sync::Mutex::new(executor),
            connected: false,
        }
    }
}

fn tool_from_operation(server_name: &str, op: &OperationTool) -> Tool {
    Tool {
        name: op.name.clone(),
        description: Some(op.description.clone()),
        input_schema: op.input_schema.clone(),
        server_name: server_name.to_string(),
        enabled: true,
        annotations: None,
        output_schema: None,
        title: None,
        execution: None,
        hidden_params: None,
        disable_result_compression: None,
        icons: None,
        meta: None,
        description_overridden: false,
    }
}

fn result_from_graphql(server_name: &str, name: &str, r: GraphqlToolResult) -> ToolCallResult {
    // Body preserved verbatim; a non-empty upstream `errors` array surfaces as
    // isError (partial results are not success — upstream mcpTools.ts #1663).
    let content = vec![json!({
        "type": "text",
        "text": serde_json::to_string(&r.body).unwrap_or_else(|_| "{}".to_string()),
    })];
    let sizes: Vec<usize> = content
        .iter()
        .map(|c| serde_json::to_string(c).map(|s| s.len()).unwrap_or(0))
        .collect();
    let msg = format!(
        "[{}] GraphQL call_tool {}: name={}, has_errors={}, bytes={:?}",
        server_name,
        if r.has_errors { "ERRORS" } else { "OK" },
        name,
        r.has_errors,
        sizes
    );
    if r.has_errors {
        log::warn!("{msg}");
        crate::services::app_logger::log_to_db("warn", &msg);
    } else {
        log::info!("{msg}");
        crate::services::app_logger::log_to_db("info", &msg);
    }
    ToolCallResult {
        content,
        is_error: r.has_errors,
        structured_content: None,
        raw_meta: None,
    }
}

#[async_trait]
impl McpTransport for GraphqlTransport {
    async fn connect(&mut self) -> anyhow::Result<()> {
        // Tools were built by the pool before transport construction
        // (initialize runs there so failures map onto the connect error path).
        self.connected = true;
        Ok(())
    }

    async fn disconnect(&mut self) -> anyhow::Result<()> {
        self.connected = false;
        Ok(())
    }

    fn is_connected(&self) -> bool {
        self.connected
    }

    async fn list_tools(&self) -> anyhow::Result<Vec<Tool>> {
        let executor = self.executor.lock().await;
        Ok(executor
            .tools()
            .iter()
            .map(|op| tool_from_operation(&self.server_name, op))
            .collect())
    }

    async fn call_tool(&self, name: &str, arguments: Value) -> anyhow::Result<ToolCallResult> {
        let mut executor = self.executor.lock().await;
        let passthrough: HashMap<String, String> = HashMap::new();
        let result = executor
            .call_tool(name, &arguments, &passthrough)
            .await
            .map_err(|e| {
                let msg = format!(
                    "[{}] GraphQL call_tool FAILED: name={}, error={}",
                    self.server_name, name, e
                );
                log::warn!("{msg}");
                crate::services::app_logger::log_to_db("warn", &msg);
                anyhow::anyhow!("Tool '{}' call failed: {}", name, e)
            })?;
        Ok(result_from_graphql(&self.server_name, name, result))
    }
}
