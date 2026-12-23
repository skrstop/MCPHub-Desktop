use crate::{db, models::group::{Group, GroupPayload, GroupPage}};
use anyhow::{anyhow, Result};
use serde_json::Value as JsonValue;
use sqlx::Row;
use uuid::Uuid;

/// 校验投递方式（上游语义：native/tools/both/off，缺省= native）。
fn validated_skills_delivery(v: Option<&str>) -> Result<Option<String>> {
    match v.map(str::trim) {
        None | Some("") => Ok(None),
        Some(m @ ("native" | "tools" | "both" | "off")) => Ok(Some(m.to_string())),
        Some(other) => Err(anyhow!("invalid skillsDelivery '{other}'")),
    }
}

/// 共享名单归一化（上游 groupAccess 语义）：trim/去重/丢空；仅
/// visibility='group' 时保留，否则清空。
fn normalized_shares(list: &Option<Vec<String>>, visibility: &str) -> Result<String> {
    let mut out: Vec<String> = list
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .collect();
    if visibility != "group" {
        out.clear();
    }
    out.sort();
    out.dedup();
    Ok(serde_json::to_string(&out)?)
}

fn validated_visibility(v: Option<&str>) -> Result<String> {
    match v.map(str::trim) {
        None | Some("") => Ok("private".to_string()),
        Some(v @ ("private" | "group" | "public")) => Ok(v.to_string()),
        Some(other) => Err(anyhow!("invalid visibility '{other}'")),
    }
}

fn row_to_group(r: &sqlx::sqlite::SqliteRow) -> Result<Group> {
    let servers_str: String = r.try_get("servers")?;
    let servers: Vec<JsonValue> = serde_json::from_str(&servers_str).unwrap_or_default();
    Ok(Group {
        id: r.try_get("id")?,
        name: r.try_get("name")?,
        description: r.try_get("description").ok().flatten(),
        instructions: r.try_get("instructions").ok().flatten(),
        servers,
        created_at: r.try_get("created_at")?,
        owner: r.try_get::<Option<String>, _>("owner").unwrap_or(None),
        visibility: r
            .try_get::<Option<String>, _>("visibility")
            .unwrap_or(None)
            .unwrap_or_else(|| "private".to_string()),
        shared_with_users: r
            .try_get::<Option<String>, _>("shared_with_users")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str(&v).ok()),
        shared_with_user_groups: r
            .try_get::<Option<String>, _>("shared_with_user_groups")
            .ok()
            .flatten()
            .and_then(|v| serde_json::from_str(&v).ok()),
        skills_delivery: r
            .try_get::<Option<String>, _>("skills_delivery")
            .ok()
            .flatten(),
        plugin_name: r.try_get::<Option<String>, _>("plugin_name").ok().flatten(),
    })
}

const SELECT_COLS: &str = "id, name, description, instructions, servers, created_at, owner, visibility, shared_with_users, shared_with_user_groups, skills_delivery, plugin_name";

pub async fn list_all() -> Result<Vec<Group>> {
    let rows = sqlx::query(sqlx::AssertSqlSafe(&*format!(
        "SELECT {SELECT_COLS} FROM groups ORDER BY name"
    )))
    .fetch_all(db::pool())
    .await?;

    rows.iter().map(row_to_group).collect()
}

/// Paginated group search (case-insensitive substring on name/description,
/// empty key = all). SQL does the filtering (`LOWER(...) LIKE`, served by the
/// name UNIQUE index for ordering) + LIMIT/OFFSET; `page` is 0-based. Backs
/// the ServerForm group dropdown + any group list search.
pub async fn search_paged(search_key: &str, page: u32, page_size: u32) -> Result<GroupPage> {
    let page = page.min(10_000);
    let page_size = page_size.clamp(1, 200);
    let key = search_key.trim().to_lowercase();
    let offset = (page as i64) * (page_size as i64);

    // FTS5 路径（中/英/拼音分词 + rank 排序）；空表/Err 降级原 LIKE（§4.4）
    if !key.is_empty() {
        match crate::services::fts_service::search_ref_ids_weighted(
            crate::services::fts_service::FtsTable::Groups,
            &key,
            1000,
        )
        .await
        {
            Ok(weighted) if !weighted.is_empty() => {
                // groups 数量小：全量读（原生 name 序）→ 稳定排序按命中词数降序 → Rust 侧分页
                let rows = sqlx::query(sqlx::AssertSqlSafe(&*format!(
                    "SELECT {SELECT_COLS} FROM groups ORDER BY name"
                )))
                .fetch_all(db::pool())
                .await?;
                let counts: std::collections::HashMap<String, i64> =
                    weighted.into_iter().collect();
                let mut items = rows
                    .iter()
                    .map(row_to_group)
                    .collect::<Result<Vec<_>>>()?
                    .into_iter()
                    .filter(|g| counts.contains_key(&g.id))
                    .collect::<Vec<_>>();
                // 相关度第一优先（稳定排序：同命中数保持 name 序）
                items.sort_by_key(|g| std::cmp::Reverse(counts.get(&g.id).copied().unwrap_or(0)));
                let total = items.len() as u64;
                let window = items
                    .iter()
                    .skip(offset.max(0) as usize)
                    .take(page_size as usize)
                    .cloned()
                    .collect();
                return Ok(GroupPage {
                    items: window,
                    total,
                    page,
                    page_size,
                });
            }
            Ok(_)
                if crate::services::fts_service::table_is_empty(
                    crate::services::fts_service::FtsTable::Groups,
                )
                .await
                .unwrap_or(false) =>
            {
                // 空表兜底：继续走下方原 LIKE
            }
            Ok(_) => {
                // 零结果/空表均不返回：落到下方原 LIKE（子串语义补 FTS 词前缀盲区）
            }
            Err(e) => {
                log::warn!("[fts] search groups failed, fallback to LIKE: {e}");
            }
        }
    }

    let mut where_clause = String::new();
    let mut pattern = String::new();
    if !key.is_empty() {
        pattern = format!(
            "%{}%",
            key.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
        );
        where_clause = "WHERE LOWER(name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(description, '')) LIKE ? ESCAPE '\\'".to_string();
    }

    let count_sql = format!("SELECT COUNT(*) FROM groups {}", where_clause);
    let mut count_q = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(&*count_sql));
    if !key.is_empty() {
        count_q = count_q.bind(&pattern).bind(&pattern);
    }
    let total: i64 = count_q.fetch_one(db::pool()).await?;

    let data_sql = format!(
        "SELECT {SELECT_COLS} FROM groups {} ORDER BY name LIMIT ? OFFSET ?",
        where_clause
    );
    let mut data_q = sqlx::query(sqlx::AssertSqlSafe(&*data_sql));
    if !key.is_empty() {
        data_q = data_q.bind(&pattern).bind(&pattern);
    }
    let rows = data_q
        .bind(page_size as i64)
        .bind(offset)
        .fetch_all(db::pool())
        .await?;

    let items = rows.iter().map(row_to_group).collect::<Result<Vec<_>>>()?;
    Ok(GroupPage {
        items,
        total: total.max(0) as u64,
        page,
        page_size,
    })
}

