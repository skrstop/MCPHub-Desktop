//! 用户偏好（user_configs，上游 UserConfig parity）+ 用户凭据
//! （credential_bindings，D3 已确认镜像）。
//!
//! - user_configs：username 唯一，JSON 全量读写（上游也是占位结构，桌面先
//!   存 UI 偏好：主题/语言等）。
//! - credential_bindings：按 username 隔离的上游服务器凭据（env 类静态
//!   凭据）；admin 可代管（/users/:u/credentials 语义）；掩码预览只露尾
//!   4 位；支持跨服务器复制。
//! - multiUser 关闭：仅 admin 可用（数据保留不动）。

use sqlx::SqlitePool;

fn pool() -> &'static SqlitePool {
    crate::db::pool()
}

// ─────────────────────────── user_configs ───────────────────────────

/// 读取用户偏好；无记录 → 空 JSON 对象。
pub async fn get_user_config(username: &str) -> Result<serde_json::Value, String> {
    let row: Option<String> = sqlx::query_scalar("SELECT config_json FROM user_configs WHERE username = ?")
        .bind(username)
        .fetch_optional(pool())
        .await
        .map_err(|e| e.to_string())?;
    Ok(row
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_else(|| serde_json::json!({})))
}

/// 全量写入用户偏好（upsert）。
pub async fn set_user_config(username: &str, config: serde_json::Value) -> Result<(), String> {
    let json = serde_json::to_string(&config).map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT INTO user_configs (username, config_json) VALUES (?, ?) \
         ON CONFLICT(username) DO UPDATE SET config_json = excluded.config_json, \
         updated_at = datetime('now', 'localtime')",
    )
    .bind(username)
    .bind(&json)
    .execute(pool())
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ───────────────────────── credential_bindings ─────────────────────────

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialBinding {
    pub id: String,
    pub username: String,
    pub server_name: String,
    pub cred_name: String,
    /// 明文值（桌面单机按用户要求直接展示，不做脱敏）。
    pub value: String,
    /// 掩码预览（只露尾 4 位）；保留字段兼容旧视图。
    pub masked_value: String,
    pub created_at: String,
    pub updated_at: String,
}

fn mask(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() <= 4 {
        "****".to_string()
    } else {
        let tail: String = chars[chars.len() - 4..].iter().collect();
        format!("****{}", tail)
    }
}

fn row_to_binding(
    id: String,
    username: String,
    server_name: String,
    cred_name: String,
    cred_value: String,
    created_at: String,
    updated_at: String,
) -> CredentialBinding {
    CredentialBinding {
        id,
        username,
        server_name,
        cred_name,
        value: cred_value.clone(),
        masked_value: mask(&cred_value),
        created_at,
        updated_at,
    }
}

/// 列出某用户的凭据（掩码预览）。admin 传 target 查看他人（代管）。
pub async fn list_credentials(username: &str) -> Result<Vec<CredentialBinding>, String> {
    let rows = sqlx::query(
        "SELECT id, username, server_name, cred_name, cred_value, created_at, updated_at \
         FROM credential_bindings WHERE username = ? ORDER BY created_at DESC, server_name, cred_name",
    )
    .bind(username)
    .fetch_all(pool())
    .await
    .map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|r| {
            use sqlx::Row;
            row_to_binding(
                r.try_get("id").unwrap_or_default(),
                r.try_get("username").unwrap_or_default(),
                r.try_get("server_name").unwrap_or_default(),
                r.try_get("cred_name").unwrap_or_default(),
                r.try_get("cred_value").unwrap_or_default(),
                r.try_get("created_at").unwrap_or_default(),
                r.try_get("updated_at").unwrap_or_default(),
            )
        })
        .collect())
}

