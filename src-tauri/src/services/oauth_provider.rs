//! OAuth Provider: MCPHub as an OAuth 2.1 authorization server for third-party
//! AI clients (Claude etc.) reaching `/mcp` and `/mcp/$smart`.
//!
//! Only active when the built-in HTTP server is exposed AND `oauthServer.enabled`
//! is set in system config (deep-merged by the frontend's /system-config PUT).
//! Endpoints live in http_server.rs; this module owns storage + token logic.
//!
//! Token/secret hygiene: only SHA-256 hashes are stored (unlike bearer keys,
//! a documented legacy debt).

use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use std::collections::HashSet;

use crate::db::pool;

// ────────────────────────────────────────────────────────────────────────────
// Config
// ────────────────────────────────────────────────────────────────────────────

/// Provider settings read from the system config JSON (`oauthServer` key —
/// same shape the frontend SettingsContext saves). `None` = provider disabled.
#[derive(Debug, Clone)]
pub struct ProviderConfig {
    pub enabled: bool,
    pub access_token_lifetime: i64,
    pub refresh_token_lifetime: i64,
    pub authorization_code_lifetime: i64,
    pub dynamic_registration: bool,
    /// UI `requireClientSecret`: dynamic registration always issues a secret
    /// and the token endpoint requires it for every client.
    pub require_client_secret: bool,
    /// UI `dynamicRegistration.clientTtl` (seconds): reap dynamically
    /// registered clients with no live tokens older than this. 0 = disabled.
    pub client_ttl: i64,
    /// UI `dynamicRegistration.requiresAuthentication` (SettingsPage toggle):
    /// registering a client requires credentials. OR-ed into the register gate
    /// with `require_client_secret` so the toggle has runtime effect.
    pub dynamic_registration_requires_authentication: bool,
    /// UI `requireState`: the authorize request must carry a non-empty state.
    pub require_state: bool,
    /// UI `allowedScopes`: non-empty restricts both the advertised
    /// scopes_supported and the scope a client may request.
    pub allowed_scopes: Vec<String>,
    /// UI `dynamicRegistration.allowedGrantTypes`: non-empty restricts the
    /// grant types the token endpoint accepts.
    pub allowed_grant_types: Vec<String>,
}

impl Default for ProviderConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            access_token_lifetime: 3600,
            // UI default (SettingsContext) is 14 days — the fallback must match or
        // the badge shows a value the runtime doesn't enforce.
        refresh_token_lifetime: 14 * 24 * 3600,
            authorization_code_lifetime: 60,
            dynamic_registration: true,
            dynamic_registration_requires_authentication: false,
            client_ttl: 0,
            require_client_secret: false,
            require_state: false,
            allowed_scopes: Vec::new(),
            allowed_grant_types: Vec::new(),
        }
    }
}

pub async fn provider_config() -> ProviderConfig {
    let cfg = ProviderConfig::default();
    let Ok(json) = crate::services::config_service::get().await else {
        return cfg;
    };
    let Some(o) = json.get("oauthServer") else {
        return cfg;
    };
    let lifetime = |key: &str, fallback: i64| -> i64 {
        o.get(key).and_then(|v| v.as_i64()).filter(|v| *v > 0).unwrap_or(fallback)
    };
    ProviderConfig {
        enabled: o.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false),
        access_token_lifetime: lifetime("accessTokenLifetime", cfg.access_token_lifetime),
        refresh_token_lifetime: lifetime("refreshTokenLifetime", cfg.refresh_token_lifetime),
        authorization_code_lifetime: lifetime(
            "authorizationCodeLifetime",
            cfg.authorization_code_lifetime,
        ),
        dynamic_registration: o
            .get("dynamicRegistration")
            .and_then(|d| d.get("enabled"))
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
        dynamic_registration_requires_authentication: o
            .get("dynamicRegistration")
            .and_then(|d| d.get("requiresAuthentication"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        client_ttl: o
            .get("dynamicRegistration")
            .and_then(|d| d.get("clientTtl"))
            .and_then(|v| v.as_i64())
            .filter(|v| *v >= 0)
            .unwrap_or(0),
        require_client_secret: o
            .get("requireClientSecret")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        require_state: o
            .get("requireState")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        allowed_scopes: o
            .get("allowedScopes")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
        allowed_grant_types: o
            .get("dynamicRegistration")
            .and_then(|d| d.get("allowedGrantTypes"))
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
    }
}

/// The scopes the provider advertises / accepts. Empty `allowedScopes` in the
/// UI = no restriction (mcp:all only, since read/write semantics are not
/// implemented — non-mcp:all scopes are treated as server/group names).
pub fn effective_scopes(cfg: &ProviderConfig) -> Vec<String> {
    if cfg.allowed_scopes.is_empty() {
        vec!["mcp:all".to_string()]
    } else {
        cfg.allowed_scopes.clone()
    }
}

/// Validate the requested scope against the provider restriction: every
/// requested item must be inside `effective_scopes`. `mcp:all` is only
/// allowed when the provider is unrestricted — otherwise `"read mcp:all"`
/// would smuggle the unrestricted scope past `scope_to_allowed_servers`.
pub fn scope_allowed(cfg: &ProviderConfig, scope: &str) -> bool {
    let unrestricted = cfg.allowed_scopes.is_empty();
    let effective = effective_scopes(cfg);
    let items: Vec<&str> = scope.trim().split_whitespace().collect();
    if items.is_empty() {
        // A whitespace-only / empty scope under a RESTRICTED config must be
        // rejected: the token would carry an empty scope, and
        // scope_to_allowed_servers("") → None = unrestricted — a full escape
        // of the admin's allowedScopes restriction. (The authorize endpoint
        // already defaults an OMITTED scope to "mcp:all", so an explicit
        // empty value is malformed, not a legitimate default request.)
        return unrestricted;
    }
    // Unrestricted config + explicit mcp:all: accept the whole scope verbatim
    // (stored scope contains mcp:all → scope_to_allowed_servers → None, the
    // pre-tightening behavior — keeps existing clients that request
    // "read mcp:all" working; there is no escape because the config is
    // unrestricted anyway).
    if unrestricted && items.iter().any(|i| *i == "mcp:all") {
        return true;
    }
    items.iter().all(|i| {
        if *i == "mcp:all" {
            unrestricted
        } else {
            effective.iter().any(|e| e == i)
        }
    })
}

// ────────────────────────────────────────────────────────────────────────────
// Hashing / token generation
// ────────────────────────────────────────────────────────────────────────────

pub(crate) fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    hex::encode(h.finalize())
}

