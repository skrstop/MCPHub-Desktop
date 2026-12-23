use crate::models::server::{Tool, ToolCallResult};
use anyhow::Result;
use async_trait::async_trait;
use serde_json::Value;

/// Common interface for any MCP transport backend
#[async_trait]
pub trait McpTransport: Send + Sync {
    /// Initialize connection and perform MCP handshake
    async fn connect(&mut self) -> Result<()>;
    /// Gracefully disconnect
    async fn disconnect(&mut self) -> Result<()>;
    /// Returns true if the transport is connected and healthy
    fn is_connected(&self) -> bool;
    /// The server version reported by the MCP `initialize` handshake
    /// (`serverInfo.version`), if any. Used for best-effort "update available"
    /// checks. Defaults to `None`.
    fn server_version(&self) -> Option<String> {
        None
    }
    /// The MCP protocol version negotiated during the handshake (origin #1379).
    /// Defaults to `None` for transports that don't track it (SSE/OpenAPI).
    fn protocol_version(&self) -> Option<String> {
        None
    }
    /// Retrieve the list of tools from the remote server
    async fn list_tools(&self) -> Result<Vec<Tool>>;
    /// List tools plus the upstream-advertised list TTL (2026-07-28
    /// CacheableResult). Only a positive, non-paged upstream TTL counts as
    /// freshness (origin #1277: paged lists record none). Default: no TTL.
    async fn list_tools_with_ttl(&self) -> Result<(Vec<Tool>, Option<u64>)> {
        let tools = self.list_tools().await?;
        Ok((tools, None))
    }
    /// Invoke a tool by name with the given arguments
    async fn call_tool(&self, name: &str, arguments: Value) -> Result<ToolCallResult> {
        self.call_tool_with_meta(name, arguments, None).await
    }

    /// A2 MRTR / A9 OTel: call with request-level `_meta` merged into the
    /// upstream JSON-RPC params (inputResponses retry, traceparent, …).
    /// Default impl delegates to [`call_tool`] and drops `_meta` — only the
    /// Streamable HTTP transport carries it upstream.
    async fn call_tool_with_meta(
        &self,
        name: &str,
        arguments: Value,
        request_meta: Option<Value>,
    ) -> Result<ToolCallResult> {
        let _ = request_meta;
        self.call_tool(name, arguments).await
    }

    /// #1669 (D7): 带输入履约的工具调用。默认实现 = 普通调用（不支持履约的传输
    /// 保持现状）；rmcp 传输 override 为混合循环。`relay` = 该调用的下游中继。
    async fn call_tool_with_input_fulfillment(
        &self,
        name: &str,
        arguments: Value,
        relay: crate::mcp::elicitation::ElicitationRelay,
    ) -> Result<ToolCallResult> {
        let _ = relay;
        self.call_tool(name, arguments).await
    }

    /// Read an upstream resource by URI (MCP Apps #1303: dynamic `ui://`
    /// widget URIs are not pre-registered in `resources/list`, so the hub
    /// reads them straight from upstream). Default: not supported on this
    /// transport (SSE/OpenAPI servers have no `resources/read` surface).
    async fn read_resource(
        &self,
        uri: &str,
    ) -> Result<Vec<rmcp::model::ResourceContents>> {
        let _ = uri;
        Err(anyhow::anyhow!("resources not supported on this transport"))
    }

    /// 上游 resources/list（桥接聚合面用）。默认不支持（SSE/OpenAPI 无
    /// resources 面）——返回空列表让聚合面跳过，不当作错误。
    async fn list_resources(&self) -> Result<Vec<rmcp::model::Resource>> {
        Ok(Vec::new())
    }

    /// Per-connection elicitation relay slot (origin #1370 mirror). Only the
    /// rmcp stdio/HTTP transports implement this; SSE/OpenAPI transports have
    /// no elicitation support and return `None` (upstream elicitation there
    /// is declined by the handler default).
    fn elicitation_slot(&self) -> Option<crate::mcp::elicitation::ElicitationSlot> {
        None
    }
    /// Connection-lifetime URL-mode completion forwarder slot (see
    /// mcp::elicitation). Default None — SSE/OpenAPI transports unaffected.
    fn elicitation_notify_slot(&self) -> Option<crate::mcp::elicitation::ElicitNotifySlot> {
        None
    }
    /// #1806: 关闭通知接收端——child 自退出 / 主动 disconnect 后触发一次。
    /// 默认 None（该传输不做自退出检测，on_demand watcher 永不触发）。
    fn closed_notified(&self) -> Option<tokio::sync::watch::Receiver<()>> {
        None
    }

    /// 上游 #1787：向 upstream 发送自定义方法请求（skills/list、skills/get、
    /// resources/directory/read）。默认不支持（SSE/OpenAPI 传输）。
    async fn custom_request(&self, method: &str, params: Value) -> Result<Value> {
        let _ = (method, params);
        Err(anyhow::anyhow!("custom requests not supported on this transport"))
    }

    /// 上游 ServerCapabilities.extensions 的原始 map（未声明则 None）。
    /// 上游 #1787：判定 upstream 是否广告 skills 扩展。
    fn server_capability_extensions(&self) -> Option<Value> {
        None
    }

    /// 上游是否声明 resources 能力（上游 #1787 代理前置条件之一）。
    fn upstream_supports_resources(&self) -> bool {
        false
    }

