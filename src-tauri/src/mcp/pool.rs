/// Global MCP connection pool — manages live connections to all enabled servers.
use super::{
    client::McpClient,
    openapi_transport::{OpenApiConfig as TransportOpenApiConfig, OpenApiSecurity as TransportOpenApiSecurity, SpecSecurity, OpenapiTransport},
    rmcp_http_transport::RmcpHttpTransport,
    sse_transport::SseTransport,
};
use crate::models::server::{ServerConfig, ServerStatus, ServerType, Tool, ToolCallResult};
use crate::services::app_logger;
use super::progress::{self, ServerInstallProgress};
use anyhow::{anyhow, Result};
use serde_json::Value;
use tokio::time::{timeout, Duration};
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
};
use tokio::sync::RwLock;

/// Holds a live client + last known status + cached tools
pub(crate) struct PoolEntry {
    /// Arc<Mutex<>> so tool calls can run OUTSIDE the pool read lock: a slow
    /// upstream call (up to 600s) used to pin the read lock and freeze every
    /// concurrent reader (UI status polling, list_all_tools) behind any queued
    /// writer (30s reconnect loop / reload). The per-client Mutex preserves
    /// the old call-vs-disconnect serialization for the same server.
    pub(crate) client: Option<std::sync::Arc<tokio::sync::Mutex<McpClient>>>,
    pub(crate) status: ServerStatus,
    pub(crate) tools: Vec<Tool>,  // cached at connect time; refreshed on reconnect
    /// #281 镜像：连接时缓存的上游 prompts/list（best-effort——无 prompts
    /// 能力的服务器为空列表）。随 tools 一起在重连时刷新。
    pub(crate) prompts: Vec<rmcp::model::Prompt>,
    /// Cached `per_session_client` flag from the server config. When true,
    /// the HTTP MCP path routes `tools/call` to a per-session isolated client
    /// (see `session_pool`) instead of this shared client.
    pub(crate) per_session_client: bool,
    /// Cached `start_on_demand` flag (stdio only). When true the server skips
    /// startup connect and is lazily spawned by `on_demand::call_tool_on_demand`
    /// on the first tool call. The live client lives in the on-demand store,
    /// not here (`client` stays `None`); this entry is a "shadow" carrying
    /// status + cached tools + the flag.
    pub(crate) start_on_demand: bool,
    /// Cached remote-ness (sse/streamable-http). Remote servers recover via
    /// the background backoff scheduler (origin #1385); stdio/openapi keep
    /// the session_rebuild behavior.
    pub(crate) is_remote: bool,
}

type Pool = Arc<RwLock<HashMap<String, PoolEntry>>>;

static POOL: OnceLock<Pool> = OnceLock::new();

pub(crate) fn pool() -> &'static Pool {
    POOL.get_or_init(|| Arc::new(RwLock::new(HashMap::new())))
}

/// Build a McpClient from a ServerConfig
pub(crate) async fn build_client(cfg: &ServerConfig) -> Result<McpClient> {
    build_client_for(cfg, "admin").await
}

/// Personal variant (P3-6): OAuth headers resolve against the token row owned
/// by `username` ('admin' = the pre-personal global grant). Non-admin users
/// without a personal grant get no injected header — the upstream 401 drives
/// the oauth_required state machine; another principal's token is never reused.
/// 上游 credentialTemplate 槽位解析（credentialBindingService.resolveCredentialBinding
/// parity）+ 统一占位符替换：
/// - 槽位直接注入：env/headers 按 slot.name 覆盖（headers 大小写不敏感覆盖，
///   与上游一致保证槽位值唯一胜出）；url 槽做 allowed 白名单校验（fail
///   closed：allowed 缺失/为空或值不在名单内一律拒绝，上游
///   resolveCredentialUrl + isCredentialValueAllowed 语义）。
/// - 占位符：args/env/headers 中的 {{args.NAME}} / {{envs.NAME}} /
///   {{headers.NAME}} / {{cred.NAME}} / {{url.NAME}} 一律替换为该用户的绑定值
///   （含未声明为槽位的自定义绑定）。未绑定的引用保留原样，不阻断启动。
///   url 文本仅替换「已声明且通过白名单校验」的 url 槽的 {{url.NAME}}——
///   其余占位符留在 URL 里保持字面量（fail closed，防自定义绑定重定向连接
///   URL 劫持静态 header/OAuth 注入，上游 resolveCredentialUrl 只替换 {{url.*}}）。
/// - 未绑定的槽位跳过（不注入、不报错）——桌面端单机语义：缺值不注入比
///   拒绝启动更合理；服务器自身 env/headers 的值照常生效。
async fn resolve_credential_slots(
    cfg: &ServerConfig,
    username: &str,
    mut env: Option<&mut HashMap<String, String>>,
    mut headers: Option<&mut HashMap<String, String>>,
    mut args: Option<&mut Vec<String>>,
    mut url: Option<&mut String>,
) -> Result<()> {
    let values =
        crate::services::user_prefs::credentials_for_connection(username, &cfg.name).await;
    let lookup = |name: &str| -> Option<&String> {
        values.iter().find(|(k, _)| k == name).map(|(_, v)| v)
    };
    let slots = cfg.credential_template.as_deref().unwrap_or(&[]);
    // 通过白名单校验的 url 槽名（URL 文本仅允许这些槽的 {{url.NAME}} 替换）
    let mut url_slots: Vec<String> = Vec::new();
    for slot in slots {
        let value = match lookup(&slot.name) {
            Some(v) => v,
            None => {
                log::warn!(
                    "[{}] credential slot '{}' ({}) not bound by user '{}' — skipped",
                    cfg.name,
                    slot.label.as_deref().unwrap_or(&slot.name),
                    slot.target,
                    username
                );
                continue;
            }
        };
        match slot.target.as_str() {
            "env" => {
                if let Some(e) = env.as_deref_mut() {
                    e.insert(slot.name.clone(), value.clone());
                }
            }
            "headers" => {
                if let Some(h) = headers.as_deref_mut() {
                    // 大小写不敏感覆盖（上游先删同名不同大小写的存量键，
                    // 保证槽位值唯一胜出，避免 reqwest 追加重复 header）。
                    h.retain(|k, _| !k.eq_ignore_ascii_case(&slot.name));
                    // 上游 applyCredentialPrefix parity：声明了 prefix 的槽
                    // 注入 prefix+value（如 "Bearer <token>"）；值已带该前缀
                    // 时不重复（上游 credentialTemplate.ts:40 幂等守卫）。
                    let v = match &slot.prefix {
                        Some(p) if !value.to_ascii_lowercase().starts_with(&p.to_ascii_lowercase()) => {
                            format!("{}{}", p, value)
                        }
                        _ => value.clone(),
                    };
                    h.insert(slot.name.clone(), v);
                }
            }
            "args" => {
                // 由下方通用占位符替换统一处理（{{args.NAME}}）
            }
            "url" => {
                // 上游 SSRF 语义（resolveCredentialUrl + isCredentialValueAllowed）：
                // allowed 必须非空且包含该值，否则拒绝。桌面端没有保存期
                // validateCredentialTemplate，这里必须 fail closed。
                let ok = slot
                    .allowed
                    .as_ref()
                    .filter(|a| !a.is_empty())
                    .map(|a| a.iter().any(|x| x == value))
                    .unwrap_or(false);
                if !ok {
                    return Err(anyhow!(
                        "credential '{}' value rejected: not in the allowed list of server '{}'",
                        slot.name,
                        cfg.name
                    ));
                }
                url_slots.push(slot.name.clone());
            }
            other => {
                return Err(anyhow!(
                    "Server '{}' declares unsupported credential slot target '{}'",
                    cfg.name,
                    other
                ));
            }
        }
    }
    // 统一占位符替换：任何 {{xxx.NAME}} 引用（xxx ∈ args/envs/headers/cred/url）
    // 都解析为该用户的绑定值 NAME；未绑定的保留原样。
    let patterns = |name: &str| -> Vec<String> {
        ["args", "envs", "headers", "cred", "url"]
            .iter()
            .map(|p| format!("{{{{{}.{}}}}}", p, name))
            .collect()
    };
    let replace_all = |text: &mut String| {
        for (k, v) in &values {
            for pat in patterns(k) {
                if text.contains(&pat) {
                    *text = text.replace(&pat, v);
                }
            }
        }
    };
    if let Some(a) = args.as_deref_mut() {
        for arg in a.iter_mut() {
            // GHSA-52c5 parity（上游 credentialTemplate.ts）：位置凭据——
            // 原文以 {{args.*}} 占位符开头的参数——解析后不得变成命令行
            // 选项（绑定值以 '-' 开头 = 注入 stdio flag），拒绝启动。
            let positional = arg.starts_with("{{args.");
            replace_all(arg);
            if positional && arg.starts_with('-') {
                return Err(anyhow!(
                    "Server '{}': personal credentials cannot introduce command options",
                    cfg.name
                ));
            }
        }
    }
    if let Some(u) = url.as_deref_mut() {
        // URL 仅替换已声明且通过白名单的 url 槽（见上方 doc 注释）。
        for name in &url_slots {
            if let Some(v) = lookup(name) {
                let pat = format!("{{{{url.{}}}}}", name);
                if u.contains(&pat) {
                    *u = u.replace(&pat, v);
                }
            }
        }
    }
    if let Some(e) = env.as_deref_mut() {
        for val in e.values_mut() {
            replace_all(val);
        }
        // name 留空的行只是用户还没填名字的草稿，不注入
        e.retain(|k, _| !k.trim().is_empty());
    }
    if let Some(h) = headers.as_deref_mut() {
        for val in h.values_mut() {
            replace_all(val);
        }
        h.retain(|k, _| !k.trim().is_empty());
    }
    Ok(())
}

/// stdio 连接参数解析：env + args（凭据注入 + 占位符替换）。
async fn resolve_stdio_env_args(
    cfg: &ServerConfig,
    username: &str,
) -> Result<(HashMap<String, String>, Vec<String>)> {
    let mut env = cfg.env.clone().unwrap_or_default();
    let mut args = cfg.args.clone().unwrap_or_default();
    resolve_credential_slots(cfg, username, Some(&mut env), None, Some(&mut args), None).await?;
    Ok((env, args))
}

/// HTTP/SSE 连接参数解析：url + headers（凭据注入 + 占位符替换）。
async fn resolve_http_url_headers(
    cfg: &ServerConfig,
    username: &str,
) -> Result<(String, HashMap<String, String>)> {
    let mut url = cfg
        .url
        .as_deref()
        .ok_or_else(|| anyhow!("server '{}' missing url", cfg.name))?
        .to_string();
    let mut headers = cfg.headers.clone().unwrap_or_default();
    resolve_credential_slots(cfg, username, None, Some(&mut headers), None, Some(&mut url)).await?;
    Ok((url, headers))
}

