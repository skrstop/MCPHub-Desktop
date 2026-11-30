use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum UserRole {
    Admin,
    User,
    Guest,
}

impl Default for UserRole {
    fn default() -> Self {
        Self::User
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: String,
    pub username: String,
    // default: skip_serializing drops the field on serialize; without
    // #[serde(default)] the output couldn't deserialize back (round-trip
    // trap — not a live path today, but a latent footgun).
    #[serde(skip_serializing, default)]
    pub password_hash: String,
    pub role: UserRole,
    /// Reversible suspension (origin #1588 parity): suspended users cannot
    /// log in and their existing session tokens stop verifying immediately.
    #[serde(default)]
    pub suspended: bool,
    /// Fine-grained per-domain permissions: {domain: "r" | "rw"}; absent
    /// domain = no access. Admins bypass (implicit full rw). None/empty =
    /// legacy user with no grants.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Vec<String>>,
    pub created_at: String,
    pub updated_at: String,
}

/// Safe user info for API responses (no password hash)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserInfo {
    pub id: String,
    pub username: String,
    pub role: UserRole,
    #[serde(default)]
    pub suspended: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Vec<String>>,
    pub created_at: String,
}

impl From<User> for UserInfo {
    fn from(u: User) -> Self {
        Self {
            id: u.id,
            username: u.username,
            role: u.role,
            suspended: u.suspended,
            permissions: u.permissions,
            created_at: u.created_at,
        }
    }
}

/// Payload for creating / updating a user
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPayload {
    pub username: String,
    pub password: String,
    pub role: Option<UserRole>,
    /// Per-domain grants for non-admin users ({domain: "r"|"rw"}).
    #[serde(default)]
    pub permissions: Option<Vec<String>>,
}
