use crate::{
    db,
    models::server::{OpenApiConfig, ProxychainsConfig, ServerConfig, ServerOptions, ServerType},
};
use anyhow::{anyhow, Result};
use sqlx::Row;
use std::collections::HashMap;
use std::path::PathBuf;
use uuid::Uuid;

fn decode_server_type(s: &str) -> ServerType {
    match s {
        "sse" => ServerType::Sse,
        "streamable-http" => ServerType::StreamableHttp,
        "openapi" => ServerType::Openapi,
        "graphql" => ServerType::Graphql,
        "route" => ServerType::Route,
        _ => ServerType::Stdio,
    }
}

fn encode_server_type(t: &ServerType) -> &'static str {
    match t {
        ServerType::Stdio => "stdio",
        ServerType::Sse => "sse",
        ServerType::StreamableHttp => "streamable-http",
        ServerType::Openapi => "openapi",
        ServerType::Graphql => "graphql",
        ServerType::Route => "route",
        // Builtin servers are virtual (never persisted), so this is never
        // written to the DB - but the match must be exhaustive.
        ServerType::Builtin => "builtin",
    }
}

pub async fn list_all_enabled() -> Result<Vec<ServerConfig>> {
    let rows = sqlx::query(
        "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, graphql, route, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, proxy_skills, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template
         FROM servers WHERE enabled = 1",
    )
    .fetch_all(db::pool())
    .await?;
    rows.into_iter().map(map_row).collect()
}

pub async fn list_all() -> Result<Vec<ServerConfig>> {
    let rows = sqlx::query(
        "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, graphql, route, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, proxy_skills, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template
         FROM servers ORDER BY name",
    )
    .fetch_all(db::pool())
    .await?;
    rows.into_iter().map(map_row).collect()
}

/// SQL-level search over the `servers` table: case-insensitive substring on
/// name OR description (empty key = all rows), `ORDER BY name`. Serves the
/// `search_servers` command; runtime-only fields (connection status, live tool
/// list) are merged by the caller for the returned candidates only.
pub async fn search_configs(search_key: &str) -> Result<Vec<ServerConfig>> {
    let key = search_key.trim();
    if key.is_empty() {
        let rows = sqlx::query(
            "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, graphql, route, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, proxy_skills, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template \
             FROM servers ORDER BY name",
        )
        .fetch_all(db::pool())
        .await?;
        return rows.into_iter().map(map_row).collect();
    }

    // FTS5 路径（中/英/拼音分词）；命中词数优先 + 同数按 name 序；空表/Err/零结果降级 LIKE（§4.4）
    match crate::services::fts_service::search_ref_ids_weighted(
        crate::services::fts_service::FtsTable::Servers,
        key,
        200,
    )
    .await
    {
        Ok(weighted) if !weighted.is_empty() => {
            // 回表（原生 name 序）→ 稳定排序按命中词数降序：相关度第一优先，
            // 同相关度保持 name 序（2026-09-06 用户要求）。servers 总量小，全量读代价可忽略
            let counts: std::collections::HashMap<String, i64> =
                weighted.into_iter().collect();
            let all = sqlx::query(
                "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, graphql, route, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, proxy_skills, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template \
                 FROM servers ORDER BY name",
            )
            .fetch_all(db::pool())
            .await?;
            let mut configs: Vec<ServerConfig> =
                all.into_iter().map(map_row).collect::<Result<_>>()?;
            configs.retain(|c| counts.contains_key(&c.name));
            configs.sort_by_key(|c| std::cmp::Reverse(counts.get(&c.name).copied().unwrap_or(0)));
            Ok(configs)
        }
        Ok(_) => {
            // 零结果/空表均降级 LIKE：LIKE 子串语义可补 FTS 词前缀盲区
            //（如 CJK 内部子串「据」不在分词 token 头部，FTS 查不到）
            like_search(key).await
        }
        Err(e) => {
            log::warn!("[fts] search servers failed, fallback to LIKE: {e}");
            like_search(key).await
        }
    }
}

/// 原 LIKE 搜索路径（降级兜底）
async fn like_search(key: &str) -> Result<Vec<ServerConfig>> {
    let pattern = format!(
        "%{}%",
        key.to_lowercase()
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let rows = sqlx::query(
        "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, graphql, route, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, proxy_skills, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template \
         FROM servers \
         WHERE LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(description, '')) LIKE ? ESCAPE '\\' \
         OR LOWER(COALESCE(tags, '[]')) LIKE ? ESCAPE '\\' \
         ORDER BY name",
    )
    .bind(&pattern)
    .bind(&pattern)
    .bind(&pattern)
    .fetch_all(db::pool())
    .await?;
    rows.into_iter().map(map_row).collect()
}

pub async fn get_by_name(name: &str) -> Result<Option<ServerConfig>> {
    let row = sqlx::query(
        "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, graphql, route, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, proxy_skills, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template
         FROM servers WHERE name = ?",
    )
    .bind(name)
    .fetch_optional(db::pool())
    .await?;
    row.map(map_row).transpose()
}

/// Per-session client isolation and on-demand spawning are mutually exclusive:
/// the former creates a dedicated upstream client per session, the latter
/// keeps a single shared client that sleeps. Reject the combination up front.
/// Server names are used verbatim as cache/tool directory suffixes
/// (`npm-cache-{name}`, `uv-cache-{name}`, `uv-tools-{name}`) and fed to
/// `remove_dir_all` on reinstall — a name containing `/`/`\`/`..` escapes the
/// cache root (directory creation outside it, arbitrary-directory deletion).
fn validate_server_name(name: &str) -> Result<()> {
    let base = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    let ok = !name.trim().is_empty()
        && name.len() <= 128
        && !name.contains("..")
        && !name.contains('/')
        && !name.contains('\\')
        && !name.starts_with('$')
        && !name.chars().any(|c| c.is_control())
        // Windows 保留设备名 + 尾随 `.`/空格（Win32 剥离致目录语义漂移）
        && !matches!(
            base.as_str(),
            "con" | "prn" | "aux" | "nul"
                | "com1" | "com2" | "com3" | "com4" | "com5" | "com6" | "com7" | "com8" | "com9"
                | "lpt1" | "lpt2" | "lpt3" | "lpt4" | "lpt5" | "lpt6" | "lpt7" | "lpt8" | "lpt9"
        )
        && !name.ends_with('.')
        && !name.ends_with(' ');
    if ok {
        Ok(())
    } else {
        Err(anyhow!(
            "server name '{}' is invalid: must not be empty, contain path separators, '..', '$' prefix (reserved for $smart scopes), or control characters",
            name
        ))
    }
}

fn validate_combination(cfg: &ServerConfig) -> Result<()> {
    if cfg.per_session_client.unwrap_or(false) && cfg.start_on_demand.unwrap_or(false) {
        return Err(anyhow!(
            "perSessionClient and startOnDemand cannot both be enabled on the same server"
        ));
    }
    Ok(())
}

/// #1767: slot prefix must be visible ASCII, max 64 chars, no leading
/// space. Mirrors frontend serverFormUi regex `^[\x21-\x7e][\x20-\x7e]{0,63}$`.
/// 改规则必须前后端同步。
pub(crate) fn is_valid_slot_prefix(p: &str) -> bool {
    const SLOT_PREFIX_MAX_LEN: usize = 64;
    let b = p.as_bytes();
    !b.is_empty()
        && b.len() <= SLOT_PREFIX_MAX_LEN
        && (0x21..=0x7e).contains(&b[0])
        && b[1..].iter().all(|c| (0x20..=0x7e).contains(c))
}

fn validate_credential_slot_prefixes(cfg: &ServerConfig) -> Result<()> {
    if let Some(slots) = &cfg.credential_template {
        for slot in slots {
            if let Some(p) = &slot.prefix {
                if !is_valid_slot_prefix(p) {
                    return Err(anyhow!(
                        "credential slot '{}' prefix must be visible ASCII text of at most 64 characters and must not start with a space",
                        slot.name
                    ));
                }
            }
        }
    }
    Ok(())
}

/// 上游 #1896 credentialTemplate URL authority 校验（保存期，validateUrlSlots
/// 语义）：userinfo 段（最后一个 `@` 之前）整体隔离不参与槽位校验；authority
/// 拒反斜杠；`{{url.NAME}}` 必须为完整 host 标签或 path 段（独立段），且引用
/// 的槽必须在 credentialTemplate 中声明、allowed 值匹配 host/path 段格式。
/// 仅当 url 携带 `{{url.` 引用或声明了 url 槽时启用。
fn validate_credential_url_template(cfg: &ServerConfig) -> Result<()> {
    fn is_host_label(value: &str) -> bool {
        let b = value.as_bytes();
        !b.is_empty()
            && b.len() <= 63
            && b[0].is_ascii_alphanumeric()
            && b[b.len() - 1].is_ascii_alphanumeric()
            && b[1..b.len() - 1]
                .iter()
                .all(|c| c.is_ascii_alphanumeric() || *c == b'-')
    }

    fn is_path_segment(value: &str) -> bool {
        value != "." && value != ".." && !value.is_empty()
            && value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'~' | b'-'))
    }

    fn slot_reference(part: &str) -> Option<&str> {
        let inner = part.strip_prefix("{{url.")?.strip_suffix("}}")?;
        let mut chars = inner.chars();
        match chars.next() {
            Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
            _ => return None,
        }
        if chars.all(|c| c.is_ascii_alphanumeric() || c == '_') {
            Some(inner)
        } else {
            None
        }
    }

    let url = cfg.url.as_deref().unwrap_or("");
    let slots = cfg.credential_template.as_deref().unwrap_or(&[]);
    let has_url_slot = slots.iter().any(|s| s.target == "url");
    if !has_url_slot && !url.contains("{{url.") {
        return Ok(());
    }

    fn invalid() -> anyhow::Error {
        anyhow!("URL credential template: slots must fill one host label or path segment of an http(s) URL")
    }
    let Some(rest) = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
    else {
        return Err(invalid());
    };
    let (authority, tail) = match rest.find(['/', '?', '#']) {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    if authority.contains('\\') {
        return Err(anyhow!(
            "URL credential template: slots cannot appear in userinfo or after a backslash"
        ));
    }

    fn check_component(
        slots: &[crate::models::server::CredentialSlot],
        part: &str,
        host: bool,
        referenced: &mut Vec<String>,
    ) -> Result<String> {
        let Some(name) = slot_reference(part) else {
            return Ok(part.to_string());
        };
        let slot = slots
            .iter()
            .find(|s| s.target == "url" && s.name == name)
            .ok_or_else(|| invalid())?;
        let allowed = slot.allowed.as_deref().unwrap_or(&[]);
        let ok = !allowed.is_empty()
            && allowed
                .iter()
                .all(|v| if host { is_host_label(v) } else { is_path_segment(v) });
        if !ok {
            return Err(anyhow!(
                "URL credential template: slot '{}' values must fill one host label or path segment",
                name
            ));
        }
        referenced.push(name.to_string());
        Ok("slot".to_string())
    }

    // userinfo（最后一个 `@` 之前）整体隔离：不拆分、不校验、原样保留。
    let (userinfo, host_port) = match authority.rfind('@') {
        Some(i) => (&authority[..=i], &authority[i + 1..]),
        None => ("", authority),
    };
    let (host, port) = match host_port.rfind(':') {
        Some(i) if host_port[i + 1..].bytes().all(|c| c.is_ascii_digit()) && i + 1 < host_port.len() => {
            (&host_port[..i], Some(&host_port[i..]))
        }
        _ => (host_port, None),
    };

    let mut referenced: Vec<String> = Vec::new();
    // host 按 `.` 分段，但 `{{...}}` 内部的 `.` 不分段。
    let mut host_parts: Vec<&str> = Vec::new();
    let mut depth = 0usize;
    let mut start = 0usize;
    for (i, c) in host.char_indices() {
        match c {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            '.' if depth == 0 => {
                host_parts.push(&host[start..i]);
                start = i + 1;
            }
            _ => {}
        }
    }
    host_parts.push(&host[start..]);
    let mut host_out: Vec<String> = Vec::with_capacity(host_parts.len());
    for part in host_parts {
        host_out.push(check_component(slots, part, true, &mut referenced)?);
    }

    let mut path_out: Vec<String> = Vec::new();
    let (path, query_fragment) = match tail.find(['?', '#']) {
        Some(i) => (&tail[..i], &tail[i..]),
        None => (tail, ""),
    };
    if path.starts_with('/') {
        for part in path.split('/').skip(1) {
            path_out.push(check_component(slots, part, false, &mut referenced)?);
        }
    }

    let replaced_path = if path.starts_with('/') {
        format!("/{}", path_out.join("/"))
    } else {
        String::new()
    };

    let replaced = format!(
        "{}{}{}{}{}{}",
        &url[..url.len() - rest.len()],
        userinfo,
        host_out.join("."),
        port.unwrap_or(""),
        replaced_path,
        query_fragment
    );
    if replaced.contains("{{url.") {
        return Err(anyhow!(
            "URL credential template: slots cannot appear in userinfo or outside host/path segments"
        ));
    }
    if slots
        .iter()
        .any(|s| s.target == "url" && !referenced.iter().any(|r| r == &s.name))
    {
        return Err(anyhow!(
            "URL credential template: every url slot must be referenced as a complete host label or path segment"
        ));
    }
    url::Url::parse(&replaced).map_err(|_| invalid())?;
    Ok(())
}