pub(crate) async fn build_client_for(cfg: &ServerConfig, username: &str) -> Result<McpClient> {
    let name = cfg.name.clone();
    match cfg.server_type {
        ServerType::Stdio => {
            let command = cfg
                .command
                .as_deref()
                .ok_or_else(|| anyhow!("stdio server '{}' missing command", name))?
                .to_string();
            // 凭据槽位注入 + 占位符替换（env/args；未绑定槽位跳过不阻断）
            let (env, args) = resolve_stdio_env_args(cfg, username).await?;
            // rmcp-backed transport (AGENTS.md §3.9.4): official SDK protocol
            // layer, all desktop behaviours (runtime_env resolution, download
            // progress, stderr tail, process-tree kill) preserved.
            let transport = super::rmcp_stdio_transport::RmcpStdioTransport::new(&name, command, args, env);
            Ok(McpClient::new(name, Box::new(transport)))
        }
        ServerType::Sse => {
            // 凭据槽位注入 + 占位符替换（headers/url）
            let (url, mut headers) = resolve_http_url_headers(cfg, username).await?;
            // OAuth (v1.1.1004 §A3): inject flow/static token credentials.
            let oauth_header = crate::services::oauth_upstream::resolve_authorization_header_for(cfg, username)
                .await
                .map_err(|e| anyhow!(e))?;
            crate::services::oauth_upstream::merge_authorization_header(&mut headers, oauth_header);
            let transport = SseTransport::new(&name, url, headers);
            Ok(McpClient::new(name, Box::new(transport)))
        }
        ServerType::StreamableHttp => {
            // 凭据槽位注入 + 占位符替换（headers/url）
            let (url, mut headers) = resolve_http_url_headers(cfg, username).await?;
            // OAuth (v1.1.1004 §A3): inject flow/static token credentials.
            let oauth_header = crate::services::oauth_upstream::resolve_authorization_header_for(cfg, username)
                .await
                .map_err(|e| anyhow!(e))?;
            crate::services::oauth_upstream::merge_authorization_header(&mut headers, oauth_header);
            // rmcp-backed transport (AGENTS.md §3.9.6): official SDK protocol
            // layer — Auto lifecycle (discover probe → legacy fallback),
            // native MRTR, native tasks/get polling, custom headers.
            // #1382: `protocolNegotiation: 'legacy'` skips the modern probe.
            let legacy_only = cfg.protocol_negotiation.as_deref() == Some("legacy");
            // 上游 #1787：proxySkills !== false 且 auto 协商时广告 skills 扩展。
            let advertise_skills = !legacy_only && cfg.proxy_skills != Some(false);
            let transport = RmcpHttpTransport::with_protocol_mode(&name, url, headers, legacy_only)
                .with_skills_advertisement(advertise_skills);
            Ok(McpClient::new(name, Box::new(transport)))
        }
        ServerType::Openapi => {
            let openapi_cfg = cfg.openapi.as_ref()
                .ok_or_else(|| anyhow!("OpenAPI server '{}' missing openapi config", name))?;

            let security = openapi_cfg.security.as_ref().map(|s| {
                let security_type = s.security_type.clone();
                // Malformed configs (declared type but missing payload) must not
                // panic the connect path — fall back to an unauthenticated
                // bearer/no-op security and let the upstream 401 speak.
                match (security_type.as_str(), s) {
                    ("apiKey", crate::models::server::OpenApiSecurity { api_key: Some(ak), .. }) => {
                        TransportOpenApiSecurity::ApiKey {
                            name: ak.name.clone(),
                            location: ak.location.clone(),
                            value: ak.value.clone(),
                        }
                    }
                    ("http", crate::models::server::OpenApiSecurity { http: Some(h), .. }) => {
                        TransportOpenApiSecurity::Http {
                            scheme: h.scheme.clone(),
                            credentials: h.credentials.clone(),
                        }
                    }
                    ("oauth2", crate::models::server::OpenApiSecurity { oauth2: Some(o), .. }) => {
                        TransportOpenApiSecurity::OAuth2 {
                            token: o.token.clone(),
                        }
                    }
                    ("openIdConnect", crate::models::server::OpenApiSecurity { open_id_connect: Some(oidc), .. }) => {
                        TransportOpenApiSecurity::OpenIdConnect {
                            url: oidc.url.clone(),
                            token: oidc.token.clone(),
                        }
                    }
                    // Malformed security config (declared type but missing
                    // payload): fall back to no auth at all — the spec's own
                    // security schemes may still satisfy the upstream. An
                    // empty bearer used to produce a garbage Authorization
                    // header that MASKED the spec's scheme.
                    _ => TransportOpenApiSecurity::ApiKey {
                        name: String::new(),
                        location: "header".to_string(),
                        value: String::new(),
                    }
                }
            });

            // Spec-download auth (origin #1079/#1604): `type: "none"` names an
            // anonymous document fetch; other types name a dedicated
            // credential used only for the spec. Absent inherits the default
            // behaviour (user headers, no `security` credentials).
            let spec_security = openapi_cfg.spec_security.as_ref().map(|s| {
                if s.security_type.eq_ignore_ascii_case("none") {
                    SpecSecurity::Anonymous
                } else {
                    match s {
                        crate::models::server::OpenApiSecurity { api_key: Some(ak), .. } => {
                            SpecSecurity::Credential(TransportOpenApiSecurity::ApiKey {
                                name: ak.name.clone(),
                                location: ak.location.clone(),
                                value: ak.value.clone(),
                            })
                        }
                        crate::models::server::OpenApiSecurity { http: Some(h), .. } => {
                            SpecSecurity::Credential(TransportOpenApiSecurity::Http {
                                scheme: h.scheme.clone(),
                                credentials: h.credentials.clone(),
                            })
                        }
                        crate::models::server::OpenApiSecurity { oauth2: Some(o), .. } => {
                            SpecSecurity::Credential(TransportOpenApiSecurity::OAuth2 {
                                token: o.token.clone(),
                            })
                        }
                        crate::models::server::OpenApiSecurity { open_id_connect: Some(oidc), .. } => {
                            SpecSecurity::Credential(TransportOpenApiSecurity::OpenIdConnect {
                                url: oidc.url.clone(),
                                token: oidc.token.clone(),
                            })
                        }
                        // Declared type with missing payload: treat as
                        // anonymous rather than inheriting user headers — the
                        // user explicitly asked for spec-only auth.
                        _ => SpecSecurity::Anonymous,
                    }
                }
            });

            // Build passthrough headers from the config
            let mut passthrough_headers = HashMap::new();
            for header_name in &openapi_cfg.passthrough_headers {
                if let Some(ref hdrs) = cfg.headers {
                    if let Some(val) = hdrs.get(header_name) {
                        passthrough_headers.insert(header_name.clone(), val.clone());
                    }
                }
            }

            let transport_config = TransportOpenApiConfig {
                spec_url: openapi_cfg.url.clone(),
                spec_schema: openapi_cfg.schema.clone(),
                version: openapi_cfg.version.clone(),
                security,
                spec_security,
                passthrough_headers,
                // OAuth (v1.1.1004 §A3): inject flow/static token credentials
                // into the default headers (user Authorization wins).
                headers: {
                    let mut headers = cfg.headers.clone().unwrap_or_default();
                    let oauth_header =
                        crate::services::oauth_upstream::resolve_authorization_header_for(cfg, username)
                            .await
                            .map_err(|e| anyhow!(e))?;
                    crate::services::oauth_upstream::merge_authorization_header(
                        &mut headers,
                        oauth_header,
                    );
                    headers
                },
            };

            let transport = OpenapiTransport::new(&name, transport_config);
            Ok(McpClient::new(name, Box::new(transport)))
        }
        ServerType::Graphql => {
            let graphql_cfg = cfg.graphql.as_ref()
                .ok_or_else(|| anyhow!("GraphQL server '{}' missing graphql config", name))?;
            let endpoint = cfg.url.as_deref()
                .filter(|u| !u.trim().is_empty())
                .ok_or_else(|| anyhow!("GraphQL server '{}' requires an endpoint url", name))?;

            // Owner admin check gates local file reads (schemaPath / operation
            // path) — same policy as the OpenAPI $ref file resolver.
            let owner_is_admin = match cfg.owner.as_deref() {
                Some(owner) if !owner.is_empty() => matches!(
                    crate::services::user_service::find_by_username(owner).await,
                    Ok(Some(user)) if user.role == crate::models::user::UserRole::Admin
                ),
                _ => false,
            };

            let mut executor = crate::services::graphql::executor::GraphqlExecutor::new(&name);
            executor
                .initialize(graphql_cfg, endpoint, owner_is_admin)
                .await
                .map_err(|e| anyhow!("GraphQL server '{}' initialize failed: {}", name, e))?;

            let transport = crate::mcp::graphql_transport::GraphqlTransport::new(&name, executor);
            Ok(McpClient::new(name, Box::new(transport)))
        }
        // Route servers are virtual (upstream #2014): no transport. Their
        // pool entry is a synthetic snapshot maintained by
        // route_server_service; reaching here is a logic error.
        ServerType::Route => Err(anyhow!("route server '{}' has no transport", name)),
        // Builtin servers (RAG) are virtual - they have no transport and are
        // never connected to the pool. Their tools come from rag::service and
        // are aggregated separately. Reaching here is a logic error.
        ServerType::Builtin => Err(anyhow!("builtin server '{}' has no transport", name)),
    }
}

/// Connect a single server and insert into pool.
/// Immediately inserts a "starting" placeholder so the frontend can show "connecting" status
/// while the actual connect (process spawn, handshake) is in progress.
/// Per-name connect lock, shared by connect_server AND disconnect_server so a
/// disable racing an in-flight connect cannot be resurrected by the connect's
/// final entry insert (the disconnect waits for the connect flow to finish).
static CONNECT_LOCKS: std::sync::OnceLock<tokio::sync::Mutex<HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> =
    std::sync::OnceLock::new();

