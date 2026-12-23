use crate::{
    auth as auth_util,
    services::{bearer_key_service, config_service, settings_import},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use crate::commands::auth::SessionState;

/// Get public configuration (skipAuth setting) without authentication
/// Validate + normalize an incoming `dashboardName` (origin serverController
/// parity: must be a string of at most 100 chars after trimming, stored
/// trimmed). `Ok(None)` = key absent (nothing to do). Extracted for unit
/// testing (review round 13).
pub(crate) fn validate_dashboard_name(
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

/// #1711: routing.jsonBodyLimit 保存期校验（语法 = http_server::parse_body_limit_value
/// 单一真源；范围 1kb–100mb）。非法值拒存，防「静默保存坏值」。
pub(crate) fn validate_json_body_limit(config: &serde_json::Value) -> Result<(), String> {
    let Some(v) = config.pointer("/routing/jsonBodyLimit") else {
        return Ok(()); // 未传 = 不校验（存量值不锁死）
    };
    match v.as_str().map(crate::services::http_server::parse_body_limit_value) {
        Some(Some(bytes))
            if (crate::services::http_server::BODY_LIMIT_MIN_BYTES
                ..=crate::services::http_server::BODY_LIMIT_MAX_BYTES)
                .contains(&bytes) => Ok(()),
        _ => Err(
            "routing.jsonBodyLimit must be a string between 1kb and 100mb (e.g. 512kb, 1mb, 1.5mb, 0.05gb)"
                .to_string(),
        ),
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

    // 上游 #1840：品牌资产元数据进公共配置（sha256 作版本参数；字节经
    // get_branding_asset_data 公共命令取）。
    let branding_meta = |kind: crate::models::branding::BrandingAssetKind| async move {
        crate::services::branding_service::get_metadata(kind)
            .await
            .ok()
            .flatten()
            .map(|m| serde_json::json!({ "sha256": m.sha256, "mimeType": m.mime_type }))
    };
    let branding = serde_json::json!({
        "logo": branding_meta(crate::models::branding::BrandingAssetKind::Logo).await,
        "favicon": branding_meta(crate::models::branding::BrandingAssetKind::Favicon).await,
    });

    Ok(serde_json::json!({
        "skipAuth": skip_auth,
        "multiUser": multi_user,
        "permissions": permissions,
        "dashboardName": dashboard_name,
        "branding": branding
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
    // settings 权限点可读（与 get_settings 同门）；载荷含秘密字段，非 admin
    // 一律脱敏（T2.2：与 get_settings 收口为同一 redact_system_config_secrets）。
    require_access(&session, "settings").await?;
    let is_admin = crate::services::data_scope::principal_from_session(&session)
        .await
        .map(|p| p.map(|p| p.is_admin).unwrap_or(false))
        .unwrap_or(false);
    let mut config = config_service::get().await.map_err(|e| e.to_string())?;
    if !is_admin {
        redact_system_config_secrets(&mut config);
    }
    // T5.2：adminMcp 返回 resolve 生效值（含 env 覆盖标记），不是原始配置。
    let admin_mcp = crate::services::admin_mcp::settings::resolved_admin_mcp_settings().await;
    config["adminMcp"] = serde_json::json!({
        "enabled": admin_mcp.enabled,
        "readOnly": admin_mcp.read_only,
        "envOverridden": admin_mcp.env_overridden,
    });
    Ok(config)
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
    crate::services::config_service::update_system_config_service(config).await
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
        redact_system_config_secrets(&mut system_config);
    }
    let bearer_keys = if is_admin {
        bearer_key_service::list_all().await.map_err(|e| e.to_string())?
    } else {
        Vec::new()
    };
    // T5.2：adminMcp 返回 resolve 生效值（含 env 覆盖标记），不是原始配置。
    let admin_mcp = crate::services::admin_mcp::settings::resolved_admin_mcp_settings().await;
    system_config["adminMcp"] = serde_json::json!({
        "enabled": admin_mcp.enabled,
        "readOnly": admin_mcp.read_only,
        "envOverridden": admin_mcp.env_overridden,
    });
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

/// 非 admin 可读 settings/systemConfig 时必须脱敏的秘密路径（JSON Pointer）。
/// 加脱敏点 = 本表加一行。
const SECRET_CONFIG_POINTERS: [&str; 1] = [
    "/smartRouting/llmProviderApiKey",
];
const REDACTED_PLACEHOLDER: &str = "***REDACTED***";

/// 就地脱敏 systemConfig 中的秘密叶子（键存在才替换，缺失不补造）。
pub fn redact_system_config_secrets(config: &mut serde_json::Value) {
    for pointer in SECRET_CONFIG_POINTERS {
        if let Some(v) = config.pointer_mut(pointer) {
            if !v.is_null() {
                *v = serde_json::Value::String(REDACTED_PLACEHOLDER.to_string());
            }
        }
    }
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
mod json_body_limit_tests {
    use super::validate_json_body_limit;

    /// #1711：保存期校验矩阵（语法 = parse_body_limit_value 单一真源）。
    #[test]
    fn validate_json_body_limit_matrix() {
        for bad in ["0", "512", "abc", "200mb"] {
            assert!(
                validate_json_body_limit(&serde_json::json!({"routing": {"jsonBodyLimit": bad}})).is_err(),
                "{bad} must be rejected"
            );
        }
        // 非字符串值拒
        assert!(validate_json_body_limit(&serde_json::json!({"routing": {"jsonBodyLimit": 1048576}})).is_err());
        // 合法值过（含边界与小数/gb 定案）
        for good in ["1kb", "100mb", "1.5mb", "0.05gb"] {
            assert!(
                validate_json_body_limit(&serde_json::json!({"routing": {"jsonBodyLimit": good}})).is_ok(),
                "{good} must be accepted"
            );
        }
        // 无该键 = 不校验
        assert!(validate_json_body_limit(&serde_json::json!({})).is_ok());
        assert!(validate_json_body_limit(&serde_json::json!({"routing": {}})).is_ok());
    }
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

#[cfg(test)]
mod redact_system_config_secrets_tests {
    use super::{redact_system_config_secrets, REDACTED_PLACEHOLDER};
    use serde_json::json;

    /// T2.2：脱敏点表驱动 4 用例（加脱敏点 = 表加一行 + 本测试加一行）。
    #[test]
    fn redact_system_config_secrets_table() {
        // ① 秘密键存在 → 被替换，其余键原样
        let mut both = json!({
            "smartRouting": { "llmProviderApiKey": "sk-secret", "model": "gpt" },
            "other": 1
        });
        redact_system_config_secrets(&mut both);
        assert_eq!(both["smartRouting"]["llmProviderApiKey"], json!(REDACTED_PLACEHOLDER));
        assert_eq!(both["smartRouting"]["model"], json!("gpt"), "非秘密键不得被改");
        assert_eq!(both["other"], json!(1));

        // ② 只存在其一 → 只替换该键，缺失键不补造
        let mut one = json!({ "smartRouting": { "llmProviderApiKey": "sk-secret" } });
        redact_system_config_secrets(&mut one);
        assert_eq!(one["smartRouting"]["llmProviderApiKey"], json!(REDACTED_PLACEHOLDER));

        // ③ 空对象 → 不补造任何键
        let mut empty = json!({});
        redact_system_config_secrets(&mut empty);
        assert_eq!(empty, json!({}), "空对象不得被补造秘密键");

        // ④ 键为 null → 不替换（保持 null，不补成占位符）
        let mut nulled = json!({ "smartRouting": { "llmProviderApiKey": null } });
        redact_system_config_secrets(&mut nulled);
        assert!(nulled["smartRouting"]["llmProviderApiKey"].is_null(), "null 值不得被替换成占位符");
    }
}
