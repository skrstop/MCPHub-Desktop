use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

/// MCP server transport type, mirrors the original TypeScript ServerConfig
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, sqlx::Type)]
#[serde(rename_all = "kebab-case")]
#[sqlx(type_name = "TEXT", rename_all = "kebab-case")]
pub enum ServerType {
    Stdio,
    Sse,
    #[serde(rename = "streamable-http")]
    StreamableHttp,
    Openapi,
    /// GraphQL server type (upstream #1663): a fixed set of predefined query
    /// operations exposed as MCP tools. No process — the pool serves the
    /// tools from the configured schema + operation documents.
    Graphql,
    /// Route server type (upstream #1961/#2014): a virtual server that
    /// projects one primary member's tools and dispatches calls to members
    /// selected by the X-MCP-Route header. No process — the pool entry is a
    /// synthetic snapshot maintained by route_server_service.
    Route,
    /// A virtual app-level server (no process / no DB row). Currently the RAG
    /// server, which exposes rag_search/rag_get/rag_tag_search. Builtin
    /// servers are injected into `list_servers` when their feature is enabled
    /// and are otherwise treated like any server by the group aggregation.
    #[serde(rename = "builtin")]
    Builtin,
}

impl Default for ServerType {
    fn default() -> Self {
        Self::Stdio
    }
}

/// Options for MCP server connection behavior
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServerOptions {
    pub timeout: Option<u64>,
    pub reset_timeout_on_progress: Option<bool>,
    pub max_total_timeout: Option<u64>,
    /// Origin #1284: stdio read buffer limit in bytes (JS SDK option, default
    /// 10 MiB). Persisted for config round-trip parity; the desktop's rmcp
    /// transport has no buffer cap, so this is accepted but not consumed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_buffer_size: Option<u64>,
}

/// OpenAPI security configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenApiSecurity {
    #[serde(rename = "type")]
    pub security_type: String,
    pub api_key: Option<OpenApiApiKey>,
    pub http: Option<OpenApiHttpAuth>,
    pub oauth2: Option<OpenApiOAuth2>,
    pub open_id_connect: Option<OpenApiOpenIdConnect>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenApiApiKey {
    pub name: String,
    #[serde(rename = "in")]
    pub location: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenApiHttpAuth {
    pub scheme: String,
    pub credentials: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenApiOAuth2 {
    pub token: String,
    /// Client-credentials flow fields (upstream #1663 graphql). Optional so
    /// the existing openapi `oauth2: { token }` shape keeps deserializing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_secret: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scopes: Option<Vec<String>>,
    /// Access token expiration (epoch milliseconds). Absent = no expiry known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenApiOpenIdConnect {
    pub url: String,
    pub token: String,
}

/// OpenAPI server configuration
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenApiConfig {
    /// URL to fetch the OpenAPI spec from
    pub url: Option<String>,
    /// Inline OpenAPI spec JSON
    pub schema: Option<serde_json::Value>,
    /// OpenAPI version (default "3.1.0")
    #[serde(default = "default_openapi_version")]
    pub version: String,
    /// Security configuration
    pub security: Option<OpenApiSecurity>,
    /// Authentication for the specification download (origin #1079/#1604).
    /// Omission inherits API authentication behaviour (user headers attached,
    /// no `security` credentials). Explicit `type: "none"` downloads
    /// anonymously — no credentials and no static headers. Other types name a
    /// dedicated credential used only for the document fetch.
    #[serde(default)]
    pub spec_security: Option<OpenApiSecurity>,
    /// Headers to pass through to the target API
    #[serde(default)]
    pub passthrough_headers: Vec<String>,
}

fn default_openapi_version() -> String {
    "3.1.0".to_string()
}

/// GraphQL server configuration (upstream #1663, `ServerConfig.graphql`).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GraphqlConfig {
    /// Inline SDL schema document
    pub schema: Option<String>,
    /// Schema document path, resolved inside `root`
    pub schema_path: Option<String>,
    /// Directory boundary for `schemaPath` and operation paths
    pub root: Option<String>,
    pub operations: Option<Vec<GraphqlOperationConfig>>,
    /// Reuses the openapi security shape (apiKey/http/oauth2/openIdConnect)
    pub security: Option<OpenApiSecurity>,
    /// Header names to pass through from tool calls to the GraphQL endpoint
    #[serde(default)]
    pub passthrough_headers: Option<Vec<String>>,
}

/// One predefined GraphQL operation exposed as a tool (#1663). Exactly one of
/// `document` (inline) or `path` (file inside `graphql.root`) must be set.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GraphqlOperationConfig {
    pub document: Option<String>,
    pub path: Option<String>,
    /// Tool description override; the operation name stays the tool name
    pub description: Option<String>,
}