/// Upstream protocol negotiation mode (origin #1382 `resolveUpstreamProtocolMode`):
/// `auto` probes `server/discover` (2026 modern) before legacy initialize and is
/// only valid for streamable-http; `legacy` skips the modern probe. Returns the
/// effective mode — None means auto for streamable-http, legacy for everything else.
pub(crate) fn resolve_protocol_mode(cfg: &ServerConfig) -> Result<&'static str> {
    if let Some(mode) = cfg.protocol_negotiation.as_deref() {
        if mode != "auto" && mode != "legacy" {
            return Err(anyhow!("protocolNegotiation must be auto or legacy"));
        }
        if mode == "auto" && cfg.server_type != ServerType::StreamableHttp {
            return Err(anyhow!("protocolNegotiation auto requires streamable-http"));
        }
    }
    Ok(match cfg.protocol_negotiation.as_deref() {
        Some("legacy") => "legacy",
        _ if cfg.server_type == ServerType::StreamableHttp => "auto",
        _ => "legacy",
    })
}

fn validate_protocol_negotiation(cfg: &ServerConfig) -> Result<()> {
    resolve_protocol_mode(cfg).map(|_| ())
}

/// 上游 #1787 serverConfigPersistence 语义：仅 streamable-http 携带
/// proxySkills boolean，其他 type 丢弃（归一化为 None）。
fn normalize_proxy_skills(cfg: &mut ServerConfig) {
    if cfg.server_type != crate::models::server::ServerType::StreamableHttp {
        cfg.proxy_skills = None;
    }
}

/// servers 的 FTS 可搜索文本（P3：多字段单空格拼接）：name + description
fn server_fts_text(name: &str, description: Option<&str>, tags: Option<&[String]>) -> String {
    let mut text = match description {
        Some(d) if !d.is_empty() => format!("{name} {d}"),
        _ => name.to_string(),
    };
    if let Some(tags) = tags {
        for tag in tags {
            text.push(' ');
            text.push_str(tag);
        }
    }
    text
}

/// Serialize tags for the `tags` column (JSON array) after normalization.
/// Returns the normalized list so the FTS text stays consistent with the
/// persisted column (same normalization, single source of truth).
fn tags_normalized_json(cfg: &ServerConfig) -> Result<Option<Vec<String>>> {
    match &cfg.tags {
        None => Ok(None),
        Some(values) => match crate::models::server::normalize_tags(values) {
            Ok(tags) => Ok(tags),
            Err(e) => Err(anyhow!(e)),
        },
    }
}

/// Validate the optional metadata links (origin #1495 parity): both must be
/// absolute http(s) URLs within [`METADATA_URL_MAX_LENGTH`]. Purely
/// informational fields, but a bad value is rejected on write so the stored
/// row always round-trips cleanly.
fn validate_metadata_links(cfg: &ServerConfig) -> Result<()> {
    crate::models::server::normalize_metadata_url("repositoryUrl", cfg.repository_url.as_deref())
        .map_err(anyhow::Error::msg)?;
    crate::models::server::normalize_metadata_url(
        "documentationUrl",
        cfg.documentation_url.as_deref(),
    )
    .map_err(anyhow::Error::msg)?;
    Ok(())
}


/// 上游 #1663 `serverConfigPersistence.ts` graphql 归一化（桌面端口）：
/// - graphql 分支：trim 各字符串、operations 丢空条目（document|path 皆空→
///   丢弃；恰好其一由 graphql 读取侧报错，normalize 只裁空）、保留
///   url/headers/graphql、清 command/args/env/oauth/keep-alive/openapi、
///   顶层 passthrough_headers 置 None（graphql 用 graphql.passthroughHeaders）；
/// - 其他 type：graphql = None。
pub(crate) fn normalize_graphql(cfg: &mut ServerConfig) {
    if cfg.server_type == ServerType::Graphql {
        if let Some(g) = &mut cfg.graphql {
            g.schema = g.schema.as_ref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            g.schema_path = g.schema_path.as_ref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            g.root = g.root.as_ref().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            if let Some(ops) = &mut g.operations {
                ops.retain_mut(|op| {
                    op.document = op.document.as_ref().map(|d| d.trim().to_string()).filter(|d| !d.is_empty());
                    op.path = op.path.as_ref().map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
                    op.description = op.description.as_ref().map(|d| d.trim().to_string()).filter(|d| !d.is_empty());
                    op.document.is_some() || op.path.is_some()
                });
            }
        }
        cfg.command = None;
        cfg.args = None;
        cfg.env = None;
        cfg.oauth = None;
        cfg.enable_keep_alive = None;
        cfg.keep_alive_interval = None;
        cfg.openapi = None;
        cfg.passthrough_headers = None;
    } else {
        cfg.graphql = None;
    }
}

/// 上游 #2014 `serverConfigPersistence.normalizeRoute`（桌面端口）：trim
/// primary/defaultRoute/成员键值、丢空条目；type=route 时校验——primary 必填、
/// members 非空、键为可打印 ASCII（X-MCP-Route 头值）、primary 必须在 members
/// 中、defaultRoute 必须命中 members 键、成员不得引用自身或其他 route 服务器；
/// 清空 stdio/http 专属字段。非 route 类型：route = None。
pub(crate) async fn normalize_route_cfg(cfg: &mut ServerConfig) -> Result<()> {
    if cfg.server_type != ServerType::Route {
        cfg.route = None;
        return Ok(());
    }
    let route = match cfg.route.as_mut() {
        Some(r) => r,
        None => return Err(anyhow!("Route server requires route configuration")),
    };
    route.primary = route.primary.trim().to_string();
    if route.primary.is_empty() {
        return Err(anyhow!("Route server requires route.primary"));
    }
    route.default_route = route
        .default_route
        .as_ref()
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty());
    route.members.retain(|k, v| {
        !k.trim().is_empty() && !v.trim().is_empty()
    });
    route.members = route
        .members
        .iter()
        .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
        .collect();
    if route.members.is_empty() {
        return Err(anyhow!(
            "Route server requires at least one member in route.members"
        ));
    }
    // The key is sent in the X-MCP-Route header, so it has to survive as a header value.
    if let Some(bad) = route
        .members
        .keys()
        .find(|k| !k.bytes().all(|b| (0x20..=0x7e).contains(&b)))
    {
        return Err(anyhow!(
            "Route key '{bad}' must use printable ASCII characters only"
        ));
    }
    if !route.members.values().any(|v| v == &route.primary) {
        return Err(anyhow!(
            "Route primary server '{}' must be listed in route.members",
            route.primary
        ));
    }
    if let Some(d) = &route.default_route {
        if !route.members.contains_key(d) {
            return Err(anyhow!(
                "Route defaultRoute '{d}' must match a key in route.members"
            ));
        }
    }
    if route
        .members
        .values()
        .any(|v| v.eq_ignore_ascii_case(&cfg.name))
    {
        return Err(anyhow!(
            "Route member cannot reference the route server '{}' itself",
            cfg.name
        ));
    }
    // Members must exist and must not be other route servers (upstream
    // validateRouteServerReferences). Visibility gating is the caller's job
    // (data_scope at the command layer); existence + type here.
    let all = list_all().await?;
    for (synonym, target) in &route.members {
        match all.iter().find(|s| &s.name == target) {
            None => {
                return Err(anyhow!(
                    "Route member '{synonym}' references server '{target}' which is not found"
                ));
            }
            Some(existing) if existing.server_type == ServerType::Route => {
                return Err(anyhow!(
                    "Route member '{synonym}' cannot reference another route server '{target}'"
                ));
            }
            _ => {}
        }
    }
    // Route servers carry no connection fields of their own.
    cfg.url = None;
    cfg.command = None;
    cfg.args = None;
    cfg.env = None;
    cfg.headers = None;
    cfg.passthrough_headers = None;
    cfg.oauth = None;
    cfg.enable_keep_alive = None;
    cfg.keep_alive_interval = None;
    cfg.openapi = None;
    cfg.graphql = None;
    Ok(())
}

/// 上游 #2014 `renameRouteReferences`（桌面端口）：服务器改名后，把其他
/// route 服务器 members/primary 里的旧名改写为新名，并刷新其池内快照。
pub async fn rename_route_references(old_name: &str, new_name: &str) -> Result<()> {
    let all = list_all().await?;
    for cfg in &all {
        let Some(route) = &cfg.route else { continue };
        let touches_primary = route.primary == old_name;
        let touches_member = route.members.values().any(|v| v == old_name);
        if !touches_primary && !touches_member {
            continue;
        }
        let mut updated = route.clone();
        if touches_primary {
            updated.primary = new_name.to_string();
        }
        if touches_member {
            updated.members = updated
                .members
                .iter()
                .map(|(k, v)| {
                    (
                        k.clone(),
                        if v == old_name { new_name.to_string() } else { v.clone() },
                    )
                })
                .collect();
        }
        sqlx::query("UPDATE servers SET route=?, updated_at=datetime('now') WHERE name=?")
            .bind(serde_json::to_string(&updated)?)
            .bind(&cfg.name)
            .execute(db::pool())
            .await?;
        // Refresh the live snapshot so the route's projected tools follow.
        crate::services::route_server_service::refresh_route_entry(&cfg.name).await;
    }
    Ok(())
}

/// 上游 #1628：stdio 形配置判定（显式 stdio 类型、command/args、或无远程目标）。
pub fn is_stdio_shaped(cfg: &ServerConfig) -> bool {
    cfg.server_type == ServerType::Stdio
        || cfg.command.is_some()
        || cfg.args.as_ref().is_some_and(|a| !a.is_empty())
        || (cfg.url.is_none()
            && cfg
                .openapi
                .as_ref()
                .map(|o| o.url.is_none() && o.schema.is_none())
                .unwrap_or(true))
}

