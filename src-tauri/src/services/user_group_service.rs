//! #1777 一等用户组数据面：两表 DDL 回填、CRUD、改名/删除单事务级联改写、
//! users.user_groups 物化投影同步。名字主键（契约定案），无 id 字段。

use sqlx::{Row, SqliteConnection};

use crate::db;
use crate::models::user_group::{
    MAX_USER_GROUP_DESCRIPTION_LENGTH, MAX_USER_GROUP_NAME_LENGTH, UserGroupError,
    UserGroupMember, UserGroupSummary,
};

// ── 纯函数（无 IO，可单测） ─────────────────────────────────────────

/// trim 后非空、len <= 120，否则 Validation。
pub fn normalize_user_group_name(raw: &str) -> Result<String, UserGroupError> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(UserGroupError::Validation(
            "User group name cannot be empty".to_string(),
        ));
    }
    if name.len() > MAX_USER_GROUP_NAME_LENGTH {
        return Err(UserGroupError::Validation(format!(
            "User group name too long (max {MAX_USER_GROUP_NAME_LENGTH})"
        )));
    }
    Ok(name.to_string())
}

/// trim；空串 -> None；len <= 500，否则 Validation。
pub fn normalize_user_group_description(
    raw: Option<&str>,
) -> Result<Option<String>, UserGroupError> {
    let Some(raw) = raw else { return Ok(None) };
    let desc = raw.trim();
    if desc.is_empty() {
        return Ok(None);
    }
    if desc.len() > MAX_USER_GROUP_DESCRIPTION_LENGTH {
        return Err(UserGroupError::Validation(format!(
            "User group description too long (max {MAX_USER_GROUP_DESCRIPTION_LENGTH})"
        )));
    }
    Ok(Some(desc.to_string()))
}

/// 纯改写：Some(new) 替换、None 移除；去重、保持原序。
pub fn rewrite_name_list(list: &[String], old: &str, new: Option<&str>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(list.len());
    for item in list {
        let rewritten = if item.trim() == old {
            match new {
                Some(n) => n.to_string(),
                None => continue,
            }
        } else {
            item.clone()
        };
        if !rewritten.is_empty() && !out.contains(&rewritten) {
            out.push(rewritten);
        }
    }
    out
}

// ── 引用改写器注册表（表驱动；新增引用方=加一行） ───────────────────

pub struct SharedGroupRef {
    pub table: &'static str,
    pub key_column: &'static str,
}

pub const SHARED_GROUP_REFS: &[SharedGroupRef] = &[
    SharedGroupRef { table: "servers", key_column: "name" },
    SharedGroupRef { table: "groups", key_column: "name" },
    SharedGroupRef { table: "skills", key_column: "id" },
];

// ── 必抄 SQL（列名已按桌面实表核对） ────────────────────────────────

/// list_user_groups —— member_count = 该组去重成员数（全 source 计入）
const LIST_USER_GROUPS_SQL: &str = "
    SELECT g.name, g.description, g.created_at, g.updated_at,
           (SELECT COUNT(DISTINCT m.user_id) FROM user_group_memberships m
             WHERE m.group_name = g.name) AS member_count
    FROM user_groups g ORDER BY g.name";

/// get_user_group 复用同一 SELECT（单名过滤在 ORDER BY 之前拼 WHERE）。
const GET_USER_GROUP_SQL: &str = "
    SELECT g.name, g.description, g.created_at, g.updated_at,
           (SELECT COUNT(DISTINCT m.user_id) FROM user_group_memberships m
             WHERE m.group_name = g.name) AS member_count
    FROM user_groups g WHERE g.name = ?";

/// available_user_group_names —— 一等组名 ∪ users.user_groups 遗留投影名（JSON1 json_each）
const AVAILABLE_USER_GROUP_NAMES_SQL: &str = "
    SELECT name FROM user_groups
    UNION
    SELECT TRIM(j.value) FROM users, json_each(users.user_groups) AS j
     WHERE users.user_groups IS NOT NULL AND TRIM(j.value) <> ''
    ORDER BY 1";

/// list_user_group_members —— `disabled` 的来源是 `suspended`（users 表无 disabled 列）
const LIST_USER_GROUP_MEMBERS_SQL: &str = "
    SELECT u.username AS username,
           COALESCE(u.suspended, 0) != 0 AS disabled,
           m.source AS source
    FROM user_group_memberships m
    JOIN users u ON u.id = m.user_id
    WHERE m.group_name = ?
    ORDER BY u.username, m.source";

// ── 事务内组合件（*_conn：在调用方事务中执行） ───────────────────────