/// Origin routeGroup.ts parity: group names share the MCP route namespace
/// with group UUIDs — a UUID-form string must resolve by id first so
/// authorization and dispatch always land on the same group.
pub fn is_group_route_id(value: &str) -> bool {
    let b = value.as_bytes();
    b.len() == 36
        && b[8] == b'-'
        && b[13] == b'-'
        && b[18] == b'-'
        && b[23] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 8 || i == 13 || i == 18 || i == 23 || c.is_ascii_hexdigit())
}

/// Origin groupService.conflictsWithRoute parity: reject group names that
/// collide with the route namespace (UUID-form or an existing server name).
async fn conflicts_with_route(name: &str) -> bool {
    if is_group_route_id(name) {
        return true;
    }
    crate::services::server_service::list_all()
        .await
        .map(|servers| servers.iter().any(|s| s.name == name))
        .unwrap_or(false)
}

pub async fn find_by_name_or_id(name_or_id: &str) -> Result<Option<Group>> {
    // Origin findRouteGroup parity (#1931-era security merge): UUID-form
    // input resolves by id FIRST (falling back to name), so a group whose
    // *name* equals another group's id can never shadow the id lookup and
    // split authorization from dispatch. Non-UUID input is name-only.
    if is_group_route_id(name_or_id) {
        let row = sqlx::query(sqlx::AssertSqlSafe(format!(
            "SELECT {SELECT_COLS} FROM groups WHERE id = ?"
        )))
        .bind(name_or_id)
        .fetch_optional(db::pool())
        .await?;
        if let Some(r) = row {
            return Ok(Some(row_to_group(&r)?));
        }
    }
    let row = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT {SELECT_COLS} FROM groups WHERE name = ?"
    )))
        .bind(name_or_id)
        .fetch_optional(db::pool())
        .await?;
    match row {
        None => Ok(None),
        Some(r) => Ok(Some(row_to_group(&r)?)),
    }
}


/// Origin parity (groupService.ts hasDuplicateExposedServerName +
/// mergeVisibleServers): reject duplicate exposed names (alias ?? name) and
/// drop members that reference non-existent servers, instead of letting the
/// conflict surface later as a tools/list -32603 or a silently empty tool set.
async fn validate_group_servers(servers: &[serde_json::Value]) -> Result<Vec<serde_json::Value>> {
    let exposed = |s: &serde_json::Value| -> Option<String> {
        if let Some(name) = s.as_str() {
            return Some(name.to_string());
        }
        s.as_object().and_then(|o| {
            o.get("alias")
                .and_then(|v| v.as_str())
                .map(|a| a.trim().to_string())
                .filter(|a| !a.is_empty())
                .or_else(|| o.get("name").and_then(|v| v.as_str()).map(|n| n.to_string()))
        })
    };
    let mut seen = std::collections::HashSet::new();
    for e in servers.iter().filter_map(exposed) {
        if !seen.insert(e) {
            anyhow::bail!("duplicate exposed server name in group members");
        }
    }
    let existing: std::collections::HashSet<String> = super::server_service::list_all()
        .await?
        .into_iter()
        .map(|srv| srv.name)
        .collect();
    // The RAG builtin server is a legitimate group member (rides group
    // exclusion semantics) but has no servers-table row — never filter it.
    let builtin = crate::rag::service::BUILTIN_SERVER_NAME;
    let filtered: Vec<serde_json::Value> = servers
        .iter()
        .filter(|s| {
            let name = s
                .as_str()
                .or_else(|| {
                    s.as_object()
                        .and_then(|o| o.get("name"))
                        .and_then(|v| v.as_str())
                });
            match name {
                Some(n) => n == builtin || existing.contains(n),
                None => false,
            }
        })
        .cloned()
        .collect();
    Ok(filtered)
}

