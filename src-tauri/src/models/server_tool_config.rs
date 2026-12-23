use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerToolConfig {
    pub id: String,
    pub server_name: String,
    pub item_type: String, // tool | prompt | resource
    pub item_name: String,
    pub enabled: bool,
    pub description: Option<String>,
    /// Server-level $smart pin (tools only). Root `$smart` lists pinned tools
    /// across servers; `$smart/{group}` unions them with group-member pins.
    #[serde(default)]
    pub pinned: bool,
    /// Top-level input-schema parameters models do not see (#1343 parity).
    /// Removed from the schema models receive and dropped from their calls;
    /// required parameters are never hidden. NULL = setting absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden_params: Option<Vec<String>>,
    /// Per-tool result-compression opt-out (origin #1627). NULL = inherit the
    /// global `systemConfig.toolResultCompression` setting; Some(true) = skip
    /// compression for this tool; Some(false) = explicitly re-enable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disable_result_compression: Option<bool>,
    /// 工具级标签（上游 #1720 L2）。JSON 数组文本；NULL = 无标签。
    /// 有效标签（搜索过滤/广告）= 服务器标签 ∪ 本字段（大小写不敏感去重）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerToolConfigPayload {
    pub server_name: String,
    pub item_type: String,
    pub item_name: String,
    pub enabled: bool,
    pub description: Option<String>,
    /// None = keep the existing pin state (toggle/description paths); Some = set.
    #[serde(default)]
    pub pinned: Option<bool>,
}

/// 工具级标签规范化（#1720 L2）：trim、折叠内部空白、丢空、大小写不敏感去重、
/// 单标签 <= SERVER_TAG_MAX_LENGTH（UTF-16 计长）。语义与
/// `models::server::normalize_tags` 完全一致——直接委托，单点维护。
pub fn normalize_tag_list(values: &[String]) -> Result<Option<Vec<String>>, String> {
    crate::models::server::normalize_tags(values)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_tag_list_delegates_and_normalizes() {
        assert_eq!(
            normalize_tag_list(&[" sql ".to_string(), "SQL".to_string(), "".to_string()])
                .unwrap(),
            Some(vec!["sql".to_string()])
        );
        let long = "x".repeat(65);
        assert!(normalize_tag_list(&[long]).is_err());
        assert_eq!(normalize_tag_list(&["".to_string()]).unwrap(), None);
    }
}