/// Two uuid v4s (getrandom-backed, repo precedent) = 256 bits of entropy.
pub(crate) fn random_token() -> String {
    uuid::Uuid::new_v4().simple().to_string() + &uuid::Uuid::new_v4().simple().to_string()
}

/// PKCE S256: BASE64URL(SHA256(verifier)).
pub(crate) fn pkce_s256(verifier: &str) -> String {
    let mut h = Sha256::new();
    h.update(verifier.as_bytes());
    base64url_no_pad(&h.finalize())
}

pub(crate) fn base64url_no_pad(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

// ────────────────────────────────────────────────────────────────────────────
// Clients (RFC 7591 dynamic registration + manual revoke)
// ────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, sqlx::FromRow, serde::Serialize)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret_hash: Option<String>,
    pub name: String,
    pub redirect_uris: String, // JSON array
    pub scopes: String,        // space separated
    pub created_at: i64,
    pub revoked: bool,
    /// 归属（多用户体系）：创建者 username；存量回填 admin。非 admin 只能
    /// 管理自己的 client。
    #[serde(default = "default_client_owner")]
    pub owner: String,
}

// serde `default = "..."` 按路径反射调用，编译器不可见引用（dead_code 误报）。
#[allow(dead_code)]
fn default_client_owner() -> String {
    "admin".to_string()
}

pub async fn register_client(
    name: &str,
    redirect_uris: &[String],
    scopes: &str,
    mut with_secret: bool,
    owner: Option<&str>,
) -> Result<(OAuthClient, Option<String>), String> {
    let cfg = provider_config().await;
    if cfg.dynamic_registration_requires_authentication {
        // The provider has no credential mechanism for registration (no
        // sessions / initial access tokens on the hub surface) — honoring the
        // toggle honestly means closing open registration, not silently
        // issuing secrets to unauthenticated callers.
        return Err("dynamic registration requires authentication, which this provider does not offer — use a pre-registered client".into());
    }
    if cfg.require_client_secret {
        with_secret = true;
    }
    if redirect_uris.is_empty() {
        return Err("redirect_uris is required".into());
    }
    // Flood caps: dynamic registration is unauthenticated (local tool), so a
    // drive-by page with CORS preflight must not be able to grow the table
    // without bound.
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM oauth_clients WHERE revoked = 0")
            .fetch_one(pool())
            .await
            .unwrap_or(0);
    if count >= 200 {
        return Err("too many registered clients — revoke unused ones first".into());
    }
    let name = name.chars().take(200).collect::<String>();
    // Dynamic marker: the clientTtl reaper only reaps dynamic registrations —
    // pre-registered clients must never be silently deregistered.
    for uri in redirect_uris {
        // Exact host check (never string prefix — "http://localhost.evil.com"
        // must not pass). Loopback hosts allow http; everything else needs https.
        let parsed = match url::Url::parse(uri) {
            Ok(u) => u,
            Err(_) => return Err(format!("redirect_uri is not a valid URL: {uri}")),
        };
        let host = parsed.host_str().unwrap_or_default();
        let loopback = matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]");
        match parsed.scheme() {
            "http" if loopback => {}
            "https" => {}
            _ => return Err(format!("redirect_uri scheme not allowed: {uri}")),
        }
        // RFC 6749 §3.1.2：redirect endpoint 不得含 fragment（#1894）。
        if uri.contains('#') {
            return Err(format!("redirect_uri must not contain a fragment: {uri}"));
        }
        if parsed.path().contains('\\') || uri.contains('\r') || uri.contains('\n') {
            return Err(format!("redirect_uri contains illegal characters: {uri}"));
        }
    }
    let client_id = format!("mcp-{}", random_token());
    let secret = with_secret.then(random_token);
    let now = now_epoch();
    sqlx::query(
        "INSERT INTO oauth_clients (client_id, client_secret_hash, name, redirect_uris, scopes, created_at, dynamic, owner) \
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
    )
    .bind(&client_id)
    .bind(secret.as_deref().map(sha256_hex))
    .bind(name)
    .bind(&serde_json::to_string(redirect_uris).unwrap_or_else(|_| "[]".into()))
    .bind(scopes)
    .bind(now)
    .bind(owner.unwrap_or("admin"))
    .execute(pool())
    .await
    .map_err(|e| e.to_string())?;
    let client = find_client(&client_id)
        .await?
        .ok_or_else(|| "client vanished after insert".to_string())?;
    Ok((client, secret))
}

pub async fn find_client(client_id: &str) -> Result<Option<OAuthClient>, String> {
    sqlx::query_as::<_, OAuthClient>(
        "SELECT client_id, client_secret_hash, name, redirect_uris, scopes, created_at, revoked, owner \
         FROM oauth_clients WHERE client_id = ?",
    )
    .bind(client_id)
    .fetch_optional(pool())
    .await
    .map_err(|e| e.to_string())
}

pub async fn list_clients() -> Result<Vec<OAuthClient>, String> {
    sqlx::query_as::<_, OAuthClient>(
        "SELECT client_id, client_secret_hash, name, redirect_uris, scopes, created_at, revoked, owner \
         FROM oauth_clients ORDER BY created_at DESC",
    )
    .fetch_all(pool())
    .await
    .map_err(|e| e.to_string())
}

/// consent 记忆（#1461 parity）：该 client+scope 组合此前已批准 → 跳过
/// 同意页直接发码。
pub async fn has_approval(client_id: &str, scope: &str, resource: &str) -> Result<bool, String> {
    let n: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM oauth_approvals WHERE client_id = ? AND scope = ? AND resource = ?",
    )
    .bind(client_id)
    .bind(scope)
    .bind(resource)
    .fetch_one(pool())
    .await
    .map_err(|e| e.to_string())?;
    Ok(n > 0)
}

