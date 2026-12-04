//! Tauri commands for the Skills feature.
//!
//! - 2.2: `list_skill_agents` / `save_skill_agents`
//! - 2.3: `scan_skills_for_import` / `list_skills` / `get_skill` / `import_skills`
//! - 2.4–2.6 commands added later; see `doc/agent_20260724.md` §3.8.

use crate::{
    commands::auth::SessionState,
    models::skill::{ExportResultItem, ImportItem, ImportSummary, Skill, SkillAgent, ScannedSkill, SkillPage},
    services::skill_service,
};
use tauri::{AppHandle, State};

/// Skills commands mutate agent config dirs (export installs skill content
/// into AI agents' config paths) and accept arbitrary filesystem paths —
/// admin-gated in multi-user mode, matching the rag.rs precedent.

/// P6（origin #1608 parity）：解析当前数据主体；None = 未认证。
async fn skill_principal(
    session: &SessionState,
) -> Result<Option<crate::services::data_scope::DataPrincipal>, String> {
    crate::services::data_scope::principal_from_session(session).await
}

/// 非 admin 导入门：users.allow_user_skill_import。
async fn user_can_import(username: &str) -> bool {
    crate::services::user_service::allow_user_skill_import_of(username)
        .await
        .unwrap_or(false)
}

/// List configured AI agents and their skills install paths.
#[tauri::command]
pub async fn list_skill_agents(session: State<'_, SessionState>) -> Result<Vec<SkillAgent>, String> {
    // Returns every agent's skills_path (home-directory layout) — gated like
    // the other skills enumeration commands in multi-user mode.
    crate::commands::config::require_access(&session, "skills.view").await?;
    skill_service::list_agents().await.map_err(|e| e.to_string())
}

/// Persist the full agent list (add/edit/delete).
#[tauri::command]
pub async fn save_skill_agents(session: State<'_, SessionState>, agents: Vec<SkillAgent>) -> Result<(), String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    skill_service::save_agents(agents).await.map_err(|e| e.to_string())
}

/// Create a new custom (user-added) agent. Refuses built-in names.
#[tauri::command]
pub async fn create_skill_agent(session: State<'_, SessionState>, name: String, skills_path: String) -> Result<SkillAgent, String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    skill_service::create_custom_agent(&name, &skills_path)
        .await
        .map_err(|e| e.to_string())
}

/// Delete a custom agent by id. Refuses to delete built-in agents.
#[tauri::command]
pub async fn delete_skill_agent(session: State<'_, SessionState>, id: String) -> Result<(), String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    skill_service::delete_custom_agent(&id).await.map_err(|e| e.to_string())
}

/// Scan all configured agents' skills paths for importable skills
/// (symlinks/shortcuts skipped; SKILL.md frontmatter parsed for name/desc).
#[tauri::command]
pub async fn scan_skills_for_import(
    session: State<'_, SessionState>,
    app: AppHandle,
) -> Result<Vec<ScannedSkill>, String> {
    // Enumerates agent skill dirs' contents incl. full paths — same gate as
    // scan_folder_for_skills (arbitrary-path enumeration).
    crate::commands::config::require_access(&session, "skills.view").await?;
    skill_service::scan_for_import(&app).await.map_err(|e| e.to_string())
}

/// List all skills in the library (status='ok' only, ordered by dir_name,
/// each with its status='ok' exports).
#[tauri::command]
pub async fn list_skills(app: AppHandle, session: State<'_, SessionState>) -> Result<Vec<Skill>, String> {
    crate::commands::config::require_access(&session, "skills.view").await?;
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    let all = skill_service::list_library(&app).await.map_err(|e| e.to_string())?;
    // P6: 数据归属过滤（admin 全见；非 admin = owner OR public OR 被分享）。
    Ok(all
        .into_iter()
        .filter(|sk| {
            crate::services::data_scope::skill_visible(
                &principal,
                &sk.owner,
                &sk.visibility,
                &sk.shared_with_users,
                &sk.shared_with_user_groups,
            )
        })
        .collect())
}

