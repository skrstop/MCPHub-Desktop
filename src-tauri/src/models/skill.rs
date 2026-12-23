use serde::{Deserialize, Serialize};

/// A configured AI agent and its skills install path. Stored in
/// `system_config.config_json.skills.agents`. `custom=false` marks agents that
/// come from the bundled `install.json` catalog (built-in, read-only in the
/// agent-management UI); `custom=true` marks user-added agents (creatable /
/// deletable). `custom` is recomputed from the catalog on every `list_agents`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillAgent {
    pub id: String,
    pub name: String,
    pub skills_path: String,
    #[serde(default)]
    pub custom: bool,
}

/// A skill directory discovered under an agent's skillsPath during import
/// scanning. name/description come from the skill's SKILL.md frontmatter.
/// `is_symlink` marks soft-referenced skills (the entry is a symlink) which
/// are shown but not importable. `already_imported` is a filesystem check
/// (the library already has this dir_name), NOT a DB lookup.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedSkill {
    pub agent_id: String,
    pub agent_name: String,
    pub dir_name: String,
    pub name: String,
    pub description: String,
    pub path: String,
    pub is_symlink: bool,
    pub already_imported: bool,
}

/// A single export of a library skill to an agent, with the method used.
/// (status is DB-internal; only `ok` rows are surfaced to the frontend.)
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillExport {
    pub agent_id: String,
    pub agent_name: String,
    pub method: String, // "symlink" | "copy"
    pub created_at: Option<String>,
}

/// A skill stored in the app's managed skills library. `exports` lists the
/// agents this skill has been installed to (status='ok' only).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub id: String,
    pub dir_name: String,
    pub name: Option<String>,
    pub description: Option<String>,
    pub source_agent: Option<String>,
    pub source_path: Option<String>,
    pub created_at: Option<String>,
    pub exports: Vec<SkillExport>,
    /// P6（origin #1608 parity）：数据归属——与服务器/分组同一套模型。
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub visibility: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_with_users: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_with_user_groups: Option<Vec<String>>,
    /// 上游 #1587：技能发布到的分组 id 列表（NULL/空 = 未发布到任何分组）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_ids: Option<Vec<String>>,
    /// 上游 SkillPublication.enabled：暂停/恢复发布（默认 true）。
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 上游 SkillPublication.global：发布到全局端点（仅 admin 可改）。
    #[serde(default, rename = "global")]
    pub global_publish: bool,
}

fn default_true() -> bool {
    true
}

/// Per (skill, agent) result of an export/install operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResultItem {
    pub skill_id: String,
    pub agent_id: String,
    pub success: bool,
    pub message: Option<String>,
}

/// Per-item result of an import operation.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResultItem {
    pub dir_name: String,
    pub success: bool,
    pub message: Option<String>,
    /// B13/T14.1：dir_name 已存在且 import_mode=="ask" 时置 true——
    /// 前端据此弹三选（覆盖现有[旧内容留历史]/新增[派生名]/取消）。
    #[serde(default)]
    pub conflict: bool,
}

/// Summary of an import operation (counts + per-item results).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub success_count: usize,
    pub failure_count: usize,
    pub results: Vec<ImportResultItem>,
}

/// Payload item for `import_skills`. Agent-grouped imports set `agent_id`
/// (source = <agent.skillsPath>/<dirName>, a source-agent record is written).
/// Manual imports set `path` (source = that folder, NO source-agent record,
/// agent_id ignored).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    pub agent_id: String,
    pub dir_name: String,
    pub path: Option<String>,
    /// Re-import semantics: replace an existing library dir atomically
    /// (backup → copy → swap; restore on failure) instead of failing with
    /// "already imported". Used by DiscoverDialog re-import.
    #[serde(default)]
    pub replace_existing: bool,
    /// B13/T14.1 同名导入模式：ask=冲突时返回标记由前端三选后重提（默认）；
    /// overwrite=旧内容归档为历史修订后原子替换（覆盖必留修订）；
    /// add=派生新目录名共存（`<base>-2`、`<base>-3`…首个空闲）。
    /// 不同名导入不读此字段。
    #[serde(default)]
    pub import_mode: Option<String>,
}

/// A page of library-skill search results. `page` is 0-based.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPage {
    pub items: Vec<Skill>,
    pub total: u64,
    pub page: u32,
    pub page_size: u32,
}