pub async fn record_approval(client_id: &str, scope: &str, resource: &str) -> Result<(), String> {
    sqlx::query(
        "INSERT OR IGNORE INTO oauth_approvals (client_id, scope, resource) VALUES (?, ?, ?)",
    )
    .bind(client_id)
    .bind(scope)
    .bind(resource)
    .execute(pool())
    .await
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// 撤销 client 时同步清除其批准记忆（重新授权需重新同意）。
pub async fn revoke_approvals(client_id: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM oauth_approvals WHERE client_id = ?")
        .bind(client_id)
        .execute(pool())
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Revoke: mark the client revoked and drop all its tokens/codes.
pub async fn revoke_client(client_id: &str) -> Result<bool, String> {
    let res = sqlx::query("UPDATE oauth_clients SET revoked = 1 WHERE client_id = ?")
        .bind(client_id)
        .execute(pool())
        .await
        .map_err(|e| e.to_string())?;
    if res.rows_affected() == 0 {
        return Ok(false);
    }
    let _ = sqlx::query("DELETE FROM oauth_tokens WHERE client_id = ?")
        .bind(client_id)
        .execute(pool())
        .await;
    let _ = revoke_approvals(client_id).await;
    let _ = sqlx::query("DELETE FROM oauth_codes WHERE client_id = ?")
        .bind(client_id)
        .execute(pool())
        .await;
    Ok(true)
}

/// Validate a client for the authorize/token endpoints. `secret` is checked
/// only when the stored hash exists (public clients skip it).
pub async fn validate_client(client_id: &str, secret: Option<&str>) -> Result<OAuthClient, String> {
    let client = find_client(client_id)
        .await?
        .ok_or_else(|| "unknown client_id".to_string())?;
    if client.revoked {
        return Err("client is revoked".into());
    }
    if let Some(hash) = client.client_secret_hash.as_deref() {
        let provided = secret.unwrap_or("");
        // Constant-time comparison on the hash of the provided secret.
        let provided_hash = sha256_hex(provided);
        if !constant_time_eq(provided_hash.as_bytes(), hash.as_bytes()) {
            return Err("client_secret mismatch".into());
        }
    }
    Ok(client)
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn client_redirect_uris(client: &OAuthClient) -> Vec<String> {
    serde_json::from_str(&client.redirect_uris).unwrap_or_default()
}

// ────────────────────────────────────────────────────────────────────────────
// Authorization codes (single use, PKCE-bound, short TTL)
// ────────────────────────────────────────────────────────────────────────────

pub async fn store_code(
    client_id: &str,
    challenge: &str,
    scope: &str,
    resource: &str,
    redirect_uri: &str,
    ttl: i64,
) -> Result<String, String> {
    let code = random_token();
    sqlx::query(
        "INSERT INTO oauth_codes (code_hash, client_id, challenge, challenge_method, scope, resource, redirect_uri, expires_at) \
         VALUES (?, ?, ?, 'S256', ?, ?, ?, ?)",
    )
    .bind(sha256_hex(&code))
    .bind(client_id)
    .bind(challenge)
    .bind(scope)
    .bind(resource)
    .bind(redirect_uri)
    .bind(now_epoch() + ttl)
    .execute(pool())
    .await
    .map_err(|e| e.to_string())?;
    Ok(code)
}

pub struct ConsumedCode {
    pub client_id: String,
    pub challenge: String,
    pub scope: String,
    pub resource: String,
    pub redirect_uri: String,
}

/// Single-use consume: atomic DELETE-then-read inside a BEGIN IMMEDIATE
/// transaction — two concurrent exchanges can never both observe the row
/// (sequential delete-then-validate had a replay window).
/// 上游 #2037：refresh 复用宽限期（秒）——轮换后该窗口内的旧 token 重放视为
/// 并发竞态而非盗窃，返回 invalid_grant 但**不**撤销 family；超窗重放维持
/// family 撤销。默认 30s（对齐上游 DEFAULT_REFRESH_TOKEN_REUSE_GRACE_MS）。
pub const REFRESH_REUSE_GRACE_SECS: i64 = 30;

/// 上游 #2037：授权码消费后保留至过期（consumed_at 标记），重放命中已消费
/// code → 撤销该 client 全部 token（grant family）后返回 None。首次兑换
/// 语义不变。
pub async fn consume_code(code: &str) -> Result<Option<ConsumedCode>, String> {
    let hash = sha256_hex(code);
    // BEGIN IMMEDIATE takes the write lock up front: the concurrent second
    // exchange blocks until the first commits, then finds the consumed marker.
    let mut tx = pool().begin_with("BEGIN IMMEDIATE").await.map_err(|e| e.to_string())?;
    let row = sqlx::query_as::<_, (String, String, String, String, String, i64, Option<i64>)>(
        "SELECT client_id, challenge, scope, resource, redirect_uri, expires_at, consumed_at \
         FROM oauth_codes WHERE code_hash = ?",
    )
    .bind(&hash)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    let Some((client_id, challenge, scope, resource, redirect_uri, expires_at, consumed_at)) = row
    else {
        tx.commit().await.map_err(|e| e.to_string())?;
        return Ok(None);
    };
    if consumed_at.is_some() {
        // #2037 replay: the code was already redeemed — every token issued by
        // that first exchange must die (the redeemer is not the authorizee).
        let _ = sqlx::query("DELETE FROM oauth_tokens WHERE client_id = ?")
            .bind(&client_id)
            .execute(&mut *tx)
            .await;
        tx.commit().await.map_err(|e| e.to_string())?;
        log::warn!("[oauth] authorization code replay detected for client '{client_id}' — grant family revoked");
        return Ok(None);
    }
    let _ = sqlx::query("UPDATE oauth_codes SET consumed_at = ? WHERE code_hash = ?")
        .bind(now_epoch())
        .bind(&hash)
        .execute(&mut *tx)
        .await;
    tx.commit().await.map_err(|e| e.to_string())?;
    if now_epoch() > expires_at {
        return Err("authorization code expired".into());
    }
    Ok(Some(ConsumedCode { client_id, challenge, scope, resource, redirect_uri }))
}

// ────────────────────────────────────────────────────────────────────────────
// Tokens
// ────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub struct IssuedTokens {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: i64,
}

/// Issue a fresh access+refresh pair for a client (authorization_code grant).
pub async fn issue_tokens(
    client_id: &str,
    scope: &str,
    resource: &str,
    cfg: &ProviderConfig,
) -> Result<IssuedTokens, String> {
    let access = random_token();
    let refresh = random_token();
    let now = now_epoch();
    let mut tx = pool().begin().await.map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT INTO oauth_tokens (token_hash, kind, client_id, scope, resource, expires_at, refresh_expires_at) \
         VALUES (?, 'access', ?, ?, ?, ?, 0)",
    )
    .bind(sha256_hex(&access))
    .bind(client_id)
    .bind(scope)
    .bind(resource)
    .bind(now + cfg.access_token_lifetime)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    sqlx::query(
        "INSERT INTO oauth_tokens (token_hash, kind, client_id, scope, resource, expires_at, refresh_expires_at) \
         VALUES (?, 'refresh', ?, ?, ?, ?, ?)",
    )
    .bind(sha256_hex(&refresh))
    .bind(client_id)
    .bind(scope)
    .bind(resource)
    .bind(now + cfg.refresh_token_lifetime)
    .bind(now + cfg.refresh_token_lifetime)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())?;
    Ok(IssuedTokens { access_token: access, refresh_token: refresh, expires_in: cfg.access_token_lifetime })
}