/// 上游 #1628：始终 admin 专属的配置项（per-user stdio 权限永不授予）。
pub fn has_admin_only_options(cfg: &ServerConfig) -> bool {
    cfg.passthrough_headers
        .as_ref()
        .is_some_and(|h| !h.is_empty())
        || cfg
            .openapi
            .as_ref()
            .is_some_and(|o| !o.passthrough_headers.is_empty())
        || cfg
            .oauth
            .as_ref()
            .is_some_and(|o| o.allow_insecure_token_endpoint == Some(true))
}

/// 上游 #1628：stdio 服务器的运行时资格——owner 仍持有 allow_stdio_install
/// （或 owner 是 admin）才可启动。权限撤销即时生效：失权后该服务器断开且
/// 不可再启动，直至重新授权。非 stdio / 未置位标记的配置恒合格。
pub async fn stdio_runtime_eligible(cfg: &ServerConfig) -> Result<()> {
    if cfg.server_type != ServerType::Stdio || !cfg.requires_stdio_owner_grant.unwrap_or(false) {
        return Ok(());
    }
    let owner = cfg.owner.as_deref().unwrap_or("admin");
    let eligible = match crate::services::user_service::find_by_username(owner).await? {
        Some(u) => u.role == crate::models::user::UserRole::Admin || u.allow_stdio_install,
        None => false,
    };
    if eligible {
        Ok(())
    } else {
        Err(anyhow!(
            "stdio server '{}' is blocked: owner '{}' no longer holds the stdio install permission",
            cfg.name,
            owner
        ))
    }
}

pub async fn create(cfg: &ServerConfig) -> Result<ServerConfig> {
    let mut cfg = cfg.clone();
    normalize_graphql(&mut cfg);
    normalize_route_cfg(&mut cfg).await?;
    // The name "RAG" is reserved for the builtin RAG server (see
    // rag::service::BUILTIN_SERVER_NAME). Reject custom servers using it so a
    // group referencing "RAG" always means the builtin, never a custom server.
    if cfg.name.eq_ignore_ascii_case(crate::rag::service::BUILTIN_SERVER_NAME) {
        return Err(anyhow!("server name '{}' is reserved for the builtin server", cfg.name));
    }
    validate_server_name(&cfg.name)?;
    // 大小写折叠唯一性：macOS/Windows 文件系统大小写不敏感，`Web` 与 `web`
    // 的缓存/提取目录互删（重装 remove_dir_all 删掉对方目录），运行时跑错
    // bundle。DB 内名字原样比较拦不住这种碰撞。
    {
        let dup = list_all().await?.into_iter().any(|s| {
            s.name.eq_ignore_ascii_case(&cfg.name) && s.name != cfg.name
        });
        if dup {
            return Err(anyhow!(
                "server name '{}' collides with an existing server differing only by letter case",
                cfg.name
            ));
        }
    }
    validate_combination(&cfg)?;
    validate_credential_slot_prefixes(&cfg)?;
    validate_credential_url_template(&cfg)?;
    validate_protocol_negotiation(&cfg)?;
    normalize_proxy_skills(&mut cfg);
    validate_metadata_links(&cfg)?;
    let id = Uuid::new_v4().to_string();
    let args = cfg.args.as_ref().map(serde_json::to_string).transpose()?;
    let env = cfg.env.as_ref().map(serde_json::to_string).transpose()?;
    let headers = cfg.headers.as_ref().map(serde_json::to_string).transpose()?;
    let options = cfg.options.as_ref().map(serde_json::to_string).transpose()?;
    let openapi = cfg.openapi.as_ref().map(serde_json::to_string).transpose()?;
    let graphql = cfg.graphql.as_ref().map(serde_json::to_string).transpose()?;
    let route = cfg.route.as_ref().map(serde_json::to_string).transpose()?;
    let proxy = cfg.proxy.as_ref().map(serde_json::to_string).transpose()?;
    let enable_keep_alive = cfg.enable_keep_alive.map(|b| b as i64);
    let keep_alive_interval = cfg.keep_alive_interval.map(|v| v as i64);
    let passthrough_headers = cfg
        .passthrough_headers
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let oauth = oauth_persist_json(&cfg)?;
    let tags = tags_normalized_json(&cfg)?;
    let tags_json = tags.as_ref().map(|t| serde_json::to_string(t)).transpose()?;
    let server_type = encode_server_type(&cfg.server_type);
    let enabled = cfg.enabled as i64;
    let per_session_client = cfg.per_session_client.unwrap_or(false) as i64;
    let start_on_demand = cfg.start_on_demand.unwrap_or(false) as i64;
    let idle_timeout_ms = cfg.idle_timeout_ms.unwrap_or(0) as i64;
    // 归属字段（多用户体系）：owner 由命令层注入当前用户；visibility 缺省
    // private（上游对齐）；分享列表序列化为 JSON。
    let owner = cfg.owner.clone().unwrap_or_else(|| "admin".to_string());
    let visibility = if cfg.visibility.is_empty() { "private".to_string() } else { cfg.visibility.clone() };
    let shared_users_json = cfg.shared_with_users.as_ref().map(serde_json::to_string).transpose()?;
    let shared_groups_json = cfg.shared_with_user_groups.as_ref().map(serde_json::to_string).transpose()?;

    let fts_text = server_fts_text(&cfg.name, cfg.description.as_deref(), tags.as_deref());

    let mut tx = db::pool().begin().await?;
    sqlx::query(
        "INSERT INTO servers (id, name, server_type, description, command, args, env, url, headers, options, openapi, graphql, route, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, proxy_skills, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&cfg.name)
    .bind(server_type)
    .bind(&cfg.description)
    .bind(&cfg.command)
    .bind(&args)
    .bind(&env)
    .bind(&cfg.url)
    .bind(&headers)
    .bind(&options)
    .bind(&openapi)
    .bind(&graphql)
    .bind(&route)
    .bind(per_session_client)
    .bind(start_on_demand)
    .bind(idle_timeout_ms)
    .bind(&proxy)
    .bind(enable_keep_alive)
    .bind(keep_alive_interval)
    .bind(&cfg.protocol_negotiation)
    .bind(cfg.proxy_skills.map(|b| b as i64))
    .bind(&passthrough_headers)
    .bind(&oauth)
    .bind(&tags_json)
    .bind(&cfg.repository_url)
    .bind(&cfg.documentation_url)
    .bind(enabled)
    .bind(&owner)
    .bind(&visibility)
    .bind(shared_users_json.as_deref().unwrap_or("[]"))
    .bind(shared_groups_json.as_deref().unwrap_or("[]"))
    .bind(cfg.requires_stdio_owner_grant.unwrap_or(false) as i64)
    .bind(cfg.visible_values.as_ref().map(serde_json::to_string).transpose()?)
    .bind(cfg.credential_template.as_ref().map(serde_json::to_string).transpose()?)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        let msg = e.to_string();
        if msg.contains("UNIQUE constraint failed") {
            anyhow!("A server with the name '{}' already exists", cfg.name)
        } else {
            anyhow!(msg)
        }
    })?;

    // FTS 同步（§4.3 铁律：同事务）
    crate::services::fts_service::sync_upsert_tx(
        &mut tx,
        crate::services::fts_service::FtsTable::Servers,
        &cfg.name,
        &fts_text,
    )
    .await?;
    tx.commit().await?;

    let out = get_by_name(&cfg.name).await?.ok_or_else(|| anyhow!("Insert failed"));
    crate::services::subscription_hub::notify_tools_list_changed().await;
    // Prompts/resources exposure changes with server create/rename/delete/toggle
    // too — without the trio fan-out connected clients cache stale lists (R119).
    crate::services::subscription_hub::notify_prompts_list_changed().await;
    crate::services::subscription_hub::notify_resources_list_changed().await;
    out
}

