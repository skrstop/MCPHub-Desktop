use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;

/// Server configuration within a group - supports tool/prompt/resource selection
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupServerConfig {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
    /// Expose this member's tools on the group route without the
    /// `{server}{sep}` prefix (origin #1391 parity).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preserve_tool_names: Option<bool>,
    #[serde(default = "default_all")]
    pub tools: JsonValue,  // "all" or ["tool1", "tool2"]
    #[serde(default = "default_all")]
    pub prompts: JsonValue,  // "all" or ["prompt1", "prompt2"]
    #[serde(default = "default_all")]
    pub resources: JsonValue,  // "all" or ["resource1", "resource2"]
}

fn default_all() -> JsonValue {
    JsonValue::String("all".to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    /// Optional instructions sent to MCP clients on initialize when they
    /// connect through this group's route (#1340 parity).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    pub servers: Vec<JsonValue>,  // Can be string[] or GroupServerConfig[]
    pub created_at: String,
    /// 数据归属（多用户体系）：创建者 username；存量回填 'admin'。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    /// 可见性：private（默认）/ group（点名分享）/ public。
    #[serde(default = "default_group_visibility")]
    pub visibility: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_with_users: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_with_user_groups: Option<Vec<String>>,
    /// 上游 #1587：分组技能投递模式——native（默认，skills/ 扩展面）|
    /// tools（技能暴露为 MCP 工具）| both | off。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills_delivery: Option<String>,
    /// T16.3（上游 #1883）：Git 插件市场发布名（≤48，小写字母/数字/连词符）；
    /// None = 由分组名派生（marketplace_plugin_name）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_name: Option<String>,
}

fn default_group_visibility() -> String { "private".to_string() }

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupPayload {
    pub name: String,
    pub description: Option<String>,
    #[serde(default)]
    pub instructions: Option<String>,
    pub servers: Vec<JsonValue>,  // Can be string[] or GroupServerConfig[]
    /// 归属字段（多用户体系）：owner 由命令层注入；visibility 缺省 private。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner: Option<String>,
    #[serde(default)]
    pub visibility: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_with_users: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_with_user_groups: Option<Vec<String>>,
    /// 上游 #1587：分组技能投递模式（native/tools/both/off）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skills_delivery: Option<String>,
    /// T16.3（上游 #1883）：Git 插件市场发布名（仅 admin 可改）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_name: Option<String>,
}

/// A page of group-search results (searchable group dropdown / list search).
/// `page` is 0-based.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupPage {
    pub items: Vec<Group>,
    pub total: u64,
    pub page: u32,
    pub page_size: u32,
}