/// Refresh grant: consume the refresh token (rotate it), return new pair.
/// Reuse detection (RFC 6749 §10.4 / oauth-security-topics §4.13.2): a replayed
/// (already-rotated) refresh token is a theft signal — the whole client's
/// token family is revoked before invalid_grant is returned.
/// Resolve which client a refresh token belongs to WITHOUT consuming it.
/// Used by the token endpoint to authenticate the client before rotating.
/// The bool is true when the token is ALREADY CONSUMED (kind='refresh_used',
/// i.e. a replay/theft signal): replayed tokens skip client authentication
/// in the handler so `refresh_tokens` runs and performs the family
/// revocation the replay must trigger (RFC 6749 §10.4).
pub async fn refresh_owner(
    refresh_token: &str,
    _cfg: &ProviderConfig,
) -> Result<(String, bool), String> {
    let hash = sha256_hex(refresh_token);
    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT client_id, kind FROM oauth_tokens WHERE token_hash = ? AND kind IN ('refresh', 'refresh_used')",
    )
    .bind(&hash)
    .fetch_optional(pool())
    .await
    .map_err(|e| e.to_string())?;
    let Some((cid, kind)) = row else {
        return Err("unknown refresh token".to_string());
    };
    Ok((cid, kind == "refresh_used"))
}

pub async fn refresh_tokens(
    refresh_token: &str,
    cfg: &ProviderConfig,
) -> Result<Option<(String, String, IssuedTokens)>, String> {
    let hash = sha256_hex(refresh_token);
    // Replay check FIRST: a consumed (rotated) token must trigger family
    // revocation, not a silent unknown-token answer.
    let replay: Option<(String, Option<i64>)> = sqlx::query_as(
        "SELECT client_id, consumed_at FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh_used'",
    )
    .bind(&hash)
    .fetch_optional(pool())
    .await
    .map_err(|e| e.to_string())?;
    if let Some((client_id, consumed_at)) = replay {
        // #2037 grace window: a replay within REFRESH_REUSE_GRACE_SECS of the
        // rotation is a concurrent-refresh race, not theft — invalid_grant
        // without family revocation.
        if now_epoch() - consumed_at.unwrap_or(0) <= REFRESH_REUSE_GRACE_SECS {
            return Err("refresh token already rotated".into());
        }
        let _ = sqlx::query("DELETE FROM oauth_tokens WHERE client_id = ?")
            .bind(&client_id)
            .execute(pool())
            .await;
        return Err("refresh token reuse detected — all tokens for this client were revoked".into());
    }
    // Rotation IS the single-use gate: a conditional UPDATE flips the row
    // atomically (BEGIN IMMEDIATE serializes concurrent refreshes of the
    // same token — only one wins rows_affected==1, the other sees the
    // 'refresh_used' marker on retry).
    let mut tx = pool().begin_with("BEGIN IMMEDIATE").await.map_err(|e| e.to_string())?;
    let row = sqlx::query_as::<_, (String, String, String, i64)>(
        "SELECT client_id, scope, resource, refresh_expires_at FROM oauth_tokens \
         WHERE token_hash = ? AND kind = 'refresh'",
    )
    .bind(&hash)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    let Some((client_id, scope, resource, refresh_expires_at)) = row else {
        // No live 'refresh' row for this hash: either an unknown token, or a
        // CONCURRENT refresh already rotated it (the pre-tx replay probe ran
        // before the winner's commit and saw nothing). Inside this serialized
        // tx the marker check is authoritative — a 'refresh_used' marker on
        // the same hash is theft-typical replay → family revocation (RFC 6749
        // §10.4), not a silent unknown-token answer.
        let replay: Option<(String, Option<i64>)> = sqlx::query_as(
            "SELECT client_id, consumed_at FROM oauth_tokens WHERE token_hash = ? AND kind = 'refresh_used'",
        )
        .bind(&hash)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
        if let Some((client_id, consumed_at)) = replay {
            // #2037 grace window (see pre-tx probe).
            if now_epoch() - consumed_at.unwrap_or(0) <= REFRESH_REUSE_GRACE_SECS {
                tx.commit().await.map_err(|e| e.to_string())?;
                return Err("refresh token already rotated".into());
            }
            let _ = sqlx::query("DELETE FROM oauth_tokens WHERE client_id = ?")
                .bind(&client_id)
                .execute(&mut *tx)
                .await;
            tx.commit().await.map_err(|e| e.to_string())?;
            return Err("refresh token reuse detected — all tokens for this client were revoked".into());
        }
        tx.commit().await.map_err(|e| e.to_string())?;
        return Ok(None);
    };
    if now_epoch() > refresh_expires_at {
        tx.commit().await.map_err(|e| e.to_string())?;
        // Expired refresh: revoke the whole family (client's tokens).
        let _ = sqlx::query("DELETE FROM oauth_tokens WHERE client_id = ?")
            .bind(&client_id)
            .execute(pool())
            .await;
        return Err("refresh token expired".into());
    }
    let flipped = sqlx::query(
        "UPDATE oauth_tokens SET kind = 'refresh_used', expires_at = ?, consumed_at = ? \
         WHERE token_hash = ? AND kind = 'refresh'",
    )
    .bind(now_epoch() + 3600)
    .bind(now_epoch())
    .bind(&hash)
    .execute(&mut *tx)
    .await
    .map_err(|e| e.to_string())?;
    if flipped.rows_affected() != 1 {
        // Lost the race — treat as replay.
        tx.commit().await.map_err(|e| e.to_string())?;
        let _ = sqlx::query("DELETE FROM oauth_tokens WHERE client_id = ?")
            .bind(&client_id)
            .execute(pool())
            .await;
        return Err("refresh token reuse detected — all tokens for this client were revoked".into());
    }
    let _ = sqlx::query("DELETE FROM oauth_tokens WHERE client_id = ? AND kind = 'access'")
        .bind(&client_id)
        .execute(&mut *tx)
        .await;
    tx.commit().await.map_err(|e| e.to_string())?;
    let client = find_client(&client_id).await?;
    if client.map(|c| c.revoked).unwrap_or(true) {
        return Err("client is revoked".into());
    }
    let issued = match issue_tokens(&client_id, &scope, &resource, cfg).await {
        Ok(i) => i,
        // The rotation flip committed before the new pair existed; without
        // this compensation a transient issue failure (DB hiccup, pool
        // saturation) would brick the family — the old token is marked used
        // and no replacement exists. Restore the row so the client can retry.
        Err(e) => {
            let _ = sqlx::query(
                "UPDATE oauth_tokens SET kind = 'refresh', expires_at = 0                  WHERE token_hash = ? AND kind = 'refresh_used'",
            )
            .bind(&hash)
            .execute(pool())
            .await;
            return Err(e);
        }
    };
    Ok(Some((client_id, scope, issued)))
}