pub async fn update(name: &str, cfg: &ServerConfig) -> Result<ServerConfig> {
    let mut cfg = cfg.clone();
    normalize_graphql(&mut cfg);
    normalize_route_cfg(&mut cfg).await?;
    // Reject renaming TO the reserved builtin name (renaming FROM it is moot -
    // the builtin has no DB row to update).
    if cfg.name.eq_ignore_ascii_case(crate::rag::service::BUILTIN_SERVER_NAME) {
        return Err(anyhow!("server name '{}' is reserved for the builtin server", cfg.name));
    }
    validate_server_name(&cfg.name)?;
    // 大小写折叠唯一性（排除自身）：见 create 同注释。
    {
        let dup = list_all().await?.into_iter().any(|s| {
            s.name.eq_ignore_ascii_case(&cfg.name) && s.name != cfg.name
        });
        if dup {
            return Err(anyhow!(
                "server name '{}' collides with an existing server differing only by letter case",
                cfg.name
            ));
        }
    }
    validate_combination(&cfg)?;
    validate_credential_slot_prefixes(&cfg)?;
    validate_credential_url_template(&cfg)?;
    validate_protocol_negotiation(&cfg)?;
    normalize_proxy_skills(&mut cfg);
    validate_metadata_links(&cfg)?;
    let args = cfg.args.as_ref().map(serde_json::to_string).transpose()?;
    let env = cfg.env.as_ref().map(serde_json::to_string).transpose()?;
    let headers = cfg.headers.as_ref().map(serde_json::to_string).transpose()?;
    let options = cfg.options.as_ref().map(serde_json::to_string).transpose()?;
    let openapi = cfg.openapi.as_ref().map(serde_json::to_string).transpose()?;
    let graphql = cfg.graphql.as_ref().map(serde_json::to_string).transpose()?;
    let route = cfg.route.as_ref().map(serde_json::to_string).transpose()?;
    let proxy = cfg.proxy.as_ref().map(serde_json::to_string).transpose()?;
    let enable_keep_alive = cfg.enable_keep_alive.map(|b| b as i64);
    let keep_alive_interval = cfg.keep_alive_interval.map(|v| v as i64);
    let passthrough_headers = cfg
        .passthrough_headers
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let oauth = oauth_persist_json(&cfg)?;
    let tags = tags_normalized_json(&cfg)?;
    let tags_json = tags.as_ref().map(|t| serde_json::to_string(t)).transpose()?;
    let server_type = encode_server_type(&cfg.server_type);
    let enabled = cfg.enabled as i64;
    let per_session_client = cfg.per_session_client.unwrap_or(false) as i64;
    let start_on_demand = cfg.start_on_demand.unwrap_or(false) as i64;
    let idle_timeout_ms = cfg.idle_timeout_ms.unwrap_or(0) as i64;

    let fts_text = server_fts_text(&cfg.name, cfg.description.as_deref(), tags.as_deref());

    // R27: connect-lock keys to forget after commit (rename path).
    let mut forget_after_commit: Vec<String> = Vec::new();

    let mut tx = db::pool().begin().await?;
    let result = sqlx::query(
        "UPDATE servers SET name=?, server_type=?, description=?, command=?, args=?, env=?, url=?,
         headers=?, options=?, openapi=?, graphql=?, route=?, per_session_client=?, start_on_demand=?, idle_timeout_ms=?, proxy=?, enable_keep_alive=?, keep_alive_interval=?, protocol_negotiation=?, proxy_skills=?, passthrough_headers=?, oauth=?, tags=?, repositoryUrl=?, documentationUrl=?, enabled=?, owner=?, visibility=?, shared_with_users=?, shared_with_user_groups=?, requires_stdio_owner_grant=?, visible_values=?, credential_template=?, updated_at=datetime('now') WHERE name=?",
    )
    .bind(&cfg.name)
    .bind(server_type)
    .bind(&cfg.description)
    .bind(&cfg.command)
    .bind(&args)
    .bind(&env)
    .bind(&cfg.url)
    .bind(&headers)
    .bind(&options)
    .bind(&openapi)
    .bind(&graphql)
    .bind(&route)
    .bind(per_session_client)
    .bind(start_on_demand)
    .bind(idle_timeout_ms)
    .bind(&proxy)
    .bind(enable_keep_alive)
    .bind(keep_alive_interval)
    .bind(&cfg.protocol_negotiation)
    .bind(cfg.proxy_skills.map(|b| b as i64))
    .bind(&passthrough_headers)
    .bind(&oauth)
    .bind(&tags_json)
    .bind(&cfg.repository_url)
    .bind(&cfg.documentation_url)
    .bind(enabled)
    .bind(cfg.owner.clone().unwrap_or_else(|| "admin".to_string()))
    .bind(if cfg.visibility.is_empty() { "private".to_string() } else { cfg.visibility.clone() })
    .bind(cfg.shared_with_users.as_ref().map(serde_json::to_string).transpose()?.as_deref().unwrap_or("[]"))
    .bind(cfg.shared_with_user_groups.as_ref().map(serde_json::to_string).transpose()?.as_deref().unwrap_or("[]"))
    .bind(cfg.requires_stdio_owner_grant.unwrap_or(false) as i64)
    .bind(cfg.visible_values.as_ref().map(serde_json::to_string).transpose()?)
    .bind(cfg.credential_template.as_ref().map(serde_json::to_string).transpose()?)
    .bind(name)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        // Rename onto an existing server name hits the UNIQUE index — surface
        // the same friendly message `create` uses instead of raw SQL text.
        if e.to_string().contains("UNIQUE constraint failed") {
            anyhow!("Server name '{}' is already in use", cfg.name)
        } else {
            anyhow!(e.to_string())
        }
    })?;

    if result.rows_affected() == 0 {
        return Err(anyhow!("Server '{}' not found", name));
    }

    // FTS 同步（§4.3 铁律：同事务）。改名 = 删旧 ref_id 行 + 插新 ref_id 行（P5）
    if name != cfg.name {
        crate::services::fts_service::sync_delete_tx(
            &mut tx,
            crate::services::fts_service::FtsTable::Servers,
            name,
        )
        .await?;
        // Groups store members by server NAME — a rename must rewrite the
        // member lists in the same transaction or every referencing group is
        // left with a dangling member (tools silently missing from /mcp/{group}).
        cascade_groups_rename_tx(&mut tx, name, &cfg.name).await?;
        // Bearer keys scope by server NAME too — a rename must rewrite
        // `allowed_servers` or every key scoped to the old name silently loses
        // access to the server.
        cascade_bearer_keys_rename_tx(&mut tx, name, &cfg.name).await?;
        // Per-tool enabled/description overrides are keyed by server NAME — a
        // rename must rewrite `server_tool_config.server_name` or previously
        // disabled tools silently become callable again on the renamed server.
        sqlx::query("UPDATE server_tool_config SET server_name=? WHERE server_name=?")
            .bind(&cfg.name)
            .bind(name)
            .execute(&mut *tx)
            .await?;
        // Last-known tool snapshots are keyed by server NAME — rewrite the key
        // or the renamed server loses its restored sleeping tools (#1384).
        crate::services::capability_snapshot_service::rename_snapshot_tx(&mut tx, name, &cfg.name)
            .await?;
        // R49: oauth_upstream_tokens is name-keyed too — carry the row to the
        // new name (same server, same upstream) or it becomes a permanent
        // orphan holding a refresh token.
        sqlx::query("UPDATE oauth_upstream_tokens SET server_name=? WHERE server_name=?")
            .bind(&cfg.name)
            .bind(name)
            .execute(&mut *tx)
            .await?;
        // 个人凭据绑定（credential_bindings）按 server NAME 存储——改名不迁移
        // 则所有用户的绑定指向旧名，连接注入静默失效（resolve_credential_slots
        // 只报 "not bound — skipped"）。
        sqlx::query("UPDATE credential_bindings SET server_name=? WHERE server_name=?")
            .bind(&cfg.name)
            .bind(name)
            .execute(&mut *tx)
            .await?;
        // Drop the old name's connect-lock entry (renamed → old key orphaned).
        // R27: called synchronously AFTER commit — a detached spawn gave no
        // ordering guarantee vs the transaction (and raced a recovery pass
        // reading the old name, re-minting an orphan lock entry).
        let old_name = name.to_string();
        forget_after_commit.push(old_name);
    }
    crate::services::fts_service::sync_upsert_tx(
        &mut tx,
        crate::services::fts_service::FtsTable::Servers,
        &cfg.name,
        &fts_text,
    )
    .await?;
    tx.commit().await?;

    for old_name in forget_after_commit {
        crate::mcp::pool::forget_connect_lock(&old_name).await;
    }

    // Upstream #2014 renameRouteReferences: route servers referencing the
    // renamed server (as primary or member) must follow, and their pool
    // snapshots re-project. Runs after commit (reads fresh rows).
    if name != cfg.name {
        if let Err(e) = rename_route_references(name, &cfg.name).await {
            log::warn!("[servers] rename_route_references({} -> {}) failed: {}", name, cfg.name, e);
        }
    }

    let out = get_by_name(&cfg.name).await?.ok_or_else(|| anyhow!("Server not found after update"));
    // A3: command/env/args changes reconnect (tool set may change);
    // description-only edits are rare enough that a spurious notification is
    // harmless — keep the notification unconditional for simplicity.
    crate::services::subscription_hub::notify_tools_list_changed().await;
    // Prompts/resources exposure changes with server create/rename/delete/toggle
    // too — without the trio fan-out connected clients cache stale lists (R119).
    crate::services::subscription_hub::notify_prompts_list_changed().await;
    crate::services::subscription_hub::notify_resources_list_changed().await;
    out
}

pub async fn delete(name: &str) -> Result<()> {
    let mut tx = db::pool().begin().await?;
    sqlx::query("DELETE FROM servers WHERE name = ?")
        .bind(name)
        .execute(&mut *tx)
        .await?;
    crate::services::fts_service::sync_delete_tx(
        &mut tx,
        crate::services::fts_service::FtsTable::Servers,
        name,
    )
    .await?;
    // Groups store members by server NAME — drop the deleted server from all
    // member lists in the same transaction (dangling members otherwise
    // silently resolve to nothing on the /mcp/{group} endpoint).
    cascade_groups_remove_tx(&mut tx, name).await?;
    // Bearer keys + per-tool config are keyed by server NAME — drop stale
    // references in the same transaction (stale allowed_servers entries would
    // keep granting access to a dead name; stale tool-config rows would
    // silently resurrect disabled state if the name is ever reused).
    sqlx::query("DELETE FROM server_tool_config WHERE server_name=?")
        .bind(name)
        .execute(&mut *tx)
        .await?;
    cascade_bearer_keys_remove_tx(&mut tx, name).await?;
    // Last-known tool snapshots are keyed by server NAME — drop the row or a
    // recreated server with the same name would resurrect stale tools (#1384).
    crate::services::capability_snapshot_service::delete_snapshot_tx(&mut tx, name).await?;
    // R49: upstream OAuth tokens are name-keyed as well — a recreated server
    // with the same name (pointing at a DIFFERENT upstream) must not inherit
    // the old upstream's access/refresh token (credential cross-host leak).
    sqlx::query("DELETE FROM oauth_upstream_tokens WHERE server_name=?")
        .bind(name)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    // R44: reclaim on-disk artifacts keyed by server NAME — the MCPB extract
    // dir (uploads/mcpb/server-{name}) and the per-server npm/uv cache dirs.
    // Previously only DB rows were cascaded, so install/uninstall cycles
    // accumulated server code + caches on disk forever. Best-effort: a
    // cleanup failure must not fail the delete (warn only). Name is
    // validated (no separators/'..'), so the joins are safe.
    if validate_server_name(name).is_ok() {
        let mcpb_dir = crate::services::runtime_env::app_data_dir("uploads/mcpb")
            .map(|p| p.join(format!("server-{name}")));
        let cache_names = [
            format!("npm-cache-{name}"),
            format!("uv-cache-{name}"),
            format!("uv-tools-{name}"),
        ];
        let cache_dirs = cache_names
            .iter()
            .filter_map(|c| crate::services::runtime_env::app_local_dir(c).map(PathBuf::from));
        for dir in mcpb_dir.into_iter().chain(cache_dirs) {
            if dir.exists() {
                if let Err(e) = std::fs::remove_dir_all(&dir) {
                    log::warn!("[delete] failed to remove {}: {e}", dir.display());
                }
            }
        }
    }

    // Connect-lock entry is keyed by NAME and never contended again — drop it
    // or the map grows without bound over a long session (rename/delete).
    crate::mcp::pool::forget_connect_lock(name).await;
    crate::services::subscription_hub::notify_tools_list_changed().await;
    // Prompts/resources exposure changes with server create/rename/delete/toggle
    // too — without the trio fan-out connected clients cache stale lists (R119).
    crate::services::subscription_hub::notify_prompts_list_changed().await;
    crate::services::subscription_hub::notify_resources_list_changed().await;
    Ok(())
}

/// Rewrite every group's `servers` member list, replacing `old_name` with
/// `new_name` (server rename). Must run inside the caller's transaction.
/// Member name of a group `servers[]` entry: legacy plain string or the
/// object form `{name, ...}`.
fn group_member_name(m: &serde_json::Value) -> Option<&str> {
    match m {
        serde_json::Value::String(s) => Some(s.as_str()),
        v => v.get("name").and_then(|n| n.as_str()),
    }
}