/// Route server configuration (upstream #1961/#2014, `ServerConfig.route`):
/// select among identical MCP servers via the X-MCP-Route header.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RouteConfig {
    /// Real server name whose tools/list and identity serve as the reference.
    pub primary: String,
    /// Strict identity check against primary (defaults to true).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub require_identical: Option<bool>,
    /// Default route synonym used when the X-MCP-Route header is omitted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_route: Option<String>,
    /// Map of X-MCP-Route synonym -> real server name.
    #[serde(default)]
    pub members: HashMap<String, String>,
}

/// One member's live validation state inside a route (upstream RouteMemberStatus).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteMemberStatus {
    pub synonym: String,
    pub server_name: String,
    pub is_primary: bool,
    /// ok | error | unavailable
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub checked_at: String,
}

/// Live member validation state for a route server (upstream RouteValidationStatus).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteValidationStatus {
    /// ok | error
    pub status: String,
    pub primary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub primary_synonym: Option<String>,
    pub require_identical: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_route: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub checked_at: String,
    pub members: Vec<RouteMemberStatus>,
}

/// Upstream capability summary (upstream #2019 `UpstreamCapabilitySummary`):
/// which optional upstream capabilities the dashboard should surface.
/// Desktop scope: skills/events are extension *declarations* only (no catalog
/// pull — the desktop has no events consumer and skills ride the existing
/// proxy_skills pass-through).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CapabilitySummary {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub skills: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub events: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub apps: bool,
}

/// Summarize upstream capabilities from the raw extensions map
/// (upstream summarizeUpstreamCapabilities desktop port). Returns None when
/// nothing notable is declared.
pub fn summarize_capability_extensions(extensions: Option<&serde_json::Value>) -> Option<CapabilitySummary> {
    let Some(Value::Object(map)) = extensions else {
        return None;
    };
    let has = |key: &str| map.contains_key(key);
    let summary = CapabilitySummary {
        skills: has(crate::mcp::upstream_skills::SKILLS_EXTENSION_ID),
        events: has("io.modelcontextprotocol/events"),
        apps: has(crate::mcp::mcp_apps::MCP_APPS_EXTENSION_ID),
    };
    if summary.skills || summary.events || summary.apps {
        Some(summary)
    } else {
        None
    }
}


/// Proxychains4 proxy configuration for STDIO servers (upstream field kept for
/// config round-tripping; the desktop runtime does not yet spawn proxychains).
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProxychainsConfig {
    pub enabled: Option<bool>,
    /// socks4 | socks5 | http
    #[serde(rename = "type")]
    pub proxy_type: Option<String>,
    pub host: Option<String>,
    pub port: Option<u16>,
    pub username: Option<String>,
    pub password: Option<String>,
    pub config_path: Option<String>,
}