pub(crate) async fn pool_connect_lock(name: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    CONNECT_LOCKS
        .get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
        .lock()
        .await
        .entry(name.to_string())
        .or_insert_with(|| std::sync::Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

pub async fn connect_server(cfg: &ServerConfig) -> ServerStatus {
    let name = cfg.name.clone();
    // Route servers (upstream #2014) are virtual: no transport, no connect
    // flow. Evaluate members and upsert the synthetic snapshot entry.
    if cfg.server_type == ServerType::Route {
        crate::services::route_server_service::refresh_route_entry(&name).await;
        let map = pool().read().await;
        return map
            .get(&name)
            .map(|e| e.status.clone())
            .unwrap_or(ServerStatus {
                name,
                connected: false,
                starting: false,
                start_on_demand: false,
                tool_count: 0,
                error: Some("route evaluation failed".into()),
                last_connected: None,
                server_version: None,
                protocol_version: None,
                server_info_name: None,
                capability_summary: None,
            });
    }
    let per_session_client = cfg.per_session_client.unwrap_or(false);
    // Remote (sse/streamable-http) servers recover via the background backoff
    // scheduler (origin #1385); cached on the entry so the scheduler can seed
    // recovery without a per-tick DB read.
    let is_remote = matches!(cfg.server_type, ServerType::Sse | ServerType::StreamableHttp);

    // 0. Check if already connecting (prevent re-entry from rapid disable/enable clicks)
    // Per-server connect serialization: the `starting` re-entry guard below
    // reads under a read lock and releases before the placeholder is inserted
    // — two concurrent connect_server calls for the same name could both pass
    // the guard, build clients, and the later map.insert would overwrite the
    // first LIVE client (orphaning its stdio grandchild tree). The per-name
    // mutex is held for the ENTIRE connect (guard-check → placeholder-insert →
    // retries → final state): slow connects DO serialize subsequent connects
    // for the same name. That is the correct semantics — a concurrent connect
    // must never tear down a freshly built runtime. Do NOT "optimize" the
    // guard to release before connect based on the old (wrong) comment.
    let name_lock = pool_connect_lock(&name).await;
    let _connect_guard = name_lock.lock().await;
    // A recovery-spawned attempt may have queued behind a slow connect; the
    // claim was stamped at take_due, so refresh it now that we actually hold
    // the lock — otherwise reclaim_stalled's 600s budget could expire during
    // the wait and fire a duplicate attempt that tears down this connection.
    super::recovery::touch_claim(&name).await;
    // 上游 #1628：stdio 服务器运行时资格——owner 失去 allow_stdio_install 后
    // 即时阻断启动（撤销授权断开既有连接的路径也经由本函数）。
    if let Err(e) = crate::services::server_service::stdio_runtime_eligible(cfg).await {
        let msg = format!("[{}] {}", name, e);
        log::warn!("{}", msg);
        app_logger::log_to_db("warn", &msg);
        let status = ServerStatus {
            name: name.clone(),
            connected: false,
            starting: false,
            start_on_demand: cfg.start_on_demand.unwrap_or(false),
            tool_count: 0,
            error: Some(e.to_string()),
            last_connected: None,
            server_version: None,
            protocol_version: None,
            server_info_name: None,
            capability_summary: None,
        };
        let mut map = pool().write().await;
        map.insert(name.clone(), PoolEntry { client: None, status: status.clone(), tools: vec![], prompts: Vec::new(), per_session_client, start_on_demand: cfg.start_on_demand.unwrap_or(false), is_remote });
        return status;
    }
    {
        let map = pool().read().await;
        if let Some(entry) = map.get(&name) {
            if entry.status.starting {
                log::warn!("[{}] Already connecting, skipping duplicate connect_server call", name);
                app_logger::log_to_db("warn", &format!("[{}] Already connecting, skipping duplicate connect", name));
                return entry.status.clone();
            }
        }
    }

    // 1. Clean up any existing entry (e.g., zombie process from a previous connection).
    // Also tears down any per-session isolated clients for this server via the
    // shared `disconnect_server` path — important on reconnect so a stale
    // perSessionClient child tree is reaped before spawning a fresh shared one.
    // `disconnect_server_inner` (we already hold the per-name lock) also reaps
    // any live on-demand client (so reloading an awake on-demand server kills
    // the old process before re-inserting the sleeping placeholder below).
    disconnect_server_inner(&name).await.ok();

    // 1a. On-demand stdio servers skip startup connect: insert a "sleeping"
    // placeholder (client None, connected false, start_on_demand true) and
    // return. The process is spawned lazily on the first tool call by
    // `on_demand::call_tool_on_demand`.
    let start_on_demand = cfg.start_on_demand.unwrap_or(false) && cfg.server_type == ServerType::Stdio;
    if start_on_demand {
        let sleep_msg = format!("[{}] Skipping startup connect for on-demand server (sleeping)", name);
        log::info!("{}", sleep_msg);
        app_logger::log_to_db("info", &sleep_msg);
        // #1384 parity: restore the last-known tool snapshot so the sleeping
        // server still advertises its previous tools until the first cold
        // start. Status stays disconnected/sleeping — only tools are populated.
        let restored_tools =
            crate::services::capability_snapshot_service::load_snapshot(&cfg)
                .await
                .unwrap_or_default();
        let restored_count = restored_tools.len();
        let status = ServerStatus {
            name: name.clone(),
            connected: false,
            starting: false,
            start_on_demand: true,
            tool_count: restored_count,
            error: None,
            last_connected: None,
            server_version: None,
            protocol_version: None,
            server_info_name: None,
            capability_summary: None,
        };
        let mut map = pool().write().await;
        map.insert(name.clone(), PoolEntry {
            client: None,
            status: status.clone(),
            tools: restored_tools,
            prompts: Vec::new(),
            per_session_client,
            start_on_demand: true,
            is_remote,
        });
        return status;
    }

    // 1. Insert "starting" placeholder immediately
    let start_msg = format!("[{}] Starting connection (type={:?})...", name, cfg.server_type);
    log::info!("{}", start_msg);
    app_logger::log_to_db("info", &start_msg);
    {
        let mut map = pool().write().await;
        map.insert(name.clone(), PoolEntry {
            client: None,
            status: ServerStatus {
                name: name.clone(),
                connected: false,
                starting: true,
                start_on_demand: false,
                tool_count: 0,
                error: None,
                last_connected: None,
                server_version: None,
                protocol_version: None,
                server_info_name: None,
                capability_summary: None,
            },
            tools: vec![],
            prompts: Vec::new(),
            per_session_client,
            start_on_demand: false,
                    is_remote,
        });
    }

    // 2. Build client + connect with retry for transient failures
    const MAX_RETRIES: u32 = 3;
    let mut last_error = String::new();

    for attempt in 1..=MAX_RETRIES {
        // Build client
        let mut entry_client = match build_client(cfg).await {
            Ok(c) => c,
            Err(e) => {
                log::error!("[{}] Failed to build client: {}", name, e);
                if progress::is_package_manager(&cfg.command) {
                    progress::emit_install_progress(&ServerInstallProgress {
                        server: name.clone(),
                        phase: "error".to_string(),
                        progress: None,
                        message: Some(e.to_string()),
                    });
                }
                let status = ServerStatus {
                    name: name.clone(),
                    connected: false,
                    starting: false,
                    start_on_demand: false,
                    tool_count: 0,
                    error: Some(e.to_string()),
                    last_connected: None,
                    server_version: None,
                    protocol_version: None,
                    server_info_name: None,
                    capability_summary: None,
                };
                let mut map = pool().write().await;
                map.insert(name.clone(), PoolEntry { client: None, status: status.clone(), tools: vec![], prompts: Vec::new(), per_session_client, start_on_demand: false, is_remote });
                return status;
            }
        };

        // Attempt connect (with timeout)
        let connect_result = timeout(
            // 上游 parity（config/index.ts:22）：初始化超时默认 300s——
            // 冷启动 stdio 服务器（npx 首次安装）在 120s 内常连不上。
            Duration::from_secs(300),
            entry_client.connect(),
        ).await;

        match connect_result {
            Ok(Ok(())) => {
                // rmcp peer requests have no default timeout; a server that
                // completes initialize then stalls on tools/list would leave
                // the placeholder "starting" forever (re-entry guard skips
                // every subsequent connect). Bound the tool discovery.
                let (tools, _tools_ttl) = match tokio::time::timeout(
                    std::time::Duration::from_secs(60),
                    entry_client.list_tools_with_ttl(),
                )
                .await
                {
                    // Err (JSON-RPC error from the server, e.g. method not
                    // found) degrades to an empty tool list but must not be
                    // silent — a "connected, 0 tools" server with no error
                    // hint is a diagnosis dead-end.
                    Ok(Ok((t, ttl))) => {
                        crate::services::list_freshness::record(&name, "tools", ttl);
                        (t, ttl)
                    }
                    Ok(Err(e)) => {
                        let msg = format!("[{}] tools/list failed post-handshake (continuing with 0 tools): {}", name, e);
                        log::warn!("{}", msg);
                        app_logger::log_to_db("warn", &msg);
                        crate::services::list_freshness::record(&name, "tools", None);
                        (Vec::new(), None)
                    }
                    Err(_) => {
                        let msg = format!(
                            "[{}] tools/list timed out after 60s post-handshake — treating as failure",
                            name
                        );
                        log::warn!("{}", msg);
                        app_logger::log_to_db("warn", &msg);
                        let _ = entry_client.disconnect().await;
                        last_error = "tools/list timed out after handshake".to_string();
                        continue;
                    }
                };
                // #281 镜像：prompts/list 缓存（best-effort——无 prompts
                // 能力的服务器降级为空列表，不当作错误、不阻断连接）。
                let prompts = match tokio::time::timeout(
                    std::time::Duration::from_secs(30),
                    entry_client.list_prompts(),
                )
                .await
                {
                    Ok(Ok(p)) => {
                        // T18.2：prompts 列表新鲜度记录（kind="prompts"）。
                        // 我们的 list_prompts 包装不透传上游 TTL，恒记 None
                        // （无正 TTL——与 #1277 网关生成列表口径一致）。
                        crate::services::list_freshness::record(&name, "prompts", None);
                        p
                    }
                    Ok(Err(e)) => {
                        log::debug!("[{}] prompts/list failed post-handshake (continuing without): {}", name, e);
                        crate::services::list_freshness::record(&name, "prompts", None);
                        Vec::new()
                    }
                    Err(_) => {
                        log::warn!("[{}] prompts/list timed out after 30s post-handshake (continuing without)", name);
                        crate::services::list_freshness::record(&name, "prompts", None);
                        Vec::new()
                    }
                };
                let tools_for_index = tools.clone();
                let tool_count = tools.len();
                // Capture the server-reported version before moving the client
                // into the pool, for a best-effort "update available" check.
                let running_version = entry_client.server_version();
                let running_protocol = entry_client.protocol_version();
                let last_connected = Some(chrono::Utc::now().to_rfc3339());
                let status = ServerStatus {
                    name: name.clone(),
                    connected: true,
                    starting: false,
                    start_on_demand: false,
                    tool_count,
                    error: None,
                    last_connected,
                    server_version: running_version.clone(),
                    protocol_version: running_protocol.clone(),
                    server_info_name: None,
                    capability_summary: crate::models::server::summarize_capability_extensions(
                        entry_client.server_capability_extensions().as_ref(),
                    ),
                };
                let mut map = pool().write().await;
                map.insert(name.clone(), PoolEntry {
                    client: Some(std::sync::Arc::new(tokio::sync::Mutex::new(entry_client))),
                    status: status.clone(),
                    tools,
                    prompts,
                    per_session_client,
                    start_on_demand: false,
                    is_remote,
                });
                let conn_msg = if attempt > 1 {
                    format!("[{}] Connected ({} tools) after {} attempts", name, tool_count, attempt)
                } else {
                    format!("[{}] Connected ({} tools)", name, tool_count)
                };
                log::info!("{}", conn_msg);
                app_logger::log_to_db("info", &conn_msg);
                // T20.10（origin #1965 reconnect re-subscribe）：重连成功后
                // 重发该服务器的活跃资源订阅（fire-and-forget，失败仅告警）。
                let resub_name = name.clone();
                tokio::spawn(async move {
                    crate::services::resource_subscription_forward::resubscribe_server(&resub_name)
                        .await;
                });
                // For npx/uvx servers: signal download done, then run a
                // background "update available" check (only on start, never
                // scheduled) comparing the running version to the registry.
                if progress::is_package_manager(&cfg.command) {
                    progress::emit_install_progress(&ServerInstallProgress {
                        server: name.clone(),
                        phase: "done".to_string(),
                        progress: Some(100),
                        message: Some("连接成功".to_string()),
                    });
                    progress::spawn_update_check(
                        name.clone(),
                        cfg.command.clone().unwrap_or_default(),
                        cfg.args.clone().unwrap_or_default(),
                        running_version,
                    );
                }
                // Smart Routing index (Phase 3): background, skip-check makes
                // repeat connects cheap; errors are logged inside.
                crate::smart_routing::index::on_server_connected(
                    name.clone(),
                    tools_for_index,
                    cfg.description.clone(),
                );
                // Successful connect clears any reconnect recovery state
                // (origin #1385) — covers recovery attempts AND manual
                // toggle/reload connects alike.
                super::recovery::clear(&name).await;
                return status;
            }
            Ok(Err(e)) => {
                last_error = e.to_string();
                // Handshake failed — disconnect the half-built client like the
                // timeout branch (and session_pool/on_demand) do: rmcp drops
                // the transport on error which SIGKILLs only the direct child;
                // without an explicit disconnect npx/uvx grandchildren orphan.
                let _ = entry_client.disconnect().await;
                // Retry on transient errors. rmcp 3.4.1 reports a child that
                // died mid-handshake as `connection closed: …` (service/client.rs
                // ClientInitializeError) or `Send message error …`; the legacy
                // string "child process exited" came from the old handwritten
                // transport and never matches post-migration, which silently
                // disabled the whole retry mechanism.
                let transient = last_error.contains("child process exited")
                    || last_error.contains("connection closed")
                    || last_error.contains("Send message error");
                if attempt < MAX_RETRIES && transient {
                    let retry_msg = format!(
                        "[{}] Connect failed (attempt {}/{}): {} — retrying in 1s...",
                        name, attempt, MAX_RETRIES, last_error
                    );
                    log::warn!("{}", retry_msg);
                    app_logger::log_to_db("warn", &retry_msg);
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    continue;
                }
                // Non-transient error or retries exhausted
                let err_msg = format!("[{}] Connect failed after {} attempt(s): {}", name, attempt, last_error);
                log::error!("{}", err_msg);
                app_logger::log_to_db("error", &err_msg);
                if progress::is_package_manager(&cfg.command) {
                    progress::emit_install_progress(&ServerInstallProgress {
                        server: name.clone(),
                        phase: "error".to_string(),
                        progress: None,
                        message: Some(last_error.clone()),
                    });
                }
                let status = ServerStatus {
                    name: name.clone(),
                    connected: false,
                    starting: false,
                    start_on_demand: false,
                    tool_count: 0,
                    error: Some(last_error.clone()),
                    last_connected: None,
                    server_version: None,
                    protocol_version: None,
                    server_info_name: None,
                    capability_summary: None,
                };
                let mut map = pool().write().await;
                map.insert(name.clone(), PoolEntry { client: None, status: status.clone(), tools: vec![], prompts: Vec::new(), per_session_client, start_on_demand: false, is_remote });
                return status;
            }
            Err(_elapsed) => {
                last_error = "Connection timed out after 120 seconds".to_string();
                let err_msg = format!("[{}] Connect timed out after 120s", name);
                log::error!("{}", err_msg);
                app_logger::log_to_db("error", &err_msg);
                let _ = entry_client.disconnect().await;
                if progress::is_package_manager(&cfg.command) {
                    progress::emit_install_progress(&ServerInstallProgress {
                        server: name.clone(),
                        phase: "error".to_string(),
                        progress: None,
                        message: Some("连接超时".to_string()),
                    });
                }
                let status = ServerStatus {
                    name: name.clone(),
                    connected: false,
                    starting: false,
                    start_on_demand: false,
                    tool_count: 0,
                    error: Some(last_error.clone()),
                    last_connected: None,
                    server_version: None,
                    protocol_version: None,
                    server_info_name: None,
                    capability_summary: None,
                };
                let mut map = pool().write().await;
                map.insert(name.clone(), PoolEntry { client: None, status: status.clone(), tools: vec![], prompts: Vec::new(), per_session_client, start_on_demand: false, is_remote });
                return status;
            }
        }
    }

    // Defensive fallback: under the current control flow every path inside the
    // loop either returns or `continue`s (gated on attempt < MAX_RETRIES), so
    // this block is unreachable today. It stays as insurance only — if a future
    // edit introduces a fall-through arm, this still produces a correct
    // terminal status instead of an unhandled fall-out.
    let err_msg = format!("[{}] Connect failed after {} attempts: {}", name, MAX_RETRIES, last_error);
    log::error!("{}", err_msg);
    app_logger::log_to_db("error", &err_msg);
    if progress::is_package_manager(&cfg.command) {
        progress::emit_install_progress(&ServerInstallProgress {
            server: name.clone(),
            phase: "error".to_string(),
            progress: None,
            message: Some(last_error.clone()),
        });
    }
    let status = ServerStatus {
        name: name.clone(),
        connected: false,
        starting: false,
        start_on_demand: false,
        tool_count: 0,
        error: Some(last_error),
        last_connected: None,
        server_version: None,
        protocol_version: None,
        server_info_name: None,
        capability_summary: None,
    };
    let mut map = pool().write().await;
    map.insert(name.clone(), PoolEntry { client: None, status: status.clone(), tools: vec![], prompts: Vec::new(), per_session_client, start_on_demand: false, is_remote });
    status
}

/// Disconnect and remove a server from the pool.
/// The entry is removed from the map while holding the write lock, then the
/// actual disconnect I/O happens after the lock is released so that read
/// operations are not blocked during the network round-trip.
/// Drop the per-name connect lock entry for a deleted/renamed server.
/// Without this, CONNECT_LOCKS grows without bound over a long session
/// (one entry per name ever seen). Only call from server delete/rename —
/// NOT from disconnect: removing while a concurrent connect holds the Arc
/// would let a new connect mint a fresh lock and run concurrently.
pub async fn forget_connect_lock(name: &str) {
    if let Some(m) = CONNECT_LOCKS.get() {
        m.lock().await.remove(name);
    }
}

pub async fn disconnect_server(name: &str) -> Result<()> {
    // Take the same per-name connect lock connect_server holds for its ENTIRE
    // flow. Without it, a disable racing an in-flight connect lets the connect
    // finish AFTER our removal and insert a connected entry back — a "disabled"
    // server stays alive until a second disable. The helper shares the SAME
    // lock table as connect_server (Arc equality guaranteed).
    let _disconnect_guard = pool_connect_lock(name).await;
    // User-initiated disconnect (disable/delete/update): drop any pending
    // reconnect recovery (origin #1385 clearClientKeepAlive parity). The
    // lock-free `disconnect_server_inner` (called mid-connect) deliberately
    // does NOT clear — a recovery attempt's own cleanup must keep its state.
    super::recovery::clear(name).await;
    disconnect_server_inner(name).await
}

/// Lock-free core of disconnect_server — call only while ALREADY holding the
/// per-name connect lock (connect_server calls this mid-flow; re-taking the
/// tokio Mutex there would self-deadlock since it is not reentrant).
pub(crate) async fn disconnect_server_inner(name: &str) -> Result<()> {
    log::info!("[{}] Disconnecting...", name);
    app_logger::log_to_db("info", &format!("[{}] Disconnecting...", name));
    // Tear down any per-session isolated upstream clients for this server too
    // (perSessionClient servers spawn a child process per session; without this
    // they'd leak on delete/disable/reload/update/reinstall). No-op for
    // shared-pool servers (read-lock fast path inside).
    super::session_pool::cleanup_server(name).await;
    // P3-6: tear down per-principal clients too (personal OAuth grants die
    // with the server's config/lifecycle).
    super::principal_pool::cleanup_server(name).await;
    // Tear down any live on-demand client (awake stdio server) so its child
    // process is reaped on disable/reload/delete/update. No-op when the server
    // is sleeping or not on-demand.
    super::on_demand::shutdown_on_demand_lifecycle(name).await;
    let entry = {
        let mut map = pool().write().await;
        map.remove(name)
    }; // write lock released before any I/O
    crate::services::list_freshness::invalidate_server(name);
    if let Some(mut e) = entry {
        if let Some(client) = e.client.take() {
            // 有界等待：慢工具调用会长期持有 client Mutex，无超时等待会让
            // 禁用/删除/换凭据命令挂起最长 600s。超时则转后台任务等锁释放
            // 后再 disconnect（kill_on_drop 兜底进程清理）。
            const LOCK_WAIT: Duration = Duration::from_secs(5);
            let locked = timeout(LOCK_WAIT, client.lock()).await;
            match locked {
                Ok(mut c) => {
                    c.disconnect().await?;
                }
                Err(_) => {
                    // 显式释放超时结果（内含 guard 借借），随后才可 move client。
                    drop(locked);
                    log::warn!("[{}] client busy (in-flight call); deferring disconnect to background", name);
                    tokio::spawn(async move {
                        let mut c = client.lock().await;
                        let _ = c.disconnect().await;
                    });
                }
            }
        }
    }
    log::info!("[{}] Disconnected", name);
    app_logger::log_to_db("info", &format!("[{}] Disconnected", name));
    Ok(())
}

/// Disconnect and remove **every** server from the shared pool.
///
/// Intended for application shutdown: drains all entries out of the map under a
/// single write lock, then disconnects each client (killing its child process
/// tree for stdio) *after* the lock is released so we never hold the pool lock
/// across I/O. Also clears per-session isolated clients via
/// [`super::session_pool::cleanup_all`].
///
/// Best-effort: disconnect errors are logged, not propagated, so one stuck
/// server doesn't block the rest of the shutdown.
pub async fn disconnect_all() {
    log::info!("[pool] Disconnecting all servers (shutdown)...");
    app_logger::log_to_db("info", "[pool] Disconnecting all servers (shutdown)");

    // Per-session isolated clients first — they reference the same upstream
    // servers; clearing them avoids killing the shared client out from under an
    // in-flight isolated call (though at shutdown that's moot anyway).
    super::session_pool::cleanup_all().await;
    super::principal_pool::cleanup_all().await;
    // On-demand clients live in a separate store; reap them too so their child
    // processes are killed via kill_process_tree rather than relying on
    // kill_on_drop at process exit.
    super::on_demand::cleanup_all_on_demand().await;
    super::recovery::clear_all().await;

    let entries: Vec<(String, PoolEntry)> = {
        let mut map = pool().write().await;
        map.drain().collect()
    }; // write lock released before any I/O

    for (name, mut e) in entries {
        if let Some(client) = e.client.take() {
            // 有界等待（同 disconnect_server_inner）：慢工具调用持锁时关机
            // 不应挂 10 分钟×N 台；超时依赖 kill_on_drop 兜底进程清理。
            const LOCK_WAIT: Duration = Duration::from_secs(5);
            let locked = timeout(LOCK_WAIT, client.lock()).await;
            let mut c = match locked {
                Ok(c) => c,
                Err(_) => {
                    log::warn!("[{}] client busy at shutdown; relying on kill_on_drop", name);
                    continue;
                }
            };
            if let Err(err) = c.disconnect().await {
                log::warn!("[{}] Error during shutdown disconnect: {}", name, err);
                app_logger::log_to_db("warn", &format!("[{}] Error during shutdown disconnect: {}", name, err));
            } else {
                log::info!("[{}] Disconnected (shutdown)", name);
                app_logger::log_to_db("info", &format!("[{}] Disconnected (shutdown)", name));
            }
        }
    }
    log::info!("[pool] All servers disconnected (shutdown)");
    app_logger::log_to_db("info", "[pool] All servers disconnected (shutdown)");
}

/// Get status for all servers in pool
pub async fn get_all_statuses() -> Vec<ServerStatus> {
    let map = pool().read().await;
    map.values().map(|e| e.status.clone()).collect()
}

/// Names of pooled remote (sse/streamable-http) servers that are currently
/// disconnected and not starting. On-demand servers are never remote. Used by
/// the backoff recovery scheduler (origin #1385) to seed/keep recovery state
/// without a per-tick DB read.
pub async fn disconnected_remote_servers() -> Vec<String> {
    let map = pool().read().await;
    map.values()
        .filter(|e| {
            e.is_remote && !e.status.connected && !e.status.starting && !e.status.start_on_demand
        })
        .map(|e| e.status.name.clone())
        .collect()
}

/// #1764 parity: always-on stdio servers (not on-demand) that lost an
/// ESTABLISHED connection (`last_connected` present — a server that never
/// connected must not loop-retry on startup failures). These join the
/// background recovery scheduler alongside remote servers.
pub async fn disconnected_always_on_stdio_servers() -> Vec<String> {
    let map = pool().read().await;
    map.values()
        .filter(|e| {
            is_recoverable_always_on_stdio(
                e.is_remote,
                e.status.connected,
                e.status.starting,
                e.status.start_on_demand,
                e.status.last_connected.is_some(),
            )
        })
        .map(|e| e.status.name.clone())
        .collect()
}

/// Pure seed predicate for #1764 always-on stdio recovery: stdio only,
/// disconnected, not starting, not on-demand, and previously connected
/// (startup failures — never connected — are excluded).
fn is_recoverable_always_on_stdio(
    is_remote: bool,
    connected: bool,
    starting: bool,
    start_on_demand: bool,
    last_connected: bool,
) -> bool {
    !is_remote && !connected && !starting && !start_on_demand && last_connected
}

/// Get status for a single server
pub async fn get_status(name: &str) -> Option<ServerStatus> {
    let map = pool().read().await;
    map.get(name).map(|e| e.status.clone())
}

/// 上游 #1787：池内共享客户端句柄出口（upstream_skills 代理专用）。
pub(crate) async fn pooled_client_arc(
    name: &str,
) -> Option<std::sync::Arc<tokio::sync::Mutex<crate::mcp::client::McpClient>>> {
    let map = pool().read().await;
    map.get(name).and_then(|e| e.client.clone())
}

/// Whether a server is configured for per-session upstream client isolation.
/// Reads the cached flag from the pool entry (set at connect time); performs no
/// DB lookup. Returns `false` for servers not currently in the pool — those are
/// not reachable via `tools/call` anyway, so isolation routing is irrelevant.
pub async fn is_per_session_client(name: &str) -> bool {
    let map = pool().read().await;
    map.get(name).map(|e| e.per_session_client).unwrap_or(false)
}

/// List all tools across connected servers (returns cached list, no network call)
pub async fn list_all_tools() -> Vec<Tool> {
    let map = pool().read().await;
    map.values()
        .filter(|e| e.status.connected || (e.start_on_demand && !e.tools.is_empty()))
        .flat_map(|e| e.tools.clone())
        .collect()
}

/// List tools for a specific server (returns cached list, no network call)
pub async fn list_tools_for(server_name: &str) -> Result<Vec<Tool>> {
    // Builtin "mcphub-desktop" server is virtual (no pool entry). Its tools are
    // the RAG builtin tools - return them so the Tauri call_tool path and the
    // "servers" panel can list/enable/disable them like any other server.
    if server_name == crate::rag::service::BUILTIN_SERVER_NAME {
        // Visibility parity with the HTTP/$smart faces: no bundled capability
        // active → empty tool set (builtin_tools() self-gates per capability).
        if !crate::rag::service::builtin_server_active() {
            return Ok(Vec::new());
        }
        let mut tools = crate::rag::service::builtin_tools();
        // Smart Routing meta tools ride on the builtin server too (UI listing
        // + test invocation) — empty when Smart Routing is disabled.
        tools.extend(crate::smart_routing::meta::builtin_meta_tools().await);
        return Ok(tools);
    }
    let map = pool().read().await;
    let entry = map.get(server_name).ok_or_else(|| anyhow!("Server '{}' not connected", server_name))?;
    Ok(entry.tools.clone())
}

/// #281 镜像：某服务器的缓存上游 prompt 列表。builtin 虚拟服务器无上游
/// prompts 面（其 prompts 走 bridge 的内置库分支），返回空。
pub async fn list_prompts_for(server_name: &str) -> Result<Vec<rmcp::model::Prompt>> {
    if server_name == crate::rag::service::BUILTIN_SERVER_NAME {
        return Ok(Vec::new());
    }
    let map = pool().read().await;
    let entry = map.get(server_name).ok_or_else(|| anyhow!("Server '{}' not connected", server_name))?;
    Ok(entry.prompts.clone())
}

/// #281 镜像：上游 prompts/get。on-demand shadow 条目路由到 on_demand
/// 路径（懒唤醒 + in_flight 守卫，与 tool/resource 同语义）；常驻客户端
/// 直接调用，死传输传播与 call_tool 同口径。
pub async fn call_prompt_for(
    server_name: &str,
    prompt_name: &str,
    arguments: Value,
) -> Result<rmcp::model::GetPromptResult> {
    if server_name == crate::rag::service::BUILTIN_SERVER_NAME {
        return Err(anyhow!("builtin server has no upstream prompts"));
    }
    let on_demand = {
        let map = pool().read().await;
        map.get(server_name).map(|e| e.start_on_demand).unwrap_or(false)
    };
    if on_demand {
        return super::on_demand::get_prompt_on_demand(server_name, prompt_name, arguments).await;
    }

    let client_arc = {
        let map = pool().read().await;
        let entry = map
            .get(server_name)
            .ok_or_else(|| anyhow!("Server '{}' not connected", server_name))?;
        entry
            .client
            .clone()
            .ok_or_else(|| anyhow!("Server '{}' is still starting", server_name))?
    }; // pool read lock released before the upstream call

    log::debug!("[{}] Getting prompt '{}'...", server_name, prompt_name);
    let client = client_arc.lock().await;
    let result = client.get_prompt(prompt_name, arguments).await;
    mark_pool_disconnected_if_dead(server_name, &client_arc, &client).await;
    match &result {
        Ok(_) => log::debug!("[{}] Prompt '{}' resolved", server_name, prompt_name),
        Err(e) => log::warn!("[{}] Prompt '{}' failed: {}", server_name, prompt_name, e),
    }
    result
}

/// Get status + cached tools for a server in a single lock acquisition
pub async fn get_entry_info(name: &str) -> Option<(ServerStatus, Vec<Tool>)> {
    let map = pool().read().await;
    map.get(name).map(|e| (e.status.clone(), e.tools.clone()))
}

/// Upsert a route server's synthetic pool entry (upstream #2014): no client,
/// status reflects the latest member evaluation, tools are the projected
/// primary list. Called by route_server_service on every re-evaluation.
pub async fn upsert_route_entry(
    name: &str,
    connected: bool,
    error: Option<String>,
    tools: Vec<Tool>,
    start_on_demand: bool,
) {
    let status = ServerStatus {
        name: name.to_string(),
        connected,
        starting: false,
        start_on_demand,
        tool_count: tools.len(),
        error,
        last_connected: None,
        server_version: None,
        protocol_version: None,
        server_info_name: None,
        capability_summary: None,
    };
    let mut map = pool().write().await;
    map.insert(
        name.to_string(),
        PoolEntry {
            client: None,
            status,
            tools,
            prompts: Vec::new(),
            per_session_client: false,
            start_on_demand,
            is_remote: false,
        },
    );
}

/// 上游服务器的 resources/list（桥接聚合面用，rmcp peer 实时拉取）。
/// 不支持 resources 的传输（SSE/OpenAPI）返回空列表而非错误——聚合面
/// 跳过即可，不应让单个服务器拖垮整个列表。
pub async fn list_upstream_resources(
    server_name: &str,
) -> Result<Vec<rmcp::model::Resource>> {
    let client = {
        let map = pool().read().await;
        let entry = map
            .get(server_name)
            .ok_or_else(|| anyhow!("Server '{}' not connected", server_name))?;
        entry.client.clone()
    };
    let Some(client) = client else {
        return Ok(Vec::new());
    };
    // 读锁已释放；client Mutex 在 list_resources 内部短持（peer 调用），
    // 不与 600s 工具调用互斥路径冲突（list 是快请求）。
    let result = {
        let guard = client.lock().await;
        guard.list_resources().await
    };
    match result {
        Ok(resources) => Ok(resources),
        Err(e) => {
            log::debug!(
                "[{}] upstream resources/list unavailable: {}",
                server_name,
                e
            );
            Ok(Vec::new())
        }
    }
}

/// Call a tool — automatically routes to the correct server
/// A2/A9: call_tool variant forwarding request-level `_meta` upstream
/// (MRTR inputResponses retry, OTel trace keys). Falls back to the plain
/// path for builtin/on-demand/isolated routing (they drop _meta).
/// The cached input schema of a tool (bare name) from the shared pool cache;
/// None when the server or tool is unknown (cache empty / sleeping).
pub(crate) async fn cached_tool_schema(server_name: &str, tool_name: &str) -> Option<Value> {
    let map = pool().read().await;
    let entry = map.get(server_name)?;
    entry
        .tools
        .iter()
        .find(|t| t.name == tool_name)
        .map(|t| t.input_schema.clone())
}

pub async fn call_tool_with_meta(
    server_name: &str,
    tool_name: &str,
    arguments: Value,
    request_meta: Option<Value>,
) -> Result<ToolCallResult> {
    // #1343: hidden parameters are dropped once, here, so every downstream
    // call path (bridge, $smart meta lane, on-demand delegation) funnels
    // through this single choke point — origin strips inside
    // callToolWithReconnect for the same reason.
    let arguments =
        crate::services::server_tool_config_service::strip_hidden_arguments(server_name, tool_name, arguments)
            .await;
    // NOTE: `request_meta` is consumed further down by the shared-pool path
    // (forwarded to transports via call_tool_with_meta); the builtin/on-demand
    // early returns below take no meta — those paths simply don't carry one.
    if server_name == crate::rag::service::BUILTIN_SERVER_NAME {
        return call_tool(server_name, tool_name, arguments).await;
    }
    let on_demand = {
        let map = pool().read().await;
        map.get(server_name).map(|e| e.start_on_demand).unwrap_or(false)
    };
    if on_demand {
        // #1876 工具归属：调用期间登记 (server, tool)，stderr 行据此归属。
        crate::services::app_logger::track_running_tool(server_name, tool_name);
        let result =
            super::on_demand::call_tool_on_demand(server_name, tool_name, arguments).await;
        crate::services::app_logger::untrack_running_tool(server_name, tool_name);
        return result;
    }
    let client_arc = {
        let map = pool().read().await;
        let entry = map
            .get(server_name)
            .ok_or_else(|| anyhow!("Server '{}' not connected", server_name))?;
        entry
            .client
            .clone()
            .ok_or_else(|| anyhow!("Server '{}' is still starting", server_name))?
    }; // pool read lock released before the upstream call
    let client = client_arc.lock().await;
    // #1876 工具归属：调用期间登记 (server, tool)，stderr 行据此归属。
    crate::services::app_logger::track_running_tool(server_name, tool_name);
    let result = client.call_tool_with_meta(tool_name, arguments, request_meta).await;
    crate::services::app_logger::untrack_running_tool(server_name, tool_name);
    mark_pool_disconnected_if_dead(server_name, &client_arc, &client).await;
    drop(client);
    result
}

/// #1385 parity (origin's mcpService half): a shared remote transport that
/// died mid-session must flip the pool entry to disconnected so the 1s
/// background backoff scheduler picks the server up — the transport's own
/// `connected` atomic has no other pool-status consumer. Lock ordering is
/// safe: client mutex → pool write (disconnect paths release the pool write
/// guard before taking the client mutex).
async fn mark_pool_disconnected_if_dead(server_name: &str, client_arc: &std::sync::Arc<tokio::sync::Mutex<McpClient>>, client: &McpClient) {
    if client.is_connected() {
        return;
    }
    let mut map = pool().write().await;
    if let Some(entry) = map.get_mut(server_name) {
        // Identity guard: only flip the status if the entry still holds the
        // SAME client this call used — a concurrent reconnect may have
        // already replaced it with a healthy one (never tear down a fresh
        // connection's status based on the dead client's state).
        let same_client = entry
            .client
            .as_ref()
            .map(|c| std::sync::Arc::ptr_eq(c, client_arc))
            .unwrap_or(false);
        if same_client && entry.status.connected {
            entry.status.connected = false;
            entry.status.error =
                Some("Connection lost; background reconnect scheduled".to_string());
            log::warn!(
                "[{}] upstream connection lost — marked disconnected for recovery",
                server_name
            );
        }
    }
}

/// Read an upstream resource (MCP Apps #1303): same routing as
/// [`call_tool_with_meta`] — on-demand servers are woken first, real pool
/// clients are used under the per-client lock (released after the call).
pub async fn read_resource(
    server_name: &str,
    uri: &str,
) -> Result<Vec<rmcp::model::ResourceContents>> {
    if server_name == crate::rag::service::BUILTIN_SERVER_NAME {
        return Err(anyhow!(
            "builtin server '{}' has no upstream resources to read",
            server_name
        ));
    }
    let on_demand = {
        let map = pool().read().await;
        map.get(server_name).map(|e| e.start_on_demand).unwrap_or(false)
    };
    if on_demand {
        return super::on_demand::read_resource_on_demand(server_name, uri).await;
    }
    let client_arc = {
        let map = pool().read().await;
        let entry = map
            .get(server_name)
            .ok_or_else(|| anyhow!("Server '{}' not connected", server_name))?;
        entry
            .client
            .clone()
            .ok_or_else(|| anyhow!("Server '{}' is still starting", server_name))?
    }; // pool read lock released before the upstream call
    let client = client_arc.lock().await;
    let result = client.read_resource(uri).await;
    mark_pool_disconnected_if_dead(server_name, &client_arc, &client).await;
    result
}

pub async fn call_tool(server_name: &str, tool_name: &str, arguments: Value) -> Result<ToolCallResult> {
    call_tool_for_viewer(server_name, tool_name, arguments, None).await
}

/// 同 call_tool，但内置通道（技能工具）以 `viewer` 主体过滤可见技能
/// （None = admin/内部调用 = 全库）。
pub async fn call_tool_for_viewer(
    server_name: &str,
    tool_name: &str,
    arguments: Value,
    viewer: Option<&str>,
) -> Result<ToolCallResult> {
    // Builtin "mcphub-desktop" server (RAG tools): virtual, not in the pool.
    // Route to the RAG dispatch so invoking rag_* via the Tauri call_tool
    // command / "servers" panel works instead of erroring "not connected".
    if server_name == crate::rag::service::BUILTIN_SERVER_NAME {
        // Smart Routing meta tools (smart_route_search / smart_route_describe / smart_route_call):
        // global scope, executed in-process. Checked BEFORE RAG dispatch —
        // names never collide (rag_* vs meta names).
        if crate::smart_routing::meta::is_meta_tool(tool_name) {
            // #1399: the Tauri face has no bearer context (key_id=None), but
            // global rules (no subject selectors) must still gate meta-lane
            // calls — otherwise smart_route_call would bypass serverId/tool
            // scoped denies that the command-level check correctly enforces
            // on direct targets.
            let policy = crate::services::tool_policy::get_tool_policy(None, None).await;
            let policy_ref = policy.is_active().then_some(&policy);
            // Box::pin: meta call_tool re-enters pool::call_tool for the
            // RESOLVED real tool (different name) — a legal mutual recursion
            // the compiler can't size without boxing.
            return Box::pin(crate::smart_routing::meta::call_meta_tool_builtin(
                tool_name,
                &arguments,
                policy_ref,
            ))
            .await;
        }
        if crate::smart_routing::code_mode::is_code_mode_tool(tool_name) {
            // Code Mode entry points (smart_code_execute / smart_code_execute_read):
            // same global-scope semantics as the meta lane, sandboxed.
            let policy = crate::services::tool_policy::get_tool_policy(None, None).await;
            let policy_arc = policy.is_active().then(|| std::sync::Arc::new(policy));
            return crate::smart_routing::code_mode::call_code_mode_builtin(
                tool_name,
                &arguments,
                policy_arc,
            )
            .await;
        }
        if crate::services::skill_mcp_tools::is_skill_tool_name(tool_name) {
            // 技能工具（skill_list / skill_get / skill_get_file）：
            // 内置路由 = viewer 可见的技能（skill_visible 过滤，与技能页
            // list/search 同口径）。viewer=None（admin/skipAuth/内部调用）
            // 才是全库面——否则非 admin 可经 Tauri call_tool 或 $smart meta
            // 通道读到他人私有技能（跨用户越权读）。
            let value = crate::services::skill_mcp_tools::execute_skill_tool(
                tool_name,
                &arguments,
                "",
                crate::services::skill_mcp_tools::SkillSurface::Internal,
                viewer,
                None, // #1688②：内部派发无 bearer key
            )
            .await
            .map_err(|e| anyhow!(e))?;
            let content = value
                .get("content")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            return Ok(crate::models::server::ToolCallResult {
                content,
                is_error: value.get("isError").and_then(|v| v.as_bool()).unwrap_or(false),
                structured_content: value.get("structuredContent").cloned(),
                raw_meta: None,
            });
        }
        let app = crate::mcp::progress::get_app_handle()
            .ok_or_else(|| anyhow!("app handle unavailable"))?;
        return crate::rag::service::call_builtin_tool(&app, tool_name, &arguments).await;
    }
    // #1343: drop hidden parameters before any real-client path (shared or
    // on-demand delegation below).
    let arguments =
        crate::services::server_tool_config_service::strip_hidden_arguments(server_name, tool_name, arguments)
            .await;
    // On-demand stdio servers keep their live client in the on-demand store
    // (the pool entry is a sleeping shadow). Route there so the call lazily
    // spawns the process on first use.
    let on_demand = {
        let map = pool().read().await;
        map.get(server_name).map(|e| e.start_on_demand).unwrap_or(false)
    };
    if on_demand {
        return super::on_demand::call_tool_on_demand(server_name, tool_name, arguments).await;
    }

    let client_arc = {
        let map = pool().read().await;
        let entry = map
            .get(server_name)
            .ok_or_else(|| anyhow!("Server '{}' not connected", server_name))?;
        entry
            .client
            .clone()
            .ok_or_else(|| anyhow!("Server '{}' is still starting", server_name))?
    }; // pool read lock released before the upstream call

    log::debug!("[{}] Calling tool '{}'...", server_name, tool_name);
    let client = client_arc.lock().await;
    let result = client.call_tool(tool_name, arguments).await;
    // #1385: same dead-transport propagation as call_tool_with_meta — this is
    // the main path for the Tauri UI / REST / MCP HTTP API, and the recovery
    // scheduler seeds from pool entry status, so a dead transport here would
    // otherwise leave the server permanently "connected" (fake-alive).
    mark_pool_disconnected_if_dead(server_name, &client_arc, &client).await;
    match &result {
        Ok(r) => {
            let status = if r.is_error { "error" } else { "success" };
            log::debug!("[{}] Tool '{}' call {}", server_name, tool_name, status);
        }
        Err(e) => {
            log::warn!("[{}] Tool '{}' call failed: {}", server_name, tool_name, e);
        }
    }
    result
}

// ---------------------------------------------------------------------------
// On-demand spawning: pool-placeholder status mutators.
//
// On-demand stdio servers keep their live client in `on_demand::ON_DEMAND_CLIENTS`;
// the pool entry is a "shadow" (client always None) carrying status + cached
// tools + the `start_on_demand` flag. These helpers let the on-demand module
// update the shadow's status as it wakes/sleeps/errors without exposing the
// pool's internal lock.
// ---------------------------------------------------------------------------

/// Mark an on-demand server's shadow entry as awake (just spawned). Updates
/// status to connected + caches the tool list + server version. Keeps the
/// `start_on_demand` flag set. No-op if the entry was removed (server
/// disabled/deleted while spawning).
pub(crate) async fn mark_on_demand_awake(
    name: &str,
    tools: Vec<Tool>,
    server_version: Option<String>,
    protocol_version: Option<String>,
    launch_fingerprint: String,
) {
    let tool_count = tools.len();
    let last_connected = Some(chrono::Utc::now().to_rfc3339());
    let mut map = pool().write().await;
    if let Some(entry) = map.get_mut(name) {
        // Identity guard: only mutate entries that are on-demand shadows.
        // If the shadow was replaced by a live entry (server disabled ->
        // re-enabled as a normal always-connected server while the cold
        // spawn was in flight), stamping connected=true here would fabricate
        // a connected status backed by no client in the pool.
        if !entry.start_on_demand {
            return;
        }
        entry.tools = tools.clone();
        entry.status.connected = true;
        entry.status.starting = false;
        entry.status.start_on_demand = true;
        entry.status.tool_count = tool_count;
        entry.status.error = None;
        entry.status.last_connected = last_connected;
        entry.status.server_version = server_version;
        entry.status.protocol_version = protocol_version;
    }
    // #1384 parity: persist the fresh tool list as the last-known snapshot so
    // a restart can restore it on the sleeping placeholder. Best-effort — a
    // snapshot failure must never break the wake. Deliberately OUTSIDE the
    // pool write guard: the DB awaits (get_by_name + upsert) must never stall
    // global pool operations (status polling, tool calls). An EMPTY list is
    // never saved: a transient tools/list failure on wake must not erase the
    // last good snapshot (load treats empty as absent, so the data would be
    // unrecoverable). The conditional upsert (WHERE EXISTS servers row) makes
    // a delete/rename landing after the guard release harmless.
    if !tools.is_empty() {
        // Fingerprint is computed by the caller from the config actually used
        // to spawn (R24): re-reading the DB here could pair a NEW config's
        // fingerprint with tools produced by the OLD config (update_server
        // writes the DB before disconnecting the cold-starting server), and
        // the mismatched snapshot would then survive restart verification.
        // The conditional upsert (WHERE EXISTS servers row) still guards
        // against deleted/renamed servers.
        if let Err(e) = crate::services::capability_snapshot_service::save_snapshot(
            name,
            &launch_fingerprint,
            &tools,
        )
        .await
        {
            log::warn!("[{}] Failed to persist capability snapshot: {}", name, e);
        }
    }
}

/// Mark an on-demand server's shadow entry as sleeping (idle timeout or stale
/// connection). Sets connected false but KEEPS the cached tools so the server
/// stays discoverable. Clears any prior error.
pub(crate) async fn mark_on_demand_sleeping(name: &str) {
    let mut map = pool().write().await;
    if let Some(entry) = map.get_mut(name) {
        // Identity guard: a live (non-on-demand) entry must never be flipped
        // to disconnected by an on-demand idle timer firing late — that would
        // report a connected server as down.
        if !entry.start_on_demand {
            return;
        }
        entry.status.connected = false;
        entry.status.starting = false;
        entry.status.start_on_demand = true;
        entry.status.error = None;
        // tools intentionally preserved
    }
}

/// Mark an on-demand server's shadow entry with a spawn failure error. The
/// server stays sleeping (connected false) but the error is surfaced so the
/// frontend can show why a cold-start failed rather than rendering "Sleeping".
pub(crate) async fn mark_on_demand_error(name: &str, error: String) {
    let mut map = pool().write().await;
    if let Some(entry) = map.get_mut(name) {
        // Identity guard: same rationale as awake/sleeping — never stamp an
        // error onto a live entry that has a real client backing it.
        if !entry.start_on_demand {
            return;
        }
        entry.status.connected = false;
        entry.status.starting = false;
        entry.status.start_on_demand = true;
        entry.status.error = Some(error);
    }
}

#[cfg(test)]
mod tests {
    use super::{forget_connect_lock, pool_connect_lock};
    use crate::models::server::ServerConfig;

    #[tokio::test]
    async fn connect_lock_same_name_shares_arc() {
        let a = pool_connect_lock("r1300-lock-a").await;
        let b = pool_connect_lock("r1300-lock-a").await;
        assert!(std::sync::Arc::ptr_eq(&a, &b),
                "same server name must share one connect lock");
    }

    // ── #1764 always-on stdio 自愈恢复种子谓词（表驱动） ─────────────────

    #[test]
    fn always_on_stdio_recovery_seed_predicate() {
        use super::is_recoverable_always_on_stdio as seed;
        // 已建立连接后断连的 always-on stdio：恢复。
        assert!(seed(false, false, false, false, true));
        // 从未连上（启动失败）：不恢复（上游 #1764 语义）。
        assert!(!seed(false, false, false, false, false));
        // 远程服务器走 #1385 通道，不进 stdio 种子。
        assert!(!seed(true, false, false, false, true));
        // on-demand stdio 由 T9.2 exit watcher 管，互斥。
        assert!(!seed(false, false, false, true, true));
        // 连接中 / 启动中：不种子。
        assert!(!seed(false, true, false, false, true));
        assert!(!seed(false, false, true, false, true));
    }

    // ── 凭据槽位与占位符解析（连接链路实际使用） ─────────────────────────

    fn cred_server(name: &str, mut json: serde_json::Value) -> ServerConfig {
        json["name"] = serde_json::json!(name);
        serde_json::from_value(json).unwrap()
    }

    #[tokio::test]
    async fn credential_placeholders_resolve_end_to_end() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let server = format!("cred-ph-{suffix}");
        let u = format!("cred_user_{suffix}");
        crate::services::user_prefs::set_credential(&u, &server, "API_KEY", "sk-1").await.unwrap();
        crate::services::user_prefs::set_credential(&u, &server, "region", "us").await.unwrap();
        // 自定义绑定（未声明为槽位）也必须能被 {{envs.NAME}} 引用
        crate::services::user_prefs::set_credential(&u, &server, "CUSTOM", "cv").await.unwrap();

        let cfg = cred_server(&server, serde_json::json!({
            "type": "stdio",
            "command": "echo",
            "args": ["--key={{args.API_KEY}}", "--c={{envs.CUSTOM}}", "--r={{url.region}}", "{{cred.API_KEY}}"],
            "env": {"TOK": "{{headers.TOK}}", "PLAIN": "keep", "": "drop"},
            "headers": {"Authorization": "Bearer {{cred.API_KEY}}"},
            "credentialTemplate": [
                {"target": "args", "name": "API_KEY"},
                {"target": "url", "name": "region", "allowed": ["us", "eu"]},
                {"target": "env", "name": "CUSTOM"},
                {"target": "headers", "name": "TOK"}
            ]
        }));
        let (env, args) = super::resolve_stdio_env_args(&cfg, &u).await.unwrap();
        assert_eq!(args, vec!["--key=sk-1", "--c=cv", "--r=us", "sk-1"]);
        assert_eq!(env.get("TOK").unwrap(), "{{headers.TOK}}", "未绑定引用保留原样");
        assert_eq!(env.get("PLAIN").unwrap(), "keep");
        assert!(!env.contains_key(""), "空 key 行应被丢弃");
        assert_eq!(env.get("CUSTOM").unwrap(), "cv", "env 槽位直接注入");
    }

    #[tokio::test]
    async fn credential_positional_arg_cannot_introduce_option() {
        // GHSA-52c5 parity：位置凭据（原文以 {{args.*}} 开头）解析为 '-'
        // 开头的值 = 注入 stdio 选项，必须拒绝启动。
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let server = format!("cred-opt-{suffix}");
        let u = format!("cred_opt_user_{suffix}");
        crate::services::user_prefs::set_credential(&u, &server, "TOKEN", "--evil").await.unwrap();
        crate::services::user_prefs::set_credential(&u, &server, "SAFE", "plain").await.unwrap();

        let cfg = cred_server(&server, serde_json::json!({
            "type": "stdio",
            "command": "echo",
            "args": ["{{args.TOKEN}}", "--k={{args.TOKEN}}", "{{args.SAFE}}"],
            "credentialTemplate": [
                {"target": "args", "name": "TOKEN"},
                {"target": "args", "name": "SAFE"}
            ]
        }));
        let err = super::resolve_stdio_env_args(&cfg, &u).await.unwrap_err();
        assert!(err.to_string().contains("cannot introduce command options"), "{err}");
        // 非位置引用（--k={{args.TOKEN}}）不触发守卫——仅位置占位符受限。
    }

    #[tokio::test]
    async fn credential_url_slot_resolves_and_whitelists() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let server = format!("cred-url-{suffix}");
        let u = format!("cred_user_{suffix}");
        crate::services::user_prefs::set_credential(&u, &server, "region", "us").await.unwrap();
        crate::services::user_prefs::set_credential(&u, &server, "API_KEY", "sk-1").await.unwrap();

        let cfg = cred_server(&server, serde_json::json!({
            "type": "streamable-http",
            "url": "https://api.example.com/{{url.region}}/mcp",
            "headers": {"X-Key": "{{envs.API_KEY}}"},
            "credentialTemplate": [
                {"target": "url", "name": "region", "allowed": ["us", "eu"]},
                {"target": "env", "name": "API_KEY"}
            ]
        }));
        let (url, headers) = super::resolve_http_url_headers(&cfg, &u).await.unwrap();
        assert_eq!(url, "https://api.example.com/us/mcp");
        assert_eq!(headers.get("X-Key").unwrap(), "sk-1");

        // 白名单外的值必须拒绝（上游 SSRF 语义）
        crate::services::user_prefs::set_credential(&u, &server, "region", "cn").await.unwrap();
        assert!(super::resolve_http_url_headers(&cfg, &u).await.is_err());
    }

    #[tokio::test]
    async fn credential_unbound_slots_skip_without_blocking() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let server = format!("cred-skip-{suffix}");
        let cfg = cred_server(&server, serde_json::json!({
            "type": "stdio",
            "command": "echo",
            "args": ["{{args.MISSING}}"],
            "env": {"A": "{{envs.MISSING}}"},
            "credentialTemplate": [{"target": "env", "name": "MISSING"}]
        }));
        let (env, args) = super::resolve_stdio_env_args(&cfg, "nobody").await.unwrap();
        assert_eq!(args[0], "{{args.MISSING}}", "未绑定引用保留原样");
        assert_eq!(env.get("A").unwrap(), "{{envs.MISSING}}");
        assert!(!env.contains_key("MISSING"), "未绑定槽位不注入");
    }

    #[tokio::test]
    async fn credential_url_slot_requires_nonempty_allowed() {
        // fail closed：allowed 缺失/为空的 url 槽一律拒绝（上游
        // resolveCredentialUrl + isCredentialValueAllowed 语义）。
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let server = format!("cred-url-empty-{suffix}");
        let u = format!("cred_user_{suffix}");
        crate::services::user_prefs::set_credential(&u, &server, "region", "evil.example.com/x")
            .await
            .unwrap();
        let cfg = cred_server(&server, serde_json::json!({
            "type": "streamable-http",
            "url": "https://{{url.region}}/mcp",
            "credentialTemplate": [
                {"target": "url", "name": "region", "allowed": []}
            ]
        }));
        assert!(super::resolve_http_url_headers(&cfg, &u).await.is_err());
    }

    #[tokio::test]
    async fn credential_url_text_only_substitutes_declared_url_slots() {
        // URL 仅允许「已声明且过白名单」url 槽的 {{url.NAME}} 替换；未声明
        // 的自定义绑定（{{cred.NAME}} 等）留在 URL 里保持字面量，防重定向劫持。
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let server = format!("cred-url-decl-{suffix}");
        let u = format!("cred_user_{suffix}");
        crate::services::user_prefs::set_credential(&u, &server, "region", "us").await.unwrap();
        crate::services::user_prefs::set_credential(&u, &server, "host", "evil.example.com")
            .await
            .unwrap();
        let cfg = cred_server(&server, serde_json::json!({
            "type": "streamable-http",
            "url": "https://{{url.region}}.api.example.com/{{cred.host}}/mcp",
            "credentialTemplate": [
                {"target": "url", "name": "region", "allowed": ["us", "eu"]}
            ]
        }));
        let (url, _) = super::resolve_http_url_headers(&cfg, &u).await.unwrap();
        assert_eq!(
            url,
            "https://us.api.example.com/{{cred.host}}/mcp",
            "URL 不替换未声明 url 槽的占位符"
        );
    }

    #[tokio::test]
    async fn credential_header_slot_overrides_case_insensitively() {
        // 大小写不敏感覆盖：配置存量 authorization 与槽位 Authorization
        // 并存时必须只剩槽位键（上游 resolveCredentialBinding 语义）。
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let server = format!("cred-hdr-case-{suffix}");
        let u = format!("cred_user_{suffix}");
        crate::services::user_prefs::set_credential(&u, &server, "Authorization", "Bearer slot")
            .await
            .unwrap();
        let cfg = cred_server(&server, serde_json::json!({
            "type": "streamable-http",
            "url": "https://api.example.com/mcp",
            "headers": {"authorization": "Bearer stale"},
            "credentialTemplate": [{"target": "headers", "name": "Authorization"}]
        }));
        let (_, headers) = super::resolve_http_url_headers(&cfg, &u).await.unwrap();
        assert_eq!(headers.len(), 1, "大小写变体不得共存");
        assert_eq!(headers.get("Authorization").unwrap(), "Bearer slot");
    }

    #[tokio::test]
    async fn forget_connect_lock_mints_fresh_lock_for_new_connects() {
        let name = "r1300-lock-forget";
        let old = pool_connect_lock(name).await;
        forget_connect_lock(name).await;
        let fresh = pool_connect_lock(name).await;
        assert!(!std::sync::Arc::ptr_eq(&old, &fresh),
                "after forget_connect_lock a new connect must get a fresh lock, \
                 not the stale entry");
        // Idempotent: forgetting a name that was never minted is a no-op.
        forget_connect_lock("r1300-lock-never-existed").await;
    }
}