async fn cascade_groups_rename_tx(
    tx: &mut sqlx::SqliteConnection,
    old_name: &str,
    new_name: &str,
) -> Result<()> {
    let rows = sqlx::query("SELECT id, servers FROM groups")
        .fetch_all(&mut *tx)
        .await?;
    for row in rows {
        let id: String = row.try_get("id")?;
        let servers_str: String = row.try_get("servers")?;
        let members: Vec<serde_json::Value> = serde_json::from_str(&servers_str).unwrap_or_default();
        // Members may be plain strings (legacy) or objects {name, tools?, pinnedTools?...}.

        let has_old = members.iter().any(|m| group_member_name(m) == Some(old_name));
        if !has_old {
            continue;
        }
        let rewritten: Vec<serde_json::Value> = members
            .into_iter()
            .map(|m| {
                if m.as_str() == Some(old_name) {
                    serde_json::Value::String(new_name.to_string())
                } else if m.get("name").and_then(|v| v.as_str()) == Some(old_name) {
                    // Object member: rewrite only `name`, keep alias/tools/pinnedTools.
                    let mut obj = m;
                    if let Some(map) = obj.as_object_mut() {
                        map.insert("name".into(), serde_json::Value::String(new_name.to_string()));
                    }
                    obj
                } else {
                    m
                }
            })
            .collect();
        sqlx::query("UPDATE groups SET servers=? WHERE id=?")
            .bind(serde_json::to_string(&rewritten).unwrap_or_else(|_| "[]".into()))
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}

/// Remove `name` from every group's `servers` member list (server delete).
/// Must run inside the caller's transaction.
async fn cascade_groups_remove_tx(tx: &mut sqlx::SqliteConnection, name: &str) -> Result<()> {
    let rows = sqlx::query("SELECT id, servers FROM groups")
        .fetch_all(&mut *tx)
        .await?;
    for row in rows {
        let id: String = row.try_get("id")?;
        let servers_str: String = row.try_get("servers")?;
        let members: Vec<serde_json::Value> = serde_json::from_str(&servers_str).unwrap_or_default();
        // Members may be plain strings (legacy) or objects {name, ...}.

        let has_old = members.iter().any(|m| group_member_name(m) == Some(name));
        if !has_old {
            continue;
        }
        let rewritten: Vec<serde_json::Value> = members
            .into_iter()
            .filter(|m| group_member_name(m) != Some(name))
            .collect();
        sqlx::query("UPDATE groups SET servers=? WHERE id=?")
            .bind(serde_json::to_string(&rewritten).unwrap_or_else(|_| "[]".into()))
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}

/// Rewrite every bearer key's `allowed_servers` AND `excluded_servers`
/// (#1413: exclude keys reference servers by name too), replacing `old_name`
/// with `new_name` (server rename). Must run inside the caller's transaction.
async fn cascade_bearer_keys_rename_tx(
    tx: &mut sqlx::SqliteConnection,
    old_name: &str,
    new_name: &str,
) -> Result<()> {
    let rows = sqlx::query("SELECT id, allowed_servers, excluded_servers FROM bearer_keys")
        .fetch_all(&mut *tx)
        .await?;
    for row in rows {
        let id: String = row.try_get("id")?;
        let mut changed = false;
        let mut new_allowed: Option<String> = None;
        let mut new_excluded: Option<String> = None;
        for (col, store) in [
            ("allowed_servers", &mut new_allowed),
            ("excluded_servers", &mut new_excluded),
        ] {
            let servers_str: String = row.try_get(col)?;
            let mut servers: Vec<String> = serde_json::from_str(&servers_str).unwrap_or_default();
            if !servers.iter().any(|s| s == old_name) {
                continue;
            }
            for s in servers.iter_mut() {
                if s == old_name {
                    *s = new_name.to_string();
                }
            }
            *store = Some(serde_json::to_string(&servers).unwrap_or_else(|_| "[]".into()));
            changed = true;
        }
        if !changed {
            continue;
        }
        sqlx::query(
            "UPDATE bearer_keys SET allowed_servers=COALESCE(?, allowed_servers), \
             excluded_servers=COALESCE(?, excluded_servers) WHERE id=?",
        )
        .bind(&new_allowed)
        .bind(&new_excluded)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

/// Remove `name` from every bearer key's `allowed_servers` AND
/// `excluded_servers` (#1413) — a deleted server must neither stay allowed
/// nor keep a stale exclusion reference. Must run inside the caller's
/// transaction.
async fn cascade_bearer_keys_remove_tx(
    tx: &mut sqlx::SqliteConnection,
    name: &str,
) -> Result<()> {
    let rows = sqlx::query("SELECT id, allowed_servers, excluded_servers FROM bearer_keys")
        .fetch_all(&mut *tx)
        .await?;
    for row in rows {
        let id: String = row.try_get("id")?;
        let mut changed = false;
        let mut new_allowed: Option<String> = None;
        let mut new_excluded: Option<String> = None;
        for (col, store) in [
            ("allowed_servers", &mut new_allowed),
            ("excluded_servers", &mut new_excluded),
        ] {
            let servers_str: String = row.try_get(col)?;
            let servers: Vec<String> = serde_json::from_str(&servers_str).unwrap_or_default();
            if !servers.iter().any(|s| s == name) {
                continue;
            }
            let filtered: Vec<String> = servers.into_iter().filter(|s| s != name).collect();
            *store = Some(serde_json::to_string(&filtered).unwrap_or_else(|_| "[]".into()));
            changed = true;
        }
        if !changed {
            continue;
        }
        sqlx::query(
            "UPDATE bearer_keys SET allowed_servers=COALESCE(?, allowed_servers), \
             excluded_servers=COALESCE(?, excluded_servers) WHERE id=?",
        )
        .bind(&new_allowed)
        .bind(&new_excluded)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

pub async fn toggle_enabled(name: &str) -> Result<ServerConfig> {
    let updated = sqlx::query(
        "UPDATE servers SET enabled = CASE WHEN enabled=1 THEN 0 ELSE 1 END, updated_at=datetime('now') WHERE name=?",
    )
    .bind(name)
    .execute(db::pool())
    .await?
    .rows_affected()
        > 0;
    let cfg = get_by_name(name)
        .await?
        .ok_or_else(|| anyhow!("Server '{}' not found", name));
    // Enable/disable changes the exposed tool set (tools are filtered by
    // `enabled` on HTTP endpoints) — subscribed MCP clients must be told to
    // re-fetch tools/list. Every other tool-set-changing path (create/update/
    // delete/tool-config) notifies; this path was the only omission.
    if updated {
        crate::services::subscription_hub::notify_tools_list_changed().await;
    // Prompts/resources exposure changes with server create/rename/delete/toggle
    // too — without the trio fan-out connected clients cache stale lists (R119).
    crate::services::subscription_hub::notify_prompts_list_changed().await;
    crate::services::subscription_hub::notify_resources_list_changed().await;
    }
    cfg
}

// ---------------------------------------------------------------------------
// Row mapper (shared by all SELECT queries)
// ---------------------------------------------------------------------------
/// Serialize the oauth config for persistence with secret fields enveloped
/// (#1956 等价：clientSecret/accessToken/refreshToken at-rest 加密)。
fn oauth_persist_json(cfg: &ServerConfig) -> Result<Option<String>> {
    match cfg.oauth.as_ref() {
        None => Ok(None),
        Some(o) => {
            let enc = crate::services::secret_encryption::encrypt_oauth_config(o)
                .map_err(|e| {
                    log::error!("[servers] oauth secret encrypt failed, refusing plaintext persist: {e}");
                    anyhow!("oauth secret encrypt failed: {e}")
                })?;
            serde_json::to_string(&enc).map(Some).map_err(Into::into)
        }
    }
}

/// R49: lenient JSON column read (tags/metadata-url parity) — one corrupted
/// column must not fail the whole row (and through `list_all`'s collect, the
/// entire server list). Parse failure logs a warning and yields None.
fn lenient_json_col<T: serde::de::DeserializeOwned>(
    r: &sqlx::sqlite::SqliteRow,
    col: &'static str,
) -> Option<T> {
    let raw: Option<String> = match r.try_get(col) {
        Ok(v) => v,
        Err(e) => {
            log::warn!("[servers] failed to read {} column ({}), treated as unset", col, e);
            return None;
        }
    };
    match raw.as_deref().map(serde_json::from_str::<T>) {
        Some(Ok(v)) => Some(v),
        Some(Err(e)) => {
            let name = r.try_get::<String, _>("name").unwrap_or_default();
            log::warn!(
                "[servers] invalid {} column for server \"{}\" ({}), treated as unset",
                col,
                name,
                e
            );
            None
        }
        None => None,
    }
}

fn map_row(r: sqlx::sqlite::SqliteRow) -> Result<ServerConfig> {
    let args: Option<Vec<String>> = lenient_json_col(&r, "args");
    let env: Option<HashMap<String, String>> = lenient_json_col(&r, "env");
    let headers: Option<HashMap<String, String>> = lenient_json_col(&r, "headers");
    let options: Option<ServerOptions> = lenient_json_col(&r, "options");
    let openapi: Option<OpenApiConfig> = lenient_json_col(&r, "openapi");
    let graphql: Option<crate::models::server::GraphqlConfig> = lenient_json_col(&r, "graphql");
    let route: Option<crate::models::server::RouteConfig> = lenient_json_col(&r, "route");
    let proxy: Option<ProxychainsConfig> = lenient_json_col(&r, "proxy");
    let enable_keep_alive = r
        .try_get::<Option<i64>, _>("enable_keep_alive")?
        .map(|v| v != 0);
    let keep_alive_interval = r
        .try_get::<Option<i64>, _>("keep_alive_interval")?
        .map(|v| v as u64);
    let protocol_negotiation = r.try_get::<Option<String>, _>("protocol_negotiation")?;
    let proxy_skills = r.try_get::<Option<i64>, _>("proxy_skills")?.map(|v| v != 0);
    let passthrough_headers: Option<Vec<String>> = lenient_json_col(&r, "passthrough_headers");
    let mut oauth: Option<crate::models::server::ServerOauthConfig> = lenient_json_col(&r, "oauth");
    if let Some(o) = oauth.as_mut() {
        // #1956 等价：信封字段解密（旧明文行原样通过），失败字段丢弃并告警。
        crate::services::secret_encryption::decrypt_oauth_config_in_place(o);
    }
    // Defensive read (origin readStoredServerTags parity): one row of bad
    // JSON must not make every server vanish from all lists.
    let tags: Option<Vec<String>> = r
        .try_get::<Option<String>, _>("tags")?
        .as_deref()
        .map(serde_json::from_str)
        .transpose()
        .map_err(|e| {
            log::warn!("[servers] invalid tags column value ({}), treated as untagged", e);
        })
        .ok()
        .flatten();
    // Lenient metadata-link reads (origin readStoredMetadataUrl parity): one
    // hand-edited bad URL must not make the server unreadable — drop the
    // field with a warning instead of failing the row.
    let read_metadata_url = |field: &'static str| -> Option<String> {
        match r.try_get::<Option<String>, _>(field) {
            Ok(value) => match crate::models::server::normalize_metadata_url(field, value.as_deref()) {
                Ok(normalized) => normalized,
                Err(e) => {
                    log::warn!("[servers] ignoring invalid {} for server \"{}\": {}", field, r.try_get::<String, _>("name").unwrap_or_default(), e);
                    None
                }
            },
            Err(e) => {
                log::warn!("[servers] failed to read {} column ({}), treated as unset", field, e);
                None
            }
        }
    };
    let repository_url = read_metadata_url("repositoryUrl");
    let documentation_url = read_metadata_url("documentationUrl");
    Ok(ServerConfig {
        id: r.try_get("id")?,
        name: r.try_get("name")?,
        server_type: decode_server_type(r.try_get::<&str, _>("server_type")?),
        description: r.try_get("description")?,
        command: r.try_get("command")?,
        args,
        env,
        url: r.try_get("url")?,
        headers,
        options,
        openapi,
        graphql,
        route,
        proxy,
        enable_keep_alive,
        keep_alive_interval,
        protocol_negotiation,
        proxy_skills,
        passthrough_headers,
        oauth,
        tags,
        repository_url,
        documentation_url,
        per_session_client: Some(r.try_get::<i64, _>("per_session_client")? != 0),
        start_on_demand: Some(r.try_get::<i64, _>("start_on_demand")? != 0),
        idle_timeout_ms: {
            let ms = r.try_get::<i64, _>("idle_timeout_ms")?;
            if ms > 0 { Some(ms as u64) } else { None }
        },
        enabled: r.try_get::<i64, _>("enabled")? != 0,
        owner: r.try_get::<Option<String>, _>("owner").unwrap_or(None),
        visibility: r
            .try_get::<Option<String>, _>("visibility")
            .unwrap_or(None)
            .unwrap_or_else(|| "public".to_string()),
        shared_with_users: lenient_json_col(&r, "shared_with_users"),
        shared_with_user_groups: lenient_json_col(&r, "shared_with_user_groups"),
        requires_stdio_owner_grant: r
            .try_get::<Option<i64>, _>("requires_stdio_owner_grant")
            .ok()
            .flatten()
            .map(|v| v != 0),
        visible_values: r
            .try_get::<Option<String>, _>("visible_values")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str(&v).ok()),
        credential_template: r
            .try_get::<Option<String>, _>("credential_template")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str(&v).ok()),
        retain_values: None,
        remove_values: None,
        expected_visible_values: None,
        hidden_values: None,
    })
}

#[cfg(test)]
mod protocol_negotiation_tests {
    use super::*;

    fn cfg(server_type: ServerType, mode: Option<&str>) -> ServerConfig {
        ServerConfig {
            graphql: None,
            route: None,
            proxy_skills: None,
            id: String::new(),
            name: "t".into(),
            server_type,
            description: None,
            command: None,
            args: None,
            env: None,
            url: Some("http://localhost:1".into()),
            headers: None,
            options: None,
            openapi: None,
            proxy: None,
            enable_keep_alive: None,
            keep_alive_interval: None,
            protocol_negotiation: mode.map(|s| s.to_string()),
            passthrough_headers: None,
            oauth: None,
            tags: None,
            repository_url: None,
            documentation_url: None,
            per_session_client: None,
            start_on_demand: None,
            idle_timeout_ms: None,
            enabled: true,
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
        credential_template: None,
        }
    }

    #[test]
    fn streamable_http_defaults_to_auto() {
        assert_eq!(resolve_protocol_mode(&cfg(ServerType::StreamableHttp, None)).unwrap(), "auto");
    }

    #[test]
    fn non_http_transports_are_always_legacy() {
        for t in [ServerType::Stdio, ServerType::Sse, ServerType::Openapi] {
            assert_eq!(resolve_protocol_mode(&cfg(t.clone(), None)).unwrap(), "legacy");
            assert!(
                resolve_protocol_mode(&cfg(t.clone(), Some("auto"))).is_err(),
                "auto must be rejected for non-streamable-http"
            );
            assert_eq!(resolve_protocol_mode(&cfg(t, Some("legacy"))).unwrap(), "legacy");
        }
    }

    #[test]
    fn explicit_modes_on_streamable_http() {
        assert_eq!(
            resolve_protocol_mode(&cfg(ServerType::StreamableHttp, Some("auto"))).unwrap(),
            "auto"
        );
        assert_eq!(
            resolve_protocol_mode(&cfg(ServerType::StreamableHttp, Some("legacy"))).unwrap(),
            "legacy"
        );
    }

    #[test]
    fn invalid_values_rejected() {
        assert!(resolve_protocol_mode(&cfg(ServerType::StreamableHttp, Some("modern"))).is_err());
        assert!(resolve_protocol_mode(&cfg(ServerType::Stdio, Some(""))).is_err());
    }

    /// 上游 #1896：URL 槽位模板保存期校验（userinfo 隔离 + 反斜杠拒 +
    /// 独立段要求），照上游 credentialTemplate.test.ts 5 条 it.each 向量。
    mod credential_url_template_tests {
        use super::*;

        fn url_cfg(url: &str) -> ServerConfig {
            let mut c = cfg(ServerType::StreamableHttp, None);
            c.url = Some(url.to_string());
            c.credential_template = Some(vec![crate::models::server::CredentialSlot {
                target: "url".into(),
                name: "region".into(),
                label: None,
                prefix: None,
                allowed: Some(vec!["us".into()]),
            }]);
            c
        }

        #[test]
        fn smuggled_vectors_are_rejected() {
            for url in [
                "https://{{url.region}}.user@example.com/mcp",
                "https://user.{{url.region}}.pass@example.com/mcp",
                "https://a.{{url.region}}@example.com/mcp",
                "https://evil.com\\a.{{url.region}}.b/mcp",
                "https://{{url.region}}.example.com\\path/mcp",
            ] {
                assert!(
                    validate_credential_url_template(&url_cfg(url)).is_err(),
                    "must reject: {url}"
                );
            }
        }

        #[test]
        fn legitimate_templates_pass() {
            for url in [
                "https://{{url.region}}.example.com/mcp",
                "https://example.com/{{url.region}}/mcp",
            ] {
                assert!(
                    validate_credential_url_template(&url_cfg(url)).is_ok(),
                    "must accept: {url}"
                );
            }
        }

        #[test]
        fn undeclared_or_unreferenced_slots_are_rejected() {
            // 引用了未声明的槽名。
            assert!(validate_credential_url_template(&url_cfg("https://{{url.other}}.example.com/mcp")).is_err());
            // 声明了槽但 url 未引用。
            assert!(validate_credential_url_template(&url_cfg("https://example.com/mcp")).is_err());
            // 槽不是独立段（部分替换）。
            assert!(validate_credential_url_template(&url_cfg("https://prefix-{{url.region}}.example.com/mcp")).is_err());
            // allowed 值不符合 host 标签格式。
            let mut c = url_cfg("https://{{url.region}}.example.com/mcp");
            c.credential_template.as_mut().unwrap()[0]
                .allowed = Some(vec!["bad label".into()]);
            assert!(validate_credential_url_template(&c).is_err());
        }

        #[test]
        fn no_url_slots_skips_validation() {
            let mut c = url_cfg("https://example.com/mcp");
            c.credential_template = None;
            assert!(validate_credential_url_template(&c).is_ok());
        }
    }

    /// #1413: server rename rewrites the old name in BOTH allowed_servers
    /// and excluded_servers; keys without the old name are left untouched.
    #[tokio::test]
    async fn bearer_server_rename_cascade_rewrites_both_lists() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let old = format!("casc-srv-old-{suffix}");
        let new = format!("casc-srv-new-{suffix}");

        let mut p = crate::models::bearer_key::BearerKeyPayload {
            name: format!("k-{suffix}"),
            enabled: true,
            access_type: "exclude".to_string(),
            allowed_groups: Vec::new(),
            allowed_servers: vec![old.clone(), "keep-a".to_string()],
            excluded_groups: vec!["grp".to_string()],
            excluded_servers: vec![old.clone(), "keep-b".to_string()],
            expires_in_days: None,
                kind: None,
        owner: None,
};
        let key = crate::services::bearer_key_service::create(&p).await.unwrap();
        p.name = format!("k2-{suffix}");
        p.allowed_groups = Vec::new();
        p.allowed_servers = vec!["other".to_string()];
        p.excluded_servers = vec!["other2".to_string()];
        let untouched = crate::services::bearer_key_service::create(&p).await.unwrap();

        let mut tx = db::pool().begin().await.unwrap();
        cascade_bearer_keys_rename_tx(&mut tx, &old, &new).await.unwrap();
        tx.commit().await.unwrap();

        let rows = crate::services::bearer_key_service::list_all().await.unwrap();
        let hit = rows.iter().find(|k| k.id == key.id).unwrap();
        assert_eq!(hit.allowed_servers, vec![new.clone(), "keep-a".to_string()]);
        assert_eq!(hit.excluded_servers, vec![new, "keep-b".to_string()]);
        assert_eq!(hit.excluded_groups, vec!["grp"], "group lists untouched");
        let other = rows.iter().find(|k| k.id == untouched.id).unwrap();
        assert_eq!(other.allowed_servers, vec!["other"]);
        assert_eq!(other.excluded_servers, vec!["other2"]);

        crate::services::bearer_key_service::delete(&key.id).await.unwrap();
        crate::services::bearer_key_service::delete(&untouched.id).await.unwrap();
    }

    /// 服务器改名必须级联迁移 credential_bindings.server_name（个人凭据
    /// 按 server NAME 注入）——否则所有用户绑定指向旧名，注入静默失效。
    #[tokio::test]
    async fn server_rename_cascades_credential_bindings() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let old = format!("cred-casc-old-{suffix}");
        let new = format!("cred-casc-new-{suffix}");
        let user = format!("cred_casc_user_{suffix}");

        crate::services::user_prefs::set_credential(&user, &old, "API_KEY", "v1")
            .await
            .unwrap();
        crate::services::user_prefs::set_credential(&user, "other-server", "K", "v2")
            .await
            .unwrap();

        let mut tx = db::pool().begin().await.unwrap();
        sqlx::query("UPDATE credential_bindings SET server_name=? WHERE server_name=?")
            .bind(&new)
            .bind(&old)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();

        // 新名可解析到绑定值（连接注入路径）
        let vals =
            crate::services::user_prefs::credentials_for_connection(&user, &new).await;
        assert_eq!(
            vals.iter().find(|(k, _)| k == "API_KEY").map(|(_, v)| v.as_str()),
            Some("v1"),
            "绑定必须随改名迁移"
        );
        // 旧名不再有绑定
        assert!(crate::services::user_prefs::credentials_for_connection(&user, &old)
            .await
            .is_empty());
        // 无关服务器不受影响
        let other =
            crate::services::user_prefs::credentials_for_connection(&user, "other-server").await;
        assert_eq!(
            other.iter().find(|(k, _)| k == "K").map(|(_, v)| v.as_str()),
            Some("v2")
        );
    }

    /// #1413: server delete removes the name from BOTH lists.
    #[tokio::test]
    async fn bearer_server_remove_cascade_cleans_both_lists() {        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let doomed = format!("casc-del-{suffix}");

        let p = crate::models::bearer_key::BearerKeyPayload {
            name: format!("k-{suffix}"),
            enabled: true,
            access_type: "exclude".to_string(),
            allowed_groups: Vec::new(),
            allowed_servers: vec![doomed.clone(), "keep-a".to_string()],
            excluded_groups: vec!["grp".to_string()],
            excluded_servers: vec![doomed.clone(), "keep-b".to_string()],
            expires_in_days: None,
                kind: None,
        owner: None,
};
        let key = crate::services::bearer_key_service::create(&p).await.unwrap();

        let mut tx = db::pool().begin().await.unwrap();
        cascade_bearer_keys_remove_tx(&mut tx, &doomed).await.unwrap();
        tx.commit().await.unwrap();

        let rows = crate::services::bearer_key_service::list_all().await.unwrap();
        let hit = rows.iter().find(|k| k.id == key.id).unwrap();
        assert_eq!(hit.allowed_servers, vec!["keep-a"]);
        assert_eq!(hit.excluded_servers, vec!["keep-b"]);
        assert_eq!(hit.excluded_groups, vec!["grp"]);

        crate::services::bearer_key_service::delete(&key.id).await.unwrap();
    }
}


#[cfg(test)]
mod credential_template_tests {
    use super::*;
    use crate::models::server::CredentialSlot;

    #[test]
    fn slot_prefix_validation_table() {
        // 表驱动：加规则 = 表加一行。64/65 两条用 String::repeat 现场构造
        //（const 上下文不能调 String::repeat，故用 let 数组而非 const）。
        let long_ok = "x".repeat(64);
        let long_bad = "x".repeat(65);
        let cases: [(&str, bool); 8] = [
            ("Bearer ", true),
            ("Bearer", true),      // 无尾空格亦合法（与首例对照）
            ("", false),            // 空串拒
            (" Bearer", false),     // 前导空格拒
            ("a\u{7f}", false),     // DEL(0x7f) 拒
            ("a\u{80}", false),     // 0x80 拒
            (long_ok.as_str(), true),   // 64 过
            (long_bad.as_str(), false), // 65 拒
        ];
        for (input, expected) in cases {
            assert_eq!(is_valid_slot_prefix(input), expected, "prefix {input:?}");
        }
    }

    /// 槽位声明端到端：create 带 template → get_by_name 回读 → update 改写 →
    /// 再回读。用户报告"配置后再打开就没了"——此测试验证持久化链路。
    #[tokio::test]
    async fn credential_template_round_trip() {
        crate::db::ensure_test_pool().await;
        let name = format!("sv_tpl_{}", uuid::Uuid::new_v4().simple());
        let mut cfg = ServerConfig {
            graphql: None,
            route: None,
            proxy_skills: None,
            id: String::new(),
            name: name.clone(),
            server_type: ServerType::Stdio,
            description: None,
            command: Some("echo".into()),
            args: None,
            env: None,
            url: None,
            headers: None,
            options: None,
            openapi: None,
            proxy: None,
            enable_keep_alive: None,
            keep_alive_interval: None,
            protocol_negotiation: None,
            passthrough_headers: None,
            oauth: None,
            tags: None,
            repository_url: None,
            documentation_url: None,
            per_session_client: None,
            start_on_demand: None,
            idle_timeout_ms: None,
            enabled: true,
            owner: None,
            visibility: "private".into(),
            shared_with_users: None,
            shared_with_user_groups: None,
            requires_stdio_owner_grant: None,
            visible_values: None,
            retain_values: None,
            remove_values: None,
            expected_visible_values: None,
            hidden_values: None,
            credential_template: Some(vec![
                CredentialSlot { target: "args".into(), name: "API_KEY".into(), label: Some("密钥".into()), prefix: None, allowed: None },
                CredentialSlot { target: "env".into(), name: "TAPD_TOKEN".into(), label: None, prefix: None, allowed: None },
            ]),
        };
        create(&cfg).await.unwrap();

        let got = get_by_name(&name).await.unwrap().unwrap();
        let tpl = got.credential_template.expect("template must persist");
        assert_eq!(tpl.len(), 2);
        assert_eq!(tpl[0].target, "args");
        assert_eq!(tpl[0].name, "API_KEY");
        assert_eq!(tpl[0].label.as_deref(), Some("密钥"));

        // update: replace with a single args slot
        cfg.credential_template = Some(vec![
            CredentialSlot { target: "args".into(), name: "NEW_KEY".into(), label: None, prefix: None, allowed: None },
        ]);
        update(&name, &cfg).await.unwrap();
        let got2 = get_by_name(&name).await.unwrap().unwrap();
        let tpl2 = got2.credential_template.expect("template must update");
        assert_eq!(tpl2.len(), 1);
        assert_eq!(tpl2[0].name, "NEW_KEY");

        delete(&name).await.unwrap();
    }
}

#[cfg(test)]
mod stdio_gate_tests {
    use super::*;

    /// #17：非 admin 且未授权 allow_stdio_install 的 owner，其 stdio 服务器
    /// 运行时不合格；admin owner 恒合格；非 stdio 配置不受影响。
    #[tokio::test]
    async fn stdio_runtime_gate_blocks_unauthorized_owner() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let owner = format!("stdio-owner-{suffix}");
        // 建一个非 admin、未授权用户
        sqlx::query(
            "INSERT OR IGNORE INTO users (username, password_hash, role, allow_stdio_install) VALUES (?, 'x', 'user', 0)",
        )
        .bind(&owner)
        .execute(db::pool())
        .await
        .unwrap();

        let mut cfg = ServerConfig::default();
        cfg.name = format!("stdio-srv-{suffix}");
        cfg.server_type = ServerType::Stdio;
        cfg.command = Some("echo".into());
        cfg.owner = Some(owner.clone());
        cfg.requires_stdio_owner_grant = Some(true);
        assert!(stdio_runtime_eligible(&cfg).await.is_err(), "unauthorized owner must be blocked");

        // 授权后合格
        sqlx::query("UPDATE users SET allow_stdio_install = 1 WHERE username = ?")
            .bind(&owner)
            .execute(db::pool())
            .await
            .unwrap();
        assert!(stdio_runtime_eligible(&cfg).await.is_ok(), "granted owner passes");

        // 非 stdio 配置不受门控影响
        let mut remote = ServerConfig::default();
        remote.name = format!("remote-srv-{suffix}");
        remote.server_type = ServerType::StreamableHttp;
        remote.url = Some("https://example.com/mcp".into());
        remote.owner = Some(owner.clone());
        remote.requires_stdio_owner_grant = Some(true);
        assert!(stdio_runtime_eligible(&remote).await.is_ok());

        // 清理
        sqlx::query("DELETE FROM users WHERE username = ?")
            .bind(&owner)
            .execute(db::pool())
            .await
            .unwrap();
    }
}