/// Origin parity (groupService.ts mergeVisibleServers): principal-aware
/// member resolution for group writes. Non-admin owners may only reference
/// servers visible to them; invisible existing members are preserved on
/// update (the owner cannot see, and therefore cannot accidentally drop,
/// members an admin attached). Duplicate exposed names (alias ?? name) are
/// rejected here rather than surfacing later as tools/list -32603.
pub async fn merge_servers_for_principal(
    requested: &[serde_json::Value],
    existing_members: &[serde_json::Value],
    principal: &crate::services::data_scope::DataPrincipal,
) -> Result<Vec<serde_json::Value>> {
    let member_name = |s: &serde_json::Value| -> Option<String> {
        s.as_str()
            .map(|n| n.to_string())
            .or_else(|| {
                s.as_object()
                    .and_then(|o| o.get("name"))
                    .and_then(|v| v.as_str())
                    .map(|n| n.to_string())
            })
    };
    let all = super::server_service::list_all().await?;
    let builtin = crate::rag::service::BUILTIN_SERVER_NAME;
    let visible = |name: &str| -> bool {
        name == builtin
            || all
                .iter()
                .filter(|cfg| cfg.name == name)
                .any(|cfg| crate::services::data_scope::server_visible(principal, cfg))
    };
    let exists = |name: &str| -> bool { name == builtin || all.iter().any(|cfg| cfg.name == name) };

    let mut combined: Vec<serde_json::Value> = Vec::new();
    if !principal.is_admin {
        // Preserve invisible existing members first (upstream merge order).
        for m in existing_members {
            if let Some(n) = member_name(m) {
                if exists(&n) && !visible(&n) && !combined.contains(m) {
                    combined.push(m.clone());
                }
            }
        }
    }
    for r in requested {
        if let Some(n) = member_name(r) {
            if exists(&n) && visible(&n) && !combined.contains(r) {
                combined.push(r.clone());
            }
        }
    }
    // Duplicate exposed-name rejection on the merged list.
    let exposed = |s: &serde_json::Value| -> Option<String> {
        if let Some(name) = s.as_str() {
            return Some(name.to_string());
        }
        s.as_object().and_then(|o| {
            o.get("alias")
                .and_then(|v| v.as_str())
                .map(|a| a.trim().to_string())
                .filter(|a| !a.is_empty())
                .or_else(|| o.get("name").and_then(|v| v.as_str()).map(|n| n.to_string()))
        })
    };
    let mut seen = std::collections::HashSet::new();
    for e in combined.iter().filter_map(exposed) {
        if !seen.insert(e) {
            anyhow::bail!("duplicate exposed server name in group members");
        }
    }
    Ok(combined)
}

pub async fn create(payload: &GroupPayload) -> Result<Group> {
    // 名称 trim 后入库：消费端（scope 解析、bearer allowed_groups、$smart）
    // 全部按 trim 后匹配，存储端不 trim 会造成 scope 不可达与同名歧义。
    let name = payload.name.trim().to_string();
    let visibility = validated_visibility(payload.visibility.as_deref())?;
    let skills_delivery = validated_skills_delivery(payload.skills_delivery.as_deref())?;
    let swu = normalized_shares(&payload.shared_with_users, &visibility)?;
    let swg = normalized_shares(&payload.shared_with_user_groups, &visibility)?;
    let id = Uuid::new_v4().to_string();
    let valid_servers = validate_group_servers(&payload.servers).await?;
    let servers_json = serde_json::to_string(&valid_servers)?;
    let fts_text = group_fts_text(
        &name,
        payload.description.as_deref(),
        payload.instructions.as_deref(),
    );

    let mut tx = db::pool().begin().await?;
    sqlx::query(
        "INSERT INTO groups (id, name, description, instructions, servers, owner, visibility, shared_with_users, shared_with_user_groups, skills_delivery) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&payload.description)
    .bind(&payload.instructions)
    .bind(&servers_json)
    .bind(payload.owner.clone().unwrap_or_else(|| "admin".to_string()))
    .bind(&visibility)
    .bind(&swu)
    .bind(&swg)
    .bind(skills_delivery.as_deref())
    .bind(payload.plugin_name.as_deref())
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        if e.to_string().contains("UNIQUE constraint failed") {
            anyhow!("Group name '{}' is already in use", name)
        } else {
            e.into()
        }
    })?;
    crate::services::fts_service::sync_upsert_tx(
        &mut tx,
        crate::services::fts_service::FtsTable::Groups,
        &id,
        &fts_text,
    )
    .await?;
    tx.commit().await?;
    // New group scope exists — notify tools-list subscribers (R119 parity).
    crate::services::subscription_hub::notify_tools_list_changed().await;
    crate::services::skill_mcp_tools::refresh_delivery_cache();

    // Re-read from DB instead of fabricating created_at: the column is
    // populated by a DB default whose format/value differs from
    // chrono::Utc::now().to_rfc3339(), so the create response must match
    // what list_all/update return (update() already re-reads this way).
    match find_by_name_or_id(&id).await {
        Ok(Some(g)) => Ok(g),
        _ => Err(anyhow!("group create: row vanished after commit")),
    }
}

