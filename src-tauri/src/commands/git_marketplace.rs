//! T16.3（上游 #1883）：Git 插件市场 Tauri 命令面（admin 门控）。
//!
//! 上游为 dashboard HTTP 路由（authenticatedRouter + requireAdmin）；
//! 桌面前端走 Tauri invoke，故落为命令。导出 zip 返回字节，由前端经
//! 系统保存对话框写盘。

use serde_json::{json, Value};
use tauri::State;

use crate::commands::auth::SessionState;
use crate::services::git_marketplace::{
    change_target, public_target, read_target, GitMarketplaceError, GitTargetInput,
};
use crate::services::plugin_marketplace::{
    build_git_marketplace, build_plugin_snapshots, marketplace_plugin_name, marketplace_base,
    SkillLibrary,
};

fn err_code(e: &GitMarketplaceError) -> &'static str {
    match e {
        GitMarketplaceError::Conflict => "conflict",
        GitMarketplaceError::Invalid => "invalid",
        GitMarketplaceError::BranchExists => "branchExists",
        GitMarketplaceError::Io(_) => "failure",
    }
}

async fn require_admin(session: &State<'_, SessionState>) -> Result<(), String> {
    crate::commands::config::require_admin(&session).await
}

async fn load_group(id: &str) -> Result<crate::models::group::Group, Value> {
    crate::services::group_service::find_by_name_or_id(id)
        .await
        .map_err(|e| Value::String(e.to_string()))?
        .filter(|g| g.id == id)
        .ok_or_else(|| Value::String("group not found".into()))
}