// ---- T5.2：连接相关性判定（自 commands/servers.rs 上移，命令与 admin 工具共用）----

pub(crate) fn has_connection_relevant_change(prev: &ServerConfig, next: &ServerConfig) -> bool {
    to_connection_relevant(prev) != to_connection_relevant(next)
}

/// Extract + normalize the connection-relevant subset of a `ServerConfig` as a
/// JSON value for deep comparison. Omits all access/metadata fields.
pub(crate) fn to_connection_relevant(cfg: &ServerConfig) -> serde_json::Value {
    // Serialize the whole config, then drop the non-connection keys. Cheaper and
    // less error-prone than hand-listing every field (stays in sync with model
    // changes), at the cost of serializing a few extra fields that we then strip.
    let mut v = match serde_json::to_value(cfg) {
        Ok(v) => v,
        Err(e) => {
            // Serialization failure is impossible for ServerConfig in practice,
            // but failing closed (force reconnect) is safer than failing open
            // (Null == Null would silently swallow the change).
            log::warn!("[update_server] failed to serialize config for comparison: {}", e);
            return serde_json::Value::String("__serialization_failed__".to_string());
        }
    };
    let obj = match v.as_object_mut() {
        Some(o) => o,
        None => return v,
    };
    for key in [
        "id",
        "name",
        "description",
        // Tags (origin #1507) are purely organizational: editing them must NOT
        // force a reconnect (matches origin's comparable() which strips tags).
        "tags",
        // visibility/owner/sharedWithUsers are access metadata (desktop keeps
        // them off the Rust model anyway); a change must NOT force a reconnect.
    ] {
        obj.remove(key);
    }
    // NOTE: `enabled` is intentionally KEPT in the comparison: toggling enabled
    // via update_server must connect/disconnect the runtime, same as before.
    // Treat the default request timeout (60000, the dashboard form default) as
    // equivalent to "not set": an explicit 60000 stored via API/file import and
    // an absent timeout resolve to the same effective connect timeout.
    // Normalize boolean flags: the DB stores NOT NULL DEFAULT 0, so map_row
    // always emits `Some(false)` → serde `"perSessionClient": false`, while
    // the frontend payload omits the key entirely when false → `None` →
    // serde `null` → stripped by strip_empty. Without this normalization the
    // `false != absent` mismatch made has_connection_relevant_change return
    // true for EVERY server created via the UI (description-only edits
    // forced reconnects, defeating #1055). Same shape as the timeout rule:
    // `false` and "not set" are semantically identical (changing to `true`
    // still compares unequal and triggers a reconnect).
    for flag in ["perSessionClient", "startOnDemand"] {
        if obj.get(flag).and_then(|f| f.as_bool()) == Some(false) {
            obj.remove(flag);
        }
    }
    if let Some(options) = obj.get_mut("options").and_then(|o| o.as_object_mut()) {
        // Accept both numeric 60000 and string "60000" (JSON file import / API
        // writes may store it as a string) — either form is equivalent to
        // "not set" for comparison purposes.
        let timeout_eq_default = match options.get("timeout") {
            Some(serde_json::Value::Number(n)) => n.as_u64() == Some(60_000),
            Some(serde_json::Value::String(s)) => s.trim().parse::<u64>() == Ok(60_000),
            _ => false,
        };
        if timeout_eq_default {
            options.remove("timeout");
            if options.is_empty() {
                obj.remove("options");
            }
        }
    }
    // Drop nulls AND empty containers so "unset/None" and "empty map/vec" compare
    // equal. Without this, a stdio server stored with `env IS NULL` (DB NULL →
    // Rust `None` → serde `null` → dropped) would mismatch the incoming edit's
    // `env = {}` (frontend always sends a map, even when empty → Rust `Some({})`
    // → serde `{}` → kept), causing a spurious reconnect on a description-only
    // edit. Mirrors upstream #1055's `normalizeServerConfigForPersistence`, which
    // normalizes empty records/arrays/options to `undefined` before comparison.
    strip_empty(&mut v);
    v
}

