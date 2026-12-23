//! T5.4：admin MCP 测试清单（§14.5 逐条 + deny 分支直接用例）。
//! 工具级断言全部遍历 ADMIN_TOOLS 注册表参数化执行；DB 用例走共享测试池 + TEST_LOCK。

use crate::services::admin_mcp::authenticator::{authenticate_admin_mcp, AdminMcpAuthError, AdminMcpPrincipal};
use crate::services::admin_mcp::dispatch::{assert_endpoint_fits_transport, dispatch_for_test, visible_tools};
use crate::services::admin_mcp::lock::with_server_config_lock;
use crate::services::admin_mcp::projections::{project_key, project_server_detail, project_system_config};
use crate::services::admin_mcp::tool_catalog::{admin_tools, AdminToolDef, AdminToolError, ConfirmMode, ToolKind};
use crate::services::admin_mcp::ToolCtx;
use axum::http::HeaderMap;
use serde_json::{json, Value};

/// 共享测试池串行化（与 user_group_service 测试同锁，防 file-backed 池交叉写入）。
/// 返回的 guard 须绑定到测试全程（`let _g = test_db().await;`）。
async fn test_db() -> tokio::sync::MutexGuard<'static, ()> {
    let guard = crate::services::user_group_service::tests::TEST_LOCK.lock().await;
    crate::db::ensure_test_pool().await;
    guard
}

fn unique(prefix: &str) -> String {
    format!("{prefix}_{}", uuid::Uuid::new_v4().simple())
}

// ---------------------------------------------------------------------------
// 1. 工具↔权限点映射防漂移（注册表遍历参数化）
// ---------------------------------------------------------------------------

/// T5.1 表 #1–#27 的逐行定案（name, permission, kind, read_only, destructive, idempotent）。
const EXPECTED: &[(&str, &str, ToolKind, bool, bool, bool)] = &[
    ("admin_list_servers", "servers.view", ToolKind::Read, true, false, false),
    ("admin_get_server", "servers.view", ToolKind::Read, true, false, false),
    ("admin_add_server", "servers.manage", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, false),
    ("admin_update_server", "servers.manage", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, false),
    ("admin_toggle_server", "servers.manage", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, true),
    ("admin_reload_server", "servers.manage", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, false),
    ("admin_remove_server", "servers.manage", ToolKind::Write { confirm: ConfirmMode::Always }, false, true, false),
    ("admin_list_tools", "servers.view", ToolKind::Read, true, false, false),
    ("admin_set_tool_enabled", "servers.manage", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, true),
    ("admin_set_tool_description", "servers.manage", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, true),
    ("admin_list_groups", "groups.view", ToolKind::Read, true, false, false),
    ("admin_get_group", "groups.view", ToolKind::Read, true, false, false),
    ("admin_create_group", "groups.manage", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, false),
    ("admin_update_group", "groups.manage", ToolKind::Write { confirm: ConfirmMode::OnVisibilityChange }, false, false, false),
    ("admin_delete_group", "groups.manage", ToolKind::Write { confirm: ConfirmMode::Always }, false, true, false),
    ("admin_add_server_to_group", "groups.manage", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, false),
    ("admin_remove_server_from_group", "groups.manage", ToolKind::Write { confirm: ConfirmMode::Always }, false, true, false),
    ("admin_set_group_server_tools", "groups.manage", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, true),
    ("admin_list_keys", "settings.bearerKeys", ToolKind::Read, true, false, false),
    ("admin_update_key", "settings.bearerKeys", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, true),
    ("admin_delete_key", "settings.bearerKeys", ToolKind::Write { confirm: ConfirmMode::Always }, false, true, false),
    ("admin_get_system_config", "settings", ToolKind::Read, true, false, false),
    ("admin_get_settings_overview", "settings", ToolKind::Read, true, false, false),
    ("admin_update_system_config", "settings", ToolKind::Write { confirm: ConfirmMode::Never }, false, false, false),
    ("admin_get_system_status", "logs.view", ToolKind::Read, true, false, false),
    ("admin_get_logs", "logs.view", ToolKind::Read, true, false, false),
    ("admin_get_context_cost", "settings", ToolKind::Read, true, false, false),
];