/// 保存凭据（upsert by username+server+name）。
pub async fn set_credential(
    username: &str,
    server_name: &str,
    cred_name: &str,
    cred_value: &str,
) -> Result<(), String> {
    if cred_value.trim().is_empty() {
        return Err("credential value must not be empty".to_string());
    }
    sqlx::query(
        "INSERT INTO credential_bindings (id, username, server_name, cred_name, cred_value) \
         VALUES (?, ?, ?, ?, ?) \
         ON CONFLICT(username, server_name, cred_name) DO UPDATE SET \
         cred_value = excluded.cred_value, updated_at = datetime('now', 'localtime')",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(username)
    .bind(server_name)
    .bind(cred_name)
    .bind(cred_value)
    .execute(pool())
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 删除凭据。
pub async fn delete_credential(username: &str, server_name: &str, cred_name: &str) -> Result<bool, String> {
    let res = sqlx::query(
        "DELETE FROM credential_bindings WHERE username = ? AND server_name = ? AND cred_name = ?",
    )
    .bind(username)
    .bind(server_name)
    .bind(cred_name)
    .execute(pool())
    .await
    .map_err(|e| e.to_string())?;
    Ok(res.rows_affected() > 0)
}

/// 跨服务器复制（上游 #1455 parity）：把某用户在 src 服务器的全部凭据复制
/// 到 dst 服务器（同名同值 upsert）。
pub async fn copy_credentials_to_server(
    username: &str,
    src_server: &str,
    dst_server: &str,
) -> Result<usize, String> {
    let rows = sqlx::query(
        "SELECT cred_name, cred_value FROM credential_bindings \
         WHERE username = ? AND server_name = ?",
    )
    .bind(username)
    .bind(src_server)
    .fetch_all(pool())
    .await
    .map_err(|e| e.to_string())?;
    let mut n = 0;
    for r in rows {
        use sqlx::Row;
        let name: String = r.try_get("cred_name").map_err(|e| e.to_string())?;
        let value: String = r.try_get("cred_value").map_err(|e| e.to_string())?;
        set_credential(username, dst_server, &name, &value).await?;
        n += 1;
    }
    Ok(n)
}

/// 完整值读取（仅本人/admin 路径调用；命令层已做归属守卫）。
pub async fn reveal_credential(username: &str, server_name: &str, cred_name: &str) -> Result<String, String> {
    let v: Option<String> = sqlx::query_scalar(
        "SELECT cred_value FROM credential_bindings WHERE username = ? AND server_name = ? AND cred_name = ?",
    )
    .bind(username)
    .bind(server_name)
    .bind(cred_name)
    .fetch_optional(pool())
    .await
    .map_err(|e| e.to_string())?;
    v.ok_or_else(|| "credential not found".to_string())
}

/// 删除用户时级联清理其全部凭据（B8）。
pub async fn cascade_delete_user_credentials(username: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM credential_bindings WHERE username = ?")
        .bind(username)
        .execute(pool())
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn user_config_round_trip() {
        crate::db::ensure_test_pool().await;
        let u = format!("cfg_user_{}", uuid::Uuid::new_v4().simple());
        let empty = get_user_config(&u).await.unwrap();
        assert_eq!(empty, serde_json::json!({}));
        set_user_config(&u, serde_json::json!({"theme": "dark"})).await.unwrap();
        let v = get_user_config(&u).await.unwrap();
        assert_eq!(v["theme"], "dark");
        set_user_config(&u, serde_json::json!({"theme": "light"})).await.unwrap();
        let v = get_user_config(&u).await.unwrap();
        assert_eq!(v["theme"], "light");
    }

    #[tokio::test]
    async fn credential_mask_and_upsert() {
        crate::db::ensure_test_pool().await;
        let u = format!("cred_user_{}", uuid::Uuid::new_v4().simple());
        set_credential(&u, "srv-a", "API_KEY", "ghp_1234567890abcd").await.unwrap();
        let list = list_credentials(&u).await.unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].masked_value, "****abcd");
        assert!(!list[0].masked_value.contains("1234567890"));
        // 桌面：明文值随列表返回（用户要求不做脱敏）
        assert_eq!(list[0].value, "ghp_1234567890abcd");
        // upsert same name → still 1 row
        set_credential(&u, "srv-a", "API_KEY", "newvalue").await.unwrap();
        assert_eq!(list_credentials(&u).await.unwrap().len(), 1);
        // copy to another server
        let n = copy_credentials_to_server(&u, "srv-a", "srv-b").await.unwrap();
        assert_eq!(n, 1);
        assert_eq!(list_credentials(&u).await.unwrap().len(), 2);
        assert!(delete_credential(&u, "srv-a", "API_KEY").await.unwrap());
        assert_eq!(list_credentials(&u).await.unwrap().len(), 1);
    }
}

/// 连接时注入（P3-6 落地）：读取某用户在某服务器上的全部凭据（明文），
/// 供 build_client_for 合并进 env（stdio）/ headers（HTTP）。
/// 仅在连接路径内部调用，不经过任何命令层——不暴露给前端。
pub async fn credentials_for_connection(
    username: &str,
    server_name: &str,
) -> Vec<(String, String)> {
    let rows = sqlx::query(
        "SELECT cred_name, cred_value FROM credential_bindings          WHERE username = ? AND server_name = ?",
    )
    .bind(username)
    .bind(server_name)
    .fetch_all(pool())
    .await
    .unwrap_or_default();
    rows.into_iter()
        .filter_map(|r| {
            use sqlx::Row;
            Some((
                r.try_get::<String, _>("cred_name").ok()?,
                r.try_get::<String, _>("cred_value").ok()?,
            ))
        })
        .collect()
}
