use crate::{
    auth as auth_util,
    services::{bearer_key_service, config_service, http_server, settings_import},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use crate::commands::auth::SessionState;

/// Get public configuration (skipAuth setting) without authentication
/// Validate + normalize an incoming `dashboardName` (origin serverController
/// parity: must be a string of at most 100 chars after trimming, stored
/// trimmed). `Ok(None)` = key absent (nothing to do). Extracted for unit
/// testing (review round 13).
fn validate_dashboard_name(
    config: &serde_json::Value,
) -> Result<Option<String>, String> {
    match config.get("dashboardName") {
        None => Ok(None),
        Some(v) => {
            const MSG: &str = "dashboardName must be a string of at most 100 characters";
            let s = v.as_str().ok_or_else(|| MSG.to_string())?;
            let trimmed = s.trim();
            if trimmed.chars().count() > 100 {
                return Err(MSG.to_string());
            }
            Ok(Some(trimmed.to_string()))
        }
    }
}

/// This is used by the frontend to determine if login should be skipped
#[tauri::command]
pub async fn get_public_config() -> Result<serde_json::Value, String> {
    // Strict read: a corrupt stored config must NOT read as skipAuth=true
    // here — require_admin's is_skip_auth_enabled() is fail-closed
    // (get_strict Err -> skipAuth=false), and a non-strict read would make
    // the frontend render the no-login UI while every gated command answers
    // 401: an unrecoverable dead interface. Fail the same way (skipAuth
    // false -> login page shows) so both sides agree. A NULL row (fresh
    // install) is Ok({}) and keeps the desktop default of true (review
    // round 10).
    let (skip_auth, config) = match config_service::get_strict().await {
        Ok(c) => (
            c.get("routing")
                .and_then(|r| r.get("skipAuth"))
                .and_then(|v| v.as_bool())
                .unwrap_or(true), // Default to true for desktop app
            c,
        ),
        Err(e) => {
            log::warn!("[config] get_public_config: stored config corrupt ({e}); reporting skipAuth=false (fail-closed)");
            (false, serde_json::json!({}))
        }
    };

    let permissions = config
        .get("permissions")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));

    // Multi-user mode (login page shows a username field). Only meaningful
    // when skipAuth is off; the frontend disables the toggle in guest mode.
    let multi_user = config
        .get("routing")
        .and_then(|r| r.get("multiUser"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    // Branding: optional custom dashboard name (#1411 parity). Empty/missing
    // falls back to the frontend default title.
    let dashboard_name = config
        .get("dashboardName")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    Ok(serde_json::json!({
        "skipAuth": skip_auth,
        "multiUser": multi_user,
        "permissions": permissions,
        "dashboardName": dashboard_name
    }))
}

/// Helper to verify that the current session belongs to an admin user.
/// In no-login (skipAuth) mode the dashboard treats the user as an admin,
/// so admin-gated read operations are allowed without a session token.
pub(crate) async fn require_admin(session: &SessionState) -> Result<(), String> {
    if crate::commands::auth::is_skip_auth_enabled().await {
        return Ok(());
    }
    let token_str = {
        let guard = session.0.lock().await;
        guard.as_ref().ok_or("Not authenticated")?.token.clone()
    };
    // Fresh verify: re-check the session_version claim against the live user
    // row so password changes / user deletion invalidate outstanding tokens
    // (origin #4d1e84a parity).
    let claims = auth_util::verify_token_fresh(&token_str).await.map_err(|e| e.to_string())?;
    if claims.role != "admin" {
        return Err("Admin access required".to_string());
    }
    Ok(())
}

/// Fine-grained permission-point check (multi-user mode, tree checkbox model).
/// - skipAuth (single-user desktop default): allow everything.
/// - admin role: allow everything (implicit full access).
/// - other roles: the user's `permissions` list must contain the point key
///   OR any child key under it (`point.*`) — selecting a parent node in the
///   tree grants the whole subtree; selecting a leaf grants just that feature.
///   e.g. holding "servers.manage" passes require_access("servers.manage")
///   and require_access("servers") (parent read commands).
/// User/bearer-key/OAuth/runtime management stay admin-only (require_admin).
pub(crate) async fn require_access(session: &SessionState, point: &str) -> Result<(), String> {
    let skip = crate::commands::auth::is_skip_auth_enabled().await;
    require_access_with_skip(skip, session, point).await
}

/// Gate body with the skipAuth flag injected — lets tests exercise the
/// permission logic without mutating the shared config row (which races with
/// concurrent config-reading tests).
pub(crate) async fn require_access_with_skip(
    skip: bool,
    session: &SessionState,
    point: &str,
) -> Result<(), String> {
    if skip {
        return Ok(());
    }
    let token_str = {
        let guard = session.0.lock().await;
        guard.as_ref().ok_or("Not authenticated")?.token.clone()
    };
    let claims = auth_util::verify_token_fresh(&token_str).await.map_err(|e| e.to_string())?;
    if claims.role == "admin" {
        return Ok(());
    }
    let user = crate::services::user_service::find_by_username(&claims.username)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    let granted = match user.permissions.as_ref() {
        Some(list) => list.iter().any(|k| k == point || k.starts_with(&format!("{point}."))),
        None => false,
    };
    if !granted {
        return Err("Permission denied".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn get_system_config(session: State<'_, SessionState>) -> Result<serde_json::Value, String> {
    // Admin-gated: returns the same payload as get_settings (contains
    // smartRouting.llmProviderApiKey-class secrets); without this gate a
    // non-admin session could read it directly.
    require_access(&session, "settings").await?;
    config_service::get().await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_system_config(session: State<'_, SessionState>, config: serde_json::Value) -> Result<serde_json::Value, String> {
    // Admin-gated: without this gate any caller could write routing.skipAuth
    // (disabling authentication) or permissions — a privilege escalation.
    require_access(&session, "settings").await?;
    // The two auth switches stay admin-only even for users holding a
    // settings.* grant: toggling skipAuth/multiUser reshapes the whole
    // authentication model (privilege escalation vector).
    if config.get("routing").map(|r| {
        r.get("skipAuth").is_some() || r.get("multiUser").is_some()
    }) == Some(true)
    {
        // 免登录模式没有会话 token，但其请求者就是 admin（与
        // principal_from_session 同一语义）——必须走统一解析，否则免登录下
        // 永远切不动这两个开关（误判为非 admin）。
        let is_admin = crate::services::data_scope::principal_from_session(&session)
            .await
            .map(|p| p.map(|p| p.is_admin).unwrap_or(false))
            .unwrap_or(false);
        if !is_admin {
            return Err("Admin access required to change authentication switches".to_string());
        }
    }
    // 免登录模式与多用户体系互斥：开启 skipAuth 时同步关闭 multiUser
    //（保存端清零 + is_multi_user_enabled 的行为短路双保险）。
    let config = {
        let mut config = config;
        if config.pointer("/routing/skipAuth").and_then(|v| v.as_bool()) == Some(true) {
            if let Some(r) = config.get_mut("routing").and_then(|v| v.as_object_mut()) {
                r.insert("multiUser".to_string(), serde_json::Value::Bool(false));
            }
        }
        config
    };
    // #1399: validate toolPolicies before persisting (origin serverController
    // updateSystemConfig — invalid rules answer 400 with the message).
    if let Some(tp) = config.get("toolPolicies") {
        crate::services::tool_policy::validate_tool_policies(tp)?;
    }
    // #1411: validate dashboardName before persisting (origin serverController
    // updateSystemConfig: must be a string of at most 100 chars, stored
    // trimmed; anything else answered 400). Without this, a non-string or
    // oversized value is transparently stored and silently ignored by
    // get_public_config's as_str() — "saved" but never displayed.
    let config = match validate_dashboard_name(&config) {
        Ok(Some(trimmed)) => {
            let mut c = config.clone();
            c["dashboardName"] = serde_json::Value::String(trimmed);
            c
        }
        Ok(None) => config,
        Err(e) => return Err(e),
    };
    // httpPort 写入侧校验：非数字/越界值会被读取侧 as_u64() 静默回退默认
    // 端口（UI 显示与实际绑定不一致），必须在保存时拒绝。
    if let Some(p) = config.get("httpPort") {
        let ok = p.as_u64().map(|v| (1..=65535).contains(&v)).unwrap_or(false);
        if !ok {
            return Err("httpPort must be an integer between 1 and 65535".to_string());
        }
    }
    // Capture the PREVIOUS smartRouting.enabled so a false→true transition can
    // pull the model + index up immediately (otherwise the user must restart
    // the app before Smart Routing works — the UI switch implies live effect).
    let prev_smart_enabled = config_service::get()
        .await
        .ok()
        .and_then(|c| {
            c.get("smartRouting")
                .and_then(|r| r.get("enabled"))
                .and_then(|v| v.as_bool())
        })
        .unwrap_or(false);

    let result = config_service::update(&config).await.map_err(|e| e.to_string())?;
    // Sync HTTP server state (start/stop) based on updated config
    http_server::sync_with_config().await;

    // MCP tool description language: refresh the cached resolution whenever
    // either key is touched, and rebuild the builtin smart-index rows whenever
    // the RESOLVED language actually changes — regardless of which key caused
    // it (explicit toolLanguage edit, or a uiLanguage heal/write re-resolving
    // "auto"). The refresh+compare is serialized inside
    // `refresh_from_config_and_report_change` (concurrent config writes could
    // otherwise interleave a stale snapshot into the detection window). The
    // rebuild stays remove+sync as a guarantee: the skip-check hash covers
    // inputSchema (which embeds the localized prop texts) but excludes the
    // tool-level description, so plain sync would converge only by side
    // effect. Untested glue — see the tool-language report's coverage note.
    // Decision runtime device: the model cache is device-bound (a loaded
    // instance keeps its candle Device). Invalidate on a device write so the
    // next decide reloads on the new device (hot effect — no restart).
    if config
        .get("decision")
        .and_then(|d| d.get("device"))
        .is_some()
    {
        crate::services::decision_service::invalidate_model_cache().await;
    }

    let mcp_patch = config.get("mcp");
    let tool_lang_touched = mcp_patch.and_then(|m| m.get("toolLanguage")).is_some();
    let ui_lang_touched = mcp_patch.and_then(|m| m.get("uiLanguage")).is_some();
    if tool_lang_touched || ui_lang_touched {
        if crate::services::tool_i18n::refresh_from_config_and_report_change().await {
            tauri::async_runtime::spawn(async move {
                // 不先 remove：inputSchema 已含本地化文案 ⇒ toolset hash 必变 ⇒
                // save 的 skip-check 必不命中，save 自身 delete+insert 是原子
                // 替换；先 remove 反而在 save 失败时丢行（无人补回）。
                crate::rag::service::sync_builtin_index().await;
            });
        }
    }

    // Smart Routing enable/disable transitions (fire-and-forget; errors logged).
    let new_smart_enabled = result
        .get("smartRouting")
        .and_then(|r| r.get("enabled"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !prev_smart_enabled && new_smart_enabled {
        let Some(app) = crate::mcp::progress::get_app_handle().cloned() else {
            log::warn!("[smart] post-enable hook skipped: app handle not ready");
            return Ok(result);
        };
        tauri::async_runtime::spawn(async move {
            match crate::mv::ensure_started("smart", &app).await {
                Ok(_) => {
                    // Model up — index the connected servers (skip-check makes
                    // repeat runs cheap; no-op when already indexed).
                    if let Err(e) = crate::smart_routing::index::reindex_all().await {
                        log::warn!("[smart] post-enable reindex: {}", e);
                    }
                }
                Err(e) => log::error!("[smart] post-enable model start failed: {:#}", e),
            }
        });
    } else if !new_smart_enabled
        && config
            .get("smartRouting")
            .and_then(|r| r.get("enabled"))
            .is_some()
    {
        // Idempotent disable hook: fires on EVERY update whose patch sets
        // smartRouting.enabled=false (not just prev=true transitions). A
        // concurrent enable+disable pair both reading the same prev would
        // otherwise lose the disable hook entirely (review round 10).
        // release("smart") is a no-op when smart holds no consumer, so
        // running it unconditionally here is safe. Only release when RAG
        // isn't holding the model too. Release INSIDE a spawned task that
        // first waits for any in-flight enable-load: a fast enable→disable
        // would otherwise take the (still empty) runtime slot and leak the
        // model running with zero consumers once the load completes.
        let rag_enabled = crate::rag::service::config_enabled().await;
        if !rag_enabled {
            tauri::async_runtime::spawn(async move {
                crate::mv::wait_while_initializing(std::time::Duration::from_secs(180)).await;
                crate::mv::release("smart").await;
            });
        }
    }
    Ok(result)
}

/// Returns the full settings payload expected by the frontend SettingsContext:
/// { systemConfig: { routing, install, smartRouting, ... }, bearerKeys: [...] }
/// Admin-gated: the payload includes bearerKeys (HTTP endpoint tokens) and
/// smartRouting.llmProviderApiKey. In skipAuth mode require_admin short-circuits.
#[tauri::command]
pub async fn get_settings(session: State<'_, SessionState>) -> Result<serde_json::Value, String> {
    require_access(&session, "settings").await?;
    // 机密裁剪：settings.* 子权限点（如 settings.routing）可授予非 admin，
    // 但 bearer key 明文 token 与 LLM API key 只能 admin 读取——非 admin
    // 拿到脱敏占位（前端仅 admin 渲染 bearerKeys 管理界面）。
    let is_admin = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
        .map(|p| p.is_admin)
        .unwrap_or(false);
    let system_config = config_service::get().await.map_err(|e| e.to_string())?;
    let mut system_config = system_config;
    if !is_admin {
        if let Some(sr) = system_config.get_mut("smartRouting").and_then(|v| v.as_object_mut()) {
            if sr.contains_key("llmProviderApiKey") {
                sr.insert("llmProviderApiKey".to_string(), serde_json::Value::String("***REDACTED***".to_string()));
            }
        }
    }
    let bearer_keys = if is_admin {
        bearer_key_service::list_all().await.map_err(|e| e.to_string())?
    } else {
        Vec::new()
    };
    Ok(serde_json::json!({
        "systemConfig": system_config,
        "bearerKeys": bearer_keys
    }))
}

/// Import servers/users from a mcp_settings.json string.
/// Admin-gated: the import can create users (including admins with known
/// passwords) — without this gate any local IPC caller could escalate in
/// multi-user (skipAuth=false) mode. Mirrors bearer_keys.rs require_admin.
#[tauri::command]
pub async fn import_settings(
    session: State<'_, SessionState>,
    json: String,
) -> Result<settings_import::ImportSummary, String> {
    require_access(&session, "settings").await?;
    // 上游 #1628 parity：导入是独立的特权动作——非 admin（无
    // allow_stdio_install）不得经导入绕过 stdio 创建门控（否则可导入
    // command/args 形配置在连接时以应用权限执行）。逐服务器在服务层校验。
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    settings_import::import_from_json_with_principal(&json, &principal)
        .await
        .map_err(|e| e.to_string())
}

type HeaderMapCfg = Option<std::collections::HashMap<String, String>>;

fn is_sensitive_name(lower_k: &str) -> bool {
    lower_k.contains("key")
        || lower_k.contains("token")
        || lower_k.contains("secret")
        || lower_k.contains("password")
        || lower_k.contains("auth")
}

/// Redact sensitive env vars / HTTP headers for export & copy.
/// Headers routinely carry `Authorization` / `X-Api-Key`; exporting them
/// verbatim would leak upstream credentials into the shared settings file.
/// Redact credential-bearing values from a stdio `args` list for the SHARED
/// export file: values following sensitive flags (`--header "Authorization:
/// …"`, `--api-key sk-…`) are the standard remote-MCP credential pattern and
/// land in mcp_settings.json verbatim otherwise. The COPY path deliberately
/// does NOT redact args — the user pasting their own config to another
/// machine needs working arguments.
fn redact_args_for_export(args: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(args.len());
    let mut redact_next = false;
    for a in args {
        let lower = a.to_lowercase();
        if redact_next && !a.starts_with('-') {
            redact_next = false;
            out.push("***REDACTED***".to_string());
            continue;
        }
        // A flag is never a flag's VALUE. Fall through to the inline-`=`
        // check — `--api-key=sk-…` in value position must still be redacted.
        redact_next = is_sensitive_flag(&lower) && a.contains('=') == false;
        // `--api-key=sk-…` inline form: redact the value part. Compute the
        // lowercase prefix from `a` itself — reusing a byte offset from `a`
        // against `lower` panics when to_lowercase() changes byte length.
        if !redact_next {
            if let Some(eq) = a.find('=') {
                let lower_prefix = a[..eq].to_lowercase();
                if is_sensitive_flag(&lower_prefix) {
                    out.push(format!("{}={}", &a[..eq + 1], "***REDACTED***"));
                    continue;
                }
            }
        }
        out.push(a.clone());
    }
    out
}

fn is_sensitive_flag(lower_arg: &str) -> bool {
    let flag = lower_arg.trim_start_matches('-');
    // `-H` / `-a` short aliases of --header/--api-key.
    flag == "h" || flag == "a"
        || flag.starts_with("header")
        || flag.starts_with("api-key")
        || flag.starts_with("apikey")
        || flag.starts_with("token")
        || flag.starts_with("secret")
        || flag.starts_with("password")
        || flag.starts_with("authorization")
}

fn redact_map(map: HeaderMapCfg) -> HeaderMapCfg {
    map.map(|env| {
        env.iter()
            .map(|(k, v)| {
                if is_sensitive_name(&k.to_lowercase()) {
                    (k.clone(), "***REDACTED***".to_string())
                } else {
                    (k.clone(), v.clone())
                }
            })
            .collect::<std::collections::HashMap<String, String>>()
    })
}

/// Get a single server's config for copying (no admin auth required).
/// Sensitive values (API keys, tokens) are redacted.
#[tauri::command]
pub async fn get_server_config_for_copy(session: tauri::State<'_, SessionState>, server_name: String) -> Result<serde_json::Value, String> {
    use crate::services::server_service;

    // Admin-gated: args pass through verbatim and stdio args routinely carry
    // inline credentials (--header "Authorization: …"); the export path
    // redacts them for the same reason. skipAuth default keeps the copy
    // button working for the single-user desktop (round 14 review).
    require_access(&session, "settings").await?;
    let server = server_service::get_by_name(&server_name)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Server '{}' not found", server_name))?;

    // Redact sensitive environment variables and headers for copy-out.
    let redacted_env = redact_map(server.env.clone());
    let redacted_headers = redact_map(server.headers.clone());
    // Proxy credentials never leave the machine in plaintext exports.
    let redacted_proxy = server.proxy.as_ref().map(|p| {
        let mut v = serde_json::to_value(p).unwrap_or_else(|_| serde_json::json!({}));
        if let Some(obj) = v.as_object_mut() {
            if let Some(pw) = obj.get("password").and_then(|x| x.as_str()) {
                if !pw.is_empty() {
                    obj.insert("password".to_string(), serde_json::json!("***REDACTED***"));
                }
            }
            if let Some(u) = obj.get("username").and_then(|x| x.as_str()) {
                if !u.is_empty() {
                    obj.insert("username".to_string(), serde_json::json!("***REDACTED***"));
                }
            }
        }
        v
    });
    // OpenAPI inline security credentials (header values, apiKey/bearer) are
    // redacted the same way; the spec URL/schema stay intact so the copy can
    // be re-imported and re-authenticated by the user.
    let redacted_openapi = server.openapi.as_ref().and_then(|o| {
        let mut v = serde_json::to_value(o).ok()?;
        if let Some(obj) = v.as_object_mut() {
            if let Some(h) = obj.get_mut("headers").and_then(|x| x.as_object_mut()) {
                if let Some(redacted) = redact_map(Some(
                    h.iter()
                        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                        .collect::<std::collections::HashMap<String, String>>(),
                )) {
                    if let Ok(rv) = serde_json::to_value(redacted) {
                        if let Some(rm) = rv.as_object() { *h = rm.clone(); }
                    }
                }
            }
            if let Some(sec) = obj.get_mut("security") {
                if let Ok(s) = serde_json::to_value(&*sec) {
                    let s = redact_secret_leaves(s);
                    *sec = serde_json::from_value(s).unwrap_or(serde_json::Value::Null);
                }
            }
        }
        Some(v)
    });
    // OAuth secrets/tokens never leave the machine in plaintext copies.
    let redacted_oauth = redact_oauth_for_export(server.oauth.as_ref());

    Ok(serde_json::json!({
        "mcpServers": {
            server.name: {
                "type": server.server_type,
                "description": server.description,
                "tags": server.tags,
                "command": server.command,
                "args": server.args,
                "env": redacted_env,
                "url": server.url,
                "disabled": !server.enabled,
                "headers": redacted_headers,
                "proxy": redacted_proxy,
                "openapi": redacted_openapi,
                "options": server.options,
                "perSessionClient": server.per_session_client,
                "startOnDemand": server.start_on_demand,
                "idleTimeoutMs": server.idle_timeout_ms,
                "enableKeepAlive": server.enable_keep_alive,
                "keepAliveInterval": server.keep_alive_interval,
                "passthroughHeaders": server.passthrough_headers,
                "protocolNegotiation": server.protocol_negotiation,
                "oauth": redacted_oauth,
            }
        }
    }))
}

/// Recursively replace string leaves under sensitive-looking keys.
/// OAuth secrets/tokens never leave the machine in plaintext (copy + export).
/// Endpoints/scopes/resource stay intact so the output can be re-imported and
/// re-authenticated via the authorization flow.
fn redact_oauth_for_export(oauth: Option<&crate::models::server::ServerOauthConfig>) -> serde_json::Value {
    let Some(o) = oauth else { return serde_json::Value::Null };
    let mut v = serde_json::to_value(o).unwrap_or_else(|_| serde_json::json!({}));
    if let Some(obj) = v.as_object_mut() {
        for key in ["clientSecret", "accessToken", "refreshToken"] {
            if let Some(s) = obj.get(key).and_then(|x| x.as_str()) {
                if !s.is_empty() {
                    obj.insert(key.to_string(), serde_json::json!("***REDACTED***"));
                }
            }
        }
    }
    v
}

fn redact_secret_leaves(v: serde_json::Value) -> serde_json::Value {
    match v {
        serde_json::Value::Object(map) => serde_json::Value::Object(
            map.into_iter()
                .map(|(k, val)| {
                    if is_sensitive_name(&k.to_lowercase()) && val.is_string() {
                        (k, serde_json::json!("***REDACTED***"))
                    } else {
                        (k, redact_secret_leaves(val))
                    }
                })
                .collect(),
        ),
        serde_json::Value::Array(a) => {
            serde_json::Value::Array(a.into_iter().map(redact_secret_leaves).collect())
        }
        other => other,
    }
}

/// Export current server/group/system config as a JSON string (mcp_settings.json compatible)
/// Requires admin access. Sensitive values (API keys, tokens) are redacted.
#[tauri::command]
pub async fn export_settings(session: State<'_, SessionState>) -> Result<String, String> {
    // 导出含他人 private 服务器的 command/args/url 与全量配置，仅 admin。
    require_admin(&session).await?;

    use crate::services::{group_service, server_service};
    use std::collections::HashMap;

    let servers = server_service::list_all().await.map_err(|e| e.to_string())?;
    let groups = group_service::list_all().await.map_err(|e| e.to_string())?;

    let mut mcp_servers: HashMap<String, serde_json::Value> = HashMap::new();
    for s in &servers {
        let redacted_env = redact_map(s.env.clone());
        let redacted_headers = redact_map(s.headers.clone());
        let redacted_proxy = s.proxy.as_ref().map(|p| {
            let mut v = serde_json::to_value(p).unwrap_or_else(|_| serde_json::json!({}));
            if let Some(obj) = v.as_object_mut() {
                if obj.get("password").and_then(|x| x.as_str()).is_some_and(|p| !p.is_empty()) {
                    obj.insert("password".to_string(), serde_json::json!("***REDACTED***"));
                }
                if obj.get("username").and_then(|x| x.as_str()).is_some_and(|u| !u.is_empty()) {
                    obj.insert("username".to_string(), serde_json::json!("***REDACTED***"));
                }
            }
            v
        });
        let redacted_openapi = s.openapi.as_ref().and_then(|o| {
            let mut v = serde_json::to_value(o).ok()?;
            if let Some(obj) = v.as_object_mut() {
                if let Some(h) = obj.get_mut("headers").and_then(|x| x.as_object_mut()) {
                    if let Some(redacted) = redact_map(Some(
                        h.iter()
                            .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                            .collect::<std::collections::HashMap<String, String>>(),
                    )) {
                        if let Ok(rv) = serde_json::to_value(redacted) {
                            if let Some(rm) = rv.as_object() { *h = rm.clone(); }
                        }
                    }
                }
                if let Some(sec) = obj.get_mut("security") {
                    if let Ok(sv) = serde_json::to_value(&*sec) {
                        *sec = serde_json::from_value(redact_secret_leaves(sv)).unwrap_or(serde_json::Value::Null);
                    }
                }
            }
            Some(v)
        });

        mcp_servers.insert(
            s.name.clone(),
            serde_json::json!({
                "type": s.server_type,
                "description": s.description,
                "tags": s.tags,
                "command": s.command,
                "args": redact_args_for_export(s.args.as_deref().unwrap_or(&[])),
                "env": redacted_env,
                "url": s.url,
                "disabled": !s.enabled,
                "headers": redacted_headers,
                "proxy": redacted_proxy,
                "openapi": redacted_openapi,
                "options": s.options,
                "perSessionClient": s.per_session_client,
                "startOnDemand": s.start_on_demand,
                "idleTimeoutMs": s.idle_timeout_ms,
                "enableKeepAlive": s.enable_keep_alive,
                "keepAliveInterval": s.keep_alive_interval,
                "passthroughHeaders": s.passthrough_headers,
                "protocolNegotiation": s.protocol_negotiation,
                // OAuth block redacted exactly like the copy path — export→
                // import must not silently drop the oauth configuration.
                "oauth": redact_oauth_for_export(s.oauth.as_ref()),
                // credentialTemplate 声明（无秘密值）：export→import 必须
                // round-trip，备份恢复不得静默丢失个人凭据槽位声明。
                "credentialTemplate": s.credential_template,
            }),
        );
    }

    let mut groups_map: HashMap<String, serde_json::Value> = HashMap::new();
    for g in &groups {
        groups_map.insert(g.name.clone(), serde_json::json!({ "servers": g.servers }));
    }

    let output = serde_json::json!({
        "mcpServers": mcp_servers,
        "groups": groups_map,
    });

    serde_json::to_string_pretty(&output).map_err(|e| e.to_string())
}

/// Show a native "Save As" dialog and write the given JSON text to the chosen
/// file. The Tauri webview cannot perform programmatic blob-URL downloads the
/// way a browser can, so the export "Download JSON" button routes here instead.
/// Returns the saved file path, or an error message (e.g. dialog cancelled).
#[tauri::command]
pub async fn save_settings_json(
    app: AppHandle,
    content: String,
    file_name: Option<String>,
    session: tauri::State<'_, crate::commands::auth::SessionState>,
) -> Result<String, String> {
    crate::commands::config::require_admin(&session).await?;
    let default_name = file_name.unwrap_or_else(|| "mcp_settings.json".to_string());
    // blocking_save_file parks the worker until the user answers the native
    // modal (potentially forever) — run it on the blocking pool so the async
    // runtime worker is never stalled.
    let app2 = app.clone();
    let file_path = tokio::task::spawn_blocking(move || {
        app2
            .dialog()
            .file()
            .add_filter("JSON", &["json"])
            .set_file_name(default_name)
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("dialog task failed: {e}"))?;

    let Some(file_path) = file_path else {
        // User cancelled the save dialog — surface as a non-fatal "no file" result.
        return Err("cancelled".to_string());
    };

    let path = file_path.into_path().map_err(|e| e.to_string())?;
    // 导出内容可含服务器 env 凭据/API key：同目录 tmp+rename 原子写
    //（崩溃不留半截 JSON），unix 0600（默认 0644 全局可读）。
    let tmp = path.with_extension(format!(
        "{}tmp-{}",
        path.extension()
            .map(|e| format!("{}.", e.to_string_lossy()))
            .unwrap_or_default(),
        uuid::Uuid::new_v4().simple()
    ));
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        f.write_all(content.as_bytes()).map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    std::fs::write(&tmp, content.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod dashboard_name_tests {
    use super::validate_dashboard_name;

    #[test]
    fn missing_key_is_noop() {
        assert_eq!(validate_dashboard_name(&serde_json::json!({})), Ok(None));
    }

    #[test]
    fn non_string_is_rejected() {
        for v in [
            serde_json::json!(123),
            serde_json::json!(true),
            serde_json::json!(null),
            serde_json::json!({"a": 1}),
            serde_json::json!([1]),
        ] {
            let cfg = serde_json::json!({ "dashboardName": v });
            assert!(validate_dashboard_name(&cfg).is_err());
        }
    }

    #[test]
    fn valid_name_is_trimmed() {
        let cfg = serde_json::json!({ "dashboardName": "  My Hub  " });
        assert_eq!(
            validate_dashboard_name(&cfg).unwrap(),
            Some("My Hub".to_string())
        );
    }

    #[test]
    fn exactly_100_chars_ok_101_rejected() {
        let ok = "字".repeat(100);
        let cfg = serde_json::json!({ "dashboardName": ok });
        assert!(validate_dashboard_name(&cfg).is_ok(), "100 CJK chars (chars().count, not bytes) must pass");
        let too_long = "字".repeat(101);
        let cfg = serde_json::json!({ "dashboardName": too_long });
        assert!(validate_dashboard_name(&cfg).is_err());
    }

    #[test]
    fn whitespace_padding_counts_after_trim() {
        // 99 chars padded with spaces to 199 total: trim first, then count.
        let padded = format!("{}{}", " ".repeat(99), "x".repeat(99));
        let cfg = serde_json::json!({ "dashboardName": padded });
        assert!(validate_dashboard_name(&cfg).is_ok());
        let padded_over = format!("{}{}", " ".repeat(99), "x".repeat(101));
        let cfg = serde_json::json!({ "dashboardName": padded_over });
        assert!(validate_dashboard_name(&cfg).is_err());
    }
}