/// OAuth client credentials for an upstream MCP server (sse / streamable-http /
/// openapi). Mirrors the frontend `ServerConfig.oauth` shape (origin parity).
/// The static fields here describe the OAuth client; tokens obtained via the
/// authorization flow live in the `oauth_upstream_tokens` DB table (v30), NOT
/// in the config — except `access_token`/`refresh_token` which support the
/// "static pre-obtained token" mode and the legacy hand-filled flow.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ServerOauthConfig {
    /// Origin #1293: admin-only exception allowing a plain-HTTP token endpoint
    /// for this upstream. Gated in `services::oauth_upstream`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_insecure_token_endpoint: Option<bool>,
    /// Origin #1974: explicit per-server OAuth toggle. Default (omitted or
    /// true) allows automatic 401-driven OAuth discovery; `false` disables
    /// OAuth entirely for this server — no discovery, no Authorization header
    /// from the oauth block (static tokens included), only configured
    /// headers (e.g. x-api-key) are sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    /// Origin #1390: explicit upstream authorization-server metadata (issuer +
    /// endpoints). Stored for config round-trip parity with origin deployments;
    /// the desktop flow uses the hand-filled `authorization_endpoint` /
    /// `token_endpoint` static mode instead (rmcp AuthorizationManager runs
    /// its own discovery), so this object has no runtime consumer yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_server_metadata: Option<serde_json::Value>,
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    /// Space-joined on the wire; stored as the frontend sends it (string[]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scopes: Option<Vec<String>>,
    /// Origin #1612: extra fixed query params appended to the authorize URL
    /// (front-channel, non-secret). Only `access_type` (offline|online) and
    /// `prompt` (consent|login|select_account|none) are allowed — anything
    /// else is rejected at flow start.
    #[serde(default, rename = "authorizationParams", skip_serializing_if = "Option::is_none")]
    pub authorization_params: Option<std::collections::BTreeMap<String, String>>,
    /// Static pre-obtained access token (bypasses the authorization flow).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
    /// Static refresh token paired with `access_token`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    /// Hand-filled authorization endpoint (static configuration mode — skips
    /// WWW-Authenticate-driven discovery).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_endpoint: Option<String>,
    /// Hand-filled token endpoint. Subject to the `allowInsecureTokenEndpoint`
    /// gate: plain-HTTP URLs are rejected unless the admin opted in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token_endpoint: Option<String>,
    /// RFC 8707 resource indicator sent on authorization/token requests to
    /// prevent token mix-up across upstreams.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource: Option<String>,
    /// Optional explicit redirect URI. Default: ephemeral loopback listener
    /// (RFC 8252) started only while an authorization is pending.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub redirect_uri: Option<String>,
    /// RFC 7009 revocation endpoint (frontend collects it; no desktop flow
    /// consumes it yet — persisted verbatim per #1193 round-trip guarantee).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revocation_endpoint: Option<String>,
    /// RFC 7591 dynamic-registration hints collected by the frontend. Opaque
    /// pass-through blob (persisted verbatim; the desktop flow registers via
    /// rmcp and does not consume these hints).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dynamic_registration: Option<serde_json::Value>,
}

