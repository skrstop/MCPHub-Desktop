use tauri::State;

use crate::commands::auth::SessionState;
use crate::{models::group::{Group, GroupPayload, GroupPage}, services::group_service};

#[tauri::command]
pub async fn list_groups(session: State<'_, SessionState>) -> Result<Vec<Group>, String> {
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?;
    let groups = group_service::list_all().await.map_err(|e| e.to_string())?;
    Ok(match &principal {
        // admin/免登录全可见；非 admin 按归属过滤（多用户体系第二层门控）
        Some(p) if p.is_admin => groups,
        Some(p) => groups
            .into_iter()
            .filter(|g| crate::services::data_scope::group_visible(p, g))
            .collect(),
        None => Vec::new(),
    })
}

/// Reject names that would make the group unreachable or ambiguous via the
/// MCP scope paths: empty/whitespace-only, names containing `/` (scope
/// separator — `/mcp/{group}` would truncate and silently yield an empty
/// tools/list), and leading `$` (`$smart` is the reserved meta scope).
fn validate_group_name(name: &str) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err("group name cannot be empty".to_string());
    }
    if name.contains('/') {
        return Err("group name cannot contain '/'".to_string());
    }
    if name.starts_with('$') {
        return Err("group name cannot start with '$' (reserved for $smart)".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn add_group(
    session: State<'_, SessionState>,
    payload: GroupPayload,
) -> Result<Group, String> {
    crate::commands::config::require_access(&session, "groups.manage").await?;
    validate_group_name(&payload.name)?;
    // 归属注入：owner=创建者（admin/免登录创建的归 admin）；普通用户强制本人
    let mut payload = payload;
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    if principal.is_admin {
        if payload.owner.is_none() {
            payload.owner = Some(principal.username.clone());
        }
    } else {
        payload.owner = Some(principal.username.clone());
    }
    // Origin parity: member visibility + duplicate-exposed-name validation
    // under the acting principal (non-admin owner cannot reference invisible
    // servers to smuggle access via the group scope).
    payload.servers = group_service::merge_servers_for_principal(
        &payload.servers,
        &[],
        &principal,
    )
    .await
    .map_err(|e| e.to_string())?;
    group_service::create(&payload).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_group(
    session: State<'_, SessionState>,
    id: String,
    mut payload: GroupPayload,
) -> Result<Group, String> {
    crate::commands::config::require_access(&session, "groups.manage").await?;
    validate_group_name(&payload.name)?;
    // 归属守卫：仅 owner 或 admin 可改；普通用户不能改归属
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("Not authenticated")?;
        if let Some(prev) = group_service::find_by_name_or_id(&id).await.map_err(|e| e.to_string())? {
            if !crate::services::data_scope::can_edit_group(&principal, &prev) {
                return Err("Permission denied".to_string());
            }
            // 归属一律保留：payload.owner 前端从不传，admin 编辑成员/配置
            // 不应把用户持有的分组改成 admin（ownership steal）。
            payload.owner = prev.owner.clone();
            // Preserve members the acting (non-admin) owner cannot see so a
            // plain save does not silently drop admin-attached members.
            payload.servers = group_service::merge_servers_for_principal(
                &payload.servers,
                &prev.servers,
                &principal,
            )
            .await
            .map_err(|e| e.to_string())?;
        }
    }
    group_service::update(&id, &payload).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_group(
    session: State<'_, SessionState>,
    id: String,
) -> Result<(), String> {
    crate::commands::config::require_access(&session, "groups.manage").await?;
    // 归属守卫：仅 owner 或 admin 可删
    {
        let principal = crate::services::data_scope::principal_from_session(&session)
            .await
            .map_err(|e| e.to_string())?
            .ok_or("Not authenticated")?;
        if let Some(prev) = group_service::find_by_name_or_id(&id).await.map_err(|e| e.to_string())? {
            if !crate::services::data_scope::can_edit_group(&principal, &prev) {
                return Err("Permission denied".to_string());
            }
        }
    }
    group_service::delete(&id).await.map_err(|e| e.to_string())
}

/// Paginated group search (name/description substring, empty = all).
/// `page` is 0-based. Backs the ServerForm group dropdown.
#[tauri::command]
pub async fn search_groups(
    session: State<'_, SessionState>,
    search_key: String,
    page: u32,
    page_size: u32,
) -> Result<GroupPage, String> {
    let mut result = group_service::search_paged(&search_key, page, page_size)
        .await
        .map_err(|e| e.to_string())?;
    // 未认证（多用户开、无会话）→ 不泄漏（与 list_groups 一致返回空），fail-closed。
    let Some(p) = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
    else {
        result.items.clear();
        result.total = 0;
        return Ok(result);
    };
    if !p.is_admin {
        result.items.retain(|g| crate::services::data_scope::group_visible(&p, g));
        result.total = result.items.len() as u64;
    }
    Ok(result)
}

/// 分组技能关联/取消（上游 PATCH /groups/:id/skills）：分组管理权限门，
/// 技能侧只做可查看校验（见 skill_service::update_group_links）。
#[tauri::command]
pub async fn update_group_skills(
    session: State<'_, SessionState>,
    id: String,
    add: Vec<String>,
    remove: Vec<String>,
) -> Result<(), String> {
    crate::commands::config::require_access(&session, "groups.manage").await?;
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Not authenticated")?;
    let group = group_service::find_by_name_or_id(&id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or("Group not found")?;
    if !crate::services::data_scope::can_edit_group(&principal, &group) {
        return Err("Permission denied".to_string());
    }
    crate::services::skill_service::update_group_links(
        &principal,
        &group.id,
        &group.name,
        &add,
        &remove,
    )
    .await
    .map_err(|e| e.to_string())
}

/// 分组「查看工具」：聚合该分组经 MCP 桥接面暴露的完整工具目录
/// （成员服务器工具 + 分组 allow-list 过滤 + #1587 技能工具），与
/// /mcp/{group} tools/list 同语义。供分组卡片的工具查看弹窗使用。
#[tauri::command]
pub async fn group_tools(
    session: State<'_, SessionState>,
    group_name: String,
) -> Result<Vec<serde_json::Value>, String> {
    let principal = crate::services::data_scope::principal_from_session(&session)
        .await
        .map_err(|e| e.to_string())?;
    let groups = group_service::list_all().await.map_err(|e| e.to_string())?;
    let group = groups
        .into_iter()
        .find(|g| g.name == group_name)
        .ok_or_else(|| "Group not found".to_string())?;
    if let Some(p) = &principal {
        if !crate::services::data_scope::group_visible(p, &group) {
            return Err("Group not found".to_string());
        }
    } else {
        return Err("Group not found".to_string());
    }

    let group_filters = crate::services::http_server::mcp_scope_server_filters(&group_name).await;
    // #1399：与桥接面 tools/list 同口径——分组/全局策略 deny 的工具不上榜
    //（route 传分组名使 group-scoped 规则生效，与 call 路径的解析一致）。
    let policy = crate::services::tool_policy::get_tool_policy(Some(group_name.as_str()), None).await;
    let mut tools: Vec<serde_json::Value> = Vec::new();
    for sf in &group_filters {
        // 仅聚合该分组的成员服务器
        let member_names = crate::services::http_server::extract_server_names(&group.servers);
        if !member_names.contains(&sf.name) {
            continue;
        }
        if let Ok(server_tools) = crate::mcp::pool::list_tools_for(&sf.name).await {
            let mut filtered = crate::services::server_tool_config_service::apply_tool_filters(
                &sf.name,
                server_tools,
            )
            .await
            .unwrap_or_else(|_| vec![]);
            if sf.name == crate::rag::service::BUILTIN_SERVER_NAME {
                filtered
                    .retain(|t| !crate::smart_routing::meta::is_meta_tool(&t.name));
            }
            if let Some(allowed) = &sf.tools {
                filtered.retain(|t| allowed.iter().any(|a| a == &t.name));
            }
            // 禁用工具不上榜（apply_tool_filters 只标记不禁用）
            filtered.retain(|t| t.enabled);
            if policy.is_active() {
                filtered
                    .retain(|t| policy.authorize(&sf.name, Some(&t.name)).decision != "deny");
            }
            for t in filtered {
                let _ = &t; // Tool 序列化
                tools.push(serde_json::to_value(&t).unwrap_or(serde_json::Value::Null));
            }
        }
    }

    // #1587：分组技能投递（tools/both）——追加三个只读技能工具
    if crate::services::skill_mcp_tools::should_expose_skill_tools(
        &group_name,
        crate::services::skill_mcp_tools::SkillSurface::Http,
        principal.as_ref().map(|p| p.username.as_str()),
    )
    .await
    {
        for def in crate::services::skill_mcp_tools::skill_tool_definitions() {
            tools.push(def);
        }
    }
    Ok(tools)
}