/// 遍历 SHARED_GROUP_REFS：每表粗筛 LIKE 后逐行 JSON 解析改写（有变化才 UPDATE）。
pub async fn cascade_rewrite_group_name_conn(
    conn: &mut SqliteConnection,
    old_name: &str,
    new_name: Option<&str>,
) -> Result<(), UserGroupError> {
    for reference in SHARED_GROUP_REFS {
        let sql = format!(
            "SELECT {} AS key, shared_with_user_groups AS shared FROM {} \
             WHERE shared_with_user_groups LIKE ?",
            reference.key_column, reference.table
        );
        let rows = sqlx::query(sqlx::AssertSqlSafe(&*sql))
            .bind(format!("%{}%", old_name))
            .fetch_all(&mut *conn)
            .await?;
        for row in rows {
            let key: String = row.try_get("key")?;
            let shared: String = row.try_get("shared")?;
            let list: Vec<String> = serde_json::from_str(&shared).unwrap_or_default();
            let rewritten = rewrite_name_list(&list, old_name, new_name);
            if rewritten == list {
                continue;
            }
            let update = format!(
                "UPDATE {} SET shared_with_user_groups = ? WHERE {} = ?",
                reference.table, reference.key_column
            );
            sqlx::query(sqlx::AssertSqlSafe(&*update))
                .bind(serde_json::to_string(&rewritten).unwrap_or_else(|_| "[]".to_string()))
                .bind(&key)
                .execute(&mut *conn)
                .await?;
        }
    }
    Ok(())
}