/// Full server configuration stored in DB / returned to frontend
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServerConfig {
    // id is auto-generated by the DB; clients don't send it, so default to empty string
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    pub name: String,
    // The frontend uses the key "type" (not "serverType"), so we rename the field here.
    // default = ServerType::Stdio so configs that omit "type" are accepted gracefully.
    #[serde(rename = "type", default)]
    pub server_type: ServerType,
    pub description: Option<String>,
    // stdio fields
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub env: Option<HashMap<String, String>>,
    // http fields
    pub url: Option<String>,
    pub headers: Option<HashMap<String, String>>,
    // connection options
    pub options: Option<ServerOptions>,
    // openapi fields
    pub openapi: Option<OpenApiConfig>,
    /// GraphQL specific configuration (upstream #1663). Only predefined query
    /// operations are exposed; mutations and subscriptions are rejected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub graphql: Option<GraphqlConfig>,
    /// Route-context configuration (upstream #1961/#2014): member selection
    /// via the X-MCP-Route header. Only meaningful when server_type == Route.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route: Option<RouteConfig>,
    /// When true, each downstream HTTP MCP session (`mcp-session-id`) gets its
    /// own dedicated upstream client/connection/process instead of sharing the
    /// pool's single client. Intended for stateful servers (e.g. Playwright).
    /// Frontend sends camelCase `perSessionClient`. Only honored on the HTTP
    /// MCP JSON-RPC path; REST/Tauri direct calls keep the shared pool.
    #[serde(default)]
    pub per_session_client: Option<bool>,
    /// On-demand spawning (stdio only): skip startup connect, spawn the
    /// process lazily on the first tool call, and shut it down automatically
    /// after the idle timeout. Reduces persistent memory usage for rarely-used
    /// servers. Frontend sends camelCase `startOnDemand`.
    #[serde(default)]
    pub start_on_demand: Option<bool>,
    /// Milliseconds of inactivity before shutting down an on-demand stdio
    /// server's process (default: 300000 = 5 min). Frontend sends camelCase
    /// `idleTimeoutMs`.
    #[serde(default)]
    pub idle_timeout_ms: Option<u64>,
    /// Proxychains4 proxy configuration (stdio, Linux/macOS). Round-tripped
    /// from the frontend so an edit of any other field does not drop it.
    #[serde(default)]
    pub proxy: Option<ProxychainsConfig>,
    /// Keep-alive toggle for sse/streamable-http servers (frontend round-trip).
    /// Persisted and compared for connection-relevant edits, but the rmcp
    /// transport currently manages its own connection health — not yet wired
    /// to runtime behavior.
    #[serde(default)]
    pub enable_keep_alive: Option<bool>,
    /// Keep-alive ping interval in milliseconds (frontend round-trip only).
    #[serde(default)]
    pub keep_alive_interval: Option<u64>,
    /// Upstream protocol negotiation mode (origin #1382): `auto` probes
    /// `server/discover` (2026 modern) before falling back to legacy
    /// initialize — only valid for streamable-http servers; `legacy` skips
    /// the modern probe entirely. None = auto for streamable-http, legacy
    /// for every other transport. Frontend sends camelCase
    /// `protocolNegotiation`.
    #[serde(default)]
    pub protocol_negotiation: Option<String>,
    /// 上游 #1787：streamable-http 服务器直连路由默认代理其上游 MCP Skills
    /// （skills/list + SKILL.md 资源读取）。仅 streamable-http 携带 boolean，
    /// 其他 type 归一化为 None（照上游 serverConfigPersistence 语义）。
    /// None = 启用（上游 `proxySkills !== false` 判定）。
    #[serde(default, rename = "proxySkills", skip_serializing_if = "Option::is_none")]
    pub proxy_skills: Option<bool>,
    /// Extra headers passed through to the upstream on every request
    /// (sse/streamable-http). Persisted for round-trip; consumed by the rmcp
    /// transport's request headers once wired.
    #[serde(default)]
    pub passthrough_headers: Option<Vec<String>>,
    /// OAuth client configuration for sse/streamable-http/openapi upstreams.
    /// Serialized to the same `oauth` key the frontend already sends, so this
    /// closes the old "UI collects, Rust drops" gap (R10). Included in the
    /// connection-relevance comparison: endpoint/scope changes must reconnect.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth: Option<ServerOauthConfig>,
    /// Server tags (origin #1507): normalized string array (trimmed, whitespace
    /// collapsed, case-insensitively deduplicated, each ≤64 chars). NULL in DB
    /// = untagged. Purely organizational — never connection-relevant.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    /// Optional link to the server's source repository (origin #1495/#1520).
    /// Absolute http(s) URL only; purely informational, never
    /// connection-relevant. Frontend sends camelCase `repositoryUrl`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository_url: Option<String>,
    /// Optional link to the server's documentation (origin #1495/#1520).
    /// Same rules as `repository_url`. Frontend sends camelCase
    /// `documentationUrl`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub documentation_url: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 数据归属（多用户体系，origin #817/#1037/#1429 parity）：创建者的
    /// username。admin 全见；普通用户按 visibility/分享过滤。存量行迁移时
    /// 回填 'admin'。前端 camelCase。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// 可见性：private（默认，仅 owner/admin）/ group（点名分享）/ public
    /// （所有登录用户可见）。
    #[serde(default = "default_visibility")]
    pub visibility: String,
    /// visibility=group 时点名的用户名列表。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_with_users: Option<Vec<String>>,
    /// visibility=group 时点名的用户组列表（组名，见 users.userGroups）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_with_user_groups: Option<Vec<String>>,
    /// 上游 #1628：非 admin 保存的 stdio 配置由 hub 置位——仅在 owner 仍持有
    /// allow_stdio_install（或为 admin）时可启动。admin 保存的配置保持未置位
    /// （运行时资格保留）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires_stdio_owner_grant: Option<bool>,
    /// 上游 #1646：值可见性——env/headers 中「允许明文回显」的键列表。不在
    /// 列表中的键在命令出口被脱敏（值剥离，仅回键名 hiddenValues）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible_values: Option<ServerValueKeys>,
    // ── 以下四个为「保存请求」专用入口字段（上游 #1646 语义）：前端对已保存
    // 且不可见的值不回传明文，改传 retain/remove/expected/echoed 键列表，由
    // update_server 与存量配置合并。skip_serializing 保证不出现在任何出口。
    /// 保留的已存隐藏键（值从存量取回）。
    #[serde(default, skip_serializing)]
    pub retain_values: Option<ServerValueKeys>,
    /// 删除的已存键（含隐藏键的删除）。
    #[serde(default, skip_serializing)]
    pub remove_values: Option<ServerValueKeys>,
    /// 乐观并发：提交时客户端可见键快照，与存量不一致则拒绝。
    #[serde(default, skip_serializing)]
    pub expected_visible_values: Option<ServerValueKeys>,
    /// 客户端回显的隐藏键列表（未编辑的隐藏键）。
    #[serde(default, skip_serializing)]
    pub hidden_values: Option<ServerValueKeys>,
    /// 上游 credentialTemplate（个人凭据槽位）：admin 在服务器上声明字段，
    /// 用户在「我的凭据」绑定值，连接时按 target 注入。字段名完全自定义。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential_template: Option<Vec<CredentialSlot>>,
}

