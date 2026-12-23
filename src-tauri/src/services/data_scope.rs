//! 数据归属过滤层（多用户体系，origin #817/#1037/#1429 parity）。
//!
//! 规则只认身份，不认开关：admin/免登录恒全可见（免登录就是不需要登录的
//! admin）；归属过滤只对非 admin 用户生效，而非 admin 仅在 multiUser 开启时
//! 存在——因此这里没有任何 multiUser 特判分支。
//!
//! 两层门控：先权限点（require_access，能不能进功能），再归属（本模块，
//! 能看到哪些数据）。

use sqlx::SqlitePool;

use crate::commands::auth::is_skip_auth_enabled;

/// 当前请求者的数据视角。
#[derive(Debug, Clone)]
pub struct DataPrincipal {
    pub username: String,
    pub is_admin: bool,
    /// 用户所属组名列表（users.userGroups；分享给用户组的可见性判定用）。
    pub user_groups: Vec<String>,
}

impl DataPrincipal {
    pub fn admin() -> Self {
        Self { username: "admin".to_string(), is_admin: true, user_groups: vec![] }
    }
}

/// 从会话解析当前请求者的数据视角。免登录（skipAuth）= 不需要登录的 admin。
/// 未登录且未开启免登录 → None（调用方按未认证处理）。
pub async fn principal_from_session(
    session: &crate::commands::auth::SessionState,
) -> Result<Option<DataPrincipal>, String> {
    if is_skip_auth_enabled().await {
        return Ok(Some(DataPrincipal::admin()));
    }
    let token_str = {
        let guard = session.0.lock().await;
        guard.as_ref().map(|t| t.token.clone())
    };
    let Some(token_str) = token_str else {
        return Ok(None);
    };
    let claims = crate::auth::verify_token_fresh(&token_str)
        .await
        .map_err(|e| e.to_string())?;
    if claims.role == "admin" {
        return Ok(Some(DataPrincipal::admin()));
    }
    let user_groups = crate::services::user_service::user_groups_of(&claims.username)
        .await
        .unwrap_or_default();
    Ok(Some(DataPrincipal {
        username: claims.username,
        is_admin: false,
        user_groups,
    }))
}

fn in_list(list: &Option<Vec<String>>, needle: &str) -> bool {
    list.as_ref().map(|l| l.iter().any(|k| k == needle)).unwrap_or(false)
}

/// 单条服务器对 principal 是否可见。
/// admin → 全见；否则 owner=self OR public OR 被分享给 self/所属组。
pub fn server_visible(p: &DataPrincipal, cfg: &crate::models::server::ServerConfig) -> bool {
    if p.is_admin {
        return true;
    }
    if cfg.owner.as_deref() == Some(&p.username) {
        return true;
    }
    match cfg.visibility.as_str() {
        "public" => true,
        "group" => {
            in_list(&cfg.shared_with_users, &p.username)
                || cfg
                    .shared_with_user_groups
                    .as_ref()
                    .map(|gs| gs.iter().any(|g| p.user_groups.contains(g)))
                    .unwrap_or(false)
        }
        _ => false,
    }
}

/// 单条分组对 principal 是否可见（与服务器同一套模型）。
pub fn group_visible(p: &DataPrincipal, g: &crate::models::group::Group) -> bool {
    if p.is_admin {
        return true;
    }
    if g.owner.as_deref() == Some(&p.username) {
        return true;
    }
    match g.visibility.as_str() {
        "public" => true,
        "group" => {
            in_list(&g.shared_with_users, &p.username)
                || g.shared_with_user_groups
                    .as_ref()
                    .map(|gs| gs.iter().any(|k| p.user_groups.contains(k)))
                    .unwrap_or(false)
        }
        _ => false,
    }
}

/// 写路径归属守卫：owner 或 admin 可改。权限点（servers.manage 等）之外的
/// 第二道门。
/// #1670 防枚举：写操作被拒时的统一语义——资源对主体不可见时必须与
/// 不存在同文案，防止通过报错差异枚举不可见资源。
pub fn edit_denial_message(visible: bool, not_found: &str) -> String {
    if visible {
        "Permission denied".to_string()
    } else {
        not_found.to_string()
    }
}

pub fn can_edit_server(p: &DataPrincipal, cfg: &crate::models::server::ServerConfig) -> bool {
    p.is_admin || cfg.owner.as_deref() == Some(&p.username)
}

pub fn can_edit_group(p: &DataPrincipal, g: &crate::models::group::Group) -> bool {
    p.is_admin || g.owner.as_deref() == Some(&p.username)
}