pub async fn update(id: &str, payload: &GroupPayload) -> Result<Group> {
    // 同 create：trim 后入库，避免 scope 不可达/歧义。
    let name = payload.name.trim().to_string();
    let visibility = validated_visibility(payload.visibility.as_deref())?;
    let skills_delivery = validated_skills_delivery(payload.skills_delivery.as_deref())?;
    let swu = normalized_shares(&payload.shared_with_users, &visibility)?;
    let swg = normalized_shares(&payload.shared_with_user_groups, &visibility)?;
    let valid_servers = validate_group_servers(&payload.servers).await?;
    let servers_json = serde_json::to_string(&valid_servers)?;
    let fts_text = group_fts_text(
        &name,
        payload.description.as_deref(),
        payload.instructions.as_deref(),
    );

    let mut tx = db::pool().begin().await?;
    // Capture the old name INSIDE the tx so the bearer-key cascade rewrites
    // the exact stored name (review round 9: allowed_groups is keyed by group
    // NAME; a rename without cascade silently revoked every key referencing
    // the old name).
    let old_name: Option<String> = sqlx::query("SELECT name FROM groups WHERE id=?")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .and_then(|r| r.try_get("name").ok());
    let result = sqlx::query(
        "UPDATE groups SET name=?, description=?, instructions=?, servers=?, owner=?, visibility=?, shared_with_users=?, shared_with_user_groups=?, skills_delivery=?, plugin_name=? WHERE id=?",
    )
    .bind(&name)
    .bind(&payload.description)
    .bind(&payload.instructions)
    .bind(&servers_json)
    .bind(payload.owner.clone().unwrap_or_else(|| "admin".to_string()))
    .bind(&visibility)
    .bind(&swu)
    .bind(&swg)
    .bind(skills_delivery.as_deref())
    .bind(payload.plugin_name.as_deref())
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(|e| {
        if e.to_string().contains("UNIQUE constraint failed") {
            anyhow!("Group name '{}' is already in use", name)
        } else {
            e.into()
        }
    })?;
    if result.rows_affected() == 0 {
        return Err(anyhow!("Group not found"));
    }
    if let Some(old) = old_name.filter(|o| o != &name) {
        cascade_bearer_groups_rename_tx(&mut tx, &old, &name).await?;
        // skills.group_ids 允许存分组 NAME（update_skill_sharing/published
        // 过滤均按 id||name 命中）——改名不迁移则按旧名链接的技能静默停止
        // 发布到该分组。
        rewrite_skill_group_links_rename_tx(&mut tx, &old, &name).await?;
    }
    // ref_id=id，改名不影响 ref_id
    crate::services::fts_service::sync_upsert_tx(
        &mut tx,
        crate::services::fts_service::FtsTable::Groups,
        id,
        &fts_text,
    )
    .await?;
    tx.commit().await?;
    // Group membership/name changes reshape the /mcp/{group} and
    // $smart/{group} exposed tool set — tell subscribers the list changed
    // (R119: same parity as server rename/delete notification).
    crate::services::subscription_hub::notify_tools_list_changed().await;
    crate::services::skill_mcp_tools::refresh_delivery_cache();

    let row = sqlx::query(sqlx::AssertSqlSafe(&*format!(
        "SELECT {SELECT_COLS} FROM groups WHERE id=?"
    )))
    .bind(id)
    .fetch_optional(db::pool())
    .await?
    .ok_or_else(|| anyhow!("Group not found"))?;

    row_to_group(&row)
}