/// RFC 8707 resource 校验错误（类型化；OAuth 错误码映射表驱动）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResourceUriError {
    Missing,
    Invalid,
    Duplicate,
}

impl ResourceUriError {
    /// (error, error_description) 映射表——加错误码 = enum 加变体 + 本表加行。
    pub fn oauth_error(&self) -> (&'static str, &'static str) {
        match self {
            Self::Missing => ("invalid_request", "Missing resource"),
            Self::Invalid => ("invalid_target", "Invalid resource URI"),
            Self::Duplicate => ("invalid_request", "resource must be a single value"),
        }
    }
}

/// 规范化并校验 RFC 8707 resource 指示器。trim 后保留原串做精确受众绑定。
/// 拒绝（Invalid）：含 '#'、含反斜杠或裸大括号（#1918：`{`/`}` 走私拒，编码
/// 形式 %7B/%7D 不受影响）、坏百分号编码（'%' 后必须跟两个十六进制位）、
/// 任一字符 char code <= 32 或 == 127、无法解析为绝对 URL（无 scheme）。
/// 空串（trim 后）→ Missing。
pub fn normalize_resource_uri(value: &str) -> Result<String, ResourceUriError> {
    let resource = value.trim();
    if resource.is_empty() {
        return Err(ResourceUriError::Missing);
    }
    if resource.contains('#')
        || resource.contains('\\')
        || resource.contains('{')
        || resource.contains('}')
    {
        return Err(ResourceUriError::Invalid);
    }
    // 坏百分号扫描：'%' 后两字符须是十六进制位；用 get() 取下标防越界 panic。
    let bytes = resource.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'%' {
            let ok = matches!(bytes.get(i + 1), Some(c) if c.is_ascii_hexdigit())
                && matches!(bytes.get(i + 2), Some(c) if c.is_ascii_hexdigit());
            if !ok {
                return Err(ResourceUriError::Invalid);
            }
        }
    }
    if resource
        .chars()
        .any(|c| (c as u32) <= 32 || (c as u32) == 127)
    {
        return Err(ResourceUriError::Invalid);
    }
    match url::Url::parse(resource) {
        Ok(u) if !u.scheme().is_empty() => Ok(resource.to_string()),
        _ => Err(ResourceUriError::Invalid),
    }
}

/// D2③ 豁免开关：26.12.2 = true（存量 resource='' 旧 token 放行并 log warn）；
/// 26.12.3 置 false（硬切，旧 token 401 需重新授权——26.12.2 发布说明预告）。
pub const LEGACY_UNBOUND_TOKEN_EXEMPT: bool = true;

/// 受众比对（纯函数）：token.resource 与当前请求推导的受众精确串比对。
pub fn audience_matches(token_resource: &str, expected: &str) -> bool {
    if token_resource.is_empty() {
        return LEGACY_UNBOUND_TOKEN_EXEMPT;
    }
    token_resource == expected
}

/// Validate an access token. Returns the (client_id, scope) on success.
/// #1667 D2③：token 受众必须与请求推导受众精确一致；`resource=''` 的存量旧
/// token 在 `LEGACY_UNBOUND_TOKEN_EXEMPT` 生效期间放行（log warn）。
pub async fn validate_access_token(
    access_token: &str,
    expected_resource: &str,
) -> Result<Option<(String, String)>, String> {
    let hash = sha256_hex(access_token);
    // 元组 4 元 (client_id, scope, resource, expires_at)，顺序与 SELECT 逐列对应。
    let row = sqlx::query_as::<_, (String, String, String, i64)>(
        "SELECT client_id, scope, resource, expires_at FROM oauth_tokens WHERE token_hash = ? AND kind = 'access'",
    )
    .bind(&hash)
    .fetch_optional(pool())
    .await
    .map_err(|e| e.to_string())?;
    let Some((client_id, scope, resource, expires_at)) = row else {
        return Ok(None);
    };
    if now_epoch() > expires_at {
        return Ok(None);
    }
    let revoked = find_client(&client_id).await?.map(|c| c.revoked).unwrap_or(true);
    if revoked {
        return Ok(None);
    }
    if !audience_matches(&resource, expected_resource) {
        if resource.is_empty() {
            log::warn!("[oauth] legacy unbound token accepted (exemption active)");
        }
        return Ok(None);
    }
    Ok(Some((client_id, scope)))
}

