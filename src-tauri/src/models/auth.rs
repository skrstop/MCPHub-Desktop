use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthToken {
    pub token: String,
    pub expires_at: String,
    pub user_id: String,
    pub username: String,
    pub role: String,
}

/// Login response: token fields flattened + the user's permission list, so
/// the client can render menus without a follow-up get_current_user call.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginResponse {
    #[serde(flatten)]
    pub token: AuthToken,
    pub permissions: Option<Vec<String>>,
    /// admin 仍在用默认密码 admin/admin（前端弹强制改密提醒）。
    #[serde(default)]
    pub is_using_default_password: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Claims {
    pub sub: String,   // user id
    pub username: String,
    pub role: String,
    /// Credential version at issue time (sha256 of `username\0password_hash`).
    /// Re-checked against the live user row on every authorization decision —
    /// a token minted before a password change / user deletion is rejected
    /// (origin #4d1e84a parity). Guest tokens carry an empty version.
    #[serde(default)]
    pub session_version: String,
    pub exp: usize,
    pub iat: usize,
}
