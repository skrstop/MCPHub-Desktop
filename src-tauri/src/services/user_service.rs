use crate::{
    auth,
    db,
    models::user::{User, UserInfo, UserPayload, UserRole},
    services::user_group_service,
};
use anyhow::Result;
use chrono::Local;
use sqlx::Row;
use std::collections::HashMap;
use uuid::Uuid;

/// Usernames reserved for system use (case-insensitive).
const RESERVED_USERNAMES: &[&str] = &["system", "admin", "guest", "root"];

/// Default grants for newly created non-admin users ("标准用户" preset).
pub const DEFAULT_USER_PRESET: &[&str] = &[
    "dashboard",
    "servers.view", "servers.call", "servers.manage", "servers.tools",
    "groups.view", "groups.manage",
    "prompts.manage", "resources.manage",
    "market.view",
];

/// Check if a username is reserved for system use.
/// Returns the reason string if reserved, or null if allowed.
fn check_reserved_username(username: &str) -> Option<String> {
    let lower = username.to_lowercase();
    if RESERVED_USERNAMES.contains(&lower.as_str()) {
        Some(format!("Username '{}' is reserved and cannot be used", username))
    } else {
        None
    }
}

/// 密码强度策略（上游 parity）：≥8 位，且同时含字母、数字、特殊字符。
/// 特殊字符 = ASCII 标点（char::is_ascii_punctuation），与前端 `isAsciiPunctuation`
/// 同定义（#1693 前后端统一；改定义必须两处同步）。
/// 返回 Err(原因) 表示不合格。
pub fn validate_password_strength(password: &str) -> Result<()> {
    if password.chars().count() < 8 {
        return Err(anyhow::anyhow!("Password must be at least 8 characters"));
    }
    let has_letter = password.chars().any(|c| c.is_ascii_alphabetic() || c.is_alphabetic());
    let has_digit = password.chars().any(|c| c.is_ascii_digit());
    let has_special = password.chars().any(|c| c.is_ascii_punctuation());
    if !has_letter || !has_digit || !has_special {
        return Err(anyhow::anyhow!(
            "Password must contain letters, digits, and special characters"
        ));
    }
    Ok(())
}

/// 保留用户名动态扫描（上游 registrationService parity）：用户名与现有
/// 资源标识（服务器/分组名）冲突时拒绝，防止身份抢占/混淆。
async fn check_username_resource_conflict(username: &str) -> Option<String> {
    let server_hit: Option<String> = sqlx::query_scalar("SELECT name FROM servers WHERE LOWER(name) = LOWER(?) LIMIT 1")
        .bind(username)
        .fetch_optional(db::pool())
        .await
        .ok()
        .flatten();
    if server_hit.is_some() {
        return Some(format!(
            "Username '{}' conflicts with an existing server name and cannot be used",
            username
        ));
    }
    let group_hit: Option<String> = sqlx::query_scalar("SELECT name FROM groups WHERE LOWER(name) = LOWER(?) LIMIT 1")
        .bind(username)
        .fetch_optional(db::pool())
        .await
        .ok()
        .flatten();
    if group_hit.is_some() {
        return Some(format!(
            "Username '{}' conflicts with an existing group name and cannot be used",
            username
        ));
    }
    None
}

fn role_from_str(s: &str) -> UserRole {
    if s == "admin" { UserRole::Admin } else { UserRole::User }
}

/// Parse the users.permissions JSON column leniently: bad/empty values must
/// not fail the whole user lookup — treated as no grants. Accepts both the
/// current format (JSON array of granted permission-point keys) and the
/// legacy map format ({domain: "r"|"rw"} — any entry counts as granted).
fn permissions_from_str(raw: Option<String>) -> Option<Vec<String>> {
    let raw = raw?;
    if raw.trim().is_empty() {
        return None;
    }
    let parsed: Option<Vec<String>> = match serde_json::from_str::<Vec<String>>(&raw) {
        Ok(list) => Some(list),
        Err(_) => serde_json::from_str::<HashMap<String, String>>(&raw)
            .ok()
            .map(|m| m.into_keys().collect()),
    };
    match parsed {
        Some(list) if !list.is_empty() => Some(list),
        _ => None,
    }
}


/// Lenient JSON string-array column reader: NULL/ malformed → None.
fn json_string_list(v: Option<String>) -> Option<Vec<String>> {
    let v = v?;
    if v.trim().is_empty() {
        return None;
    }
    serde_json::from_str::<Vec<String>>(&v).ok().filter(|l| !l.is_empty())
}

