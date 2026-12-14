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
        _ => ServerType::Stdio,
    }
}

fn encode_server_type(t: &ServerType) -> &'static str {
    match t {
        ServerType::Stdio => "stdio",
        ServerType::Sse => "sse",
        ServerType::StreamableHttp => "streamable-http",
        ServerType::Openapi => "openapi",
        // Builtin servers are virtual (never persisted), so this is never
        // written to the DB - but the match must be exhaustive.
        ServerType::Builtin => "builtin",
    }
}

pub async fn list_all_enabled() -> Result<Vec<ServerConfig>> {
    let rows = sqlx::query(
        "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template
         FROM servers WHERE enabled = 1",
    )
    .fetch_all(db::pool())
    .await?;
    rows.into_iter().map(map_row).collect()
}

pub async fn list_all() -> Result<Vec<ServerConfig>> {
    let rows = sqlx::query(
        "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template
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
            "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template \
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
                "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template \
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
        "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template \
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
        "SELECT id, name, server_type, description, command, args, env, url, headers, options, openapi, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template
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

pub async fn create(cfg: &ServerConfig) -> Result<ServerConfig> {    // The name "RAG" is reserved for the builtin RAG server (see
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
    validate_combination(cfg)?;
    validate_protocol_negotiation(cfg)?;
    validate_metadata_links(cfg)?;
    let id = Uuid::new_v4().to_string();
    let args = cfg.args.as_ref().map(serde_json::to_string).transpose()?;
    let env = cfg.env.as_ref().map(serde_json::to_string).transpose()?;
    let headers = cfg.headers.as_ref().map(serde_json::to_string).transpose()?;
    let options = cfg.options.as_ref().map(serde_json::to_string).transpose()?;
    let openapi = cfg.openapi.as_ref().map(serde_json::to_string).transpose()?;
    let proxy = cfg.proxy.as_ref().map(serde_json::to_string).transpose()?;
    let enable_keep_alive = cfg.enable_keep_alive.map(|b| b as i64);
    let keep_alive_interval = cfg.keep_alive_interval.map(|v| v as i64);
    let passthrough_headers = cfg
        .passthrough_headers
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let oauth = cfg
        .oauth
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let tags = tags_normalized_json(cfg)?;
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
        "INSERT INTO servers (id, name, server_type, description, command, args, env, url, headers, options, openapi, per_session_client, start_on_demand, idle_timeout_ms, proxy, enable_keep_alive, keep_alive_interval, protocol_negotiation, passthrough_headers, oauth, tags, repositoryUrl, documentationUrl, enabled, owner, visibility, shared_with_users, shared_with_user_groups, requires_stdio_owner_grant, visible_values, credential_template)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
    .bind(per_session_client)
    .bind(start_on_demand)
    .bind(idle_timeout_ms)
    .bind(&proxy)
    .bind(enable_keep_alive)
    .bind(keep_alive_interval)
    .bind(&cfg.protocol_negotiation)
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
    validate_combination(cfg)?;
    validate_protocol_negotiation(cfg)?;
    validate_metadata_links(cfg)?;
    let args = cfg.args.as_ref().map(serde_json::to_string).transpose()?;
    let env = cfg.env.as_ref().map(serde_json::to_string).transpose()?;
    let headers = cfg.headers.as_ref().map(serde_json::to_string).transpose()?;
    let options = cfg.options.as_ref().map(serde_json::to_string).transpose()?;
    let openapi = cfg.openapi.as_ref().map(serde_json::to_string).transpose()?;
    let proxy = cfg.proxy.as_ref().map(serde_json::to_string).transpose()?;
    let enable_keep_alive = cfg.enable_keep_alive.map(|b| b as i64);
    let keep_alive_interval = cfg.keep_alive_interval.map(|v| v as i64);
    let passthrough_headers = cfg
        .passthrough_headers
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let oauth = cfg
        .oauth
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let tags = tags_normalized_json(cfg)?;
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
         headers=?, options=?, openapi=?, per_session_client=?, start_on_demand=?, idle_timeout_ms=?, proxy=?, enable_keep_alive=?, keep_alive_interval=?, protocol_negotiation=?, passthrough_headers=?, oauth=?, tags=?, repositoryUrl=?, documentationUrl=?, enabled=?, owner=?, visibility=?, shared_with_users=?, shared_with_user_groups=?, requires_stdio_owner_grant=?, visible_values=?, credential_template=?, updated_at=datetime('now') WHERE name=?",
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
    .bind(per_session_client)
    .bind(start_on_demand)
    .bind(idle_timeout_ms)
    .bind(&proxy)
    .bind(enable_keep_alive)
    .bind(keep_alive_interval)
    .bind(&cfg.protocol_negotiation)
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
    let proxy: Option<ProxychainsConfig> = lenient_json_col(&r, "proxy");
    let enable_keep_alive = r
        .try_get::<Option<i64>, _>("enable_keep_alive")?
        .map(|v| v != 0);
    let keep_alive_interval = r
        .try_get::<Option<i64>, _>("keep_alive_interval")?
        .map(|v| v as u64);
    let protocol_negotiation = r.try_get::<Option<String>, _>("protocol_negotiation")?;
    let passthrough_headers: Option<Vec<String>> = lenient_json_col(&r, "passthrough_headers");
    let oauth: Option<crate::models::server::ServerOauthConfig> = lenient_json_col(&r, "oauth");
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
        proxy,
        enable_keep_alive,
        keep_alive_interval,
        protocol_negotiation,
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

    /// 槽位声明端到端：create 带 template → get_by_name 回读 → update 改写 →
    /// 再回读。用户报告"配置后再打开就没了"——此测试验证持久化链路。
    #[tokio::test]
    async fn credential_template_round_trip() {
        crate::db::ensure_test_pool().await;
        let name = format!("sv_tpl_{}", uuid::Uuid::new_v4().simple());
        let mut cfg = ServerConfig {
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