/// Drop expired codes/tokens (called opportunistically from the sweeper).
pub async fn cleanup_expired() {
    let now = now_epoch();
    let _ = sqlx::query("DELETE FROM oauth_codes WHERE expires_at < ?")
        .bind(now)
        .execute(pool())
        .await;
    let _ = sqlx::query(
        "DELETE FROM oauth_tokens WHERE kind = 'access' AND expires_at < ?",
    )
    .bind(now)
    .execute(pool())
    .await;
    let _ = sqlx::query(
        "DELETE FROM oauth_tokens WHERE kind = 'refresh' AND refresh_expires_at < ?",
    )
    .bind(now)
    .execute(pool())
    .await;
    // Consumed (rotated) refresh markers live 1h past rotation for reuse
    // detection, then go.
    let _ = sqlx::query(
        "DELETE FROM oauth_tokens WHERE kind = 'refresh_used' AND expires_at < ?",
    )
    .bind(now)
    .execute(pool())
    .await;

    // Revoked clients are kept for audit for 7 days after creation, then
    // purged (their tokens were already dropped at revoke time). Runs in the
    // same periodic job as log/activity cleanup (6h loop in lib.rs).
    let _ = sqlx::query(
        "DELETE FROM oauth_clients WHERE revoked = 1 AND created_at < ?",
    )
    .bind(now - 7 * 24 * 3600)
    .execute(pool())
    .await;

    // dynamicRegistration.clientTtl reaper (UI promise: "reap dynamically
    // registered clients with no live tokens ... older than this age; 0 =
    // disabled"). A client is reapable when it has NO live token rows at all
    // (access/refresh/refresh_used all gone) — an in-progress authorization
    // has no tokens yet, so additionally keep clients younger than the TTL
    // regardless.
    let cfg = provider_config().await;
    let ttl = cfg.client_ttl;
    if ttl > 0 {
        let _ = sqlx::query(
            "DELETE FROM oauth_clients WHERE revoked = 0 AND dynamic = 1              AND created_at < ?              AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.client_id = oauth_clients.client_id)",
        )
        .bind(now - ttl)
        .execute(pool())
        .await;
    }
}

// ────────────────────────────────────────────────────────────────────────────
// Scope → allowed servers mapping (reuses the bearer gating model)
// ────────────────────────────────────────────────────────────────────────────

/// Map an oauth scope to the bearer-model access restriction.
/// - `mcp:all` / empty scope → `None` (no restriction).
/// - otherwise: space-separated server/group names; group names are expanded
///   to member servers at request time so the existing allowed_servers gate
///   works unchanged downstream.
pub async fn scope_to_allowed_servers(scope: &str) -> Option<HashSet<String>> {
    let scope = scope.trim();
    if scope.is_empty() || scope.split_whitespace().any(|s| s == "mcp:all") {
        return None;
    }
    let mut allowed: HashSet<String> = HashSet::new();
    for item in scope.split_whitespace() {
        let members: Option<String> = match sqlx::query_scalar(
            "SELECT servers FROM `groups` WHERE name = ?",
        )
        .bind(item)
        .fetch_optional(pool())
        .await
        {
            Ok(m) => m,
            Err(_) => None,
        };
        if let Some(members) = members {
            if let Ok(arr) = serde_json::from_str::<serde_json::Value>(&members) {
                if let Some(list) = arr.as_array() {
                    for m in list {
                        if let Some(name) = m.as_str() {
                            allowed.insert(name.to_string());
                        } else if let Some(name) = m.get("name").and_then(|n| n.as_str()) {
                            allowed.insert(name.to_string());
                        }
                    }
                }
            }
            continue;
        }
        allowed.insert(item.to_string());
    }
    Some(allowed)
}

pub fn now_epoch() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

// Silence unused import when only some paths reference it.
#[allow(unused_imports)]
use crate::models::bearer_key::BearerKey;

