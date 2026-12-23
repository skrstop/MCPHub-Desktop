use crate::{db, models::bearer_key::{BearerKey, BearerKeyPayload}};
use anyhow::Result;
use sqlx::Row;
use uuid::Uuid;

/// 单键 owner 查询（activity 写入热路径，避免全表扫描）。
pub async fn get_owner_by_id(id: &str) -> Result<Option<String>> {
    let row = sqlx::query("SELECT owner FROM bearer_keys WHERE id = ?")
        .bind(id)
        .fetch_optional(db::pool())
        .await?;
    Ok(row.and_then(|r| {
        r.try_get::<Option<String>, _>("owner")
            .ok()
            .flatten()
            .or_else(|| Some("admin".into()))
    }))
}

pub async fn list_all() -> Result<Vec<BearerKey>> {
    let rows = sqlx::query(
        "SELECT k.id, k.name, k.token, k.enabled, k.kind, k.owner, k.access_type, k.allowed_groups, k.allowed_servers, \
         k.excluded_groups, k.excluded_servers, k.created_at, k.expires_at, u.last_used_at \
         FROM bearer_keys k \
         LEFT JOIN bearer_key_usage u ON u.key_id = k.id \
         ORDER BY k.created_at DESC",
    )
    .fetch_all(db::pool())
    .await?;

    rows.into_iter()
        .map(|r| {
            let enabled: i64 = r.try_get("enabled")?;
            let groups_json: String = r.try_get("allowed_groups")?;
            let servers_json: String = r.try_get("allowed_servers")?;
            let ex_groups_json: String = r.try_get("excluded_groups")?;
            let ex_servers_json: String = r.try_get("excluded_servers")?;
            Ok(BearerKey {
                id: r.try_get("id")?,
                name: r.try_get("name")?,
                token: r.try_get("token")?,
                enabled: enabled != 0,
                kind: r.try_get::<Option<String>, _>("kind").unwrap_or(Some("system".into())).unwrap_or_else(|| "system".into()),
                owner: r.try_get::<Option<String>, _>("owner").unwrap_or(Some("admin".into())).unwrap_or_else(|| "admin".into()),
                access_type: r.try_get("access_type")?,
                allowed_groups: serde_json::from_str(&groups_json).unwrap_or_default(),
                allowed_servers: serde_json::from_str(&servers_json).unwrap_or_default(),
                excluded_groups: serde_json::from_str(&ex_groups_json).unwrap_or_default(),
                excluded_servers: serde_json::from_str(&ex_servers_json).unwrap_or_default(),
                created_at: r.try_get("created_at")?,
                expires_at: r.try_get("expires_at")?,
                last_used_at: r.try_get("last_used_at")?,
            })
        })
        .collect()
}

pub async fn find_by_token(token: &str) -> Result<Option<BearerKey>> {
    // Constant-time token comparison: an indexed `WHERE token = ?` lookup
    // leaks timing information about matching prefixes. The key count is
    // small (desktop scale), so load ALL keys and compare in constant time —
    // the CALLER filters disabled keys (a disabled key must fail 401, not
    // pass auth).
    let candidates = list_all().await?;
    let token_bytes = token.as_bytes();
    let mut best: Option<BearerKey> = None;
    let mut best_found = 0u8;
    for key in candidates {
        let k = key.token.as_bytes();
        // Constant-time equality over min length + length difference folded
        // in, so early-exit timing on length is eliminated.
        let n = k.len().max(token_bytes.len());
        let mut diff = (k.len() ^ token_bytes.len()) as u8;
        for i in 0..n {
            let a = k.get(i).copied().unwrap_or(0);
            let b = token_bytes.get(i).copied().unwrap_or(0);
            diff |= a ^ b;
        }
        let matched = (diff == 0) as u8;
        // Branchless-ish selection: `best_found` accumulates a match bit so
        // later keys can never overwrite an earlier match; the `if` only
        // guards the assignment, not the comparison outcome.
        if best_found == 0 && matched == 1 {
            best = Some(key);
        }
        best_found |= matched;
    }
    Ok(best)
}

/// Origin bearerKeyController parity: an `exclude` key must exclude at least
/// one group or server, otherwise it would be an unrestricted "all" key
/// wearing an exclusion badge.
fn validate_excluded_scope(
    access_type: &str,
    excluded_groups: &[String],
    excluded_servers: &[String],
) -> Result<()> {
    if access_type != "exclude" {
        return Ok(());
    }
    if excluded_groups.is_empty() && excluded_servers.is_empty() {
        return Err(anyhow::anyhow!(
            "Exclude scope requires at least one excluded group or server"
        ));
    }
    Ok(())
}