/// 每个 username：memberships（全 source）的 group_name 去重排序 ->
/// UPDATE users SET user_groups=<JSON 数组>（users.user_groups 是物化投影）。
pub async fn sync_user_groups_projection_conn(
    conn: &mut SqliteConnection,
    usernames: &[String],
) -> Result<(), UserGroupError> {
    for username in usernames {
        let names: Vec<String> = sqlx::query_scalar(
            "SELECT DISTINCT m.group_name FROM user_group_memberships m \
             JOIN users u ON u.id = m.user_id WHERE u.username = ? ORDER BY m.group_name",
        )
        .bind(username)
        .fetch_all(&mut *conn)
        .await?;
        let json = serde_json::to_string(&names).unwrap_or_else(|_| "[]".to_string());
        sqlx::query("UPDATE users SET user_groups = ? WHERE username = ?")
            .bind(&json)
            .bind(username)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

/// normalize 后 INSERT OR IGNORE INTO user_groups(name, description) VALUES (?, '')。
pub async fn ensure_group_by_name_conn(
    conn: &mut SqliteConnection,
    name: &str,
) -> Result<(), UserGroupError> {
    let name = normalize_user_group_name(name)?;
    sqlx::query("INSERT OR IGNORE INTO user_groups(name, description) VALUES (?, '')")
        .bind(&name)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

/// 供 `update_user.userGroups`（名字数组契约）：normalize + 去重 -> 每名
/// ensure_group_by_name_conn（缺失即建）-> 替换该用户 manual 成员集 ->
/// sync_user_groups_projection_conn -> 返回生效名列表（排序）。
/// 「仅外部 source 的组不提升为 manual」过滤插入点保留（桌面当前恒空）。
pub async fn reconcile_manual_user_groups_by_names_conn(
    conn: &mut SqliteConnection,
    username: &str,
    names: &[String],
) -> Result<Vec<String>, UserGroupError> {
    let mut effective: Vec<String> = Vec::new();
    for raw in names {
        let name = normalize_user_group_name(raw)?;
        if !effective.contains(&name) {
            effective.push(name);
        }
    }
    let user_id: Option<String> = sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
        .bind(username)
        .fetch_optional(&mut *conn)
        .await?;
    let Some(user_id) = user_id else {
        return Err(UserGroupError::NotFound(format!(
            "User '{username}' not found"
        )));
    };
    // 保留：仅外部 source 的组不提升为 manual（桌面当前恒空，兼容未来外部源）
    let external_only: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT group_name FROM user_group_memberships \
         WHERE user_id = ? AND source != 'manual'",
    )
    .bind(&user_id)
    .fetch_all(&mut *conn)
    .await?;
    for name in &effective {
        if external_only.contains(name) {
            continue;
        }
        ensure_group_by_name_conn(conn, name).await?;
    }
    sqlx::query("DELETE FROM user_group_memberships WHERE user_id = ? AND source = 'manual'")
        .bind(&user_id)
        .execute(&mut *conn)
        .await?;
    for name in &effective {
        if external_only.contains(name) {
            continue;
        }
        sqlx::query(
            "INSERT OR IGNORE INTO user_group_memberships(user_id, group_name, source) \
             VALUES (?, ?, 'manual')",
        )
        .bind(&user_id)
        .bind(name)
        .execute(&mut *conn)
        .await?;
    }
    sync_user_groups_projection_conn(conn, std::slice::from_ref(&username.to_string())).await?;
    effective.sort();
    Ok(effective)
}

pub async fn clear_memberships_for_user_conn(
    conn: &mut SqliteConnection,
    user_id: &str,
) -> Result<(), UserGroupError> {
    sqlx::query("DELETE FROM user_group_memberships WHERE user_id = ?")
        .bind(user_id)
        .execute(&mut *conn)
        .await?;
    Ok(())
}

// ── 对外 API（自开 BEGIN IMMEDIATE 事务，内部调 *_conn） ────────────

pub async fn list_user_groups() -> Result<Vec<UserGroupSummary>, UserGroupError> {
    let rows = sqlx::query(LIST_USER_GROUPS_SQL).fetch_all(db::pool()).await?;
    Ok(rows.iter().map(summary_from_row).collect())
}

pub async fn get_user_group(name: &str) -> Result<UserGroupSummary, UserGroupError> {
    let row = sqlx::query(GET_USER_GROUP_SQL)
        .bind(name)
        .fetch_optional(db::pool())
        .await?
        .ok_or_else(|| UserGroupError::NotFound("User group not found".to_string()))?;
    Ok(summary_from_row(&row))
}

fn summary_from_row(row: &sqlx::sqlite::SqliteRow) -> UserGroupSummary {
    let description: String = row.try_get("description").unwrap_or_default();
    UserGroupSummary {
        name: row.try_get("name").unwrap_or_default(),
        description: if description.is_empty() { None } else { Some(description) },
        member_count: row.try_get("member_count").unwrap_or(0),
        created_at: row.try_get("created_at").unwrap_or_default(),
        updated_at: row.try_get("updated_at").unwrap_or_default(),
    }
}

pub async fn create_user_group(
    name: &str,
    description: Option<&str>,
) -> Result<UserGroupSummary, UserGroupError> {
    let name = normalize_user_group_name(name)?;
    let description = normalize_user_group_description(description)?;
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    let taken: Option<String> =
        sqlx::query_scalar("SELECT name FROM user_groups WHERE name = ?")
            .bind(&name)
            .fetch_optional(&mut *tx)
            .await?;
    if taken.is_some() {
        return Err(UserGroupError::Conflict(format!(
            "User group \"{name}\" already exists"
        )));
    }
    sqlx::query("INSERT INTO user_groups(name, description) VALUES (?, ?)")
        .bind(&name)
        .bind(description.clone().unwrap_or_default())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    get_user_group(&name).await
}

pub async fn update_user_group(
    current_name: &str,
    new_name: Option<&str>,
    description: Option<&str>,
) -> Result<UserGroupSummary, UserGroupError> {
    let new_name = match new_name {
        Some(raw) => Some(normalize_user_group_name(raw)?),
        None => None,
    };
    let description = normalize_user_group_description(description)?;
    if new_name.is_none() && description.is_none() {
        return Err(UserGroupError::Validation(
            "At least one update field is required".to_string(),
        ));
    }
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    let exists: Option<String> =
        sqlx::query_scalar("SELECT name FROM user_groups WHERE name = ?")
            .bind(current_name)
            .fetch_optional(&mut *tx)
            .await?;
    if exists.is_none() {
        return Err(UserGroupError::NotFound("User group not found".to_string()));
    }
    let target = new_name.clone().unwrap_or_else(|| current_name.to_string());
    if target != current_name {
        let taken: Option<String> =
            sqlx::query_scalar("SELECT name FROM user_groups WHERE name = ?")
                .bind(&target)
                .fetch_optional(&mut *tx)
                .await?;
        if taken.is_some() {
            return Err(UserGroupError::Conflict(format!(
                "User group \"{target}\" already exists"
            )));
        }
    }
    let now = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let current_desc: String =
        sqlx::query_scalar("SELECT description FROM user_groups WHERE name = ?")
            .bind(current_name)
            .fetch_one(&mut *tx)
            .await?;
    let next_description = description.clone().unwrap_or(current_desc);
    sqlx::query("UPDATE user_groups SET name = ?, description = ?, updated_at = ? WHERE name = ?")
        .bind(&target)
        .bind(&next_description)
        .bind(&now)
        .bind(current_name)
        .execute(&mut *tx)
        .await?;
    if target != current_name {
        sqlx::query(
            "UPDATE user_group_memberships SET group_name = ?, updated_at = ? WHERE group_name = ?",
        )
        .bind(&target)
        .bind(&now)
        .bind(current_name)
        .execute(&mut *tx)
        .await?;
        cascade_rewrite_group_name_conn(&mut tx, current_name, Some(&target)).await?;
    }
    let affected: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT u.username FROM user_group_memberships m \
         JOIN users u ON u.id = m.user_id WHERE m.group_name = ?",
    )
    .bind(&target)
    .fetch_all(&mut *tx)
    .await?;
    sync_user_groups_projection_conn(&mut tx, &affected).await?;
    tx.commit().await?;
    get_user_group(&target).await
}

pub async fn delete_user_group(name: &str) -> Result<(), UserGroupError> {
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    let exists: Option<String> =
        sqlx::query_scalar("SELECT name FROM user_groups WHERE name = ?")
            .bind(name)
            .fetch_optional(&mut *tx)
            .await?;
    if exists.is_none() {
        return Err(UserGroupError::NotFound("User group not found".to_string()));
    }
    let affected: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT u.username FROM user_group_memberships m \
         JOIN users u ON u.id = m.user_id WHERE m.group_name = ?",
    )
    .bind(name)
    .fetch_all(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM user_group_memberships WHERE group_name = ?")
        .bind(name)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM user_groups WHERE name = ?")
        .bind(name)
        .execute(&mut *tx)
        .await?;
    cascade_rewrite_group_name_conn(&mut tx, name, None).await?;
    sync_user_groups_projection_conn(&mut tx, &affected).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn list_user_group_members(name: &str) -> Result<Vec<UserGroupMember>, UserGroupError> {
    let exists: Option<String> =
        sqlx::query_scalar("SELECT name FROM user_groups WHERE name = ?")
            .bind(name)
            .fetch_optional(db::pool())
            .await?;
    if exists.is_none() {
        return Err(UserGroupError::NotFound("User group not found".to_string()));
    }
    let rows = sqlx::query(LIST_USER_GROUP_MEMBERS_SQL)
        .bind(name)
        .fetch_all(db::pool())
        .await?;
    // 按 username 聚合 sources（去重排序）
    let mut order: Vec<String> = Vec::new();
    let mut by_user: std::collections::HashMap<String, (bool, Vec<String>)> =
        std::collections::HashMap::new();
    for row in &rows {
        let username: String = row.try_get("username")?;
        let disabled: bool = row.try_get("disabled")?;
        let source: String = row.try_get("source")?;
        let entry = by_user.entry(username.clone()).or_insert_with(|| {
            order.push(username.clone());
            (disabled, Vec::new())
        });
        if !entry.1.contains(&source) {
            entry.1.push(source);
        }
    }
    Ok(order
        .into_iter()
        .map(|username| {
            let (disabled, mut sources) = by_user.remove(&username).unwrap_or((false, vec![]));
            sources.sort();
            UserGroupMember { username, disabled, sources }
        })
        .collect())
}

/// PUT 全量替换 manual 成员；空串/未知用户名 -> Validation("Unknown user(s): ...")。
pub async fn set_user_group_members(
    name: &str,
    usernames: &[String],
    granted_by: Option<&str>,
) -> Result<Vec<UserGroupMember>, UserGroupError> {
    let mut cleaned: Vec<String> = Vec::new();
    for raw in usernames {
        let username = raw.trim();
        if username.is_empty() {
            return Err(UserGroupError::Validation(
                "Usernames cannot be empty".to_string(),
            ));
        }
        if !cleaned.iter().any(|u| u == username) {
            cleaned.push(username.to_string());
        }
    }
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    let exists: Option<String> =
        sqlx::query_scalar("SELECT name FROM user_groups WHERE name = ?")
            .bind(name)
            .fetch_optional(&mut *tx)
            .await?;
    if exists.is_none() {
        return Err(UserGroupError::NotFound("User group not found".to_string()));
    }
    let mut user_ids: Vec<(String, String)> = Vec::new();
    let mut unknown: Vec<String> = Vec::new();
    for username in &cleaned {
        let id: Option<String> = sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
            .bind(username)
            .fetch_optional(&mut *tx)
            .await?;
        match id {
            Some(id) => user_ids.push((username.clone(), id)),
            None => unknown.push(username.clone()),
        }
    }
    if !unknown.is_empty() {
        return Err(UserGroupError::Validation(format!(
            "Unknown user(s): {}",
            unknown.join(", ")
        )));
    }
    sqlx::query("DELETE FROM user_group_memberships WHERE group_name = ? AND source = 'manual'")
        .bind(name)
        .execute(&mut *tx)
        .await?;
    for (_, user_id) in &user_ids {
        sqlx::query(
            "INSERT OR REPLACE INTO user_group_memberships(user_id, group_name, source, granted_by) \
             VALUES (?, ?, 'manual', ?)",
        )
        .bind(user_id)
        .bind(name)
        .bind(granted_by)
        .execute(&mut *tx)
        .await?;
    }
    // 旧 ∪ 新 用户都重算投影
    let mut affected: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT u.username FROM user_group_memberships m \
         JOIN users u ON u.id = m.user_id WHERE m.group_name = ?",
    )
    .bind(name)
    .fetch_all(&mut *tx)
    .await?;
    for (username, _) in &user_ids {
        if !affected.contains(username) {
            affected.push(username.clone());
        }
    }
    sync_user_groups_projection_conn(&mut tx, &affected).await?;
    tx.commit().await?;
    list_user_group_members(name).await
}

/// T17.7 (#1940 parity): rebuild a group's memberships for the
/// `settings_sync` source only — manual memberships are managed elsewhere
/// and must survive a settings import. `[]` revokes every synced membership;
/// unknown usernames are a hard error (fail-closed, upstream parity).
pub async fn set_user_group_members_for_settings_sync(
    name: &str,
    usernames: &[String],
) -> Result<(), UserGroupError> {
    let mut cleaned: Vec<String> = Vec::new();
    for raw in usernames {
        let username = raw.trim();
        if username.is_empty() {
            return Err(UserGroupError::Validation(
                "Usernames cannot be empty".to_string(),
            ));
        }
        if !cleaned.iter().any(|u| u == username) {
            cleaned.push(username.to_string());
        }
    }
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    let exists: Option<String> =
        sqlx::query_scalar("SELECT name FROM user_groups WHERE name = ?")
            .bind(name)
            .fetch_optional(&mut *tx)
            .await?;
    if exists.is_none() {
        return Err(UserGroupError::NotFound("User group not found".to_string()));
    }
    let mut user_ids: Vec<String> = Vec::new();
    let mut unknown: Vec<String> = Vec::new();
    for username in &cleaned {
        let id: Option<String> = sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
            .bind(username)
            .fetch_optional(&mut *tx)
            .await?;
        match id {
            Some(id) => user_ids.push(id),
            None => unknown.push(username.clone()),
        }
    }
    if !unknown.is_empty() {
        return Err(UserGroupError::Validation(format!(
            "Unknown user(s): {}",
            unknown.join(", ")
        )));
    }
    sqlx::query(
        "DELETE FROM user_group_memberships WHERE group_name = ? AND source = 'settings_sync'",
    )
    .bind(name)
    .execute(&mut *tx)
    .await?;
    for user_id in &user_ids {
        sqlx::query(
            "INSERT OR REPLACE INTO user_group_memberships(user_id, group_name, source, granted_by) \
             VALUES (?, ?, 'settings_sync', 'settings_import')",
        )
        .bind(user_id)
        .bind(name)
        .execute(&mut *tx)
        .await?;
    }
    let mut affected: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT u.username FROM user_group_memberships m \
         JOIN users u ON u.id = m.user_id WHERE m.group_name = ?",
    )
    .bind(name)
    .fetch_all(&mut *tx)
    .await?;
    for username in &cleaned {
        if !affected.contains(username) {
            affected.push(username.clone());
        }
    }
    sync_user_groups_projection_conn(&mut tx, &affected).await?;
    tx.commit().await?;
    Ok(())
}