/// Recursively drop `null` values and empty objects/arrays, bottom-up. After
/// stripping a child's own children, an emptied container is itself dropped by
/// its parent, so an `{a: null}` collapses all the way to "absent".
pub(crate) fn strip_empty(v: &mut serde_json::Value) {
    match v {
        serde_json::Value::Object(map) => {
            map.values_mut().for_each(strip_empty);
            map.retain(|_, child| !is_empty_or_null(child));
        }
        serde_json::Value::Array(items) => {
            // Recurse so nested emptiness inside array elements (e.g. an array of
            // objects each reduced to `{}`) collapses too. The array itself is
            // kept here; its parent drops it if it ends up empty.
            items.iter_mut().for_each(strip_empty);
        }
        _ => {}
    }
}

pub(crate) fn is_empty_or_null(v: &serde_json::Value) -> bool {
    v.is_null()
        || matches!(v, serde_json::Value::Object(m) if m.is_empty())
        || matches!(v, serde_json::Value::Array(a) if a.is_empty())
}


// ---- T5.2 共享服务层（Tauri 命令与 admin MCP 工具同源；命令壳只留权限门+转发）----

use crate::models::server::{ServerInfo, ServerStatus};
use crate::services::data_scope::DataPrincipal;

fn egress(info: ServerInfo) -> ServerInfo {
    let (cfg, hidden) =
        crate::services::server_value_visibility::present_server_values(&info.config);
    ServerInfo { config: cfg, hidden_values: hidden, ..info }
}

async fn ensure_can_edit_server(principal: &DataPrincipal, name: &str) -> Result<(), String> {
    match get_by_name(name).await.map_err(|e| e.to_string())? {
        Some(cfg) => {
            if !crate::services::data_scope::can_edit_server(principal, &cfg) {
                return Err(crate::services::data_scope::edit_denial_message(
                    crate::services::data_scope::server_visible(principal, &cfg),
                    &format!("server '{name}' not found"),
                ));
            }
            Ok(())
        }
        // fail-closed：服务器不存在直接报错，不留 TOCTOU 放行窗口。
        None => Err(format!("server '{name}' not found")),
    }
}

/// stdio/特权配置门控（上游 #1628；命令与 admin 工具共用）。
async fn apply_stdio_gating(config: &mut ServerConfig, principal: &DataPrincipal) -> Result<(), String> {
    if principal.is_admin {
        if crate::services::server_service::is_stdio_shaped(config) {
            config.requires_stdio_owner_grant = Some(false);
        }
        return Ok(());
    }
    if has_admin_only_options(config) {
        return Err("Only admins can manage servers with caller header forwarding or HTTP OAuth token exceptions".to_string());
    }
    if is_stdio_shaped(config) {
        let granted = crate::services::user_service::allow_stdio_install_of(&principal.username)
            .await
            .unwrap_or(false);
        if !granted {
            return Err("Only admins can create or modify stdio-based servers (ask an administrator for stdio install permission)".to_string());
        }
        config.requires_stdio_owner_grant = Some(true);
    }
    Ok(())
}

pub async fn add_server_service(
    mut config: ServerConfig,
    principal: &DataPrincipal,
) -> Result<ServerInfo, String> {
    // 归属注入：owner=创建者（admin/免登录创建的归 admin）。
    if principal.is_admin {
        if config.owner.is_none() {
            config.owner = Some(principal.username.clone());
        }
    } else {
        config.owner = Some(principal.username.clone());
    }
    apply_stdio_gating(&mut config, principal).await?;
    let saved = create(&config).await.map_err(|e| e.to_string())?;
    if saved.enabled {
        // Connect in background so the API returns immediately
        let saved_clone = saved.clone();
        tauri::async_runtime::spawn(async move {
            crate::mcp::pool::connect_server(&saved_clone).await;
        });
    }
    let status = ServerStatus {
        name: saved.name.clone(),
        connected: false,
        starting: saved.enabled,
        start_on_demand: saved.start_on_demand.unwrap_or(false),
        tool_count: 0,
        error: None,
        last_connected: None,
        server_version: None,
        protocol_version: None,
        server_info_name: None,
        capability_summary: None,
    };
    let recovery_info = crate::mcp::recovery::get(&status.name).await;
    Ok(egress(ServerInfo { config: saved, status, tools: vec![], prompts: Vec::new(), resources: Vec::new(), recovery: recovery_info, hidden_values: None, route_status: None }))
}