/// 用户组名列表（data_scope 分享判定用）；用户不存在/无组 → 空。
/// users.allow_user_skill_import read (P6, non-admin import gate).
pub async fn allow_user_skill_import_of(username: &str) -> Option<bool> {
    let v: Option<i64> =
        sqlx::query_scalar("SELECT allow_user_skill_import FROM users WHERE username = ?")
            .bind(username)
            .fetch_optional(db::pool())
            .await
            .ok()
            .flatten();
    v.map(|n| n != 0)
}

/// users.allow_stdio_install read (origin #1628, non-admin stdio gate).
pub async fn allow_stdio_install_of(username: &str) -> Option<bool> {
    let v: Option<i64> =
        sqlx::query_scalar("SELECT allow_stdio_install FROM users WHERE username = ?")
            .bind(username)
            .fetch_optional(db::pool())
            .await
            .ok()
            .flatten();
    v.map(|n| n != 0)
}

pub async fn user_groups_of(username: &str) -> Result<Vec<String>> {
    let v: Option<String> = sqlx::query_scalar("SELECT user_groups FROM users WHERE username = ?")
        .bind(username)
        .fetch_optional(db::pool())
        .await?
        .flatten();
    Ok(json_string_list(v).unwrap_or_default())
}

pub async fn find_by_username(username: &str) -> Result<Option<User>> {
    let row = sqlx::query(
        "SELECT id, username, password_hash, role, suspended, suspended_until, permissions, user_groups, allow_user_skill_import, allow_stdio_install, created_at, updated_at FROM users WHERE username = ?",
    )
    .bind(username)
    .fetch_optional(db::pool())
    .await?;

    match row {
        None => Ok(None),
        Some(r_user) => {
            let mut user = User {
                id: r_user.try_get("id")?,
                username: r_user.try_get("username")?,
                password_hash: r_user.try_get("password_hash")?,
                role: role_from_str(r_user.try_get("role")?),
                // Lenient read: a pre-v46 DB (or a hand-edited row) must not make
                // the whole user lookup fail — treat unreadable value as active.
                suspended: r_user.try_get::<Option<i64>, _>("suspended").ok().flatten().unwrap_or(0) != 0,
                suspended_until: r_user.try_get::<Option<String>, _>("suspended_until").ok().flatten(),
                permissions: permissions_from_str(r_user.try_get("permissions").ok().flatten()),
                user_groups: json_string_list(r_user.try_get::<Option<String>, _>("user_groups").ok().flatten()),
                allow_user_skill_import: r_user.try_get::<i64, _>("allow_user_skill_import").unwrap_or(0) != 0,
                allow_stdio_install: r_user.try_get::<i64, _>("allow_stdio_install").unwrap_or(0) != 0,
                created_at: r_user.try_get("created_at")?,
                updated_at: r_user.try_get("updated_at")?,
            };
            auto_unsuspend_if_expired(&mut user).await;
            Ok(Some(user))
        }
    }
}

pub async fn list_all() -> Result<Vec<UserInfo>> {
    let rows = sqlx::query(
        "SELECT id, username, role, suspended, suspended_until, permissions, user_groups, allow_user_skill_import, allow_stdio_install, created_at FROM users ORDER BY username",
    )
    .fetch_all(db::pool())
    .await?;

    rows.into_iter()
        .map(|r| {
            Ok(UserInfo {
                id: r.try_get("id")?,
                username: r.try_get("username")?,
                role: role_from_str(r.try_get("role")?),
                suspended: r.try_get::<Option<i64>, _>("suspended").ok().flatten().unwrap_or(0) != 0,
                suspended_until: r.try_get::<Option<String>, _>("suspended_until").ok().flatten(),
                permissions: permissions_from_str(r.try_get("permissions").ok().flatten()),
                user_groups: json_string_list(r.try_get::<Option<String>, _>("user_groups").ok().flatten()),
                allow_user_skill_import: r.try_get::<i64, _>("allow_user_skill_import").unwrap_or(0) != 0,
                allow_stdio_install: r.try_get::<i64, _>("allow_stdio_install").unwrap_or(0) != 0,
                created_at: r.try_get("created_at")?,
            })
        })
        .collect()
}

