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
    /// 封禁截止时间（suspended 增强）：可空；到点自动解封。None = 永久。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suspended_until: Option<String>,
    /// Fine-grained per-domain permissions: {domain: "r" | "rw"}; absent
    /// domain = no access. Admins bypass (implicit full rw). None/empty =
    /// legacy user with no grants.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Vec<String>>,
    /// 用户组名列表（多用户体系，上游 parity）：非独立实体，admin 在用户
    /// 表单维护；服务器/分组分享与 key scopes 引用组名。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_groups: Option<Vec<String>>,
    /// 上游 #1608：允许非 admin 导入技能（默认 false）。
    #[serde(default)]
    pub allow_user_skill_import: bool,
    /// 上游 #1628：允许非 admin 创建/编辑/导入自己的 stdio 服务器（默认 false）。
    #[serde(default)]
    pub allow_stdio_install: bool,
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
    pub suspended_until: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<Vec<String>>,
    /// 用户组名列表（多用户体系）：分享与 key scopes 引用。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_groups: Option<Vec<String>>,
    /// 上游 #1608：允许非 admin 导入技能。
    #[serde(default)]
    pub allow_user_skill_import: bool,
    /// 上游 #1628：允许非 admin 安装 stdio 服务器。
    #[serde(default)]
    pub allow_stdio_install: bool,
    pub created_at: String,
}

impl From<User> for UserInfo {
    fn from(u: User) -> Self {
        Self {
            id: u.id,
            username: u.username,
            role: u.role,
            suspended: u.suspended,
            suspended_until: u.suspended_until,
            permissions: u.permissions,
            user_groups: u.user_groups,
            allow_user_skill_import: u.allow_user_skill_import,
            allow_stdio_install: u.allow_stdio_install,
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
    /// 用户组名列表（多用户体系）。
    #[serde(default)]
    pub user_groups: Option<Vec<String>>,
    /// 上游 #1608：允许非 admin 导入技能（默认 false）。
    #[serde(default)]
    pub allow_user_skill_import: bool,
    /// 上游 #1628：允许非 admin 安装 stdio 服务器（默认 false）。
    #[serde(default)]
    pub allow_stdio_install: bool,
}