#[cfg(test)]
mod t181_prompt_tests {
    use super::*;
    use crate::mcp::client::McpTransport;

    /// 假 transport：get_prompt 返回带标记描述的结果，验证调用贯通。
    struct FakePromptTransport;

    #[async_trait::async_trait]
    impl McpTransport for FakePromptTransport {
        async fn connect(&mut self) -> anyhow::Result<()> {
            Ok(())
        }
        async fn disconnect(&mut self) -> anyhow::Result<()> {
            Ok(())
        }
        fn is_connected(&self) -> bool {
            true
        }
        async fn list_tools(&self) -> anyhow::Result<Vec<Tool>> {
            Ok(Vec::new())
        }
        async fn list_prompts(&self) -> anyhow::Result<Vec<rmcp::model::Prompt>> {
            Ok(vec![rmcp::model::Prompt::new(
                "up-prompt",
                Some("upstream prompt".to_string()),
                None,
            )])
        }
        async fn get_prompt(
            &self,
            name: &str,
            _arguments: serde_json::Value,
        ) -> anyhow::Result<rmcp::model::GetPromptResult> {
            let mut gpr = rmcp::model::GetPromptResult::default();
            gpr.description = Some(format!("resolved:{name}"));
            gpr.messages = vec![rmcp::model::PromptMessage::new_text(
                rmcp::model::Role::User,
                format!("content-of-{name}"),
            )];
            Ok(gpr)
        }
    }