/// 上游 CredentialSlot parity（types/index.ts L581）：一个个人凭据槽位。
/// target 决定注入位置；name 为自定义字段名（env 变量名/header 名/args
/// 占位符名/url 段名）；label 为 UI 显示名；allowed 仅 url 槽使用（允许值
/// 白名单，防 SSRF）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CredentialSlot {
    pub target: String, // 'env' | 'headers' | 'args' | 'url'
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// 上游 credentialTemplate parity（types/index.ts:679）：注入值前缀，
    /// 如 "Bearer "（header 槽使用）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allowed: Option<Vec<String>>,
}

/// 上游 #1646：env/headers 的键列表（值可见性控制域）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ServerValueKeys {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headers: Option<Vec<String>>,
}

fn default_true() -> bool { true }

fn default_visibility() -> String { "private".to_string() }

/// Maximum length of a single tag (origin #1507 `SERVER_TAG_MAX_LENGTH`).
pub const SERVER_TAG_MAX_LENGTH: usize = 64;

/// Normalize a tag list (origin #1507 `normalizeServerTags`): trim each entry,
/// collapse internal whitespace, drop empties, dedupe case-insensitively, and
/// reject entries longer than [`SERVER_TAG_MAX_LENGTH`]. An empty result
/// normalizes to `None` (untagged).
pub fn normalize_tags(values: &[String]) -> Result<Option<Vec<String>>, String> {
    let mut seen = std::collections::HashSet::new();
    let mut tags: Vec<String> = Vec::new();
    for raw in values {
        let tag = raw.trim().split_whitespace().collect::<Vec<_>>().join(" ");
        if tag.is_empty() {
            continue;
        }
        if tag.encode_utf16().count() > SERVER_TAG_MAX_LENGTH {
            // UTF-16 length matches origin's JS `String.length` semantics.
            return Err(format!("tags must be at most {} characters", SERVER_TAG_MAX_LENGTH));
        }
        let key = tag.to_lowercase();
        if seen.insert(key) {
            tags.push(tag);
        }
    }
    Ok(if tags.is_empty() { None } else { Some(tags) })
}

/// Maximum length of a metadata link (origin #1495 `METADATA_URL_MAX_LENGTH`).
pub const METADATA_URL_MAX_LENGTH: usize = 2048;

/// Normalize an optional metadata link (origin #1495 `normalizeMetadataUrl`):
/// trim, drop empties to `None`, and require an absolute http(s) URL with a
/// hostname. Used for `repositoryUrl` / `documentationUrl` — both are purely
/// informational, so validation only guards against values that would not
/// resolve the same way an `<a href>` would.
pub fn normalize_metadata_url(field: &str, value: Option<&str>) -> Result<Option<String>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.encode_utf16().count() > METADATA_URL_MAX_LENGTH {
        return Err(format!(
            "{} must be at most {} characters",
            field, METADATA_URL_MAX_LENGTH
        ));
    }
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err(format!("{} must be an absolute http(s) URL", field));
    }
    let parsed = url::Url::parse(trimmed)
        .map_err(|_| format!("{} must be an absolute http(s) URL", field))?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return Err(format!("{} must be an absolute http(s) URL", field));
    }
    if parsed.host_str().unwrap_or("").is_empty() {
        return Err(format!("{} must be an absolute http(s) URL", field));
    }
    Ok(Some(trimmed.to_string()))
}