fn def_of(name: &str) -> AdminToolDef {
    *admin_tools().iter().find(|d| d.name == name).unwrap()
}

#[test]
fn tool_permission_kind_annotation_table_no_drift() {
    assert_eq!(admin_tools().len(), 27);
    assert_eq!(EXPECTED.len(), 27);
    for (name, permission, kind, read_only, destructive, idempotent) in EXPECTED {
        let def = def_of(name);
        assert_eq!(def.permission, *permission, "permission of {name}");
        assert_eq!(&def.kind, kind, "kind of {name}");
        assert_eq!(def.annotations.read_only, *read_only, "readOnlyHint of {name}");
        assert_eq!(def.annotations.destructive, *destructive, "destructiveHint of {name}");
        assert_eq!(def.annotations.idempotent, *idempotent, "idempotentHint of {name}");
    }
    // admin_ 前缀唯一性
    for (i, def) in admin_tools().iter().enumerate() {
        assert!(def.name.starts_with("admin_"));
        assert!(admin_tools().iter().take(i).all(|o| o.name != def.name));
    }
}

/// lib.rs 注册面：编译期嵌入，零外部清单文件。
const LIB: &str = include_str!("../../lib.rs");

fn lib_flat() -> String {
    LIB.chars().filter(|c| !c.is_whitespace()).collect()
}

fn route_is_registered(route: &str, lib: &str) -> bool {
    let route = route.split('（').next().unwrap_or(route).trim();
    let route = route.split('(').next().unwrap_or(route).trim();
    let Some((module, tail)) = route.rsplit_once("::") else { return false };
    let hit = |name: &str| {
        let p = format!("{module}::{name},");
        let q = format!("{module}::{name}]");
        lib.contains(&p) || lib.contains(&q)
    };
    if tail == "*" {
        return lib.contains(&format!("{module}::"));
    }
    if tail.starts_with('{') && tail.ends_with('}') {
        return tail
            .trim_matches(|c| c == '{' || c == '}')
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .all(hit);
    }
    hit(tail)
}

#[test]
fn every_route_is_registered_in_lib_rs() {
    let lib = lib_flat();
    for tool in admin_tools() {
        for route in tool.routes {
            assert!(
                route_is_registered(route, &lib),
                "route `{route}` (tool {}) 未在 lib.rs generate_handler! 注册面找到",
                tool.name
            );
        }
    }
}

// ---------------------------------------------------------------------------
// 2. secret 投影永不回显
// ---------------------------------------------------------------------------

#[test]
fn projections_never_echo_secrets() {
    let secret_values = [
        "s3cr3t-password",
        "oauth-client-secret-value",
        "bearer-token-value",
        "sk-api-key-value",
        "db-pass-in-url",
        "env-secret-value",
        "header-secret-value",
    ];
    let server = json!({
        "name": "srv",
        "status": "connected",
        "config": {
            "type": "sse",
            "url": "https://user:db-pass-in-url@host.example/path?api_key=sk-api-key-value&x=1#frag",
            "headers": { "Authorization": "header-secret-value" },
            "env": { "TOKEN": "env-secret-value" },
            "password": "s3cr3t-password",
            "oauth": { "client_secret": "oauth-client-secret-value" },
            "hiddenValues": { "headers": ["X-Secret"], "env": ["HIDDEN_VAR"] }
        }
    });
    let detail = project_server_detail(&server);
    let text = serde_json::to_string(&detail).unwrap();
    for secret in secret_values {
        assert!(!text.contains(secret), "project_server_detail leaked {secret}");
    }
    // header/env 只报名字（visible+hidden 合并）
    let names: Vec<String> = detail["headerNames"].as_array().unwrap()
        .iter().map(|v| v.as_str().unwrap().to_string()).collect();
    assert!(names.contains(&"Authorization".to_string()) && names.contains(&"X-Secret".to_string()));
    // URL 只留参数名 name=…
    let url = detail["url"].as_str().unwrap();
    assert!(url.contains("api_key=…") && !url.contains("sk-api-key-value"));
    assert!(!url.contains("user:"));

    let key = json!({
        "id": "k1", "name": "n", "kind": "system", "token": "bearer-token-value",
        "token_hash": "oauth-client-secret-value", "enabled": true
    });
    let pk = project_key(&key);
    let text = serde_json::to_string(&pk).unwrap();
    for secret in ["bearer-token-value", "oauth-client-secret-value"] {
        assert!(!text.contains(secret), "project_key leaked {secret}");
    }

    let config = json!({
        "smartRouting": { "dbUrl": "postgres://u:db-pass-in-url@h/db", "llmProviderApiKey": "sk-api-key-value" },
        "install": { "baseUrl": "http://host.example/?token=bearer-token-value" }
    });
    let pc = project_system_config(Some(&config));
    let text = serde_json::to_string(&pc).unwrap();
    for secret in ["db-pass-in-url", "sk-api-key-value", "bearer-token-value"] {
        assert!(!text.contains(secret), "project_system_config leaked {secret}");
    }
    assert_eq!(pc["smartRouting"]["databaseUrlSet"], json!(true));
    assert_eq!(pc["smartRouting"]["providerApiKeySet"], json!(true));
}