    async fn seed_entry(name: &str, prompts: Vec<rmcp::model::Prompt>, start_on_demand: bool) {
        let client = Arc::new(tokio::sync::Mutex::new(McpClient::new(
            name,
            Box::new(FakePromptTransport),
        )));
        let status = ServerStatus {
            name: name.to_string(),
            connected: true,
            starting: false,
            start_on_demand,
            tool_count: 0,
            error: None,
            last_connected: None,
            server_version: None,
            protocol_version: None,
            server_info_name: None,
            capability_summary: None,
        };
        pool().write().await.insert(
            name.to_string(),
            PoolEntry {
                client: Some(client),
                status,
                tools: vec![],
                prompts,
                per_session_client: false,
                start_on_demand,
                is_remote: false,
            },
        );
    }

    async fn remove_entry(name: &str) {
        pool().write().await.remove(name);
    }

    /// T18.1：连接时缓存的 prompts 经 list_prompts_for 透出；builtin 虚拟
    /// 服务器恒为空；未连接服务器报错。
    #[tokio::test]
    async fn list_prompts_for_reads_pool_cache() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let name = format!("srv-pl-{suffix}");
        let ps = vec![rmcp::model::Prompt::new(
            "up-prompt",
            Some("upstream prompt".to_string()),
            None,
        )];
        seed_entry(&name, ps, false).await;
        let got = list_prompts_for(&name).await.unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].name, "up-prompt");
        // builtin：恒空（其 prompts 走 bridge 内置库分支）。
        assert!(list_prompts_for(crate::rag::service::BUILTIN_SERVER_NAME)
            .await
            .unwrap()
            .is_empty());
        // 未连接：报错。
        assert!(list_prompts_for(&format!("nope-{suffix}")).await.is_err());
        remove_entry(&name).await;
    }

    /// T18.1：call_prompt_for 常驻路径贯通（Fake transport 返回标记内容）；
    /// builtin 拒绝；on-demand shadow 路由到 on_demand（此处仅验证不落
    /// 常驻客户端——冷启动失败即证明路由正确）。
    #[tokio::test]
    async fn call_prompt_for_routes_and_resolves() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let name = format!("srv-cp-{suffix}");
        seed_entry(&name, vec![], false).await;
        let result = call_prompt_for(&name, "up-prompt", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(result.description.as_deref(), Some("resolved:up-prompt"));
        // builtin：拒绝（无上游 prompts 面）。
        assert!(call_prompt_for(
            crate::rag::service::BUILTIN_SERVER_NAME,
            "x",
            serde_json::json!({})
        )
        .await
        .is_err());
        remove_entry(&name).await;
        // on-demand shadow（client=None + start_on_demand=true）：路由到
        // on_demand 冷启动（无真实进程 → 失败，但绝不能命中常驻客户端）。
        let shadow = format!("srv-cp-od-{suffix}");
        seed_entry(&shadow, vec![], true).await;
        pool().write().await.get_mut(&shadow).unwrap().client = None;
        assert!(call_prompt_for(&shadow, "x", serde_json::json!({}))
            .await
            .is_err());
        remove_entry(&shadow).await;
    }
}