pub async fn update_server_service(
    name: &str,
    config: ServerConfig,
    new_name: Option<&str>,
    principal: &DataPrincipal,
) -> Result<ServerInfo, String> {
    // 写路径串行锁：读-改-写整体持锁（rename 锁 old+new 两个名字）。
    let new_name = new_name.filter(|n| !n.is_empty());
    let lock_names: Vec<&str> = match new_name {
        Some(n) => vec![name, n],
        None => vec![name],
    };
    let name = name.to_string();
    let principal = principal.clone();
    super::admin_mcp::lock::with_server_config_lock(&lock_names, || async move {
        update_server_locked(&name, config, new_name, &principal).await
    })
    .await
}

async fn update_server_locked(
    name: &str,
    mut config: ServerConfig,
    new_name: Option<&str>,
    principal: &DataPrincipal,
) -> Result<ServerInfo, String> {
    let existing = get_by_name(name).await.map_err(|e| e.to_string())?;

    // 归属守卫：仅 owner 或 admin 可改；普通用户不能改归属。
    if let Some(prev) = &existing {
        if !crate::services::data_scope::can_edit_server(principal, prev) {
            return Err(crate::services::data_scope::edit_denial_message(
                crate::services::data_scope::server_visible(principal, prev),
                &format!("server '{name}' not found"),
            ));
        }
        if !principal.is_admin {
            config.owner = prev.owner.clone();
        }
    }
    if let Some(new_name) = new_name {
        config.name = new_name.to_string();
    }

    // 上游 #1646：值可见性合并——调用方对已保存且不可见的值不回传明文，改传
    // retain/remove/expected/echoed 键列表；这里与存量配置合并出完整明文。
    if let Some(prev) = &existing {
        crate::services::server_value_visibility::apply_server_value_updates(&mut config, prev)?;
    }

    // 上游 #1628：特权配置门控。
    apply_stdio_gating(&mut config, principal).await?;

    // A rename changes the pool key, so it ALWAYS needs a reconnect even if
    // no connection-relevant field changed (upstream #1055).
    let is_renaming = existing.as_ref().map(|e| e.name != config.name).unwrap_or(false);
    let connection_relevant_changed = match &existing {
        Some(prev) => has_connection_relevant_change(prev, &config),
        None => true,
    };
    let needs_reconnect = connection_relevant_changed || is_renaming;

    // Persist first - this must not be blocked by the connect attempt.
    let saved = update(name, &config).await.map_err(|e| e.to_string())?;

    // GHSA-697w parity (origin serverController.updateServerConfig): a
    // destination change (url / openapi.url / type / credentialTemplate) on a
    // server that declares credential slots must not let old personal
    // bindings inject into the NEW destination — drop them. Desktop deletes
    // AFTER a successful persist (SQLite transactional store; a failed write
    // leaves bindings intact, strictly safer than upstream's delete-first +
    // file-mode suspend/restore). a0ec9a72 parity: upstream OAuth tokens are
    // destination-bound too — a changed destination invalidates them in the
    // same sweep (refresh grants must never cross destinations).
    let invalidate_bindings = match &existing {
        Some(prev) => {
            !is_renaming
                && prev.credential_template.as_ref().is_some_and(|t| !t.is_empty())
                && (prev.url != config.url
                    || prev.openapi.as_ref().and_then(|o| o.url.as_deref())
                        != config.openapi.as_ref().and_then(|o| o.url.as_deref())
                    || prev.server_type != config.server_type
                    || serde_json::to_value(prev.credential_template.as_ref())
                        .ok()
                        != serde_json::to_value(config.credential_template.as_ref()).ok())
        }
        None => false,
    };
    if invalidate_bindings {
        let n = sqlx::query("DELETE FROM credential_bindings WHERE server_name = ?")
            .bind(&name)
            .execute(db::pool())
            .await
            .map(|r| r.rows_affected())
            .unwrap_or(0);
        if n > 0 {
            log::info!(
                "[update_server] destination changed for '{name}' — invalidated {n} personal credential binding(s)"
            );
        }
        sqlx::query("DELETE FROM oauth_upstream_tokens WHERE server_name = ?")
            .bind(&name)
            .execute(db::pool())
            .await
            .ok();
    }

    // Smart Routing index (Phase 3): rename orphans old rows; updates change
    // searchable text. Background best-effort.
    if is_renaming {
        let old = name.to_string();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = crate::smart_routing::index::remove_server_embeddings(&old).await {
                log::warn!("[smart] remove embeddings for renamed server '{}': {}", old, e);
            }
        });
    }
    {
        let saved_for_index = saved.clone();
        let reconnecting = needs_reconnect;
        tauri::async_runtime::spawn(async move {
            let n = saved_for_index.name.clone();
            let desc = saved_for_index.description.clone();
            if !saved_for_index.enabled || reconnecting {
                let _ = crate::smart_routing::index::remove_server_embeddings(&n).await;
                return;
            }
            if let Some((_, tools)) = crate::mcp::pool::get_entry_info(&n).await {
                if tools.is_empty() {
                    let _ = crate::smart_routing::index::remove_server_embeddings(&n).await;
                } else {
                    let _ = crate::smart_routing::index::save_server_embeddings(&n, desc.as_deref(), &tools, None).await;
                }
            } else {
                let _ = crate::smart_routing::index::remove_server_embeddings(&n).await;
            }
        });
    }

    if needs_reconnect && saved.enabled {
        crate::mcp::pool::disconnect_server(name).await.ok();
        let saved_clone = saved.clone();
        tauri::async_runtime::spawn(async move {
            crate::mcp::pool::connect_server(&saved_clone).await;
        });
        let status = ServerStatus {
            name: saved.name.clone(),
            connected: false,
            starting: saved.enabled,
            start_on_demand: saved.start_on_demand.unwrap_or(false),
            tool_count: 0,
            error: None,
            last_connected: None,
            server_version: None,
            protocol_version: None,
            server_info_name: None,
            capability_summary: None,
        };
        let recovery_info = crate::mcp::recovery::get(&status.name).await;
        return Ok(egress(ServerInfo { config: saved, status, tools: vec![], prompts: Vec::new(), resources: Vec::new(), recovery: recovery_info, hidden_values: None, route_status: None }));
    }

    if needs_reconnect {
        crate::mcp::pool::disconnect_server(name).await.ok();
    }

    log::info!("[{}] update_server: no connection-relevant change, kept live runtime", name);
    let (live_status, live_tools) = crate::mcp::pool::get_entry_info(&saved.name)
        .await
        .unwrap_or_else(|| (
            ServerStatus {
                name: saved.name.clone(),
                connected: false,
                starting: false,
                start_on_demand: saved.start_on_demand.unwrap_or(false),
                tool_count: 0,
                error: None,
                last_connected: None,
                server_version: None,
                protocol_version: None,
                server_info_name: None,
                capability_summary: None,
            },
            vec![],
        ));
    let tools = crate::services::server_tool_config_service::apply_tool_filters(&saved.name, live_tools)
        .await
        .unwrap_or_default();
    let recovery_info = crate::mcp::recovery::get(&saved.name).await;
    Ok(egress(ServerInfo { config: saved, status: live_status, tools, prompts: Vec::new(), resources: Vec::new(), recovery: recovery_info, hidden_values: None, route_status: None }))
}

pub async fn delete_server_service(name: &str, principal: &DataPrincipal) -> Result<(), String> {
    ensure_can_edit_server(principal, name).await?;
    crate::mcp::pool::disconnect_server(name).await.ok();
    delete(name).await.map_err(|e| e.to_string())?;
    // Closing TOCTOU guard: no live connection may outlive a deleted row.
    crate::mcp::pool::disconnect_server(name).await.ok();
    if let Err(e) = crate::smart_routing::index::remove_server_embeddings(name).await {
        log::warn!("[smart] remove embeddings for deleted '{}': {}", name, e);
    }
    Ok(())
}

pub async fn toggle_server_service(
    name: &str,
    enabled: bool,
    principal: &DataPrincipal,
) -> Result<(), String> {
    ensure_can_edit_server(principal, name).await?;
    let current = get_by_name(name).await.map_err(|e| e.to_string())?;
    let current_enabled = current.map(|c| c.enabled).unwrap_or(false);
    if current_enabled == enabled {
        return Ok(());
    }
    crate::services::mcp_manager::toggle_server(name)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub async fn reload_server_service(
    name: &str,
    principal: &DataPrincipal,
) -> Result<ServerStatus, String> {
    ensure_can_edit_server(principal, name).await?;
    crate::services::mcp_manager::reload_server(name)
        .await
        .map_err(|e| e.to_string())?;
    // reload_server connects in the background; fall back to a synthesized
    // starting status if get_status races ahead of the spawned task.
    Ok(crate::mcp::pool::get_status(name).await.unwrap_or(ServerStatus {
        name: name.to_string(),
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
    }))
}

#[cfg(test)]
mod t174_tests {
    use super::*;
    use serde_json::json;

    fn principal() -> crate::services::data_scope::DataPrincipal {
        crate::services::data_scope::DataPrincipal::admin()
    }

    fn http_cfg(name: &str, url: &str) -> ServerConfig {
        serde_json::from_value(json!({
            "name": name,
            "type": "streamable-http",
            "url": url,
            "enabled": false,
            "credentialTemplate": [
                {"target": "headers", "name": "Authorization"}
            ]
        }))
        .unwrap()
    }

    /// T17.4 (GHSA-697w + a0ec9a72 parity): a destination change on a server
    /// with declared credential slots drops personal bindings AND upstream
    /// oauth tokens; an unrelated edit keeps them.
    #[tokio::test]
    async fn destination_change_invalidates_bindings_and_oauth_tokens() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let name = format!("srv-t174-{suffix}");
        let user = format!("u-t174-{suffix}");

        add_server_service(http_cfg(&name, "https://old.example.com/mcp"), &principal())
            .await
            .unwrap();
        crate::services::user_prefs::set_credential(&user, &name, "Authorization", "secret-1")
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO oauth_upstream_tokens (server_name, credentials_json) VALUES (?, ?)",
        )
        .bind(&name)
        .bind(r#"{"accessToken":"at-1"}"#)
        .execute(db::pool())
        .await
        .unwrap();

        // ① Unrelated edit (description only): bindings + tokens survive.
        let mut cfg = http_cfg(&name, "https://old.example.com/mcp");
        cfg.description = Some("edited".to_string());
        update_server_service(&name, cfg, None, &principal()).await.unwrap();
        let kept = crate::services::user_prefs::credentials_for_connection(&user, &name).await;
        assert_eq!(kept.len(), 1, "unrelated edit must keep bindings: {kept:?}");

        // ② Destination change (url): bindings + oauth tokens invalidated.
        update_server_service(&name, http_cfg(&name, "https://new.example.com/mcp"), None, &principal())
            .await
            .unwrap();
        let kept = crate::services::user_prefs::credentials_for_connection(&user, &name).await;
        assert!(kept.is_empty(), "destination change must drop bindings: {kept:?}");
        let tokens: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM oauth_upstream_tokens WHERE server_name = ?")
            .bind(&name)
            .fetch_one(db::pool())
            .await
            .unwrap();
        assert_eq!(tokens, 0, "destination change must drop oauth tokens");

        // Cleanup
        let _ = sqlx::query("DELETE FROM servers WHERE name = ?")
            .bind(&name)
            .execute(db::pool())
            .await;
    }
}