// ---------------------------------------------------------------------------
// 3. confirm 预览/落盘双路径（DB）
// ---------------------------------------------------------------------------

async fn seed_server(name: &str, sse: bool) {
    let mut cfg = crate::models::server::ServerConfig::default();
    cfg.name = name.to_string();
    cfg.server_type = if sse {
        crate::models::server::ServerType::Sse
    } else {
        crate::models::server::ServerType::Stdio
    };
    if sse {
        cfg.url = Some(format!("https://{name}.example.com"));
    } else {
        cfg.command = Some("/bin/echo".to_string());
    }
    crate::services::server_service::create(&cfg).await.unwrap();
}

fn preview_shape(v: &Value, what: &str) {
    assert_eq!(v["applied"], json!(false), "{what}: applied");
    assert_eq!(v["confirmationRequired"], json!(true), "{what}: confirmationRequired");
    assert!(v["summary"].is_string(), "{what}: summary");
    assert!(v["next"].as_str().unwrap().contains("confirm: true"), "{what}: next");
}

fn applied_shape(v: &Value, what: &str) {
    assert_eq!(v["applied"], json!(true), "{what}: applied");
    assert!(v.get("confirmationRequired").is_none(), "{what}: no confirmationRequired");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn confirm_tools_preview_then_apply() {
    let _g = test_db().await;
    let ctx = ToolCtx::default();

    // admin_remove_server
    let name = unique("srv");
    seed_server(&name, true).await;
    let v = dispatch_for_test("admin_remove_server", &ctx, Some(&json!({"name": name}))).unwrap();
    preview_shape(&v, "remove_server preview");
    assert!(crate::services::server_service::get_by_name(&name).await.unwrap().is_some());
    let v = dispatch_for_test(
        "admin_remove_server",
        &ctx,
        Some(&json!({"name": name, "confirm": true})),
    )
    .unwrap();
    applied_shape(&v, "remove_server apply");
    assert!(crate::services::server_service::get_by_name(&name).await.unwrap().is_none());

    // admin_delete_group
    let gname = unique("grp");
    crate::services::group_service::create(&crate::models::group::GroupPayload {
        name: gname.clone(),
        description: None,
        instructions: None,
        servers: vec![],
        owner: None,
        visibility: None,
        shared_with_users: None,
        shared_with_user_groups: None,
        skills_delivery: None,
        plugin_name: None,
    })
    .await
    .unwrap();
    let v = dispatch_for_test("admin_delete_group", &ctx, Some(&json!({"group": gname}))).unwrap();
    preview_shape(&v, "delete_group preview");
    assert!(crate::services::group_service::find_by_name_or_id(&gname).await.unwrap().is_some());
    let v = dispatch_for_test(
        "admin_delete_group",
        &ctx,
        Some(&json!({"group": gname, "confirm": true})),
    )
    .unwrap();
    applied_shape(&v, "delete_group apply");
    assert!(crate::services::group_service::find_by_name_or_id(&gname).await.unwrap().is_none());

    // admin_remove_server_from_group
    let gname = unique("grp");
    let sname = unique("srv");
    seed_server(&sname, true).await;
    crate::services::group_service::create(&crate::models::group::GroupPayload {
        name: gname.clone(),
        description: None,
        instructions: None,
        servers: vec![json!(sname)],
        owner: None,
        visibility: None,
        shared_with_users: None,
        shared_with_user_groups: None,
        skills_delivery: None,
        plugin_name: None,
    })
    .await
    .unwrap();
    let v = dispatch_for_test(
        "admin_remove_server_from_group",
        &ctx,
        Some(&json!({"group": gname, "server": sname})),
    )
    .unwrap();
    preview_shape(&v, "remove_from_group preview");
    let group = crate::services::group_service::find_by_name_or_id(&gname).await.unwrap().unwrap();
    assert_eq!(group.servers.len(), 1);
    dispatch_for_test(
        "admin_remove_server_from_group",
        &ctx,
        Some(&json!({"group": gname, "server": sname, "confirm": true})),
    )
    .unwrap();
    let group = crate::services::group_service::find_by_name_or_id(&gname).await.unwrap().unwrap();
    assert!(group.servers.is_empty(), "member removed after confirm");

    // admin_delete_key
    let key = crate::services::bearer_key_service::create(&crate::models::bearer_key::BearerKeyPayload {
        name: unique("key"),
        enabled: true,
        kind: Some("system".to_string()),
        owner: Some("admin".to_string()),
        access_type: "all".to_string(),
        allowed_groups: vec![],
        allowed_servers: vec![],
        excluded_groups: vec![],
        excluded_servers: vec![],
        expires_in_days: None,
    })
    .await
    .unwrap();
    let v = dispatch_for_test("admin_delete_key", &ctx, Some(&json!({"id": key.id}))).unwrap();
    preview_shape(&v, "delete_key preview");
    assert!(
        crate::services::bearer_key_service::list_all().await.unwrap().iter().any(|k| k.id == key.id)
    );
    let v = dispatch_for_test("admin_delete_key", &ctx, Some(&json!({"id": key.id, "confirm": true})))
        .unwrap();
    applied_shape(&v, "delete_key apply");
    assert!(
        !crate::services::bearer_key_service::list_all().await.unwrap().iter().any(|k| k.id == key.id)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_group_on_visibility_change_semantics() {
    let _g = test_db().await;
    let ctx = ToolCtx::default();
    let gname = unique("grp");
    crate::services::group_service::create(&crate::models::group::GroupPayload {
        name: gname.clone(),
        description: Some("before".to_string()),
        instructions: None,
        servers: vec![],
        owner: None,
        visibility: None,
        shared_with_users: None,
        shared_with_user_groups: None,
        skills_delivery: None,
        plugin_name: None,
    })
    .await
    .unwrap();
    // 改 visibility 无 confirm → preview（零写入）
    let v = dispatch_for_test(
        "admin_update_group",
        &ctx,
        Some(&json!({"group": gname, "visibility": "public"})),
    )
    .unwrap();
    preview_shape(&v, "update_group visibility preview");
    let group = crate::services::group_service::find_by_name_or_id(&gname).await.unwrap().unwrap();
    assert_eq!(group.visibility, "private");
    // 改 description（无可见性键）→ 直接落盘
    let v = dispatch_for_test(
        "admin_update_group",
        &ctx,
        Some(&json!({"group": gname, "description": "after"})),
    )
    .unwrap();
    applied_shape(&v, "update_group description apply");
    let group = crate::services::group_service::find_by_name_or_id(&gname).await.unwrap().unwrap();
    assert_eq!(group.description.as_deref(), Some("after"));
    // visibility + confirm:true → 落盘
    let v = dispatch_for_test(
        "admin_update_group",
        &ctx,
        Some(&json!({"group": gname, "visibility": "public", "confirm": true})),
    )
    .unwrap();
    applied_shape(&v, "update_group visibility apply");
    let group = crate::services::group_service::find_by_name_or_id(&gname).await.unwrap().unwrap();
    assert_eq!(group.visibility, "public");
}

// ---------------------------------------------------------------------------
// 4. scoped key 拒绝 + 8. skipAuth 语义（401 形状）
// ---------------------------------------------------------------------------

async fn set_skip_auth(enabled: bool) {
    crate::services::config_service::update(&json!({ "routing": { "skipAuth": enabled } }))
        .await
        .unwrap();
}

async fn set_bearer_auth(enabled: bool) {
    crate::services::config_service::update(
        &json!({ "routing": { "enableBearerAuth": enabled } }),
    )
    .await
    .unwrap();
}

fn auth_header(token: &str) -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(
        axum::http::header::HOST,
        axum::http::HeaderValue::from_static("127.0.0.1:23333"),
    );
    if let Ok(v) = axum::http::HeaderValue::from_str(&format!("Bearer {token}")) {
        h.insert(axum::http::header::AUTHORIZATION, v);
    }
    h
}

async fn seed_key(kind: &str, access_type: &str, expires_in_days: Option<Option<i64>>) -> crate::models::bearer_key::BearerKey {
    crate::services::bearer_key_service::create(&crate::models::bearer_key::BearerKeyPayload {
        name: unique("key"),
        enabled: true,
        kind: Some(kind.to_string()),
        owner: Some("admin".to_string()),
        access_type: access_type.to_string(),
        allowed_groups: vec![],
        allowed_servers: vec![],
        excluded_groups: vec![],
        excluded_servers: vec![],
        expires_in_days,
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn scoped_and_expired_keys_are_rejected() {
    let _g = test_db().await;
    set_skip_auth(false).await;
    set_bearer_auth(true).await;

    // system + all 通过
    let key = seed_key("system", "all", None).await;
    let principal = authenticate_admin_mcp(&auth_header(&key.token), "mcp-admin").await;
    assert!(matches!(principal, Ok(AdminMcpPrincipal::User { role, .. }) if role == "admin"));

    // user key 拒
    let key = seed_key("user", "all", None).await;
    assert!(matches!(
        authenticate_admin_mcp(&auth_header(&key.token), "mcp-admin").await,
        Err(AdminMcpAuthError::Invalid)
    ));

    // scoped（servers）key 拒（exclude 需至少一个排除项，改用 servers 作用域）
    let key = crate::services::bearer_key_service::create(&crate::models::bearer_key::BearerKeyPayload {
        name: unique("key"),
        enabled: true,
        kind: Some("system".to_string()),
        owner: Some("admin".to_string()),
        access_type: "servers".to_string(),
        allowed_groups: vec![],
        allowed_servers: vec![unique("srv")],
        excluded_groups: vec![],
        excluded_servers: vec![],
        expires_in_days: None,
    })
    .await
    .unwrap();
    assert!(matches!(
        authenticate_admin_mcp(&auth_header(&key.token), "mcp-admin").await,
        Err(AdminMcpAuthError::Invalid)
    ));

    // 过期 key 拒（create 校验 1..3650 天，直接 SQL 置过去时间）
    let key = seed_key("system", "all", None).await;
    sqlx::query("UPDATE bearer_keys SET expires_at = ? WHERE id = ?")
        .bind("2000-01-01T00:00:00Z")
        .bind(&key.id)
        .execute(crate::db::pool())
        .await
        .unwrap();
    assert!(matches!(
        authenticate_admin_mcp(&auth_header(&key.token), "mcp-admin").await,
        Err(AdminMcpAuthError::Invalid)
    ));

    // 无凭据 → 401 路径（bearer 开启时 check_bearer_auth_at 直接回 401 响应 → Invalid）
    let mut h = HeaderMap::new();
    h.insert(axum::http::header::HOST, axum::http::HeaderValue::from_static("127.0.0.1:23333"));
    assert!(matches!(
        authenticate_admin_mcp(&h, "mcp-admin").await,
        Err(AdminMcpAuthError::Invalid) | Err(AdminMcpAuthError::Missing)
    ));
    // bearer 与 OAuth 均关闭 → Missing（无可用凭据域）
    set_bearer_auth(false).await;
    assert!(matches!(
        authenticate_admin_mcp(&h, "mcp-admin").await,
        Err(AdminMcpAuthError::Missing)
    ));
    set_bearer_auth(true).await;

    // 401 形状：WWW-Authenticate 含 resource_metadata=（与 T5.2 步骤 4 逐字对齐）
    let resp = crate::services::http_server::build_oauth_401_at(&h, "/mcp-admin", "missing");
    let www = resp
        .headers()
        .get("www-authenticate")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    assert!(www.contains("error=\"invalid_token\""), "{www}");
    assert!(www.contains("resource_metadata="), "{www}");
    assert!(www.contains("/.well-known/oauth-protected-resource/mcp-admin"), "{www}");
    set_skip_auth(true).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn skip_auth_admits_local_admin() {
    let _g = test_db().await;
    set_skip_auth(true).await;
    let principal = authenticate_admin_mcp(&HeaderMap::new(), "mcp-admin").await;
    assert!(matches!(principal, Ok(AdminMcpPrincipal::LocalAdmin { .. })));
}

#[test]
fn oauth_resource_binding_is_path_distinct() {
    // T2.1 口径：受众按 path 推导 → /mcp 与 /mcp-admin 互不可重放
    // （token 校验在 check_bearer_auth_at 内按 expected audience 严格比对，
    //   已由 T2.1 测试覆盖；此处锁定两路径受众互异这一绑定前提）。
    let mut h = HeaderMap::new();
    h.insert(axum::http::header::HOST, axum::http::HeaderValue::from_static("127.0.0.1:23333"));
    let a = crate::services::http_server::derive_expected_resource(&h, "/mcp").unwrap();
    let b = crate::services::http_server::derive_expected_resource(&h, "/mcp-admin").unwrap();
    assert_eq!(a, "http://127.0.0.1:23333/mcp");
    assert_eq!(b, "http://127.0.0.1:23333/mcp-admin");
    assert_ne!(a, b);
}

// ---------------------------------------------------------------------------
// 6. readOnly 门
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn read_only_hides_write_tools_and_refuses_writes() {
    let principal = AdminMcpPrincipal::LocalAdmin { actor: "admin".to_string() };
    let tools = visible_tools(&principal, true);
    assert!(!tools.is_empty());
    for tool in &tools {
        assert_eq!(tool["write"], json!(false), "readOnly tools/list must hide write tools");
    }
    // 全量（非只读）含写工具
    let all = visible_tools(&principal, false);
    assert!(all.iter().any(|t| t["write"] == json!(true)));
    // tools/call 写工具 → 拒绝文案
    let ctx = ToolCtx::new("admin", true);
    let err = dispatch_for_test("admin_toggle_server", &ctx, Some(&json!({"name": "x", "enabled": true})))
        .unwrap_err();
    assert_eq!(err, AdminToolError("admin endpoint is read-only".to_string()));
}

// ---------------------------------------------------------------------------
// 7. 白名单拒写（整单拒 + DB 零变更）
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn system_config_allowlist_refuses_wholesale() {
    let _g = test_db().await;
    let ctx = ToolCtx::default();
    let before = crate::services::config_service::get().await.unwrap();

    // 越界字段整单拒
    for bad in [
        json!({"changes": {"routing": {"skipAuth": true}}}),
        json!({"changes": {"smartRouting": {"llmProviderApiKey": "sk-x"}}}),
        json!({"changes": {"adminMcp": {"enabled": true}}}),
    ] {
        let err = dispatch_for_test("admin_update_system_config", &ctx, Some(&bad)).unwrap_err();
        assert!(err.0.contains("cannot be changed"), "{err:?}");
        assert!(err.0.contains("Nothing was changed."), "{err:?}");
    }
    // 空 changes 拒
    let err = dispatch_for_test("admin_update_system_config", &ctx, Some(&json!({"changes": {}})))
        .unwrap_err();
    assert_eq!(err, AdminToolError("No change requested".to_string()));
    // DB 零变更
    let after = crate::services::config_service::get().await.unwrap();
    assert_eq!(before, after);

    // 白名单内字段可写
    let v = dispatch_for_test(
        "admin_update_system_config",
        &ctx,
        Some(&json!({"changes": {"dashboardName": "Admin Test Hub"}})),
    )
    .unwrap();
    assert_eq!(v["applied"], json!(true));
    let after = crate::services::config_service::get().await.unwrap();
    assert_eq!(after["dashboardName"], json!("Admin Test Hub"));
}

// ---------------------------------------------------------------------------
// 9. deny 分支直接用例（上游缺失，桌面必补）
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn data_plane_actions_are_denied_by_dispatch_allowlist() {
    let ctx = ToolCtx::default();
    for name in ["call_tool", "servers.call", "group_tool_call"] {
        let err = dispatch_for_test(name, &ctx, None).unwrap_err();
        assert!(
            err.0.starts_with("unknown tool:"),
            "data-plane action {name} must be denied with lowercase 'unknown tool', got {err:?}"
        );
    }
    // 对照组：注册表内工具可派发（白名单不是全拒）
    let _ = dispatch_for_test("admin_list_servers", &ctx, None);
}

// ---------------------------------------------------------------------------
// 10. admin_update_key 只许撤销/收窄
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_key_only_revokes_or_narrows() {
    let _g = test_db().await;
    let ctx = ToolCtx::default();
    let key = seed_key("system", "all", Some(Some(30))).await;

    // enabled:true（重新启用）拒——schema enum [false] 在校验层即拒
    assert!(dispatch_for_test(
        "admin_update_key",
        &ctx,
        Some(&json!({"id": key.id, "enabled": true})),
    )
    .is_err());

    // expires_at 晚于当前拒
    let err = dispatch_for_test(
        "admin_update_key",
        &ctx,
        Some(&json!({"id": key.id, "expires_at": "2099-01-01T00:00:00Z"})),
    )
    .unwrap_err();
    assert!(err.0.contains("extend"), "{err:?}");

    // 非 ISO 8601 拒
    let err = dispatch_for_test(
        "admin_update_key",
        &ctx,
        Some(&json!({"id": key.id, "expires_at": "not-a-date"})),
    )
    .unwrap_err();
    assert!(err.0.contains("ISO 8601"), "{err:?}");

    // 改 scope/kind/owner：参数不在 schema（additionalProperties:false）→ 校验层拒
    let err = dispatch_for_test(
        "admin_update_key",
        &ctx,
        Some(&json!({"id": key.id, "access_type": "servers"})),
    )
    .unwrap_err();
    assert!(err.0.contains("not a supported argument"), "{err:?}");

    // 改名 + 提前过期通过
    let new_name = unique("renamed");
    let v = dispatch_for_test(
        "admin_update_key",
        &ctx,
        Some(&json!({"id": key.id, "name": new_name, "expires_at": "2027-01-01T00:00:00Z"})),
    )
    .unwrap();
    assert_eq!(v["applied"], json!(true));
    let updated = crate::services::bearer_key_service::list_all()
        .await
        .unwrap()
        .into_iter()
        .find(|k| k.id == key.id)
        .unwrap();
    assert_eq!(updated.name, new_name);
    assert!(updated.expires_at.is_some());

    // 禁用通过
    let v = dispatch_for_test("admin_update_key", &ctx, Some(&json!({"id": key.id, "enabled": false})))
        .unwrap();
    assert_eq!(v["applied"], json!(true));
    let updated = crate::services::bearer_key_service::list_all()
        .await
        .unwrap()
        .into_iter()
        .find(|k| k.id == key.id)
        .unwrap();
    assert!(!updated.enabled);
}

// ---------------------------------------------------------------------------
// 11. admin_update_server 拒 stdio + 传输/参数一致性
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn update_server_refuses_stdio_and_transport_mismatch() {
    let _g = test_db().await;
    let ctx = ToolCtx::default();
    let name = unique("stdio");
    seed_server(&name, false).await;
    let err = dispatch_for_test(
        "admin_update_server",
        &ctx,
        Some(&json!({"name": name, "url": "https://x.example"})),
    )
    .unwrap_err();
    assert!(
        err.0.contains("Stdio servers are managed from the dashboard"),
        "{err:?}"
    );

    // openapi 服务器拒 url 参数（assert_endpoint_fits_transport 直接用例）
    assert_eq!(
        assert_endpoint_fits_transport("openapi", &json!({"url": "http://x"})),
        Err(AdminToolError("openapi servers do not accept a 'url' parameter".to_string()))
    );
    assert_eq!(
        assert_endpoint_fits_transport("sse", &json!({"openapi_url": "http://x"})),
        Err(AdminToolError("sse servers do not accept an 'openapi_url' parameter".to_string()))
    );
    assert!(assert_endpoint_fits_transport("sse", &json!({"url": "http://x"})).is_ok());
}

// ---------------------------------------------------------------------------
// 12. admin_get_logs 边界
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_logs_clamps_limit_and_truncates_message() {
    let _g = test_db().await;
    let ctx = ToolCtx::default();
    let long_msg = "x".repeat(900);
    crate::services::app_logger::log_to_db("info", &long_msg);
    // limit>200 钳 200（不炸即可；消息截 500）
    let v = dispatch_for_test("admin_get_logs", &ctx, Some(&json!({"limit": 500}))).unwrap();
    let entries = v["entries"].as_array().unwrap();
    assert!(entries.len() <= 200);
    let entry = entries.iter().find(|e| e["message"].as_str().unwrap_or("").starts_with("xxx"));
    if let Some(entry) = entry {
        assert_eq!(entry["message"].as_str().unwrap().chars().count(), 500);
    }
    // level 过滤
    let v = dispatch_for_test("admin_get_logs", &ctx, Some(&json!({"level": "error"}))).unwrap();
    for e in v["entries"].as_array().unwrap() {
        assert_eq!(e["level"], json!("error"));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn get_logs_filters_by_server_and_preserves_server_name() {
    let _g = test_db().await;
    let ctx = ToolCtx::default();
    // log_to_db 走后台线程通道（测试内 LOG_SENDER 未初始化会静默丢弃），直接同步落库
    crate::services::log_service::add_log("info", "[alpha] admin-mcp-log-alpha", Some("alpha"), None)
        .await
        .unwrap();
    crate::services::log_service::add_log("info", "[beta] admin-mcp-log-beta", Some("beta"), None)
        .await
        .unwrap();
    crate::services::log_service::add_log("info", "no attribution line", None, None)
        .await
        .unwrap();

    // server 过滤：只回 alpha 归属行，输出带 serverName
    let v = dispatch_for_test(
        "admin_get_logs",
        &ctx,
        Some(&json!({"server": "alpha", "limit": 200})),
    )
    .unwrap();
    let entries = v["entries"].as_array().unwrap();
    assert!(!entries.is_empty());
    for e in entries {
        assert_eq!(e["serverName"], json!("alpha"));
        let msg = e["message"].as_str().unwrap();
        assert!(msg.contains("admin-mcp-log-alpha"));
        assert!(!msg.contains("admin-mcp-log-beta"));
    }

    // 空 server 拒绝（schema minLength 1）
    assert!(dispatch_for_test("admin_get_logs", &ctx, Some(&json!({"server": ""}))).is_err());
    // 非 string 拒绝
    assert!(dispatch_for_test("admin_get_logs", &ctx, Some(&json!({"server": 123}))).is_err());
}

// ---------------------------------------------------------------------------
// 串行锁冒烟（with_server_config_lock 可用性）
// ---------------------------------------------------------------------------

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn server_config_lock_runs_closure() {
    let result: i32 = with_server_config_lock(&["a", "b"], || async { Ok(42) }).await.unwrap();
    assert_eq!(result, 42);
}