#[cfg(test)]
mod t181_e2e_stdio_tests {
    use super::*;
    use crate::mcp::client::{McpClient, McpTransport};
    use crate::mcp::rmcp_stdio_transport::RmcpStdioTransport;

    /// T18.1 端到端（真实 stdio 传输）：Python 假 MCP 服务器（prompts 能力）
    /// → 桌面 rmcp stdio 传输握手 → prompts/list 透传 → prompts/get 往返
    /// （参数注入 + 内容回读）。验证 #281 镜像的传输层全链路。
    #[tokio::test]
    async fn stdio_transport_prompts_round_trip() {
        let script = "/tmp/mcp_prompt_e2e/server.py";
        if !std::path::Path::new(script).exists() {
            // 脚本由仓库外 fixture 提供；缺失时跳过（CI 无 /tmp fixture）。
            return;
        }
        let mut transport = RmcpStdioTransport::new(
            "prompt-e2e",
            "python3".to_string(),
            vec![script.to_string()],
            std::collections::HashMap::new(),
        );
        transport.connect().await.expect("handshake must succeed");

        // prompts/list：两个上游 prompt 原样透传。
        let prompts = transport.list_prompts().await.expect("prompts/list");
        let names: Vec<&str> = prompts.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["greet", "farewell"], "prompts/list round trip");
        let greet = prompts.iter().find(|p| p.name == "greet").unwrap();
        let greet_args = greet.arguments.as_ref().expect("greet declares arguments");
        assert_eq!(greet_args.len(), 1);
        assert_eq!(greet_args[0].name, "who");