/// 单条技能对 principal 是否可见（P6，origin #1608 parity；与服务器/分组
/// 同一套模型）。
pub fn skill_visible(p: &DataPrincipal, owner: &str, visibility: &str, shared_users: &Option<Vec<String>>, shared_groups: &Option<Vec<String>>) -> bool {
    if p.is_admin {
        return true;
    }
    if owner == p.username {
        return true;
    }
    match visibility {
        "public" => true,
        "group" => {
            in_list(&shared_users, &p.username)
                || shared_groups
                    .as_ref()
                    .map(|gs| gs.iter().any(|g| p.user_groups.contains(g)))
                    .unwrap_or(false)
        }
        _ => false,
    }
}

/// 技能写路径归属守卫：owner 或 admin 可改。
pub fn can_edit_skill(p: &DataPrincipal, owner: &str) -> bool {
    p.is_admin || owner == p.username
}

/// 删除用户时的级联清理（P1 范围）：从 servers/groups 的 shared_with_users
/// 移除该用户。key/token 级联随 P2/P3 的用户级数据一起补。
pub async fn cascade_remove_shared_user(pool: &SqlitePool, username: &str) -> Result<(), String> {
    let mut conn = pool.acquire().await.map_err(|e| e.to_string())?;
    cascade_remove_shared_user_conn(&mut conn, username).await
}

/// 事务内变体：调用方持有 BEGIN IMMEDIATE 时传入 `&mut *tx`，保证
/// 「SELECT 快照 → UPDATE」读-改-写序列与并发分享编辑串行化（否则另一
/// 请求写入的整个 JSON 数组会被旧快照整体覆盖）。
pub async fn cascade_remove_shared_user_conn(
    conn: &mut sqlx::SqliteConnection,
    username: &str,
) -> Result<(), String> {
    for table in ["servers", "groups"] {
        let rows: Vec<(String, Option<String>)> = sqlx::query_as(sqlx::AssertSqlSafe(&*format!(
            "SELECT id, shared_with_users FROM {table} WHERE shared_with_users IS NOT NULL"
        )))
        .fetch_all(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;
        for (id, json) in rows {
            let Ok(mut list) = serde_json::from_str::<Vec<String>>(json.as_deref().unwrap_or("[]"))
            else {
                continue;
            };
            let before = list.len();
            list.retain(|u| u != username);
            if list.len() == before {
                continue;
            }
            let new_json = serde_json::to_string(&list).unwrap_or_else(|_| "[]".to_string());
            sqlx::query(sqlx::AssertSqlSafe(&*format!(
                "UPDATE {table} SET shared_with_users=? WHERE id=?"
            )))
                .bind(&new_json)
                .bind(&id)
                .execute(&mut *conn)
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(name: &str, groups: &[&str]) -> DataPrincipal {
        DataPrincipal {
            username: name.to_string(),
            is_admin: false,
            user_groups: groups.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn server(owner: Option<&str>, visibility: &str, shared_users: Option<Vec<String>>, shared_groups: Option<Vec<String>>) -> crate::models::server::ServerConfig {
        serde_json::from_value(serde_json::json!({
            "name": "s", "type": "stdio", "command": "x",
            "owner": owner, "visibility": visibility,
            "sharedWithUsers": shared_users, "sharedWithUserGroups": shared_groups,
        }))
        .expect("cfg")
    }

    #[test]
    fn admin_sees_all() {
        let p = DataPrincipal::admin();
        assert!(server_visible(&p, &server(Some("u"), "private", None, None)));
    }

    #[test]
    fn owner_sees_private() {
        let p = user("u", &[]);
        assert!(server_visible(&p, &server(Some("u"), "private", None, None)));
        assert!(!server_visible(&p, &server(Some("other"), "private", None, None)));
    }

    #[test]
    fn public_visible_to_all_users() {
        let p = user("u", &[]);
        assert!(server_visible(&p, &server(Some("other"), "public", None, None)));
    }

    #[test]
    fn group_visibility_via_users_and_groups() {
        let p = user("u", &["team1"]);
        assert!(server_visible(&p, &server(Some("other"), "group", Some(vec!["u".into()]), None)));
        assert!(server_visible(&p, &server(Some("other"), "group", None, Some(vec!["team1".into()]))));
        assert!(!server_visible(&p, &server(Some("other"), "group", Some(vec!["v".into()]), Some(vec!["team2".into()]))));
    }

    #[test]
    fn edit_guard() {
        let p = user("u", &[]);
        assert!(can_edit_server(&p, &server(Some("u"), "private", None, None)));
        assert!(!can_edit_server(&p, &server(Some("other"), "public", None, None)));
        assert!(can_edit_server(&DataPrincipal::admin(), &server(Some("u"), "private", None, None)));
    }
}