/// Paginated library-skill search for the Skills page's toolbar:
/// `search_key` (dir_name/name/description substring, empty = all),
/// status='ok', `ORDER BY dir_name`. `page` is 0-based.
#[tauri::command]
pub async fn search_skills(
    app: AppHandle,
    search_key: String,
    page: u32,
    page_size: u32,
    session: State<'_, SessionState>,
) -> Result<SkillPage, String> {
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    crate::commands::config::require_access(&session, "skills.view").await?;
    let mut page_res = skill_service::search_library_paged(&app, &search_key, page, page_size)
        .await
        .map_err(|e| e.to_string())?;
    // P6: 数据归属过滤（分页在服务层已切，这里过滤当前页；total 为全量口径
    // 与列表页一致——非 admin 的可见集由 list_skills 同规则收敛）。
    page_res.items.retain(|sk| {
        crate::services::data_scope::skill_visible(
            &principal,
            &sk.owner,
            &sk.visibility,
            &sk.shared_with_users,
            &sk.shared_with_user_groups,
        )
    });
    Ok(page_res)
}

/// Get a single skill (with its exports) by id. Errors if not found or its
/// library copy is gone (frontend always calls with an id from the list).
#[tauri::command]
pub async fn get_skill(app: AppHandle, id: String, session: State<'_, SessionState>) -> Result<Skill, String> {
    crate::commands::config::require_access(&session, "skills.view").await?;
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    let skill = skill_service::get_skill(&app, &id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("skill '{}' not found", id))?;
    // P6: 归属守卫（不可见 = 404 语义，不泄露存在性）。
    if !crate::services::data_scope::skill_visible(
        &principal,
        &skill.owner,
        &skill.visibility,
        &skill.shared_with_users,
        &skill.shared_with_user_groups,
    ) {
        return Err(format!("skill '{}' not found", id));
    }
    Ok(skill)
}

/// Import selected skills (agentId + dirName) into the library.
/// State machine: pending insert → copy → ok on success (see skill_service).
#[tauri::command]
pub async fn import_skills(session: State<'_, SessionState>, app: AppHandle, items: Vec<ImportItem>) -> Result<ImportSummary, String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    // P6: 非 admin 需 users.allow_user_skill_import 才能导入。
    if !principal.is_admin && !user_can_import(&principal.username).await {
        return Err("Skill import is not allowed for this account".to_string());
    }
    skill_service::import_skills(&app, items, &principal.username)
        .await
        .map_err(|e| e.to_string())
}

/// Scan a manually-selected folder for skills (max 2-layer nesting: the folder
/// itself if it has SKILL.md, else its direct children with SKILL.md). Returns
/// skills with agent_id="__manual__" (no source agent).
#[tauri::command]
pub async fn scan_folder_for_skills(session: State<'_, SessionState>, app: AppHandle, path: String) -> Result<Vec<ScannedSkill>, String> {
    // Arbitrary-path enumeration — gated like the write commands.
    crate::commands::config::require_access(&session, "skills.view").await?;
    skill_service::scan_folder_for_skills(&app, &path).await.map_err(|e| e.to_string())
}

/// Export/install skills to agents (symlink or copy). Idempotent rebuild:
/// always delete-then-build per (skill, agent). On Windows symlink without
/// privilege, items are batched through one elevated self-relaunch (one UAC).
#[tauri::command]
pub async fn export_skills_to_agents(
    session: State<'_, SessionState>,
    app: AppHandle,
    skill_ids: Vec<String>,
    agent_ids: Vec<String>,
    method: String,
) -> Result<Vec<ExportResultItem>, String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    skill_service::export_to_agents(&app, skill_ids, agent_ids, method)
        .await
        .map_err(|e| e.to_string())
}

/// Uninstall a skill from a single agent (removes the install + export row).
#[tauri::command]
pub async fn uninstall_skill(session: State<'_, SessionState>, skill_id: String, agent_id: String) -> Result<bool, String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    skill_service::uninstall_skill(&skill_id, &agent_id)
        .await
        .map_err(|e| e.to_string())
}