/// Runtime status of a connected MCP server
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    pub name: String,
    pub connected: bool,
    /// True while the server is in the process of starting up (before connect completes).
    #[serde(default)]
    pub starting: bool,
    /// Whether this server is configured for on-demand spawning (sleeping when
    /// disconnected). Cached from the server config so HTTP routing and the
    /// frontend can distinguish "sleeping" from "offline".
    #[serde(default)]
    pub start_on_demand: bool,
    pub tool_count: usize,
    pub error: Option<String>,
    pub last_connected: Option<String>,
    /// Server version reported by the MCP `initialize` handshake
    /// (`serverInfo.version`). Currently only populated for stdio servers.
    /// Used to display the running version next to the server name and to
    /// check for package updates (npx/uvx).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_version: Option<String>,
    /// MCP protocol version negotiated during the `initialize` handshake
    /// (origin #1379). Populated for rmcp stdio/streamable-http transports.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<String>,
    /// Upstream serverInfo.name reported during MCP initialization
    /// (upstream #2014 `serverInfoName`); used by route identity comparison.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_info_name: Option<String>,
    /// Upstream capability summary (upstream #2019): skills/events extension
    /// declarations + MCP Apps capability, captured at connect time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capability_summary: Option<CapabilitySummary>,
}

/// A single MCP tool exposed by a server
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tool {
    pub name: String,
    pub description: Option<String>,
    pub input_schema: serde_json::Value,
    pub server_name: String,
    /// Whether this tool is enabled (default: true). Set from server_tool_config.
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// MCP 2025-03-26 tool annotations (readOnlyHint / destructiveHint /
    /// idempotentHint / openWorldHint). Passed through from the upstream
    /// server unchanged; None when the upstream omits them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub annotations: Option<serde_json::Value>,
    /// MCP 2025-03-26 output schema. Passed through unchanged; meaningful only
    /// when the tool also returns `structuredContent` on call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<serde_json::Value>,
    /// Origin #1286 optional fields (human-readable display name). rmcp SDK
    /// `Tool.title` — carried through so toolDefinitionFields can surface it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// MCP Apps / 2026 execution hints (`execution.taskSupport` etc.).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<serde_json::Value>,
    /// #1343: configured hidden input-schema parameters (projection only —
    /// reported to the dashboard so checkboxes reflect the stored setting;
    /// never sent upstream).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden_params: Option<Vec<String>>,
    /// #1627: per-tool result-compression opt-out (projection only —
    /// reported to the dashboard so the toggle reflects the stored setting;
    /// never sent upstream).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disable_result_compression: Option<bool>,
    /// Tool icons (MCP Apps).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icons: Option<serde_json::Value>,
    /// Tool-level `_meta` (MCP Apps visibility hints etc.).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meta: Option<serde_json::Value>,
    /// Set by apply_tool_filters when a user description override was applied.
    /// Internal index bookkeeping only (never serialized to wire): the smart
    /// toolset hash includes the override text so editing it triggers a
    /// re-embed (origin #1198 — "whose change MUST invalidate the cache").
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub description_overridden: bool,
}

/// Result of a tool invocation
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallResult {
    pub content: Vec<serde_json::Value>,
    pub is_error: bool,
    /// MCP 2025-03-26 structured content. Passed through unchanged; present
    /// only when the tool declared an outputSchema and returned structured data.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub structured_content: Option<serde_json::Value>,
    /// Upstream result `_meta`, verbatim (A2/A9: carries MRTR
    /// `resultType: "input_required"` + `inputRequests`, and OTel trace keys
    /// when the upstream echoes them). Downstream shaping decides what to do
    /// with it per protocol revision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_meta: Option<serde_json::Value>,
}

/// Origin #1385 + #1764: background reconnect recovery state for remote
/// (sse/streamable-http) and always-on stdio servers. Runtime-only (never
/// persisted); exposed to the dashboard so ServerCard can show
/// "Reconnecting…"/"Retry at {time}".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryInfo {
    pub attempts: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_attempt_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_attempt_at: Option<String>,
}