pub async fn delete(id: &str) -> Result<()> {
    let mut tx = db::pool().begin().await?;
    // Cascade bearer keys BEFORE the row disappears (review round 9: same
    // name-keyed storage as allowed_servers — a delete without cascade left
    // dangling group names in allowed_groups).
    let name: Option<String> = sqlx::query("SELECT name FROM groups WHERE id=?")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .and_then(|r| r.try_get("name").ok());
    if let Some(ref name) = name {
        cascade_bearer_groups_remove_tx(&mut tx, name).await?;
    }
    // 级联清理 skills.group_ids 中的本分组（id 与 name 两种形态都清）：
    // ① name 形态残留会被同名新分组静默继承发布（跨属主数据泄露）；
    // ② id 形态残留会让 update_skill_sharing 的存在性校验硬失败
    //（前端回传 group_ids 时报 "group not found"）。
    let skills: Vec<(String, String)> = sqlx::query("SELECT id, group_ids FROM skills")
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .filter_map(|r| {
            let id: String = r.try_get("id").ok()?;
            let raw: String = r.try_get("group_ids").ok()?;
            Some((id, raw))
        })
        .collect();
    for (skill_id, raw) in skills {
        let Ok(mut ids) = serde_json::from_str::<Vec<String>>(&raw) else {
            continue;
        };
        let before = ids.len();
        // id 与 name 两种形态都清
        ids.retain(|g| g != id && Some(g.as_str()) != name.as_deref());
        if ids.len() == before {
            continue;
        }
        sqlx::query("UPDATE skills SET group_ids=? WHERE id=?")
            .bind(serde_json::to_string(&ids).unwrap_or_else(|_| "[]".to_string()))
            .bind(&skill_id)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM groups WHERE id=?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    crate::services::fts_service::sync_delete_tx(
        &mut tx,
        crate::services::fts_service::FtsTable::Groups,
        id,
    )
    .await?;
    tx.commit().await?;
    // Exposed tool set of the group scope disappeared — notify subscribers.
    crate::services::subscription_hub::notify_tools_list_changed().await;
    Ok(())
}

/// groups 的 FTS 可搜索文本（P3）：name + description + instructions
fn group_fts_text(name: &str, description: Option<&str>, instructions: Option<&str>) -> String {
    let mut parts = vec![name.to_string()];
    if let Some(d) = description.filter(|d| !d.is_empty()) {
        parts.push(d.to_string());
    }
    if let Some(i) = instructions.filter(|i| !i.is_empty()) {
        parts.push(i.to_string());
    }
    parts.join(" ")
}

/// Rewrite `old_name` → `new_name` in every bearer key's `allowed_groups`
/// AND `excluded_groups` (#1413: exclude keys reference groups by name too).
/// Mirrors server_service's allowed_servers cascade. Must run inside the
/// caller's transaction.
/// skills.group_ids 中 name 形态链接的改名迁移（id 形态不受分组改名影响）。
/// 必须在调用方事务内执行。
async fn rewrite_skill_group_links_rename_tx(
    tx: &mut sqlx::SqliteConnection,
    old_name: &str,
    new_name: &str,
) -> Result<()> {
    let rows = sqlx::query("SELECT id, group_ids FROM skills")
        .fetch_all(&mut *tx)
        .await?;
    for row in rows {
        let skill_id: String = row.try_get("id")?;
        let raw: String = row.try_get("group_ids")?;
        let mut ids: Vec<String> = serde_json::from_str(&raw).unwrap_or_default();
        if !ids.iter().any(|g| g == old_name) {
            continue;
        }
        for g in ids.iter_mut() {
            if g == old_name {
                *g = new_name.to_string();
            }
        }
        sqlx::query("UPDATE skills SET group_ids=? WHERE id=?")
            .bind(serde_json::to_string(&ids).unwrap_or_else(|_| "[]".to_string()))
            .bind(&skill_id)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}

async fn cascade_bearer_groups_rename_tx(
    tx: &mut sqlx::SqliteConnection,
    old_name: &str,
    new_name: &str,
) -> Result<()> {    let rows = sqlx::query("SELECT id, allowed_groups, excluded_groups FROM bearer_keys")
        .fetch_all(&mut *tx)
        .await?;
    for row in rows {
        let id: String = row.try_get("id")?;
        let mut changed = false;
        let mut new_allowed: Option<String> = None;
        let mut new_excluded: Option<String> = None;
        for (col, store) in [
            ("allowed_groups", &mut new_allowed),
            ("excluded_groups", &mut new_excluded),
        ] {
            let groups_str: String = row.try_get(col)?;
            let mut groups: Vec<String> = serde_json::from_str(&groups_str).unwrap_or_default();
            if !groups.iter().any(|g| g == old_name) {
                continue;
            }
            for g in groups.iter_mut() {
                if g == old_name {
                    *g = new_name.to_string();
                }
            }
            *store = Some(serde_json::to_string(&groups).unwrap_or_else(|_| "[]".into()));
            changed = true;
        }
        if !changed {
            continue;
        }
        sqlx::query(
            "UPDATE bearer_keys SET allowed_groups=COALESCE(?, allowed_groups), \
             excluded_groups=COALESCE(?, excluded_groups) WHERE id=?",
        )
        .bind(&new_allowed)
        .bind(&new_excluded)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    }
    Ok(())
}

/// Remove `name` from every bearer key's `allowed_groups` (group delete).
/// Must run inside the caller's transaction.
async fn cascade_bearer_groups_remove_tx(
    tx: &mut sqlx::SqliteConnection,
    name: &str,
) -> Result<()> {
    let rows = sqlx::query("SELECT id, allowed_groups FROM bearer_keys")
        .fetch_all(&mut *tx)
        .await?;
    for row in rows {
        let id: String = row.try_get("id")?;
        let groups_str: String = row.try_get("allowed_groups")?;
        let mut groups: Vec<String> = serde_json::from_str(&groups_str).unwrap_or_default();
        let before = groups.len();
        groups.retain(|g| g != name);
        if groups.len() == before {
            continue;
        }
        sqlx::query("UPDATE bearer_keys SET allowed_groups=? WHERE id=?")
            .bind(serde_json::to_string(&groups).unwrap_or_else(|_| "[]".into()))
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn payload(name: &str, instructions: Option<&str>) -> GroupPayload {
        GroupPayload {
            name: name.to_string(),
            description: Some("test group".to_string()),
            instructions: instructions.map(|s| s.to_string()),
            servers: vec![json!({"name": "srv-a", "tools": "all"})],
            owner: None,
            visibility: None,
            shared_with_users: None,
            shared_with_user_groups: None,
            skills_delivery: None,
            plugin_name: None,
        }
    }

    /// T17.2 (origin routeGroup.ts parity): UUID-form input resolves by id
    /// first — a group whose *name* equals another group's id must not
    /// shadow the id lookup.
    #[tokio::test]
    async fn find_by_name_or_id_prefers_id_for_uuid_form() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let real_id = uuid::Uuid::new_v4().to_string();
        let decoy_name = format!("decoy-{suffix}");
        // Group A: id = real_id, name = normal.
        let a = payload(&format!("grp-a-{suffix}"), None);
        let a = create(&a).await.unwrap();
        // Re-key A to the chosen UUID (create() generates its own id).
        sqlx::query("UPDATE groups SET id = ? WHERE id = ?")
            .bind(&real_id)
            .bind(&a.id)
            .execute(db::pool())
            .await
            .unwrap();
        let a_id = real_id.clone();
        // Group B: name = real_id (the other group's id) — the collision case.
        let mut b = payload(&real_id, None);
        b.name = real_id.clone();
        let b = create(&b).await.unwrap();
        let _ = decoy_name;
        // UUID-form lookup must return group A (by id), not group B (by name).
        let got = find_by_name_or_id(&real_id).await.unwrap().unwrap();
        assert_eq!(got.id, a_id);
        assert_ne!(got.id, b.id);
        // Non-UUID lookup still resolves by name.
        let by_name = find_by_name_or_id(&a.name).await.unwrap().unwrap();
        assert_eq!(by_name.id, a_id);
        // Cleanup
        let _ = sqlx::query("DELETE FROM groups WHERE id IN (?, ?)")
            .bind(&a_id)
            .bind(&b.id)
            .execute(db::pool())
            .await;
    }

    /// T17.2 (origin conflictsWithRoute parity): group names colliding with
    /// a server name or UUID-form are rejected at create and rename.
    #[tokio::test]
    async fn group_name_route_namespace_conflicts_rejected() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        // ① UUID-form name rejected at create.
        let uuid_name = uuid::Uuid::new_v4().to_string();
        let err = add_group_service(payload(&uuid_name, None), &admin_principal_test())
            .await
            .unwrap_err();
        assert!(err.contains("route namespace"), "{err}");
        // ② Server-name collision rejected at create.
        let srv = format!("srv-collide-{suffix}");
        crate::services::server_service::add_server_service(
            serde_json::from_value(json!({
                "name": srv, "type": "stdio", "command": "echo", "args": []
            }))
            .unwrap(),
            &admin_principal_test(),
        )
        .await
        .unwrap();
        let err = add_group_service(payload(&srv, None), &admin_principal_test())
            .await
            .unwrap_err();
        assert!(err.contains("route namespace"), "{err}");
        // ③ Rename into collision rejected; benign rename passes.
        let g = add_group_service(payload(&format!("grp-ok-{suffix}"), None), &admin_principal_test())
            .await
            .unwrap();
        let mut ren = payload(&srv, None);
        ren.name = srv.clone();
        let err = update_group_service(&g.id, ren, &admin_principal_test())
            .await
            .unwrap_err();
        assert!(err.contains("route namespace"), "{err}");
        let mut ok = payload(&format!("grp-ok2-{suffix}"), None);
        ok.name = format!("grp-ok2-{suffix}");
        update_group_service(&g.id, ok, &admin_principal_test())
            .await
            .unwrap();
        // Cleanup
        let _ = sqlx::query("DELETE FROM groups WHERE id = ?")
            .bind(&g.id)
            .execute(db::pool())
            .await;
        let _ = sqlx::query("DELETE FROM servers WHERE name = ?")
            .bind(&srv)
            .execute(db::pool())
            .await;
    }

    fn admin_principal_test() -> DataPrincipal {
        DataPrincipal::admin()
    }

    /// #1340 parity: instructions must round-trip through create/update,
    /// feed the FTS searchable text, and clear back to None.
    #[tokio::test]
    async fn instructions_round_trip_update_and_fts() {
        crate::db::ensure_test_pool().await;
        let name = format!("sv_grp_{}", uuid::Uuid::new_v4().simple());
        let token = format!("svinstr{}", uuid::Uuid::new_v4().simple());

        // Create with instructions.
        let created = create(&payload(&name, Some(&format!("Always {} first", token))))
            .await
            .unwrap();
        assert_eq!(created.instructions.as_deref(), Some(format!("Always {} first", token).as_str()));

        // Read back via find_by_name_or_id (by id and by name).
        let by_id = find_by_name_or_id(&created.id).await.unwrap().unwrap();
        assert_eq!(by_id.instructions.as_deref(), created.instructions.as_deref());
        let by_name = find_by_name_or_id(&name).await.unwrap().unwrap();
        assert_eq!(by_name.instructions.as_deref(), created.instructions.as_deref());

        // Instructions feed the FTS text: searching the unique token finds the group.
        let page = search_paged(&token, 0, 10).await.unwrap();
        assert!(
            page.items.iter().any(|g| g.id == created.id),
            "unique instruction token must be FTS-searchable"
        );

        // Update rotates the instructions.
        let new_token = format!("svinstr{}", uuid::Uuid::new_v4().simple());
        let mut p = payload(&name, Some(&new_token));
        p.description = created.description.clone();
        let updated = update(&created.id, &p).await.unwrap();
        assert_eq!(updated.instructions.as_deref(), Some(new_token.as_str()));
        let page2 = search_paged(&new_token, 0, 10).await.unwrap();
        assert!(page2.items.iter().any(|g| g.id == created.id));

        // Update to None clears the field.
        let mut p2 = payload(&name, None);
        p2.description = created.description.clone();
        let cleared = update(&created.id, &p2).await.unwrap();
        assert!(cleared.instructions.is_none());

        delete(&created.id).await.unwrap();
        assert!(find_by_name_or_id(&created.id).await.unwrap().is_none());
    }

    /// Create without instructions → None (column default path).
    #[tokio::test]
    async fn create_without_instructions_is_none() {
        crate::db::ensure_test_pool().await;
        let name = format!("sv_grp_{}", uuid::Uuid::new_v4().simple());
        let created = create(&payload(&name, None)).await.unwrap();
        assert!(created.instructions.is_none());
        delete(&created.id).await.unwrap();
    }

    /// #1413: group rename rewrites the old name in BOTH allowed_groups and
    /// excluded_groups; keys without the old name are left untouched.
    #[tokio::test]
    async fn bearer_group_rename_cascade_rewrites_both_lists() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let old = format!("casc-old-{suffix}");
        let new = format!("casc-new-{suffix}");

        let mut p = crate::models::bearer_key::BearerKeyPayload {
            name: format!("k-{suffix}"),
            enabled: true,
            access_type: "exclude".to_string(),
            allowed_groups: vec![old.clone(), "keep-a".to_string()],
            allowed_servers: Vec::new(),
            excluded_groups: vec![old.clone(), "keep-b".to_string()],
            excluded_servers: vec!["srv".to_string()],
            expires_in_days: None,
                kind: None,
        owner: None,
};
        let key = crate::services::bearer_key_service::create(&p).await.unwrap();
        // A second key that must stay untouched.
        p.name = format!("k2-{suffix}");
        p.allowed_groups = vec!["other".to_string()];
        p.excluded_groups = vec!["other2".to_string()];
        let untouched = crate::services::bearer_key_service::create(&p).await.unwrap();

        let mut tx = db::pool().begin().await.unwrap();
        cascade_bearer_groups_rename_tx(&mut tx, &old, &new).await.unwrap();
        tx.commit().await.unwrap();

        let rows = crate::services::bearer_key_service::list_all().await.unwrap();
        let hit = rows.iter().find(|k| k.id == key.id).unwrap();
        assert_eq!(hit.allowed_groups, vec![new.clone(), "keep-a".to_string()]);
        assert_eq!(hit.excluded_groups, vec![new, "keep-b".to_string()]);
        assert_eq!(hit.excluded_servers, vec!["srv"], "server lists untouched");
        let other = rows.iter().find(|k| k.id == untouched.id).unwrap();
        assert_eq!(other.allowed_groups, vec!["other"]);
        assert_eq!(other.excluded_groups, vec!["other2"]);

        crate::services::bearer_key_service::delete(&key.id).await.unwrap();
        crate::services::bearer_key_service::delete(&untouched.id).await.unwrap();
    }

    /// 配置生效端到端核查：visibility + skills_delivery 经 create/update
    /// 真实持久化并回读（不只是 DB 列存在——走完整 service 层）。
    #[tokio::test]
    async fn visibility_and_delivery_round_trip() {
        crate::db::ensure_test_pool().await;
        let name = format!("sv_grp_{}", uuid::Uuid::new_v4().simple());
        let mut p = payload(&name, None);
        p.visibility = Some("public".to_string());
        p.skills_delivery = Some("tools".to_string());
        let created = create(&p).await.unwrap();
        assert_eq!(created.visibility, "public", "create visibility lost");
        assert_eq!(created.skills_delivery.as_deref(), Some("tools"), "create delivery lost");

        // update flips both
        let mut p2 = payload(&name, None);
        p2.visibility = Some("group".to_string());
        p2.skills_delivery = Some("both".to_string());
        p2.shared_with_users = Some(vec!["alice".to_string()]);
        let updated = update(&created.id, &p2).await.unwrap();
        assert_eq!(updated.visibility, "group", "update visibility lost");
        assert_eq!(updated.skills_delivery.as_deref(), Some("both"), "update delivery lost");
        assert_eq!(updated.shared_with_users.as_deref(), Some(&["alice".to_string()][..]));

        // list_all reflects the same (what the UI actually reads)
        let all = list_all().await.unwrap();
        let hit = all.iter().find(|g| g.id == created.id).unwrap();
        assert_eq!(hit.visibility, "group");
        assert_eq!(hit.skills_delivery.as_deref(), Some("both"));

        delete(&created.id).await.unwrap();
    }
}

