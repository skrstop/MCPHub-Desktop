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
    let result = skill_service::import_skills_for_principal(&app, items, &principal.username, Some(&principal))
        .await
        .map_err(|e| e.to_string());
    if result.is_ok() {
        // 目录缓存（能力宣告）随技能增删刷新
        crate::services::skill_mcp_tools::refresh_delivery_cache();
    }
    result
}

/// 打开 OS 文件对话框选 .zip；返回绝对路径或 null。
#[tauri::command]
pub async fn pick_skill_archive(session: State<'_, SessionState>, app: AppHandle) -> Result<Option<String>, String> {
    crate::commands::config::require_access(&session, "skills.view").await?;
    skill_service::pick_skill_archive(&app).await.map_err(|e| e.to_string())
}

/// 从 .zip 归档导入技能（解包校验在 skill_archive；错误 message 直显）。
#[tauri::command]
pub async fn import_skill_archive(
    session: State<'_, SessionState>,
    app: AppHandle,
    path: String,
) -> Result<ImportSummary, String> {
    // 权限门逐字照抄既有 `import_skills`。
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    if !principal.is_admin && !user_can_import(&principal.username).await {
        return Err("Skill import is not allowed for this account".to_string());
    }
    let result = skill_service::import_skill_archive_from_zip(&app, &path, &principal.username, Some(&principal))
        .await
        .map_err(|e| e.to_string());
    if result.is_ok() {
        // 目录缓存（能力宣告）随技能增删刷新 —— 与既有 `import_skills` 同款。
        crate::services::skill_mcp_tools::refresh_delivery_cache();
    }
    result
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
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    // 归属守卫：非 admin 不得导出他人 private 技能（会带出技能全文）。
    if !principal.is_admin {
        for sid in &skill_ids {
            let skill = skill_service::get_skill(&app, sid)
                .await
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("skill '{sid}' not found"))?;
            if !crate::services::data_scope::can_edit_skill(&principal, &skill.owner) {
                return Err("Permission denied: not the skill owner".to_string());
            }
        }
    }
    skill_service::export_to_agents(&app, skill_ids, agent_ids, method)
        .await
        .map_err(|e| e.to_string())
}

/// Uninstall a skill from a single agent (removes the install + export row).
#[tauri::command]
pub async fn uninstall_skill(session: State<'_, SessionState>, app: AppHandle, skill_id: String, agent_id: String) -> Result<bool, String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    // 归属守卫：同 export（非 admin 仅限本人技能）。
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    if !principal.is_admin {
        let skill = skill_service::get_skill(&app, &skill_id)
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("skill '{skill_id}' not found"))?;
        if !crate::services::data_scope::can_edit_skill(&principal, &skill.owner) {
            return Err("Permission denied: not the skill owner".to_string());
        }
    }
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
    let result = skill_service::delete_skill(&app, &id, cleanup_agent_ids)
        .await
        .map_err(|e| e.to_string());
    if result.is_ok() {
        // 目录缓存（能力宣告）随技能增删刷新
        crate::services::skill_mcp_tools::refresh_delivery_cache();
    }
    result
}

/// P6: update a skill's visibility/sharing (owner or admin only).
/// 上游 publishHostedSkill 同步：enabled（暂停/恢复发布）+ global（全局端点，
/// 仅 admin 可改）。
#[tauri::command]
pub async fn update_skill_sharing(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
    visibility: String,
    shared_with_users: Option<Vec<String>>,
    shared_with_user_groups: Option<Vec<String>>,
    group_ids: Option<Vec<String>>,
    enabled: Option<bool>,
    global: Option<bool>,
) -> Result<crate::models::skill::Skill, String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    skill_service::update_skill_sharing(
        Some(&app),
        &id,
        &principal,
        &visibility,
        shared_with_users,
        shared_with_user_groups,
        group_ids,
        enabled,
        global,
    )
    .await
    .map_err(|e| e.to_string())?;
    // 上游 PUT /skills/:id 语义：返回更新后的技能
    skill_service::get_skill(&app, &id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "skill not found after update".to_string())
}