async fn skill_library() -> Result<(SkillLibrary, String, Option<String>), Value> {
    let app = crate::mcp::progress::get_app_handle()
        .ok_or_else(|| json!({ "success": false, "code": "unavailable" }))?;
    let skills = crate::services::skill_service::list_library(app)
        .await
        .map_err(|e| json!({ "success": false, "code": "unavailable", "message": e.to_string() }))?;
    let root = crate::services::skill_service::library_dir(app)
        .map_err(|e| json!({ "success": false, "code": "unavailable", "message": e.to_string() }))?;
    let config = crate::services::config_service::get_strict()
        .await
        .map_err(|e| json!({ "success": false, "code": "unavailable", "message": e.to_string() }))?;
    let raw_base = config
        .get("install")
        .and_then(|i| i.get("baseUrl"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let base = marketplace_base(raw_base)
        .ok_or_else(|| json!({ "success": false, "code": "marketplaceUrl" }))?;
    let bearer_enabled = config
        .get("routing")
        .and_then(|r| r.get("enableBearerAuth"))
        .and_then(Value::as_bool)
        .or_else(|| config.get("bearerKeyEnabled").and_then(Value::as_bool))
        .unwrap_or(false);
    if !bearer_enabled {
        return Err(json!({ "success": false, "code": "bearerAuthDisabled" }));
    }
    let header = config
        .get("routing")
        .and_then(|r| r.get("bearerAuthHeaderName"))
        .and_then(Value::as_str)
        .unwrap_or("authorization")
        .to_string();
    // #1930 pluginTokenHeader：OAuth 优先（动态注册免鉴权）时省略静态凭据头，
    // 让客户端首个 401 发现 OAuth。
    let oauth_enabled = config
        .get("oauthServer")
        .and_then(|o| o.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let reg_enabled = config
        .get("oauthServer")
        .and_then(|o| o.get("dynamicRegistration"))
        .and_then(|d| d.get("enabled"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let reg_requires_auth = config
        .get("oauthServer")
        .and_then(|o| o.get("dynamicRegistration"))
        .and_then(|d| d.get("requiresAuthentication"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let uses_oauth = header.trim().eq_ignore_ascii_case("authorization")
        && oauth_enabled
        && reg_enabled
        && !reg_requires_auth;
    let header_opt = if uses_oauth { None } else { Some(header) };
    Ok((SkillLibrary::new(skills, root), base, header_opt))
}

/// 解析仓库地址（SSRF 校验 + 取首个 IP 钉住）。
async fn resolve_address(repository: &str) -> Result<String, Value> {
    let cidrs = crate::services::git_marketplace::ssrf_allowed_cidrs().await;
    let addrs = crate::services::ssrf_guard::assert_safe_url(repository, &cidrs)
        .await
        .map_err(|_| json!({ "success": false, "code": "invalid" }))?;
    Ok(addrs
        .first()
        .map(|a| a.ip().to_string())
        .ok_or_else(|| json!({ "success": false, "code": "invalid" }))?)
}

fn map_err(e: GitMarketplaceError) -> Value {
    json!({ "success": false, "code": err_code(&e), "message": e.to_string() })
}

#[tauri::command]
pub async fn git_marketplace_read(
    session: State<'_, SessionState>,
    id: String,
) -> Result<Value, Value> {
    require_admin(&session).await?;
    let app = crate::mcp::progress::get_app_handle().ok_or_else(|| Value::String("app not ready".into()))?;
    let saved = read_target(app, &id).map_err(|e| Value::String(e.to_string()))?;
    Ok(json!({ "success": true, "data": public_target(saved.as_ref()) }))
}

#[tauri::command]
pub async fn git_marketplace_save(
    session: State<'_, SessionState>,
    id: String,
    input: GitTargetInput,
) -> Result<Value, Value> {
    require_admin(&session).await?;
    let app = crate::mcp::progress::get_app_handle().ok_or_else(|| Value::String("app not ready".into()))?;
    let repository = input.repository.clone().unwrap_or_default();
    let address = resolve_address(&repository).await.map_err(|v| v)?;
    let result = tokio::task::spawn_blocking(move || {
        change_target(app, &id, "save", &input, &address, || {})
    })
    .await
    .map_err(|e| Value::String(e.to_string()))?
    .map_err(map_err)?;
    Ok(json!({ "success": true, "data": result }))
}

#[tauri::command]
pub async fn git_marketplace_delete(
    session: State<'_, SessionState>,
    id: String,
    revision: String,
) -> Result<Value, Value> {
    require_admin(&session).await?;
    let app = crate::mcp::progress::get_app_handle().ok_or_else(|| Value::String("app not ready".into()))?;
    let input = GitTargetInput {
        repository: None,
        branch: None,
        username: None,
        token: None,
        adopt_existing: None,
        files: None,
        revision,
    };
    let result = change_target(app, &id, "delete", &input, "", || {}).map_err(map_err)?;
    Ok(json!({ "success": true, "data": result }))
}

#[tauri::command]
pub async fn git_marketplace_publish(
    session: State<'_, SessionState>,
    id: String,
    revision: String,
) -> Result<Value, Value> {
    require_admin(&session).await?;
    let group = load_group(&id).await.map_err(|e| Value::String(e.to_string()))?;
    let (library, base, header) = skill_library().await.map_err(|v| v)?;
    // 插件名冲突 → 409 pluginName（上游 parity）。
    let all = crate::services::group_service::list_all()
        .await
        .map_err(|e| Value::String(e.to_string()))?;
    let snapshots = build_plugin_snapshots(&[group.clone()], &base, &library)
        .map_err(|_| json!({ "success": false, "code": "limitExceeded" }))?;
    let snapshot = snapshots
        .into_iter()
        .next()
        .ok_or_else(|| json!({ "success": false, "code": "pluginName" }))?;
    if all
        .iter()
        .any(|other| other.id != id && marketplace_plugin_name(other) == snapshot.name)
    {
        return Err(json!({ "success": false, "code": "pluginName" }));
    }
    let files = build_git_marketplace(&snapshot, header.as_deref())
        .map_err(|_| json!({ "success": false, "code": "invalidGitPath" }))?;
    let address = resolve_address(&group_repository(&id)).await.map_err(|v| v)?;
    let app = crate::mcp::progress::get_app_handle().ok_or_else(|| Value::String("app not ready".into()))?;
    let input = GitTargetInput {
        repository: None,
        branch: None,
        username: None,
        token: None,
        adopt_existing: None,
        files: Some(files),
        revision,
    };
    let result = tokio::task::spawn_blocking(move || {
        change_target(app, &id, "publish", &input, &address, || {})
    })
    .await
    .map_err(|e| Value::String(e.to_string()))?
    .map_err(map_err)?;
    Ok(json!({ "success": true, "data": result }))
}

fn group_repository(id: &str) -> String {
    // publish 前已确认目标存在；从存储读 repository 供 SSRF 解析。
    crate::mcp::progress::get_app_handle()
        .and_then(|app| read_target(app, id).ok().flatten())
        .map(|s| s.target.repository)
        .unwrap_or_default()
}

/// 导出 Git 市场 zip（admin；返回字节，前端写盘）。
#[tauri::command]
pub async fn git_marketplace_export(
    session: State<'_, SessionState>,
    id: String,
) -> Result<Vec<u8>, Value> {
    require_admin(&session).await?;
    let group = load_group(&id).await.map_err(|e| Value::String(e.to_string()))?;
    let (library, base, header) = skill_library().await.map_err(|v| v)?;
    let snapshots = build_plugin_snapshots(&[group], &base, &library)
        .map_err(|_| Value::String("limit exceeded".into()))?;
    let snapshot = snapshots.into_iter().next().ok_or("plugin name conflict")?;
    let files = build_git_marketplace(&snapshot, header.as_deref())
        .map_err(|_| Value::String("reserved git path in skill".into()))?;
    let (zip, _) = crate::services::plugin_marketplace::build_plugin_archive(&files);
    Ok(zip)
}

/// 导出 Git 市场 zip 到用户选择的文件（admin；原生保存对话框 + 原子写）。
#[tauri::command]
pub async fn git_marketplace_export_to_file(
    session: State<'_, SessionState>,
    app: tauri::AppHandle,
    id: String,
    file_name: Option<String>,
) -> Result<String, String> {
    let bytes = git_marketplace_export(session, id.clone())
        .await
        .map_err(|v| {
            v.get("message")
                .and_then(Value::as_str)
                .unwrap_or("export failed")
                .to_string()
        })?;
    let default_name = file_name.unwrap_or_else(|| format!("mcphub-{id}.zip"));
    let app2 = app.clone();
    let file_path = tokio::task::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        app2
            .dialog()
            .file()
            .add_filter("zip files", &["zip"])
            .set_file_name(default_name)
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("dialog task failed: {e}"))?;
    let Some(file_path) = file_path else {
        return Err("cancelled".to_string());
    };
    let path = file_path.into_path().map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!(
        "{}tmp-{}",
        path.extension()
            .map(|e| format!("{}.", e.to_string_lossy()))
            .unwrap_or_default(),
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })?;
    Ok(path.to_string_lossy().into_owned())
}

/// update_group 的 pluginName 冲突校验（admin + 409 语义在命令层）。
pub fn plugin_name_conflict(
    groups: &[crate::models::group::Group],
    id: &str,
    name: &str,
) -> bool {
    groups
        .iter()
        .any(|g| g.id != id && marketplace_plugin_name(g) == name)
}