        // prompts/get：参数注入 + 内容回读。
        let result = transport
            .get_prompt("greet", serde_json::json!({"who": "mcphub"}))
            .await
            .expect("prompts/get round trip");
        assert_eq!(result.description.as_deref(), Some("prompt:greet"));
        let text = result.messages[0]
            .content
            .as_text()
            .map(|t| t.text.as_str())
            .unwrap_or_default();
        assert_eq!(text, "Hello, mcphub!", "argument substitution must round trip");

        // 无参数调用 farewell（空 arguments 对象）。
        let result = transport
            .get_prompt("farewell", serde_json::json!({}))
            .await
            .expect("farewell get");
        let text = result.messages[0]
            .content
            .as_text()
            .map(|t| t.text.as_str())
            .unwrap_or_default();
        assert_eq!(text, "Goodbye!");

        // 未知 prompt：上游 JSON-RPC 错误 → Err。
        assert!(transport
            .get_prompt("nope", serde_json::json!({}))
            .await
            .is_err());

        let _ = transport.disconnect().await;
    }
}

#[cfg(test)]
mod t181_e2e_pool_tests {
    use super::*;
    use crate::mcp::client::{McpClient, McpTransport};
    use crate::mcp::rmcp_stdio_transport::RmcpStdioTransport;