/// 技能文件清单（仅路径，不读内容）。
#[tauri::command]
pub async fn list_skill_files(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
) -> Result<Vec<String>, String> {
    crate::commands::config::require_access(&session, "skills.view").await?;
    // P6 归属守卫（与 get_skill 同口径）：不可见 = 404 语义，不泄露
    // 私有技能的存在性与目录结构。
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    let skill = skill_service::get_skill(&app, &id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("skill '{}' not found", id))?;
    if !crate::services::data_scope::skill_visible(
        &principal,
        &skill.owner,
        &skill.visibility,
        &skill.shared_with_users,
        &skill.shared_with_user_groups,
    ) {
        return Err(format!("skill '{}' not found", id));
    }
    skill_service::list_skill_files(&app, &id)
        .await
        .map_err(|e| e.to_string())
}

/// 上游 GET /skills/:id/share-candidates：可共享候选（用户 + 用户组）。
#[tauri::command]
pub async fn get_skill_share_candidates(
    session: State<'_, SessionState>,
    id: String,
) -> Result<serde_json::Value, String> {
    crate::commands::config::require_access(&session, "skills.view").await?;
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    let (users, user_groups) = skill_service::skill_share_candidates(&id, &principal)
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({ "data": users, "userGroups": user_groups }))
}

