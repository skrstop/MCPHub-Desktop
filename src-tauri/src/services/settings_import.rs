/// Import mcp_settings.json from the original MCPHub format into SQLite.
use crate::{
    models::{
        server::{ServerConfig, ServerType},
        user::{UserPayload, UserRole},
    },
    services::{server_service, user_service},
};
use anyhow::Result;
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct McpSettings {
    mcp_servers: Option<HashMap<String, RawServerConfig>>,
    users: Option<Vec<RawUser>>,
    // Parsed (not imported) so an export→import cycle that drops groups is
    // at least loud about it instead of silently losing group definitions
    // (and with them group-scoped bearer-key targets).
    #[serde(default)]
    groups: Option<serde_json::Value>,
    // T17.7 (#1940 parity): declarative user-group reconciliation.
    // Omitted `members` are managed elsewhere; `[]` revokes synced memberships.
    #[serde(rename = "userGroups", alias = "user_groups")]
    user_groups: Option<Vec<RawUserGroup>>,
}

#[derive(Debug, Deserialize)]
struct RawUserGroup {
    name: String,
    description: Option<String>,
    members: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawServerConfig {
    #[serde(rename = "type")]
    server_type: Option<String>,
    #[serde(rename = "serverType")]
    server_type_alt: Option<String>,
    command: Option<String>,
    args: Option<Vec<String>>,
    env: Option<HashMap<String, String>>,
    url: Option<String>,
    headers: Option<HashMap<String, String>>,
    description: Option<String>,
    tags: Option<Vec<String>>,
    #[serde(rename = "repositoryUrl", alias = "repository_url")]
    repository_url: Option<String>,
    #[serde(rename = "documentationUrl", alias = "documentation_url")]
    documentation_url: Option<String>,
    disabled: Option<bool>,
    options: Option<serde_json::Value>,
    openapi: Option<serde_json::Value>,
    graphql: Option<serde_json::Value>,
    route: Option<serde_json::Value>,
    proxy: Option<serde_json::Value>,
    #[serde(alias = "per_session_client")]
    per_session_client: Option<bool>,
    #[serde(rename = "startOnDemand", alias = "start_on_demand")]
    start_on_demand: Option<bool>,
    #[serde(rename = "idleTimeoutMs", alias = "idle_timeout_ms")]
    idle_timeout_ms: Option<u64>,
    #[serde(rename = "enableKeepAlive", alias = "enable_keep_alive")]
    enable_keep_alive: Option<bool>,
    #[serde(rename = "keepAliveInterval", alias = "keep_alive_interval")]
    keep_alive_interval: Option<u64>,
    #[serde(rename = "protocolNegotiation", alias = "protocol_negotiation")]
    protocol_negotiation: Option<String>,
    #[serde(rename = "proxySkills", alias = "proxy_skills")]
    proxy_skills: Option<bool>,
    #[serde(rename = "passthroughHeaders", alias = "passthrough_headers")]
    passthrough_headers: Option<Vec<String>>,
    #[serde(default)]
    oauth: Option<serde_json::Value>,
    // credentialTemplate 声明（无秘密值）：export→import round-trip。
    #[serde(rename = "credentialTemplate", alias = "credential_template")]
    credential_template: Option<Vec<crate::models::server::CredentialSlot>>,
}

#[derive(Debug, Deserialize)]
struct RawUser {
    username: String,
    password: Option<String>,
    #[serde(rename = "passwordHash")]
    #[allow(dead_code)]
    password_hash: Option<String>,
    admin: Option<bool>,
}

/// Parse server type from string, handling various formats
fn parse_server_type(type_str: &str) -> ServerType {
    let normalized = type_str
        .trim()
        .to_lowercase()
        .replace('_', "-")
        .replace(" ", "-");

    match normalized.as_str() {
        "sse" => ServerType::Sse,
        "streamable-http" | "streamablehttp" | "streamable" => ServerType::StreamableHttp,
        "openapi" | "open-api" => ServerType::Openapi,
        "graphql" => ServerType::Graphql,
        "route" => ServerType::Route,
        "stdio" => ServerType::Stdio,
        _ => {
            // Try to detect from common patterns
            if normalized.contains("sse") {
                ServerType::Sse
            } else if normalized.contains("http") || normalized.contains("stream") {
                ServerType::StreamableHttp
            } else if normalized.contains("openapi") || normalized.contains("open-api") {
                ServerType::Openapi
            } else if normalized.contains("graphql") {
                ServerType::Graphql
            } else {
                ServerType::Stdio
            }
        }
    }
}

/// Import from a JSON string (contents of mcp_settings.json)
pub async fn import_from_json(json: &str) -> Result<ImportSummary> {
    import_from_json_with_principal(json, &crate::services::data_scope::DataPrincipal::admin())
        .await
}

/// 同 import_from_json，但非 admin 主体逐服务器套用 #1628 特权门控
///（stdio 形配置需 allow_stdio_install；调用方头转发/HTTP OAuth 例外
/// admin 专属）。admin 主体不设限（与创建/编辑路径一致）。
pub async fn import_from_json_with_principal(
    json: &str,
    principal: &crate::services::data_scope::DataPrincipal,
) -> Result<ImportSummary> {
    // Origin #1400 parity: tolerate a UTF-8 BOM (Windows editors add one);
    // serde_json rejects it outright.
    let json = json.strip_prefix('\u{feff}').unwrap_or(json);
    let settings: McpSettings = serde_json::from_str(json)?;
    let mut summary = ImportSummary::default();

    if let Some(groups) = settings.groups {
        let count = groups.as_object().map(|o| o.len()).unwrap_or(1);
        log::warn!(
            "[import] source JSON contains a `groups` section; group import is not supported — {} group definition(s) were skipped (group-scoped bearer-key scoping may need manual recreation)",
            count
        );
        // R39: surface the skip in the summary so UIs can warn the user
        // (previously this only reached the log layer).
        summary.groups_skipped = count;
    }

    // Import servers
    if let Some(servers) = settings.mcp_servers {
        // #2036 routesLast：route 服务器引用成员服务器，必须最后创建——
        // 否则 normalize_route_cfg 的成员存在性校验会因成员尚未导入而失败。
        // 判定（isRouteDefinition）：type=route，或 type 缺省/stdio 但带
        // route 配置块。
        let is_route_definition = |raw: &RawServerConfig, server_type: &ServerType| -> bool {
            *server_type == ServerType::Route
                || (raw.route.is_some()
                    && !matches!(*server_type, ServerType::Sse
                        | ServerType::StreamableHttp
                        | ServerType::Openapi
                        | ServerType::Graphql))
        };
        let mut ordered: Vec<(String, RawServerConfig)> = servers.into_iter().collect();
        ordered.sort_by_key(|(_, raw)| {
            let type_str = raw.server_type
                .clone()
                .or(raw.server_type_alt.clone())
                .unwrap_or_else(|| "stdio".to_string());
            let st = parse_server_type(&type_str);
            // graphql 块提升类型（与下方主循环同口径）。
            let st = if st == ServerType::Stdio && raw.graphql.is_some() {
                ServerType::Graphql
            } else {
                st
            };
            if is_route_definition(raw, &st) { 1 } else { 0 }
        });
        for (name, raw) in ordered {
            // Try to get server type from multiple possible fields
            let type_str = raw.server_type
                .or(raw.server_type_alt)
                .unwrap_or_else(|| "stdio".to_string());

            let server_type = parse_server_type(&type_str);

            // 上游 #1663：graphql.schema|schemaPath|operations 非空 → Graphql
            //（插在 url → Sse 判定之前）。
            let server_type = if server_type == ServerType::Stdio && raw.graphql.is_some() {
                ServerType::Graphql
            } else {
                server_type
            };

            // Auto-detect type from URL if still stdio but url is present
            let server_type = if server_type == ServerType::Stdio && raw.url.is_some() {
                // If url is present but no command, likely SSE or HTTP
                if raw.command.is_none() {
                    ServerType::Sse
                } else {
                    server_type
                }
            } else {
                server_type
            };

            let mut cfg = ServerConfig {
                id: String::new(), // assigned by DB
                name: name.clone(),
                server_type,
                description: raw.description,
                // Origin #1507: tags normalize on import. Non-array tags fail
                // at serde level (aborting the whole settings import, same as
                // any other type-mismatched field); an array with any invalid
                // entry (e.g. over-length) drops the WHOLE tags list with a
                // warning rather than failing the server — lenient by design,
                // unlike the frontend JSON import which rejects the server.
                // The DB invariant is re-enforced by create() below either way.
                tags: raw
                    .tags
                    .as_ref()
                    .and_then(|values| match crate::models::server::normalize_tags(values) {
                        Ok(tags) => tags,
                        Err(e) => {
                            log::warn!("[import] server '{}': invalid tags ({}), dropped", name, e);
                            None
                        }
                    }),
                // Metadata links (origin #1495): lenient on import — an
                // invalid stored URL drops the field with a warning instead
                // of failing the whole server (readStoredMetadataUrl parity).
                repository_url: raw
                    .repository_url
                    .as_deref()
                    .and_then(|value| {
                        match crate::models::server::normalize_metadata_url("repositoryUrl", Some(value)) {
                            Ok(url) => url,
                            Err(e) => {
                                log::warn!("[import] server '{}': invalid repositoryUrl ({}), dropped", name, e);
                                None
                            }
                        }
                    }),
                documentation_url: raw
                    .documentation_url
                    .as_deref()
                    .and_then(|value| {
                        match crate::models::server::normalize_metadata_url("documentationUrl", Some(value)) {
                            Ok(url) => url,
                            Err(e) => {
                                log::warn!("[import] server '{}': invalid documentationUrl ({}), dropped", name, e);
                                None
                            }
                        }
                    }),
                command: raw.command,
                args: strip_redacted_args(raw.args, &name, &mut summary),
                env: strip_redacted_entries(raw.env, &name, "env", &mut summary),
                url: raw.url,
                headers: strip_redacted_entries(raw.headers, &name, "header", &mut summary),
                // Connection-relevant round-trip fields: importing an export
                // produced by this app must not silently drop these (the
                // export face emits them since the same-day export fix).
                // Parse failures are logged — a silently-vanished field is
                // indistinguishable from "never configured" during debugging.
                options: raw.options.and_then(|v| match serde_json::from_value(v) {
                    Ok(v) => Some(v),
                    Err(e) => {
                        log::warn!("[import] server '{}': invalid options ({}), dropped", name, e);
                        None
                    }
                }),
                openapi: raw.openapi.and_then(|v| match serde_json::from_value(v) {
                    Ok(v) => Some(v),
                    Err(e) => {
                        log::warn!("[import] server '{}': invalid openapi ({}), dropped", name, e);
                        None
                    }
                }),
                graphql: raw.graphql.and_then(|v| match serde_json::from_value(v) {
                    Ok(v) => Some(v),
                    Err(e) => {
                        log::warn!("[import] server '{}': invalid graphql ({}), dropped", name, e);
                        None
                    }
                }),
                route: raw.route.and_then(|v| match serde_json::from_value(v) {
                    Ok(v) => Some(v),
                    Err(e) => {
                        log::warn!("[import] server '{}': invalid route ({}), dropped", name, e);
                        None
                    }
                }),
                proxy: raw.proxy.and_then(|v| match serde_json::from_value(v) {
                    Ok(v) => Some(v),
                    Err(e) => {
                        log::warn!("[import] server '{}': invalid proxy ({}), dropped", name, e);
                        None
                    }
                }),
                // Round-trip fields (see connection-relevant comment above).
                enable_keep_alive: raw.enable_keep_alive,
                keep_alive_interval: raw.keep_alive_interval,
                protocol_negotiation: raw.protocol_negotiation,
                proxy_skills: raw.proxy_skills,
                passthrough_headers: raw.passthrough_headers,
                oauth: raw.oauth.and_then(|v| {
                    // R39: an export file's oauth block carries redacted
                    // secrets — importing it verbatim would store the
                    // placeholder as the real credential.
                    if serde_json::to_string(&v)
                        .map(|s| s.contains(EXPORT_REDACTED_MARKER))
                        .unwrap_or(false)
                    {
                        log::warn!(
                            "[import] server '{}': oauth block contains redacted export values, dropped (re-authorize the server)",
                            name
                        );
                        summary.redacted_values_skipped += 1;
                        return None;
                    }
                    match serde_json::from_value(v) {
                        Ok(v) => Some(v),
                        Err(e) => {
                            log::warn!("[import] server '{}': invalid oauth ({}), dropped", name, e);
                            None
                        }
                    }
                }),
                per_session_client: raw.per_session_client,
                start_on_demand: raw.start_on_demand,
                idle_timeout_ms: raw.idle_timeout_ms,
                enabled: !raw.disabled.unwrap_or(false),
        owner: None,
        visibility: "private".to_string(),
        shared_with_users: None,
        shared_with_user_groups: None,
            requires_stdio_owner_grant: None,
                visible_values: None,
                retain_values: None,
                remove_values: None,
                expected_visible_values: None,
                hidden_values: None,
                credential_template: raw.credential_template,
            };

            // #1628 导入门控（与 commands/servers.rs 创建路径同口径）：
            // 非 admin 导入 stdio 形配置需 allow_stdio_install；admin 专属
            // 选项（调用方头转发/HTTP OAuth 例外）始终拒绝非 admin。
            if !principal.is_admin {
                if server_service::has_admin_only_options(&cfg) {
                    log::warn!(
                        "[import] server '{}': rejected — caller header forwarding / HTTP OAuth token exceptions are admin-only",
                        name
                    );
                    summary.servers_skipped += 1;
                    continue;
                }
                if server_service::is_stdio_shaped(&cfg) {
                    let granted = crate::services::user_service::allow_stdio_install_of(
                        &principal.username,
                    )
                    .await
                    .unwrap_or(false);
                    if !granted {
                        log::warn!(
                            "[import] server '{}': rejected — non-admin without allow_stdio_install cannot import stdio-based servers",
                            name
                        );
                        summary.servers_skipped += 1;
                        continue;
                    }
                    cfg.requires_stdio_owner_grant = Some(true);
                }
            }

            match server_service::create(&cfg).await {
                Ok(_) => summary.servers_imported += 1,
                Err(e) => {
                    log::warn!("Failed to import server '{}': {}", name, e);
                    summary.servers_skipped += 1;
                }
            }
        }
    }

    // Import users (skip if password_hash-only, since we can't verify those directly)
    if let Some(users) = settings.users {
        for raw in users {
            if let Some(password) = raw.password {
                let payload = UserPayload {
                    allow_user_skill_import: false,
                allow_stdio_install: false,
                    username: raw.username.clone(),
                    password,
                    role: if raw.admin.unwrap_or(false) {
                        Some(UserRole::Admin)
                    } else {
                        Some(UserRole::User)
                    },
                    permissions: None,
                    user_groups: None,
                };
                match user_service::create(&payload).await {
                    Ok(_) => summary.users_imported += 1,
                    Err(e) => {
                        log::warn!("Failed to import user '{}': {}", raw.username, e);
                        summary.users_skipped += 1;
                    }
                }
            } else {
                log::warn!(
                    "Skipping user '{}': only password_hash available, manual reset required",
                    raw.username
                );
                summary.users_skipped += 1;
            }
        }
    }

    // T17.7 (#1940 parity): reconcile userGroups AFTER users are imported so
    // member resolution sees the imported accounts. Duplicate names are a
    // hard error (upstream parity); a member failure aborts the reconcile.
    if let Some(user_groups) = &settings.user_groups {
        let mut seen = std::collections::HashSet::new();
        for g in user_groups {
            if !seen.insert(g.name.trim().to_string()) {
                return Err(anyhow::anyhow!(
                    "Duplicate user group names in settings: '{}'",
                    g.name
                ));
            }
        }
        for g in user_groups {
            let name = g.name.trim();
            let description = g.description.as_deref().unwrap_or("");
            match crate::services::user_group_service::get_user_group(name).await {
                Ok(existing) => {
                    if existing.description.as_deref().unwrap_or("") != description {
                        crate::services::user_group_service::update_user_group(
                            name,
                            None,
                            Some(description),
                        )
                        .await
                        .map_err(|e| anyhow::anyhow!("user group '{name}': {e}"))?;
                        summary.user_groups_updated += 1;
                    } else {
                        summary.user_groups_unchanged += 1;
                    }
                }
                Err(_) => {
                    crate::services::user_group_service::create_user_group(
                        name,
                        Some(description),
                    )
                    .await
                    .map_err(|e| anyhow::anyhow!("user group '{name}': {e}"))?;
                    summary.user_groups_imported += 1;
                }
            }
        }
        // Startup backfill must run BEFORE touching members, or the recomputed
        // projection would drop groups without a membership row (upstream parity).
        crate::services::user_group_service::ensure_user_groups_backfilled()
            .await
            .map_err(|e| anyhow::anyhow!("user group backfill: {e}"))?;
        for g in user_groups {
            let Some(members) = &g.members else { continue };
            let name = g.name.trim();
            crate::services::user_group_service::set_user_group_members_for_settings_sync(
                name,
                members,
            )
            .await
            .map_err(|e| anyhow::anyhow!("could not set members of user group {name}: {e}"))?;
        }
    }

    Ok(summary)
}

#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub servers_imported: usize,
    pub servers_skipped: usize,
    pub users_imported: usize,
    pub users_skipped: usize,
    /// R39: group definitions present in the source JSON but not importable
    /// (group import is unsupported) — surfaced so UIs can warn the user.
    pub groups_skipped: usize,
    /// T17.7 (#1940 parity): userGroups reconciliation counts.
    pub user_groups_imported: usize,
    pub user_groups_updated: usize,
    pub user_groups_unchanged: usize,
    /// R39: env/header/arg/oauth values that were `***REDACTED***` export
    /// placeholders and were therefore dropped instead of being written as
    /// literal garbage credentials.
    pub redacted_values_skipped: usize,
}