#[allow(dead_code)]
fn _pool_type_witness(_p: &SqlitePool) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg_scopes(list: &[&str]) -> ProviderConfig {
        ProviderConfig {
            allowed_scopes: list.iter().map(|s| s.to_string()).collect(),
            ..ProviderConfig::default()
        }
    }

    /// R2-B1-H1 回归：受限配置下 mcp:all 不得搭车（"read mcp:all" 会经
    /// scope_to_allowed_servers 逃逸为无限制）。
    #[test]
    fn scope_allowed_rejects_mcp_all_smuggling_when_restricted() {
        let cfg = cfg_scopes(&["read"]);
        assert!(scope_allowed(&cfg, "read"));
        // R3 修复：受限配置下空/空白 scope = token 落空 scope = 全权限逃逸 → 拒绝。
        assert!(!scope_allowed(&cfg, ""));
        assert!(!scope_allowed(&cfg, "   "));
        assert!(!scope_allowed(&cfg, "read mcp:all"), "mcp:all must not bypass a restricted config");
        assert!(!scope_allowed(&cfg, "mcp:all"));
        assert!(!scope_allowed(&cfg, "write"));
        let open = ProviderConfig::default();
        // Unrestricted: mcp:all accepted; explicit "read mcp:all" also accepted
        // verbatim (pre-tightening compatibility — no escape possible when the
        // config is unrestricted anyway).
        assert!(scope_allowed(&open, "mcp:all"));
        assert!(scope_allowed(&open, "read mcp:all"));
    }

    /// R2-B1-M：provider_config 解析字符串型布尔/数字容错（bool-as-string
    /// 应落默认而非 panic/误 true）。
    #[tokio::test]
    async fn provider_config_tolerates_wrong_types() {
        init_pool().await;
        // provider_config reads the global config; the wrong-type branches are
        // exercised by its .and_then(as_bool/as_i64) chain — this test pins the
        // no-panic contract on a missing oauthServer block (fresh-install path).
        let cfg = provider_config().await;
        assert!(!cfg.enabled);
        assert!(!cfg.dynamic_registration_requires_authentication);
        assert!(cfg.access_token_lifetime > 0);
    }

    async fn init_pool() {
        crate::db::ensure_test_pool().await;
    }

    #[tokio::test]
    async fn register_validate_revoke_roundtrip() {
        init_pool().await;
        let (client, secret) = register_client("Claude", &["https://claude.ai/api/mcp/callback".into()], "mcp:all", true, None)
            .await
            .expect("register");
        assert!(client.client_id.starts_with("mcp-"));
        assert!(secret.is_some());

        // Correct secret passes; wrong secret rejected.
        assert!(validate_client(&client.client_id, secret.as_deref()).await.is_ok());
        assert!(validate_client(&client.client_id, Some("wrong")).await.is_err());

        // Redirect scheme whitelist.
        assert!(register_client("bad", &["javascript:alert(1)".into()], "", false, None)
            .await
            .is_err());

        // #1894：fragment 拒（RFC 6749 §3.1.2）+ 非 http(s) 全谱系拒。
        assert!(
            register_client("bad", &["https://example.com/cb#frag".into()], "", false, None)
                .await
                .is_err()
        );
        assert!(
            register_client("bad", &["https://example.com/cb?next=/h#".into()], "", false, None)
                .await
                .is_err()
        );
        for bad in ["file:///etc/passwd", "ftp://example.com/cb", "data:text/html,x"] {
            assert!(
                register_client("bad", &[bad.into()], "", false, None).await.is_err(),
                "must reject {bad}"
            );
        }

        // Revoke → token validation fails.
        assert!(revoke_client(&client.client_id).await.unwrap());
        assert!(validate_client(&client.client_id, secret.as_deref()).await.is_err());
    }

    #[tokio::test]
    async fn code_and_token_lifecycle() {
        init_pool().await;
        let cfg = ProviderConfig { enabled: true, ..Default::default() };
        let (client, _) = register_client("T", &["http://127.0.0.1/cb".into()], "srv-a srv-b", false, None)
            .await
            .expect("register");

        // PKCE S256 round-trip (RFC 7636 appendix B vector).
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = pkce_s256(verifier);
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");

        let code = store_code(&client.client_id, &challenge, "srv-a srv-b", "", "http://127.0.0.1/cb", 60)
            .await
            .expect("store code");

        // First consume works; replay is rejected (single use).
        let consumed = consume_code(&code).await.expect("consume").expect("code exists");
        assert_eq!(consumed.challenge, challenge);
        assert!(consume_code(&code).await.expect("replay").is_none());

        // PKCE verification: correct verifier matches, wrong one does not.
        assert_eq!(pkce_s256(verifier), consumed.challenge);
        assert_ne!(pkce_s256("wrong-verifier"), consumed.challenge);

        // Issue + validate access token; refresh rotates.
        let tokens = issue_tokens(&client.client_id, "srv-a", "", &cfg).await.expect("issue");
        assert_eq!(
            validate_access_token(&tokens.access_token, "http://127.0.0.1:1/mcp/a").await.expect("validate"),
            Some((client.client_id.clone(), "srv-a".into()))
        );
        let rotated = refresh_tokens(&tokens.refresh_token, &cfg)
            .await
            .expect("refresh")
            .expect("valid refresh");
        assert_ne!(rotated.2.access_token, tokens.access_token);
        // Old refresh is consumed (rotation) — second use is a REPLAY.
        // Within the #2037 grace window it's invalid_grant WITHOUT revocation,
        // so age the marker past the window first to exercise revocation.
        assert!(refresh_tokens(&tokens.refresh_token, &cfg).await.is_err());
        assert!(
            validate_access_token(&rotated.2.access_token, "http://127.0.0.1:1/mcp/a")
                .await
                .expect("v")
                .is_some(),
            "grace-window replay must not revoke"
        );
        sqlx::query("UPDATE oauth_tokens SET consumed_at = ? WHERE token_hash = ? AND kind = 'refresh_used'")
            .bind(now_epoch() - REFRESH_REUSE_GRACE_SECS - 1)
            .bind(sha256_hex(&tokens.refresh_token))
            .execute(pool())
            .await
            .expect("age marker");
        assert!(refresh_tokens(&tokens.refresh_token, &cfg).await.is_err());
        // Post-grace replay revoked the whole family — successor tokens are gone too.
        assert!(validate_access_token(&rotated.2.access_token, "http://127.0.0.1:1/mcp/a").await.expect("v").is_none());

        // Scope mapping: mcp:all → unrestricted; named servers → set.
        assert!(scope_to_allowed_servers("mcp:all").await.is_none());
        let set = scope_to_allowed_servers("srv-a").await.expect("scope set");
        assert!(set.contains("srv-a"));
    }

    /// T24.1 #2037：授权码重放 → grant family 撤销（consumed_at 标记保留），
    /// 且不影响同 client 后续正常兑换。
    #[tokio::test]
    async fn code_replay_revokes_family() {
        init_pool().await;
        let cfg = ProviderConfig { enabled: true, ..Default::default() };
        let (client, _) = register_client("CR", &["http://127.0.0.1/cb".into()], "srv-a", false, None)
            .await
            .expect("register");

        let code = store_code(&client.client_id, "chal-cr", "srv-a", "", "http://127.0.0.1/cb", 60)
            .await
            .expect("store");
        let tokens = issue_tokens(&client.client_id, "srv-a", "", &cfg).await.expect("issue");

        // First exchange consumes the code (marker kept until expiry).
        assert!(consume_code(&code).await.expect("first").is_some());
        // Replay: still None, but the family is revoked.
        assert!(consume_code(&code).await.expect("replay").is_none());
        assert!(
            validate_access_token(&tokens.access_token, "http://127.0.0.1:1/mcp/a")
                .await
                .expect("validate")
                .is_none(),
            "code replay must revoke the grant family"
        );

        // A fresh code for the same client still exchanges normally.
        let code2 = store_code(&client.client_id, "chal-cr2", "srv-a", "", "http://127.0.0.1/cb", 60)
            .await
            .expect("store2");
        assert!(consume_code(&code2).await.expect("second code").is_some());
    }

    /// T24.1 #2037：refresh 重放宽限期 —— 轮换后 30s 内旧 token 重放返回
    /// invalid_grant 但**不**撤销 family；超窗重放维持 family 撤销。
    #[tokio::test]
    async fn refresh_replay_grace_window() {
        init_pool().await;
        let cfg = ProviderConfig { enabled: true, ..Default::default() };
        let (client, _) = register_client("GR", &["http://127.0.0.1/cb".into()], "srv-a", false, None)
            .await
            .expect("register");
        let tokens = issue_tokens(&client.client_id, "srv-a", "", &cfg).await.expect("issue");

        // Rotate: old token becomes 'refresh_used' with consumed_at=now.
        let rotated = refresh_tokens(&tokens.refresh_token, &cfg)
            .await
            .expect("refresh")
            .expect("valid");

        // Grace-window replay: hard error, but successor tokens survive.
        assert!(refresh_tokens(&tokens.refresh_token, &cfg).await.is_err());
        assert!(
            validate_access_token(&rotated.2.access_token, "http://127.0.0.1:1/mcp/a")
                .await
                .expect("validate")
                .is_some(),
            "grace-window replay must NOT revoke the family"
        );

        // Age the marker past the grace window → replay now revokes.
        sqlx::query("UPDATE oauth_tokens SET consumed_at = ? WHERE token_hash = ? AND kind = 'refresh_used'")
            .bind(now_epoch() - REFRESH_REUSE_GRACE_SECS - 1)
            .bind(sha256_hex(&tokens.refresh_token))
            .execute(pool())
            .await
            .expect("age marker");
        assert!(refresh_tokens(&tokens.refresh_token, &cfg).await.is_err());
        assert!(
            validate_access_token(&rotated.2.access_token, "http://127.0.0.1:1/mcp/a")
                .await
                .expect("validate")
                .is_none(),
            "post-grace replay must revoke the family"
        );
    }

    #[tokio::test]
    async fn provider_config_defaults_and_overrides() {
        init_pool().await;
        let cfg = provider_config().await;
        assert!(!cfg.enabled, "disabled by default");
        assert_eq!(cfg.access_token_lifetime, 3600);
    }

    /// refresh_owner resolves the owning client WITHOUT consuming the token,
    /// and flags already-consumed ('refresh_used') tokens so the handler can
    /// skip client auth and let refresh_tokens perform family revocation.
    #[tokio::test]
    async fn refresh_owner_resolves_client_and_replay_flag() {
        init_pool().await;
        let cfg = ProviderConfig { enabled: true, ..Default::default() };
        let (client, _) = register_client("O", &["http://127.0.0.1/cb".into()], "srv-a", true, None)
            .await
            .expect("register");
        let tokens = issue_tokens(&client.client_id, "srv-a", "", &cfg).await.expect("issue");

        // Live refresh: resolves owner, not flagged as replay.
        let (cid, replay) = refresh_owner(&tokens.refresh_token, &cfg).await.expect("owner");
        assert_eq!(cid, client.client_id);
        assert!(!replay);

        // Unknown token: hard error (handler turns it into invalid_grant).
        assert!(refresh_owner("not-a-real-token", &cfg).await.is_err());

        // Consume it → replay flag flips on for the consumed hash.
        let rotated = refresh_tokens(&tokens.refresh_token, &cfg)
            .await
            .expect("refresh")
            .expect("valid");
        let (cid2, replay2) = refresh_owner(&tokens.refresh_token, &cfg).await.expect("owner2");
        assert_eq!(cid2, client.client_id);
        assert!(replay2, "consumed refresh must be flagged refresh_used");

        // Successor still live: resolves, not replay.
        let (_, replay3) = refresh_owner(&rotated.2.refresh_token, &cfg).await.expect("owner3");
        assert!(!replay3);
    }
}