/// Reveal a path in the OS file manager (expands ~; errors if missing).
#[tauri::command]
pub async fn open_path_in_explorer(session: State<'_, SessionState>, app: AppHandle, path: String) -> Result<(), String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    // 路径白名单：仅技能库目录与 agent skills 目录可打开（最小权限——
    // 任意绝对路径打开会让标准权限用户在文件管理器中浏览 ~/.ssh 等）。
    if !skill_service::is_openable_path(&app, &path).await {
        return Err("Path is outside the skills library / agent directories".to_string());
    }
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

/// 技能详情（发现卡片点击）：抓取 skills.sh 详情页，返回摘要 + SKILL.md 正文。
#[tauri::command]
pub async fn skill_detail(session: State<'_, SessionState>, source: String, skill_id: String) -> Result<crate::services::skill_discover::SkillDetail, String> {
    crate::commands::config::require_access(&session, "skills.view").await?;
    crate::services::skill_discover::skill_detail(&source, &skill_id).await
}

/// Download a remote skill (GitHub tree URL or skills.sh URL) into a temp dir
/// and scan it for import. Returns scanned skills the frontend can pass to
/// import_skills.
#[tauri::command]
pub async fn install_remote_skill(session: State<'_, SessionState>, app: AppHandle, url: String) -> Result<Vec<crate::models::skill::ScannedSkill>, String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    // 共享 /tmp 下不可预测 + 独占创建：pid 命名可被同机用户抢占/symlink
    // 替换（下载内容落入攻击者目录后被导入 = 技能供应链篡改）。
    let tmp = std::env::temp_dir().join(format!(
        "mcphub-remote-skill-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir(&tmp).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o700));
    }
    let skill_dir = match crate::services::skill_discover::download_remote_skill(&url, &tmp).await {
        Ok(d) => d,
        Err(e) => {
            // 错误路径不依赖前端 cleanup：立即清掉本次临时目录。
            let _ = std::fs::remove_dir_all(&tmp);
            return Err(e);
        }
    };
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
    // cleanup 只删本进程命名空间内、UUID 后缀形态的目录（防御性 glob）。
    let prefix = format!("mcphub-remote-skill-{}-", std::process::id());
    if let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) {
        for e in entries.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n.starts_with(&prefix) && n.len() > prefix.len() {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    Ok(())
}

// ── B13 / T14.1: 技能历史修订（.revisions 修订库）────────────────────────────

/// 解析技能 dir_name + 归属守卫（与 list_skill_files 同口径）。
/// 返回 Err 即不可见/不存在（不泄露存在性）。
async fn skill_dir_name_guarded(
    session: &SessionState,
    app: &AppHandle,
    id: &str,
) -> Result<String, String> {
    crate::commands::config::require_access(session, "skills.view").await?;
    let principal = skill_principal(session).await?.ok_or("Not authenticated")?;
    let skill = skill_service::get_skill(app, id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("skill '{id}' not found"))?;
    if !crate::services::data_scope::skill_visible(
        &principal,
        &skill.owner,
        &skill.visibility,
        &skill.shared_with_users,
        &skill.shared_with_user_groups,
    ) {
        return Err(format!("skill '{id}' not found"));
    }
    Ok(skill.dir_name.clone())
}

/// 技能历史修订列表（新→旧；current 标记与 live 内容指纹一致）。
#[tauri::command]
pub async fn list_skill_revisions(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
) -> Result<Vec<crate::services::skill_revision::SkillRevisionEntry>, String> {
    let dir_name = skill_dir_name_guarded(&session, &app, &id).await?;
    crate::services::skill_revision::list_revisions(&app, &dir_name)
        .await
        .map_err(|e| e.to_string())
}

/// 读取修订库中某文件的文本内容（预览用；二进制拒绝）。
#[tauri::command]
pub async fn read_skill_revision_file(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
    revision: u32,
    path: String,
) -> Result<String, String> {
    // 只读预览：view 权限即可（写操作由 restore/delete 命令另行门禁）。
    let dir_name = skill_dir_name_guarded(&session, &app, &id).await?;
    crate::services::skill_revision::read_revision_file(&app, &dir_name, revision, &path)
        .map_err(|e| e.to_string())
}

/// 「设为主版本」：当前内容归档为新历史（历史只增不改），所选历史写为主版本。
/// 返回 (新归档修订号, 来源修订号)。
#[tauri::command]
pub async fn restore_skill_revision(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
    revision: u32,
) -> Result<(u32, u32), String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let principal = skill_principal(&session).await?.ok_or("Not authenticated")?;
    let skill = skill_service::get_skill(&app, &id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("skill '{}' not found", id))?;
    // 内容替换守卫：与 re-import 的 can_edit_skill 同口径（防跨用户内容注入）。
    if !crate::services::data_scope::can_edit_skill(&principal, &skill.owner) {
        return Err("permission denied: skill owned by another user".into());
    }
    let can_import = crate::commands::auth::is_skip_auth_enabled().await
        || principal.is_admin
        || user_can_import(&principal.username).await;
    if !can_import {
        return Err("permission denied: skill import required".into());
    }
    let result = crate::services::skill_revision::restore_revision(&app, &skill.dir_name, revision)
        .map_err(|e| e.to_string())?;
    // 内容变化 → 工具宣告面刷新（与 re-import 成功路径同款）。
    crate::services::subscription_hub::notify_tools_list_changed().await;
    Ok(result)
}

/// 删除单条历史修订。
#[tauri::command]
pub async fn delete_skill_revision(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
    revision: u32,
) -> Result<(), String> {
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let dir_name = skill_dir_name_guarded(&session, &app, &id).await?;
    crate::services::skill_revision::delete_revision(&app, &dir_name, revision)
        .map_err(|e| e.to_string())
}

/// 逐文件指纹（T14.3「与当前版本比对」数据源）。
/// side: "revision"（指定修订快照）| "live"（当前主版本目录）。
/// 返回 [[相对路径, sha256]]，按路径升序。
#[tauri::command]
pub async fn list_skill_file_digests(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
    side: String,
    revision: Option<u32>,
) -> Result<Vec<(String, String)>, String> {
    // 只读比对面：view 权限即可（与 list/read revision 同口径）。
    let dir_name = skill_dir_name_guarded(&session, &app, &id).await?;
    crate::services::skill_revision::list_file_digests(&app, &dir_name, &side, revision.unwrap_or(0))
        .map_err(|e| e.to_string())
}

/// 打开一条历史修订的快照文件夹（OS 文件管理器）。
#[tauri::command]
pub async fn open_skill_revision_dir(
    session: State<'_, SessionState>,
    app: AppHandle,
    id: String,
    revision: u32,
) -> Result<(), String> {
    // 与 open_skill_library_dir 同门禁：OS 文件管理器拉起按 manage 口径。
    crate::commands::config::require_access(&session, "skills.manage").await?;
    let dir_name = skill_dir_name_guarded(&session, &app, &id).await?;
    let p = crate::services::skill_revision::revision_dir(&app, &dir_name, revision)
        .map_err(|e| e.to_string())?;
    skill_service::spawn_file_manager(&p).map_err(|e| format!("open failed: {e}"))
}