// ---- T5.2 共享服务层（Tauri 命令与 admin MCP 工具同源）----

use crate::services::data_scope::DataPrincipal;

async fn ensure_can_edit_group(principal: &DataPrincipal, id: &str) -> Result<(), String> {
    if let Some(prev) = find_by_name_or_id(id).await.map_err(|e| e.to_string())? {
        if !crate::services::data_scope::can_edit_group(principal, &prev) {
            return Err(crate::services::data_scope::edit_denial_message(
                crate::services::data_scope::group_visible(principal, &prev),
                "Group not found",
            ));
        }
    }
    Ok(())
}

pub async fn add_group_service(
    mut payload: GroupPayload,
    principal: &DataPrincipal,
) -> Result<Group, String> {
    crate::commands::groups::validate_group_name(&payload.name)?;
    // Origin #1931-era security merge: group names share the route namespace
    // with server names and group UUIDs — reject collisions at create.
    if conflicts_with_route(&payload.name).await {
        return Err("group name conflicts with a server name or group id (route namespace)".to_string());
    }
    // 归属注入：owner=创建者；普通用户强制本人
    if principal.is_admin {
        if payload.owner.is_none() {
            payload.owner = Some(principal.username.clone());
        }
    } else {
        payload.owner = Some(principal.username.clone());
    }
    // Origin parity: member visibility + duplicate-exposed-name validation.
    payload.servers = merge_servers_for_principal(&payload.servers, &[], principal)
        .await
        .map_err(|e| e.to_string())?;
    create(&payload).await.map_err(|e| e.to_string())
}