const KEY_NAME_MAX_LEN: usize = 64;

/// #1704: key 名称 trim 后非空、无控制字符、<=64 字符；返回 trim 后的值。
/// 与前端 BearerKeyRow 行内校验同规则（改规则必须两处同步）。
pub fn validate_key_name(name: &str) -> Result<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        anyhow::bail!("Key name is required");
    }
    if trimmed.chars().any(|c| c.is_control())
        || trimmed.chars().count() > KEY_NAME_MAX_LEN
    {
        anyhow::bail!("Key name is invalid");
    }
    Ok(trimmed.to_string())
}

pub async fn create(payload: &BearerKeyPayload) -> Result<BearerKey> {
    let name = validate_key_name(&payload.name)?;
    validate_excluded_scope(&payload.access_type, &payload.excluded_groups, &payload.excluded_servers)?;
    let id = Uuid::new_v4().to_string();
    // Generate a random 32-byte bearer token (origin parity: 256-bit hex
    // suffix; uuid v4 is only ~122 bit with fixed version/variant nibbles).
    use rand::RngExt as _;
    let mut buf = [0u8; 32];
    rand::rng().fill(&mut buf);
    let token = format!(
        "mcphub_{}",
        buf.iter().map(|b| format!("{b:02x}")).collect::<String>()
    );
    let groups_json = serde_json::to_string(&payload.allowed_groups)?;
    let servers_json = serde_json::to_string(&payload.allowed_servers)?;
    let ex_groups_json = serde_json::to_string(&payload.excluded_groups)?;
    let ex_servers_json = serde_json::to_string(&payload.excluded_servers)?;
    // Origin #1580: absent field = no expiry on create; explicit null also
    // means no expiry; a day count resolves to now + days (validated).
    let expires_at = match payload.expires_in_days {
        None | Some(None) => None,
        Some(Some(days)) => Some(crate::models::bearer_key::resolve_expires_at(
            days,
            chrono::Utc::now(),
        )
        .map_err(anyhow::Error::msg)?),
    };

    sqlx::query(
        "INSERT INTO bearer_keys (id, name, token, enabled, kind, owner, access_type, allowed_groups, allowed_servers, excluded_groups, excluded_servers, expires_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(&token)
    .bind(payload.enabled as i64)
    .bind(payload.kind.clone().unwrap_or_else(|| "system".to_string()))
    .bind(payload.owner.clone().unwrap_or_else(|| "admin".to_string()))
    .bind(&payload.access_type)
    .bind(&groups_json)
    .bind(&servers_json)
    .bind(&ex_groups_json)
    .bind(&ex_servers_json)
    .bind(&expires_at)
    .execute(db::pool())
    .await?;

    let row = sqlx::query("SELECT created_at FROM bearer_keys WHERE id = ?")
        .bind(&id)
        .fetch_one(db::pool())
        .await?;

    Ok(BearerKey {
        id,
        name: name.clone(),
        token,
        enabled: payload.enabled,
        kind: payload.kind.clone().unwrap_or_else(|| "system".to_string()),
        owner: payload.owner.clone().unwrap_or_else(|| "admin".to_string()),
        access_type: payload.access_type.clone(),
        allowed_groups: payload.allowed_groups.clone(),
        allowed_servers: payload.allowed_servers.clone(),
        excluded_groups: payload.excluded_groups.clone(),
        excluded_servers: payload.excluded_servers.clone(),
        created_at: row.try_get("created_at")?,
        expires_at,
        last_used_at: None,
    })
}

pub async fn update(id: &str, payload: &BearerKeyPayload) -> Result<Option<BearerKey>> {
    let name = validate_key_name(&payload.name)?;
    // Desktop update is a full-row replace (the payload always carries every
    // field), so the payload values ARE the resulting values — origin's
    // "updates.accessType ?? existing.accessType" resolution collapses to
    // payload.access_type here.
    let excluded_groups = if payload.access_type == "exclude" {
        validate_excluded_scope(
            &payload.access_type,
            &payload.excluded_groups,
            &payload.excluded_servers,
        )?;
        payload.excluded_groups.clone()
    } else {
        // Drop exclusions when the key no longer uses the exclude scope.
        Vec::new()
    };
    let excluded_servers = if payload.access_type == "exclude" {
        payload.excluded_servers.clone()
    } else {
        Vec::new()
    };

    let groups_json = serde_json::to_string(&payload.allowed_groups)?;
    let servers_json = serde_json::to_string(&payload.allowed_servers)?;
    let ex_groups_json = serde_json::to_string(&excluded_groups)?;
    let ex_servers_json = serde_json::to_string(&excluded_servers)?;
    // Origin #1580: absent field keeps the stored expiry (the edit form
    // round-trips without an expiry editor state change); explicit null
    // clears; a day count re-resolves from now. The three states must bind
    // DISTINCT values — a plain `expires_at = ?` with the absent case
    // resolved from the stored row (COALESCE cannot distinguish "explicit
    // NULL = clear" from "absent = keep", both bind SQL NULL).
    let expires_at: Option<String> = match payload.expires_in_days {
        Some(None) => None,
        Some(Some(days)) => Some(crate::models::bearer_key::resolve_expires_at(
            days,
            chrono::Utc::now(),
        )
        .map_err(anyhow::Error::msg)?),
        None => {
            sqlx::query_scalar("SELECT expires_at FROM bearer_keys WHERE id = ?")
                .bind(id)
                .fetch_optional(db::pool())
                .await?
                .flatten()
        }
    };

    let affected = sqlx::query(
        "UPDATE bearer_keys SET name = ?, enabled = ?, access_type = ?, allowed_groups = ?, allowed_servers = ?, \
         excluded_groups = ?, excluded_servers = ?, expires_at = ? \
         WHERE id = ?",
    )
    .bind(&name)
    .bind(payload.enabled as i64)
    .bind(&payload.access_type)
    .bind(&groups_json)
    .bind(&servers_json)
    .bind(&ex_groups_json)
    .bind(&ex_servers_json)
    .bind(&expires_at)
    .bind(id)
    .execute(db::pool())
    .await?
    .rows_affected();

    if affected == 0 {
        return Ok(None);
    }

    let row = sqlx::query(
        "SELECT id, name, token, enabled, kind, owner, access_type, allowed_groups, allowed_servers, \
         excluded_groups, excluded_servers, created_at, expires_at, NULL AS last_used_at \
         FROM bearer_keys WHERE id = ?",
    )
    .bind(id)
    .fetch_optional(db::pool())
    .await?;

    match row {
        None => Ok(None),
        Some(r) => {
            let enabled: i64 = r.try_get("enabled")?;
            let groups_json: String = r.try_get("allowed_groups")?;
            let servers_json: String = r.try_get("allowed_servers")?;
            let ex_groups_json: String = r.try_get("excluded_groups")?;
            let ex_servers_json: String = r.try_get("excluded_servers")?;
            Ok(Some(BearerKey {
                id: r.try_get("id")?,
                name: r.try_get("name")?,
                token: r.try_get("token")?,
                enabled: enabled != 0,
                kind: r.try_get::<Option<String>, _>("kind").unwrap_or(Some("system".into())).unwrap_or_else(|| "system".into()),
                owner: r.try_get::<Option<String>, _>("owner").unwrap_or(Some("admin".into())).unwrap_or_else(|| "admin".into()),
                access_type: r.try_get("access_type")?,
                allowed_groups: serde_json::from_str(&groups_json).unwrap_or_default(),
                allowed_servers: serde_json::from_str(&servers_json).unwrap_or_default(),
                excluded_groups: serde_json::from_str(&ex_groups_json).unwrap_or_default(),
                excluded_servers: serde_json::from_str(&ex_servers_json).unwrap_or_default(),
                created_at: r.try_get("created_at")?,
                expires_at: r.try_get("expires_at")?,
                last_used_at: None,
            }))
        }
    }
}

/// Best-effort last-used recording (origin #1580 `recordLastUsed` parity).
/// Upserts into the isolated `bearer_key_usage` table; a missing key row
/// (deleted between auth and write) is silently ignored.
pub async fn record_last_used(key_id: &str, now: chrono::DateTime<chrono::Utc>) -> Result<()> {
    let ts = now.to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    sqlx::query(
        "INSERT INTO bearer_key_usage (key_id, last_used_at) VALUES (?, ?) \
         ON CONFLICT(key_id) DO UPDATE SET last_used_at = excluded.last_used_at",
    )
    .bind(key_id)
    .bind(&ts)
    .execute(db::pool())
    .await?;
    Ok(())
}

#[cfg(test)]
mod expiry_tests {
    use crate::models::bearer_key::{is_expired, resolve_expires_at, BearerKey};

    fn key_with_expiry(raw: Option<&str>) -> BearerKey {
        BearerKey {
            id: "k".into(),
            name: "k".into(),
            token: "t".into(),
            enabled: true,
            access_type: "all".into(),
            allowed_groups: Vec::new(),
            allowed_servers: Vec::new(),
            excluded_groups: Vec::new(),
            excluded_servers: Vec::new(),
            created_at: String::new(),
            expires_at: raw.map(|s| s.to_string()),
            last_used_at: None,
            kind: "system".to_string(),
            owner: "admin".to_string(),
        }
    }

    #[test]
    fn no_expiry_never_expires() {
        assert!(!is_expired(&key_with_expiry(None), chrono::Utc::now()));
    }

    #[test]
    fn past_expiry_is_expired() {
        let key = key_with_expiry(Some("2020-01-01T00:00:00.000Z"));
        assert!(is_expired(&key, chrono::Utc::now()));
    }

    #[test]
    fn future_expiry_is_active() {
        let key = key_with_expiry(Some("9999-01-01T00:00:00.000Z"));
        assert!(!is_expired(&key, chrono::Utc::now()));
    }

    #[test]
    fn corrupted_expiry_fails_closed() {
        let key = key_with_expiry(Some("not-a-timestamp"));
        assert!(is_expired(&key, chrono::Utc::now()));
    }

    #[test]
    fn resolve_rejects_out_of_range_days() {
        assert!(resolve_expires_at(0, chrono::Utc::now()).is_err());
        assert!(resolve_expires_at(3651, chrono::Utc::now()).is_err());
        assert!(resolve_expires_at(30, chrono::Utc::now()).is_ok());
    }
}

pub async fn delete(id: &str) -> Result<bool> {
    // R49: cascade the v45 usage row too (no FK — code-level cascade is the
    // repo convention); otherwise every deleted key leaves an orphan row.
    let mut tx = db::pool().begin().await?;
    let affected = sqlx::query("DELETE FROM bearer_keys WHERE id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if affected > 0 {
        sqlx::query("DELETE FROM bearer_key_usage WHERE key_id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(affected > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #1704：key 名称校验表驱动（空/纯空白拒、trim、控制字符拒、64/65 边界）。
    #[test]
    fn validate_key_name_table() {
        assert!(validate_key_name("").is_err());
        assert!(validate_key_name("   ").is_err());
        assert_eq!(validate_key_name(" k ").unwrap(), "k");
        assert!(validate_key_name("a\tb").is_err());
        let ok64 = "x".repeat(64);
        let bad65 = "x".repeat(65);
        assert!(validate_key_name(&ok64).is_ok());
        assert!(validate_key_name(&bad65).is_err());
    }

    /// #1704：create 入口拒绝坏名字（anyhow 错误消息稳定）。
    #[tokio::test]
    async fn create_rejects_bad_name() {
        assert_eq!(
            create(&payload("  ", "all")).await.unwrap_err().to_string(),
            "Key name is required"
        );
    }

    fn payload(name: &str, access_type: &str) -> BearerKeyPayload {
        BearerKeyPayload {
            name: name.to_string(),
            enabled: true,
            access_type: access_type.to_string(),
            allowed_groups: Vec::new(),
            allowed_servers: Vec::new(),
            excluded_groups: Vec::new(),
            excluded_servers: Vec::new(),
            expires_in_days: None,
            kind: None,
            owner: None,
        }
    }

    /// #1413: an `exclude` key with no exclusions is an unrestricted "all"
    /// key wearing an exclusion badge — reject with the origin message.
    #[tokio::test]
    async fn create_exclude_without_exclusions_is_rejected() {
        crate::db::ensure_test_pool().await;
        let err = create(&payload("x", "exclude")).await.unwrap_err();
        assert_eq!(
            err.to_string(),
            "Exclude scope requires at least one excluded group or server"
        );
    }

    /// #1413: a valid `exclude` key stores both exclusion lists.
    #[tokio::test]
    async fn create_exclude_with_exclusions_round_trips() {
        crate::db::ensure_test_pool().await;
        let mut p = payload("x", "exclude");
        p.excluded_groups = vec!["g1".to_string()];
        p.excluded_servers = vec!["srv-a".to_string()];
        let created = create(&p).await.unwrap();
        assert_eq!(created.excluded_groups, vec!["g1"]);
        assert_eq!(created.excluded_servers, vec!["srv-a"]);
        let listed = list_all().await.unwrap();
        let row = listed.iter().find(|k| k.id == created.id).unwrap();
        assert_eq!(row.excluded_groups, vec!["g1"]);
        assert_eq!(row.excluded_servers, vec!["srv-a"]);
        delete(&created.id).await.unwrap();
    }

    /// Origin #1580 update three-state semantics: absent keeps the stored
    /// expiry, explicit null clears it, a day count re-resolves. Regression
    /// for the COALESCE bug where "clear" and "keep" both bound SQL NULL.
    #[tokio::test]
    async fn update_expiry_three_states() {
        crate::db::ensure_test_pool().await;
        let suffix = uuid::Uuid::new_v4().simple().to_string();

        // Create with a 30-day expiry.
        let mut p = payload(&format!("exp-{suffix}"), "all");
        p.expires_in_days = Some(Some(30));
        let created = create(&p).await.unwrap();
        assert!(created.expires_at.is_some());

        // Absent field: keep the stored expiry.
        p.expires_in_days = None;
        let kept = update(&created.id, &p).await.unwrap().unwrap();
        assert!(kept.expires_at.is_some(), "absent must keep stored expiry");

        // Explicit null: clear the expiry.
        p.expires_in_days = Some(None);
        let cleared = update(&created.id, &p).await.unwrap().unwrap();
        assert!(cleared.expires_at.is_none(), "explicit null must clear");

        // Day count: set a new expiry.
        p.expires_in_days = Some(Some(7));
        let set = update(&created.id, &p).await.unwrap().unwrap();
        assert!(set.expires_at.is_some());

        // Absent again: keep the newly set expiry.
        p.expires_in_days = None;
        let kept2 = update(&created.id, &p).await.unwrap().unwrap();
        assert_eq!(kept2.expires_at, set.expires_at);

        delete(&created.id).await.unwrap();
    }

    /// Origin create parity: exclusions are stored (dormant) even for
    /// non-exclude access types — only update clears them.
    #[tokio::test]
    async fn create_non_exclude_keeps_exclusions_dormant() {
        crate::db::ensure_test_pool().await;
        let mut p = payload("x", "all");
        p.excluded_servers = vec!["srv-a".to_string()];
        let created = create(&p).await.unwrap();
        assert_eq!(created.excluded_servers, vec!["srv-a"]);
        delete(&created.id).await.unwrap();
    }

    /// Origin update parity: switching away from `exclude` clears both
    /// exclusion lists.
    #[tokio::test]
    async fn update_exclude_to_all_clears_exclusions() {
        crate::db::ensure_test_pool().await;
        let mut p = payload("x", "exclude");
        p.excluded_groups = vec!["g1".to_string()];
        p.excluded_servers = vec!["srv-a".to_string()];
        let created = create(&p).await.unwrap();

        let mut upd = payload("x", "all");
        upd.excluded_groups = vec!["g1".to_string()];
        upd.excluded_servers = vec!["srv-a".to_string()];
        let updated = update(&created.id, &upd).await.unwrap().unwrap();
        assert!(updated.excluded_groups.is_empty());
        assert!(updated.excluded_servers.is_empty());
        delete(&created.id).await.unwrap();
    }

    /// Origin update parity: switching TO `exclude` without exclusions is
    /// rejected (validated against the resulting values).
    #[tokio::test]
    async fn update_all_to_exclude_without_exclusions_is_rejected() {
        crate::db::ensure_test_pool().await;
        let created = create(&payload("x", "all")).await.unwrap();
        let err = update(&created.id, &payload("x", "exclude"))
            .await
            .unwrap_err();
        assert_eq!(
            err.to_string(),
            "Exclude scope requires at least one excluded group or server"
        );
        delete(&created.id).await.unwrap();
    }

    /// Origin update parity: switching TO `exclude` with exclusions succeeds.
    #[tokio::test]
    async fn update_all_to_exclude_with_exclusions_succeeds() {
        crate::db::ensure_test_pool().await;
        let created = create(&payload("x", "all")).await.unwrap();
        let mut upd = payload("x", "exclude");
        upd.excluded_servers = vec!["srv-a".to_string()];
        let updated = update(&created.id, &upd).await.unwrap().unwrap();
        assert_eq!(updated.access_type, "exclude");
        assert_eq!(updated.excluded_servers, vec!["srv-a"]);
        delete(&created.id).await.unwrap();
    }
}

// ---- T5.2 共享服务层（Tauri 命令与 admin MCP 工具同源）----

use crate::services::data_scope::DataPrincipal;

/// 归属守卫：非 admin 只能操作自己的个人 key（命令与 admin 工具共用）。
pub(crate) async fn ensure_can_manage_key(
    principal: &DataPrincipal,
    id: &str,
) -> Result<(), String> {
    if principal.is_admin {
        return Ok(());
    }
    let keys = list_all().await.map_err(|e| e.to_string())?;
    match keys.into_iter().find(|k| k.id == id) {
        Some(k) if k.kind == "user" && k.owner == principal.username => Ok(()),
        _ => Err("Permission denied".to_string()),
    }
}

/// admin 工具专用的「只许撤销/收窄」更新载荷：参数根本不携带
/// access_type/allowed_*/excluded_*/kind/owner——改范围即无从谈起（拒绝）。
#[derive(Debug, Clone, Default)]
pub struct BearerKeyNarrowUpdate {
    pub name: Option<String>,
    /// 仅接受 Some(false)（撤销）；Some(true)（重新启用）拒绝。
    pub enabled: Option<bool>,
    /// ISO 8601；只许提前（不得晚于当前值），不得清除。
    pub expires_at: Option<String>,
}

/// admin 面收窄更新：拒重新启用、拒延期/清除、拒改范围（载荷不携带即为拒）。
/// 与 Tauri 全量更新（`update`）并存：全量载荷的 `enabled: bool` 无法表达
/// 「字段缺省」，收窄校验只能落在窄载荷入口（卡内定案「校验进 service」）。
pub async fn update_bearer_key_service(
    id: &str,
    narrow: &BearerKeyNarrowUpdate,
    principal: &DataPrincipal,
) -> Result<BearerKey, String> {
    ensure_can_manage_key(principal, id).await?;
    let key = list_all()
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|k| k.id == id)
        .ok_or_else(|| format!("Bearer key '{id}' not found"))?;
    if narrow.enabled == Some(true) {
        return Err("This endpoint cannot re-enable a key; only revocation is allowed".to_string());
    }
    let expires_at = match &narrow.expires_at {
        Some(requested) => {
            let parsed = chrono::DateTime::parse_from_rfc3339(requested)
                .map_err(|_| "expires_at must be an ISO 8601 date".to_string())?
                .with_timezone(&chrono::Utc);
            if let Some(current) = &key.expires_at {
                let current = chrono::DateTime::parse_from_rfc3339(current)
                    .map_err(|_| "stored expiry is not ISO 8601".to_string())?
                    .with_timezone(&chrono::Utc);
                if parsed > current {
                    return Err("expires_at would extend the key; only an earlier expiry can be set through this endpoint".to_string());
                }
            }
            Some(parsed.to_rfc3339())
        }
        None => key.expires_at.clone(),
    };
    let name = match &narrow.name {
        Some(n) => validate_key_name(n).map_err(|e| e.to_string())?,
        None => key.name.clone(),
    };
    let enabled = narrow.enabled.unwrap_or(key.enabled);
    let affected = sqlx::query(
        "UPDATE bearer_keys SET name = ?, enabled = ?, expires_at = ? WHERE id = ?",
    )
    .bind(&name)
    .bind(enabled as i64)
    .bind(&expires_at)
    .bind(id)
    .execute(db::pool())
    .await
    .map_err(|e| e.to_string())?;
    if affected.rows_affected() == 0 {
        return Err(format!("Bearer key '{id}' not found"));
    }
    list_all()
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|k| k.id == id)
        .ok_or_else(|| format!("Bearer key '{id}' not found"))
}

/// 删除服务（Tauri 命令与 admin 工具同源）。
pub async fn delete_bearer_key_service(id: &str, principal: &DataPrincipal) -> Result<bool, String> {
    ensure_can_manage_key(principal, id).await?;
    delete(id).await.map_err(|e| e.to_string())
}