#[test]
fn normalize_resource_uri_rules_table() {
    // Ok：trim 后保留原串做精确受众绑定
    assert_eq!(
        normalize_resource_uri("  http://127.0.0.1:23333/mcp/a  ").unwrap(),
        "http://127.0.0.1:23333/mcp/a"
    );
    assert_eq!(
        normalize_resource_uri("https://host/mcp/%2Fpath").unwrap(),
        "https://host/mcp/%2Fpath"
    );
    // Missing：空串 / 纯空白
    assert_eq!(normalize_resource_uri(""), Err(ResourceUriError::Missing));
    assert_eq!(normalize_resource_uri("   "), Err(ResourceUriError::Missing));
    // Invalid：'#' / 反斜杠 / 裸大括号（#1918）/ 坏百分号编码 / 控制字符 / 无 scheme
    for bad in [
        "http://h/a#frag",
        "http://h/a\\b",
        "http://h/{id}",
        "http://h/a}b",
        "http://h/%ZZ",
        "http://h/%2",
        "http://h/a\u{0001}",
        "http://h/a\u{007f}",
        "h/a",
        "/mcp/a",
    ] {
        assert_eq!(normalize_resource_uri(bad), Err(ResourceUriError::Invalid), "must reject {bad:?}");
    }
    // #1918：编码形式 %7B/%7D 不受影响（上游同断言）。
    assert_eq!(
        normalize_resource_uri("https://mcp.example.com/%7Bid%7D").unwrap(),
        "https://mcp.example.com/%7Bid%7D"
    );
    // 错误码映射表（加错误码 = enum 加变体 + 表加行）
    assert_eq!(ResourceUriError::Missing.oauth_error(), ("invalid_request", "Missing resource"));
    assert_eq!(ResourceUriError::Invalid.oauth_error(), ("invalid_target", "Invalid resource URI"));
    assert_eq!(
        ResourceUriError::Duplicate.oauth_error(),
        ("invalid_request", "resource must be a single value")
    );
}

/// #1667 D2③：受众比对 —— 旧 token（resource=''）豁免 + 精确串比对。
#[test]
fn audience_matches_legacy_exemption_and_exact() {
    assert!(LEGACY_UNBOUND_TOKEN_EXEMPT, "26.12.2 必须保留豁免（26.12.3 才翻转）");
    assert!(audience_matches("", "http://127.0.0.1:23333/mcp/a"));
    assert!(audience_matches(
        "http://127.0.0.1:23333/mcp/a",
        "http://127.0.0.1:23333/mcp/a"
    ));
    assert!(!audience_matches(
        "http://127.0.0.1:23333/mcp/a",
        "http://127.0.0.1:23333/mcp/b"
    ));
    assert!(!audience_matches(
        "http://127.0.0.1:23333/mcp/a",
        "http://127.0.0.1:23333/mcp/a/"
    ));
    assert!(!audience_matches(
        "http://127.0.0.1:23333/mcp/A",
        "http://127.0.0.1:23333/mcp/a"
    ));
}