/// R39: the export face replaces secrets with this literal; importing it
/// verbatim would silently break auth (the placeholder IS the stored value).
pub const EXPORT_REDACTED_MARKER: &str = "***REDACTED***";

fn strip_redacted_entries(
    map: Option<HashMap<String, String>>,
    server: &str,
    kind: &str,
    summary: &mut ImportSummary,
) -> Option<HashMap<String, String>> {
    let mut map = map?;
    let before = map.len();
    map.retain(|_, v| v != EXPORT_REDACTED_MARKER);
    let dropped = before - map.len();
    if dropped > 0 {
        log::warn!(
            "[import] server '{}': {} redacted {} value(s) from an export file dropped (re-enter the real value)",
            server,
            dropped,
            kind
        );
        summary.redacted_values_skipped += dropped;
    }
    if map.is_empty() {
        return None;
    }
    Some(map)
}

fn strip_redacted_args(
    args: Option<Vec<String>>,
    server: &str,
    summary: &mut ImportSummary,
) -> Option<Vec<String>> {
    let mut args = args?;
    let before = args.len();
    // R41: a redacted BARE value (no '=' / no '--' prefix) is the VALUE of the
    // preceding flag ("--key ***REDACTED***") — dropping only the value would
    // leave the flag to swallow the next positional arg. Drop the flag too.
    let mut cleaned: Vec<String> = Vec::with_capacity(args.len());
    for a in args.drain(..) {
        if a.contains(EXPORT_REDACTED_MARKER) {
            if a == EXPORT_REDACTED_MARKER {
                if let Some(prev) = cleaned.last() {
                    if prev.starts_with('-') && !prev.contains('=') {
                        cleaned.pop();
                        summary.redacted_values_skipped += 1; // the flag
                    }
                }
            }
            summary.redacted_values_skipped += 1;
            continue;
        }
        cleaned.push(a);
    }
    let dropped = before - cleaned.len();
    if dropped > 0 {
        log::warn!(
            "[import] server '{}': {} redacted arg value(s) from an export file dropped (re-enter the real value)",
            server,
            dropped
        );
    }
    if cleaned.is_empty() {
        return None;
    }
    Some(cleaned)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #1767：导出形状的 credentialTemplate 必须连 prefix 一起解析回来
    ///（export→import 不得静默丢前缀）。
    #[test]
    fn slot_prefix_round_trips_through_import() {
        let json = r#"{
            "mcpServers": {
                "srv": {
                    "type": "streamableHttp",
                    "url": "http://127.0.0.1:9/mcp",
                    "credentialTemplate": [
                        { "target": "headers", "name": "X-Token", "label": "Token", "prefix": "Bearer " }
                    ]
                }
            }
        }"#;
        let settings: McpSettings = serde_json::from_str(json).expect("parse");
        let raw = settings.mcp_servers.unwrap().remove("srv").unwrap();
        let slots = raw.credential_template.expect("credentialTemplate present");
        assert_eq!(slots.len(), 1);
        assert_eq!(slots[0].target, "headers");
        assert_eq!(slots[0].prefix.as_deref(), Some("Bearer "));
        // 无 prefix 的槽位 → None（不是空串）
        let json2 = r#"{"mcpServers":{"s2":{"credentialTemplate":[{"target":"env","name":"API_KEY"}]}}}"#;
        let s2: McpSettings = serde_json::from_str(json2).expect("parse");
        let slots2 = s2.mcp_servers.unwrap().remove("s2").unwrap().credential_template.unwrap();
        assert!(slots2[0].prefix.is_none());
    }

    /// Export-shape round-trip: connection-relevant fields (keep-alive,
    /// passthrough headers, on-demand, proxy, options) must survive
    /// deserialization — an export→import cycle must not silently reset them.
    #[test]
    fn raw_server_config_round_trips_connection_fields() {
        let json = r#"{
            "mcpServers": {
                "srv": {
                    "type": "streamableHttp",
                    "url": "http://127.0.0.1:9/mcp",
                    "enableKeepAlive": true,
                    "keepAliveInterval": 15000,
                    "passthroughHeaders": ["X-Trace"],
                    "startOnDemand": false,
                    "idleTimeoutMs": 300000,
                    "perSessionClient": true
                }
            }
        }"#;
        let settings: McpSettings = serde_json::from_str(json).expect("parse");
        let raw = settings.mcp_servers.unwrap().remove("srv").unwrap();
        assert_eq!(raw.enable_keep_alive, Some(true));
        assert_eq!(raw.keep_alive_interval, Some(15000));
        assert_eq!(raw.passthrough_headers.as_ref().map(|h| h.as_slice()),
                   Some(&["X-Trace".to_string()][..]));
        assert_eq!(raw.start_on_demand, Some(false));
        assert_eq!(raw.idle_timeout_ms, Some(300000));
        assert_eq!(raw.per_session_client, Some(true));
    }

    /// snake_case aliases (origin mcp_settings.json) also parse.
    #[test]
    fn raw_server_config_accepts_snake_case_aliases() {
        let json = r#"{
            "mcpServers": {
                "srv": {
                    "enable_keep_alive": true,
                    "keep_alive_interval": 5000,
                    "passthrough_headers": ["A"],
                    "start_on_demand": true,
                    "idle_timeout_ms": 1000,
                    "per_session_client": false
                }
            }
        }"#;
        let settings: McpSettings = serde_json::from_str(json).expect("parse");
        let raw = settings.mcp_servers.unwrap().remove("srv").unwrap();
        assert_eq!(raw.enable_keep_alive, Some(true));
        assert_eq!(raw.keep_alive_interval, Some(5000));
        assert!(raw.passthrough_headers.is_some());
        assert_eq!(raw.start_on_demand, Some(true));
        assert_eq!(raw.idle_timeout_ms, Some(1000));
        assert_eq!(raw.per_session_client, Some(false));
    }

    /// Unknown top-level fields (e.g. origin's "groups") must not abort import.
    #[test]
    fn import_tolerates_unknown_top_level_fields() {
        let json = r#"{"mcpServers": {}, "groups": {"g1": {"servers": []}}, "users": []}"#;
        let parsed: McpSettings = serde_json::from_str(json).expect("parse");
        assert!(parsed.mcp_servers.unwrap().is_empty());
        assert!(parsed.users.unwrap().is_empty());
    }

    /// oauth blocks (v30) must round-trip through import into ServerOauthConfig,
    /// including the #1293 allowInsecureTokenEndpoint flag.
    #[test]
    fn raw_server_config_parses_oauth_block() {
        let json = r#"{
            "mcpServers": {
                "srv": {
                    "url": "https://up.example/mcp",
                    "type": "streamable-http",
                    "oauth": {
                        "clientId": "cid",
                        "clientSecret": "sec",
                        "scopes": ["read", "write"],
                        "authorizationEndpoint": "https://up.example/authorize",
                        "tokenEndpoint": "https://up.example/token",
                        "resource": "https://up.example",
                        "allowInsecureTokenEndpoint": true
                    }
                }
            }
        }"#;
        let settings: McpSettings = serde_json::from_str(json).expect("parse");
        let raw = settings.mcp_servers.unwrap().remove("srv").unwrap();
        let oauth = raw.oauth.expect("oauth block present");
        let parsed: crate::models::server::ServerOauthConfig =
            serde_json::from_value(oauth).expect("oauth deserializes into ServerOauthConfig");
        assert_eq!(parsed.client_id.as_deref(), Some("cid"));
        assert_eq!(parsed.client_secret.as_deref(), Some("sec"));
        assert_eq!(parsed.scopes.as_deref(), Some(&["read".to_string(), "write".to_string()][..]));
        assert_eq!(parsed.authorization_endpoint.as_deref(), Some("https://up.example/authorize"));
        assert_eq!(parsed.token_endpoint.as_deref(), Some("https://up.example/token"));
        assert_eq!(parsed.resource.as_deref(), Some("https://up.example"));
        assert_eq!(parsed.allow_insecure_token_endpoint, Some(true));

        // Missing oauth block → None (no silent Some({})).
        let json2 = r#"{"mcpServers": {"srv2": {"url": "https://x/mcp"}}}"#;
        let s2: McpSettings = serde_json::from_str(json2).expect("parse");
        assert!(s2.mcp_servers.unwrap().remove("srv2").unwrap().oauth.is_none());
    }
}