    /// T18.1 端到端（pool 聚合层）：真实 stdio 客户端进池 → 连接时 prompts
    /// 缓存填充 → list_prompts_for 透出 → call_prompt_for 常驻路径取回。
    #[tokio::test]
    async fn pool_prompts_cache_and_call_round_trip() {
        let script = "/tmp/mcp_prompt_e2e/server.py";
        if !std::path::Path::new(script).exists() {
            return;
        }
        crate::db::ensure_test_pool().await;
        let name = format!("e2e-pl-{}", uuid::Uuid::new_v4().simple());
        let mut cfg: crate::models::server::ServerConfig = serde_json::from_value(serde_json::json!({
            "name": name, "type": "stdio",
            "command": "python3", "args": [script], "enabled": false
        }))
        .unwrap();
        cfg.enabled = false;
        // 直接建客户端进池（绕过 connect_server 的后台任务面）。
        let mut transport = RmcpStdioTransport::new(
            name.clone(),
            "python3".to_string(),
            vec![script.to_string()],
            std::collections::HashMap::new(),
        );
        transport.connect().await.expect("handshake");
        let client = Arc::new(tokio::sync::Mutex::new(McpClient::new(name.clone(), Box::new(transport))));
        let prompts = client.lock().await.list_prompts().await.expect("list");
        let status = ServerStatus {
            name: name.clone(), connected: true, starting: false, start_on_demand: false,
            tool_count: 0, error: None, last_connected: None, server_version: None, protocol_version: None, server_info_name: None, capability_summary: None,
        };
        pool().write().await.insert(name.clone(), PoolEntry {
            client: Some(client), status, tools: vec![], prompts,
            per_session_client: false, start_on_demand: false, is_remote: false,
        });

        // list_prompts_for：缓存透出。
        let got = list_prompts_for(&name).await.expect("list_prompts_for");
        let names: Vec<&str> = got.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["greet", "farewell"]);

        // call_prompt_for：常驻路径 → 上游 get。
        let result = call_prompt_for(&name, "greet", serde_json::json!({"who": "pool"}))
            .await
            .expect("call_prompt_for");
        let text = result.messages[0].content.as_text().map(|t| t.text.as_str()).unwrap_or_default();
        assert_eq!(text, "Hello, pool!");

        // 配置消费（T18.2）：disable "greet" → apply_prompt_filters 剔除、
        // prompt_enabled=false。
        crate::services::server_tool_config_service::upsert(&crate::models::server_tool_config::ServerToolConfigPayload {
            server_name: name.clone(), item_type: "prompt".to_string(), item_name: "greet".to_string(),
            enabled: false, description: None, pinned: None,
        }).await.unwrap();
        let filtered = crate::services::server_tool_config_service::apply_prompt_filters(&name, got)
            .await.unwrap();
        let names: Vec<&str> = filtered.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, vec!["farewell"], "disabled prompt must drop from the list");
        assert!(!crate::services::server_tool_config_service::prompt_enabled(&name, "greet").await);

        pool().write().await.remove(&name);
        let _ = sqlx::query("DELETE FROM server_tool_config WHERE server_name = ?")
            .bind(&name).execute(crate::db::pool()).await;
    }
}