pub async fn reconcile_manual_user_groups_by_names(
    username: &str,
    names: &[String],
) -> Result<Vec<String>, UserGroupError> {
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    let effective = reconcile_manual_user_groups_by_names_conn(&mut tx, username, names).await?;
    tx.commit().await?;
    Ok(effective)
}

/// = SELECT name FROM user_groups ∪ users.user_groups 遗留名，trim 非空去重升序。
pub async fn available_user_group_names() -> Result<Vec<String>, UserGroupError> {
    let rows: Vec<String> = sqlx::query_scalar(AVAILABLE_USER_GROUP_NAMES_SQL)
        .fetch_all(db::pool())
        .await?;
    let mut names: Vec<String> = rows
        .into_iter()
        .map(|n| n.trim().to_string())
        .filter(|n| !n.is_empty())
        .collect();
    names.sort();
    names.dedup();
    Ok(names)
}

/// 幂等回填（每次启动执行）：四列 JSON 名集 -> 建组行 + manual membership +
/// 投影重算。迁移只做 DDL，回填是可重复执行的数据整理。
pub async fn ensure_user_groups_backfilled() -> Result<(), UserGroupError> {
    let pool = db::pool();
    let mut names: Vec<String> = Vec::new();
    for sql in [
        "SELECT user_groups AS v FROM users",
        "SELECT shared_with_user_groups AS v FROM servers",
        "SELECT shared_with_user_groups AS v FROM groups",
        "SELECT shared_with_user_groups AS v FROM skills",
    ] {
        let rows: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
            .fetch_all(pool)
            .await
            .unwrap_or_default();
        for raw in rows {
            let list: Vec<String> = serde_json::from_str(&raw).unwrap_or_default();
            for item in list {
                let name = item.trim().to_string();
                if !name.is_empty()
                    && name.len() <= MAX_USER_GROUP_NAME_LENGTH
                    && !names.contains(&name)
                {
                    names.push(name);
                }
            }
        }
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut created = 0i64;
    for name in &names {
        let result =
            sqlx::query("INSERT OR IGNORE INTO user_groups(name, description) VALUES (?, '')")
                .bind(name)
                .execute(&mut *tx)
                .await?;
        created += result.rows_affected() as i64;
    }
    let mut memberships = 0i64;
    let users: Vec<(String, String)> = sqlx::query_as("SELECT id, user_groups FROM users")
        .fetch_all(&mut *tx)
        .await?;
    let mut usernames: Vec<String> = Vec::new();
    for (user_id, raw) in &users {
        let list: Vec<String> = serde_json::from_str(raw).unwrap_or_default();
        for item in list {
            let name = item.trim().to_string();
            if name.is_empty() || name.len() > MAX_USER_GROUP_NAME_LENGTH {
                continue;
            }
            let result = sqlx::query(
                "INSERT OR IGNORE INTO user_group_memberships(user_id, group_name, source) \
                 VALUES (?, ?, 'manual')",
            )
            .bind(user_id)
            .bind(&name)
            .execute(&mut *tx)
            .await?;
            memberships += result.rows_affected() as i64;
            let username: String = sqlx::query_scalar("SELECT username FROM users WHERE id = ?")
                .bind(user_id)
                .fetch_one(&mut *tx)
                .await?;
            if !usernames.contains(&username) {
                usernames.push(username);
            }
        }
    }
    sync_user_groups_projection_conn(&mut tx, &usernames).await?;
    tx.commit().await?;
    if created > 0 || memberships > 0 {
        crate::services::app_logger::log_to_db(
            "info",
            &format!("[user_groups] backfill: created={created} memberships={memberships}"),
        );
    }
    Ok(())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// 共享 file-backed 测试池 + backfill 全表扫描：DB 用例串行化防交叉写入。
    pub(crate) static TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[test]
    fn normalize_user_group_name_trims_and_bounds() {
        assert_eq!(normalize_user_group_name("  eng  ").unwrap(), "eng");
        assert!(normalize_user_group_name("   ").is_err());
        let long = "x".repeat(MAX_USER_GROUP_NAME_LENGTH + 1);
        assert!(normalize_user_group_name(&long).is_err());
        let max = "x".repeat(MAX_USER_GROUP_NAME_LENGTH);
        assert!(normalize_user_group_name(&max).is_ok());
    }

    #[test]
    fn normalize_user_group_description_rules() {
        assert_eq!(normalize_user_group_description(None).unwrap(), None);
        assert_eq!(normalize_user_group_description(Some("  ")).unwrap(), None);
        assert_eq!(
            normalize_user_group_description(Some(" d ")).unwrap(),
            Some("d".to_string())
        );
        let long = "x".repeat(MAX_USER_GROUP_DESCRIPTION_LENGTH + 1);
        assert!(normalize_user_group_description(Some(&long)).is_err());
    }

    #[test]
    fn rewrite_name_list_replace_remove_dedup() {
        let list = vec![
            "a".to_string(),
            "old".to_string(),
            "b".to_string(),
            "old".to_string(),
        ];
        assert_eq!(
            rewrite_name_list(&list, "old", Some("new")),
            vec!["a", "new", "b"]
        );
        assert_eq!(rewrite_name_list(&list, "old", None), vec!["a", "b"]);
        // 无命中：原样返回（去重后）
        assert_eq!(
            rewrite_name_list(&list, "zzz", Some("n")),
            vec!["a", "old", "b"]
        );
    }

    /// 共享 seed：给三张引用表 + 用户投影 + memberships 造数据（全部唯一名，防并行串数据）。
    async fn seed_group_refs(tag: &str, group: &str, username: &str) {
        let pool = crate::db::pool();
        for (table, key_col, key) in [
            ("servers", "name", "srv"),
            ("groups", "name", "grp"),
            ("skills", "id", "skl"),
        ] {
            // skills.dir_name 是 TEXT NOT NULL UNIQUE 且无默认值：漏列 → 运行期 panic。
            let is_skill = table == "skills";
            let sql = if is_skill {
                format!(
                    "INSERT INTO {table} ({key_col}, shared_with_user_groups, dir_name) VALUES (?, ?, ?)"
                )
            } else {
                format!("INSERT INTO {table} ({key_col}, shared_with_user_groups) VALUES (?, ?)")
            };
            let q = sqlx::query(sqlx::AssertSqlSafe(&*sql))
                .bind(format!("{key}_{tag}"))
                .bind(format!("[\"{group}\",\"keep\"]"));
            if is_skill {
                q.bind(format!("dir_{key}_{tag}")).execute(pool).await.unwrap();
            } else {
                q.execute(pool).await.unwrap();
            }
        }
        sqlx::query("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, 'x', 'user')")
            .bind(format!("uid_{tag}"))
            .bind(username)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("UPDATE users SET user_groups = ? WHERE username = ?")
            .bind(format!("[\"{group}\"]"))
            .bind(username)
            .execute(pool)
            .await
            .unwrap();
        // OR IGNORE：并行的 backfill 用例可能已按投影先行插入同一行
        sqlx::query("INSERT OR IGNORE INTO user_group_memberships (user_id, group_name, source) VALUES (?, ?, 'manual')")
            .bind(format!("uid_{tag}"))
            .bind(group)
            .execute(pool)
            .await
            .unwrap();
        sqlx::query("INSERT OR IGNORE INTO user_groups (name) VALUES (?)")
            .bind(group)
            .execute(pool)
            .await
            .unwrap();
    }

    async fn shared_list(table: &str, key_col: &str, key: &str) -> Vec<String> {
        let sql = format!("SELECT shared_with_user_groups FROM {table} WHERE {key_col} = ?");
        let raw: String = sqlx::query_scalar(sqlx::AssertSqlSafe(&*sql))
            .bind(key)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        serde_json::from_str(&raw).unwrap()
    }

    #[tokio::test]
    async fn create_conflicts_on_duplicate_name() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let name = format!("ug_{}", uuid::Uuid::new_v4().simple());
        create_user_group(&name, None).await.unwrap();
        let err = create_user_group(&name, None).await.unwrap_err();
        assert!(matches!(err, UserGroupError::Conflict(_)));
    }

    #[tokio::test]
    async fn get_missing_group_returns_not_found() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let err = get_user_group("no_such_group_xyz").await.unwrap_err();
        assert!(matches!(err, UserGroupError::NotFound(_)));
    }

    #[tokio::test]
    async fn rename_cascades_all_four_references_atomically() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let user = format!("u_{tag}");
        let old = format!("old_{tag}");
        let new = format!("new_{tag}");
        seed_group_refs(&tag, &old, &user).await;
        update_user_group(&old, Some(&new), None).await.unwrap();
        assert_eq!(shared_list("servers", "name", &format!("srv_{tag}")).await, vec![new.clone(), "keep".to_string()]);
        assert_eq!(shared_list("groups", "name", &format!("grp_{tag}")).await, vec![new.clone(), "keep".to_string()]);
        assert_eq!(shared_list("skills", "id", &format!("skl_{tag}")).await, vec![new.clone(), "keep".to_string()]);
        let membership: String = sqlx::query_scalar("SELECT group_name FROM user_group_memberships WHERE user_id = ?")
            .bind(format!("uid_{tag}"))
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!(membership, new);
        let projection: String = sqlx::query_scalar("SELECT user_groups FROM users WHERE username = ?")
            .bind(&user)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!(projection, format!("[\"{new}\"]"));

        // 原子性注入：改到已存在名 → Conflict 且零部分写入
        let taken = format!("taken_{tag}");
        create_user_group(&taken, None).await.unwrap();
        let err = update_user_group(&new, Some(&taken), None).await.unwrap_err();
        assert!(matches!(err, UserGroupError::Conflict(_)));
        assert_eq!(shared_list("servers", "name", &format!("srv_{tag}")).await, vec![new.clone(), "keep".to_string()]);
        let membership: String = sqlx::query_scalar("SELECT group_name FROM user_group_memberships WHERE user_id = ?")
            .bind(format!("uid_{tag}"))
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!(membership, new);
        let new_exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_groups WHERE name = ?")
            .bind(&new)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        let taken_exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_groups WHERE name = ?")
            .bind(&taken)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!((new_exists, taken_exists), (1, 1));
    }

    #[tokio::test]
    async fn rename_to_existing_name_conflicts() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let a = format!("ug_{}", uuid::Uuid::new_v4().simple());
        let b = format!("ug_{}", uuid::Uuid::new_v4().simple());
        create_user_group(&a, None).await.unwrap();
        create_user_group(&b, None).await.unwrap();
        let err = update_user_group(&a, Some(&b), None).await.unwrap_err();
        assert!(matches!(err, UserGroupError::Conflict(_)));
    }

    #[tokio::test]
    async fn delete_removes_memberships_and_shared_references() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let user = format!("u_{tag}");
        let gone = format!("gone_{tag}");
        seed_group_refs(&tag, &gone, &user).await;
        delete_user_group(&gone).await.unwrap();
        assert_eq!(shared_list("servers", "name", &format!("srv_{tag}")).await, vec!["keep"]);
        assert_eq!(shared_list("groups", "name", &format!("grp_{tag}")).await, vec!["keep"]);
        assert_eq!(shared_list("skills", "id", &format!("skl_{tag}")).await, vec!["keep"]);
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_group_memberships WHERE group_name = ?")
            .bind(&gone)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!(count, 0);
        let projection: String = sqlx::query_scalar("SELECT user_groups FROM users WHERE username = ?")
            .bind(&user)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!(projection, "[]");
    }

    #[tokio::test]
    async fn set_members_is_full_replacement() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let group = format!("ug_{tag}");
        create_user_group(&group, None).await.unwrap();
        let mut users = Vec::new();
        for u in ["a", "b", "c"] {
            let name = format!("{u}_{tag}");
            sqlx::query("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, 'x', 'user')")
                .bind(format!("uid_{u}_{tag}"))
                .bind(&name)
                .execute(crate::db::pool())
                .await
                .unwrap();
            users.push(name);
        }
        set_user_group_members(&group, &users, Some("admin")).await.unwrap();
        set_user_group_members(&group, &[users[1].clone(), format!("c_{tag}")], Some("admin")).await.unwrap();
        let members = list_user_group_members(&group).await.unwrap();
        let names: Vec<String> = members.iter().map(|m| m.username.clone()).collect();
        assert_eq!(names, vec![format!("b_{tag}"), format!("c_{tag}")]);
        let granted: Option<String> = sqlx::query_scalar("SELECT granted_by FROM user_group_memberships WHERE group_name = ? LIMIT 1")
            .bind(&group)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!(granted.as_deref(), Some("admin"));
    }

    #[tokio::test]
    async fn set_members_rejects_unknown_users() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let group = format!("ug_{}", uuid::Uuid::new_v4().simple());
        create_user_group(&group, None).await.unwrap();
        let err = set_user_group_members(&group, &["ghost_user_xyz".to_string()], None).await.unwrap_err();
        assert!(matches!(err, UserGroupError::Validation(_)));
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_group_memberships WHERE group_name = ?")
            .bind(&group)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!(count, 0, "no partial writes");
    }

    #[tokio::test]
    async fn reconcile_creates_missing_groups_and_replaces_manual_set() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let user = format!("u_{tag}");
        sqlx::query("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, 'x', 'user')")
            .bind(format!("uid_{tag}"))
            .bind(&user)
            .execute(crate::db::pool())
            .await
            .unwrap();
        let g1 = format!("g1_{tag}");
        let g2 = format!("g2_{tag}");
        let effective = reconcile_manual_user_groups_by_names(&user, &[g1.clone(), g2.clone()])
            .await
            .unwrap();
        assert_eq!(effective, vec![g1.clone(), g2.clone()]);
        for g in [&g1, &g2] {
            let exists: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_groups WHERE name = ?")
                .bind(g)
                .fetch_one(crate::db::pool())
                .await
                .unwrap();
            assert_eq!(exists, 1, "missing group auto-created");
        }
        let projection: String = sqlx::query_scalar("SELECT user_groups FROM users WHERE username = ?")
            .bind(&user)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        let names: Vec<String> = serde_json::from_str(&projection).unwrap();
        assert_eq!(names, vec![g1, g2]);
    }

    #[tokio::test]
    async fn available_names_unions_tables_and_legacy_projection() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let first_class = format!("fc_{tag}");
        create_user_group(&first_class, None).await.unwrap();
        // 遗留投影名（无 membership/组行）
        let legacy_user = format!("lu_{tag}");
        sqlx::query("INSERT INTO users (id, username, password_hash, role, user_groups) VALUES (?, ?, 'x', 'user', ?)")
            .bind(format!("uid_{tag}"))
            .bind(&legacy_user)
            .bind(format!("[\"legacy_{tag}\"]"))
            .execute(crate::db::pool())
            .await
            .unwrap();
        let names = available_user_group_names().await.unwrap();
        assert!(names.contains(&first_class));
        assert!(names.contains(&format!("legacy_{tag}")));
    }

    #[tokio::test]
    async fn backfill_is_idempotent() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let user = format!("bu_{tag}");
        sqlx::query("INSERT INTO users (id, username, password_hash, role, user_groups) VALUES (?, ?, 'x', 'user', ?)")
            .bind(format!("uid_{tag}"))
            .bind(&user)
            .bind(format!("[\"bf_{tag}\"]"))
            .execute(crate::db::pool())
            .await
            .unwrap();
        ensure_user_groups_backfilled().await.unwrap();
        let count1: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_group_memberships WHERE group_name = ?")
            .bind(format!("bf_{tag}"))
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        ensure_user_groups_backfilled().await.unwrap();
        let count2: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_group_memberships WHERE group_name = ?")
            .bind(format!("bf_{tag}"))
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!((count1, count2), (1, 1), "second run adds nothing");
    }

    #[tokio::test]
    async fn clear_memberships_for_user_removes_only_that_user() {
        let _guard = TEST_LOCK.lock().await;
        crate::db::ensure_test_pool().await;
        let tag = uuid::Uuid::new_v4().simple().to_string();
        let group = format!("ug_{tag}");
        create_user_group(&group, None).await.unwrap();
        for u in ["x", "y"] {
            sqlx::query("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, 'x', 'user')")
                .bind(format!("uid_{u}_{tag}"))
                .bind(format!("{u}_{tag}"))
                .execute(crate::db::pool())
                .await
                .unwrap();
            sqlx::query("INSERT INTO user_group_memberships (user_id, group_name, source) VALUES (?, ?, 'manual')")
                .bind(format!("uid_{u}_{tag}"))
                .bind(&group)
                .execute(crate::db::pool())
                .await
                .unwrap();
        }
        let mut conn = crate::db::pool().acquire().await.unwrap();
        clear_memberships_for_user_conn(&mut conn, &format!("uid_x_{tag}")).await.unwrap();
        drop(conn);
        let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM user_group_memberships WHERE group_name = ?")
            .bind(&group)
            .fetch_one(crate::db::pool())
            .await
            .unwrap();
        assert_eq!(remaining, 1);
    }
}