    /// 上游是否为 2026 modern 协议（server/discover 成功）。默认 false。
    fn upstream_modern(&self) -> bool {
        false
    }

    /// 上游 prompts/list（#281 镜像：上游 prompt 代理面）。默认空列表
    /// （SSE/OpenAPI/graphql 传输无 prompts 面——聚合面跳过，不当作错误）。
    async fn list_prompts(&self) -> Result<Vec<rmcp::model::Prompt>> {
        Ok(Vec::new())
    }

    /// 上游 prompts/get（#281 镜像）。默认不支持。
    async fn get_prompt(
        &self,
        name: &str,
        arguments: Value,
    ) -> Result<rmcp::model::GetPromptResult> {
        let _ = (name, arguments);
        Err(anyhow::anyhow!("prompts not supported on this transport"))
    }
}

/// Thin wrapper that holds a boxed transport and the server name
pub struct McpClient {
    pub server_name: String,
    transport: Box<dyn McpTransport>,
}

impl McpClient {
    pub fn new(server_name: impl Into<String>, transport: Box<dyn McpTransport>) -> Self {
        Self {
            server_name: server_name.into(),
            transport,
        }
    }

    pub async fn connect(&mut self) -> Result<()> {
        self.transport.connect().await
    }

    pub async fn disconnect(&mut self) -> Result<()> {
        self.transport.disconnect().await
    }

    pub fn is_connected(&self) -> bool {
        self.transport.is_connected()
    }

    pub fn server_version(&self) -> Option<String> {
        self.transport.server_version()
    }

    pub fn protocol_version(&self) -> Option<String> {
        self.transport.protocol_version()
    }

    /// #1806: transport 关闭通知接收端（模块私有 transport 的跨模块出口）。
    pub fn closed_notified(&self) -> Option<tokio::sync::watch::Receiver<()>> {
        self.transport.closed_notified()
    }

    /// 上游 #1787：自定义方法请求透传（skills/list 等代理面）。
    pub async fn custom_request(&self, method: &str, params: Value) -> Result<Value> {
        self.transport.custom_request(method, params).await
    }

    /// 上游 ServerCapabilities.extensions 原始 map（未声明则 None）。
    pub fn server_capability_extensions(&self) -> Option<Value> {
        self.transport.server_capability_extensions()
    }

    /// 上游是否声明 resources 能力。
    pub fn upstream_supports_resources(&self) -> bool {
        self.transport.upstream_supports_resources()
    }

    /// 上游是否为 2026 modern 协议（server/discover 成功）。
    pub fn upstream_modern(&self) -> bool {
        self.transport.upstream_modern()
    }

    pub async fn list_tools(&self) -> Result<Vec<Tool>> {
        self.transport.list_tools().await
    }

    pub async fn list_tools_with_ttl(&self) -> Result<(Vec<Tool>, Option<u64>)> {
        self.transport.list_tools_with_ttl().await
    }

    pub async fn call_tool(&self, name: &str, arguments: Value) -> Result<ToolCallResult> {
        self.transport.call_tool(name, arguments).await
    }

    /// A2/A9: variant that forwards request-level `_meta` upstream.
    pub async fn call_tool_with_meta(
        &self,
        name: &str,
        arguments: Value,
        request_meta: Option<Value>,
    ) -> Result<ToolCallResult> {
        self.transport.call_tool_with_meta(name, arguments, request_meta).await
    }

    /// #1669 (D7): variant that drives the input_required fulfillment loop.
    pub async fn call_tool_with_input_fulfillment(
        &self,
        name: &str,
        arguments: Value,
        relay: crate::mcp::elicitation::ElicitationRelay,
    ) -> Result<ToolCallResult> {
        self.transport
            .call_tool_with_input_fulfillment(name, arguments, relay)
            .await
    }

    /// #1303: read an upstream resource (see [`McpTransport::read_resource`]).
    pub async fn read_resource(
        &self,
        uri: &str,
    ) -> Result<Vec<rmcp::model::ResourceContents>> {
        self.transport.read_resource(uri).await
    }

    /// 上游 resources/list（见 [`McpTransport::list_resources`]）。
    pub async fn list_resources(&self) -> Result<Vec<rmcp::model::Resource>> {
        self.transport.list_resources().await
    }

    /// #1370: per-connection elicitation relay slot, if this transport
    /// supports elicitation forwarding.
    pub fn elicitation_slot(&self) -> Option<crate::mcp::elicitation::ElicitationSlot> {
        self.transport.elicitation_slot()
    }

    pub fn elicitation_notify_slot(
        &self,
    ) -> Option<crate::mcp::elicitation::ElicitNotifySlot> {
        self.transport.elicitation_notify_slot()
    }

    /// #281 镜像：上游 prompts/list（见 [`McpTransport::list_prompts`]）。
    pub async fn list_prompts(&self) -> Result<Vec<rmcp::model::Prompt>> {
        self.transport.list_prompts().await
    }

    /// #281 镜像：上游 prompts/get（见 [`McpTransport::get_prompt`]）。
    pub async fn get_prompt(
        &self,
        name: &str,
        arguments: Value,
    ) -> Result<rmcp::model::GetPromptResult> {
        self.transport.get_prompt(name, arguments).await
    }
}