pub async fn create(payload: &UserPayload) -> Result<UserInfo> {
    // Reject empty usernames (parity with the password check below; review
    // round 10).
    if payload.username.trim().is_empty() {
        return Err(anyhow::anyhow!("Username must not be empty"));
    }
    // Check reserved usernames
    if let Some(reason) = check_reserved_username(&payload.username) {
        log::warn!("User creation blocked: {}", reason);
        return Err(anyhow::anyhow!(reason));
    }

    // Reject empty/whitespace-only passwords (settings_import feeds external
    // JSON here; an empty hash would create a lock-out-able account).
    if payload.password.trim().is_empty() {
        return Err(anyhow::anyhow!("Password must not be empty"));
    }
    // 密码强度策略（P3）：≥8 位字母+数字+特殊字符
    validate_password_strength(&payload.password)?;
    // 保留用户名动态扫描（P3）：与服务器/分组名冲突拒绝
    if let Some(reason) = check_username_resource_conflict(&payload.username).await {
        return Err(anyhow::anyhow!(reason));
    }
    let id = Uuid::new_v4().to_string();
    let hash = auth::hash_password(&payload.password)?;
    let role = match payload.role {
        Some(UserRole::Admin) => "admin",
        _ => "user",
    };
    // Admins bypass permission checks entirely — never store a grant list.
    // New users without an explicit grant list get the "普通用户" default
    // preset (dashboard/servers/groups/prompts/resources/market).
    let effective_perms: Vec<String> = match payload.permissions.as_ref() {
        Some(list) if role != "admin" => list.clone(),
        _ if role != "admin" => DEFAULT_USER_PRESET.iter().map(|s| s.to_string()).collect(),
        _ => Vec::new(),
    };
    let permissions_json = if role != "admin" && !effective_perms.is_empty() {
        Some(serde_json::to_string(&effective_perms).unwrap_or_default())
    } else {
        None
    };
    let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

    // BEGIN IMMEDIATE + in-tx duplicate check: the pre-check and the insert
    // must share the write lock, or two concurrent creates can both pass the
    // check and one dies on the UNIQUE constraint with a raw DB error.
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    let taken: Option<String> = sqlx::query_scalar("SELECT username FROM users WHERE username = ?")
        .bind(&payload.username)
        .fetch_optional(&mut *tx)
        .await?;
    if taken.is_some() {
        return Err(anyhow::anyhow!("Username '{}' already exists", payload.username));
    }
    sqlx::query(
        "INSERT INTO users (id, username, password_hash, role, suspended, permissions, user_groups, allow_user_skill_import, allow_stdio_install, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&payload.username)
    .bind(&hash)
    .bind(role)
    .bind(&permissions_json)
    .bind(payload.user_groups.as_ref().map(serde_json::to_string).transpose()?.unwrap_or_else(|| "[]".to_string()))
    .bind(payload.allow_user_skill_import)
    .bind(payload.allow_stdio_install)
    .bind(&now)
    .bind(&now)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(UserInfo {
        id,
        username: payload.username.clone(),
        role: payload.role.clone().unwrap_or_default(),
        suspended: false,
        permissions: (role != "admin").then(|| effective_perms.clone()).filter(|l| !l.is_empty()),
        user_groups: payload.user_groups.clone(),
        allow_user_skill_import: payload.allow_user_skill_import,
        allow_stdio_install: payload.allow_stdio_install,
        created_at: now,
        suspended_until: None,
})
}

pub async fn update_password(user_id: &str, new_password: &str) -> Result<()> {
    if new_password.trim().is_empty() {
        return Err(anyhow::anyhow!("Password must not be empty"));
    }
    // 自助改密路径此前是唯一不校验强度的写入口（create/update_by_username
    // 都校验）——绕过前端的调用方可把密码改成弱口令。
    validate_password_strength(new_password)?;
    let hash = auth::hash_password(new_password)?;
    let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let affected = sqlx::query(
        "UPDATE users SET password_hash=?, updated_at=? WHERE id=?",
    )
    .bind(&hash)
    .bind(&now)
    .bind(user_id)
    .execute(db::pool())
    .await?
    .rows_affected();
    // 0 rows = unknown user: report instead of silently succeeding (review
    // round 10).
    if affected == 0 {
        return Err(anyhow::anyhow!("User not found"));
    }
    Ok(())
}

/// Update a user by username: optionally change role and/or password.
pub async fn update_by_username(
    username: &str,
    is_admin: Option<bool>,
    new_password: Option<&str>,
    permissions: Option<&Vec<String>>,
    new_username: Option<&str>,
    user_groups: Option<&Vec<String>>,
    allow_user_skill_import: Option<bool>,
    allow_stdio_install: Option<bool>,
) -> Result<UserInfo> {
    let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    // Validate BEFORE any write: previously the role UPDATE committed first
    // and an empty-password rejection afterwards left a half-applied change
    // (review round 10).
    if let Some(pw) = new_password {
        if pw.trim().is_empty() {
            return Err(anyhow::anyhow!("password must not be empty"));
        }
        // 密码强度策略（P3）
        validate_password_strength(pw)?;
    }
    let hash = match new_password {
        Some(pw) => Some(auth::hash_password(pw)?),
        None => None,
    };
    // Rename validation BEFORE any write (same validate-first pattern as the
    // password branch): non-empty, not reserved. The duplicate check runs
    // inside the tx (race-free with the rename UPDATE).
    let rename_candidate: Option<String> = match new_username {
        Some(nu) if !nu.trim().is_empty() && nu != username => Some(nu.trim().to_string()),
        _ => None,
    };
    if let Some(trimmed) = &rename_candidate {
        if let Some(reason) = check_reserved_username(trimmed) {
            return Err(anyhow::anyhow!(reason));
        }
        // 'admin' 是系统保留账户：任何模式下都不可被改名（service 层兜底，
        // 与 commands::users::update_user 的前置校验双保险）。
        if username == "admin" {
            return Err(anyhow::anyhow!("The 'admin' account is reserved and cannot be renamed"));
        }
    }
    // Effective row name after the (optional) rename — subsequent updates
    // and the final read must target the NEW name.
    let target = rename_candidate.clone().unwrap_or_else(|| username.to_string());
    // BEGIN IMMEDIATE: the last-admin guard read and the writes must share
    // the write lock, or two concurrent demotes can both pass the guard and
    // leave zero admins (review round 10 TOCTOU fix).
    // begin() already issues BEGIN eagerly (sqlx 0.9) — a raw "BEGIN
    // IMMEDIATE" inside it fails with "cannot start a transaction within a
    // transaction" and made every deletion error out (R4 audit).
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    // In-tx duplicate check (race-free with the rename UPDATE below).
    if let Some(renamed) = &rename_candidate {
        let taken: Option<String> = sqlx::query_scalar(
            "SELECT username FROM users WHERE username = ?",
        )
        .bind(renamed)
        .fetch_optional(&mut *tx)
        .await?;
        if taken.is_some() {
            return Err(anyhow::anyhow!("Username '{}' already exists", renamed));
        }
    }
    // Rename first (inside the same tx) so subsequent role/password/permission
    // updates target the new name.
    if let Some(renamed) = &rename_candidate {
        sqlx::query("UPDATE users SET username=?, updated_at=? WHERE username=?")
            .bind(renamed)
            .bind(&now)
            .bind(username)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(admin) = is_admin {
        // Last-admin guard (parity with delete_by_username): demoting the
        // final admin leaves user management unreachable until a restart
        // reseeds the default credential (review round 8, 2026-10-04).
        if !admin {
            let target_role: Option<String> = sqlx::query_scalar(
                "SELECT role FROM users WHERE username = ?",
            )
            .bind(&target)
            .fetch_optional(&mut *tx)
            .await?;
            if target_role.as_deref() == Some("admin") {
                let admins: i64 = sqlx::query_scalar(
                    "SELECT COUNT(*) FROM users WHERE role = 'admin'",
                )
                .fetch_one(&mut *tx)
                .await?;
                if admins <= 1 {
                    return Err(anyhow::anyhow!("cannot demote the last admin account"));
                }
            }
        }
        let role = if admin { "admin" } else { "user" };
        sqlx::query(
            "UPDATE users SET role=?, updated_at=? WHERE username=?",
        )
        .bind(role)
        .bind(&now)
        .bind(&target)
        .execute(&mut *tx)
        .await?;
    }
    if let Some(hash) = &hash {
        sqlx::query(
            "UPDATE users SET password_hash=?, updated_at=? WHERE username=?",
        )
        .bind(hash)
        .bind(&now)
        .bind(&target)
        .execute(&mut *tx)
        .await?;
    }
    if let Some(perms) = permissions {
        // Admins bypass permission checks — an admin account never carries a
        // grant list; empty list clears all grants (user becomes no-access).
        let is_admin_row = is_admin.unwrap_or(false);
        let perms_json = if is_admin_row || perms.is_empty() {
            None
        } else {
            Some(serde_json::to_string(perms).unwrap_or_default())
        };
        sqlx::query(
            "UPDATE users SET permissions=?, updated_at=? WHERE username=?",
        )
        .bind(&perms_json)
        .bind(&now)
        .bind(&target)
        .execute(&mut *tx)
        .await?;
    }
    if let Some(groups) = user_groups {
        user_group_service::reconcile_manual_user_groups_by_names_conn(&mut *tx, &target, groups)
            .await
            .map_err(|e| anyhow::anyhow!("{e}"))?;
        // 既有块同时写 updated_at；reconcile 不碰该列，必须在此补回，
        // 复用同一 `now` 绑定，否则「改了组但 updated_at 不动」。
        sqlx::query("UPDATE users SET updated_at=? WHERE username=?")
            .bind(&now)
            .bind(&target)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(flag) = allow_user_skill_import {
        sqlx::query("UPDATE users SET allow_user_skill_import=?, updated_at=? WHERE username=?")
            .bind(flag)
            .bind(&now)
            .bind(&target)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(flag) = allow_stdio_install {
        sqlx::query("UPDATE users SET allow_stdio_install=?, updated_at=? WHERE username=?")
            .bind(flag)
            .bind(&now)
            .bind(&target)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    let user = find_by_username(&target)
        .await?
        .ok_or_else(|| anyhow::anyhow!("User '{}' not found", username))?;
    Ok(UserInfo::from(user))
}

/// Delete a user by username.
pub async fn delete_by_username(username: &str) -> Result<()> {
    // BEGIN IMMEDIATE: guard read + delete share the write lock (review
    // round 10 TOCTOU fix, same as update_by_username).
    // begin() already issues BEGIN eagerly (sqlx 0.9) — a raw "BEGIN
    // IMMEDIATE" inside it fails with "cannot start a transaction within a
    // transaction" and made every deletion error out (R4 audit).
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    // Last-admin guard: deleting the final admin leaves user management
    // unreachable until a restart reseeds the KNOWN default credential
    // (admin/admin) on a machine that may expose the HTTP server.
    let target_role: Option<String> = sqlx::query_scalar(
        "SELECT role FROM users WHERE username = ?",
    )
    .bind(username)
    .fetch_optional(&mut *tx)
    .await?;
    if target_role.as_deref() == Some("admin") {
        let admins: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM users WHERE role = 'admin'")
                .fetch_one(&mut *tx)
                .await?;
        if admins <= 1 {
            return Err(anyhow::anyhow!("cannot delete the last admin account"));
        }
    }
    // #1777：删用户同事务清 user_group_memberships（用户不存在则跳过，
    // 保持既有「静默成功」语义不变）。
    if let Some(uid) = sqlx::query_scalar::<_, String>(
        "SELECT id FROM users WHERE username = ?",
    )
    .bind(username)
    .fetch_optional(&mut *tx)
    .await?
    {
        user_group_service::clear_memberships_for_user_conn(&mut *tx, &uid)
            .await
            .map_err(|e| anyhow::anyhow!("{e}"))?;
    }
    sqlx::query("DELETE FROM users WHERE username=?")
        .bind(username)
        .execute(&mut *tx)
        .await?;
    // 已删账号的个人 bearer key 必须同事务吊销：否则残留 key 仍能通过
    // check_bearer_auth 认证（owner 指向已不存在的用户）。usage 行一并清理
    //（与 bearer_key_service::delete 的级联一致）。
    sqlx::query("DELETE FROM bearer_key_usage WHERE key_id IN (SELECT id FROM bearer_keys WHERE owner = ? AND kind = 'user')")
        .bind(username)
        .execute(&mut *tx)
        .await?;
    let revoked = sqlx::query("DELETE FROM bearer_keys WHERE owner = ? AND kind = 'user'")
        .bind(username)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    // 分享级联移入同一事务：事务外的读-改-写与并发分享编辑竞态会整体
    // 覆盖他人写入的 JSON 数组（users 表同类问题的残留）。
    if let Err(e) =
        super::data_scope::cascade_remove_shared_user_conn(&mut *tx, username).await
    {
        log::warn!("[users] cascade_remove_shared_user({username}) failed: {e}");
    }
    if let Err(e) =
        super::skill_service::cascade_remove_skill_share_conn(&mut *tx, username).await
    {
        log::warn!("[users] cascade_remove_skill_share({username}) failed: {e}");
    }
    tx.commit().await?;
    if revoked > 0 {
        log::info!(
            "[users] revoked {revoked} personal bearer key(s) of deleted user '{username}'"
        );
    }
    // 级联清理（分享列表已随事务完成）：删除其用户凭据（P3）。
    if let Err(e) = super::user_prefs::cascade_delete_user_credentials(username).await {
        log::warn!("[users] cascade_delete_user_credentials({username}) failed: {e}");
    }
    // P3-6: drop the user's personal upstream OAuth grants + principal clients.
    if let Err(e) = super::oauth_upstream::disconnect_all_for_user(username).await {
        log::warn!("[users] disconnect_all_for_user({username}) failed: {e}");
    }
    crate::mcp::principal_pool::cleanup_user(username).await;
    Ok(())
}

/// Reversibly suspend / unsuspend a user (origin #1588 parity).
/// Guards mirror the last-admin protection: suspending the final admin (or
/// the acting admin's own account) would lock user management until a
/// restart reseeds the default credential.
/// suspended 增强：封禁可带截止时间（到点自动解封）。`until` None = 永久。
pub async fn set_suspended_until(
    actor_username: &str,
    username: &str,
    suspended: bool,
    until: Option<String>,
) -> Result<UserInfo> {
    let info = set_suspended(actor_username, username, suspended).await?;
    if suspended {
        sqlx::query("UPDATE users SET suspended_until=? WHERE username=?")
            .bind(until)
            .bind(username)
            .execute(db::pool())
            .await?;
        return find_by_username(username)
            .await?
            .map(UserInfo::from)
            .ok_or_else(|| anyhow::anyhow!("User '{}' not found", username));
    }
    Ok(info)
}

/// 惰性自动解封：suspended 且 suspended_until 已过 → 解封并落库。
/// 在 find_by_username 的读路径上调用（登录/token 校验都会经过）。
async fn auto_unsuspend_if_expired(user: &mut User) {
    if !user.suspended {
        return;
    }
    let Some(until) = &user.suspended_until else {
        return;
    };
    // 兼容 ISO-8601 与本地 "YYYY-MM-DD HH:MM:SS" 两种格式
    let parsed = chrono::DateTime::parse_from_rfc3339(until)
        .ok()
        .map(|d| d.with_timezone(&chrono::Utc))
        .or_else(|| {
            chrono::NaiveDateTime::parse_from_str(until, "%Y-%m-%d %H:%M:%S")
                .ok()
                .map(|d| d.and_local_timezone(chrono::Local).single().map(|d| d.with_timezone(&chrono::Utc)))
                .flatten()
        });
    let Some(expiry) = parsed else {
        return; // 无法解析的值：保持封禁（fail-closed）
    };
    if chrono::Utc::now() < expiry {
        return;
    }
    let res = sqlx::query("UPDATE users SET suspended=0, suspended_until=NULL, updated_at=datetime('now','localtime') WHERE username=?")
        .bind(&user.username)
        .execute(db::pool())
        .await;
    match res {
        Ok(_) => {
            user.suspended = false;
            user.suspended_until = None;
            log::info!("[users] suspension expired, auto-unsuspended '{}'", user.username);
        }
        Err(e) => log::warn!("[users] auto-unsuspend '{}' failed: {e}", user.username),
    }
}

pub async fn set_suspended(actor_username: &str, username: &str, suspended: bool) -> Result<UserInfo> {
    if suspended && actor_username == username {
        return Err(anyhow::anyhow!("cannot suspend your own account"));
    }
    let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    // BEGIN IMMEDIATE: guard reads + write share the write lock (same TOCTOU
    // pattern as update_by_username / delete_by_username).
    let mut tx = db::pool().begin_with("BEGIN IMMEDIATE").await?;
    let target_role: Option<String> = sqlx::query_scalar(
        "SELECT role FROM users WHERE username = ?",
    )
    .bind(username)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(target_role) = target_role else {
        return Err(anyhow::anyhow!("User '{}' not found", username));
    };
    if suspended && target_role == "admin" {
        let active_admins: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM users WHERE role = 'admin' AND (suspended IS NULL OR suspended = 0)",
        )
        .fetch_one(&mut *tx)
        .await?;
        if active_admins <= 1 {
            return Err(anyhow::anyhow!("cannot suspend the last admin account"));
        }
    }
    let affected = sqlx::query("UPDATE users SET suspended=?, updated_at=? WHERE username=?")
        .bind(suspended)
        .bind(&now)
        .bind(username)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    tx.commit().await?;
    if affected == 0 {
        return Err(anyhow::anyhow!("User '{}' not found", username));
    }
    let user = find_by_username(username)
        .await?
        .ok_or_else(|| anyhow::anyhow!("User '{}' not found", username))?;
    Ok(UserInfo::from(user))
}

/// Seed a default admin account if no users exist.
/// Inserts directly (not via `create()`): "admin" is a reserved username for
/// user-facing creation, and the reserved check would otherwise deadlock the
/// very first login on a fresh install (review round 9, 2026-10-04).
pub async fn ensure_default_admin() -> Result<()> {
    let row = sqlx::query("SELECT COUNT(*) as cnt FROM users")
        .fetch_one(db::pool())
        .await?;
    let count: i64 = row.try_get("cnt")?;

    if count == 0 {
        let id = Uuid::new_v4().to_string();
        let hash = auth::hash_password("admin")?;
        let now = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
        sqlx::query(
            "INSERT INTO users (id, username, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind("admin")
        .bind(&hash)
        .bind("admin")
        .bind(&now)
        .bind(&now)
        .execute(db::pool())
        .await?;
        log::info!("Default admin account created (username: admin, password: admin)");
    }
    Ok(())
}


#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::user::UserRole;

    fn payload(name: &str, admin: bool, perms: Option<Vec<String>>) -> UserPayload {
        UserPayload {
            username: name.to_string(),
            password: "Correct-Horse!1".to_string(),
            role: Some(if admin { UserRole::Admin } else { UserRole::User }),
            permissions: perms,
            user_groups: None,
            allow_user_skill_import: false,
            allow_stdio_install: false,
        }
    }

    #[tokio::test]
    async fn permissions_round_trip_and_admin_stripping() {
        crate::db::ensure_test_pool().await;
        let name = format!("perm_user_{}", uuid::Uuid::new_v4().simple());
        let grants = vec![
            "servers".to_string(),
            "logs".to_string(),
            "settings.routing".to_string(),
        ];
        create(&payload(&name, false, Some(grants.clone()))).await.unwrap();
        let user = find_by_username(&name).await.unwrap().unwrap();
        assert_eq!(user.permissions, Some(grants.clone()));

        // Admin accounts never carry a grant map (implicit full rw).
        let admin_name = format!("perm_admin_{}", uuid::Uuid::new_v4().simple());
        create(&payload(&admin_name, true, Some(grants.clone()))).await.unwrap();
        let admin = find_by_username(&admin_name).await.unwrap().unwrap();
        assert_eq!(admin.role, UserRole::Admin);
        assert_eq!(admin.permissions, None);

        // Update: empty map clears all grants.
        update_by_username(&name, None, None, Some(&Vec::new()), None, None, None, None)
            .await
            .unwrap();
        let cleared = find_by_username(&name).await.unwrap().unwrap();
        assert_eq!(cleared.permissions, None);

        delete_by_username(&name).await.unwrap();
        delete_by_username(&admin_name).await.unwrap();
    }

    #[tokio::test]
    async fn duplicate_username_friendly_error() {
        crate::db::ensure_test_pool().await;
        let name = format!("dup_user_{}", uuid::Uuid::new_v4().simple());
        create(&payload(&name, false, None)).await.unwrap();
        // Create duplicate → friendly message, not a raw UNIQUE constraint error.
        let err = create(&payload(&name, false, None)).await.unwrap_err();
        assert!(err.to_string().contains("already exists"), "got: {err}");
        assert!(!err.to_string().contains("2067"), "raw DB error leaked: {err}");
        // Rename onto a taken name → same friendly message.
        let other = format!("dup_other_{}", uuid::Uuid::new_v4().simple());
        create(&payload(&other, false, None)).await.unwrap();
        let err = update_by_username(&other, None, None, None, Some(&name), None, None, None)
            .await
            .unwrap_err();
        assert!(err.to_string().contains("already exists"), "got: {err}");
        delete_by_username(&name).await.unwrap();
        delete_by_username(&other).await.unwrap();
    }
}

#[cfg(test)]
mod update_perm_tests {
    use super::*;
    use crate::models::user::UserRole;

    #[tokio::test]
    async fn update_permissions_persist_and_read_back() {
        crate::db::ensure_test_pool().await;
        let name = format!("perm_upd_{}", uuid::Uuid::new_v4().simple());
        create(&UserPayload {
            username: name.clone(),
            password: "Correct-Horse!1".to_string(),
            role: Some(UserRole::User),
            permissions: None,
            user_groups: None,
            allow_user_skill_import: false,
            allow_stdio_install: false,
        })
        .await
        .unwrap();
        // Admin grants a checkbox set via update path (same as the dialog).
        let grants = vec![
            "dashboard".to_string(),
            "servers.view".to_string(),
            "servers.manage".to_string(),
            "settings.bearerKeys".to_string(),
        ];
        let updated = update_by_username(&name, None, None, Some(&grants), None, None, None, None)
            .await
            .unwrap();
        assert_eq!(updated.permissions.as_ref(), Some(&grants));
        // Read back through find_by_username (the get_current_user path).
        let read = find_by_username(&name).await.unwrap().unwrap();
        assert_eq!(read.permissions.as_ref(), Some(&grants));
        // Re-grant with a different set (second save).
        let grants2 = vec!["dashboard".to_string(), "rag.manage".to_string()];
        let updated2 = update_by_username(&name, None, None, Some(&grants2), None, None, None, None)
            .await
            .unwrap();
        assert_eq!(updated2.permissions.as_ref(), Some(&grants2));
        delete_by_username(&name).await.unwrap();
    }
}

/// #1693：特殊字符 = 全 ASCII 标点（char::is_ascii_punctuation），与前端 isAsciiPunctuation 同定义。
#[test]
fn validate_password_strength_ascii_punctuation_table() {
    // 过：含 ASCII 标点（字母+数字+标点三要素齐）——必须 ≥8 字符（长度规则不动）
    for ok in ["Abcd123!", "Abcd123`", "Abcd123~", "Abcd123\\", "Abcd123@"] {
        assert!(validate_password_strength(ok).is_ok(), "must accept {ok:?}");
    }
    // 拒：无 ASCII 标点（同样 ≥8 字符，确保失败原因只有 has_special）
    for bad in ["Abcd1234", "密码abc123"] {
        assert!(validate_password_strength(bad).is_err(), "must reject {bad:?}");
    }
    // 拒：非 ASCII 标点（旧实现 `!c.is_alphanumeric()` 会误放行）
    for bad in ["Abcd123¥", "Abcd123€", "Abcd123　"] {
        assert!(validate_password_strength(bad).is_err(), "must reject non-ASCII-punctuation {bad:?}");
    }

    fn ug_payload(name: &str) -> UserPayload {
        UserPayload {
            username: name.to_string(),
            password: "Correct-Horse!1".to_string(),
            role: Some(UserRole::User),
            permissions: None,
            user_groups: None,
            allow_user_skill_import: false,
            allow_stdio_install: false,
        }
    }

    #[tokio::test]
    async fn delete_user_clears_group_memberships() {
        crate::db::ensure_test_pool().await;
        let name = format!("del_ug_{}", uuid::Uuid::new_v4().simple());
        create(&ug_payload(&name)).await.unwrap();
        let groups = vec!["dg_1".to_string()];
        update_by_username(&name, None, None, None, None, Some(&groups), None, None)
            .await
            .unwrap();
        let uid: String =
            sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
                .bind(&name)
                .fetch_one(crate::db::pool())
                .await
                .unwrap();
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM user_group_memberships WHERE user_id = ?",
        )
        .bind(&uid)
        .fetch_one(crate::db::pool())
        .await
        .unwrap();
        assert_eq!(count, 1, "reconcile must create membership");
        delete_by_username(&name).await.unwrap();
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM user_group_memberships WHERE user_id = ?",
        )
        .bind(&uid)
        .fetch_one(crate::db::pool())
        .await
        .unwrap();
        assert_eq!(count, 0, "delete must clear memberships");
    }

    #[tokio::test]
    async fn update_user_user_groups_goes_through_reconcile() {
        crate::db::ensure_test_pool().await;
        let name = format!("rec_ug_{}", uuid::Uuid::new_v4().simple());
        create(&ug_payload(&name)).await.unwrap();
        let g1 = format!("rg1_{}", uuid::Uuid::new_v4().simple());
        let groups = vec![g1.clone()];
        update_by_username(&name, None, None, None, None, Some(&groups), None, None)
            .await
            .unwrap();
        let uid: String =
            sqlx::query_scalar("SELECT id FROM users WHERE username = ?")
                .bind(&name)
                .fetch_one(crate::db::pool())
                .await
                .unwrap();
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM user_group_memberships WHERE user_id = ? AND group_name = ?",
        )
        .bind(&uid)
        .bind(&g1)
        .fetch_one(crate::db::pool())
        .await
        .unwrap();
        assert_eq!(count, 1);
        let projection: String =
            sqlx::query_scalar("SELECT user_groups FROM users WHERE username = ?")
                .bind(&name)
                .fetch_one(crate::db::pool())
                .await
                .unwrap();
        assert_eq!(projection, format!("[\"{g1}\"]"));
        // 传空数组 → 全清
        update_by_username(&name, None, None, None, None, Some(&Vec::new()), None, None)
            .await
            .unwrap();
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM user_group_memberships WHERE user_id = ?",
        )
        .bind(&uid)
        .fetch_one(crate::db::pool())
        .await
        .unwrap();
        assert_eq!(count, 0, "empty list clears all manual memberships");
    }
}