#[cfg(test)]
mod r39_redaction_tests {
    use super::*;

    #[tokio::test]
    async fn redacted_export_values_are_dropped_not_stored() {
        crate::db::ensure_test_pool().await;
        let json = r#"{
            "mcpServers": {
                "srv": {
                    "command": "npx",
                    "args": ["-y", "pkg", "--key=***REDACTED***", "--secret", "***REDACTED***"],
                    "env": { "API_KEY": "***REDACTED***", "OK": "1" },
                    "headers": { "Authorization": "***REDACTED***" }
                }
            }
        }"#;
        let summary = import_from_json(json).await.expect("import ok");
        // env + header + inline arg + flag-value pair (flag and value both counted)
        assert_eq!(summary.redacted_values_skipped, 5);
        // The server itself still imports (minus the redacted fields).
        assert_eq!(summary.servers_imported, 1);
        let cfg = crate::services::server_service::get_by_name("srv")
            .await
            .expect("db")
            .expect("server exists");
        let env = cfg.env.clone().unwrap_or_default();
        assert!(!env.contains_key("API_KEY"), "redacted env dropped");
        assert_eq!(env.get("OK").map(|s| s.as_str()), Some("1"));
        assert!(cfg.headers.is_none(), "all-redacted headers dropped");
        let args = cfg.args.unwrap_or_default();
        // The bare redacted value's flag ("--secret") is dropped WITH it, so
        // the flag can't swallow the next positional arg at spawn time.
        assert_eq!(args, vec!["-y".to_string(), "pkg".to_string()]);
    }

    #[tokio::test]
    async fn groups_section_is_counted_in_summary() {
        let json = r#"{
            "mcpServers": {},
            "groups": { "g1": { "servers": [] }, "g2": { "servers": [] } },
            "users": []
        }"#;
        let summary = import_from_json(json).await.expect("import ok");
        assert_eq!(summary.groups_skipped, 2);
    }

    /// T17.7 (#1940 parity): userGroups reconcile creates groups, updates
    /// descriptions, rebuilds settings_sync memberships (manual rows
    /// survive), and rejects duplicate names.
    #[tokio::test]
    async fn user_groups_reconcile_create_update_members() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let g1 = format!("ug-a-{suffix}");
        let g2 = format!("ug-b-{suffix}");
        let uname = format!("ug-user-{suffix}");
        // Seed an existing group + a manual membership that must survive.
        crate::services::user_group_service::create_user_group(&g1, Some("old desc"))
            .await
            .unwrap();
        crate::services::user_service::create(&crate::models::user::UserPayload {
            username: uname.clone(),
            password: "Str0ng!passw0rd".to_string(),
            role: Some(crate::models::user::UserRole::User),
            permissions: None,
            user_groups: None,
            allow_user_skill_import: false,
            allow_stdio_install: false,
        })
        .await
        .unwrap();
        crate::services::user_group_service::set_user_group_members(&g1, &[uname.clone()], None)
            .await
            .unwrap();

        let json = format!(
            r#"{{"mcpServers": {{}}, "users": [], "userGroups": [
                {{"name": "{g1}", "description": "new desc", "members": ["{uname}"]}},
                {{"name": "{g2}"}}
            ]}}"#
        );
        let summary = import_from_json(&json).await.expect("import ok");
        assert_eq!(summary.user_groups_updated, 1, "g1 description changed");
        assert_eq!(summary.user_groups_imported, 1, "g2 created");
        let desc: String =
            sqlx::query_scalar("SELECT description FROM user_groups WHERE name = ?")
                .bind(&g1)
                .fetch_one(crate::db::pool())
                .await
                .unwrap();
        assert_eq!(desc, "new desc");
        // settings_sync membership present for g1.
        let synced: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM user_group_memberships WHERE group_name = ? AND source = 'settings_sync'",
        )
        .bind(&g1)
        .fetch_one(crate::db::pool())
        .await
        .unwrap();
        assert_eq!(synced, 1);
        // g2 declared without members → no synced membership.
        let synced2: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM user_group_memberships WHERE group_name = ? AND source = 'settings_sync'",
        )
        .bind(&g2)
        .fetch_one(crate::db::pool())
        .await
        .unwrap();
        assert_eq!(synced2, 0);

        // Duplicate names are a hard error.
        let dup = format!(
            r#"{{"mcpServers": {{}}, "userGroups": [{{"name": "x"}}, {{"name": "x"}}]}}"#
        );
        assert!(import_from_json(&dup).await.is_err());

        // Cleanup
        for g in [&g1, &g2] {
            let _ = sqlx::query("DELETE FROM user_group_memberships WHERE group_name = ?")
                .bind(g)
                .execute(crate::db::pool())
                .await;
            let _ = sqlx::query("DELETE FROM user_groups WHERE name = ?")
                .bind(g)
                .execute(crate::db::pool())
                .await;
        }
        let _ = sqlx::query("DELETE FROM users WHERE username = ?")
            .bind(&uname)
            .execute(crate::db::pool())
            .await;
    }

    /// T24.2（#2036）：routesLast 排序 —— route 定义（type=route 或无 type
    /// 带 route 块）在导入序列中排到普通服务器之后；parse_server_type 识别
    /// "route"。
    #[test]
    fn import_orders_route_definitions_last() {
        let json = r#"{
            "mcpServers": {
                "route-srv": {
                    "type": "route",
                    "route": { "primary": "member-a", "members": { "prod": "member-a" } }
                },
                "member-a": { "type": "streamableHttp", "url": "http://127.0.0.1:9/mcp" },
                "implicit-route": {
                    "route": { "primary": "member-a", "members": { "prod": "member-a" } }
                },
                "plain": { "type": "sse", "url": "http://127.0.0.1:9/sse" }
            }
        }"#;
        let settings: McpSettings = serde_json::from_str(json).expect("parse");
        let servers = settings.mcp_servers.unwrap();
        let is_route_definition = |raw: &RawServerConfig, server_type: &ServerType| -> bool {
            *server_type == ServerType::Route
                || (raw.route.is_some()
                    && !matches!(*server_type, ServerType::Sse
                        | ServerType::StreamableHttp
                        | ServerType::Openapi
                        | ServerType::Graphql))
        };
        let mut ordered: Vec<(String, RawServerConfig)> = servers.into_iter().collect();
        ordered.sort_by_key(|(_, raw)| {
            let type_str = raw.server_type
                .clone()
                .or(raw.server_type_alt.clone())
                .unwrap_or_else(|| "stdio".to_string());
            let st = parse_server_type(&type_str);
            let st = if st == ServerType::Stdio && raw.graphql.is_some() {
                ServerType::Graphql
            } else {
                st
            };
            if is_route_definition(raw, &st) { 1 } else { 0 }
        });
        let names: Vec<&str> = ordered.iter().map(|(n, _)| n.as_str()).collect();
        let route_pos: Vec<usize> = names
            .iter()
            .enumerate()
            .filter(|(_, n)| **n == "route-srv" || **n == "implicit-route")
            .map(|(i, _)| i)
            .collect();
        assert_eq!(route_pos, vec![2, 3], "routes must sort last: {names:?}");
        // parse_server_type 识别 route。
        assert_eq!(parse_server_type("route"), ServerType::Route);
        assert_eq!(parse_server_type("Route"), ServerType::Route);
    }
}