pub async fn update_group_service(
    id: &str,
    mut payload: GroupPayload,
    principal: &DataPrincipal,
) -> Result<Group, String> {
    crate::commands::groups::validate_group_name(&payload.name)?;
    // 归属守卫：仅 owner 或 admin 可改；归属一律保留（ownership steal 防护）。
    if let Some(prev) = find_by_name_or_id(id).await.map_err(|e| e.to_string())? {
        // Origin #1931-era security merge: reject renames into the route
        // namespace (only when the name actually changes, matching upstream).
        if payload.name != prev.name && conflicts_with_route(&payload.name).await {
            return Err("group name conflicts with a server name or group id (route namespace)".to_string());
        }
        if !crate::services::data_scope::can_edit_group(principal, &prev) {
            return Err(crate::services::data_scope::edit_denial_message(
                crate::services::data_scope::group_visible(principal, &prev),
                "Group not found",
            ));
        }
        payload.owner = prev.owner.clone();
        // Preserve members the acting (non-admin) owner cannot see.
        payload.servers = merge_servers_for_principal(&payload.servers, &prev.servers, principal)
            .await
            .map_err(|e| e.to_string())?;
    }
    update(id, &payload).await.map_err(|e| e.to_string())
}

pub async fn delete_group_service(id: &str, principal: &DataPrincipal) -> Result<(), String> {
    ensure_can_edit_group(principal, id).await?;
    // id 可为名字或 id（admin 面按名引用）：先归一到真实 id 再删。
    let real_id = find_by_name_or_id(id)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Group not found".to_string())?
        .id;
    delete(&real_id).await.map_err(|e| e.to_string())
}