/// Combined server info returned to the dashboard
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub config: ServerConfig,
    pub status: ServerStatus,
    pub tools: Vec<Tool>,
    /// Builtin prompts exposed by this server. Populated only for the builtin
    /// "mcphub-desktop" server (which bundles the builtin prompt library); empty
    /// for real MCP servers — their upstream prompts are cached per-connection
    /// in the pool (`pool::PoolEntry.prompts`, #281 镜像) and proxied by the
    /// bridge's prompts/list + prompts/get dual-source face.
    #[serde(default)]
    pub prompts: Vec<crate::models::prompt::BuiltinPrompt>,
    /// Builtin resources exposed by this server. Same as `prompts` - populated
    /// only for the builtin "mcphub-desktop" server.
    #[serde(default)]
    pub resources: Vec<crate::models::resource::BuiltinResource>,
    /// Origin #1385 + #1764 reconnect recovery state (remote and always-on
    /// stdio servers). `None`
    /// when the server is not recovering (connected / on-demand / disabled).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery: Option<RecoveryInfo>,
    /// 上游 #1646：出口脱敏后被剥离值的键名列表（env/headers）。仅命令出口
    /// 填充；运行时内部始终使用未脱敏配置。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden_values: Option<crate::models::server::ServerValueKeys>,
    /// Live member validation state for type='route' servers
    /// (upstream #2014 `routeStatus`). Computed at read/serialization time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub route_status: Option<crate::models::server::RouteValidationStatus>,
}

/// A page of server-search results: the items on the current page + the total
/// matching count. `page` is 1-based (matches the dashboard list's semantics).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerPage {
    pub items: Vec<ServerInfo>,
    /// Total matching servers across all pages (NOT just this page).
    pub total: u64,
    pub page: u32,
    pub page_size: u32,
}

#[cfg(test)]
mod tag_tests {
    use super::*;

    #[test]
    fn normalize_trims_collapses_and_dedupes_case_insensitively() {
        let out = normalize_tags(&[
            "  Frontend ".into(),
            "frontend".into(),
            "".into(),
            "   ".into(),
            "data  etl".into(),
        ])
        .unwrap();
        assert_eq!(out, Some(vec!["Frontend".into(), "data etl".into()]));
    }

    #[test]
    fn empty_list_normalizes_to_none() {
        assert_eq!(normalize_tags(&[]).unwrap(), None);
        assert_eq!(normalize_tags(&["  ".into()]).unwrap(), None);
    }

    #[test]
    fn overlong_tag_is_rejected() {
        let long = "x".repeat(SERVER_TAG_MAX_LENGTH + 1);
        assert!(normalize_tags(&[long]).is_err());
        let ok = "x".repeat(SERVER_TAG_MAX_LENGTH);
        assert!(normalize_tags(&[ok]).is_ok());
    }

    #[test]
    fn serde_round_trip_omits_none() {
        let cfg: ServerConfig = serde_json::from_str(r#"{"name":"s","type":"stdio"}"#).unwrap();
        assert!(cfg.tags.is_none());
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(!json.contains("tags"));
        let cfg2: ServerConfig =
            serde_json::from_str(r#"{"name":"s","type":"stdio","tags":["a","b"]}"#).unwrap();
        assert_eq!(cfg2.tags, Some(vec!["a".to_string(), "b".to_string()]));
    }
}

#[cfg(test)]
mod capability_summary_tests {
    use super::*;

    /// T23.2（#2019）：extensions 摘要——skills/events/apps 声明透出，
    /// 无声明返回 None。
    #[test]
    fn summarizes_extension_declarations() {
        let ext = serde_json::json!({
            "io.modelcontextprotocol/skills": {},
            "io.modelcontextprotocol/events": { "delivery": "server" }
        });
        let s = summarize_capability_extensions(Some(&ext)).unwrap();
        assert!(s.skills && s.events && !s.apps);

        let ext = serde_json::json!({ "io.modelcontextprotocol/ui": { "mimeTypes": ["text/html;profile=mcp-app"] } });
        let s = summarize_capability_extensions(Some(&ext)).unwrap();
        assert!(!s.skills && !s.events && s.apps);

        assert!(summarize_capability_extensions(None).is_none());
        assert!(summarize_capability_extensions(Some(&serde_json::json!({}))).is_none());
        assert!(summarize_capability_extensions(Some(&serde_json::json!("not-an-object"))).is_none());
    }

    /// camelCase 序列化形态（前端消费契约）。
    #[test]
    fn serializes_camel_case_omitting_false() {
        let s = CapabilitySummary { skills: true, events: false, apps: false };
        let v = serde_json::to_value(&s).unwrap();
        assert_eq!(v, serde_json::json!({ "skills": true }));
    }
}
