use serde::{Deserialize, Serialize};

pub const MAX_USER_GROUP_NAME_LENGTH: usize = 120;
pub const MAX_USER_GROUP_DESCRIPTION_LENGTH: usize = 500;
pub const MANUAL_MEMBERSHIP_SOURCE: &str = "manual";

/// 一等用户组摘要 —— 名字主键（契约定案），无 id 字段。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserGroupSummary {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub member_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserGroupMember {
    pub username: String,
    pub disabled: bool,
    /// 成员来源集合，桌面恒为 ["manual"]；保留字段供未来外部同步源 badge。
    pub sources: Vec<String>,
}

#[derive(Debug)]
pub enum UserGroupError {
    Validation(String),
    NotFound(String),
    Conflict(String),
    Db(sqlx::Error),
}

impl std::fmt::Display for UserGroupError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Validation(m) | Self::NotFound(m) | Self::Conflict(m) => write!(f, "{m}"),
            Self::Db(e) => write!(f, "database error: {e}"),
        }
    }
}

impl From<sqlx::Error> for UserGroupError {
    fn from(e: sqlx::Error) -> Self {
        Self::Db(e)
    }
}