/// 成员服务器加入组（每工具全选；照上游 add_server_to_group 语义）。
pub async fn add_server_to_group_service(
    group_ref: &str,
    server: &str,
    principal: &DataPrincipal,
) -> Result<(), String> {
    let group = find_by_name_or_id(group_ref)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Group '{}' not found", group_ref))?;
    ensure_can_edit_group(principal, &group.id).await?;
    let mut payload = group_to_payload(&group);
    if payload.servers.iter().any(|s| server_entry_name(s) == Some(server)) {
        return Ok(());
    }
    payload.servers.push(serde_json::Value::String(server.to_string()));
    update(&group.id, &payload).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// 成员服务器移出组（照上游 remove_server_from_group 语义）。
pub async fn remove_server_from_group_service(
    group_ref: &str,
    server: &str,
    principal: &DataPrincipal,
) -> Result<(), String> {
    let group = find_by_name_or_id(group_ref)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Group '{}' not found", group_ref))?;
    ensure_can_edit_group(principal, &group.id).await?;
    let mut payload = group_to_payload(&group);
    payload.servers.retain(|s| server_entry_name(s) != Some(server));
    update(&group.id, &payload).await.map_err(|e| e.to_string())?;
    Ok(())
}

/// 组内成员服务器工具选择：'all' 或工具名数组（照上游 set_group_server_tools）。
pub async fn set_group_server_tools_service(
    group_ref: &str,
    server: &str,
    tools: &serde_json::Value,
    principal: &DataPrincipal,
) -> Result<(), String> {
    let group = find_by_name_or_id(group_ref)
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Group '{}' not found", group_ref))?;
    ensure_can_edit_group(principal, &group.id).await?;
    let mut payload = group_to_payload(&group);
    let selection = if tools == &serde_json::Value::String("all".to_string()) {
        serde_json::Value::String("all".to_string())
    } else {
        serde_json::json!({ "name": server, "tools": tools })
    };
    if let Some(entry) = payload
        .servers
        .iter_mut()
        .find(|s| server_entry_name(s) == Some(server))
    {
        *entry = selection;
    } else {
        payload.servers.push(selection);
    }
    update(&group.id, &payload).await.map_err(|e| e.to_string())?;
    Ok(())
}

fn server_entry_name(entry: &serde_json::Value) -> Option<&str> {
    match entry {
        serde_json::Value::String(s) => Some(s.as_str()),
        serde_json::Value::Object(map) => map.get("name").and_then(|v| v.as_str()),
        _ => None,
    }
}

/// Group → GroupPayload（成员/共享面原样保留，供成员级变更复用 update 通道）。
fn group_to_payload(group: &Group) -> GroupPayload {
    GroupPayload {
        name: group.name.clone(),
        description: group.description.clone(),
        instructions: group.instructions.clone(),
        servers: group.servers.clone(),
        owner: group.owner.clone(),
        visibility: Some(group.visibility.clone()),
        shared_with_users: group.shared_with_users.clone(),
        shared_with_user_groups: group.shared_with_user_groups.clone(),
        skills_delivery: group.skills_delivery.clone(),
        plugin_name: group.plugin_name.clone(),
    }
}