/// Delete a skill from the library. Symlink exports removed mandatorily;
/// copy exports removed only for agent_ids in `cleanup_agent_ids`. Errors if
/// the skill isn't found (so a no-op can't be mistaken for success).
#[tauri::command]
pub async fn delete_skill(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
    cleanup_agent_ids: Vec<String>,
) -> Result<(), String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    // P6: 非 admin 只能删除自己的技能（owner 守卫）。
    if !principal.is_admin {
        let skill = skill_service::get_skill(&app, &id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("skill '{id}' not found"))?;
        if !crate::services::data_scope::can_edit_skill(&principal, &skill.owner) {
            return Err("Permission denied: not the skill owner".to_string());
        }
    }
    skill_service::delete_skill(&app, &id, cleanup_agent_ids)
        .await
        .map_err(|e| e.to_string())
}

/// P6: update a skill's visibility/sharing (owner or admin only).
#[tauri::command]
pub async fn update_skill_sharing(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
    visibility: String,
    shared_with_users: Option<Vec<String>>,
    shared_with_user_groups: Option<Vec<String>>,
    group_ids: Option<Vec<String>>,
) -> Result<(), String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    skill_service::update_skill_sharing(
        &app,
        &id,
        &principal,
        &visibility,
        shared_with_users,
        shared_with_user_groups,
        group_ids,
    )
    .await
    .map_err(|e| e.to_string())
}

/// Reveal a path in the OS file manager (expands ~; errors if missing).
#[tauri::command]
pub async fn open_path_in_explorer(session: State<'_, SessionState>, path: String) -> Result<(), String> {
    // Arbitrary-path open — gated.
    crate::commands::config::require_access(&session, "skills.manage").await?;
    skill_service::open_path_in_explorer(&path)
        .await
        .map_err(|e| e.to_string())
}

/// Open a skill's library folder in the OS file manager.
#[tauri::command]
pub async fn open_skill_library_dir(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
) -> Result<(), String> {
    // OS file-manager launch — same gate as open_path_in_explorer.
    crate::commands::config::require_access(&session, "skills.manage").await?;
    skill_service::open_skill_library(&app, &id)
        .await
        .map_err(|e| e.to_string())
}

/// Open the OS folder picker; returns the chosen absolute path or null.
#[tauri::command]
pub async fn pick_directory(
    session: State<'_, SessionState>,
    app: AppHandle,
) -> Result<Option<String>, String> {
    // Native dialog side effect — gated with the write commands it feeds.
    crate::commands::config::require_access(&session, "skills.view").await?;
    skill_service::pick_directory(&app)
        .await
        .map_err(|e| e.to_string())
}

/// Search the skills.sh catalog (P4-1, upstream hostedSkillImport parity).
#[tauri::command]
pub async fn discover_skills(session: State<'_, SessionState>, query: String) -> Result<Vec<crate::services::skill_discover::SkillSearchResult>, String> {
    crate::commands::config::require_access(&session, "skills.view").await?;
    crate::services::skill_discover::search_catalog(&query).await
}

/// Download a remote skill (GitHub tree URL or skills.sh URL) into a temp dir
/// and scan it for import. Returns scanned skills the frontend can pass to
/// import_skills.
#[tauri::command]
pub async fn install_remote_skill(session: State<'_, SessionState>, app: AppHandle, url: String) -> Result<Vec<crate::models::skill::ScannedSkill>, String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let tmp = std::env::temp_dir().join(format!("mcphub-remote-skill-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let skill_dir = crate::services::skill_discover::download_remote_skill(&url, &tmp).await?;
    let scanned = skill_service::scan_folder_for_skills(&app, &skill_dir.to_string_lossy())
        .await
        .map_err(|e| e.to_string());
    // 保留临时目录供 import 使用；import 完成后由前端调用 cleanup_remote_skill
    scanned
}

/// Remove the temp download dir created by install_remote_skill.
#[tauri::command]
pub async fn cleanup_remote_skill(session: State<'_, SessionState>) -> Result<(), String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let tmp = std::env::temp_dir().join(format!("mcphub-remote-skill-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    Ok(())
}
