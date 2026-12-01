use serde::{Deserialize, Serialize};

/// A Bearer API key used for authenticating external HTTP access to MCP endpoints.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BearerKey {
    pub id: String,
    pub name: String,
    pub token: String,
    pub enabled: bool,
    /// 'system'（admin 管理，可走 dashboard API）| 'user'（个人 key，归属
    /// owner；multiUser 关闭时拒绝对外鉴权）。origin #874 parity。
    #[serde(default = "default_key_kind")]
    pub kind: String,
    /// 个人 key 的归属用户；system key 恒为 'admin'。
    #[serde(default = "default_key_owner")]
    pub owner: String,
    /// "all" | "groups" | "servers" | "custom" | "exclude"
    pub access_type: String,
    pub allowed_groups: Vec<String>,
    pub allowed_servers: Vec<String>,
    /// #1413 "all-except" scope (access_type "exclude" only): group names/ids
    /// and server names hidden from this key. Dormant for other access types.
    pub excluded_groups: Vec<String>,
    pub excluded_servers: Vec<String>,
    pub created_at: String,
    /// Optional expiry timestamp (ISO-8601 UTC). `None` = never expires.
    /// Origin #1580 parity. Expired keys fail bearer auth (fail-closed on a
    /// corrupted non-empty value).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    /// Isolated last-used timestamp (ISO-8601 UTC), stored in the separate
    /// `bearer_key_usage` table so usage writes never race key edits/resets
    /// (origin #1580 parity). `None` = never used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_at: Option<String>,
}

/// Payload for creating or updating a bearer key.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BearerKeyPayload {
    pub name: String,
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    /// 创建/更新时的 key 类别；缺省 system。普通用户强制 user 且 owner=本人。
    #[serde(default)]
    pub kind: Option<String>,
    /// owner 仅 admin 可指定（代管）；普通用户强制本人。
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default = "default_access_type")]
    pub access_type: String,
    #[serde(default)]
    pub allowed_groups: Vec<String>,
    #[serde(default)]
    pub allowed_servers: Vec<String>,
    #[serde(default)]
    pub excluded_groups: Vec<String>,
    #[serde(default)]
    pub excluded_servers: Vec<String>,
    /// Expiry input (origin #1580 `parseBearerKeyExpiryInput` parity):
    /// - `None` (field absent): keep the existing expiry on update / no
    ///   expiry on create.
    /// - `Some(None)` (explicit null): clear the expiry.
    /// - `Some(Some(days))`: set expiry to now + days (validated range).
    /// R34: `double_option` is REQUIRED — serde's default `Option<Option<T>>`
    /// deserialization maps JSON `null` to the outer `None`, making "clear"
    /// indistinguishable from "absent" (the UI Clear button was a silent
    /// no-op on both JSON paths: Tauri invoke + REST).
    #[serde(default, deserialize_with = "double_option")]
    pub expires_in_days: Option<Option<i64>>,
}

/// R34: serde helper — absent field → outer `None` (via `default`), explicit
/// `null` → `Some(None)`, value → `Some(Some(v))`.
fn double_option<'de, T, D>(de: D) -> Result<Option<Option<T>>, D::Error>
where
    T: serde::Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Ok(Some(Option::<T>::deserialize(de)?))
}

/// Minimum expiry horizon in days (origin #1580).
pub const BEARER_KEY_MIN_EXPIRES_IN_DAYS: i64 = 1;
/// Maximum expiry horizon in days (origin #1580).
pub const BEARER_KEY_MAX_EXPIRES_IN_DAYS: i64 = 3650;

/// Resolve an `expiresInDays` input into an ISO-8601 UTC expiry timestamp
/// (origin #1580 parity). Returns `Err` when the day count is out of range.
pub fn resolve_expires_at(days: i64, now: chrono::DateTime<chrono::Utc>) -> Result<String, String> {
    if !(BEARER_KEY_MIN_EXPIRES_IN_DAYS..=BEARER_KEY_MAX_EXPIRES_IN_DAYS).contains(&days) {
        return Err(format!(
            "expiresInDays must be an integer between {} and {}",
            BEARER_KEY_MIN_EXPIRES_IN_DAYS, BEARER_KEY_MAX_EXPIRES_IN_DAYS
        ));
    }
    Ok((now + chrono::Duration::days(days))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
}

/// True when the key has an expiry timestamp and `now` is at or past it.
/// Keys without `expiresAt` never expire; a corrupted non-empty expiry
/// string fails closed (origin #1580 `isBearerKeyExpired` parity).
pub fn is_expired(key: &BearerKey, now: chrono::DateTime<chrono::Utc>) -> bool {
    match &key.expires_at {
        None => false,
        Some(raw) => match chrono::DateTime::parse_from_rfc3339(raw) {
            Ok(ts) => now >= ts.with_timezone(&chrono::Utc),
            Err(_) => true,
        },
    }
}

fn default_enabled() -> bool {
    true
}

fn default_key_kind() -> String {
    "system".to_string()
}

fn default_key_owner() -> String {
    "admin".to_string()
}

fn default_access_type() -> String {
    "all".to_string()
}

#[cfg(test)]
mod r34_double_option_tests {
    use super::*;

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Wrapper {
        #[serde(default, deserialize_with = "double_option")]
        expires_in_days: Option<Option<i64>>,
    }

    #[test]
    fn absent_field_means_keep() {
        let w: Wrapper = serde_json::from_str("{}").unwrap();
        assert_eq!(w.expires_in_days, None);
    }

    #[test]
    fn explicit_null_means_clear() {
        let w: Wrapper = serde_json::from_str(r#"{"expiresInDays": null}"#).unwrap();
        assert_eq!(w.expires_in_days, Some(None));
    }

    #[test]
    fn value_means_set() {
        let w: Wrapper = serde_json::from_str(r#"{"expiresInDays": 30}"#).unwrap();
        assert_eq!(w.expires_in_days, Some(Some(30)));
    }
}
